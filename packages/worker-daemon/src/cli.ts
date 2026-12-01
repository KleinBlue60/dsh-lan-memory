import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ContextPager } from './context-pager.js';
import { WorkerDaemon, detectLanIpv4ForMaster } from './daemon.js';
import { MemoryMcpRetriever } from './mcp-retriever.js';
import { ReadOnlySnapshotCache } from './readonly-sync.js';

interface SavedWorkerConfig {
  machineId?: string;
  masterUrl?: string;
  deviceToken?: string;
  port?: number;
  probePort?: number;
  localOnlyPatterns?: string;
  antigravitySkillsDir?: string;
}

export function loadSavedWorkerConfig(
  cfgPath = path.join(os.homedir(), '.lan-memory', 'worker.json')
): SavedWorkerConfig {
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) as SavedWorkerConfig;
  } catch {
    return {};
  }
}

const mode = process.argv[2] ?? 'daemon';
const saved = loadSavedWorkerConfig();
const machineId = process.env.MEMD_MACHINE_ID ?? saved.machineId ?? 'm_pc1';
const defaultDataDir = path.join(os.homedir(), '.lan-memory', 'data', machineId);
const dataDir = process.env.MEMD_DATA_DIR ?? defaultDataDir;
const masterUrl =
  process.env.MEMD_MASTER_URL ?? saved.masterUrl ?? 'http://127.0.0.1:7788';
const localPort = Number(process.env.MEMD_PORT ?? saved.port ?? 7799);
const deviceToken = process.env.MEMD_DEVICE_TOKEN ?? saved.deviceToken;

if (mode === 'mcp') {
  // Unified Antigravity MCP mode: forwards all retrieval & /learn proposal calls
  // to the live local `memd` HTTP server, falling back to read-only disk cache & pages if memd is offline.
  const memdBaseUrl =
    process.env.MEMD_URL?.trim() || `http://127.0.0.1:${localPort}`;
  const snapshotCache = new ReadOnlySnapshotCache(
    path.join(dataDir, 'readonly_cache')
  );
  const contextPager = new ContextPager(path.join(dataDir, 'pages'), machineId);

  const fetchFallbackMaster = async (apiPath: string): Promise<unknown> => {
    if (!deviceToken) {
      throw new Error('memd daemon is offline and no deviceToken is configured');
    }
    const res = await fetch(`${masterUrl.replace(/\/$/, '')}${apiPath}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${deviceToken}` },
    });
    if (!res.ok) {
      throw new Error(`Master GET ${apiPath} failed (${res.status})`);
    }
    return res.json();
  };

  const retriever = new MemoryMcpRetriever({
    machineId,
    snapshotCache,
    contextPager,
    memdBaseUrl,
    fetchRawFromMaster: (m, s, e) =>
      fetchFallbackMaster(
        `/api/raw/${encodeURIComponent(m)}/${encodeURIComponent(s)}/${encodeURIComponent(e)}`
      ),
    fetchChainFromMaster: (m, s, e) =>
      fetchFallbackMaster(
        `/api/chain/${encodeURIComponent(m)}/${encodeURIComponent(s)}/${encodeURIComponent(e)}`
      ),
  });
  await retriever.serveStdio();
} else {
  const envProbePort =
    process.env.MEMD_PROBE_PORT !== undefined
      ? Number(process.env.MEMD_PROBE_PORT)
      : saved.probePort;
  const hasLanMaster = Boolean(detectLanIpv4ForMaster(masterUrl));
  const resolvedProbePort =
    envProbePort !== undefined && Number.isFinite(envProbePort)
      ? envProbePort >= 0
        ? envProbePort
        : undefined
      : hasLanMaster
        ? localPort + 1
        : undefined;

  const daemon = new WorkerDaemon({
    machineId,
    masterUrl,
    dataDir,
    localPort,
    probePort: resolvedProbePort,
    deviceToken,
    heartbeatIntervalMs: Number(process.env.MEMD_HEARTBEAT_MS ?? 12_000),
    flushIntervalMs: Number(process.env.MEMD_FLUSH_MS ?? 5_000),
    localOnlyPatterns: (
      process.env.MEMD_LOCAL_ONLY_PATTERNS ??
      saved.localOnlyPatterns ??
      ''
    )
      .split(',')
      .filter(Boolean),
    antigravitySkillsDir:
      process.env.MEMD_ANTIGRAVITY_SKILLS_DIR ?? saved.antigravitySkillsDir,
  });

  await daemon.start();
  if (process.env.MEMD_PAIR_CODE && !daemon.token) {
    const paired = await daemon.pairWithMaster(process.env.MEMD_PAIR_CODE);
    console.log(
      `[memd] Paired successfully! Save MEMD_DEVICE_TOKEN=${paired.token}`
    );
  }
  if (daemon.token) {
    void daemon.sendHeartbeat();
    void daemon.flushOutbox();
  }
  console.log(
    `[memd] Running at ${daemon.localUrl} (probeUrl=${daemon.probeUrl}, machineId=${daemon.config.machineId}, master=${daemon.config.masterUrl})`
  );

  const shutdown = async () => {
    await daemon.flushOutbox().catch(() => {});
    await daemon.stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
