import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DeciderService,
  LlmService,
  ProposalItem,
  PublishAutoMode,
  StoredEventEnvelope,
} from '@lan-memory/protocol';
import {
  BudgetExceededError,
  assertContainedPath,
  atomicWriteFileSync,
  formatLocalDate,
} from '@lan-memory/core-kernel';
import {
  isProposalEligibleForAutoPublish,
  type MasterServer,
  type PublishEngine,
} from '@lan-memory/master';
import { trimEventForTeacher, type TrimmedEventView } from './skeleton.js';

export interface SleepProgressEvent {
  stage:
    | 'flush'
    | 'backup'
    | 'filter'
    | 'triage'
    | 'distill'
    | 'publish_gate'
    | 'completed'
    | 'error';
  day: string;
  message: string;
  current?: number;
  total?: number;
  percent?: number;
  timestamp: string;
  result?: Record<string, unknown>;
}

export interface SleepRunOptions {
  day?: string;
  /** Skip online-idle check (for manual admin trigger) */
  force?: boolean;
  /** Re-distill events even if already recorded in distilled_events */
  reprocess?: boolean;
  /** Bounded FLUSH window waiting for online workers to drain Outbox (E08) */
  flushWaitMs?: number;
  /** Step skeleton threshold (C13 default 2048 chars) */
  maxStepChars?: number;
  /** Optional real-time stage progress emitter (streamed to Web Console via SSE) */
  onProgress?: (ev: SleepProgressEvent) => void;
}

export interface SleepCheckpoint {
  day: string;
  processedEventKeys: string[];
  updatedAt: string;
  reason: string;
}

export interface SleepRunResult {
  status:
    | 'completed'
    | 'deferred_busy'
    | 'yielded_to_foreground'
    | 'budget_capped'
    | 'already_running';
  day: string;
  busyMachines?: string[];
  backupFile?: string;
  totalEvents: number;
  skippedLocalOnlyCount: number;
  skippedAlreadyDistilledCount?: number;
  skippedSoftDeletedCount?: number;
  triagedHighValueCount: number;
  proposalsCreated: ProposalItem[];
  dpoPairsExported: number;
  pagingThrashSessions: string[];
  deferredCount: number;
  teacherErrors?: string[];
  publishAutoMode?: PublishAutoMode;
  autoPublishedRevision?: string;
  autoPublishedCount?: number;
  pendingReviewCount?: number;
  autoPublishRejectedReasons?: string[];
}

export interface TriageContext {
  decider: DeciderService;
  hasPagingThrash: boolean;
}

export interface TriageStrategy {
  evaluate(
    env: StoredEventEnvelope,
    trimmed: TrimmedEventView,
    ctx: TriageContext
  ): Promise<{ keep: boolean; score: number }>;
}

export interface DistillationContext {
  llm?: LlmService;
  primaryTool: string;
  modelFamily: string;
  onTeacherError: (message: string) => void;
  redact?: (text: string) => string;
}

export interface DistillationStrategy {
  distill(
    env: StoredEventEnvelope,
    trimmed: TrimmedEventView,
    ctx: DistillationContext
  ): Promise<string>;
}

export interface ProposalMergeOptions {
  /** Optional predicate restricting which existing pending proposals may be merged into */
  canMergeExisting?: (existing: ProposalItem) => boolean;
}

export interface ProposalMerger {
  submitOrMerge(
    proposal: ProposalItem,
    publishEngine: PublishEngine,
    options?: ProposalMergeOptions
  ): ProposalItem;
}

export function slugify(input: string, maxLen = 32): string {
  const clean = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return clean || 'general';
}

export function normalizeModelFamily(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('qwen')) return 'qwen';
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('gemini')) return 'gemini';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('gpt')) return 'gpt';
  return slugify(modelId, 20);
}

/**
 * Computes the local target consolidation day for scheduled nightly cron.
 * When scheduled in the early morning (e.g. 02:00 Asia/Shanghai), targets local yesterday;
 * when scheduled in the afternoon/evening (>= 12:00), targets local today.
 */
export function resolveScheduledSleepDay(now = new Date(), cronHour = 2): string {
  if (cronHour >= 0 && cronHour < 12) {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return formatLocalDate(yesterday);
  }
  return formatLocalDate(now);
}

/**
 * Returns true only when a scheduled run should mark today's slot as done.
 * Must NOT lock when deferred_busy, already_running, or yielded_to_foreground!
 */
