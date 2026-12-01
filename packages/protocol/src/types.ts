export const PROTOCOL_VERSION = '1.0';
export const PROTOCOL_MAJOR = 1;

/** Deduplication header passed by primary capture adapters (C07) */
export const HEADER_MEMD_CAPTURED = 'x-memd-captured';
export const HEADER_MACHINE_ID = 'x-machine-id';
export const HEADER_PROTOCOL_VERSION = 'x-protocol-version';

export type NodeStatus = 'ONLINE_IDLE' | 'ONLINE_BUSY' | 'SUSPECT' | 'OFFLINE';

export type NodeRole = 'master' | 'worker' | 'relay' | 'compute';

export type TailStatus = 'HANDOFF' | 'DONE' | 'ABORTED';

export type LinkState = 'ROOT' | 'LINKED' | 'PENDING_LINK' | 'ORPHANED';

export type StepKind =
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'user_input'
  | 'assistant_text';

export type PrivacyScope = 'STANDARD' | 'LOCAL_ONLY';

export interface NodeInfo {
  machineId: string;
  relayPath: string[];
  role: NodeRole;
  status: NodeStatus;
  activeSessions: number;
  outboxDepth: number;
  protocolVersion: string;
  probeUrl?: string;
  capabilities?: string[];
  lastHeartbeatAt: string;
  lastSeenAt: string;
  revoked?: boolean;
}

export interface StepRecord {
  stepId: string;
  kind: StepKind;
  startedAt: string;
  durationMs: number;
  modelId?: string;
  toolName?: string;
  status?: 'ok' | 'error' | 'aborted';
  inputRedacted?: unknown;
  outputRedacted?: unknown;
  contentRedacted?: string;
  errorMessage?: string;
  truncatedToPageId?: string;
}

export interface EventSignals {
  hasError: boolean;
  retryCount: number;
  userInterrupted: boolean;
  userCorrected: boolean;
  hasPagingThrash?: boolean;
}

export interface EventRecord {
  schemaVersion: string;
  protocolVersion: string;
  idempotencyKey: string;
  machineId: string;
  relayPath: string[];
  sessionId: string;
  /** Optional parent session ID when spawned as a subagent or child branch */
  parentSessionId?: string;
  /** Optional subagent role / type label (e.g. DeepCoder, Codebase Researcher) */
  subagentRole?: string;
  eventId: string;
  headId: string | null;
  tailId: string | null;
  tailStatus: TailStatus;
  agentType: string;
  modelId: string;
  privacyScope: PrivacyScope;
  workspaceTag?: string;
  capturedBy: string;
  localStartedAt: string;
  durationMs: number;
  signals: EventSignals;
  steps: StepRecord[];
}

export interface StoredEventEnvelope {
  hostSeq: number;
  hostIngestedAt: string;
  linkState: LinkState;
  rawPath: string;
  event: EventRecord;
}

export interface PagingSnapshotRecord {
  idempotencyKey: string;
  machineId: string;
  sessionId: string;
  eventId?: string;
  timestamp: string;
  kind: 'fold' | 'prefetch' | 'recall';
  pageId: string;
  summary?: string;
  sourceEventIds?: string[];
  sourceStepIds?: string[];
  score?: number;
  hit?: boolean;
  tokenEstimate?: number;
}

export interface MemoryHitRecord {
  idempotencyKey: string;
  machineId: string;
  sessionId: string;
  eventId: string;
  targetType: 'decision' | 'pitfall' | 'verified' | 'skill';
  targetId: string;
  skillVersion?: string;
  modelId: string;
  timestamp: string;
}

export interface PairIssueResponse {
  pairingCode: string;
  expiresAt: string;
}

export interface PairRedeemRequest {
  protocolVersion: string;
  pairingCode: string;
  machineId: string;
  role?: NodeRole;
  relayPath?: string[];
  probeUrl?: string;
  capabilities?: string[];
}

export interface PairRedeemResponse {
  machineId: string;
  token: string;
  masterId: string;
  protocolVersion: string;
  currentRevision: string | null;
}

export interface HeartbeatRequest {
  protocolVersion: string;
  machineId: string;
  status: Extract<NodeStatus, 'ONLINE_IDLE' | 'ONLINE_BUSY'>;
  activeSessions: number;
  outboxDepth: number;
  probeUrl?: string;
  capabilities?: string[];
  timestamp: string;
}

export interface HeartbeatResponse {
  ok: true;
  serverTime: string;
  currentRevision: string | null;
  flushRequested?: boolean;
  sleepActive?: boolean;
}

export interface ProbeResponse {
  ok: true;
  machineId: string;
  status: NodeStatus;
  activeSessions: number;
  outboxDepth: number;
  tokenStatus?: 'EXECUTING' | 'QUEUED' | 'UNKNOWN';
  serverTime: string;
}

