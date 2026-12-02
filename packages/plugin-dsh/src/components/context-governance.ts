import crypto from 'node:crypto';
import { contain, type MemdClient } from './memd-client.js';
import {
  sanitizeDshSessionId,
  type ContentBlockLike,
  type LiveDshSession,
  type SessionEventLike,
  type SessionLike,
  type SessionRegistry,
} from './session-capture.js';

export interface ContextGovernanceConfig {
  /** Enable >4KB tool output auto-offload via `tools/post-execute` waterfall (Track D1 / B05). */
  enableToolOffload?: boolean;
  /** Character threshold above which tool text output is offloaded to `mem://page/N`. Default: 4096. */
  offloadThresholdChars?: number;
  /** Timeout in ms for fail-open `/local/offload` calls. Default: 400. */
  offloadTimeoutMs?: number;
  /** Enable context-aware pitfall prefetch on tool errors via `additionalContexts`. Default: true. */
  enableErrorPrefetch?: boolean;
  /** Enable KV-cache-safe tail prefetch on `agent/pre-step`. Default: true. */
  enablePreStepPrefetch?: boolean;
  /** Timeout in ms for fail-open `/local/prefetch` calls. Default: 400. */
  prefetchTimeoutMs?: number;
  /** C09 per-session max durable prefetch injections (prevents unbounded dsh log growth). Default: 3. */
  maxPrefetchInjectionsPerSession?: number;
  /** C09 per-session cumulative char cap for prefetch injections. Default: 2400. */
  maxPrefetchCharsPerSession?: number;
  /** Enable compaction-surviving anchor pinning via `systemPrompt.context({ required: true })`. Default: true. */
  enableAnchorPinning?: boolean;
  /** Max total chars for pinned session objective + constraints + compaction archive pointers. Default: 1200. */
  maxAnchorChars?: number;
  /** Enable lossless archiving of shadowed turns to `mem://page/N` on `compaction/summary`. Default: true. */
  enableCompactionBridge?: boolean;
  /** Enable dynamic per-model SkillProvider on `ctx.skills` (Track D3 / B08). Default: true. */
  enableSkillProvider?: boolean;
}

export interface SessionGovernanceState {
  sessionId: string;
  objective: string | null;
  constraints: string[];
  decisions: string[];
  compactionArchives: Array<{ pageId: string; shadowedCount: number; summary: string }>;
  injectedPrefetchKeys: Set<string>;
  injectedPrefetchCount: number;
  injectedPrefetchChars: number;
  offloadedPages: Array<{
    pageId: string;
    toolName: string;
    rawChars: number;
    stubChars: number;
  }>;
  toolErrorCounts: Map<string, number>;
}

export interface DshGovernanceContextLike {
  on(
    event: string,
    listener: (...args: any[]) => any,
    options?: Record<string, unknown>
  ): () => void;
  effect(callback: () => (() => void) | void, label?: string): () => void;
  inject(deps: string[], callback: (ctx: DshGovernanceContextLike) => void): () => void;
  systemPrompt?: {
    section?(section: Record<string, unknown>): () => void;
    context?(context: Record<string, unknown>): () => void;
  };
  skills?: {
    registerProvider?(
      create: (control: { signal: AbortSignal; invalidate: () => void }) => Record<string, unknown>
    ): () => void;
  };
  logger?: {
    info?(...args: unknown[]): void;
    warn?(...args: unknown[]): void;
  };
}

interface RichSessionLike extends SessionLike {
  eventAt?(seq: number): SessionEventLike | undefined;
  deriveEventMessage?(event: SessionEventLike): Record<string, unknown> | null;
}

