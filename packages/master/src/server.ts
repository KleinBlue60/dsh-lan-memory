import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type {
  DeviceProposalSubmitRequest,
  DeviceProposalSubmitResponse,
  EventRecord,
  HeartbeatRequest,
  IngestBatchRequest,
  PairRedeemRequest,
  ProposalItem,
  PublishAutoMode,
  SessionAttachRequest,
  SessionAttachResponse,
} from '@lan-memory/protocol';
import {
  PROTOCOL_VERSION,
  checkProtocolCompatibility,
  isSafeIdSegment,
} from '@lan-memory/protocol';
import {
  BaselineRedactor,
  DeviceAuthStore,
  HardenedSqlite,
  MemoryKernel,
  atomicWriteFileSync,
  formatLocalDate,
  generateSessionId,
  sha256Hex,
  tokenizeText,
} from '@lan-memory/core-kernel';
import { NodeMonitor } from './node-monitor.js';
import {
  CausalEventStore,
  type SessionLifecycleRecord,
  type SessionLifecycleState,
} from './causal-store.js';
import {
  PublishEngine,
  isProposalEligibleForAutoPublish,
} from './publish-engine.js';
import { DASHBOARD_HTML } from './dashboard-ui.js';

export interface TeacherKeyProfile {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  inputUsdPerMillion?: number;
  outputUsdPerMillion?: number;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string;
  lastTestOk?: boolean;
  lastTestMessage?: string;
}

export interface SanitizedTeacherKeyProfile {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  canRun: boolean;
  apiKeyMasked: string;
  keyFingerprint: string;
  inputUsdPerMillion?: number;
  outputUsdPerMillion?: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string;
  lastTestOk?: boolean;
  lastTestMessage?: string;
}

export interface TeacherConnectivityTestResult {
  ok: boolean;
  latencyMs: number;
  status?: number;
  model: string;
  replyPreview?: string;
  error?: string;
  testedAt: string;
}

export interface SleepRunHistoryEntry {
  runId: string;
  triggerSource: 'manual' | 'scheduled';
  triggeredAt: string;
  finishedAt: string;
  day: string;
  force: boolean;
  reprocess: boolean;
  status: string;
  totalEvents: number;
  skippedLocalOnlyCount: number;
  skippedAlreadyDistilledCount: number;
  triagedHighValueCount: number;
  proposalsCreatedCount: number;
  dpoPairsExported: number;
  deferredCount: number;
  busyMachines?: string[];
  backupFile?: string;
  teacherErrors?: string[];
  publishAutoMode?: PublishAutoMode;
  autoPublishedRevision?: string;
  autoPublishedCount?: number;
  pendingReviewCount?: number;
  autoPublishRejectedReasons?: string[];
  error?: string;
}

export interface AutoPublishEvaluationResult {
  mode: PublishAutoMode;
  eligibleIds: string[];
  heldBackIds: string[];
  autoPublishedCount: number;
  autoPublishedIds: string[];
  autoPublishedRevision?: string;
  pendingReviewCount: number;
  rejectedReasons: string[];
  trippedBlastRadius?: boolean;
}

export const VALID_PUBLISH_AUTO_MODES = new Set<PublishAutoMode>([
  'manual',
  'tiered',
  'full_auto',
]);

