import type {
  HeartbeatRequest,
  HeartbeatResponse,
  NodeInfo,
  NodeStatus,
  ProbeResponse,
} from '@lan-memory/protocol';
import { PROTOCOL_VERSION } from '@lan-memory/protocol';
import {
  HEADER_PROBE_SIG,
  HEADER_PROBE_TS,
  computeProbeSignature,
} from '@lan-memory/core-kernel';

export function sanitizeProbeUrl(raw: string | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return undefined;
    }
    // Strictly keep scheme + host[:port] so workers cannot inject arbitrary paths/queries/fragments
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

export interface NodeMonitorOptions {
  heartbeatStaleMs?: number;
  probeTimeoutMs?: number;
  /** Optional provider returning a device's SHA-256 tokenHash for authenticated LAN /probe calls */
  getProbeSecret?: (machineId: string) => string | null;
}

/**
 * E02 & C06: Master Node State Machine & Active Health Prober.
 * Tracks ONLINE_IDLE / ONLINE_BUSY / SUSPECT / OFFLINE per paired machine.
 * Never blocks healthy machines when another machine is offline or hangs.
 */
export class NodeMonitor {
  private readonly nodes = new Map<string, NodeInfo>();
  private readonly heartbeatStaleMs: number;
  private readonly probeTimeoutMs: number;
  private readonly getProbeSecret?: (machineId: string) => string | null;
  public sleepActive = false;
  public flushRequested = false;

  constructor(options: NodeMonitorOptions = {}) {
    this.heartbeatStaleMs = options.heartbeatStaleMs ?? 45_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 4_000;
    this.getProbeSecret = options.getProbeSecret;
  }

  /**
   * Hydrates known paired devices from DeviceAuthStore on Master startup so
   * offline/revoked nodes remain visible immediately after a Master restart.
   */
  public hydrateFromDevices(
    devices: Array<{
      machineId: string;
      role: NodeInfo['role'];
      relayPath: string[];
      revoked: boolean;
      createdAt: string;
    }>
  ): void {
    for (const dev of devices) {
      if (this.nodes.has(dev.machineId)) continue;
      this.nodes.set(dev.machineId, {
        machineId: dev.machineId,
        relayPath: dev.relayPath,
        role: dev.role,
        status: 'OFFLINE',
        activeSessions: 0,
        outboxDepth: 0,
        protocolVersion: PROTOCOL_VERSION,
        lastHeartbeatAt: dev.createdAt,
        lastSeenAt: dev.createdAt,
        revoked: dev.revoked,
      });
    }
  }

  public registerOrUpdateOnPair(
    machineId: string,
    role: NodeInfo['role'],
    relayPath: string[],
    protocolVersion: string,
    probeUrl?: string,
    capabilities?: string[]
  ): NodeInfo {
    const now = new Date().toISOString();
    const info: NodeInfo = {
      machineId,
      relayPath,
      role,
      status: 'ONLINE_IDLE',
      activeSessions: 0,
      outboxDepth: 0,
      protocolVersion,
      probeUrl: sanitizeProbeUrl(probeUrl),
      capabilities,
      lastHeartbeatAt: now,
      lastSeenAt: now,
      revoked: false,
    };
    this.nodes.set(machineId, info);
    return info;
  }

  public recordHeartbeat(
    req: HeartbeatRequest,
    currentRevision: string | null
  ): HeartbeatResponse {
    const now = new Date().toISOString();
    const prev = this.nodes.get(req.machineId);
    const updated: NodeInfo = {
      machineId: req.machineId,
      relayPath: prev?.relayPath ?? [req.machineId],
      role: prev?.role ?? 'worker',
      status: req.activeSessions > 0 ? 'ONLINE_BUSY' : req.status,
      activeSessions: req.activeSessions,
      outboxDepth: req.outboxDepth,
      protocolVersion: req.protocolVersion,
      probeUrl:
        req.probeUrl !== undefined
          ? sanitizeProbeUrl(req.probeUrl) ?? prev?.probeUrl
          : prev?.probeUrl,
      capabilities: req.capabilities ?? prev?.capabilities,
      lastHeartbeatAt: now,
      lastSeenAt: now,
      revoked: false,
    };
    this.nodes.set(req.machineId, updated);

    return {
      ok: true,
      serverTime: now,
      currentRevision,
      flushRequested: this.flushRequested,
      sleepActive: this.sleepActive,
    };
  }