export function shouldLockAutoSleepDay(status: SleepRunResult['status']): boolean {
  return status === 'completed' || status === 'budget_capped';
}

/**
 * Generates a strictly <= 64 character proposalId guaranteed to pass `isSafeIdSegment`
 * regardless of long MCP tool names or slashed model IDs (e.g. `autoclaw-cn/zai_glm-x-preview`).
 */
export function makeClampedProposalId(prefix: string, rawSlug: string): string {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 14) || 'prop';
  const hash = crypto
    .createHash('sha256')
    .update(`${safePrefix}:${rawSlug}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`)
    .digest('hex')
    .slice(0, 8);
  const safeSlug = rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
  // prefix + '_' + slug + '_' + 8-char hash <= 64
  const maxSlugLen = Math.max(4, 64 - safePrefix.length - 1 - 1 - hash.length);
  const trimmedSlug = (safeSlug || 'item').slice(0, maxSlugLen).replace(/-+$/, '') || 'item';
  return `${safePrefix}_${trimmedSlug}_${hash}`;
}

/** Default Tier-2 triage strategy: keeps high-signal events & high System-1 scores (NO blind DONE bypass, skips already-curated /learn anchors!) */
export class DefaultTriageStrategy implements TriageStrategy {
  public async evaluate(
    env: StoredEventEnvelope,
    trimmed: TrimmedEventView,
    ctx: TriageContext
  ): Promise<{ keep: boolean; score: number }> {
    // Explicit /learn anchor events already submitted curated proposals via POST /api/proposals/propose;
    // re-distilling them would spawn bogus "memory-propose-learning" pitfall/skill duplicates.
    if (env.event.capturedBy === 'explicit-learn') {
      return { keep: false, score: 0 };
    }

    const hardSignal =
      env.event.signals.hasError ||
      env.event.signals.retryCount > 0 ||
      env.event.signals.userCorrected ||
      env.event.signals.userInterrupted ||
      ctx.hasPagingThrash;

    const deciderRes = await ctx.decider.score(
      JSON.stringify(trimmed).slice(0, 1500),
      '高价值事件：包含报错试错、用户纠正偏好、耗时异常或可沉淀为最佳实践'
    );

    const combinedScore = hardSignal
      ? Math.max(0.75, deciderRes.score)
      : deciderRes.score;

    return {
      keep: hardSignal || combinedScore >= 0.45,
      score: combinedScore,
    };
  }
}

/** Default Tier-3 distillation strategy: Teacher LLM with visible error logging & rule fallback */
export class DefaultDistillationStrategy implements DistillationStrategy {
  public async distill(
    env: StoredEventEnvelope,
    trimmed: TrimmedEventView,
    ctx: DistillationContext
  ): Promise<string> {
    const e = env.event;
    if (ctx.llm) {
      try {
        const completion = await ctx.llm.complete([
          {
            role: 'system',
            content:
              '你是资深 AI 系统导师（Teacher）。请分析以下已裁剪的步骤级轨迹，用简洁中文总结关键经验、避坑要点，并在存在工具误用时给出面向该模型的纠偏建议。',
          },
          {
            role: 'user',
            content: JSON.stringify(trimmed),
          },
        ]);
        const text = completion.content.trim();
        if (text) return text;
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          throw err;
        }
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const errMsg = ctx.redact ? ctx.redact(rawErrMsg) : rawErrMsg;
        console.error(
          `[sleep-distiller] Teacher API error for ${e.idempotencyKey} (falling back to rule summary):`,
          errMsg
        );
        ctx.onTeacherError(errMsg);
        return `[Teacher 降级摘要] ${e.agentType}/${e.modelId} 耗时 ${e.durationMs}ms`;
      }
    }

    return e.signals.hasError
      ? `工具 ${ctx.primaryTool} 发生报错（重试 ${e.signals.retryCount} 次），建议先校验参数与权限后再执行。`
      : `模型 ${e.modelId} 使用 ${ctx.primaryTool} 顺利完成任务（耗时 ${e.durationMs}ms）。`;
  }
}

/**
 * Default ProposalMerger: merges same-targetPath pending non-timeline proposals
 * instead of spawning colliding duplicates that silently overwrite each other.
 */
