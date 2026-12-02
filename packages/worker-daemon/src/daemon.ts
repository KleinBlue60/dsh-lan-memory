import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  DeciderService,
  EventRecord,
  HeartbeatRequest,
  HeartbeatResponse,
  IngestBatchResponse,
  NodeRole,
  PairRedeemResponse,
  ProbeResponse,
  ProposalItem,
  ProposeLearningRequest,
  ProposeLearningResponse,
  SessionAttachResponse,
  SnapshotBundleResponse,
} from '@lan-memory/protocol';
import {
  PROTOCOL_VERSION,
  isSafeRelativePublishPath,
  sanitizeIdSegment,
} from '@lan-memory/protocol';
import {
  BaselineRedactor,
  HEADER_PROBE_SIG,
  HEADER_PROBE_TS,
  MemoryKernel,
  formatLocalDate,
  generateEventId,
  generateHandoffToken,
  generateSessionId,
  generateStepId,
  makeIdempotencyKey,
  resolvePrivacyScope,
  verifyProbeSignature,
} from '@lan-memory/core-kernel';
import { LocalOutbox } from './outbox.js';
import { ReadOnlySnapshotCache } from './readonly-sync.js';
import { ContextPager } from './context-pager.js';
import { MemoryMcpRetriever } from './mcp-retriever.js';
import { TranscriptWatcher } from './transcript-watcher.js';

export interface PluggableWorkerRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | '*';
  match: (pathname: string) => boolean;
  handle: (ctx: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    url: URL;
    daemon: WorkerDaemon;
    readJson: <T>() => Promise<T>;
    sendJson: (status: number, body: unknown) => void;
  }) => Promise<boolean> | boolean;
}

export interface WorkerDaemonComponents {
  redactor?: BaselineRedactor;
  outbox?: LocalOutbox;
  snapshotCache?: ReadOnlySnapshotCache;
  contextPager?: ContextPager;
  mcpRetriever?: MemoryMcpRetriever;
  transcriptWatcher?: TranscriptWatcher;
  /** Optional pluggable local HTTP route extensions */
  extraRoutes?: PluggableWorkerRoute[];
}

export interface WorkerDaemonConfig {
  machineId: string;
  role?: NodeRole;
  masterUrl: string;
  dataDir: string;
  localPort: number;
  localHost?: string;
  /** Optional dedicated LAN `/probe` listener port (keeps `/local/*` strictly on 127.0.0.1) */
  probePort?: number;
  probeHost?: string;
  /** Optional explicit LAN probe URL override */
  probeAdvertiseHost?: string;
  deviceToken?: string;
  heartbeatIntervalMs?: number;
  flushIntervalMs?: number;
  sessionIdleTimeoutMs?: number;
  localOnlyPatterns?: string[];
  /** Optional Antigravity plugin skills directory to export static base.md SKILL.md files (C10) */
  antigravitySkillsDir?: string;
  decider?: DeciderService;
  /** Pluggable component overrides for single-place replacement */
  components?: WorkerDaemonComponents;
}

interface ActiveSessionState {
  sessionId: string;
  headId: string | null;
  lastTailId: string | null;
  eventSeq: number;
  agentType: string;
  modelId: string;
  workspacePath?: string;
  lastActivityAt: number;
  inFlightTokens: Set<string>;
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function slugifyLearnTarget(input: string, maxLen = 36): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-')
    .slice(0, maxLen);
  if (ascii.length >= 2) return ascii;
  const hash = crypto.createHash('sha256').update(input).digest('hex').slice(0, 8);
  return `note-${hash}`;
}

function makeLearnProposalId(slug: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`learn:${slug}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`)
    .digest('hex')
    .slice(0, 8);
  const safeSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `prop_learn_${safeSlug || 'item'}_${hash}`;
}

function normalizeLearnModelFamily(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('qwen')) return 'qwen';
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('gemini')) return 'gemini';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('gpt')) return 'gpt';
  return slugifyLearnTarget(modelId, 20);
}

function isLoopbackHost(host: string): boolean {
  return (
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host === '::1' ||
    host === '::ffff:127.0.0.1'
  );
}

/**
 * Picks the best non-internal IPv4 LAN address for advertising `/probe`,
 * preferring interfaces in the same `/24` or `/16` subnet as `masterUrl`.
 */
export function detectLanIpv4ForMaster(masterUrl: string): string | null {
  let masterHost = '';
  try {
    masterHost = new URL(masterUrl).hostname;
  } catch {
    return null;
  }
  if (!masterHost || isLoopbackHost(masterHost)) {
    return null;
  }

  const masterParts = masterHost.split('.');
  const ifaces = os.networkInterfaces();
  const candidates: string[] = [];

  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        candidates.push(info.address);
      }
    }
  }
  if (candidates.length === 0) return null;

  if (masterParts.length === 4) {
    const prefix24 = `${masterParts[0]}.${masterParts[1]}.${masterParts[2]}.`;
    const same24 = candidates.find((ip) => ip.startsWith(prefix24));
    if (same24) return same24;

    const prefix16 = `${masterParts[0]}.${masterParts[1]}.`;
    const same16 = candidates.find((ip) => ip.startsWith(prefix16));
    if (same16) return same16;
  }

  return candidates[0];
}

/**
 * Local Worker Daemon (`memd`):
 * - Embeds Cordis MemoryKernel with dynamic `masterLink` service (E13)
 * - Persists all events/paging/hits/proposals into local SQLite WAL Outbox with poison-pill DLQ (E05 / C05)
 * - Runs bidirectional app-level heartbeat + answers authenticated Master active probes (E02 / C06)
 * - Syncs verified SHA-256 read-only memory snapshots & auto-repairs local tampering (C01)
 * - Hosts local control/hook API strictly on 127.0.0.1, ContextPager, 4-level MCP Retriever, and `/learn` proposal pipeline
 */
export class WorkerDaemon {
  public readonly kernel: MemoryKernel;
  public readonly redactor: BaselineRedactor;
  public readonly outbox: LocalOutbox;
  public readonly snapshotCache: ReadOnlySnapshotCache;
  public readonly contextPager: ContextPager;
  public readonly mcpRetriever: MemoryMcpRetriever;
  public readonly transcriptWatcher: TranscriptWatcher;

  private deviceToken: string | null;
  private localServer: http.Server | null = null;
  private probeServer: http.Server | null = null;
  private actualPort: number;
  private actualProbePort: number | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushInFlight: Promise<IngestBatchResponse | null> | null = null;
  private masterOnline = false;
  private flushCountSincePrune = 0;
  private readonly activeSessions = new Map<string, ActiveSessionState>();
  private readonly detectedModels = new Map<string, string>();
  private readonly extraRoutes: PluggableWorkerRoute[] = [];