const TRACE_SCRUB_PATTERNS: Array<[RegExp, string]> = [
  [/\bhk_[0-9a-f]{8}\b/gi, '[redacted-token]'],
  [/\bs_\d{6}_[0-9a-z]{2,}\b/gi, '[session]'],
  [/"headId"\s*:\s*"[^"]*"/g, '"ref":"[omitted]"'],
  [/"tailId"\s*:\s*"[^"]*"/g, '"ref":"[omitted]"'],
  [/"idempotencyKey"\s*:\s*"[^"]*"/g, '"ref":"[omitted]"'],
  [/"headId"\s*:/g, '"ref":'],
  [/"tailId"\s*:/g, '"ref":'],
  [/"idempotencyKey"\s*:/g, '"ref":'],
  [/"head_id"\s*:/g, '"ref":'],
  [/"tail_id"\s*:/g, '"ref":'],
];

const CONSTRAINT_LINE_RE =
  /(?:^|\b)(?:MUST NOT|MUST|NEVER|DO NOT|ONLY|FORBIDDEN|REQUIRED|REDLINE|CONSTRAINT)\b|严禁|禁止|必须|不得|红线|约束|不能破坏|仅限|强制|不可违背/i;

const DECISION_LINE_RE =
  /(?:^|\b)(?:DECISION|LOCKED|CONFIRMED|ADOPTED)\s*[:：]|已锁定|已确认|决策\s*[:：]|固定为|架构决策/i;

const VALID_DSH_SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * C02: Zero-external-dep model-visible text sanitizer.
 * Guarantees no internal distributed trace markers (`hk_*`, `headId`, `tailId`, `idempotencyKey`, `s_YYMMDD_*`)
 * can ever enter pinned anchors, prefetch hints, or offloaded stubs.
 */
export function sanitizeModelVisibleText(raw: string): string {
  let out = String(raw ?? '');
  for (const [pattern, replacement] of TRACE_SCRUB_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/<\/system-reminder\s*>/gi, '<\\/system-reminder>');
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content as ContentBlockLike[]) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function makeDshUserMessage(
  text: string,
  sourceKind: string,
  summary: string
): Record<string, unknown> {
  const cleanText = sanitizeModelVisibleText(text);
  const cleanSummary = sanitizeModelVisibleText(summary).slice(0, 120);
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text: cleanText })]),
    source: Object.freeze({
      kind: sourceKind,
      form: 'notice',
      summary: cleanSummary,
    }),
  });
}

function getOrCreateGovState(
  store: Map<string, SessionGovernanceState>,
  rawSessionId: string
): SessionGovernanceState {
  const sid = sanitizeDshSessionId(rawSessionId);
  let state = store.get(sid);
  if (!state) {
    state = {
      sessionId: sid,
      objective: null,
      constraints: [],
      decisions: [],
      compactionArchives: [],
      injectedPrefetchKeys: new Set(),
      injectedPrefetchCount: 0,
      injectedPrefetchChars: 0,
      offloadedPages: [],
      toolErrorCounts: new Map(),
    };
    store.set(sid, state);
  }
  return state;
}