export class DefaultProposalMerger implements ProposalMerger {
  public submitOrMerge(
    proposal: ProposalItem,
    publishEngine: PublishEngine,
    options?: ProposalMergeOptions
  ): ProposalItem {
    if (proposal.kind === 'timeline_entry') {
      return publishEngine.submitProposal(proposal);
    }

    const normTarget = proposal.targetPath.replace(/\\/g, '/');
    const existing = publishEngine
      .listProposals('pending')
      .find((p) => {
        if (p.kind !== proposal.kind) return false;
        if ((p.operation ?? 'upsert') !== 'upsert') return false;
        if (p.targetPath.replace(/\\/g, '/') !== normTarget) return false;
        // Never merge clean distillations into a previously gate-held/poisoned proposal
        const note = String(p.reviewNote ?? '');
        if (
          note.startsWith('[Auto-Publish Hold]') ||
          note.startsWith('[Publish Gate]')
        ) {
          return false;
        }
        if (options?.canMergeExisting && !options.canMergeExisting(p)) {
          return false;
        }
        return true;
      });

    if (!existing) {
      return publishEngine.submitProposal(proposal);
    }

    const refKeys = new Set(
      existing.evidenceRefs.map(
        (r) => `${r.machineId}/${r.sessionId}/${r.eventId}`
      )
    );
    const mergedRefs = [...existing.evidenceRefs];
    for (const ref of proposal.evidenceRefs) {
      const k = `${ref.machineId}/${ref.sessionId}/${ref.eventId}`;
      if (!refKeys.has(k)) {
        refKeys.add(k);
        mergedRefs.push(ref);
      }
    }

    const mergedTags = [
      ...new Set([...(existing.featureTags ?? []), ...(proposal.featureTags ?? [])]),
    ];

    const newBody = proposal.content.trim();
    const mergedContent = existing.content.includes(newBody)
      ? existing.content
      : `${existing.content.trimEnd()}\n\n---\n\n${newBody}\n`;

    return publishEngine.submitProposal({
      ...existing,
      summary: proposal.summary || existing.summary,
      content: mergedContent,
      featureTags: mergedTags,
      evidenceRefs: mergedRefs,
      confidence: Math.max(existing.confidence, proposal.confidence),
      createdAt: existing.createdAt,
    });
  }
}

export interface SleepDistillerOptions {
  llm?: LlmService;
  decider?: DeciderService;
  triageStrategy?: TriageStrategy;
  distillationStrategy?: DistillationStrategy;
  proposalMerger?: ProposalMerger;
}

/**
 * E08 & E09 & C12 & C13:
 * Unattended Nightly Sleep Consolidation & Cross-Model Skill Distillation Engine.
 * - Acquires global sleep mutex + checks online Idle Lease + bounded FLUSH + Checkpoint yield.
 * - Automatically triggers rolling 7-day SQLite hot backup before running (C15).
 * - Deduplicates already-distilled events via SQLite `distilled_events` table.
 * - Strictly excludes LOCAL_ONLY events from ever leaving LAN to cloud LLM/Jev (C12).
 * - 3-Tier Funnel (C13): 2KB skeleton trim -> System-1 triage -> Hard-budget Teacher LLM.
 * - Pluggable TriageStrategy / DistillationStrategy / ProposalMerger slots for single-place customization.
 * - Writes candidate proposals strictly into staging/pending_proposals/ and DPO pairs into staging/dpo_corpus/.
 */
export class SleepDistiller {
  private running = false;
  private llm?: LlmService;
  private readonly checkpointPath: string;
  private readonly triageStrategy: TriageStrategy;
  private readonly distillationStrategy: DistillationStrategy;
  private readonly proposalMerger: ProposalMerger;

  constructor(
    private readonly master: MasterServer,
    private readonly options: SleepDistillerOptions = {}
  ) {
    this.llm = options.llm;
    this.triageStrategy = options.triageStrategy ?? new DefaultTriageStrategy();
    this.distillationStrategy =
      options.distillationStrategy ?? new DefaultDistillationStrategy();
    this.proposalMerger =
      options.proposalMerger ?? new DefaultProposalMerger();
    this.checkpointPath = path.join(
      this.master.config.stagingDir,
      'sleep_checkpoint.json'
    );

    this.master.sqlite.db.exec(`
      CREATE TABLE IF NOT EXISTS distilled_events (
        idempotency_key TEXT PRIMARY KEY,
        event_day TEXT NOT NULL,
        distilled_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_distilled_events_day ON distilled_events(event_day);
    `);
  }

  public setLlm(llm?: LlmService): void {
    this.llm = llm;
  }

  public isRunning(): boolean {
    return this.running;
  }

  private getDecider(): DeciderService {
    return this.options.decider ?? this.master.kernel.ctx.decider;
  }