  constructor(public readonly config: WorkerDaemonConfig) {
    this.actualPort = config.localPort;
    this.deviceToken = config.deviceToken ?? null;
    const comps = config.components ?? {};
    if (comps.extraRoutes) {
      this.extraRoutes.push(...comps.extraRoutes);
    }
    this.redactor = comps.redactor ?? new BaselineRedactor();
    this.kernel = new MemoryKernel({
      redactor: this.redactor,
      decider: config.decider,
    });
    this.outbox =
      comps.outbox ?? new LocalOutbox(path.join(config.dataDir, 'outbox.db'));
    this.snapshotCache =
      comps.snapshotCache ??
      new ReadOnlySnapshotCache(path.join(config.dataDir, 'readonly_cache'));
    this.contextPager =
      comps.contextPager ??
      new ContextPager(
        path.join(config.dataDir, 'pages'),
        config.machineId,
        (snap) => this.outbox.enqueuePagingSnapshot(snap)
      );
    this.mcpRetriever =
      comps.mcpRetriever ??
      new MemoryMcpRetriever({
        machineId: config.machineId,
        snapshotCache: this.snapshotCache,
        contextPager: this.contextPager,
        fetchRawFromMaster: (m, s, e) =>
          this.fetchFromMaster(
            `/api/raw/${encodeURIComponent(m)}/${encodeURIComponent(s)}/${encodeURIComponent(e)}`
          ),
        fetchChainFromMaster: (m, s, e) =>
          this.fetchFromMaster(
            `/api/chain/${encodeURIComponent(m)}/${encodeURIComponent(s)}/${encodeURIComponent(e)}`
          ),
        proposeLearning: (input) => this.proposeLearning(input),
        onMemoryHit: (hit) => this.outbox.enqueueMemoryHit(hit),
      });
    this.transcriptWatcher =
      comps.transcriptWatcher ??
      new TranscriptWatcher((ev) => this.captureEvent(ev), {
        cursorStore: this.outbox,
        onModelDetected: (sessionId, modelId) => {
          this.detectedModels.set(sessionId, modelId);
          const sess = this.activeSessions.get(sessionId);
          if (sess) {
            sess.modelId = modelId;
          }
        },
      });

    // Expose swappable peripheral components on Cordis kernel (leaving Hard Core `redactor` protected per C03)
    this.kernel.providePluggableService('outbox', this.outbox);
    this.kernel.providePluggableService('snapshotCache', this.snapshotCache);
    this.kernel.providePluggableService('contextPager', this.contextPager);
    this.kernel.providePluggableService('mcpRetriever', this.mcpRetriever);
  }

  public registerRoute(route: PluggableWorkerRoute): () => void {
    this.extraRoutes.push(route);
    return () => {
      const idx = this.extraRoutes.indexOf(route);
      if (idx >= 0) this.extraRoutes.splice(idx, 1);
    };
  }

  public get localUrl(): string {
    const host = this.config.localHost ?? '127.0.0.1';
    return `http://${host}:${this.actualPort}`;
  }

  public get probeUrl(): string {
    if (this.actualProbePort !== null) {
      const advertiseHost =
        this.config.probeAdvertiseHost ??
        detectLanIpv4ForMaster(this.config.masterUrl) ??
        '127.0.0.1';
      return `http://${advertiseHost}:${this.actualProbePort}`;
    }
    return this.localUrl;
  }

  public get token(): string | null {
    return this.deviceToken;
  }

  public isMasterOnline(): boolean {
    return this.masterOnline;
  }

  private setMasterLinkState(online: boolean): void {
    if (online === this.masterOnline) return;
    this.masterOnline = online;
    if (online) {
      this.kernel.providePluggableService('masterLink', {
        online: true,
        masterUrl: this.config.masterUrl,
      });
    } else {
      this.kernel.revokePluggableService('masterLink');
    }
  }