  public markOffline(machineId: string, revoked?: boolean): void {
    const node = this.nodes.get(machineId);
    if (node) {
      node.status = 'OFFLINE';
      node.activeSessions = 0;
      if (revoked !== undefined) {
        node.revoked = revoked;
      }
    }
  }

  public removeNode(machineId: string): boolean {
    return this.nodes.delete(machineId);
  }

  public getNode(machineId: string): NodeInfo | undefined {
    return this.nodes.get(machineId);
  }

  public listNodes(): NodeInfo[] {
    return [...this.nodes.values()];
  }

  public listSuspectNodes(): NodeInfo[] {
    return [...this.nodes.values()].filter(
      (n) => n.status === 'SUSPECT' && !n.revoked
    );
  }

  /**
   * Sweep stale nodes: transitions nodes without heartbeat beyond threshold to SUSPECT/OFFLINE.
   */
  public sweepStaleNodes(nowMs = Date.now()): string[] {
    const transitioned: string[] = [];
    for (const node of this.nodes.values()) {
      if (node.status === 'OFFLINE') continue;
      const age = nowMs - Date.parse(node.lastHeartbeatAt);
      if (age > this.heartbeatStaleMs * 2) {
        node.status = 'OFFLINE';
        transitioned.push(node.machineId);
      } else if (age > this.heartbeatStaleMs) {
        node.status = 'SUSPECT';
        transitioned.push(node.machineId);
      }
    }
    return transitioned;
  }

  /**
   * Active Health Probe (E02 / C06):
   * Proactively asks a worker "what happened to token X?" when an expected handoff times out.
   * If the node is unreachable or times out, marks it OFFLINE immediately without blocking callers.
   */
  public async probeNode(
    machineId: string,
    token?: string
  ): Promise<{
    reachable: boolean;
    status: NodeStatus;
    response?: ProbeResponse;
    error?: string;
  }> {
    const node = this.nodes.get(machineId);
    if (!node) {
      return { reachable: false, status: 'OFFLINE', error: 'Unknown node' };
    }
    const safeBase = sanitizeProbeUrl(node.probeUrl);
    if (!safeBase) {
      node.status = 'OFFLINE';
      return {
        reachable: false,
        status: 'OFFLINE',
        error: 'No valid probeUrl registered for node',
      };
    }

    node.status = 'SUSPECT';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.probeTimeoutMs);
    try {
      const qs = token ? `?token=${encodeURIComponent(token)}` : '';
      const url = `${safeBase}/probe${qs}`;
      const headers: Record<string, string> = {};
      const secret = this.getProbeSecret?.(machineId);
      if (secret) {
        const ts = String(Date.now());
        headers[HEADER_PROBE_TS] = ts;
        headers[HEADER_PROBE_SIG] = computeProbeSignature(
          secret,
          ts,
          token ?? ''
        );
      }
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Probe HTTP ${res.status}`);
      }
      const data = (await res.json()) as ProbeResponse;
      const now = new Date().toISOString();
      node.status = data.activeSessions > 0 ? 'ONLINE_BUSY' : 'ONLINE_IDLE';
      node.activeSessions = data.activeSessions;
      node.outboxDepth = data.outboxDepth;
      node.lastSeenAt = now;
      node.lastHeartbeatAt = now;
      return { reachable: true, status: node.status, response: data };
    } catch (err) {
      node.status = 'OFFLINE';
      return {
        reachable: false,
        status: 'OFFLINE',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * E08 Sleep Idle Lease check: returns true only if zero online nodes are BUSY.
   */
  public areAllOnlineNodesIdle(): { idle: boolean; busyMachines: string[] } {
    const busyMachines: string[] = [];
    for (const node of this.nodes.values()) {
      if (node.status === 'ONLINE_BUSY' || node.activeSessions > 0) {
        if (node.status !== 'OFFLINE') {
          busyMachines.push(node.machineId);
        }
      }
    }
    return { idle: busyMachines.length === 0, busyMachines };
  }
}