  private isAlreadyDistilled(idempotencyKey: string): boolean {
    const row = this.master.sqlite.db
      .prepare(`SELECT 1 FROM distilled_events WHERE idempotency_key = ? LIMIT 1`)
      .get(idempotencyKey);
    return Boolean(row);
  }

  private markEventDistilled(idempotencyKey: string, day: string): void {
    this.master.sqlite.db
      .prepare(
        `INSERT OR REPLACE INTO distilled_events (idempotency_key, event_day, distilled_at)
         VALUES (?, ?, ?)`
      )
      .run(idempotencyKey, day, new Date().toISOString());
  }

  private loadCheckpoint(day: string): Set<string> {
    if (!fs.existsSync(this.checkpointPath)) return new Set();
    try {
      const cp = JSON.parse(
        fs.readFileSync(this.checkpointPath, 'utf8')
      ) as SleepCheckpoint;
      if (cp.day === day) {
        return new Set(cp.processedEventKeys);
      }
    } catch {
      // ignore corrupted checkpoint
    }
    return new Set();
  }

  private saveCheckpoint(
    day: string,
    processedKeys: Set<string>,
    reason: string
  ): void {
    const cp: SleepCheckpoint = {
      day,
      processedEventKeys: [...processedKeys],
      updatedAt: new Date().toISOString(),
      reason,
    };
    atomicWriteFileSync(this.checkpointPath, JSON.stringify(cp, null, 2));
  }

  private clearCheckpoint(): void {
    if (fs.existsSync(this.checkpointPath)) {
      try {
        fs.unlinkSync(this.checkpointPath);
      } catch {
        // ignore
      }
    }
  }

  private detectPagingThrash(envelopes: StoredEventEnvelope[]): string[] {
    const seenSessions = new Set<string>();
    const thrashSessions: string[] = [];
    for (const env of envelopes) {
      const key = `${env.event.machineId}/${env.event.sessionId}`;
      if (seenSessions.has(key)) continue;
      seenSessions.add(key);
      const snaps = this.master.causalStore.getPagingSnapshotsBySession(
        env.event.machineId,
        env.event.sessionId
      );
      const foldedPages = new Set<string>();
      for (const s of snaps) {
        if (s.kind === 'fold') foldedPages.add(s.pageId);
        if (s.kind === 'recall' && foldedPages.has(s.pageId)) {
          thrashSessions.push(key);
          break;
        }
      }
    }
    return thrashSessions;
  }

  private async finalizeAutoPublish(
    proposalsCreated: ProposalItem[],
    preExistingPendingIds: ReadonlySet<string>
  ): Promise<{
    publishAutoMode: PublishAutoMode;
    autoPublishedRevision?: string;
    autoPublishedCount: number;
    pendingReviewCount: number;
    autoPublishRejectedReasons?: string[];
  }> {
    const uniqueIds = [...new Set(proposalsCreated.map((p) => p.proposalId))];
    // Strictly exclude any proposal that existed BEFORE this sleep run so a mid-run mode switch
    // or non-eligible merge can NEVER sweep a pre-existing pending proposal into auto-publish.
    const runScopedIds = uniqueIds.filter((id) => !preExistingPendingIds.has(id));
    const mergedPreExistingCount = uniqueIds.length - runScopedIds.length;
    const evalRes = await this.master.evaluateAutoPublishForProposals(runScopedIds);
    return {
      publishAutoMode: evalRes.mode,
      autoPublishedRevision: evalRes.autoPublishedRevision,
      autoPublishedCount: evalRes.autoPublishedCount,
      pendingReviewCount: evalRes.pendingReviewCount + mergedPreExistingCount,
      autoPublishRejectedReasons:
        evalRes.rejectedReasons.length > 0
          ? evalRes.rejectedReasons
          : undefined,
    };
  }

  public async runNightlyConsolidation(
    opts: SleepRunOptions = {}
  ): Promise<SleepRunResult> {
    const day = opts.day?.trim() || formatLocalDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      throw new Error(`Invalid sleep consolidation day (expected YYYY-MM-DD): ${day}`);
    }
    const activeAutoMode = this.master.loadRuntimeConfig().publishAutoMode;

    if (this.running) {
      return {
        status: 'already_running',
        day,
        totalEvents: 0,
        skippedLocalOnlyCount: 0,
        skippedAlreadyDistilledCount: 0,
        triagedHighValueCount: 0,
        proposalsCreated: [],
        dpoPairsExported: 0,
        pagingThrashSessions: [],
        deferredCount: 0,
        publishAutoMode: activeAutoMode,
        autoPublishedCount: 0,
        pendingReviewCount: 0,
      };
    }