  public async pairWithMaster(pairingCode: string): Promise<PairRedeemResponse> {
    const res = await fetch(
      `${this.config.masterUrl.replace(/\/$/, '')}/api/pair/redeem`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode,
          machineId: this.config.machineId,
          role: this.config.role ?? 'worker',
          probeUrl: this.probeUrl,
        }),
      }
    );
    if (!res.ok) {
      throw new Error(`Pairing failed (HTTP ${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as PairRedeemResponse;
    this.deviceToken = data.token;
    this.setMasterLinkState(true);
    if (data.currentRevision) {
      await this.syncSnapshot();
    }
    return data;
  }

  private async fetchFromMaster(apiPath: string): Promise<unknown> {
    if (!this.deviceToken) throw new Error('Worker not paired with Master');
    const res = await fetch(
      `${this.config.masterUrl.replace(/\/$/, '')}${apiPath}`,
      {
        method: 'GET',
        headers: { authorization: `Bearer ${this.deviceToken}` },
      }
    );
    if (!res.ok) {
      throw new Error(`Master GET ${apiPath} failed (${res.status})`);
    }
    return res.json();
  }

  /**
   * Evicts stale sessions & idle transcript watchers so crashed IDE tabs cannot hold ONLINE_BUSY forever.
   */
  public cleanupStaleSessions(nowMs = Date.now()): number {
    const maxIdle = this.config.sessionIdleTimeoutMs ?? 30 * 60_000;
    let cleaned = 0;
    for (const [sid, sess] of [...this.activeSessions.entries()]) {
      if (nowMs - sess.lastActivityAt > maxIdle) {
        this.transcriptWatcher.markTurnStopped(sid, 'IDLE_TIMEOUT');
        this.activeSessions.delete(sid);
        cleaned += 1;
      }
    }
    this.transcriptWatcher.evictIdleWatchers(maxIdle * 2, nowMs);
    return cleaned;
  }

  /**
   * E02: Bidirectional application-level heartbeat (solves Windows laptop sleep TCP half-open freeze).
   * Also runs periodic integrity self-repair and stale session cleanup.
   */
  public async sendHeartbeat(timeoutMs = 5000): Promise<HeartbeatResponse | null> {
    this.cleanupStaleSessions();
    if (!this.deviceToken) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload: HeartbeatRequest = {
        protocolVersion: PROTOCOL_VERSION,
        machineId: this.config.machineId,
        status: this.activeSessions.size > 0 ? 'ONLINE_BUSY' : 'ONLINE_IDLE',
        activeSessions: this.activeSessions.size,
        outboxDepth: this.outbox.getPendingCount(),
        probeUrl: this.probeUrl,
        timestamp: new Date().toISOString(),
      };
      const res = await fetch(
        `${this.config.masterUrl.replace(/\/$/, '')}/api/heartbeat`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.deviceToken}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );
      if (!res.ok) {
        this.setMasterLinkState(false);
        return null;
      }
      const data = (await res.json()) as HeartbeatResponse;
      this.setMasterLinkState(true);

      if (data.flushRequested) {
        await this.flushOutbox(50, true);
      }

      const integrity = this.snapshotCache.checkIntegrity();
      if (
        !integrity.intact ||
        (data.currentRevision &&
          data.currentRevision !== this.snapshotCache.getCurrentRevision())
      ) {
        await this.syncSnapshot(!integrity.intact);
      }
      return data;
    } catch {
      this.setMasterLinkState(false);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async postIngestRequest(
    events: EventRecord[],
    pagingSnapshots: ReturnType<LocalOutbox['getPendingBatch']>['pagingSnapshots'],
    memoryHits: ReturnType<LocalOutbox['getPendingBatch']>['memoryHits'],
    requestTimeoutMs = 10_000
  ): Promise<
    | { ok: true; data: IngestBatchResponse }
    | { ok: false; status: number; errorText: string }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const res = await fetch(
        `${this.config.masterUrl.replace(/\/$/, '')}/api/events/ingest`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.deviceToken}`,
          },
          body: JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            machineId: this.config.machineId,
            events,
            pagingSnapshots,
            memoryHits,
          }),
          signal: controller.signal,
        }
      );
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          errorText: await res.text().catch(() => `HTTP ${res.status}`),
        };
      }
      return { ok: true, data: (await res.json()) as IngestBatchResponse };
    } finally {
      clearTimeout(timer);
    }
  }

  private async flushQueuedProposals(
    drainAll = false,
    requestTimeoutMs = 10_000
  ): Promise<number> {
    if (!this.deviceToken) return 0;
    const maxRounds = drainAll ? 20 : 1;
    let totalAcked = 0;
    let anyAutoPublished = false;

    for (let round = 0; round < maxRounds; round++) {
      const queued = this.outbox.getPendingProposals(20);
      if (queued.length === 0) break;

      const ackedIds: string[] = [];
      let hitNetworkFailure = false;
      for (const proposal of queued) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
        try {
          const res = await fetch(
            `${this.config.masterUrl.replace(/\/$/, '')}/api/proposals/propose`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${this.deviceToken}`,
              },
              body: JSON.stringify({
                protocolVersion: PROTOCOL_VERSION,
                machineId: this.config.machineId,
                proposal,
              }),
              signal: controller.signal,
            }
          );
          if (res.ok) {
            const respData = (await res.json().catch(() => ({}))) as {
              status?: string;
              autoPublished?: boolean;
            };
            if (
              respData.status === 'published' ||
              respData.autoPublished === true
            ) {
              anyAutoPublished = true;
            }
            ackedIds.push(proposal.proposalId);
          } else if (res.status === 400 || res.status === 409) {
            // Permanently invalid or already reviewed; log and remove so queue cannot wedge forever
            const errBody = await res.text().catch(() => `HTTP ${res.status}`);
            console.warn(
              `[memd] Dropping permanently rejected queued proposal ${proposal.proposalId} (HTTP ${res.status}): ${errBody.slice(0, 200)}`
            );
            ackedIds.push(proposal.proposalId);
          }
        } catch {
          hitNetworkFailure = true;
          break; // Master offline again
        } finally {
          clearTimeout(timer);
        }
      }
      if (ackedIds.length > 0) {
        this.outbox.markProposalsAcked(ackedIds);
        totalAcked += ackedIds.length;
      }
      if (hitNetworkFailure || queued.length < 20 || ackedIds.length === 0) {
        break;
      }
    }
    if (anyAutoPublished) {
      await this.syncSnapshot(false, Math.min(requestTimeoutMs, 3000)).catch(
        () => {}
      );
    }
    return totalAcked;
  }

  /**
   * E05 & C05: Flushes local SQLite WAL outbox batches idempotently to Master.
   * - Serialized via single-flight guard so concurrent timer/heartbeat/learn flushes never race.
   * - Isolates HTTP 400 poison-pill events into `outbox_dead_letters` so healthy events never block.
   * - Supports `drainAll=true` loop to drain >50 backlogged events/snapshots/hits/proposals.
   * - Flushes offline-queued `/learn` proposals and periodically prunes acked rows.
   */
  public async flushOutbox(
    batchLimit = 50,
    drainAll = false,
    requestTimeoutMs = 10_000
  ): Promise<IngestBatchResponse | null> {
    if (!this.deviceToken) return null;
    if (this.flushInFlight) {
      const prev = await this.flushInFlight;
      if (!drainAll) return prev;
    }

    const run = this.flushOutboxInternal(batchLimit, drainAll, requestTimeoutMs);
    this.flushInFlight = run;
    try {
      return await run;
    } finally {
      if (this.flushInFlight === run) {
        this.flushInFlight = null;
      }
    }
  }

  private async flushOutboxInternal(
    batchLimit: number,
    drainAll: boolean,
    requestTimeoutMs: number
  ): Promise<IngestBatchResponse | null> {
    const maxIterations = drainAll ? 50 : 1;
    let combined: IngestBatchResponse | null = null;

    for (let iter = 0; iter < maxIterations; iter++) {
      const batch = this.outbox.getPendingBatch(batchLimit);
      if (
        batch.events.length === 0 &&
        batch.pagingSnapshots.length === 0 &&
        batch.memoryHits.length === 0
      ) {
        await this.flushQueuedProposals(drainAll, requestTimeoutMs);
        break;
      }

      try {
        const resp = await this.postIngestRequest(
          batch.events,
          batch.pagingSnapshots,
          batch.memoryHits,
          requestTimeoutMs
        );

        let iterData: IngestBatchResponse | null = null;

        if (resp.ok) {
          this.setMasterLinkState(true);
          iterData = resp.data;
          const ackedEvents = [
            ...resp.data.acceptedIds,
            ...resp.data.duplicateIds,
          ];
          const ackedPaging = batch.pagingSnapshots.map((p) => p.idempotencyKey);
          const ackedHits = batch.memoryHits.map((h) => h.idempotencyKey);
          this.outbox.markAcked(ackedEvents, ackedPaging, ackedHits);
        } else if (resp.status === 400 && batch.events.length > 0) {
          // Poison-pill isolation: retry events individually and quarantine HTTP 400 offenders into DLQ
          this.setMasterLinkState(true);
          const agg: IngestBatchResponse = {
            acceptedIds: [],
            duplicateIds: [],
            hostSeqMap: {},
            linkStates: {},
            stitchedIds: [],
          };
          for (const ev of batch.events) {
            const single = await this.postIngestRequest(
              [ev],
              [],
              [],
              requestTimeoutMs
            );
            if (single.ok) {
              agg.acceptedIds.push(...single.data.acceptedIds);
              agg.duplicateIds.push(...single.data.duplicateIds);
              Object.assign(agg.hostSeqMap, single.data.hostSeqMap);
              Object.assign(agg.linkStates, single.data.linkStates);
              agg.stitchedIds.push(...single.data.stitchedIds);
              this.outbox.markAcked(
                [...single.data.acceptedIds, ...single.data.duplicateIds],
                [],
                []
              );
            } else if (single.status === 400) {
              this.outbox.moveEventsToDeadLetter(
                [ev.idempotencyKey],
                single.errorText
              );
            } else {
              this.setMasterLinkState(false);
              return combined;
            }
          }
          // Flush paging & hits separately if any existed in the poisoned batch
          if (batch.pagingSnapshots.length > 0 || batch.memoryHits.length > 0) {
            const metaRes = await this.postIngestRequest(
              [],
              batch.pagingSnapshots,
              batch.memoryHits,
              requestTimeoutMs
            );
            if (metaRes.ok) {
              this.outbox.markAcked(
                [],
                batch.pagingSnapshots.map((p) => p.idempotencyKey),
                batch.memoryHits.map((h) => h.idempotencyKey)
              );
            }
          }
          iterData = agg;
        } else {
          this.setMasterLinkState(false);
          return combined;
        }

        if (iterData) {
          if (!combined) {
            combined = {
              acceptedIds: [...iterData.acceptedIds],
              duplicateIds: [...iterData.duplicateIds],
              hostSeqMap: { ...iterData.hostSeqMap },
              linkStates: { ...iterData.linkStates },
              stitchedIds: [...iterData.stitchedIds],
            };
          } else {
            combined.acceptedIds.push(...iterData.acceptedIds);
            combined.duplicateIds.push(...iterData.duplicateIds);
            Object.assign(combined.hostSeqMap, iterData.hostSeqMap);
            Object.assign(combined.linkStates, iterData.linkStates);
            combined.stitchedIds.push(...iterData.stitchedIds);
          }

          this.flushCountSincePrune += 1;
          if (this.flushCountSincePrune >= 10) {
            this.outbox.pruneAcked();
            this.flushCountSincePrune = 0;
          }
        }

        // Flush any queued /learn proposals right after anchor events land on Master
        await this.flushQueuedProposals(drainAll, requestTimeoutMs);

        if (
          batch.events.length < batchLimit &&
          batch.pagingSnapshots.length < batchLimit &&
          batch.memoryHits.length < batchLimit
        ) {
          break;
        }
      } catch {
        this.setMasterLinkState(false);
        return combined;
      }
    }

    return combined;
  }

  /**
   * C01 & C10: Pulls current read-only snapshot from Master, verifies SHA-256 hashes,
   * auto-repairs any local tampering, and exports static model-agnostic base.md skills.
   */
  public async syncSnapshot(
    force = false,
    timeoutMs = 10_000
  ): Promise<{
    synced: boolean;
    repaired: boolean;
    revision: string | null;
  }> {
    if (!this.deviceToken) {
      return { synced: false, repaired: false, revision: null };
    }
    const integrity = this.snapshotCache.checkIntegrity();
    const needsRepair = !integrity.intact;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(
        `${this.config.masterUrl.replace(/\/$/, '')}/api/snapshot/current`,
        {
          method: 'GET',
          headers: { authorization: `Bearer ${this.deviceToken}` },
          signal: controller.signal,
        }
      );
      if (!res.ok) {
        return {
          synced: false,
          repaired: false,
          revision: this.snapshotCache.getCurrentRevision(),
        };
      }
      const bundle = (await res.json()) as {
        manifest: SnapshotBundleResponse['manifest'] | null;
        files: Record<string, string>;
      };
      if (!bundle.manifest) {
        return { synced: false, repaired: false, revision: null };
      }

      if (
        !force &&
        !needsRepair &&
        bundle.manifest.revision === this.snapshotCache.getCurrentRevision()
      ) {
        return {
          synced: false,
          repaired: false,
          revision: bundle.manifest.revision,
        };
      }

      this.snapshotCache.applyBundle({
        manifest: bundle.manifest,
        files: bundle.files,
      });

      if (this.config.antigravitySkillsDir) {
        this.snapshotCache.exportStaticBaseSkills(
          this.config.antigravitySkillsDir
        );
      }

      return {
        synced: true,
        repaired: needsRepair,
        revision: bundle.manifest.revision,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * E03: Start a session in Standalone or Cross-Machine Attach mode.
   */
  public async startSession(opts: {
    sessionId?: string;
    agentType: string;
    modelId: string;
    workspacePath?: string;
    transcriptPath?: string;
    mode?: 'standalone' | 'attach';
    targetEventRef?: { machineId: string; sessionId: string; eventId: string };
    targetTailId?: string;
  }): Promise<ActiveSessionState> {
    let sessionId = opts.sessionId
      ? sanitizeIdSegment(opts.sessionId, 's', 64)
      : generateSessionId();
    let headId: string | null = null;

    if (opts.mode === 'attach' && this.deviceToken) {
      try {
        const res = await fetch(
          `${this.config.masterUrl.replace(/\/$/, '')}/api/sessions/attach`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${this.deviceToken}`,
            },
            body: JSON.stringify({
              protocolVersion: PROTOCOL_VERSION,
              machineId: this.config.machineId,
              mode: 'attach',
              targetEventRef: opts.targetEventRef,
              targetTailId: opts.targetTailId,
            }),
          }
        );
        if (res.ok) {
          const data = (await res.json()) as SessionAttachResponse;
          if (!opts.sessionId) sessionId = data.sessionId;
          headId = data.headId;
        }
      } catch {
        // Fallback to direct tailId if offline
        headId = opts.targetTailId ?? null;
      }
    } else if (opts.targetTailId) {
      headId = opts.targetTailId;
    }

    const existing = this.activeSessions.get(sessionId);
    const detected = this.detectedModels.get(sessionId);
    const resolvedModel =
      opts.modelId && opts.modelId.toLowerCase() !== 'auto'
        ? opts.modelId
        : detected ?? existing?.modelId ?? opts.modelId;

    const state: ActiveSessionState = {
      sessionId,
      headId: existing?.headId ?? headId,
      lastTailId: existing?.lastTailId ?? headId,
      eventSeq: existing?.eventSeq ?? 0,
      agentType: opts.agentType,
      modelId: resolvedModel,
      workspacePath: opts.workspacePath ?? existing?.workspacePath,
      lastActivityAt: Date.now(),
      inFlightTokens: existing?.inFlightTokens ?? new Set(headId ? [headId] : []),
    };
    this.activeSessions.set(sessionId, state);
    if (opts.transcriptPath) {
      this.transcriptWatcher.watchSession({
        sessionId,
        transcriptPath: opts.transcriptPath,
        modelId: resolvedModel,
        workspacePath: opts.workspacePath,
      });
    }
    return state;
  }

  /**
   * Marks a session turn finished (idle). For Antigravity multi-turn conversations,
   * drains transcript WITHOUT destroying the watcher cursor unless `dispose: true` is passed.
   */
  public endSession(
    sessionId: string,
    terminationReason?: string,
    error?: string,
    opts?: { transcriptPath?: string; modelId?: string; dispose?: boolean }
  ): void {
    const safeSid = sanitizeIdSegment(sessionId, 's', 64);
    if (opts?.transcriptPath) {
      this.transcriptWatcher.ensureWatching({
        sessionId: safeSid,
        transcriptPath: opts.transcriptPath,
        modelId: opts.modelId,
      });
    }
    if (opts?.dispose) {
      this.transcriptWatcher.stopSession(safeSid, terminationReason, error);
    } else {
      this.transcriptWatcher.markTurnStopped(safeSid, terminationReason, error);
    }
    this.activeSessions.delete(safeSid);
  }

  /**
   * E04 & E05 & C12: Hard-core capture entry point — redacts secrets, tags LOCAL_ONLY,
   * stamps short IDs/handoff tokens, and writes directly to SQLite WAL Outbox.
   */
  public captureEvent(input: {
    sessionId: string;
    parentSessionId?: string;
    subagentRole?: string;
    eventId?: string;
    headId?: string | null;
    tailId?: string | null;
    tailStatus: EventRecord['tailStatus'];
    agentType: string;
    modelId: string;
    capturedBy: string;
    workspacePath?: string;
    durationMs: number;
    signals: EventRecord['signals'];
    steps: EventRecord['steps'];
  }): EventRecord {
    const safeSessionId = sanitizeIdSegment(input.sessionId, 's', 64);
    const safeParentSessionId =
      typeof input.parentSessionId === 'string' && input.parentSessionId.trim()
        ? sanitizeIdSegment(input.parentSessionId, 's', 64)
        : undefined;
    const sess = this.activeSessions.get(safeSessionId);
    if (sess) {
      sess.lastActivityAt = Date.now();
    }
    const eventSeq = sess ? ++sess.eventSeq : 1;
    const eventId = input.eventId
      ? sanitizeIdSegment(input.eventId, 'e', 64)
      : generateEventId(eventSeq);
    const headId =
      input.headId !== undefined ? input.headId : (sess?.lastTailId ?? null);
    const tailId =
      input.tailId !== undefined
        ? input.tailId
        : input.tailStatus === 'HANDOFF'
          ? generateHandoffToken()
          : null;

    if (sess) {
      sess.lastTailId = tailId;
      if (tailId) sess.inFlightTokens.add(tailId);
    }

    const privacyScope = resolvePrivacyScope(
      input.workspacePath ?? sess?.workspacePath,
      this.config.localOnlyPatterns ?? []
    );

    const redactedSteps = input.steps.map((step) => ({
      ...step,
      contentRedacted: step.contentRedacted
        ? this.redactor.redactString(step.contentRedacted)
        : undefined,
      errorMessage: step.errorMessage
        ? this.redactor.redactString(step.errorMessage)
        : undefined,
      inputRedacted: this.redactor.redactUnknown(step.inputRedacted),
      outputRedacted: this.redactor.redactUnknown(step.outputRedacted),
    }));

    const resolvedModelId =
      input.modelId && input.modelId.toLowerCase() !== 'auto'
        ? input.modelId
        : this.detectedModels.get(safeSessionId) ?? sess?.modelId ?? input.modelId;

    const event: EventRecord = {
      schemaVersion: '1.0',
      protocolVersion: PROTOCOL_VERSION,
      idempotencyKey: makeIdempotencyKey(
        this.config.machineId,
        safeSessionId,
        eventId
      ),
      machineId: this.config.machineId,
      relayPath: [this.config.machineId],
      sessionId: safeSessionId,
      ...(safeParentSessionId && safeParentSessionId !== safeSessionId
        ? { parentSessionId: safeParentSessionId }
        : {}),
      ...(typeof input.subagentRole === 'string' && input.subagentRole.trim()
        ? { subagentRole: input.subagentRole.trim().slice(0, 80) }
        : {}),
      eventId,
      headId,
      tailId,
      tailStatus: input.tailStatus,
      agentType: input.agentType,
      modelId: resolvedModelId,
      privacyScope,
      workspaceTag: input.workspacePath ?? sess?.workspacePath,
      capturedBy: input.capturedBy,
      localStartedAt: new Date().toISOString(),
      durationMs: Math.max(0, Math.round(input.durationMs)),
      signals: input.signals,
      steps: redactedSteps,
    };

    // Pass through Cordis capture pipeline (waterfall middleware) if plugins extend it
    const finalEvent = this.kernel.ctx.waterfall(
      'event/capture-pipeline',
      event,
      () => event
    );

    this.outbox.enqueueEvent(finalEvent);
    return finalEvent;
  }

  /**
   * Wave 3: End-to-End `/learn` -> NAS Consolidation & Proposal Pipeline (C01 + C12 + C14).
   * 1. Writes a real `capturedBy: 'explicit-learn'` raw anchor event into WAL Outbox (providing C14 evidenceRef).
   * 2. Redacts all fields via Hard Core redactor and constructs a pending ProposalItem.
   * 3. Flushes the anchor event to NAS Master and submits the proposal to `POST /api/proposals/propose`.
   * 4. If Master is offline, queues the proposal durably in SQLite `outbox_proposals` for automatic upload on reconnect.
   */
  public async proposeLearning(
    input: ProposeLearningRequest
  ): Promise<ProposeLearningResponse> {
    if (!input || !input.kind || !input.title?.trim() || !input.content?.trim()) {
      throw new Error(
        'memory_propose_learning requires kind, title, summary, and content'
      );
    }

    const validKinds = new Set([
      'decision',
      'pitfall',
      'verified',
      'skill_base',
      'skill_model_overlay',
      'timeline_entry',
    ]);
    if (!validKinds.has(input.kind)) {
      throw new Error(`Unsupported proposal kind: ${String(input.kind)}`);
    }

    const slug = slugifyLearnTarget(
      input.targetSlug?.trim() || input.skillName?.trim() || input.title
    );
    const today = formatLocalDate();

    let targetPath = input.targetPath?.trim();
    let skillName = input.skillName
      ? slugifyLearnTarget(input.skillName, 32)
      : undefined;
    let modelFamily = input.modelFamily
      ? normalizeLearnModelFamily(input.modelFamily)
      : undefined;

    if (!targetPath) {
      switch (input.kind) {
        case 'decision':
          targetPath = `topics/decisions/${slug}.md`;
          break;
        case 'pitfall':
          targetPath = `topics/pitfalls/${slug}.md`;
          break;
        case 'verified':
          targetPath = `topics/verified/${slug}.md`;
          break;
        case 'skill_base':
          skillName = skillName || slug;
          targetPath = `skills/${skillName}/base.md`;
          break;
        case 'skill_model_overlay':
          skillName = skillName || slug;
          modelFamily =
            modelFamily ||
            normalizeLearnModelFamily(input.modelId || 'general');
          targetPath = `skills/${skillName}/models/${modelFamily}.md`;
          break;
        case 'timeline_entry':
          targetPath = `timeline/${today}.md`;
          break;
      }
    }

    if (!targetPath || !isSafeRelativePublishPath(targetPath)) {
      throw new Error(`Invalid targetPath for learning proposal: ${targetPath}`);
    }

    const redactedTitle = this.redactor.redactString(input.title.trim());
    const redactedSummary = this.redactor.redactString(
      (input.summary?.trim() || input.title.trim()).slice(0, 300)
    );
    const redactedContent = this.redactor.redactString(input.content.trim());

    const learnSessionId = input.sessionId
      ? sanitizeIdSegment(input.sessionId, 'learn', 64)
      : sanitizeIdSegment(`learn_${today.replace(/-/g, '')}`, 'learn', 64);
    const learnEventId = sanitizeIdSegment(
      `e_lrn_${crypto.randomBytes(3).toString('hex')}`,
      'e',
      64
    );
    const modelId = input.modelId?.trim() || 'explicit-learn';

    // 1. Write verifiable C14 raw anchor event into WAL Outbox
    const anchorEvent = this.captureEvent({
      sessionId: learnSessionId,
      eventId: learnEventId,
      headId: null,
      tailId: null,
      tailStatus: 'DONE',
      agentType: 'learn',
      modelId,
      capturedBy: 'explicit-learn',
      workspacePath: input.workspacePath,
      durationMs: 1,
      signals: {
        hasError: input.kind === 'pitfall',
        retryCount: 0,
        userInterrupted: false,
        userCorrected: true,
      },
      steps: [
        {
          stepId: generateStepId(1),
          kind: 'assistant_text',
          startedAt: new Date().toISOString(),
          durationMs: 1,
          modelId,
          toolName: 'memory_propose_learning',
          status: 'ok',
          contentRedacted: `# [/learn] ${redactedTitle}\n\nSummary: ${redactedSummary}\nTarget: ${targetPath}\n\n${redactedContent}`,
        },
      ],
    });

    const evidenceRef = {
      machineId: anchorEvent.machineId,
      sessionId: anchorEvent.sessionId,
      eventId: anchorEvent.eventId,
    };

    const featureTags = [
      ...new Set(
        [
          ...(input.featureTags ?? []),
          slug,
          input.kind,
          'learn',
        ]
          .map((t) => String(t).trim().toLowerCase())
          .filter(Boolean)
      ),
    ];

    const proposalId = makeLearnProposalId(slug);
    const proposal: ProposalItem = {
      proposalId,
      kind: input.kind,
      title: redactedTitle,
      summary: redactedSummary,
      content: redactedContent,
      featureTags,
      targetPath,
      operation: 'upsert',
      skillName,
      modelFamily,
      evidenceRefs: [evidenceRef],
      confidence: 0.95,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };

    const reviewUrl = `${this.config.masterUrl.replace(/\/$/, '')}/review`;

    // 2. Attempt immediate drain of outbox (ensuring anchor event lands on Master even under >50 backlog)
    //    and direct submit to NAS Master. Skip second fetch if Master was already unreachable during flush!
    if (this.deviceToken) {
      await this.flushOutbox(50, true, 10_000);
      if (this.masterOnline) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        try {
          const res = await fetch(
            `${this.config.masterUrl.replace(/\/$/, '')}/api/proposals/propose`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${this.deviceToken}`,
              },
              body: JSON.stringify({
                protocolVersion: PROTOCOL_VERSION,
                machineId: this.config.machineId,
                proposal,
              }),
              signal: controller.signal,
            }
          );
          if (res.ok) {
            this.setMasterLinkState(true);
            const respData = (await res.json().catch(() => ({}))) as {
              status?: string;
              autoPublished?: boolean;
              publishedRevision?: string;
              autoPublishNote?: string;
            };
            const isPublished =
              respData.status === 'published' || respData.autoPublished === true;
            if (isPublished) {
              // Best-effort immediate cache refresh so newly auto-published memory is recallable right away
              await this.syncSnapshot(false, 2500).catch(() => {});
            }
            return {
              ok: true,
              proposalId,
              targetPath,
              status: isPublished ? 'published' : 'pending',
              publishedRevision: isPublished
                ? respData.publishedRevision
                : undefined,
              autoPublishNote: respData.autoPublishNote,
              queuedOffline: false,
              evidenceRef,
              reviewUrl,
            };
          }
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
            const errText = await res.text().catch(() => `HTTP ${res.status}`);
            return {
              ok: false,
              proposalId,
              targetPath,
              status: 'rejected',
              queuedOffline: false,
              evidenceRef,
              reviewUrl,
              error: `Master rejected proposal (${res.status}): ${errText.slice(0, 300)}`,
            };
          }
        } catch {
          this.setMasterLinkState(false);
        } finally {
          clearTimeout(timer);
        }
      }
    }

    // 3. Offline fallback: durably queue proposal in SQLite WAL for automatic replay when Master reconnects
    this.outbox.enqueueProposal(proposal);
    return {
      ok: true,
      proposalId,
      targetPath,
      status: 'queued_offline',
      queuedOffline: true,
      evidenceRef,
      reviewUrl,
    };
  }

  /**
   * E07 & C09 & C10: Hybrid Prefetch + Dynamic Model Skill Overlay for Antigravity PreInvocation.
   * Resolves `"modelName": "auto"` using detected PLANNER_RESPONSE.model when available.
   */
  public async prefetchForAntigravity(params: {
    conversationId: string;
    sessionId?: string;
    userInput: string;
    modelName: string;
    transcriptPath?: string;
    workspacePath?: string;
    includeSkillOverlays?: boolean;
  }): Promise<Array<{ key: string; text: string }>> {
    const derivedSessionId = params.sessionId
      ? sanitizeIdSegment(params.sessionId, 'ag', 64)
      : sanitizeIdSegment(
          `ag_${params.conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`,
          'ag',
          64
        );

    // Ensure lazy transcript attachment on PreInvocation!
    if (params.transcriptPath) {
      this.transcriptWatcher.ensureWatching({
        sessionId: derivedSessionId,
        transcriptPath: params.transcriptPath,
        modelId: params.modelName,
        workspacePath: params.workspacePath,
      });
    } else {
      this.transcriptWatcher.ensureWatching({ sessionId: derivedSessionId });
    }

    // Resolve "auto" modelName from TranscriptWatcher's detected PLANNER_RESPONSE.model
    const effectiveModel =
      params.modelName && params.modelName.toLowerCase() !== 'auto'
        ? params.modelName
        : this.detectedModels.get(derivedSessionId) ??
          this.transcriptWatcher.getDetectedModel(derivedSessionId) ??
          params.modelName;

    // Mark session active during the upcoming turn
    const sess = this.activeSessions.get(derivedSessionId);
    if (sess) {
      sess.lastActivityAt = Date.now();
      if (effectiveModel && effectiveModel.toLowerCase() !== 'auto') {
        sess.modelId = effectiveModel;
      }
    } else if (params.transcriptPath) {
      this.activeSessions.set(derivedSessionId, {
        sessionId: derivedSessionId,
        headId: null,
        lastTailId: null,
        eventSeq: 0,
        agentType: 'antigravity',
        modelId: effectiveModel || 'auto',
        workspacePath: params.workspacePath,
        lastActivityAt: Date.now(),
        inFlightTokens: new Set(),
      });
    }

    if (!params.userInput?.trim()) {
      return [];
    }

    const decider = this.kernel.ctx.decider;
    const candidates: Array<{ key: string; text: string; score: number }> = [];

    // 1. Check curated pitfalls, decisions & verified fixes via System-1 decider
    const topicFiles = [
      ...this.snapshotCache.listPaths('topics/pitfalls/'),
      ...this.snapshotCache.listPaths('topics/decisions/'),
      ...this.snapshotCache.listPaths('topics/verified/'),
    ];
    for (const rel of topicFiles) {
      const content = this.snapshotCache.readFile(rel);
      if (!content) continue;
      const res = await decider.noul(
        `记忆摘要 (${rel}): ${content.slice(0, 400)}`,
        `与当前用户输入「${params.userInput}」高度相关需要提醒`,
        0.4
      );
      if (res.truthy) {
        candidates.push({
          key: `curated:${rel}`,
          text: `[记忆预取 ${rel}] ${content.slice(0, 600)}`,
          score: res.probability,
        });
      }
    }

    // 2. Check dynamic model-specific skill overlay (C10: never written to shared static SKILL.md!)
    //    Hosts with native dynamic SkillProviders (e.g. dsh Track D3) can pass includeSkillOverlays: false
    //    so skill overlays do not duplicate native skills or starve C09 pitfall prefetch slots.
    if (params.includeSkillOverlays !== false) {
      const lowerUserInput = params.userInput.toLowerCase();
      const baseSkills = this.snapshotCache
        .listPaths('skills/')
        .filter((p) => p.endsWith('/base.md'));
      for (const rel of baseSkills) {
        const skillName = rel.split('/')[1];
        const resolved = this.snapshotCache.resolveSkillForModel(
          skillName,
          effectiveModel
        );
        if (!resolved?.matchedModelOverlay) continue;
        const skillMentioned =
          lowerUserInput.includes(skillName.toLowerCase()) ||
          skillName
            .toLowerCase()
            .split(/[-_]+/)
            .some((part) => part.length >= 3 && lowerUserInput.includes(part));
        const res = await decider.noul(
          `${skillName} ${resolved.content.slice(0, 300)}`,
          params.userInput,
          0.35
        );
        const effectiveProb = skillMentioned
          ? Math.max(res.probability, 0.75)
          : res.probability;
        if (effectiveProb >= 0.35) {
          candidates.push({
            key: `skill-overlay:${skillName}:${resolved.matchedModelOverlay}`,
            text: `[模型专属技能补丁 ${skillName}/${resolved.matchedModelOverlay}]\n${resolved.content.slice(0, 700)}`,
            score: effectiveProb,
          });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    // Enforce C09 per-session deduplication + cumulative char/count budget!
    return this.contextPager.filterAntigravityPrefetch(
      params.conversationId,
      candidates.map(({ key, text }) => ({ key, text }))
    );
  }

  private buildProbeResponse(token?: string): ProbeResponse {
    let tokenStatus: ProbeResponse['tokenStatus'];
    if (token) {
      let isExecuting = false;
      for (const sess of this.activeSessions.values()) {
        if (sess.inFlightTokens.has(token)) {
          isExecuting = true;
          break;
        }
      }
      if (isExecuting) {
        tokenStatus = 'EXECUTING';
      } else if (this.outbox.hasQueuedToken(token)) {
        tokenStatus = 'QUEUED';
      } else {
        tokenStatus = 'UNKNOWN';
      }
    }
    return {
      ok: true,
      machineId: this.config.machineId,
      status: this.activeSessions.size > 0 ? 'ONLINE_BUSY' : 'ONLINE_IDLE',
      activeSessions: this.activeSessions.size,
      outboxDepth: this.outbox.getPendingCount(),
      tokenStatus,
      serverTime: new Date().toISOString(),
    };
  }

  private handleLanProbeRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): void {
    const method = req.method ?? 'GET';
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (method !== 'GET' || parsed.pathname !== '/probe') {
      return sendJson(res, 404, { error: 'Not Found' });
    }
    const token = parsed.searchParams.get('token') ?? '';
    const tsHeader =
      typeof req.headers[HEADER_PROBE_TS] === 'string'
        ? req.headers[HEADER_PROBE_TS]
        : undefined;
    const sigHeader =
      typeof req.headers[HEADER_PROBE_SIG] === 'string'
        ? req.headers[HEADER_PROBE_SIG]
        : undefined;

    if (
      !this.deviceToken ||
      !verifyProbeSignature(this.deviceToken, tsHeader, sigHeader, token)
    ) {
      return sendJson(res, 401, { error: 'Unauthorized LAN probe request' });
    }
    return sendJson(res, 200, this.buildProbeResponse(token || undefined));
  }

  private async handleLocalRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method ?? 'GET';
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = parsed.pathname;

    try {
      // Pluggable local route extensions (Wave 3)
      for (const route of this.extraRoutes) {
        if (
          (route.method === '*' || route.method === method) &&
          route.match(pathname)
        ) {
          const handled = await route.handle({
            req,
            res,
            url: parsed,
            daemon: this,
            readJson: <T>() => readJsonBody<T>(req),
            sendJson: (code, body) => sendJson(res, code, body),
          });
          if (handled) return;
        }
      }

      // E02 Active Probe endpoint queried by Master on loopback
      if (method === 'GET' && pathname === '/probe') {
        const token = parsed.searchParams.get('token') ?? undefined;
        return sendJson(res, 200, this.buildProbeResponse(token));
      }

      if (method === 'GET' && pathname === '/local/status') {
        return sendJson(res, 200, {
          machineId: this.config.machineId,
          masterOnline: this.masterOnline,
          currentRevision: this.snapshotCache.getCurrentRevision(),
          activeSessions: this.activeSessions.size,
          outboxDepth: this.outbox.getPendingCount(),
          deadLetterCount: this.outbox.getDeadLetterCount(),
          probeUrl: this.probeUrl,
        });
      }

      if (method === 'POST' && pathname === '/local/session/start') {
        const body = await readJsonBody<
          Parameters<WorkerDaemon['startSession']>[0]
        >(req);
        const sess = await this.startSession(body);
        return sendJson(res, 200, {
          sessionId: sess.sessionId,
          headId: sess.headId,
        });
      }

      if (method === 'POST' && pathname === '/local/session/stop') {
        const body = await readJsonBody<{
          sessionId: string;
          terminationReason?: string;
          error?: string;
          transcriptPath?: string;
          modelId?: string;
          dispose?: boolean;
        }>(req);
        this.endSession(body.sessionId, body.terminationReason, body.error, {
          transcriptPath: body.transcriptPath,
          modelId: body.modelId,
          dispose: body.dispose,
        });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && pathname === '/local/capture') {
        const body = await readJsonBody<
          Parameters<WorkerDaemon['captureEvent']>[0]
        >(req);
        const captured = this.captureEvent(body);
        return sendJson(res, 200, {
          ok: true,
          idempotencyKey: captured.idempotencyKey,
          eventId: captured.eventId,
          tailId: captured.tailId,
        });
      }

      if (method === 'POST' && pathname === '/local/prefetch') {
        const body = await readJsonBody<{
          conversationId: string;
          sessionId?: string;
          userInput: string;
          modelName: string;
          transcriptPath?: string;
          workspacePath?: string;
          includeSkillOverlays?: boolean;
        }>(req);
        const items = await this.prefetchForAntigravity(body);
        return sendJson(res, 200, { items });
      }

      if (method === 'POST' && pathname === '/local/offload') {
        const body = await readJsonBody<{
          sessionId: string;
          toolName: string;
          output: string;
          thresholdChars?: number;
        }>(req);
        const result = this.contextPager.offloadLargeOutput(
          body.sessionId,
          body.toolName,
          body.output,
          body.thresholdChars
        );
        return sendJson(res, 200, result);
      }

      const skillMatch = /^\/local\/skill\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && skillMatch) {
        const skillName = decodeURIComponent(skillMatch[1]);
        const modelId = parsed.searchParams.get('modelId') ?? 'default';
        const resolved = this.snapshotCache.resolveSkillForModel(
          skillName,
          modelId
        );
        if (!resolved) return sendJson(res, 404, { error: 'Skill not found' });
        return sendJson(res, 200, resolved);
      }

      if (method === 'GET' && pathname === '/local/memory/anchors') {
        return sendJson(res, 200, this.mcpRetriever.listAnchors());
      }

      if (method === 'POST' && pathname === '/local/memory/summaries') {
        const body = await readJsonBody<{
          scope?: 'timeline' | 'topics';
          date?: string;
          category?: string;
          maxChars?: number;
        }>(req);
        const scope = body.scope === 'topics' ? 'topics' : 'timeline';
        return sendJson(
          res,
          200,
          this.mcpRetriever.scanSummaries({
            scope,
            date: body.date,
            category: body.category,
            maxChars: body.maxChars,
          })
        );
      }

      if (method === 'POST' && pathname === '/local/memory/curated') {
        const body = await readJsonBody<{
          path?: string;
          skillName?: string;
          modelId?: string;
          sessionId?: string;
          eventId?: string;
          maxChars?: number;
        }>(req);
        return sendJson(res, 200, this.mcpRetriever.loadCurated(body));
      }

      if (method === 'POST' && pathname === '/local/memory/trace') {
        const body = await readJsonBody<{
          machineId: string;
          sessionId: string;
          eventId: string;
          includeChain?: boolean;
        }>(req);
        return sendJson(res, 200, await this.mcpRetriever.traceRaw(body));
      }

      if (method === 'POST' && pathname === '/local/memory/page') {
        const body = await readJsonBody<{
          sessionId: string;
          pageId: string;
          maxChars?: number;
        }>(req);
        return sendJson(res, 200, this.mcpRetriever.readPage(body));
      }

      if (method === 'POST' && pathname === '/local/memory/propose') {
        const body = await readJsonBody<ProposeLearningRequest>(req);
        const result = await this.proposeLearning(body);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      sendJson(res, 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public async start(): Promise<void> {
    if (this.localServer) return;
    // Keep /local/* strictly bound to loopback (default 127.0.0.1)
    this.localServer = http.createServer((req, res) => {
      void this.handleLocalRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.localServer!.once('error', reject);
      this.localServer!.listen(
        this.config.localPort,
        this.config.localHost ?? '127.0.0.1',
        () => {
          const addr = this.localServer!.address();
          if (addr && typeof addr === 'object') {
            this.actualPort = addr.port;
          }
          resolve();
        }
      );
    });

    // Optional dedicated authenticated LAN `/probe` listener (NEVER exposes /local/*)
    if (this.config.probePort !== undefined && this.config.probePort >= 0) {
      this.probeServer = http.createServer((req, res) => {
        this.handleLanProbeRequest(req, res);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          this.probeServer!.once('error', reject);
          this.probeServer!.listen(
            this.config.probePort!,
            this.config.probeHost ?? '0.0.0.0',
            () => {
              const addr = this.probeServer!.address();
              if (addr && typeof addr === 'object') {
                this.actualProbePort = addr.port;
              }
              resolve();
            }
          );
        });
      } catch (err) {
        this.probeServer = null;
        this.actualProbePort = null;
        if (this.localServer) {
          await new Promise<void>((resolve) =>
            this.localServer!.close(() => resolve())
          );
          this.localServer = null;
        }
        throw err;
      }
    }

    if (this.config.heartbeatIntervalMs && this.config.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        void this.sendHeartbeat();
      }, this.config.heartbeatIntervalMs);
      this.heartbeatTimer.unref();
    }

    if (this.config.flushIntervalMs && this.config.flushIntervalMs > 0) {
      this.flushTimer = setInterval(() => {
        void this.flushOutbox();
      }, this.config.flushIntervalMs);
      this.flushTimer.unref();
    }
  }

  public async stop(): Promise<void> {
    this.transcriptWatcher.stopAll();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.probeServer) {
      await new Promise<void>((resolve) =>
        this.probeServer!.close(() => resolve())
      );
      this.probeServer = null;
      this.actualProbePort = null;
    }
    if (this.localServer) {
      await new Promise<void>((resolve) =>
        this.localServer!.close(() => resolve())
      );
      this.localServer = null;
    }
    await this.kernel.shutdown();
    this.outbox.close();
  }
}
