import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DeciderService,
  PagingSnapshotRecord,
} from '@lan-memory/protocol';
import { sanitizeIdSegment } from '@lan-memory/protocol';
import {
  assertContainedPath,
  atomicWriteFileSync,
} from '@lan-memory/core-kernel';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<Record<string, unknown>> | null;
  name?: string;
  [key: string]: unknown;
}

export interface StoredPageMeta {
  pageId: string;
  sessionId: string;
  summary: string;
  filePath: string;
  charLength: number;
  createdAt: string;
  sourceStepIds?: string[];
}

export interface CompactionOptions {
  /** High-water mark in characters before folding an epoch block (C11) */
  highWaterChars?: number;
  /** Number of most recent non-system messages to keep unfolded */
  keepRecentMessages?: number;
  /** Threshold for hybrid prefetch score (0..1) */
  prefetchThreshold?: number;
  /** Max pages prefetched into ephemeral bottom slot per turn */
  maxPrefetchPages?: number;
}

export interface AntigravityPrefetchBudget {
  maxInjectionsPerSession: number;
  maxTotalCharsPerSession: number;
}

interface PersistedSessionPages {
  counter: number;
  pages: StoredPageMeta[];
}

interface PersistedAntigravityState {
  keys: string[];
  usedCount: number;
  usedChars: number;
}

export function extractChatMessageText(
  content: ChatMessage['content'] | undefined
): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') parts.push(part.text);
        else if (typeof part.content === 'string') parts.push(part.content);
      }
    }
    return parts.join('\n');
  }
  return '';
}

/**
 * E07 & C02 & C09 & C11:
 * Context Engineering Virtual Memory Pager & Hybrid Prefetch Engine.
 * - Saves every large output / folded epoch to local external page files (mem://page/N)
 *   AND persists session page index + C09 Antigravity prefetch state to disk across restarts.
 * - Preserves KV-Cache Prefix by keeping top system messages stable, folding ONLY in epoch blocks
 *   at high-water mark, and placing hybrid-prefetched pages in a bottom ephemeral slot.
 * - Tracks Antigravity PreInvocation deduplication & per-session injection budget (C09).
 */
export class ContextPager {
  private readonly sessionCounters = new Map<string, number>();
  private readonly sessionPages = new Map<string, StoredPageMeta[]>();
  private readonly antigravityInjectedKeys = new Map<string, Set<string>>();
  private readonly antigravityInjectedChars = new Map<string, number>();
  private readonly antigravityInjectedCount = new Map<string, number>();

  constructor(
    private readonly pagesDir: string,
    private readonly machineId: string,
    private readonly onSnapshot?: (snap: PagingSnapshotRecord) => void
  ) {
    fs.mkdirSync(this.pagesDir, { recursive: true });
  }

  private safeDirSegment(id: string): string {
    return sanitizeIdSegment(id, 'sess', 64);
  }

  private sessionIndexPath(sessionId: string): string {
    const seg = this.safeDirSegment(sessionId);
    return assertContainedPath(this.pagesDir, `${seg}/index.json`);
  }

  private antigravityBudgetPath(conversationId: string): string {
    const seg = this.safeDirSegment(conversationId);
    return assertContainedPath(
      this.pagesDir,
      `_antigravity_prefetch/${seg}.json`
    );
  }