    // E08 Global Idle Lease check
    if (!opts.force) {
      const idleCheck = this.master.nodeMonitor.areAllOnlineNodesIdle();
      if (!idleCheck.idle) {
        return {
          status: 'deferred_busy',
          day,
          busyMachines: idleCheck.busyMachines,
          totalEvents: 0,
          skippedLocalOnlyCount: 0,
          skippedAlreadyDistilledCount: 0,
          triagedHighValueCount: 0,
          proposalsCreated: [],
          dpoPairsExported: 0,
          pagingThrashSessions: [],
          deferredCount: 0,
          publishAutoMode: activeAutoMode,
          autoPublishedCount: 0,
          pendingReviewCount: 0,
        };
      }
    }

    this.running = true;
    this.master.nodeMonitor.sleepActive = true;
    this.master.nodeMonitor.flushRequested = true;

    const emitProgress = (
      stage: SleepProgressEvent['stage'],
      message: string,
      extra: Partial<SleepProgressEvent> = {}
    ): void => {
      if (!opts.onProgress) return;
      try {
        opts.onProgress({
          stage,
          day,
          message,
          timestamp: new Date().toISOString(),
          ...extra,
        });
      } catch {
        // Progress listener must never abort consolidation
      }
    };

    try {
      // Bounded FLUSH wait window (E08)
      const flushWaitMs = opts.flushWaitMs ?? 0;
      if (flushWaitMs > 0) {
        emitProgress('flush', `等待在线从机刷盘 (${Math.round(flushWaitMs / 1000)}s)...`, {
          percent: 5,
        });
        await new Promise((r) => setTimeout(r, flushWaitMs));
      }
      this.master.nodeMonitor.flushRequested = false;

      // C15 Pre-sleep rolling 7-day SQLite hot backup
      emitProgress('backup', '正在执行睡前 SQLite 热备份 (7 天滚动)...', {
        percent: 12,
      });
      const backupFile = this.master.backupSqlite();

      const allEvents = this.master.causalStore.getEventsByDay(day);
      const processedKeys = opts.reprocess ? new Set<string>() : this.loadCheckpoint(day);
      const softDeletedSessions = this.master.causalStore.listSoftDeletedSessionKeys();

      // C12 Strict LOCAL_ONLY egress filter + soft-deleted session pruning + SQLite distilled_events deduplication
      const cloudEligible: StoredEventEnvelope[] = [];
      let skippedLocalOnlyCount = 0;
      let skippedAlreadyDistilledCount = 0;
      let skippedSoftDeletedCount = 0;
      for (const env of allEvents) {
        if (env.event.privacyScope === 'LOCAL_ONLY') {
          skippedLocalOnlyCount += 1;
          continue;
        }
        if (softDeletedSessions.has(`${env.event.machineId}/${env.event.sessionId}`)) {
          skippedSoftDeletedCount += 1;
          continue;
        }
        if (
          !opts.reprocess &&
          (processedKeys.has(env.event.idempotencyKey) ||
            this.isAlreadyDistilled(env.event.idempotencyKey))
        ) {
          skippedAlreadyDistilledCount += 1;
          continue;
        }
        cloudEligible.push(env);
      }

      emitProgress(
        'filter',
        `隐私与去重过滤完成：共 ${allEvents.length} 条事件，待分诊 ${cloudEligible.length} 条（跳过隐私 ${skippedLocalOnlyCount} / 已剪枝 ${skippedSoftDeletedCount} / 已蒸馏 ${skippedAlreadyDistilledCount}）`,
        { current: cloudEligible.length, total: allEvents.length, percent: 25 }
      );

      const pagingThrashSessions = this.detectPagingThrash(cloudEligible);
      const thrashSet = new Set(pagingThrashSessions);
      const maxStepChars = opts.maxStepChars ?? 2048;
      const decider = this.getDecider();

      // Tier 1 (2KB skeleton trim) + Tier 2 (Pluggable System-1 triage)
      const highValue: Array<{
        env: StoredEventEnvelope;
        trimmed: TrimmedEventView;
        triageScore: number;
      }> = [];

      for (const env of cloudEligible) {
        const trimmed = trimEventForTeacher(env, maxStepChars);
        const sessKey = `${env.event.machineId}/${env.event.sessionId}`;
        const triaged = await this.triageStrategy.evaluate(env, trimmed, {
          decider,
          hasPagingThrash: thrashSet.has(sessKey),
        });
        if (triaged.keep) {
          highValue.push({ env, trimmed, triageScore: triaged.score });
        }
      }

      // Prioritize highest-value chains first (so if daily budget hits ceiling, critical mistakes & corrections win)
      highValue.sort((a, b) => b.triageScore - a.triageScore);
      emitProgress(
        'triage',
        `System-1 漏斗分诊完成：命中 ${highValue.length} 条高价值事件`,
        { current: highValue.length, total: cloudEligible.length, percent: 42 }
      );

      const preExistingPendingIds = new Set(
        this.master.publishEngine
          .listProposals('pending')
          .map((p) => p.proposalId)
      );
      const proposalsCreated: ProposalItem[] = [];
      const stageProposal = (candidate: ProposalItem): ProposalItem => {
        const currentMode = this.master.loadRuntimeConfig().publishAutoMode;
        const willAutoEvaluate = isProposalEligibleForAutoPublish(
          candidate,
          currentMode
        ).eligible;
        const saved = this.proposalMerger.submitOrMerge(
          candidate,
          this.master.publishEngine,
          {
            canMergeExisting: willAutoEvaluate
              ? // Eligible proposals ONLY merge within this run's newly created proposals,
                // never hijacking or getting poisoned by pre-existing pending items.
                (existing) => !preExistingPendingIds.has(existing.proposalId)
              : // Ineligible proposals (manual mode or skills in tiered) may deduplicate
                // repeated nightly drafts, while never mutating explicit /learn proposals.
                (existing) => !existing.proposalId.startsWith('prop_learn_'),
          }
        );
        const idx = proposalsCreated.findIndex(
          (p) => p.proposalId === saved.proposalId
        );
        if (idx >= 0) {
          proposalsCreated[idx] = saved;
        } else {
          proposalsCreated.push(saved);
        }
        return saved;
      };
      const teacherErrors: string[] = [];
      let dpoPairsExported = 0;
      let deferredCount = 0;

      for (let i = 0; i < highValue.length; i++) {
        // E08 Graceful yield: if any worker woke up into ONLINE_BUSY mid-sleep, save checkpoint & exit!
        if (!opts.force) {
          const check = this.master.nodeMonitor.areAllOnlineNodesIdle();
          if (!check.idle) {
            this.saveCheckpoint(day, processedKeys, 'yielded_to_foreground');
            const autoPub = await this.finalizeAutoPublish(
              proposalsCreated,
              preExistingPendingIds
            );
            return {
              status: 'yielded_to_foreground',
              day,
              busyMachines: check.busyMachines,
              backupFile,
              totalEvents: allEvents.length,
              skippedLocalOnlyCount,
              skippedAlreadyDistilledCount,
              triagedHighValueCount: highValue.length,
              proposalsCreated,
              dpoPairsExported,
              pagingThrashSessions,
              deferredCount: highValue.length - i,
              teacherErrors: teacherErrors.length > 0 ? teacherErrors : undefined,
              ...autoPub,
            };
          }
        }

        const { env, trimmed } = highValue[i];
        const e = env.event;
        if (
          highValue.length <= 15 ||
          i === 0 ||
          i === highValue.length - 1 ||
          (i + 1) % 3 === 0
        ) {
          const pct = Math.round(42 + ((i + 1) / Math.max(1, highValue.length)) * 43);
          emitProgress(
            'distill',
            `正在蒸馏第 ${i + 1}/${highValue.length} 条高价值轨迹 (${e.machineId}/${e.eventId})...`,
            { current: i + 1, total: highValue.length, percent: pct }
          );
        }
        const evidenceRef = {
          machineId: e.machineId,
          sessionId: e.sessionId,
          eventId: e.eventId,
        };
        const toolNames = [
          ...new Set(
            e.steps.map((s) => s.toolName).filter((t): t is string => Boolean(t))
          ),
        ];
        const primaryTool = toolNames[0] ?? 'general-workflow';
        const toolSlug = slugify(primaryTool, 32);
        const modelFamily = normalizeModelFamily(e.modelId);

        let teacherGuidance = '';
        try {
          teacherGuidance = await this.distillationStrategy.distill(
            env,
            trimmed,
            {
              llm: this.llm,
              primaryTool,
              modelFamily,
              onTeacherError: (msg) =>
                teacherErrors.push(this.master.redactor.redactString(msg)),
              redact: (text) => this.master.redactor.redactString(text),
            }
          );
        } catch (err) {
          if (err instanceof BudgetExceededError) {
            // C13 Hard budget ceiling reached: save checkpoint & defer remaining events to tomorrow!
            this.saveCheckpoint(day, processedKeys, 'daily_budget_exceeded');
            deferredCount = highValue.length - i;
            const autoPub = await this.finalizeAutoPublish(
              proposalsCreated,
              preExistingPendingIds
            );
            return {
              status: 'budget_capped',
              day,
              backupFile,
              totalEvents: allEvents.length,
              skippedLocalOnlyCount,
              skippedAlreadyDistilledCount,
              triagedHighValueCount: highValue.length,
              proposalsCreated,
              dpoPairsExported,
              pagingThrashSessions,
              deferredCount,
              teacherErrors: teacherErrors.length > 0 ? teacherErrors : undefined,
              ...autoPub,
            };
          }
          const errMsg = this.master.redactor.redactString(
            err instanceof Error ? err.message : String(err)
          );
          teacherErrors.push(errMsg);
          teacherGuidance = `[Teacher 降级摘要] ${e.agentType}/${e.modelId} 耗时 ${e.durationMs}ms`;
        }

        const nowIso = new Date().toISOString();
        const tag = e.signals.hasError
          ? '[ERR/PITFALL]'
          : e.signals.userCorrected
            ? '[DECISION]'
            : '[VERIFIED]';
        const shortIdRef = `${e.machineId}/${e.sessionId}/${e.eventId}`;

        // 1. Timeline summary proposal (clamped <= 64 chars proposalId)
        stageProposal({
          proposalId: makeClampedProposalId(
            'prop_tl',
            `${e.machineId}_${e.eventId}`
          ),
          kind: 'timeline_entry',
          title: `${tag} ${primaryTool} (${shortIdRef})`,
          summary: `${tag} ${teacherGuidance.slice(0, 120)}`,
          content: `- #${env.hostSeq} | ${shortIdRef} | ${tag} | ${teacherGuidance.replace(/\r?\n/g, ' ').slice(0, 180)} | #${toolSlug}`,
          featureTags: [toolSlug, e.agentType],
          targetPath: `timeline/${day}.md`,
          evidenceRefs: [evidenceRef],
          confidence: 0.85,
          status: 'pending',
          createdAt: nowIso,
        });

        // 2. Categorized curated memory proposal (pitfall / decision / verified)
        if (e.signals.hasError) {
          stageProposal({
            proposalId: makeClampedProposalId('prop_pit', toolSlug),
            kind: 'pitfall',
            title: `避坑记录：${primaryTool} 执行报错`,
            summary: teacherGuidance.slice(0, 140),
            content: `# 避坑记录：${primaryTool}\n\n- 来源：\`${shortIdRef}\` (${day})\n- 模型：\`${e.modelId}\`\n- 重试次数：${e.signals.retryCount}\n\n## 复盘与建议\n${teacherGuidance}\n`,
            featureTags: [toolSlug, 'pitfall'],
            targetPath: `topics/pitfalls/${toolSlug}.md`,
            evidenceRefs: [evidenceRef],
            confidence: 0.85,
            status: 'pending',
            createdAt: nowIso,
          });

          // 3. Cross-Model Skill Distillation (base.md + models/{modelFamily}.md) + DPO pair export
          stageProposal({
            proposalId: makeClampedProposalId('prop_skbase', toolSlug),
            kind: 'skill_base',
            title: `通用工具技能：${toolSlug}`,
            summary: `工具 ${primaryTool} 的通用安全调用流程`,
            content: `# Skill: ${toolSlug}\n\n## 通用最佳实践\n- 调用 \`${primaryTool}\` 前先核对入参与权限前提。\n- 若连续失败，先检查错误信息再调整参数，禁止盲目重复重试。\n\n## 蒸馏要点\n${teacherGuidance}\n`,
            featureTags: [toolSlug, 'skill'],
            targetPath: `skills/${toolSlug}/base.md`,
            skillName: toolSlug,
            evidenceRefs: [evidenceRef],
            confidence: 0.82,
            status: 'pending',
            createdAt: nowIso,
          });

          stageProposal({
            proposalId: makeClampedProposalId(
              'prop_skmod',
              `${toolSlug}_${modelFamily}`
            ),
            kind: 'skill_model_overlay',
            title: `模型专属纠偏补丁：${toolSlug} -> ${modelFamily}`,
            summary: `针对 ${modelFamily} 调用 ${primaryTool} 时的易错纠偏指南`,
            content: `# Model Overlay (${modelFamily}) for ${toolSlug}\n\n- 适用模型族：\`${modelFamily}\`\n- 来源轨迹：\`${shortIdRef}\`\n\n## 专属纠偏要求\n${teacherGuidance}\n`,
            featureTags: [toolSlug, modelFamily, 'distilled-overlay'],
            targetPath: `skills/${toolSlug}/models/${modelFamily}.md`,
            skillName: toolSlug,
            modelFamily,
            evidenceRefs: [evidenceRef],
            confidence: 0.8,
            status: 'pending',
            createdAt: nowIso,
          });

          // Archive DPO training pair into staging/dpo_corpus/ for future 5060 Ti QLoRA post-training
          const dpoFile = assertContainedPath(
            this.master.publishEngine.getDpoCorpusDir(),
            `${day}.jsonl`
          );
          const dpoEntry = {
            day,
            modelId: e.modelId,
            modelFamily,
            toolName: primaryTool,
            evidenceRef,
            context: trimmed.steps.slice(0, 2),
            rejected_trajectory: trimmed.steps.filter((s) => s.status === 'error'),
            chosen_guidance: teacherGuidance,
          };
          fs.appendFileSync(dpoFile, `${JSON.stringify(dpoEntry)}\n`, 'utf8');
          dpoPairsExported += 1;
        } else if (e.signals.userCorrected) {
          stageProposal({
            proposalId: makeClampedProposalId('prop_dec', toolSlug),
            kind: 'decision',
            title: `用户决策偏好：${primaryTool}`,
            summary: teacherGuidance.slice(0, 140),
            content: `# 用户决策偏好：${primaryTool}\n\n- 来源：\`${shortIdRef}\` (${day})\n\n${teacherGuidance}\n`,
            featureTags: [toolSlug, 'decision'],
            targetPath: `topics/decisions/${toolSlug}.md`,
            evidenceRefs: [evidenceRef],
            confidence: 0.9,
            status: 'pending',
            createdAt: nowIso,
          });
        } else {
          stageProposal({
            proposalId: makeClampedProposalId('prop_ver', toolSlug),
            kind: 'verified',
            title: `做对的高效方案：${primaryTool}`,
            summary: teacherGuidance.slice(0, 140),
            content: `# 主机标记正确方案：${primaryTool}\n\n- 来源：\`${shortIdRef}\` (${day})\n- 耗时：${e.durationMs}ms\n\n${teacherGuidance}\n`,
            featureTags: [toolSlug, 'verified'],
            targetPath: `topics/verified/${toolSlug}.md`,
            evidenceRefs: [evidenceRef],
            confidence: 0.85,
            status: 'pending',
            createdAt: nowIso,
          });
        }

        processedKeys.add(e.idempotencyKey);
        this.markEventDistilled(e.idempotencyKey, day);
      }

      this.clearCheckpoint();
      emitProgress(
        'publish_gate',
        `正在按当前策略评估四道硬核门控自动发布（新增提案 ${proposalsCreated.length} 条）...`,
        { current: proposalsCreated.length, total: proposalsCreated.length, percent: 90 }
      );
      const autoPub = await this.finalizeAutoPublish(
        proposalsCreated,
        preExistingPendingIds
      );
      const finalResult: SleepRunResult = {
        status: 'completed',
        day,
        backupFile,
        totalEvents: allEvents.length,
        skippedLocalOnlyCount,
        skippedAlreadyDistilledCount,
        skippedSoftDeletedCount,
        triagedHighValueCount: highValue.length,
        proposalsCreated,
        dpoPairsExported,
        pagingThrashSessions,
        deferredCount,
        teacherErrors: teacherErrors.length > 0 ? teacherErrors : undefined,
        ...autoPub,
      };
      emitProgress(
        'completed',
        `整理完成：生成 ${proposalsCreated.length} 条提案，自动发布 ${autoPub.autoPublishedCount} 条${autoPub.autoPublishedRevision ? ` (${autoPub.autoPublishedRevision})` : ''}`,
        { percent: 100 }
      );
      return finalResult;
    } finally {
      this.master.nodeMonitor.flushRequested = false;
      this.master.nodeMonitor.sleepActive = false;
      this.running = false;
    }
  }
}