function normalizeAnchorLine(raw: string): string {
  return sanitizeModelVisibleText(raw)
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

/**
 * Incrementally extracts initial session objective + explicit redline constraints & locked decisions
 * from genuine user messages without mutating prior entries unnecessarily (KV-cache friendly!).
 */
export function absorbUserAnchors(state: SessionGovernanceState, userText: string): boolean {
  const clean = sanitizeModelVisibleText(userText).trim();
  if (!clean) return false;
  let changed = false;

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (state.objective === null && lines.length > 0) {
    const firstLine = normalizeAnchorLine(lines[0]);
    if (firstLine.length >= 6) {
      state.objective = firstLine.slice(0, 200);
      changed = true;
    }
  }

  for (const rawLine of lines) {
    // Split inline sentences on semicolons / Chinese periods only if line is long
    const segments = rawLine.length > 160 ? rawLine.split(/[;；。]+/) : [rawLine];
    for (const seg of segments) {
      const normalized = normalizeAnchorLine(seg);
      if (normalized.length < 8) continue;

      if (DECISION_LINE_RE.test(seg)) {
        if (
          state.decisions.length < 6 &&
          !state.decisions.some((d) => d.toLowerCase() === normalized.toLowerCase())
        ) {
          state.decisions.push(normalized);
          changed = true;
        }
      } else if (CONSTRAINT_LINE_RE.test(seg)) {
        if (
          state.constraints.length < 8 &&
          !state.constraints.some((c) => c.toLowerCase() === normalized.toLowerCase())
        ) {
          state.constraints.push(normalized);
          changed = true;
        }
      }
    }
  }

  return changed;
}

export function renderSessionAnchors(
  state: SessionGovernanceState | undefined,
  maxChars = 1200
): string {
  if (!state) return '';
  if (
    !state.objective &&
    state.constraints.length === 0 &&
    state.decisions.length === 0 &&
    state.compactionArchives.length === 0
  ) {
    return '';
  }

  const lines: string[] = ['## Pinned Session Objective & Non-Negotiable Constraints'];
  if (state.objective) {
    lines.push(`- Objective: ${state.objective}`);
  }
  if (state.constraints.length > 0) {
    lines.push('### Constraints / Redlines');
    for (const c of state.constraints) {
      lines.push(`- ${c}`);
    }
  }
  if (state.decisions.length > 0) {
    lines.push('### Locked Decisions');
    for (const d of state.decisions) {
      lines.push(`- ${d}`);
    }
  }
  if (state.compactionArchives.length > 0) {
    lines.push('### Compacted History Archives (Verbatim Recall via memory_read_page)');
    for (const arch of state.compactionArchives.slice(-4)) {
      lines.push(`- ${arch.pageId}: ${arch.summary} (${arch.shadowedCount} items archived)`);
    }
  }

  const rendered = sanitizeModelVisibleText(lines.join('\n'));
  return rendered.length <= maxChars ? rendered : `${rendered.slice(0, maxChars - 3)}...`;
}

export function registerDshContextGovernance(
  ctx: DshGovernanceContextLike,
  client: MemdClient,
  liveSessions: SessionRegistry,
  config: ContextGovernanceConfig = {},
  governanceStates: Map<string, SessionGovernanceState> = new Map()
): Map<string, SessionGovernanceState> {
  const enableToolOffload = config.enableToolOffload !== false;
  const offloadThresholdChars = config.offloadThresholdChars ?? 4096;
  const offloadTimeoutMs = config.offloadTimeoutMs ?? 400;
  const enableErrorPrefetch = config.enableErrorPrefetch !== false;
  const enablePreStepPrefetch = config.enablePreStepPrefetch !== false;
  const prefetchTimeoutMs = config.prefetchTimeoutMs ?? 400;
  const maxPrefetchCount = config.maxPrefetchInjectionsPerSession ?? 3;
  const maxPrefetchChars = config.maxPrefetchCharsPerSession ?? 2400;
  const enableAnchorPinning = config.enableAnchorPinning !== false;
  const maxAnchorChars = config.maxAnchorChars ?? 1200;
  const enableCompactionBridge = config.enableCompactionBridge !== false;
  const enableSkillProvider = config.enableSkillProvider !== false;

  const resolveActiveModel = (rawSessionId?: string, explicitModel?: string): string => {
    if (explicitModel && explicitModel.trim() && explicitModel !== 'unknown') {
      return explicitModel.trim();
    }
    if (rawSessionId) {
      const live = liveSessions.get(rawSessionId);
      if (live?.modelId && live.modelId !== 'unknown') return live.modelId;
    }
    return 'default';
  };

  const fetchBoundedPrefetchItems = async (
    state: SessionGovernanceState,
    query: string,
    modelName: string,
    workspacePath: string | undefined,
    signal?: AbortSignal,
    includeSkillOverlays = !enableSkillProvider
  ): Promise<Array<{ key: string; text: string }>> => {
    if (!query.trim()) return [];
    if (
      state.injectedPrefetchCount >= maxPrefetchCount ||
      state.injectedPrefetchChars >= maxPrefetchChars
    ) {
      return [];
    }
    const resp = await client.callJson(
      'POST',
      '/local/prefetch',
      {
        conversationId: state.sessionId,
        sessionId: state.sessionId,
        userInput: query.slice(0, 1200),
        modelName,
        workspacePath,
        includeSkillOverlays,
      },
      signal,
      prefetchTimeoutMs
    );
    if (resp.ok === false || !Array.isArray(resp.items)) return [];

    const accepted: Array<{ key: string; text: string }> = [];
    for (const rawItem of resp.items as Array<{ key?: unknown; text?: unknown }>) {
      if (state.injectedPrefetchCount >= maxPrefetchCount) break;
      const key = typeof rawItem?.key === 'string' ? rawItem.key : '';
      const rawText = typeof rawItem?.text === 'string' ? rawItem.text : '';
      if (!key || !rawText) continue;
      if (!includeSkillOverlays && key.startsWith('skill-overlay:')) continue;
      if (state.injectedPrefetchKeys.has(key)) continue;
      const cleanText = sanitizeModelVisibleText(rawText).slice(0, 750);
      if (state.injectedPrefetchChars + cleanText.length > maxPrefetchChars) continue;
      state.injectedPrefetchKeys.add(key);
      state.injectedPrefetchCount += 1;
      state.injectedPrefetchChars += cleanText.length;
      accepted.push({ key, text: cleanText });
    }
    return accepted;
  };

  // ---------------------------------------------------------------------------
  // Track D1 (B05) + D2a (Tool Error Pitfall Prefetch): `tools/post-execute`
  // ---------------------------------------------------------------------------
  if (enableToolOffload || enableErrorPrefetch) {
    ctx.inject(['tools'], (tctx) => {
      tctx.on('tools/post-execute', async (exec: any, result: any, next: () => Promise<any>) => {
        const decision = await next();
        if (!decision || decision.kind !== 'accept') return decision;
        if (Object.hasOwn(decision, 'value')) return decision;
        // Never interfere with nested PTC sub-calls (preserves dsh call/result adjacency)
        if (exec?.parent !== undefined) return decision;

        const toolName = typeof exec?.name === 'string' ? exec.name : '';
        const rawSid = exec?.agent?.session?.id ?? 'dsh_current';
        const state = getOrCreateGovState(governanceStates, rawSid);
        const live = liveSessions.get(rawSid) as LiveDshSession | undefined;
        const blocks: ContentBlockLike[] = Array.isArray(decision.content)
          ? decision.content
          : Array.isArray(result?.content)
            ? result.content
            : [];
        const textOnly = blocks.length > 0 && blocks.every((b) => b?.type === 'text');
        const fullText = extractTextFromBlocks(blocks);

        let nextContent: ContentBlockLike[] | undefined = decision.content;
        const nextAdditionalContexts: unknown[] = [...(decision.additionalContexts ?? [])];

        // D1: Offload >4KB text outputs (skip memory_* & read tools)
        if (
          enableToolOffload &&
          textOnly &&
          !toolName.startsWith('memory_') &&
          toolName !== 'read' &&
          fullText.length > offloadThresholdChars
        ) {
          try {
            const off = await client.callJson(
              'POST',
              '/local/offload',
              {
                sessionId: state.sessionId,
                toolName: toolName || 'tool',
                output: fullText,
                thresholdChars: offloadThresholdChars,
              },
              exec?.signal,
              offloadTimeoutMs
            );
            if (off.offloaded === true && typeof off.text === 'string' && off.text.length > 0) {
              const safeStub = sanitizeModelVisibleText(off.text);
              nextContent = [{ type: 'text', text: safeStub }];
              state.offloadedPages.push({
                pageId: typeof off.pageId === 'string' ? off.pageId : 'mem://page/unknown',
                toolName: toolName || 'tool',
                rawChars: fullText.length,
                stubChars: safeStub.length,
              });
            }
          } catch {
            // Fail-open: preserve original tool output
          }
        }

        // D2a: On tool error, inject deduplicated, quota-capped pitfall hint via additionalContexts
        if (enableErrorPrefetch && result?.isError === true) {
          const errCount = (state.toolErrorCounts.get(toolName) ?? 0) + 1;
          state.toolErrorCounts.set(toolName, errCount);
          try {
            const errSnippet = fullText.slice(0, 400) || String(result?.error?.message ?? '');
            const activeModel = resolveActiveModel(
              rawSid,
              exec?.agent?.model?.current?.()?.model
            );
            const items = await fetchBoundedPrefetchItems(
              state,
              `tool ${toolName} error: ${errSnippet}`,
              activeModel,
              live?.cwd,
              exec?.signal,
              false
            );
            if (items.length > 0) {
              const hintBody = [
                '<system-reminder>',
                `Prior verified pitfall/fix matched tool "${toolName}" error (avoid blind retries):`,
                ...items.map((it) => `- ${it.text}`),
                '</system-reminder>',
              ].join('\n');
              nextAdditionalContexts.push(
                makeDshUserMessage(
                  hintBody,
                  'lan-memory-pitfall',
                  `Pitfall hint for ${toolName} (${items.length})`
                )
              );
            }
          } catch {
            // Fail-open
          }
        }

        if (
          nextContent === decision.content &&
          nextAdditionalContexts.length === (decision.additionalContexts?.length ?? 0)
        ) {
          return decision;
        }
        return {
          ...decision,
          ...(nextContent !== undefined ? { content: nextContent } : {}),
          ...(nextAdditionalContexts.length > 0
            ? { additionalContexts: nextAdditionalContexts }
            : {}),
        };
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Track D0 + D2a + D3: `agent/pre-step` waterfall (Model tracking, Anchor
  // extraction, KV-cache-safe tail prefetch)
  // ---------------------------------------------------------------------------
  if (enableAnchorPinning || enablePreStepPrefetch) {
    ctx.inject(['agents'], (actx) => {
      actx.on(
        'agent/pre-step',
        async (
          payload: {
            agent?: { session?: SessionLike; model?: { current?(): { model?: string } } };
            messages?: Array<{ source?: { kind?: string }; content?: unknown }>;
            modelSelection?: { provider?: string; model?: string };
            signal?: AbortSignal;
          },
          next: () => Promise<any>
        ) => {
          const rawSid = payload?.agent?.session?.id;
          const activeModel = resolveActiveModel(rawSid, payload?.modelSelection?.model);

          if (rawSid) {
            const live = liveSessions.get(rawSid);
            if (live && activeModel !== 'default') {
              live.modelId = activeModel;
            }
          }

          // Extract objective/redlines/decisions from newly claimed user messages.
          // Note: in dsh 0.2.2+, systemPrompt.assemble() runs just before agent/pre-step;
          // the current step already carries the raw user message, while subsequent steps
          // and post-compaction RuntimeContextProjection automatically carry the pinned anchor.
          const userTexts: string[] = [];
          if (rawSid && Array.isArray(payload?.messages)) {
            const state = getOrCreateGovState(governanceStates, rawSid);
            for (const msg of payload.messages) {
              if (msg?.source?.kind !== 'user') continue;
              const txt = extractTextFromBlocks(msg.content);
              if (!txt) continue;
              userTexts.push(txt);
              if (enableAnchorPinning) {
                contain(() => {
                  absorbUserAnchors(state, txt);
                });
              }
            }
          }

          const decision = await next();
          if (!decision || decision.kind === 'reject' || payload?.signal?.aborted) {
            return decision;
          }

          if (enablePreStepPrefetch && rawSid && userTexts.length > 0) {
            const state = getOrCreateGovState(governanceStates, rawSid);
            const live = liveSessions.get(rawSid);
            try {
              const items = await fetchBoundedPrefetchItems(
                state,
                userTexts.join('\n'),
                activeModel,
                live?.cwd,
                payload.signal
              );
              if (items.length > 0) {
                const prefetchMsg = makeDshUserMessage(
                  [
                    '<system-reminder>',
                    'Relevant verified memory retrieved for this turn (C09 quota-bounded):',
                    ...items.map((it) => `- ${it.text}`),
                    '</system-reminder>',
                  ].join('\n'),
                  'lan-memory-prefetch',
                  `Memory prefetch (${items.length} item${items.length > 1 ? 's' : ''})`
                );
                return {
                  ...decision,
                  messages: [...(decision.messages ?? []), prefetchMsg],
                };
              }
            } catch {
              // Fail-open
            }
          }

          return decision;
        },
        { prepend: true }
      );
    });
  }

  // ---------------------------------------------------------------------------
  // Track D2b (B07): Compaction-Surviving Anchor Pinning via
  // `systemPrompt.context({ required: true })` (auto-re-emits post-compaction!)
  // ---------------------------------------------------------------------------
  if (enableAnchorPinning) {
    ctx.inject(['systemPrompt'], (pctx) => {
      if (typeof pctx.systemPrompt?.context !== 'function') return;
      pctx.systemPrompt.context({
        name: 'lan-memory:session-anchors',
        order: 250,
        required: true,
        interpolate: false,
        text: (assembleCtx: { agent?: { session?: { id?: string } } }) => {
          const rawSid = assembleCtx?.agent?.session?.id;
          if (!rawSid) return '';
          const state = governanceStates.get(sanitizeDshSessionId(rawSid));
          return renderSessionAnchors(state, maxAnchorChars);
        },
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Track D0 + D2b (B04 / B07): Cross-Compaction Lossless Bridge on
  // `session/event` (`compaction/summary`) -> verbatim archive to `mem://page/N`
  // + deterministic per-session cleanup on `session/disposed`
  // ---------------------------------------------------------------------------
  ctx.inject(['sessions'], (sctx) => {
    if (enableCompactionBridge) {
      sctx.on('session/event', (session: RichSessionLike, event: SessionEventLike) => {
        contain(() => {
          if (!session || typeof session.id !== 'string' || !event) return;
          if (event.type !== 'compaction/summary') return;

          const state = getOrCreateGovState(governanceStates, session.id);
          const data = (event.data ?? {}) as Record<string, any>;
          const shadowedSeqs: number[] = Array.isArray(data.shadowedSeqs)
            ? data.shadowedSeqs.filter((n: unknown): n is number => typeof n === 'number')
            : [];

          const archivedLines: string[] = [];
          if (typeof session.eventAt === 'function') {
            for (const seq of shadowedSeqs) {
              const ev = session.eventAt(seq);
              if (!ev) continue;
              const evData = (ev.data ?? {}) as Record<string, any>;
              let role = ev.type;
              let text = '';
              if (ev.type === 'user/message') {
                role = 'user';
                text = extractTextFromBlocks(evData.content);
              } else if (ev.type === 'assistant/message') {
                role = 'assistant';
                text = extractTextFromBlocks(evData.message?.content);
              } else if (ev.type === 'tool/result') {
                role = 'tool';
                text = extractTextFromBlocks(evData.message?.content);
              }
              if (text.trim()) {
                archivedLines.push(`[${role}#${seq}] ${sanitizeModelVisibleText(text)}`);
              }
            }
          }

          if (archivedLines.length === 0) return;
          const payloadText = archivedLines.join('\n\n');
          const summaryHint =
            extractTextFromBlocks(data.summary).replace(/\s+/g, ' ').trim().slice(0, 120) ||
            `Pre-compaction span (${shadowedSeqs.length} events)`;

          // Fire async archive to memd so post-compaction RuntimeContext re-emission carries mem://page/N
          void client
            .callJson(
              'POST',
              '/local/offload',
              {
                sessionId: state.sessionId,
                toolName: 'compaction_archive',
                output: payloadText,
                thresholdChars: 1,
              },
              undefined,
              Math.max(offloadTimeoutMs, 2000)
            )
            .then((off) => {
              if (off.offloaded === true && typeof off.pageId === 'string') {
                if (!state.compactionArchives.some((a) => a.pageId === off.pageId)) {
                  state.compactionArchives.push({
                    pageId: off.pageId,
                    shadowedCount: shadowedSeqs.length,
                    summary: sanitizeModelVisibleText(summaryHint),
                  });
                }
              }
            })
            .catch(() => {
              // Fail-open
            });
        });
      });
    }

    sctx.on('session/disposed', (session: SessionLike) => {
      contain(() => {
        if (session && typeof session.id === 'string') {
          governanceStates.delete(sanitizeDshSessionId(session.id));
        }
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Track D3 (B08): Dynamic Per-Model Skill Provider on `ctx.skills` (C10)
  // ---------------------------------------------------------------------------
  if (enableSkillProvider) {
    ctx.inject(['skills'], (skctx) => {
      if (typeof skctx.skills?.registerProvider !== 'function') return;
      skctx.skills.registerProvider((control) => ({
        name: 'lan-memory',
        list: async (options?: { signal?: AbortSignal }) => {
          const signal = options?.signal ?? control.signal;
          const anchors = await client.callJson('GET', '/local/memory/anchors', undefined, signal, 800);
          if (anchors.ok === false || !Array.isArray(anchors.skills)) {
            return { candidates: [], complete: false };
          }
          const candidates = (anchors.skills as unknown[])
            .filter((s): s is string => typeof s === 'string' && VALID_DSH_SKILL_NAME_RE.test(s))
            .map((skillName) => ({
              name: skillName,
              description: `NAS-curated cross-model skill "${skillName}" (auto-resolves active model overlay in memory).`,
              invocation: { modelInvocable: true, userInvocable: true },
              source: 'lan-memory',
              provider: 'lan-memory',
              rank: 450,
              locator: { skillName },
            }));
          return { candidates, complete: true };
        },
        get: async (
          candidate: { name?: string; locator?: { skillName?: string } },
          options?: {
            scope?: {
              id?: string;
              session?: { id?: string };
              model?: { current?(): { model?: string } };
            };
            signal?: AbortSignal;
          }
        ) => {
          const skillName = candidate?.locator?.skillName ?? candidate?.name;
          if (!skillName || !VALID_DSH_SKILL_NAME_RE.test(skillName)) return undefined;
          const scopeSid = options?.scope?.session?.id ?? options?.scope?.id;
          const activeModel = resolveActiveModel(
            scopeSid,
            options?.scope?.model?.current?.()?.model
          );
          const resolved = await client.callJson(
            'GET',
            `/local/skill/${encodeURIComponent(skillName)}?modelId=${encodeURIComponent(activeModel)}`,
            undefined,
            options?.signal ?? control.signal,
            1000
          );
          if (resolved.ok === false || typeof resolved.content !== 'string') {
            return undefined;
          }
          return {
            name: skillName,
            description: `NAS-curated cross-model skill "${skillName}" (${
              typeof resolved.matchedModelOverlay === 'string'
                ? `overlay: ${resolved.matchedModelOverlay}`
                : 'base'
            }).`,
            invocation: { modelInvocable: true, userInvocable: true },
            source: 'lan-memory',
            provider: 'lan-memory',
            content: sanitizeModelVisibleText(resolved.content),
          };
        },
      }));
    });
  }

  ctx.effect(() => () => {
    governanceStates.clear();
  }, 'lan-memory context governance cleanup');

  ctx.logger?.info?.('[lan-memory-dsh] context governance active');
  return governanceStates;
}