export function normalizePublishAutoMode(
  raw: unknown,
  fallback: PublishAutoMode = 'tiered'
): PublishAutoMode {
  if (typeof raw === 'string') {
    const trimmed = raw.trim() as PublishAutoMode;
    if (VALID_PUBLISH_AUTO_MODES.has(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

export interface MasterRuntimeConfig {
  teacherApiBaseUrl: string;
  teacherApiKey: string;
  teacherModel: string;
  dailyMaxTeacherUsd: number;
  dailyMaxTeacherTokens: number;
  sleepCronHour: number;
  sleepFlushWaitMs: number;
  publishAutoMode: PublishAutoMode;
  activeTeacherProfileId?: string | null;
  teacherProfiles?: TeacherKeyProfile[];
}

interface PersistedAdminAuth {
  tokenHash: string;
  tokenMasked: string;
  tokenFingerprint: string;
  rotatedFromEnvHash: string;
  updatedAt: string;
}

const WEAK_ADMIN_TOKENS = new Set([
  'change-me-admin-token',
  'dev-admin-token',
  'admin',
  'password',
  '123456',
  '12345678',
]);

export function maskSecret(secret: string): string {
  const s = String(secret ?? '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  if (s.length <= 12) return `${s.slice(0, 2)}****${s.slice(-2)}`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

export function validateTeacherBaseUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Teacher API Base URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Teacher API Base URL must use http:// or https://');
  }
  if (parsed.username || parsed.password || !parsed.hostname) {
    throw new Error('Teacher API Base URL must not embed credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Teacher API Base URL must not contain query or hash');
  }
  const cleanPath = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

export function isTeacherProfileRunnable(
  p: Pick<TeacherKeyProfile, 'provider' | 'baseUrl' | 'apiKey'> | null | undefined
): boolean {
  if (!p || !String(p.baseUrl ?? '').trim()) return false;
  if (String(p.apiKey ?? '').trim()) return true;
  return String(p.provider ?? '').trim().toLowerCase() === 'local';
}

export function isTeacherConfigActive(cfg: MasterRuntimeConfig): boolean {
  if (!String(cfg.teacherApiBaseUrl ?? '').trim()) return false;
  if (String(cfg.teacherApiKey ?? '').trim()) return true;
  const activeProfile = cfg.activeTeacherProfileId
    ? (cfg.teacherProfiles ?? []).find(
        (p) => p.id === cfg.activeTeacherProfileId
      )
    : undefined;
  return isTeacherProfileRunnable(activeProfile);
}

function inferTeacherProvider(baseUrl: string, model: string): string {
  const combined = `${baseUrl} ${model}`.toLowerCase();
  if (combined.includes('deepseek')) return 'deepseek';
  if (combined.includes('generativelanguage') || combined.includes('gemini'))
    return 'gemini';
  if (combined.includes('anthropic') || combined.includes('claude'))
    return 'anthropic';
  if (combined.includes('11434') || combined.includes('ollama') || combined.includes('127.0.0.1') || combined.includes('localhost'))
    return 'local';
  if (combined.includes('openai')) return 'openai';
  return 'custom';
}

function writeSecretJsonSync(filePath: string, payload: unknown): void {
  atomicWriteFileSync(filePath, JSON.stringify(payload, null, 2));
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Windows filesystems ignore POSIX chmod modes
  }
}

export interface PluggableHttpRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | '*';
  match: (pathname: string) => boolean;
  /** Return true if handled, false to fall through to default routes */
  handle: (ctx: {
    req: http.IncomingMessage;
    res: http.ServerResponse;
    url: URL;
    master: MasterServer;
    readJson: <T>() => Promise<T>;
    sendJson: (status: number, body: unknown) => void;
  }) => Promise<boolean> | boolean;
}

export interface MasterServerComponents {
  redactor?: BaselineRedactor;
  sqlite?: HardenedSqlite;
  auth?: DeviceAuthStore;
  nodeMonitor?: NodeMonitor;
  causalStore?: CausalEventStore;
  publishEngine?: PublishEngine;
  dashboardRenderer?: () => string;
  /** Optional pluggable Teacher API connectivity tester */
  teacherConnectivityTester?: (opts: {
    baseUrl: string;
    apiKey: string;
    model: string;
  }) => Promise<Omit<TeacherConnectivityTestResult, 'testedAt'>>;
  /** Optional pluggable HTTP route extensions */
  extraRoutes?: PluggableHttpRoute[];
}

export interface MasterServerConfig {
  masterId: string;
  host: string;
  port: number;
  adminToken: string;
  nvmeDir: string;
  rawDir: string;
  stagingDir: string;
  publishedDir: string;
  heartbeatStaleMs?: number;
  probeTimeoutMs?: number;
  sweepIntervalMs?: number;
  maxBlastRadiusRatio?: number;
  /** Optional initial fallback for publish automation policy (default 'tiered', overridden by runtime-config.json) */
  publishAutoMode?: PublishAutoMode;
  /** Pluggable component overrides for single-place replacement */
  components?: MasterServerComponents;
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 20 * 1024 * 1024) {
      throw new Error('Request payload exceeds 20MB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendHtml(res: http.ServerResponse, html: string): void {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
  });
  res.end(html);
}

class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export class MasterServer {
  public readonly kernel: MemoryKernel;
  public readonly sqlite: HardenedSqlite;
  public readonly auth: DeviceAuthStore;
  public readonly nodeMonitor: NodeMonitor;
  public readonly causalStore: CausalEventStore;
  public readonly publishEngine: PublishEngine;
  public readonly redactor: BaselineRedactor;

  private server: http.Server | null = null;
  private actualPort: number;
  private sweepTimer: NodeJS.Timeout | null = null;
  private sseKeepaliveTimer: NodeJS.Timeout | null = null;
  private readonly sseClients = new Set<http.ServerResponse>();
  private readonly inFlightProbes = new Set<string>();
  private readonly probedPendingTokens = new Map<string, number>();
  private readonly extraRoutes: PluggableHttpRoute[] = [];
  private sleepRunner:
    | ((opts: {
        day?: string;
        force?: boolean;
        reprocess?: boolean;
        onProgress?: (ev: unknown) => void;
      }) => Promise<unknown>)
    | null = null;
  private sleepInFlight = false;
  private configReloadHandler:
    | ((cfg: MasterRuntimeConfig) => Promise<void> | void)
    | null = null;
  private teacherProviderLabel = '规则降级模式';
  private teacherProviderLabelExplicit = false;
  private readonly runtimeConfigPath: string;
  private readonly adminAuthPath: string;
  private readonly sleepHistoryPath: string;
  private readonly envAdminTokenHash: string;
  private activeAdminTokenHash: string;
  private activeAdminTokenMasked: string;
  private activeAdminTokenFingerprint: string;
  private adminTokenSource: 'env' | 'persisted' = 'env';
  private adminTokenUpdatedAt: string | null = null;
  private readonly dashboardRenderer: () => string;
  private readonly teacherConnectivityTester?: MasterServerComponents['teacherConnectivityTester'];

  constructor(public readonly config: MasterServerConfig) {
    this.actualPort = config.port;
    this.runtimeConfigPath = path.join(config.nvmeDir, 'runtime-config.json');
    this.adminAuthPath = path.join(config.nvmeDir, 'admin-auth.json');
    this.sleepHistoryPath = path.join(config.nvmeDir, 'sleep-history.json');

    this.envAdminTokenHash = sha256Hex(config.adminToken);
    this.activeAdminTokenHash = this.envAdminTokenHash;
    this.activeAdminTokenMasked = maskSecret(config.adminToken);
    this.activeAdminTokenFingerprint = this.envAdminTokenHash.slice(0, 12);
    this.loadPersistedAdminAuth();

    const comps = config.components ?? {};
    if (comps.extraRoutes) {
      this.extraRoutes.push(...comps.extraRoutes);
    }
    this.dashboardRenderer = comps.dashboardRenderer ?? (() => DASHBOARD_HTML);
    this.teacherConnectivityTester = comps.teacherConnectivityTester;
    this.redactor = comps.redactor ?? new BaselineRedactor();
    this.kernel = new MemoryKernel({ redactor: this.redactor });
    this.sqlite =
      comps.sqlite ??
      new HardenedSqlite({
        dbPath: path.join(config.nvmeDir, 'master.db'),
      });
    this.auth = comps.auth ?? new DeviceAuthStore(this.sqlite);
    this.nodeMonitor =
      comps.nodeMonitor ??
      new NodeMonitor({
        heartbeatStaleMs: config.heartbeatStaleMs,
        probeTimeoutMs: config.probeTimeoutMs,
        getProbeSecret: (machineId) => this.auth.getTokenHash(machineId),
      });
    this.nodeMonitor.hydrateFromDevices(this.auth.listDevices());
    this.causalStore =
      comps.causalStore ?? new CausalEventStore(this.sqlite, config.rawDir);
    this.publishEngine =
      comps.publishEngine ??
      new PublishEngine(
        config.stagingDir,
        config.publishedDir,
        this.causalStore,
        this.redactor
      );

    // Expose swappable peripheral components on Cordis kernel (leaving Hard Core `redactor`/`auth`/`storage`/`publishGate` untouched)
    this.kernel.providePluggableService('nodeMonitor', this.nodeMonitor);
    this.kernel.providePluggableService('causalStore', this.causalStore);
    this.kernel.providePluggableService('publishEngine', this.publishEngine);
  }

  private loadPersistedAdminAuth(): void {
    if (!fs.existsSync(this.adminAuthPath)) return;
    try {
      const saved = JSON.parse(
        fs.readFileSync(this.adminAuthPath, 'utf8')
      ) as Partial<PersistedAdminAuth>;
      if (
        saved &&
        typeof saved.tokenHash === 'string' &&
        /^[0-9a-f]{64}$/.test(saved.tokenHash) &&
        saved.rotatedFromEnvHash === this.envAdminTokenHash
      ) {
        this.activeAdminTokenHash = saved.tokenHash;
        this.activeAdminTokenMasked =
          typeof saved.tokenMasked === 'string' && saved.tokenMasked
            ? saved.tokenMasked
            : '****';
        this.activeAdminTokenFingerprint =
          typeof saved.tokenFingerprint === 'string' && saved.tokenFingerprint
            ? saved.tokenFingerprint
            : saved.tokenHash.slice(0, 12);
        this.adminTokenSource = 'persisted';
        this.adminTokenUpdatedAt =
          typeof saved.updatedAt === 'string' ? saved.updatedAt : null;
      } else if (
        saved &&
        typeof saved.rotatedFromEnvHash === 'string' &&
        saved.rotatedFromEnvHash !== this.envAdminTokenHash
      ) {
        // MASTER_ADMIN_TOKEN in .env was changed by the operator (emergency recovery):
        // clear stale persisted override so the new env token cleanly takes over.
        try {
          fs.rmSync(this.adminAuthPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // Ignore unreadable admin-auth.json and fall back to env token
    }
  }

  private verifyAdminTokenRaw(rawToken: string): boolean {
    if (!rawToken) return false;
    const candidateHash = sha256Hex(rawToken);
    const a = Buffer.from(candidateHash, 'utf8');
    const b = Buffer.from(this.activeAdminTokenHash, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  public getAdminTokenMeta(): {
    masked: string;
    fingerprint: string;
    source: 'env' | 'persisted';
    updatedAt: string | null;
  } {
    return {
      masked: this.activeAdminTokenMasked,
      fingerprint: this.activeAdminTokenFingerprint,
      source: this.adminTokenSource,
      updatedAt: this.adminTokenUpdatedAt,
    };
  }

  public rotateAdminToken(input: {
    currentToken: string;
    newToken?: string;
    generateRandom?: boolean;
  }): {
    ok: true;
    newToken: string;
    masked: string;
    fingerprint: string;
    source: 'persisted';
    updatedAt: string;
  } {
    const current = String(input.currentToken ?? '').trim();
    if (!this.verifyAdminTokenRaw(current)) {
      throw new HttpError(403, '当前 Admin Token 校验失败，拒绝轮换');
    }

    const nextToken = input.generateRandom
      ? `adm_${crypto.randomBytes(24).toString('hex')}`
      : String(input.newToken ?? '').trim();

    if (nextToken.length < 16 || nextToken.length > 256) {
      throw new HttpError(400, '新 Admin Token 长度需在 16 至 256 个字符之间');
    }
    if (/\s/.test(nextToken)) {
      throw new HttpError(400, '新 Admin Token 不能包含空白字符或换行');
    }
    if (WEAK_ADMIN_TOKENS.has(nextToken.toLowerCase())) {
      throw new HttpError(400, '拒绝使用弱默认令牌作为 Admin Token');
    }
    const nextHash = sha256Hex(nextToken);
    if (nextHash === this.activeAdminTokenHash) {
      throw new HttpError(400, '新 Admin Token 不能与当前令牌相同');
    }

    const updatedAt = new Date().toISOString();
    const masked = maskSecret(nextToken);
    const fingerprint = nextHash.slice(0, 12);
    const persisted: PersistedAdminAuth = {
      tokenHash: nextHash,
      tokenMasked: masked,
      tokenFingerprint: fingerprint,
      rotatedFromEnvHash: this.envAdminTokenHash,
      updatedAt,
    };
    writeSecretJsonSync(this.adminAuthPath, persisted);

    this.activeAdminTokenHash = nextHash;
    this.activeAdminTokenMasked = masked;
    this.activeAdminTokenFingerprint = fingerprint;
    this.adminTokenSource = 'persisted';
    this.adminTokenUpdatedAt = updatedAt;

    return {
      ok: true,
      newToken: nextToken,
      masked,
      fingerprint,
      source: 'persisted',
      updatedAt,
    };
  }

  public resetAdminTokenToEnv(currentToken: string): {
    ok: true;
    masked: string;
    fingerprint: string;
    source: 'env';
  } {
    const current = String(currentToken ?? '').trim();
    if (!this.verifyAdminTokenRaw(current)) {
      throw new HttpError(403, '当前 Admin Token 校验失败');
    }
    if (fs.existsSync(this.adminAuthPath)) {
      fs.rmSync(this.adminAuthPath, { force: true });
    }
    this.activeAdminTokenHash = this.envAdminTokenHash;
    this.activeAdminTokenMasked = maskSecret(this.config.adminToken);
    this.activeAdminTokenFingerprint = this.envAdminTokenHash.slice(0, 12);
    this.adminTokenSource = 'env';
    this.adminTokenUpdatedAt = null;
    return {
      ok: true,
      masked: this.activeAdminTokenMasked,
      fingerprint: this.activeAdminTokenFingerprint,
      source: 'env',
    };
  }

  public registerRoute(route: PluggableHttpRoute): () => void {
    this.extraRoutes.push(route);
    return () => {
      const idx = this.extraRoutes.indexOf(route);
      if (idx >= 0) this.extraRoutes.splice(idx, 1);
    };
  }

  public get url(): string {
    const host = this.config.host === '0.0.0.0' ? '127.0.0.1' : this.config.host;
    return `http://${host}:${this.actualPort}`;
  }

  public get port(): number {
    return this.actualPort;
  }

  public backupSqlite(): string {
    return this.sqlite.hotBackup(path.join(this.config.nvmeDir, 'backups'), 7);
  }

  public registerSleepRunner(
    fn: (opts: {
      day?: string;
      force?: boolean;
      reprocess?: boolean;
      onProgress?: (ev: unknown) => void;
    }) => Promise<unknown>
  ): void {
    this.sleepRunner = fn;
  }

  /**
   * Broadcasts a real-time Server-Sent Event to all authenticated Web Console clients.
   */
  public emitAdminEvent(eventName: string, data: unknown): void {
    if (this.sseClients.size === 0) return;
    const safeName = eventName.replace(/[^a-zA-Z0-9_.:-]/g, '_');
    const chunk = `event: ${safeName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...this.sseClients]) {
      if (client.writableEnded || client.destroyed) {
        this.sseClients.delete(client);
        continue;
      }
      try {
        client.write(chunk);
      } catch {
        this.sseClients.delete(client);
        try {
          client.end();
        } catch {
          // ignore
        }
      }
    }
  }

  private getProposalCounts(): {
    pending: number;
    approved: number;
    rejected: number;
    total: number;
  } {
    const all = this.publishEngine.listProposals();
    return {
      pending: all.filter((p) => p.status === 'pending').length,
      approved: all.filter((p) => p.status === 'approved').length,
      rejected: all.filter((p) => p.status === 'rejected').length,
      total: all.length,
    };
  }

  private buildMemoryLinksForEvents(
    events: Array<{
      event: { machineId: string; sessionId: string; eventId: string };
    }>
  ): {
    byEvent: Record<
      string,
      Array<{
        proposalId: string;
        title: string;
        kind: string;
        targetPath: string;
        status: 'published' | 'pending' | 'approved' | 'rejected';
      }>
    >;
    bySession: Record<
      string,
      Array<{
        proposalId: string;
        title: string;
        kind: string;
        targetPath: string;
        status: 'published' | 'pending' | 'approved' | 'rejected';
      }>
    >;
  } {
    const eventKeys = new Set(
      events.map(
        (e) =>
          `${e.event.machineId}/${e.event.sessionId}/${e.event.eventId}`
      )
    );
    const sessionKeys = new Set(
      events.map((e) => `${e.event.machineId}/${e.event.sessionId}`)
    );
    const byEvent: Record<
      string,
      Array<{
        proposalId: string;
        title: string;
        kind: string;
        targetPath: string;
        status: 'published' | 'pending' | 'approved' | 'rejected';
      }>
    > = {};
    const bySession: Record<
      string,
      Array<{
        proposalId: string;
        title: string;
        kind: string;
        targetPath: string;
        status: 'published' | 'pending' | 'approved' | 'rejected';
      }>
    > = {};

    const currentManifest = this.publishEngine.getManifest();
    const publishedFileSet = new Set(Object.keys(currentManifest?.files ?? {}));

    const addLink = (
      prop: ProposalItem,
      effectiveStatus: 'published' | 'pending' | 'approved' | 'rejected'
    ) => {
      const normPath = prop.targetPath.replace(/\\/g, '/');
      if (effectiveStatus === 'published' && !publishedFileSet.has(normPath)) {
        return;
      }
      const refObj = {
        proposalId: prop.proposalId,
        title: prop.title,
        kind: prop.kind,
        targetPath: normPath,
        status: effectiveStatus,
      };
      for (const ref of prop.evidenceRefs ?? []) {
        const sk = `${ref.machineId}/${ref.sessionId}`;
        const ek = `${sk}/${ref.eventId}`;
        if (eventKeys.has(ek)) {
          if (!byEvent[ek]) byEvent[ek] = [];
          if (!byEvent[ek].some((x) => x.proposalId === refObj.proposalId)) {
            byEvent[ek].push(refObj);
          }
        }
        if (sessionKeys.has(sk)) {
          if (!bySession[sk]) bySession[sk] = [];
          if (!bySession[sk].some((x) => x.proposalId === refObj.proposalId)) {
            bySession[sk].push(refObj);
          }
        }
      }
    };

    for (const p of this.publishEngine.listPublishedProposals()) {
      addLink(p, 'published');
    }
    for (const p of this.publishEngine.listProposals()) {
      if (p.status === 'rejected') continue;
      addLink(p, p.status === 'edited' ? 'approved' : p.status);
    }

    return { byEvent, bySession };
  }

  private applyPublishedProposalLifecycles(
    proposalIds: string[],
    revision: string
  ): SessionLifecycleRecord[] {
    if (!Array.isArray(proposalIds) || proposalIds.length === 0) return [];
    const idSet = new Set(proposalIds);
    const published = this.publishEngine
      .listPublishedProposals()
      .filter((p) => idSet.has(p.proposalId));
    const updatedMap = new Map<string, SessionLifecycleRecord>();

    for (const p of published) {
      const isDelete = (p.operation ?? 'upsert') === 'delete';
      const nextState: SessionLifecycleState = isDelete ? 'deleted' : 'archived';
      const source = isDelete ? 'delete_proposal' : 'auto_publish';
      const note = isDelete
        ? `删除提案 ${p.proposalId} 已发布 (${revision})`
        : `已归档至只读快照 ${revision} (${p.targetPath})`;
      for (const ref of p.evidenceRefs ?? []) {
        if (!ref.machineId || !ref.sessionId) continue;
        const sk = `${ref.machineId}/${ref.sessionId}`;
        // Delete takes precedence over archive within the same batch
        const prev = updatedMap.get(sk);
        if (prev && prev.state === 'deleted' && nextState !== 'deleted') continue;
        try {
          const rec = this.causalStore.setSessionLifecycle({
            machineId: ref.machineId,
            sessionId: ref.sessionId,
            state: nextState,
            source,
            note,
          });
          updatedMap.set(sk, rec);
        } catch {
          // Skip malformed synthetic evidence refs safely
        }
      }
    }

    const updatedList = [...updatedMap.values()];
    if (updatedList.length > 0) {
      this.emitAdminEvent('session_lifecycle', {
        source: 'release',
        revision,
        records: updatedList,
      });
    }
    return updatedList;
  }

  private buildSessionLifecyclesForEvents(
    events: Array<{
      event: { machineId: string; sessionId: string };
    }>
  ): Record<string, SessionLifecycleRecord> {
    const sessionKeys = [
      ...new Set(events.map((e) => `${e.event.machineId}/${e.event.sessionId}`)),
    ];
    if (sessionKeys.length === 0) return {};

    const explicit = this.causalStore.getSessionLifecycleMap(sessionKeys);
    const out: Record<string, SessionLifecycleRecord> = { ...explicit };
    const missingKeys = new Set(sessionKeys.filter((k) => !out[k]));
    if (missingKeys.size === 0) return out;

    const currentManifest = this.publishEngine.getManifest();
    const publishedFileSet = new Set(Object.keys(currentManifest?.files ?? {}));
    for (const p of this.publishEngine.listPublishedProposals()) {
      const isDelete = (p.operation ?? 'upsert') === 'delete';
      const normPath = p.targetPath.replace(/\\/g, '/');
      if (!isDelete && !publishedFileSet.has(normPath)) continue;
      for (const ref of p.evidenceRefs ?? []) {
        const sk = `${ref.machineId}/${ref.sessionId}`;
        if (!missingKeys.has(sk)) continue;
        const cur = out[sk];
        if (cur && cur.state === 'deleted') continue;
        out[sk] = {
          sessionKey: sk,
          machineId: ref.machineId,
          sessionId: ref.sessionId,
          state: isDelete ? 'deleted' : 'archived',
          source: isDelete ? 'delete_proposal' : 'auto_publish',
          note: isDelete ? `已发布删除提案 ${p.proposalId}` : `已归档至 ${normPath}`,
          updatedAt: p.createdAt || new Date().toISOString(),
        };
      }
    }
    return out;
  }

  private buildPublishedFileSources(): Record<
    string,
    Array<{
      proposalId: string;
      title: string;
      kind: string;
      createdAt: string;
      evidenceRefs: Array<{
        machineId: string;
        sessionId: string;
        eventId: string;
      }>;
    }>
  > {
    const out: Record<
      string,
      Array<{
        proposalId: string;
        title: string;
        kind: string;
        createdAt: string;
        evidenceRefs: Array<{
          machineId: string;
          sessionId: string;
          eventId: string;
        }>;
      }>
    > = {};
    for (const p of this.publishEngine.listPublishedProposals()) {
      const norm = p.targetPath.replace(/\\/g, '/');
      if (!out[norm]) out[norm] = [];
      out[norm].push({
        proposalId: p.proposalId,
        title: p.title,
        kind: p.kind,
        createdAt: p.createdAt,
        evidenceRefs: p.evidenceRefs ?? [],
      });
    }
    return out;
  }

  private debugRetrieveMemory(input: {
    query: string;
    modelId?: string;
    revision?: string;
    maxResults?: number;
  }): {
    query: string;
    modelId: string;
    tokens: string[];
    revision: string | null;
    l1Anchors: {
      timelineDates: string[];
      topicCategories: string[];
      skills: string[];
    };
    l2Hits: Array<{
      path: string;
      kind: 'timeline' | 'topic' | 'skill';
      score: number;
      matchedTokens: string[];
      snippet: string;
    }>;
    l3Loaded: Array<{
      path: string;
      kind: 'curated' | 'skill';
      skillName?: string;
      matchedModelOverlay?: string | null;
      score: number;
      charCount: number;
      preview: string;
    }>;
    l4Evidence: Array<{
      path: string;
      proposalId: string;
      title: string;
      machineId: string;
      sessionId: string;
      eventId: string;
      hostSeq?: number;
      agentType?: string;
      localStartedAt?: string;
      existsInRaw: boolean;
      snippet?: string;
    }>;
  } {
    const query = String(input.query ?? '').trim();
    const modelId = String(input.modelId ?? 'gemini-2.5-pro').trim() || 'gemini-2.5-pro';
    const maxResults = Math.min(20, Math.max(1, Number(input.maxResults ?? 8)));
    const bundle = this.publishEngine.getSnapshotBundle(input.revision || undefined);
    const tokens = [...tokenizeText(query)];
    const queryLower = query.toLowerCase();

    if (!bundle) {
      return {
        query,
        modelId,
        tokens,
        revision: null,
        l1Anchors: { timelineDates: [], topicCategories: [], skills: [] },
        l2Hits: [],
        l3Loaded: [],
        l4Evidence: [],
      };
    }

    const filePaths = Object.keys(bundle.files).sort();
    const timelineDates = filePaths
      .filter((p) => p.startsWith('timeline/') && p.endsWith('.md'))
      .map((p) => p.replace(/^timeline\//, '').replace(/\.md$/, ''));
    const topicCategories = [
      ...new Set(
        filePaths
          .filter((p) => p.startsWith('topics/'))
          .map((p) => p.split('/')[1])
          .filter(Boolean)
      ),
    ];
    const skills = [
      ...new Set(
        filePaths
          .filter((p) => p.startsWith('skills/') && p.endsWith('/base.md'))
          .map((p) => p.split('/')[1])
      ),
    ];

    const scoreText = (
      relPath: string,
      content: string
    ): { score: number; matchedTokens: string[]; snippet: string } => {
      if (!queryLower) {
        const first =
          content
            .split(/\r?\n/)
            .find((l) => l.trim().length > 0)
            ?.slice(0, 140) ?? '';
        return { score: 0.1, matchedTokens: [], snippet: first };
      }
      const pathLower = relPath.toLowerCase();
      const bodyLower = content.toLowerCase();
      const matched: string[] = [];
      let score = 0;

      if (pathLower.includes(queryLower)) score += 3.0;
      if (bodyLower.includes(queryLower)) score += 2.2;

      for (const tok of tokens) {
        if (!tok) continue;
        const inPath = pathLower.includes(tok);
        const inBody = bodyLower.includes(tok);
        if (inPath || inBody) {
          matched.push(tok);
          score += inPath ? 1.4 : 0.7;
        }
      }

      if (score <= 0) return { score: 0, matchedTokens: [], snippet: '' };

      // Extract best matching line snippet
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      let bestLine = lines[0] ?? '';
      let bestHits = -1;
      for (const line of lines) {
        const ll = line.toLowerCase();
        let hits = ll.includes(queryLower) ? 10 : 0;
        for (const tok of matched) {
          if (ll.includes(tok)) hits += 1;
        }
        if (hits > bestHits) {
          bestHits = hits;
          bestLine = line;
        }
      }

      const normScore = Number(
        Math.min(0.99, score / Math.max(2.5, tokens.length * 1.1 + 1.5)).toFixed(3)
      );
      return {
        score: normScore,
        matchedTokens: [...new Set(matched)].slice(0, 12),
        snippet: bestLine.trim().slice(0, 200),
      };
    };

    const l2Hits: Array<{
      path: string;
      kind: 'timeline' | 'topic' | 'skill';
      score: number;
      matchedTokens: string[];
      snippet: string;
    }> = [];

    const sourcesByPath = this.buildPublishedFileSources();
    const softDeletedSessions = this.causalStore.listSoftDeletedSessionKeys();
    const isFileEntirelySoftDeleted = (rel: string): boolean => {
      if (softDeletedSessions.size === 0) return false;
      const srcs = sourcesByPath[rel];
      if (!srcs || srcs.length === 0) return false;
      const refs = srcs.flatMap((s) => s.evidenceRefs ?? []);
      if (refs.length === 0) return false;
      return refs.every((r) =>
        softDeletedSessions.has(`${r.machineId}/${r.sessionId}`)
      );
    };

    for (const rel of filePaths) {
      if (rel.endsWith('/manifest.json')) continue;
      if (rel.startsWith('skills/') && rel.includes('/models/')) continue;
      if (isFileEntirelySoftDeleted(rel)) continue;
      const content = bundle.files[rel] ?? '';
      const scored = scoreText(rel, content);
      if (scored.score <= 0) continue;
      const kind: 'timeline' | 'topic' | 'skill' = rel.startsWith('timeline/')
        ? 'timeline'
        : rel.startsWith('skills/')
          ? 'skill'
          : 'topic';
      l2Hits.push({
        path: rel,
        kind,
        score: scored.score,
        matchedTokens: scored.matchedTokens,
        snippet: scored.snippet,
      });
    }

    l2Hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    const topL2 = l2Hits.slice(0, maxResults);

    // L3: Load top curated files & resolve dynamic model-specific skill overlays
    const modelLower = modelId.toLowerCase();
    const l3Loaded: Array<{
      path: string;
      kind: 'curated' | 'skill';
      skillName?: string;
      matchedModelOverlay?: string | null;
      score: number;
      charCount: number;
      preview: string;
    }> = [];

    const seenSkills = new Set<string>();
    for (const hit of topL2.slice(0, 5)) {
      if (hit.kind === 'skill') {
        const skillName = hit.path.split('/')[1];
        if (!skillName || seenSkills.has(skillName)) continue;
        seenSkills.add(skillName);
        const base = bundle.files[`skills/${skillName}/base.md`] ?? '';
        const overlayCandidates = filePaths.filter((p) =>
          p.startsWith(`skills/${skillName}/models/`)
        );
        let matchedOverlayFile: string | null = null;
        for (const cand of overlayCandidates) {
          const family = path.basename(cand, '.md').toLowerCase();
          if (modelLower.includes(family)) {
            matchedOverlayFile = cand;
            break;
          }
        }
        const matchedModelOverlay = matchedOverlayFile
          ? path.basename(matchedOverlayFile, '.md')
          : null;
        const merged = matchedOverlayFile
          ? `${base.trimEnd()}\n\n## Model-Specific Guidance (${matchedModelOverlay})\n\n${(bundle.files[matchedOverlayFile] ?? '').trim()}`
          : base;
        l3Loaded.push({
          path: hit.path,
          kind: 'skill',
          skillName,
          matchedModelOverlay,
          score: hit.score,
          charCount: merged.length,
          preview: merged.slice(0, 1400),
        });
      } else {
        const raw = bundle.files[hit.path] ?? '';
        l3Loaded.push({
          path: hit.path,
          kind: 'curated',
          score: hit.score,
          charCount: raw.length,
          preview: raw.slice(0, 1400),
        });
      }
    }

    // L4: Trace raw evidence events for matched files (excluding soft-deleted/pruned sessions)
    const l4Evidence: Array<{
      path: string;
      proposalId: string;
      title: string;
      machineId: string;
      sessionId: string;
      eventId: string;
      hostSeq?: number;
      agentType?: string;
      localStartedAt?: string;
      existsInRaw: boolean;
      snippet?: string;
    }> = [];
    const seenEv = new Set<string>();

    for (const hit of topL2.slice(0, 6)) {
      const sources = sourcesByPath[hit.path] ?? [];
      for (const src of sources) {
        for (const ref of src.evidenceRefs) {
          if (softDeletedSessions.has(`${ref.machineId}/${ref.sessionId}`)) continue;
          const key = `${hit.path}:${ref.machineId}/${ref.sessionId}/${ref.eventId}`;
          if (seenEv.has(key)) continue;
          seenEv.add(key);
          const env = this.causalStore.getEventEnvelope(
            ref.machineId,
            ref.sessionId,
            ref.eventId
          );
          const firstText = env?.event.steps?.find(
            (s) => s.errorMessage || s.contentRedacted
          );
          l4Evidence.push({
            path: hit.path,
            proposalId: src.proposalId,
            title: src.title,
            machineId: ref.machineId,
            sessionId: ref.sessionId,
            eventId: ref.eventId,
            hostSeq: env?.hostSeq,
            agentType: env?.event.agentType,
            localStartedAt: env?.event.localStartedAt,
            existsInRaw: Boolean(env),
            snippet: (
              firstText?.errorMessage ??
              firstText?.contentRedacted ??
              ''
            ).slice(0, 160),
          });
          if (l4Evidence.length >= 12) break;
        }
        if (l4Evidence.length >= 12) break;
      }
      if (l4Evidence.length >= 12) break;
    }

    return {
      query,
      modelId,
      tokens,
      revision: bundle.manifest.revision,
      l1Anchors: { timelineDates, topicCategories, skills },
      l2Hits: topL2,
      l3Loaded,
      l4Evidence,
    };
  }

  public registerConfigReloadHandler(
    fn: (cfg: MasterRuntimeConfig) => Promise<void> | void
  ): void {
    this.configReloadHandler = fn;
  }

  public setTeacherProviderLabel(label: string): void {
    this.teacherProviderLabel = label;
    this.teacherProviderLabelExplicit = true;
  }

  private getEffectiveTeacherProviderLabel(cfg?: MasterRuntimeConfig): string {
    if (this.teacherProviderLabelExplicit) {
      return this.teacherProviderLabel;
    }
    const resolved = cfg ?? this.loadRuntimeConfig();
    if (isTeacherConfigActive(resolved)) {
      const activeProf = resolved.activeTeacherProfileId
        ? (resolved.teacherProfiles ?? []).find(
            (p) => p.id === resolved.activeTeacherProfileId
          )
        : undefined;
      const prefix = activeProf?.name ? `${activeProf.name} · ` : '';
      return `${prefix}${resolved.teacherModel} (预算 $${resolved.dailyMaxTeacherUsd}/天)`;
    }
    return '规则降级模式';
  }

  private normalizeRuntimeConfig(
    raw: MasterRuntimeConfig,
    hadExplicitProfilesArray: boolean
  ): MasterRuntimeConfig {
    let profiles: TeacherKeyProfile[] = Array.isArray(raw.teacherProfiles)
      ? raw.teacherProfiles
          .filter(
            (p): p is TeacherKeyProfile =>
              Boolean(p && typeof p === 'object' && typeof p.id === 'string')
          )
          .map((p) => ({
            id: p.id,
            name: String(p.name ?? p.id).trim() || p.id,
            provider:
              String(p.provider ?? '').trim() ||
              inferTeacherProvider(p.baseUrl ?? '', p.model ?? ''),
            baseUrl: String(p.baseUrl ?? '').trim(),
            apiKey: String(p.apiKey ?? '').trim(),
            model: String(p.model ?? '').trim() || 'gpt-4o-mini',
            inputUsdPerMillion:
              p.inputUsdPerMillion !== undefined &&
              Number.isFinite(Number(p.inputUsdPerMillion))
                ? Number(p.inputUsdPerMillion)
                : undefined,
            outputUsdPerMillion:
              p.outputUsdPerMillion !== undefined &&
              Number.isFinite(Number(p.outputUsdPerMillion))
                ? Number(p.outputUsdPerMillion)
                : undefined,
            createdAt: p.createdAt || new Date().toISOString(),
            updatedAt: p.updatedAt || new Date().toISOString(),
            lastTestedAt: p.lastTestedAt,
            lastTestOk: p.lastTestOk,
            lastTestMessage: p.lastTestMessage,
          }))
      : [];

    let activeId: string | null =
      raw.activeTeacherProfileId === null
        ? null
        : typeof raw.activeTeacherProfileId === 'string' &&
            raw.activeTeacherProfileId.trim() !== ''
          ? raw.activeTeacherProfileId.trim()
          : null;

    // Auto-migrate legacy single-key / env config into a 'default' profile when teacherProfiles wasn't explicitly saved yet
    if (
      !hadExplicitProfilesArray &&
      profiles.length === 0 &&
      (raw.teacherApiBaseUrl.trim() || raw.teacherApiKey.trim())
    ) {
      const nowIso = new Date().toISOString();
      profiles = [
        {
          id: 'default',
          name: '默认 Teacher 配置',
          provider: inferTeacherProvider(raw.teacherApiBaseUrl, raw.teacherModel),
          baseUrl: raw.teacherApiBaseUrl.trim(),
          apiKey: raw.teacherApiKey.trim(),
          model: raw.teacherModel.trim() || 'gpt-4o-mini',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];
      activeId = 'default';
    }

    if (activeId && !profiles.some((p) => p.id === activeId)) {
      activeId =
        profiles.find((p) => isTeacherProfileRunnable(p))?.id ??
        profiles[0]?.id ??
        null;
    }

    const activeProfile = activeId
      ? profiles.find((p) => p.id === activeId) ?? null
      : null;

    const teacherApiBaseUrl = activeProfile
      ? activeProfile.baseUrl
      : activeId === null && hadExplicitProfilesArray
        ? ''
        : raw.teacherApiBaseUrl.trim();
    const teacherApiKey = activeProfile
      ? activeProfile.apiKey
      : activeId === null && hadExplicitProfilesArray
        ? ''
        : raw.teacherApiKey.trim();
    const teacherModel = activeProfile
      ? activeProfile.model
      : raw.teacherModel.trim() || 'gpt-4o-mini';

    const fallbackPublishAutoMode = normalizePublishAutoMode(
      this.config.publishAutoMode ?? process.env.PUBLISH_AUTO_MODE,
      'tiered'
    );
    const publishAutoMode = normalizePublishAutoMode(
      raw.publishAutoMode,
      fallbackPublishAutoMode
    );

    return {
      ...raw,
      teacherApiBaseUrl,
      teacherApiKey,
      teacherModel,
      publishAutoMode,
      activeTeacherProfileId: activeId,
      teacherProfiles: profiles,
    };
  }

  public loadRuntimeConfig(): MasterRuntimeConfig {
    const defaults: MasterRuntimeConfig = {
      teacherApiBaseUrl: process.env.TEACHER_API_BASE_URL?.trim() ?? '',
      teacherApiKey: process.env.TEACHER_API_KEY?.trim() ?? '',
      teacherModel: process.env.TEACHER_MODEL?.trim() || 'gpt-4o-mini',
      dailyMaxTeacherUsd: Number(process.env.DAILY_MAX_TEACHER_USD ?? 0.5),
      dailyMaxTeacherTokens: Number(
        process.env.DAILY_MAX_TEACHER_TOKENS ?? 200000
      ),
      sleepCronHour: Number(process.env.SLEEP_CRON_HOUR ?? 2),
      sleepFlushWaitMs: Number(process.env.SLEEP_FLUSH_WAIT_MS ?? 15000),
      publishAutoMode: normalizePublishAutoMode(
        this.config.publishAutoMode ?? process.env.PUBLISH_AUTO_MODE,
        'tiered'
      ),
    };
    if (!fs.existsSync(this.runtimeConfigPath)) {
      return this.normalizeRuntimeConfig(defaults, false);
    }
    try {
      const saved = JSON.parse(
        fs.readFileSync(this.runtimeConfigPath, 'utf8')
      ) as Partial<MasterRuntimeConfig>;
      const merged: MasterRuntimeConfig = {
        ...defaults,
        ...saved,
      };
      return this.normalizeRuntimeConfig(
        merged,
        Array.isArray(saved.teacherProfiles)
      );
    } catch {
      return this.normalizeRuntimeConfig(defaults, false);
    }
  }

  private sanitizeTeacherProfile(
    p: TeacherKeyProfile,
    activeId: string | null
  ): SanitizedTeacherKeyProfile {
    return {
      id: p.id,
      name: p.name,
      provider: p.provider,
      baseUrl: p.baseUrl,
      model: p.model,
      hasApiKey: Boolean(p.apiKey),
      canRun: isTeacherProfileRunnable(p),
      apiKeyMasked: maskSecret(p.apiKey),
      keyFingerprint: p.apiKey ? sha256Hex(p.apiKey).slice(0, 12) : '',
      inputUsdPerMillion: p.inputUsdPerMillion,
      outputUsdPerMillion: p.outputUsdPerMillion,
      isActive: p.id === activeId,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      lastTestedAt: p.lastTestedAt,
      lastTestOk: p.lastTestOk,
      lastTestMessage: p.lastTestMessage,
    };
  }

  public listSanitizedTeacherProfiles(): {
    activeTeacherProfileId: string | null;
    profiles: SanitizedTeacherKeyProfile[];
  } {
    const cfg = this.loadRuntimeConfig();
    const activeId = cfg.activeTeacherProfileId ?? null;
    return {
      activeTeacherProfileId: activeId,
      profiles: (cfg.teacherProfiles ?? []).map((p) =>
        this.sanitizeTeacherProfile(p, activeId)
      ),
    };
  }

  private async persistAndReloadConfig(
    next: MasterRuntimeConfig
  ): Promise<MasterRuntimeConfig> {
    const normalized = this.normalizeRuntimeConfig(next, true);
    writeSecretJsonSync(this.runtimeConfigPath, normalized);
    if (this.configReloadHandler) {
      await this.configReloadHandler(normalized);
    }
    return normalized;
  }

  public async updateRuntimeConfig(
    patch: Partial<MasterRuntimeConfig>
  ): Promise<MasterRuntimeConfig> {
    const current = this.loadRuntimeConfig();
    const profiles = [...(current.teacherProfiles ?? [])];
    let activeId = current.activeTeacherProfileId ?? null;

    const hasNonEmptyBaseUrl =
      patch.teacherApiBaseUrl !== undefined &&
      patch.teacherApiBaseUrl.trim() !== '';
    const hasClearedBaseUrl =
      patch.teacherApiBaseUrl !== undefined &&
      patch.teacherApiBaseUrl.trim() === '';
    const touchedTeacherFields =
      hasNonEmptyBaseUrl ||
      (patch.teacherApiKey !== undefined && patch.teacherApiKey.trim() !== '') ||
      (patch.teacherModel !== undefined && patch.teacherModel.trim() !== '');

    const nextBaseUrl =
      patch.teacherApiBaseUrl !== undefined
        ? validateTeacherBaseUrl(patch.teacherApiBaseUrl)
        : current.teacherApiBaseUrl;
    const nextApiKey =
      patch.teacherApiKey !== undefined && patch.teacherApiKey.trim() !== ''
        ? patch.teacherApiKey.trim()
        : current.teacherApiKey;
    const nextModel =
      patch.teacherModel !== undefined && patch.teacherModel.trim() !== ''
        ? patch.teacherModel.trim()
        : current.teacherModel;

    if (hasClearedBaseUrl && !touchedTeacherFields) {
      // Explicit empty teacherApiBaseUrl switches to heuristic mode without corrupting saved profiles
      activeId = null;
    } else if (touchedTeacherFields) {
      const nowIso = new Date().toISOString();
      const idx = activeId
        ? profiles.findIndex((p) => p.id === activeId)
        : profiles.findIndex((p) => p.id === 'default');
      if (idx >= 0) {
        profiles[idx] = {
          ...profiles[idx],
          baseUrl: nextBaseUrl,
          apiKey: nextApiKey,
          model: nextModel,
          provider:
            profiles[idx].provider ||
            inferTeacherProvider(nextBaseUrl, nextModel),
          updatedAt: nowIso,
        };
        activeId = profiles[idx].id;
      } else if (nextBaseUrl || nextApiKey) {
        profiles.push({
          id: 'default',
          name: '默认 Teacher 配置',
          provider: inferTeacherProvider(nextBaseUrl, nextModel),
          baseUrl: nextBaseUrl,
          apiKey: nextApiKey,
          model: nextModel,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        activeId = 'default';
      }
    }

    let nextPublishAutoMode = current.publishAutoMode;
    if (patch.publishAutoMode !== undefined) {
      const candidate = String(patch.publishAutoMode).trim();
      if (!VALID_PUBLISH_AUTO_MODES.has(candidate as PublishAutoMode)) {
        throw new HttpError(
          400,
          `无效的发布自动化策略 (publishAutoMode): ${candidate}（可选 manual / tiered / full_auto）`
        );
      }
      nextPublishAutoMode = candidate as PublishAutoMode;
    }

    const next: MasterRuntimeConfig = {
      teacherApiBaseUrl: nextBaseUrl,
      teacherApiKey: nextApiKey,
      teacherModel: nextModel,
      dailyMaxTeacherUsd:
        patch.dailyMaxTeacherUsd !== undefined &&
        !Number.isNaN(Number(patch.dailyMaxTeacherUsd)) &&
        Number(patch.dailyMaxTeacherUsd) >= 0
          ? Number(patch.dailyMaxTeacherUsd)
          : current.dailyMaxTeacherUsd,
      dailyMaxTeacherTokens:
        patch.dailyMaxTeacherTokens !== undefined &&
        !Number.isNaN(Number(patch.dailyMaxTeacherTokens)) &&
        Number(patch.dailyMaxTeacherTokens) >= 0
          ? Number(patch.dailyMaxTeacherTokens)
          : current.dailyMaxTeacherTokens,
      sleepCronHour:
        patch.sleepCronHour !== undefined &&
        !Number.isNaN(Number(patch.sleepCronHour))
          ? Math.max(-1, Math.min(23, Math.trunc(Number(patch.sleepCronHour))))
          : current.sleepCronHour,
      sleepFlushWaitMs:
        patch.sleepFlushWaitMs !== undefined &&
        !Number.isNaN(Number(patch.sleepFlushWaitMs)) &&
        Number(patch.sleepFlushWaitMs) >= 0
          ? Number(patch.sleepFlushWaitMs)
          : current.sleepFlushWaitMs,
      publishAutoMode: nextPublishAutoMode,
      activeTeacherProfileId: activeId,
      teacherProfiles: profiles,
    };
    return this.persistAndReloadConfig(next);
  }

  public async upsertTeacherProfile(input: {
    id?: string;
    name: string;
    provider?: string;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model: string;
    inputUsdPerMillion?: number | null;
    outputUsdPerMillion?: number | null;
    activate?: boolean;
  }): Promise<{
    profile: SanitizedTeacherKeyProfile;
    activeTeacherProfileId: string | null;
  }> {
    const name = String(input.name ?? '').trim();
    if (!name || name.length > 80) {
      throw new HttpError(400, '配置名称不能为空且不能超过 80 字符');
    }
    const baseUrl = validateTeacherBaseUrl(input.baseUrl);
    if (!baseUrl) {
      throw new HttpError(400, 'Teacher API Base URL 不能为空');
    }
    const model = String(input.model ?? '').trim();
    if (!model || model.length > 120) {
      throw new HttpError(400, '模型名称不能为空且不能超过 120 字符');
    }

    const current = this.loadRuntimeConfig();
    const profiles = [...(current.teacherProfiles ?? [])];
    const nowIso = new Date().toISOString();

    let targetId = input.id ? String(input.id).trim() : '';
    if (targetId && !isSafeIdSegment(targetId)) {
      throw new HttpError(400, `非法的配置 ID: ${targetId}`);
    }

    const existingIdx = targetId
      ? profiles.findIndex((p) => p.id === targetId)
      : -1;
    const existing = existingIdx >= 0 ? profiles[existingIdx] : null;
    if (!targetId) {
      targetId = `tk_${crypto.randomBytes(6).toString('hex')}`;
    }

    const incomingKey =
      input.apiKey !== undefined ? String(input.apiKey).trim() : '';
    const resolvedKey = input.clearApiKey
      ? ''
      : incomingKey || existing?.apiKey || '';

    const parseRate = (val: unknown, fallback?: number): number | undefined => {
      if (val === undefined) return fallback;
      if (val === null || val === '') return undefined;
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) {
        throw new HttpError(400, '费率必须为非负数字');
      }
      return n;
    };

    const provider =
      String(input.provider ?? '').trim() ||
      inferTeacherProvider(baseUrl, model);

    const savedProfile: TeacherKeyProfile = {
      id: targetId,
      name,
      provider,
      baseUrl,
      apiKey: resolvedKey,
      model,
      inputUsdPerMillion: parseRate(
        input.inputUsdPerMillion,
        existing?.inputUsdPerMillion
      ),
      outputUsdPerMillion: parseRate(
        input.outputUsdPerMillion,
        existing?.outputUsdPerMillion
      ),
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      lastTestedAt: existing?.lastTestedAt,
      lastTestOk: existing?.lastTestOk,
      lastTestMessage: existing?.lastTestMessage,
    };

    if (existingIdx >= 0) {
      profiles[existingIdx] = savedProfile;
    } else {
      profiles.push(savedProfile);
    }

    let activeId = current.activeTeacherProfileId ?? null;
    if (input.activate === true) {
      activeId = savedProfile.id;
    } else if (input.activate === false && activeId === savedProfile.id) {
      activeId = null;
    } else if (
      input.activate !== false &&
      !activeId &&
      profiles.length === 1
    ) {
      activeId = savedProfile.id;
    }

    const updated = await this.persistAndReloadConfig({
      ...current,
      activeTeacherProfileId: activeId,
      teacherProfiles: profiles,
    });

    const outProf = (updated.teacherProfiles ?? []).find(
      (p) => p.id === savedProfile.id
    )!;
    return {
      profile: this.sanitizeTeacherProfile(
        outProf,
        updated.activeTeacherProfileId ?? null
      ),
      activeTeacherProfileId: updated.activeTeacherProfileId ?? null,
    };
  }

  public async activateTeacherProfile(profileId: string | null): Promise<{
    activeTeacherProfileId: string | null;
    teacherProvider: string;
  }> {
    const current = this.loadRuntimeConfig();
    const profiles = [...(current.teacherProfiles ?? [])];
    let nextActiveId: string | null = null;

    if (profileId && profileId !== 'none') {
      const found = profiles.find((p) => p.id === profileId);
      if (!found) {
        throw new HttpError(404, `未找到 Teacher 密钥配置: ${profileId}`);
      }
      nextActiveId = found.id;
    }

    const updated = await this.persistAndReloadConfig({
      ...current,
      activeTeacherProfileId: nextActiveId,
      teacherProfiles: profiles,
    });
    return {
      activeTeacherProfileId: updated.activeTeacherProfileId ?? null,
      teacherProvider: this.getEffectiveTeacherProviderLabel(),
    };
  }

  public async deleteTeacherProfile(profileId: string): Promise<{
    deletedId: string;
    activeTeacherProfileId: string | null;
  }> {
    const current = this.loadRuntimeConfig();
    const profiles = [...(current.teacherProfiles ?? [])];
    const idx = profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) {
      throw new HttpError(404, `未找到 Teacher 密钥配置: ${profileId}`);
    }
    profiles.splice(idx, 1);

    let activeId = current.activeTeacherProfileId ?? null;
    if (activeId === profileId) {
      activeId =
        profiles.find((p) => isTeacherProfileRunnable(p))?.id ?? null;
    }

    const updated = await this.persistAndReloadConfig({
      ...current,
      activeTeacherProfileId: activeId,
      teacherProfiles: profiles,
    });
    return {
      deletedId: profileId,
      activeTeacherProfileId: updated.activeTeacherProfileId ?? null,
    };
  }

  private sanitizeUpstreamSnippet(text: string, secretToStrip: string): string {
    let cleaned = String(text ?? '');
    if (secretToStrip && secretToStrip.length >= 4) {
      cleaned = cleaned.split(secretToStrip).join('[REDACTED:KEY]');
    }
    return this.redactor.redactString(cleaned).slice(0, 240);
  }

  public async testTeacherConnectivity(input: {
    profileId?: string;
    provider?: string;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  }): Promise<TeacherConnectivityTestResult> {
    const current = this.loadRuntimeConfig();
    const profiles = [...(current.teacherProfiles ?? [])];
    const matchedProfile = input.profileId
      ? profiles.find((p) => p.id === input.profileId)
      : undefined;
    if (input.profileId && !matchedProfile) {
      throw new HttpError(404, `未找到 Teacher 密钥配置: ${input.profileId}`);
    }

    const rawBase = input.baseUrl?.trim() || matchedProfile?.baseUrl || '';
    const baseUrl = validateTeacherBaseUrl(rawBase);
    if (!baseUrl) {
      throw new HttpError(400, '请提供有效的 Teacher API Base URL');
    }

    const matchedNormBase = matchedProfile?.baseUrl
      ? validateTeacherBaseUrl(matchedProfile.baseUrl)
      : '';
    const baseUrlChanged = Boolean(
      matchedProfile && input.baseUrl?.trim() && baseUrl !== matchedNormBase
    );
    const incomingApiKey = input.apiKey?.trim() || '';

    // Security guard: never send a saved profile's secret API key to a DIFFERENT unsaved Base URL!
    if (baseUrlChanged && !incomingApiKey && matchedProfile?.apiKey) {
      throw new HttpError(
        400,
        '修改 API Base URL 后请重新填写对应的 API Key 再测试连通性，防止旧密钥被发送到新端点'
      );
    }

    const model = input.model?.trim() || matchedProfile?.model || '';
    if (!model) {
      throw new HttpError(400, '请提供要测试的 Teacher 模型名称');
    }

    const provider =
      String(input.provider ?? '').trim().toLowerCase() ||
      String(matchedProfile?.provider ?? '').trim().toLowerCase() ||
      inferTeacherProvider(baseUrl, model);

    const apiKey =
      incomingApiKey || (!baseUrlChanged ? matchedProfile?.apiKey || '' : '');
    if (!apiKey && provider !== 'local') {
      throw new HttpError(400, '该配置尚未填写 API Key，无法执行连通性测试');
    }

    const testingExactSavedProfile = Boolean(
      matchedProfile &&
        !baseUrlChanged &&
        !incomingApiKey &&
        (!input.model?.trim() || input.model.trim() === matchedProfile.model)
    );

    const testedAt = new Date().toISOString();
    let result: TeacherConnectivityTestResult;

    if (this.teacherConnectivityTester) {
      const custom = await this.teacherConnectivityTester({
        baseUrl,
        apiKey,
        model,
      });
      result = {
        ...custom,
        replyPreview: custom.replyPreview
          ? this.sanitizeUpstreamSnippet(custom.replyPreview, apiKey)
          : undefined,
        error: custom.error
          ? this.sanitizeUpstreamSnippet(custom.error, apiKey)
          : undefined,
        testedAt,
      };
    } else {
      const t0 = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const reqHeaders: Record<string, string> = {
          'content-type': 'application/json',
        };
        if (apiKey) {
          reqHeaders.authorization = `Bearer ${apiKey}`;
        }
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: reqHeaders,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'Reply with OK' }],
            max_tokens: 8,
            temperature: 0,
          }),
          signal: controller.signal,
        });
        const latencyMs = Math.round(performance.now() - t0);
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          result = {
            ok: false,
            latencyMs,
            status: res.status,
            model,
            error: `HTTP ${res.status}: ${this.sanitizeUpstreamSnippet(errText, apiKey) || res.statusText}`,
            testedAt,
          };
        } else {
          const data = (await res.json().catch(() => ({}))) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const reply = this.sanitizeUpstreamSnippet(
            data.choices?.[0]?.message?.content ?? 'OK',
            apiKey
          );
          result = {
            ok: true,
            latencyMs,
            status: res.status,
            model,
            replyPreview: reply || 'OK',
            testedAt,
          };
        }
      } catch (err) {
        const latencyMs = Math.round(performance.now() - t0);
        const msg = err instanceof Error ? err.message : String(err);
        result = {
          ok: false,
          latencyMs,
          model,
          error: this.sanitizeUpstreamSnippet(msg, apiKey),
          testedAt,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    // Only persist test status onto the saved profile when testing that saved profile's actual parameters
    if (matchedProfile && testingExactSavedProfile) {
      const idx = profiles.findIndex((p) => p.id === matchedProfile.id);
      if (idx >= 0) {
        profiles[idx] = {
          ...profiles[idx],
          lastTestedAt: testedAt,
          lastTestOk: result.ok,
          lastTestMessage: result.ok
            ? `连通成功 (${result.latencyMs}ms)`
            : (result.error ?? '测试失败').slice(0, 140),
        };
        writeSecretJsonSync(
          this.runtimeConfigPath,
          this.normalizeRuntimeConfig(
            { ...current, teacherProfiles: profiles },
            true
          )
        );
      }
    }

    return result;
  }

  public getTeacherDailyBudget(): {
    day: string;
    usedTokens: number;
    usedUsd: number;
    maxTokensPerDay: number;
    maxUsdPerDay: number;
  } {
    const cfg = this.loadRuntimeConfig();
    const today = formatLocalDate();
    let usedTokens = 0;
    let usedUsd = 0;
    try {
      const hasTable = this.sqlite.db
        .prepare(
          `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'teacher_daily_budget' LIMIT 1`
        )
        .get();
      if (hasTable) {
        const row = this.sqlite.db
          .prepare(
            `SELECT used_tokens, used_usd FROM teacher_daily_budget WHERE day = ? LIMIT 1`
          )
          .get(today) as { used_tokens?: number; used_usd?: number } | undefined;
        usedTokens = Number(row?.used_tokens ?? 0);
        usedUsd = Number(Number(row?.used_usd ?? 0).toFixed(6));
      }
    } catch {
      // Ignore if table not initialized
    }
    return {
      day: today,
      usedTokens,
      usedUsd,
      maxTokensPerDay: cfg.dailyMaxTeacherTokens,
      maxUsdPerDay: cfg.dailyMaxTeacherUsd,
    };
  }

  /**
   * Evaluates a specific list of staged pending proposals against the active
   * `publishAutoMode` policy (`manual` | `tiered` | `full_auto`).
   * - Strictly scoped to `proposalIds` so unrelated pre-existing pending/approved
   *   proposals are NEVER touched or swept into publication.
   * - Strictly executes through the 4-layer Hard Core `PublishEngine.publishApproved()`
   *   gate (`forceOverride: false`); any gate rejection reverts the proposal to `pending`
   *   with an `[Auto-Publish Hold]` reviewNote.
   */
  public async evaluateAutoPublishForProposals(
    proposalIds: string[]
  ): Promise<AutoPublishEvaluationResult> {
    const mode = this.loadRuntimeConfig().publishAutoMode;
    const uniqueIds = [...new Set(proposalIds)].filter(Boolean);
    const eligibleIds: string[] = [];
    const heldBackIds: string[] = [];

    for (const id of uniqueIds) {
      const prop = this.publishEngine.getProposal(id);
      if (!prop || prop.status !== 'pending') continue;
      const decision = isProposalEligibleForAutoPublish(prop, mode);
      if (decision.eligible) {
        eligibleIds.push(prop.proposalId);
      } else {
        heldBackIds.push(prop.proposalId);
      }
    }

    if (eligibleIds.length === 0) {
      return {
        mode,
        eligibleIds: [],
        heldBackIds,
        autoPublishedCount: 0,
        autoPublishedIds: [],
        pendingReviewCount: heldBackIds.length,
        rejectedReasons: [],
      };
    }

    // Synchronous critical section: provisionally approve ONLY eligibleIds and run 4-layer gate
    const provisionallyApproved: string[] = [];
    let pubRes: ReturnType<PublishEngine['publishApproved']>;
    try {
      for (const id of eligibleIds) {
        this.publishEngine.reviewProposal(id, 'approved', {
          reviewNote: `[Auto-Publish:${mode}]`,
        });
        provisionallyApproved.push(id);
      }
      pubRes = this.publishEngine.publishApproved({
        maxBlastRadiusRatio: this.config.maxBlastRadiusRatio ?? 0.2,
        forceOverride: false,
        onlyProposalIds: provisionallyApproved,
        revertToPendingOnGateFailure: true,
      });
    } catch (err) {
      for (const id of provisionallyApproved) {
        const cur = this.publishEngine.getProposal(id);
        if (cur && cur.status === 'approved') {
          this.publishEngine.revertProposalToPending(
            id,
            `[Auto-Publish Hold] ${this.redactor.redactString(
              err instanceof Error ? err.message : String(err)
            )}`
          );
        }
      }
      throw err;
    }

    const sanitizedReasons = (pubRes.rejectedReasons ?? []).map((r) =>
      this.redactor.redactString(r)
    );

    if (pubRes.ok && pubRes.revision) {
      this.applyPublishedProposalLifecycles(
        pubRes.manifest?.proposalIds ?? [],
        pubRes.revision
      );
      await this.kernel.ctx.parallel('release/published', pubRes.revision);
      this.emitAdminEvent('release', {
        revision: pubRes.revision,
        fileCount: Object.keys(pubRes.manifest?.files ?? {}).length,
        source: 'auto_publish',
        mode,
      });
      this.emitAdminEvent('proposal', {
        action: 'auto_published',
        revision: pubRes.revision,
        counts: this.getProposalCounts(),
      });
      const autoPublishedIds = pubRes.manifest?.proposalIds ?? [];
      const publishedSet = new Set(autoPublishedIds);
      const gateHeldIds = provisionallyApproved.filter(
        (id) => !publishedSet.has(id)
      );
      return {
        mode,
        eligibleIds: provisionallyApproved,
        heldBackIds: [...heldBackIds, ...gateHeldIds],
        autoPublishedCount: autoPublishedIds.length,
        autoPublishedIds,
        autoPublishedRevision: pubRes.revision,
        pendingReviewCount: heldBackIds.length + gateHeldIds.length,
        rejectedReasons: sanitizedReasons,
      };
    }

    // Safety invariant: ensure no provisionally approved proposal ever remains stranded in 'approved'
    for (const id of provisionallyApproved) {
      const cur = this.publishEngine.getProposal(id);
      if (cur && cur.status === 'approved') {
        this.publishEngine.revertProposalToPending(
          id,
          `[Auto-Publish Hold] ${sanitizedReasons[0] ?? 'Publish gate rejected'}`
        );
      }
    }

    return {
      mode,
      eligibleIds: provisionallyApproved,
      heldBackIds: [...heldBackIds, ...provisionallyApproved],
      autoPublishedCount: 0,
      autoPublishedIds: [],
      pendingReviewCount: heldBackIds.length + provisionallyApproved.length,
      rejectedReasons: sanitizedReasons,
      trippedBlastRadius: pubRes.trippedBlastRadius,
    };
  }

  public loadSleepHistory(): SleepRunHistoryEntry[] {
    if (!fs.existsSync(this.sleepHistoryPath)) return [];
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.sleepHistoryPath, 'utf8')
      ) as unknown;
      return Array.isArray(parsed) ? (parsed as SleepRunHistoryEntry[]) : [];
    } catch {
      return [];
    }
  }

  public recordSleepRun(
    triggerSource: 'manual' | 'scheduled',
    opts: { day?: string; force?: boolean; reprocess?: boolean },
    resultOrError: unknown,
    triggeredAt = new Date().toISOString()
  ): SleepRunHistoryEntry {
    const finishedAt = new Date().toISOString();
    const isErr = resultOrError instanceof Error;
    const obj =
      !isErr && resultOrError && typeof resultOrError === 'object'
        ? (resultOrError as Record<string, unknown>)
        : {};
    const rawTeacherErrors = Array.isArray(obj.teacherErrors)
      ? obj.teacherErrors.map((e) => this.redactor.redactString(String(e)))
      : undefined;
    const rawAutoPublishReasons = Array.isArray(obj.autoPublishRejectedReasons)
      ? obj.autoPublishRejectedReasons.map((r) =>
          this.redactor.redactString(String(r))
        )
      : undefined;
    const proposalsCreatedCount = Array.isArray(obj.proposalsCreated)
      ? obj.proposalsCreated.length
      : 0;
    const autoPublishedCount =
      obj.autoPublishedCount !== undefined ? Number(obj.autoPublishedCount) : 0;
    const pendingReviewCount =
      obj.pendingReviewCount !== undefined
        ? Number(obj.pendingReviewCount)
        : Math.max(0, proposalsCreatedCount - autoPublishedCount);
    const entry: SleepRunHistoryEntry = {
      runId: `slp_${crypto.randomBytes(4).toString('hex')}`,
      triggerSource,
      triggeredAt,
      finishedAt,
      day:
        typeof obj.day === 'string' && obj.day
          ? obj.day
          : opts.day || formatLocalDate(),
      force: Boolean(opts.force),
      reprocess: Boolean(opts.reprocess),
      status: isErr ? 'error' : String(obj.status ?? 'completed'),
      totalEvents: Number(obj.totalEvents ?? 0),
      skippedLocalOnlyCount: Number(obj.skippedLocalOnlyCount ?? 0),
      skippedAlreadyDistilledCount: Number(
        obj.skippedAlreadyDistilledCount ?? 0
      ),
      triagedHighValueCount: Number(obj.triagedHighValueCount ?? 0),
      proposalsCreatedCount,
      dpoPairsExported: Number(obj.dpoPairsExported ?? 0),
      deferredCount: Number(obj.deferredCount ?? 0),
      busyMachines: Array.isArray(obj.busyMachines)
        ? obj.busyMachines.map(String)
        : undefined,
      backupFile:
        typeof obj.backupFile === 'string' ? obj.backupFile : undefined,
      teacherErrors:
        rawTeacherErrors && rawTeacherErrors.length > 0
          ? rawTeacherErrors
          : undefined,
      publishAutoMode:
        typeof obj.publishAutoMode === 'string'
          ? normalizePublishAutoMode(
              obj.publishAutoMode,
              this.loadRuntimeConfig().publishAutoMode
            )
          : this.loadRuntimeConfig().publishAutoMode,
      autoPublishedRevision:
        typeof obj.autoPublishedRevision === 'string' &&
        obj.autoPublishedRevision
          ? obj.autoPublishedRevision
          : undefined,
      autoPublishedCount,
      pendingReviewCount,
      autoPublishRejectedReasons:
        rawAutoPublishReasons && rawAutoPublishReasons.length > 0
          ? rawAutoPublishReasons
          : undefined,
      error: isErr
        ? this.redactor.redactString(resultOrError.message)
        : undefined,
    };

    const next = [entry, ...this.loadSleepHistory()].slice(0, 15);
    try {
      atomicWriteFileSync(this.sleepHistoryPath, JSON.stringify(next, null, 2));
    } catch {
      // Never fail sleep run if history persistence fails
    }
    return entry;
  }

  public getSleepStatus(): {
    enabled: boolean;
    running: boolean;
    cronHour: number;
    flushWaitMs: number;
    publishAutoMode: PublishAutoMode;
    teacherProvider: string;
    teacherMode: 'llm' | 'heuristic';
    activeTeacherProfileName: string | null;
    budget: ReturnType<MasterServer['getTeacherDailyBudget']>;
    lastRun: SleepRunHistoryEntry | null;
    history: SleepRunHistoryEntry[];
  } {
    const cfg = this.loadRuntimeConfig();
    const history = this.loadSleepHistory();
    const activeProfile = cfg.activeTeacherProfileId
      ? (cfg.teacherProfiles ?? []).find(
          (p) => p.id === cfg.activeTeacherProfileId
        ) ?? null
      : null;
    const teacherMode: 'llm' | 'heuristic' = isTeacherConfigActive(cfg)
      ? 'llm'
      : 'heuristic';
    return {
      enabled: Boolean(this.sleepRunner),
      running: this.sleepInFlight || this.nodeMonitor.sleepActive,
      cronHour: cfg.sleepCronHour,
      flushWaitMs: cfg.sleepFlushWaitMs,
      publishAutoMode: cfg.publishAutoMode,
      teacherProvider: this.getEffectiveTeacherProviderLabel(),
      teacherMode,
      activeTeacherProfileName: activeProfile?.name ?? null,
      budget: this.getTeacherDailyBudget(),
      lastRun: history[0] ?? null,
      history,
    };
  }

  private buildPublishedSummary(): {
    currentRevision: string | null;
    revisionCount: number;
    totalFiles: number;
    lastPublishedAt: string | null;
    countsByGroup: {
      timeline: number;
      decisions: number;
      pitfalls: number;
      verified: number;
      features: number;
      skills: number;
      other: number;
    };
  } {
    const currentRevision = this.publishEngine.getCurrentRevision();
    const revisions = this.publishEngine.listRevisions();
    const manifest = currentRevision
      ? this.publishEngine.getManifest(currentRevision)
      : null;
    const countsByGroup = {
      timeline: 0,
      decisions: 0,
      pitfalls: 0,
      verified: 0,
      features: 0,
      skills: 0,
      other: 0,
    };
    const fileKeys = manifest ? Object.keys(manifest.files) : [];
    for (const rel of fileKeys) {
      if (rel.startsWith('timeline/')) countsByGroup.timeline += 1;
      else if (rel.startsWith('topics/decisions/')) countsByGroup.decisions += 1;
      else if (rel.startsWith('topics/pitfalls/')) countsByGroup.pitfalls += 1;
      else if (rel.startsWith('topics/verified/')) countsByGroup.verified += 1;
      else if (rel.startsWith('topics/features/')) countsByGroup.features += 1;
      else if (rel.startsWith('skills/')) countsByGroup.skills += 1;
      else countsByGroup.other += 1;
    }
    return {
      currentRevision,
      revisionCount: revisions.length,
      totalFiles: fileKeys.length,
      lastPublishedAt: manifest?.publishedAt ?? null,
      countsByGroup,
    };
  }

  private isAdminAuthorized(req: http.IncomingMessage): boolean {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return false;
    const token = header.slice('Bearer '.length).trim();
    return this.verifyAdminTokenRaw(token);
  }

  private redactIngestedEvent(ev: EventRecord): EventRecord {
    return {
      ...ev,
      steps: Array.isArray(ev.steps)
        ? ev.steps.map((step) => ({
            ...step,
            contentRedacted: step.contentRedacted
              ? this.redactor.redactString(step.contentRedacted)
              : undefined,
            errorMessage: step.errorMessage
              ? this.redactor.redactString(step.errorMessage)
              : undefined,
            inputRedacted: this.redactor.redactUnknown(step.inputRedacted),
            outputRedacted: this.redactor.redactUnknown(step.outputRedacted),
          }))
        : [],
    };
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method ?? 'GET';
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;

    try {
      // Pluggable route extensions (Wave 3 single-place extensibility)
      for (const route of this.extraRoutes) {
        if (
          (route.method === '*' || route.method === method) &&
          route.match(pathname)
        ) {
          const handled = await route.handle({
            req,
            res,
            url: parsedUrl,
            master: this,
            readJson: <T>() => readJsonBody<T>(req),
            sendJson: (code, body) => sendJson(res, code, body),
          });
          if (handled) return;
        }
      }

      // Health check
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          masterId: this.config.masterId,
          protocolVersion: PROTOCOL_VERSION,
          currentRevision: this.publishEngine.getCurrentRevision(),
          serverTime: new Date().toISOString(),
        });
      }

      // Built-in LAN Web Dashboard & Review Console (served on both / and /review)
      if (method === 'GET' && (pathname === '/' || pathname === '/review')) {
        return sendHtml(res, this.dashboardRenderer());
      }

      // Public device pairing redemption
      if (method === 'POST' && pathname === '/api/pair/redeem') {
        const body = await readJsonBody<PairRedeemRequest>(req);
        const result = this.auth.redeemPairingCode(
          body,
          this.config.masterId,
          this.publishEngine.getCurrentRevision()
        );
        this.nodeMonitor.registerOrUpdateOnPair(
          result.machineId,
          body.role ?? 'worker',
          body.relayPath ?? [result.machineId],
          body.protocolVersion,
          body.probeUrl,
          body.capabilities
        );
        this.emitAdminEvent('node', {
          machineId: result.machineId,
          action: 'paired',
          timestamp: new Date().toISOString(),
        });
        return sendJson(res, 200, result);
      }

      // Admin routes
      if (pathname.startsWith('/api/admin/')) {
        if (!this.isAdminAuthorized(req)) {
          return sendJson(res, 401, { error: 'Unauthorized admin request' });
        }

        // Real-time header-authenticated SSE stream (NEVER exposes token in URL)
        if (method === 'GET' && pathname === '/api/admin/stream') {
          if (this.sseClients.size >= 24) {
            const oldest = this.sseClients.values().next().value;
            if (oldest) {
              this.sseClients.delete(oldest);
              try {
                oldest.end();
              } catch {
                // ignore
              }
            }
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          res.flushHeaders?.();
          this.sseClients.add(res);
          const helloPayload = {
            masterId: this.config.masterId,
            currentRevision: this.publishEngine.getCurrentRevision(),
            sleepRunning: this.sleepInFlight || this.nodeMonitor.sleepActive,
            proposalCounts: this.getProposalCounts(),
            serverTime: new Date().toISOString(),
          };
          res.write(`event: hello\ndata: ${JSON.stringify(helloPayload)}\n\n`);
          const cleanup = () => {
            this.sseClients.delete(res);
          };
          req.on('close', cleanup);
          res.on('close', cleanup);
          res.on('error', cleanup);
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/pair-code') {
          const body = await readJsonBody<{ ttlSeconds?: number }>(req);
          const rawTtl =
            body.ttlSeconds !== undefined ? Number(body.ttlSeconds) : 600;
          const ttlSeconds = Number.isFinite(rawTtl)
            ? Math.max(60, Math.min(86400, Math.floor(rawTtl)))
            : 600;
          return sendJson(res, 200, this.auth.issuePairingCode(ttlSeconds));
        }

        if (method === 'GET' && pathname === '/api/admin/nodes') {
          return sendJson(res, 200, {
            currentRevision: this.publishEngine.getCurrentRevision(),
            nodes: this.nodeMonitor.listNodes(),
            devices: this.auth.listDevices(),
          });
        }

        const probeMatch = /^\/api\/admin\/nodes\/([^/]+)\/probe$/.exec(
          pathname
        );
        if (method === 'POST' && probeMatch) {
          const machineId = decodeURIComponent(probeMatch[1]);
          const dev = this.auth
            .listDevices()
            .find((d) => d.machineId === machineId);
          if (dev?.revoked) {
            return sendJson(res, 409, {
              error: `设备 ${machineId} 凭证已吊销，请先轮换 Token 或重新配对后再探活`,
            });
          }
          const body = await readJsonBody<{ token?: string }>(req);
          const result = await this.nodeMonitor.probeNode(
            machineId,
            body.token
          );
          this.emitAdminEvent('node', {
            machineId,
            action: 'probed',
            timestamp: new Date().toISOString(),
          });
          return sendJson(res, 200, result);
        }

        const revokeMatch = /^\/api\/admin\/nodes\/([^/]+)\/revoke$/.exec(
          pathname
        );
        if (method === 'POST' && revokeMatch) {
          const machineId = decodeURIComponent(revokeMatch[1]);
          const ok = this.auth.revokeDevice(machineId);
          this.nodeMonitor.markOffline(machineId, true);
          this.emitAdminEvent('node', {
            machineId,
            action: 'revoked',
            timestamp: new Date().toISOString(),
          });
          return sendJson(res, 200, { ok, machineId });
        }

        const rotateNodeMatch = /^\/api\/admin\/nodes\/([^/]+)\/rotate-token$/.exec(
          pathname
        );
        if (method === 'POST' && rotateNodeMatch) {
          const machineId = decodeURIComponent(rotateNodeMatch[1]);
          try {
            const rotated = this.auth.rotateDeviceToken(machineId);
            this.nodeMonitor.markOffline(machineId, false);
            this.emitAdminEvent('node', {
              machineId,
              action: 'rotated',
              timestamp: new Date().toISOString(),
            });
            return sendJson(res, 200, { ok: true, ...rotated });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg.startsWith('Device not found:')) {
              throw new HttpError(404, msg);
            }
            throw err;
          }
        }

        const deleteNodeMatch = /^\/api\/admin\/nodes\/([^/]+)$/.exec(pathname);
        if (method === 'DELETE' && deleteNodeMatch) {
          const machineId = decodeURIComponent(deleteNodeMatch[1]);
          const delRes = this.auth.deleteRevokedDevice(machineId);
          if (!delRes.deleted) {
            const status = delRes.reason?.includes('not found') ? 404 : 409;
            return sendJson(res, status, {
              ok: false,
              error: delRes.reason ?? 'Unable to delete device',
            });
          }
          this.nodeMonitor.removeNode(machineId);
          this.emitAdminEvent('node', {
            machineId,
            action: 'deleted',
            timestamp: new Date().toISOString(),
          });
          return sendJson(res, 200, { ok: true, machineId });
        }

        if (method === 'GET' && pathname === '/api/admin/proposals') {
          const status = parsedUrl.searchParams.get('status') as
            | ProposalItem['status']
            | null;
          const proposals = this.publishEngine
            .listProposals(status ?? undefined)
            .map((p) => ({
              ...p,
              existingContent: this.publishEngine.getPublishedFileContent(
                p.targetPath
              ),
            }));
          return sendJson(res, 200, {
            publishAutoMode: this.loadRuntimeConfig().publishAutoMode,
            proposals,
          });
        }

        if (method === 'POST' && pathname === '/api/admin/proposals') {
          const body = await readJsonBody<ProposalItem>(req);
          const saved = this.publishEngine.submitProposal(body);
          this.emitAdminEvent('proposal', {
            action: 'submitted',
            proposalId: saved.proposalId,
            status: saved.status,
            counts: this.getProposalCounts(),
          });
          return sendJson(res, 201, saved);
        }

        if (
          method === 'POST' &&
          pathname === '/api/admin/proposals/batch-review'
        ) {
          const body = await readJsonBody<{
            proposalIds?: string[];
            decision?: 'approved' | 'rejected';
            reviewNote?: string;
            publishAfter?: boolean;
          }>(req);
          if (body.decision !== 'approved' && body.decision !== 'rejected') {
            throw new HttpError(
              400,
              '批量审核 decision 仅支持 approved 或 rejected'
            );
          }
          const rawIds = Array.isArray(body.proposalIds)
            ? [...new Set(body.proposalIds.map((x) => String(x ?? '').trim()).filter(Boolean))]
            : [];
          if (rawIds.length === 0) {
            throw new HttpError(400, '请至少选择 1 条提案进行批量审核');
          }
          if (rawIds.length > 100) {
            throw new HttpError(400, '单次批量审核最多支持 100 条提案');
          }
          const updatedIds: string[] = [];
          const missingIds: string[] = [];
          for (const id of rawIds) {
            if (!isSafeIdSegment(id)) {
              throw new HttpError(400, `非法提案 ID: ${id}`);
            }
            const existing = this.publishEngine.getProposal(id);
            if (!existing) {
              missingIds.push(id);
              continue;
            }
            this.publishEngine.reviewProposal(id, body.decision, {
              reviewNote: body.reviewNote,
            });
            updatedIds.push(id);
          }
          let publishResult: ReturnType<PublishEngine['publishApproved']> | undefined;
          if (body.publishAfter && body.decision === 'approved' && updatedIds.length > 0) {
            publishResult = this.publishEngine.publishApproved({
              maxBlastRadiusRatio: this.config.maxBlastRadiusRatio ?? 0.2,
              forceOverride: false,
              onlyProposalIds: updatedIds,
            });
            if (publishResult.ok && publishResult.revision) {
              this.applyPublishedProposalLifecycles(
                publishResult.manifest?.proposalIds ?? [],
                publishResult.revision
              );
              await this.kernel.ctx.parallel(
                'release/published',
                publishResult.revision
              );
              this.emitAdminEvent('release', {
                revision: publishResult.revision,
                fileCount: Object.keys(publishResult.manifest?.files ?? {}).length,
                source: 'batch_review',
              });
            }
          }
          this.emitAdminEvent('proposal', {
            action: 'batch_reviewed',
            decision: body.decision,
            updatedCount: updatedIds.length,
            counts: this.getProposalCounts(),
          });
          return sendJson(res, 200, {
            ok: true,
            decision: body.decision,
            updatedIds,
            missingIds,
            publishResult,
          });
        }

        const reviewMatch = /^\/api\/admin\/proposals\/([^/]+)\/review$/.exec(
          pathname
        );
        if (method === 'POST' && reviewMatch) {
          const id = decodeURIComponent(reviewMatch[1]);
          const body = await readJsonBody<{
            decision: 'approved' | 'rejected' | 'edited';
            content?: string;
            summary?: string;
            reviewNote?: string;
          }>(req);
          const updated = this.publishEngine.reviewProposal(id, body.decision, {
            content: body.content,
            summary: body.summary,
            reviewNote: body.reviewNote,
          });
          this.emitAdminEvent('proposal', {
            action: 'reviewed',
            proposalId: updated.proposalId,
            status: updated.status,
            counts: this.getProposalCounts(),
          });
          return sendJson(res, 200, updated);
        }

        if (method === 'POST' && pathname === '/api/admin/publish') {
          const body = await readJsonBody<{ forceOverride?: boolean }>(req);
          const result = this.publishEngine.publishApproved({
            maxBlastRadiusRatio: this.config.maxBlastRadiusRatio ?? 0.2,
            forceOverride: body.forceOverride,
          });
          if (result.ok && result.revision) {
            this.applyPublishedProposalLifecycles(
              result.manifest?.proposalIds ?? [],
              result.revision
            );
            await this.kernel.ctx.parallel(
              'release/published',
              result.revision
            );
            this.emitAdminEvent('release', {
              revision: result.revision,
              fileCount: Object.keys(result.manifest?.files ?? {}).length,
              source: 'manual_publish',
            });
            this.emitAdminEvent('proposal', {
              action: 'published',
              revision: result.revision,
              counts: this.getProposalCounts(),
            });
          }
          return sendJson(res, result.ok ? 200 : 409, result);
        }

        if (method === 'POST' && pathname === '/api/admin/rollback') {
          const body = await readJsonBody<{ revision: string }>(req);
          const manifest = this.publishEngine.rollbackToRevision(body.revision);
          await this.kernel.ctx.parallel('release/published', manifest.revision);
          this.emitAdminEvent('release', {
            revision: manifest.revision,
            fileCount: Object.keys(manifest.files ?? {}).length,
            source: 'rollback',
          });
          return sendJson(res, 200, { ok: true, manifest });
        }

        if (method === 'POST' && pathname === '/api/admin/backup') {
          const backupFile = this.backupSqlite();
          return sendJson(res, 200, { ok: true, backupFile });
        }

        if (method === 'GET' && pathname === '/api/admin/sleep/status') {
          return sendJson(res, 200, this.getSleepStatus());
        }

        if (method === 'POST' && pathname === '/api/admin/sleep/run') {
          if (!this.sleepRunner) {
            return sendJson(res, 501, {
              error: 'Sleep runner not registered on this MasterServer instance',
            });
          }
          const body = await readJsonBody<{
            day?: string;
            force?: boolean;
            reprocess?: boolean;
          }>(req);
          const normalizedDay =
            typeof body.day === 'string' && body.day.trim()
              ? body.day.trim()
              : undefined;
          if (normalizedDay && !/^\d{4}-\d{2}-\d{2}$/.test(normalizedDay)) {
            throw new HttpError(
              400,
              `目标日期格式无效（期望 YYYY-MM-DD）: ${normalizedDay}`
            );
          }
          if (this.sleepInFlight || this.nodeMonitor.sleepActive) {
            return sendJson(res, 200, {
              status: 'already_running',
              day: normalizedDay ?? formatLocalDate(),
              totalEvents: 0,
              skippedLocalOnlyCount: 0,
              skippedAlreadyDistilledCount: 0,
              triagedHighValueCount: 0,
              proposalsCreated: [],
              dpoPairsExported: 0,
              pagingThrashSessions: [],
              deferredCount: 0,
              publishAutoMode: this.loadRuntimeConfig().publishAutoMode,
              autoPublishedCount: 0,
              pendingReviewCount: 0,
            });
          }
          const triggeredAt = new Date().toISOString();
          const opts = {
            day: normalizedDay,
            force: body.force,
            reprocess: body.reprocess,
            onProgress: (ev: unknown) => {
              this.emitAdminEvent('sleep_progress', ev);
            },
          };
          this.sleepInFlight = true;
          this.emitAdminEvent('sleep_progress', {
            stage: 'backup',
            day: normalizedDay ?? formatLocalDate(),
            message: '已启动手动睡眠整理...',
            percent: 4,
            timestamp: triggeredAt,
          });
          try {
            const result = await this.sleepRunner(opts);
            this.recordSleepRun('manual', opts, result, triggeredAt);
            const sanitizedOut =
              result &&
              typeof result === 'object' &&
              Array.isArray((result as { teacherErrors?: unknown[] }).teacherErrors)
                ? {
                    ...(result as Record<string, unknown>),
                    teacherErrors: (
                      result as { teacherErrors: unknown[] }
                    ).teacherErrors.map((e) =>
                      this.redactor.redactString(String(e))
                    ),
                  }
                : result;
            this.emitAdminEvent('sleep_progress', {
              stage: 'completed',
              day: normalizedDay ?? formatLocalDate(),
              message: '睡眠整理已结束',
              percent: 100,
              timestamp: new Date().toISOString(),
              result:
                sanitizedOut && typeof sanitizedOut === 'object'
                  ? sanitizedOut
                  : undefined,
            });
            this.emitAdminEvent('proposal', {
              action: 'sleep_completed',
              counts: this.getProposalCounts(),
            });
            return sendJson(res, 200, sanitizedOut);
          } catch (err) {
            const errorObj = err instanceof Error ? err : new Error(String(err));
            this.recordSleepRun('manual', opts, errorObj, triggeredAt);
            this.emitAdminEvent('sleep_progress', {
              stage: 'error',
              day: normalizedDay ?? formatLocalDate(),
              message: this.redactor.redactString(errorObj.message),
              percent: 100,
              timestamp: new Date().toISOString(),
            });
            throw errorObj;
          } finally {
            this.sleepInFlight = false;
          }
        }

        if (method === 'GET' && pathname === '/api/admin/overview') {
          const allProposals = this.publishEngine.listProposals();
          const proposalCounts = {
            pending: allProposals.filter((p) => p.status === 'pending').length,
            approved: allProposals.filter((p) => p.status === 'approved').length,
            rejected: allProposals.filter((p) => p.status === 'rejected').length,
            total: allProposals.length,
          };
          const pipeline = this.causalStore.getObservabilitySummary(14);
          const devicesMeta = this.auth.listDevicesWithMeta();
          const pairingCodes = this.auth.listPairingCodes(30);
          const teacherList = this.listSanitizedTeacherProfiles();
          const activeTeacher = teacherList.profiles.find((p) => p.isActive);
          const sleepState = this.getSleepStatus();

          return sendJson(res, 200, {
            masterId: this.config.masterId,
            serverTime: new Date().toISOString(),
            currentRevision: this.publishEngine.getCurrentRevision(),
            publishAutoMode: sleepState.publishAutoMode,
            nodes: this.nodeMonitor.listNodes(),
            devices: this.auth.listDevices(),
            stats: {
              totalEvents: pipeline.totalEvents,
              todayEvents: pipeline.todayEvents,
              pendingLinks: pipeline.pendingLinks,
            },
            days: this.causalStore.listEventDays(),
            pendingProposalCount: proposalCounts.pending,
            teacherProvider: this.getEffectiveTeacherProviderLabel(),
            proposalCounts,
            publishedSummary: this.buildPublishedSummary(),
            pipeline,
            sleepState,
            keySummary: {
              teacherProfileCount: teacherList.profiles.length,
              activeTeacherProfileName: activeTeacher?.name ?? null,
              activeDeviceCount: devicesMeta.filter((d) => !d.revoked).length,
              revokedDeviceCount: devicesMeta.filter((d) => d.revoked).length,
              activePairingCodeCount: pairingCodes.filter(
                (c) => c.status === 'active'
              ).length,
              adminTokenSource: this.adminTokenSource,
            },
          });
        }

        if (method === 'GET' && pathname === '/api/admin/events') {
          const day = parsedUrl.searchParams.get('day') ?? undefined;
          const machineId =
            parsedUrl.searchParams.get('machineId') ?? undefined;
          const agentType =
            parsedUrl.searchParams.get('agentType') ?? undefined;
          const onlyErrors = parsedUrl.searchParams.get('onlyErrors') === '1';
          const onlyLocalOnly =
            parsedUrl.searchParams.get('onlyLocalOnly') === '1';
          const onlyPendingLink =
            parsedUrl.searchParams.get('onlyPendingLink') === '1';
          const q = parsedUrl.searchParams.get('q') ?? undefined;
          const rawBeforeSeq = parsedUrl.searchParams.get('beforeSeq');
          const beforeSeq =
            rawBeforeSeq && Number.isFinite(Number(rawBeforeSeq))
              ? Number(rawBeforeSeq)
              : undefined;
          const limit = Number(parsedUrl.searchParams.get('limit') ?? 80);
          const page = this.causalStore.queryEventsPage({
            day,
            machineId,
            agentType,
            onlyErrors,
            onlyLocalOnly,
            onlyPendingLink,
            q,
            beforeSeq,
            limit,
          });
          const revisions = this.publishEngine
            .listRevisions()
            .slice(-12)
            .map((rev) => {
              const m = this.publishEngine.getManifest(rev);
              return m
                ? {
                    revision: m.revision,
                    publishedAt: m.publishedAt,
                    proposalCount: m.proposalIds?.length ?? 0,
                    fileCount: Object.keys(m.files ?? {}).length,
                  }
                : null;
            })
            .filter(Boolean);
          return sendJson(res, 200, {
            events: page.events,
            hasMore: page.hasMore,
            oldestSeq: page.oldestSeq,
            memoryLinks: this.buildMemoryLinksForEvents(page.events),
            sessionLifecycles: this.buildSessionLifecyclesForEvents(page.events),
            revisions,
            nodes: this.nodeMonitor.listNodes(),
            serverTime: new Date().toISOString(),
          });
        }

        if (method === 'POST' && pathname === '/api/admin/sessions/lifecycle') {
          const body = await readJsonBody<{
            machineId?: string;
            sessionId?: string;
            state?: SessionLifecycleState;
            note?: string;
            cascadeSessionKeys?: string[];
          }>(req);
          const machineId = String(body.machineId ?? '').trim();
          const sessionId = String(body.sessionId ?? '').trim();
          const state = body.state;
          if (!isSafeIdSegment(machineId) || !isSafeIdSegment(sessionId)) {
            throw new HttpError(400, 'Invalid machineId or sessionId');
          }
          if (state !== 'open' && state !== 'archived' && state !== 'deleted') {
            throw new HttpError(
              400,
              'state must be one of "open" | "archived" | "deleted"'
            );
          }
          const primary = this.causalStore.setSessionLifecycle({
            machineId,
            sessionId,
            state,
            source: 'manual',
            note: body.note,
          });
          const records: SessionLifecycleRecord[] = [primary];
          if (
            (state === 'archived' || state === 'deleted') &&
            Array.isArray(body.cascadeSessionKeys)
          ) {
            const seen = new Set([primary.sessionKey]);
            for (const rawKey of body.cascadeSessionKeys.slice(0, 32)) {
              const str = String(rawKey ?? '').trim();
              const slashIdx = str.indexOf('/');
              if (slashIdx <= 0) continue;
              const cm = str.slice(0, slashIdx);
              const cs = str.slice(slashIdx + 1);
              if (
                !isSafeIdSegment(cm) ||
                !isSafeIdSegment(cs) ||
                seen.has(`${cm}/${cs}`)
              ) {
                continue;
              }
              seen.add(`${cm}/${cs}`);
              records.push(
                this.causalStore.setSessionLifecycle({
                  machineId: cm,
                  sessionId: cs,
                  state,
                  source: 'manual_cascade',
                  note: body.note ?? `随父分支 ${primary.sessionKey} 联动收束`,
                })
              );
            }
          }
          this.emitAdminEvent('session_lifecycle', {
            source: 'manual',
            records,
          });
          return sendJson(res, 200, { ok: true, record: primary, records });
        }

        const adminRawMatch = /^\/api\/admin\/raw\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(
          pathname
        );
        if (method === 'GET' && adminRawMatch) {
          const env = this.causalStore.getEventEnvelope(
            decodeURIComponent(adminRawMatch[1]),
            decodeURIComponent(adminRawMatch[2]),
            decodeURIComponent(adminRawMatch[3])
          );
          if (!env) return sendJson(res, 404, { error: 'Event not found' });
          return sendJson(res, 200, env);
        }

        const adminChainMatch = /^\/api\/admin\/chain\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(
          pathname
        );
        if (method === 'GET' && adminChainMatch) {
          const chain = this.causalStore.getCausalChain(
            decodeURIComponent(adminChainMatch[1]),
            decodeURIComponent(adminChainMatch[2]),
            decodeURIComponent(adminChainMatch[3])
          );
          return sendJson(res, 200, { chain });
        }

        if (method === 'GET' && pathname === '/api/admin/published') {
          const rev = parsedUrl.searchParams.get('revision') ?? undefined;
          return sendJson(res, 200, {
            currentRevision: this.publishEngine.getCurrentRevision(),
            revisions: this.publishEngine.listRevisions(),
            bundle: this.publishEngine.getSnapshotBundle(rev),
            fileSources: this.buildPublishedFileSources(),
          });
        }

        if (method === 'GET' && pathname === '/api/admin/published/diff') {
          const base = parsedUrl.searchParams.get('base');
          const target =
            parsedUrl.searchParams.get('target') ??
            this.publishEngine.getCurrentRevision();
          if (!target) {
            throw new HttpError(400, '尚未发布任何只读快照版本，无法执行 Diff 对比');
          }
          try {
            const diff = this.publishEngine.diffRevisions(base, target);
            return sendJson(res, 200, diff);
          } catch (err) {
            throw new HttpError(
              400,
              err instanceof Error ? err.message : String(err)
            );
          }
        }

        if (
          method === 'POST' &&
          pathname === '/api/admin/memory/debug-retrieve'
        ) {
          const body = await readJsonBody<{
            query?: string;
            modelId?: string;
            revision?: string;
            maxResults?: number;
          }>(req);
          return sendJson(
            res,
            200,
            this.debugRetrieveMemory({
              query: body.query ?? '',
              modelId: body.modelId,
              revision: body.revision,
              maxResults: body.maxResults,
            })
          );
        }

        // === Key & Credential Vault Admin Endpoints (ZERO raw secrets in GET!) ===
        if (method === 'GET' && pathname === '/api/admin/keys/overview') {
          const teacher = this.listSanitizedTeacherProfiles();
          const nodeMap = new Map(
            this.nodeMonitor.listNodes().map((n) => [n.machineId, n])
          );
          const devices = this.auth.listDevicesWithMeta().map((d) => {
            const live = nodeMap.get(d.machineId);
            return {
              ...d,
              status: d.revoked ? 'OFFLINE' : (live?.status ?? 'OFFLINE'),
              lastHeartbeatAt: live?.lastHeartbeatAt ?? null,
              activeSessions: live?.activeSessions ?? 0,
              outboxDepth: live?.outboxDepth ?? 0,
            };
          });
          return sendJson(res, 200, {
            activeTeacherProfileId: teacher.activeTeacherProfileId,
            teacherProfiles: teacher.profiles,
            teacherProvider: this.getEffectiveTeacherProviderLabel(),
            teacherBudget: this.getTeacherDailyBudget(),
            adminTokenMeta: this.getAdminTokenMeta(),
            devices,
            pairingCodes: this.auth.listPairingCodes(30),
          });
        }

        if (method === 'POST' && pathname === '/api/admin/keys/teacher') {
          const body = await readJsonBody<{
            id?: string;
            name: string;
            provider?: string;
            baseUrl: string;
            apiKey?: string;
            clearApiKey?: boolean;
            model: string;
            inputUsdPerMillion?: number | null;
            outputUsdPerMillion?: number | null;
            activate?: boolean;
          }>(req);
          const saved = await this.upsertTeacherProfile(body);
          return sendJson(res, body.id ? 200 : 201, {
            ok: true,
            ...saved,
            teacherProvider: this.getEffectiveTeacherProviderLabel(),
          });
        }

        if (method === 'POST' && pathname === '/api/admin/keys/teacher/test') {
          const body = await readJsonBody<{
            profileId?: string;
            provider?: string;
            baseUrl?: string;
            apiKey?: string;
            model?: string;
          }>(req);
          const result = await this.testTeacherConnectivity(body);
          return sendJson(res, 200, result);
        }

        const activateTeacherMatch =
          /^\/api\/admin\/keys\/teacher\/([^/]+)\/activate$/.exec(pathname);
        if (method === 'POST' && activateTeacherMatch) {
          const id = decodeURIComponent(activateTeacherMatch[1]);
          const result = await this.activateTeacherProfile(
            id === 'none' ? null : id
          );
          return sendJson(res, 200, { ok: true, ...result });
        }

        const deleteTeacherMatch = /^\/api\/admin\/keys\/teacher\/([^/]+)$/.exec(
          pathname
        );
        if (method === 'DELETE' && deleteTeacherMatch) {
          const id = decodeURIComponent(deleteTeacherMatch[1]);
          const result = await this.deleteTeacherProfile(id);
          return sendJson(res, 200, {
            ok: true,
            ...result,
            teacherProvider: this.getEffectiveTeacherProviderLabel(),
          });
        }

        if (
          method === 'POST' &&
          pathname === '/api/admin/keys/pairing-codes/revoke'
        ) {
          const body = await readJsonBody<{ codeFingerprint?: string }>(req);
          const revokedCount = this.auth.revokePairingCodes(
            body.codeFingerprint
          );
          return sendJson(res, 200, { ok: true, revokedCount });
        }

        if (
          method === 'POST' &&
          pathname === '/api/admin/keys/admin-token/rotate'
        ) {
          const body = await readJsonBody<{
            currentToken: string;
            newToken?: string;
            generateRandom?: boolean;
          }>(req);
          const rotated = this.rotateAdminToken(body);
          return sendJson(res, 200, rotated);
        }

        if (
          method === 'POST' &&
          pathname === '/api/admin/keys/admin-token/reset-env'
        ) {
          const body = await readJsonBody<{ currentToken: string }>(req);
          const resetRes = this.resetAdminTokenToEnv(body.currentToken);
          return sendJson(res, 200, resetRes);
        }

        if (method === 'GET' && pathname === '/api/admin/config') {
          const cfg = this.loadRuntimeConfig();
          const key = cfg.teacherApiKey;
          const activeProf = cfg.activeTeacherProfileId
            ? (cfg.teacherProfiles ?? []).find(
                (p) => p.id === cfg.activeTeacherProfileId
              )
            : undefined;
          return sendJson(res, 200, {
            teacherApiBaseUrl: cfg.teacherApiBaseUrl,
            hasTeacherApiKey: Boolean(key),
            teacherActive: isTeacherConfigActive(cfg),
            activeTeacherProvider: activeProf?.provider ?? null,
            teacherApiKeyMasked: maskSecret(key),
            teacherModel: cfg.teacherModel,
            dailyMaxTeacherUsd: cfg.dailyMaxTeacherUsd,
            dailyMaxTeacherTokens: cfg.dailyMaxTeacherTokens,
            sleepCronHour: cfg.sleepCronHour,
            sleepFlushWaitMs: cfg.sleepFlushWaitMs,
            publishAutoMode: cfg.publishAutoMode,
            activeTeacherProfileId: cfg.activeTeacherProfileId ?? null,
          });
        }

        if (method === 'POST' && pathname === '/api/admin/config') {
          const body = await readJsonBody<Partial<MasterRuntimeConfig>>(req);
          const updated = await this.updateRuntimeConfig(body);
          const activeProf = updated.activeTeacherProfileId
            ? (updated.teacherProfiles ?? []).find(
                (p) => p.id === updated.activeTeacherProfileId
              )
            : undefined;
          return sendJson(res, 200, {
            ok: true,
            teacherApiBaseUrl: updated.teacherApiBaseUrl,
            hasTeacherApiKey: Boolean(updated.teacherApiKey),
            teacherActive: isTeacherConfigActive(updated),
            activeTeacherProvider: activeProf?.provider ?? null,
            teacherApiKeyMasked: maskSecret(updated.teacherApiKey),
            teacherModel: updated.teacherModel,
            dailyMaxTeacherUsd: updated.dailyMaxTeacherUsd,
            dailyMaxTeacherTokens: updated.dailyMaxTeacherTokens,
            sleepCronHour: updated.sleepCronHour,
            sleepFlushWaitMs: updated.sleepFlushWaitMs,
            publishAutoMode: updated.publishAutoMode,
            activeTeacherProfileId: updated.activeTeacherProfileId ?? null,
          });
        }

        return sendJson(res, 404, { error: 'Unknown admin endpoint' });
      }

      // Device authenticated routes (C01: strict device token + machineId verification)
      if (pathname.startsWith('/api/')) {
        if (method === 'POST' && pathname === '/api/heartbeat') {
          const body = await readJsonBody<HeartbeatRequest>(req);
          const compat = checkProtocolCompatibility(body.protocolVersion);
          if (!compat.compatible) {
            return sendJson(res, 400, { error: compat.reason });
          }
          const authRes = this.auth.verifyBearerToken(
            req.headers.authorization,
            body.machineId
          );
          if (!authRes.ok) {
            return sendJson(res, 403, { error: authRes.reason });
          }
          const resp = this.nodeMonitor.recordHeartbeat(
            body,
            this.publishEngine.getCurrentRevision()
          );
          this.emitAdminEvent('node', {
            machineId: body.machineId,
            status: body.status,
            activeSessions: body.activeSessions,
            outboxDepth: body.outboxDepth,
            timestamp: new Date().toISOString(),
          });
          return sendJson(res, 200, resp);
        }

        if (method === 'POST' && pathname === '/api/events/ingest') {
          const body = await readJsonBody<IngestBatchRequest>(req);
          const compat = checkProtocolCompatibility(body.protocolVersion);
          if (!compat.compatible) {
            return sendJson(res, 400, { error: compat.reason });
          }
          const authRes = this.auth.verifyBearerToken(
            req.headers.authorization,
            body.machineId
          );
          if (!authRes.ok) {
            return sendJson(res, 403, { error: authRes.reason });
          }
          // C12 Defense-in-depth: enforce secondary Hard-Core redaction on Master ingest
          const sanitizedBatch: IngestBatchRequest = {
            ...body,
            events: Array.isArray(body.events)
              ? body.events.map((ev) => this.redactIngestedEvent(ev))
              : [],
            pagingSnapshots: Array.isArray(body.pagingSnapshots)
              ? body.pagingSnapshots.map((snap) => ({
                  ...snap,
                  summary: snap.summary
                    ? this.redactor.redactString(snap.summary)
                    : undefined,
                }))
              : undefined,
          };
          const result = this.causalStore.ingestBatch(sanitizedBatch);
          if (result.acceptedIds.length > 0 && this.sseClients.size > 0) {
            const acceptedSet = new Set(result.acceptedIds);
            const liveEnvelopes = sanitizedBatch.events
              .filter((ev) => acceptedSet.has(ev.idempotencyKey))
              .slice(-12)
              .map((ev) =>
                this.causalStore.getEventEnvelope(
                  ev.machineId,
                  ev.sessionId,
                  ev.eventId
                )
              )
              .filter(Boolean);
            this.emitAdminEvent('ingest', {
              machineId: body.machineId,
              acceptedCount: result.acceptedIds.length,
              events: liveEnvelopes,
              serverTime: new Date().toISOString(),
            });
          }
          return sendJson(res, 200, result);
        }

        // Wave 3: Device-authenticated /learn proposal intake strictly into staging/pending_proposals (C01 + C12 + C14)
        if (method === 'POST' && pathname === '/api/proposals/propose') {
          const body = await readJsonBody<DeviceProposalSubmitRequest>(req);
          const compat = checkProtocolCompatibility(body.protocolVersion);
          if (!compat.compatible) {
            return sendJson(res, 400, { error: compat.reason });
          }
          const authRes = this.auth.verifyBearerToken(
            req.headers.authorization,
            body.machineId
          );
          if (!authRes.ok) {
            return sendJson(res, 403, { error: authRes.reason });
          }
          const incoming = body.proposal;
          if (!incoming || typeof incoming !== 'object') {
            return sendJson(res, 400, { error: 'Missing proposal payload' });
          }
          if (incoming.operation === 'delete') {
            return sendJson(res, 403, {
              error: 'Workers cannot submit delete proposals via /api/proposals/propose',
            });
          }
          const allowedKinds = new Set([
            'timeline_entry',
            'decision',
            'pitfall',
            'verified',
            'skill_base',
            'skill_model_overlay',
          ]);
          if (!allowedKinds.has(incoming.kind)) {
            return sendJson(res, 400, {
              error: `Unsupported proposal kind for worker submission: ${String(incoming.kind)}`,
            });
          }
          if (!incoming.proposalId || !isSafeIdSegment(incoming.proposalId)) {
            return sendJson(res, 400, { error: 'Invalid proposalId' });
          }
          // Prevent workers from overwriting an already-reviewed, already-published, or unrelated pending proposal
          const existingProp = this.publishEngine.getProposal(incoming.proposalId);
          if (existingProp) {
            if (existingProp.status !== 'pending') {
              return sendJson(res, 409, {
                error: `Proposal "${incoming.proposalId}" has already been reviewed (${existingProp.status})`,
              });
            }
            const existingOwnedByCaller =
              Array.isArray(existingProp.evidenceRefs) &&
              existingProp.evidenceRefs.length > 0 &&
              existingProp.evidenceRefs.every(
                (r) => r.machineId === authRes.device.machineId
              );
            const normExistingPath = String(existingProp.targetPath ?? '').replace(
              /\\/g,
              '/'
            );
            const normIncomingPath = String(incoming.targetPath ?? '').replace(
              /\\/g,
              '/'
            );
            if (
              (existingProp.operation ?? 'upsert') !== 'upsert' ||
              !existingOwnedByCaller ||
              existingProp.kind !== incoming.kind ||
              normExistingPath !== normIncomingPath
            ) {
              return sendJson(res, 409, {
                error: `Proposal "${incoming.proposalId}" already exists in staging and cannot be overwritten`,
              });
            }
          }
          if (this.publishEngine.hasPublishedProposal(incoming.proposalId)) {
            return sendJson(res, 409, {
              error: `Proposal "${incoming.proposalId}" has already been published`,
            });
          }
          // Enforce strict evidenceRef schema & caller machineId ownership (prevents cross-machine spoofing / LOCAL_ONLY referencing)
          const refs = Array.isArray(incoming.evidenceRefs)
            ? incoming.evidenceRefs
            : [];
          if (refs.length === 0) {
            return sendJson(res, 400, {
              error: 'Proposal must include at least one evidenceRef (C14)',
            });
          }
          for (const ref of refs) {
            if (
              !ref ||
              typeof ref !== 'object' ||
              !isSafeIdSegment(String(ref.machineId ?? '')) ||
              !isSafeIdSegment(String(ref.sessionId ?? '')) ||
              !isSafeIdSegment(String(ref.eventId ?? ''))
            ) {
              return sendJson(res, 400, {
                error: 'Invalid evidenceRef entry: machineId, sessionId, and eventId must be safe ID segments',
              });
            }
            if (ref.machineId !== authRes.device.machineId) {
              return sendJson(res, 403, {
                error: `Evidence ownership violation (C01): worker "${authRes.device.machineId}" cannot cite evidence from "${ref.machineId}"`,
              });
            }
          }
          const sanitizedTags = Array.isArray(incoming.featureTags)
            ? incoming.featureTags
                .map((t) => this.redactor.redactString(String(t ?? '')).trim())
                .filter(Boolean)
                .slice(0, 20)
            : [];
          const redactedProposal: ProposalItem = {
            ...incoming,
            title: this.redactor.redactString(incoming.title ?? ''),
            summary: this.redactor.redactString(incoming.summary ?? ''),
            content: this.redactor.redactString(incoming.content ?? ''),
            featureTags: sanitizedTags,
            operation: 'upsert',
            status: 'pending', // C01/C14: always force pending review!
            reviewNote: undefined,
            reviewedAt: undefined,
            createdAt: incoming.createdAt || new Date().toISOString(),
          };
          const saved = this.publishEngine.submitProposal(redactedProposal);
          const autoPub = await this.evaluateAutoPublishForProposals([
            saved.proposalId,
          ]);
          if (autoPub.autoPublishedCount > 0 && autoPub.autoPublishedRevision) {
            const publishedProp =
              this.publishEngine.getPublishedProposal(saved.proposalId) ?? saved;
            const resp: DeviceProposalSubmitResponse = {
              ok: true,
              proposal: publishedProp,
              status: 'published',
              autoPublished: true,
              publishedRevision: autoPub.autoPublishedRevision,
              publishAutoMode: autoPub.mode,
            };
            return sendJson(res, 201, resp);
          }
          const currentProp =
            this.publishEngine.getProposal(saved.proposalId) ?? saved;
          const autoPublishNote =
            autoPub.rejectedReasons.length > 0
              ? autoPub.rejectedReasons[0]
              : isProposalEligibleForAutoPublish(currentProp, autoPub.mode)
                  .reason;
          this.emitAdminEvent('proposal', {
            action: 'worker_proposed_pending',
            proposalId: currentProp.proposalId,
            title: currentProp.title,
            targetPath: currentProp.targetPath,
            counts: this.getProposalCounts(),
          });
          const resp: DeviceProposalSubmitResponse = {
            ok: true,
            proposal: currentProp,
            status: 'pending',
            autoPublished: false,
            publishAutoMode: autoPub.mode,
            autoPublishNote,
          };
          return sendJson(res, 201, resp);
        }

        if (method === 'POST' && pathname === '/api/sessions/attach') {
          const body = await readJsonBody<SessionAttachRequest>(req);
          const compat = checkProtocolCompatibility(body.protocolVersion);
          if (!compat.compatible) {
            return sendJson(res, 400, { error: compat.reason });
          }
          const authRes = this.auth.verifyBearerToken(
            req.headers.authorization,
            body.machineId
          );
          if (!authRes.ok) {
            return sendJson(res, 403, { error: authRes.reason });
          }
          const sessionId = generateSessionId();
          if (body.mode === 'standalone') {
            const resp: SessionAttachResponse = {
              mode: 'standalone',
              sessionId,
              headId: null,
            };
            return sendJson(res, 200, resp);
          }
          const resolvedHead =
            body.targetTailId ??
            this.causalStore.resolveAttachTailId(body.targetEventRef);
          const resp: SessionAttachResponse = {
            mode: resolvedHead ? 'attach' : 'standalone',
            sessionId,
            headId: resolvedHead,
          };
          return sendJson(res, 200, resp);
        }

        // Read-only device endpoints (Token verified without forcing machineId match)
        const authRes = this.auth.verifyBearerToken(req.headers.authorization);
        if (!authRes.ok) {
          return sendJson(res, 401, { error: authRes.reason });
        }

        if (method === 'GET' && pathname === '/api/snapshot/current') {
          const bundle = this.publishEngine.getSnapshotBundle();
          if (!bundle) {
            return sendJson(res, 200, { manifest: null, files: {} });
          }
          return sendJson(res, 200, bundle);
        }

        const rawMatch = /^\/api\/raw\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(
          pathname
        );
        if (method === 'GET' && rawMatch) {
          const env = this.causalStore.getEventEnvelope(
            decodeURIComponent(rawMatch[1]),
            decodeURIComponent(rawMatch[2]),
            decodeURIComponent(rawMatch[3])
          );
          if (!env) return sendJson(res, 404, { error: 'Event not found' });
          if (
            env.event.privacyScope === 'LOCAL_ONLY' &&
            env.event.machineId !== authRes.device.machineId
          ) {
            return sendJson(res, 403, {
              error:
                'Access denied (C12): LOCAL_ONLY event cannot be accessed by another machine',
            });
          }
          return sendJson(res, 200, env);
        }

        const chainMatch = /^\/api\/chain\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(
          pathname
        );
        if (method === 'GET' && chainMatch) {
          const chain = this.causalStore
            .getCausalChain(
              decodeURIComponent(chainMatch[1]),
              decodeURIComponent(chainMatch[2]),
              decodeURIComponent(chainMatch[3])
            )
            .filter(
              (env) =>
                env.event.privacyScope !== 'LOCAL_ONLY' ||
                env.event.machineId === authRes.device.machineId
            );
          return sendJson(res, 200, { chain });
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err instanceof HttpError ? err.statusCode : 400;
      const rawMessage = err instanceof Error ? err.message : String(err);
      sendJson(res, status, { error: this.redactor.redactString(rawMessage) });
    }
  }

  /**
   * Sweeps stale nodes and automatically probes SUSPECT nodes and stale PENDING_LINK peers (E02 / C06).
   */
  public async runHealthSweep(nowMs = Date.now()): Promise<{
    transitioned: string[];
    probedMachines: string[];
  }> {
    const transitioned = this.nodeMonitor.sweepStaleNodes(nowMs);
    const probedMachines: string[] = [];

    const triggerProbe = async (machineId: string, token?: string) => {
      const key = `${machineId}:${token ?? ''}`;
      if (this.inFlightProbes.has(key)) return;
      this.inFlightProbes.add(key);
      try {
        probedMachines.push(machineId);
        await this.nodeMonitor.probeNode(machineId, token);
      } finally {
        this.inFlightProbes.delete(key);
      }
    };

    const tasks: Array<Promise<void>> = [];

    // 1. Actively probe any SUSPECT node that has a probeUrl
    for (const node of this.nodeMonitor.listSuspectNodes()) {
      if (node.probeUrl) {
        tasks.push(triggerProbe(node.machineId));
      }
    }

    // 2. Actively probe peer nodes for stale PENDING_LINK handoff tokens
    const staleThreshold = this.config.heartbeatStaleMs ?? 45_000;
    const stalePending = this.causalStore.listStalePendingLinkEvents(staleThreshold);
    const allNodes = this.nodeMonitor.listNodes();
    for (const ev of stalePending) {
      const lastProbed = this.probedPendingTokens.get(ev.headId) ?? 0;
      if (nowMs - lastProbed < staleThreshold) continue;
      this.probedPendingTokens.set(ev.headId, nowMs);
      for (const node of allNodes) {
        if (
          node.machineId !== ev.machineId &&
          !node.revoked &&
          node.probeUrl &&
          node.status !== 'OFFLINE'
        ) {
          tasks.push(triggerProbe(node.machineId, ev.headId));
        }
      }
    }

    await Promise.allSettled(tasks);
    return { transitioned, probedMachines };
  }

  public async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.config.port, this.config.host, () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.actualPort = addr.port;
        }
        resolve();
      });
    });
    const sweepMs = this.config.sweepIntervalMs ?? 10_000;
    this.sweepTimer = setInterval(() => {
      void this.runHealthSweep();
    }, sweepMs);
    this.sweepTimer.unref();

    this.sseKeepaliveTimer = setInterval(() => {
      for (const client of [...this.sseClients]) {
        if (client.writableEnded || client.destroyed) {
          this.sseClients.delete(client);
          continue;
        }
        try {
          client.write(': keepalive\n\n');
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 20_000);
    this.sseKeepaliveTimer.unref();
  }

  public async stop(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    if (this.sseKeepaliveTimer) {
      clearInterval(this.sseKeepaliveTimer);
      this.sseKeepaliveTimer = null;
    }
    for (const client of [...this.sseClients]) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
    await this.kernel.shutdown();
    this.sqlite.close();
  }
}