export interface SessionAttachRequest {
  protocolVersion: string;
  machineId: string;
  mode: 'standalone' | 'attach';
  targetEventRef?: {
    machineId: string;
    sessionId: string;
    eventId: string;
  };
  targetTailId?: string;
}

export interface SessionAttachResponse {
  mode: 'standalone' | 'attach';
  sessionId: string;
  headId: string | null;
}

export interface IngestBatchRequest {
  protocolVersion: string;
  machineId: string;
  events: EventRecord[];
  pagingSnapshots?: PagingSnapshotRecord[];
  memoryHits?: MemoryHitRecord[];
}

export interface IngestBatchResponse {
  acceptedIds: string[];
  duplicateIds: string[];
  hostSeqMap: Record<string, number>;
  linkStates: Record<string, LinkState>;
  stitchedIds: string[];
}

export type ProposalKind =
  | 'timeline_entry'
  | 'decision'
  | 'pitfall'
  | 'verified'
  | 'skill_base'
  | 'skill_model_overlay'
  | 'dpo_pair';

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'edited';

export type PublishAutoMode = 'manual' | 'tiered' | 'full_auto';

export interface EvidenceRef {
  machineId: string;
  sessionId: string;
  eventId: string;
}

export interface ProposalItem {
  proposalId: string;
  kind: ProposalKind;
  title: string;
  summary: string;
  content: string;
  featureTags: string[];
  /** Relative path under published rev, e.g. topics/decisions/cors.md */
  targetPath: string;
  /** Optional operation: upsert or delete (used by diff blast-radius guard) */
  operation?: 'upsert' | 'delete';
  modelFamily?: string;
  skillName?: string;
  evidenceRefs: EvidenceRef[];
  conflictWithId?: string;
  confidence: number;
  status: ProposalStatus;
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string;
}

export type LearnableProposalKind = Exclude<ProposalKind, 'dpo_pair'>;

/** Request payload for `/local/memory/propose` and `memory_propose_learning` tool */
export interface ProposeLearningRequest {
  kind: LearnableProposalKind;
  title: string;
  summary: string;
  content: string;
  featureTags?: string[];
  targetSlug?: string;
  targetPath?: string;
  skillName?: string;
  modelFamily?: string;
  sessionId?: string;
  modelId?: string;
  workspacePath?: string;
  sourceNote?: string;
}

export interface ProposeLearningResponse {
  ok: boolean;
  proposalId: string;
  targetPath: string;
  status: 'pending' | 'published' | 'queued_offline' | 'rejected';
  queuedOffline: boolean;
  evidenceRef: EvidenceRef;
  publishedRevision?: string;
  autoPublishNote?: string;
  reviewUrl?: string;
  error?: string;
}

/** Device-authenticated submission to Master `POST /api/proposals/propose` */
export interface DeviceProposalSubmitRequest {
  protocolVersion: string;
  machineId: string;
  proposal: ProposalItem;
}

export interface DeviceProposalSubmitResponse {
  ok: true;
  proposal: ProposalItem;
  status: 'pending' | 'published';
  autoPublished: boolean;
  publishedRevision?: string;
  publishAutoMode: PublishAutoMode;
  autoPublishNote?: string;
}

export interface PublishedFileEntry {
  sha256: string;
  size: number;
}

export interface PublishedManifest {
  revision: string;
  parentRevision: string | null;
  publishedAt: string;
  proposalIds: string[];
  files: Record<string, PublishedFileEntry>;
}

export interface SnapshotBundleResponse {
  manifest: PublishedManifest;
  /** Relative path -> UTF-8 content */
  files: Record<string, string>;
}

/** System-1 Decider service primitives (Jev-compatible contract) */
export interface ChoiceResult<T extends string = string> {
  selected: T;
  probabilities: Record<T, number>;
  latencyMs: number;
  provider: string;
}

export interface ScoreResult {
  score: number;
  min: number;
  max: number;
  latencyMs: number;
  provider: string;
}

export interface NoulResult {
  probability: number;
  truthy: boolean;
  latencyMs: number;
  provider: string;
}

export interface DeciderService {
  readonly providerName: string;
  choice<T extends string>(
    state: string,
    options: readonly T[],
    question: string
  ): Promise<ChoiceResult<T>>;
  score(
    state: string,
    rubric: string,
    range?: { min: number; max: number }
  ): Promise<ScoreResult>;
  noul(
    state: string,
    proposition: string,
    threshold?: number
  ): Promise<NoulResult>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmCompletionResult {
  content: string;
  promptTokens: number;
  completionTokens: number;
  estimatedUsd: number;
  model: string;
}

export interface LlmService {
  readonly providerName: string;
  complete(
    messages: LlmMessage[],
    options?: { model?: string; maxTokens?: number; temperature?: number }
  ): Promise<LlmCompletionResult>;
}