  private ensureSessionLoaded(sessionId: string): void {
    const idxPath = this.sessionIndexPath(sessionId);
    if (!fs.existsSync(idxPath)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(idxPath, 'utf8')
      ) as PersistedSessionPages;
      if (typeof parsed.counter === 'number' && Array.isArray(parsed.pages)) {
        const memCount = this.sessionPages.get(sessionId)?.length ?? 0;
        if (parsed.pages.length >= memCount) {
          this.sessionCounters.set(sessionId, parsed.counter);
          this.sessionPages.set(sessionId, parsed.pages);
        }
      }
    } catch {
      // Ignore corrupted index file
    }
  }

  private persistSessionIndex(sessionId: string): void {
    const payload: PersistedSessionPages = {
      counter: this.sessionCounters.get(sessionId) ?? 0,
      pages: this.sessionPages.get(sessionId) ?? [],
    };
    atomicWriteFileSync(
      this.sessionIndexPath(sessionId),
      JSON.stringify(payload, null, 2)
    );
  }

  private loadAntigravityState(conversationId: string): void {
    if (this.antigravityInjectedKeys.has(conversationId)) return;
    const filePath = this.antigravityBudgetPath(conversationId);
    if (!fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(filePath, 'utf8')
      ) as PersistedAntigravityState;
      this.antigravityInjectedKeys.set(
        conversationId,
        new Set(Array.isArray(parsed.keys) ? parsed.keys : [])
      );
      this.antigravityInjectedCount.set(
        conversationId,
        Number(parsed.usedCount ?? 0)
      );
      this.antigravityInjectedChars.set(
        conversationId,
        Number(parsed.usedChars ?? 0)
      );
    } catch {
      // Ignore corrupted budget file
    }
  }

  private persistAntigravityState(conversationId: string): void {
    const payload: PersistedAntigravityState = {
      keys: [...(this.antigravityInjectedKeys.get(conversationId) ?? [])],
      usedCount: this.antigravityInjectedCount.get(conversationId) ?? 0,
      usedChars: this.antigravityInjectedChars.get(conversationId) ?? 0,
    };
    atomicWriteFileSync(
      this.antigravityBudgetPath(conversationId),
      JSON.stringify(payload, null, 2)
    );
  }

  public savePage(
    sessionId: string,
    content: string,
    summary: string,
    opts?: { eventId?: string; sourceStepIds?: string[] }
  ): StoredPageMeta {
    this.ensureSessionLoaded(sessionId);
    const nextNum = (this.sessionCounters.get(sessionId) ?? 0) + 1;
    this.sessionCounters.set(sessionId, nextNum);
    const pageId = `mem://page/${nextNum}`;
    const seg = this.safeDirSegment(sessionId);
    const rel = `${seg}/page_${String(nextNum).padStart(3, '0')}.txt`;
    const abs = assertContainedPath(this.pagesDir, rel);
    atomicWriteFileSync(abs, content);

    const meta: StoredPageMeta = {
      pageId,
      sessionId,
      summary,
      filePath: abs,
      charLength: content.length,
      createdAt: new Date().toISOString(),
      sourceStepIds: opts?.sourceStepIds,
    };
    const list = this.sessionPages.get(sessionId) ?? [];
    list.push(meta);
    this.sessionPages.set(sessionId, list);
    this.persistSessionIndex(sessionId);

    this.onSnapshot?.({
      idempotencyKey: `snap_fold_${seg}_${nextNum}_${crypto.randomBytes(3).toString('hex')}`,
      machineId: this.machineId,
      sessionId,
      eventId: opts?.eventId,
      timestamp: meta.createdAt,
      kind: 'fold',
      pageId,
      summary,
      sourceStepIds: opts?.sourceStepIds,
      tokenEstimate: Math.ceil(content.length / 3.5),
    });

    return meta;
  }

  public listPages(sessionId: string): StoredPageMeta[] {
    this.ensureSessionLoaded(sessionId);
    return this.sessionPages.get(sessionId) ?? [];
  }

  public readPage(
    sessionId: string,
    pageId: string,
    eventId?: string
  ): { meta: StoredPageMeta; content: string } | null {
    this.ensureSessionLoaded(sessionId);
    const list = this.sessionPages.get(sessionId) ?? [];
    const meta = list.find((p) => p.pageId === pageId);
    if (!meta || !fs.existsSync(meta.filePath)) return null;
    const content = fs.readFileSync(meta.filePath, 'utf8');

    const seg = this.safeDirSegment(sessionId);
    this.onSnapshot?.({
      idempotencyKey: `snap_recall_${seg}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      machineId: this.machineId,
      sessionId,
      eventId,
      timestamp: new Date().toISOString(),
      kind: 'recall',
      pageId,
      summary: meta.summary,
      hit: true,
      tokenEstimate: Math.ceil(content.length / 3.5),
    });

    return { meta, content };
  }

  /**
   * MCP Proxy large output offloader (>4KB default):
   * Writes full tool output to an external page and returns a compact skeleton + mem://page/N pointer.
   */
  public offloadLargeOutput(
    sessionId: string,
    toolName: string,
    output: string,
    thresholdChars = 4096,
    eventId?: string
  ): { offloaded: boolean; pageId?: string; text: string } {
    if (output.length <= thresholdChars) {
      return { offloaded: false, text: output };
    }
    const lines = output.split(/\r?\n/);
    const head = lines.slice(0, 12).join('\n');
    const errorLines = lines
      .filter((l) => /error|exception|failed|denied|fatal|报错|失败/i.test(l))
      .slice(0, 8)
      .join('\n');
    const tail = lines.slice(-8).join('\n');
    const summary = `工具 ${toolName} 完整输出 (${output.length} 字符, ${lines.length} 行)${
      errorLines ? ' [含错误行]' : ''
    }`;
    const meta = this.savePage(sessionId, output, summary, { eventId });
    const preview = [
      `[超长输出已自动落盘至外部记忆页 | 引用: ${meta.pageId} | 摘要: ${summary}]`,
      '--- 头部预览 ---',
      head,
      ...(errorLines ? ['--- 关键报错行 ---', errorLines] : []),
      '--- 尾部预览 ---',
      tail,
      `[如需完整内容，请调用 memory_read_page("${meta.pageId}")]`,
    ].join('\n');
    return { offloaded: true, pageId: meta.pageId, text: preview };
  }

  /**
   * C11: KV-Cache-Friendly Sandwich Layout + Epoch Compaction + Hybrid Prefetch.
   * - Below highWaterChars: historical prefix is NOT mutated (100% KV cache hit!).
   * - Above highWaterChars: folds an entire oldest epoch into one external memory stub.
   * - Hybrid Prefetch via ctx.decider places matched pages in a bottom ephemeral slot right before user prompt.
   */
  public async buildContextWindow(
    sessionId: string,
    messages: ChatMessage[],
    decider: DeciderService,
    options: CompactionOptions = {}
  ): Promise<{
    messages: ChatMessage[];
    foldedPageId?: string;
    prefetchedPageIds: string[];
  }> {
    const highWater = options.highWaterChars ?? 16_000;
    const keepRecent = options.keepRecentMessages ?? 6;
    const prefetchThreshold = options.prefetchThreshold ?? 0.55;
    const maxPrefetch = options.maxPrefetchPages ?? 2;

    // Separate stable top system messages from conversation body
    const topSystem: ChatMessage[] = [];
    const body: ChatMessage[] = [];
    let inTopSystem = true;
    for (const msg of messages) {
      if (inTopSystem && msg.role === 'system') {
        topSystem.push(msg);
      } else {
        inTopSystem = false;
        body.push(msg);
      }
    }

    const totalBodyChars = body.reduce(
      (acc, m) => acc + extractChatMessageText(m.content).length,
      0
    );
    let workingBody = [...body];
    let foldedPageId: string | undefined;

    // Epoch compaction ONLY when crossing high-water mark (preserves KV cache on normal turns!)
    if (totalBodyChars > highWater && workingBody.length > keepRecent + 1) {
      const foldCount = workingBody.length - keepRecent;
      const epochSlice = workingBody.slice(0, foldCount);
      const recentSlice = workingBody.slice(foldCount);
      const serializedEpoch = epochSlice
        .map((m) => `[${m.role}] ${extractChatMessageText(m.content)}`)
        .join('\n\n');
      const briefTopics = epochSlice
        .map((m) =>
          extractChatMessageText(m.content).replace(/\s+/g, ' ').slice(0, 60)
        )
        .filter(Boolean)
        .slice(0, 3)
        .join(' ; ');
      const summary = `历史轮次折叠 (${epochSlice.length} 条消息): ${briefTopics}`;
      const meta = this.savePage(sessionId, serializedEpoch, summary);
      foldedPageId = meta.pageId;
      workingBody = [
        {
          role: 'assistant',
          content: `[外部记忆已分页归档 | 摘要: ${meta.summary} | 引用: ${meta.pageId} | 如需细节请调用 memory_read_page]`,
        },
        ...recentSlice,
      ];
    }

    // Hybrid Prefetch (System-1 decider): check archived pages against latest user message
    const prefetchedPageIds: string[] = [];
    const ephemeralMessages: ChatMessage[] = [];
    const latestUser = [...workingBody]
      .reverse()
      .find((m) => m.role === 'user');
    const latestUserText = latestUser
      ? extractChatMessageText(latestUser.content)
      : '';
    const archivedPages = this.listPages(sessionId);

    if (latestUserText && archivedPages.length > 0) {
      const scored: Array<{ meta: StoredPageMeta; prob: number }> = [];
      for (const page of archivedPages) {
        const res = await decider.noul(
          `历史页 ${page.pageId} 摘要: ${page.summary}`,
          `与当前问题「${latestUserText}」高度相关需要预取`,
          prefetchThreshold
        );
        if (res.truthy) {
          scored.push({ meta: page, prob: res.probability });
        }
      }
      scored.sort((a, b) => b.prob - a.prob);
      const seg = this.safeDirSegment(sessionId);
      for (const item of scored.slice(0, maxPrefetch)) {
        if (!fs.existsSync(item.meta.filePath)) continue;
        const pageBody = fs.readFileSync(item.meta.filePath, 'utf8').slice(0, 2000);
        prefetchedPageIds.push(item.meta.pageId);
        ephemeralMessages.push({
          role: 'system',
          content: `[临时预取外部记忆 ${item.meta.pageId} (本轮有效)]\n${pageBody}`,
        });
        this.onSnapshot?.({
          idempotencyKey: `snap_pre_${seg}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          machineId: this.machineId,
          sessionId,
          timestamp: new Date().toISOString(),
          kind: 'prefetch',
          pageId: item.meta.pageId,
          summary: item.meta.summary,
          score: item.prob,
          hit: true,
        });
      }
    }

    // Sandwich placement: ephemeral prefetched pages go right BEFORE the final user turn
    // so topSystem + historical workingBody prefix stays 100% KV-cache friendly!
    let finalBody = workingBody;
    if (ephemeralMessages.length > 0 && workingBody.length > 0) {
      const lastIdx = workingBody.length - 1;
      finalBody = [
        ...workingBody.slice(0, lastIdx),
        ...ephemeralMessages,
        workingBody[lastIdx],
      ];
    }

    return {
      messages: [...topSystem, ...finalBody],
      foldedPageId,
      prefetchedPageIds,
    };
  }

  /**
   * C09: Antigravity PreInvocation deduplicated + quota-capped injection guard.
   * Persists per-conversation state to disk so restarts never reset C09 session budgets.
   */
  public filterAntigravityPrefetch(
    conversationId: string,
    candidates: Array<{ key: string; text: string }>,
    budget: AntigravityPrefetchBudget = {
      maxInjectionsPerSession: 3,
      maxTotalCharsPerSession: 4500,
    }
  ): Array<{ key: string; text: string }> {
    this.loadAntigravityState(conversationId);
    const seen =
      this.antigravityInjectedKeys.get(conversationId) ?? new Set<string>();
    this.antigravityInjectedKeys.set(conversationId, seen);

    let usedCount = this.antigravityInjectedCount.get(conversationId) ?? 0;
    let usedChars = this.antigravityInjectedChars.get(conversationId) ?? 0;
    const accepted: Array<{ key: string; text: string }> = [];

    for (const c of candidates) {
      if (usedCount >= budget.maxInjectionsPerSession) break;
      if (seen.has(c.key)) continue;
      if (usedChars + c.text.length > budget.maxTotalCharsPerSession) continue;
      seen.add(c.key);
      usedCount += 1;
      usedChars += c.text.length;
      accepted.push(c);
    }

    this.antigravityInjectedCount.set(conversationId, usedCount);
    this.antigravityInjectedChars.set(conversationId, usedChars);
    if (accepted.length > 0) {
      this.persistAntigravityState(conversationId);
    }
    return accepted;
  }
}
