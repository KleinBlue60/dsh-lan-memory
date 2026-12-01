import fs from 'node:fs';
import type { EventRecord, StepRecord } from '@lan-memory/protocol';
import {
  generateEventId,
  parseAntigravityTranscriptLines,
} from '@lan-memory/core-kernel';
import type { PersistedWatcherCursor } from './outbox.js';

interface WatchedFile {
  sessionId: string;
  transcriptPath: string;
  modelId: string;
  workspacePath?: string;
  byteOffset: number;
  eventSeq: number;
  lastActivityAt: number;
  watcher?: fs.FSWatcher;
}

export interface WatcherCursorStore {
  getWatcherCursor(sessionId: string): PersistedWatcherCursor | null;
  saveWatcherCursor(cursor: Omit<PersistedWatcherCursor, 'updatedAt'>): void;
  deleteWatcherCursor(sessionId: string): void;
}

export interface TranscriptWatcherOptions {
  cursorStore?: WatcherCursorStore;
  onModelDetected?: (sessionId: string, modelId: string) => void;
}

/**
 * C08: Background incremental transcript.jsonl tailer embedded in memd.
 * - Parses real Antigravity JSONL lines (USER_INPUT, PLANNER_RESPONSE, GENERIC, SYSTEM_MESSAGE)
 *   as well as legacy synthetic JSONL lines.
 * - Persists byteOffset & eventSeq in SQLite (`watcher_cursors`) across restarts.
 * - Handles lazy file creation (PreInvocation attach) and file truncation (stat.size < byteOffset).
 * - Preserves watcher & cursor across multi-turn `Stop` hooks so Turn 2/3/... keep capturing.
 */
export class TranscriptWatcher {
  private readonly watched = new Map<string, WatchedFile>();

  constructor(
    private readonly onCapturedEvent: (input: {
      sessionId: string;
      eventId?: string;
      tailStatus: EventRecord['tailStatus'];
      agentType: string;
      modelId: string;
      capturedBy: string;
      workspacePath?: string;
      durationMs: number;
      signals: EventRecord['signals'];
      steps: StepRecord[];
    }) => void,
    private readonly opts: TranscriptWatcherOptions = {}
  ) {}

  public getDetectedModel(sessionId: string): string | undefined {
    const entry = this.watched.get(sessionId);
    if (entry && entry.modelId && entry.modelId.toLowerCase() !== 'auto') {
      return entry.modelId;
    }
    const persisted = this.opts.cursorStore?.getWatcherCursor(sessionId);
    if (persisted?.modelId && persisted.modelId.toLowerCase() !== 'auto') {
      return persisted.modelId;
    }
    return undefined;
  }

  private persistEntry(entry: WatchedFile): void {
    try {
      this.opts.cursorStore?.saveWatcherCursor({
        sessionId: entry.sessionId,
        transcriptPath: entry.transcriptPath,
        byteOffset: entry.byteOffset,
        eventSeq: entry.eventSeq,
        modelId: entry.modelId,
        workspacePath: entry.workspacePath,
      });
    } catch {
      // Never throw on cursor persistence
    }
  }

  private attachFsWatcherIfReady(entry: WatchedFile): void {
    if (entry.watcher || !fs.existsSync(entry.transcriptPath)) return;
    try {
      entry.watcher = fs.watch(entry.transcriptPath, () => {
        this.drain(entry.sessionId, 'HANDOFF');
      });
      entry.watcher.on('error', () => {
        try {
          entry.watcher?.close();
        } catch {
          // ignore
        }
        entry.watcher = undefined;
      });
    } catch {
      // Fallback: Stop/PreInvocation hooks will drain remaining lines
    }
  }

  public watchSession(opts: {
    sessionId: string;
    transcriptPath: string;
    modelId: string;
    workspacePath?: string;
  }): void {
    const existing = this.watched.get(opts.sessionId);
    if (existing) {
      existing.lastActivityAt = Date.now();
      if (opts.transcriptPath && opts.transcriptPath !== existing.transcriptPath) {
        if (existing.watcher) {
          existing.watcher.close();
          existing.watcher = undefined;
        }
        existing.transcriptPath = opts.transcriptPath;
        existing.byteOffset = 0;
      }
      if (
        opts.modelId &&
        opts.modelId.toLowerCase() !== 'auto' &&
        existing.modelId.toLowerCase() === 'auto'
      ) {
        existing.modelId = opts.modelId;
      }
      if (opts.workspacePath && !existing.workspacePath) {
        existing.workspacePath = opts.workspacePath;
      }
      if (fs.existsSync(existing.transcriptPath)) {
        this.drain(existing.sessionId, 'HANDOFF');
        this.attachFsWatcherIfReady(existing);
      }
      return;
    }

    const persisted = this.opts.cursorStore?.getWatcherCursor(opts.sessionId);
    const sameFile =
      persisted && persisted.transcriptPath === opts.transcriptPath;
    const resolvedModel =
      sameFile && persisted.modelId && persisted.modelId.toLowerCase() !== 'auto'
        ? persisted.modelId
        : opts.modelId || 'auto';

    const entry: WatchedFile = {
      sessionId: opts.sessionId,
      transcriptPath: opts.transcriptPath,
      modelId: resolvedModel,
      workspacePath: opts.workspacePath ?? persisted?.workspacePath,
      byteOffset: sameFile ? persisted.byteOffset : 0,
      eventSeq: sameFile ? persisted.eventSeq : 0,
      lastActivityAt: Date.now(),
    };
    this.watched.set(opts.sessionId, entry);
    this.persistEntry(entry);

    if (fs.existsSync(opts.transcriptPath)) {
      this.drain(opts.sessionId, 'HANDOFF');
      this.attachFsWatcherIfReady(entry);
    }
  }

  /**
   * Ensures a watcher is attached if `transcript.jsonl` was created lazily after SessionStart.
   */
  public ensureWatching(opts: {
    sessionId: string;
    transcriptPath?: string;
    modelId?: string;
    workspacePath?: string;
  }): void {
    const existing = this.watched.get(opts.sessionId);
    if (existing) {
      existing.lastActivityAt = Date.now();
      if (opts.transcriptPath) {
        this.watchSession({
          sessionId: opts.sessionId,
          transcriptPath: opts.transcriptPath,
          modelId: opts.modelId ?? existing.modelId,
          workspacePath: opts.workspacePath ?? existing.workspacePath,
        });
      } else if (fs.existsSync(existing.transcriptPath)) {
        this.drain(existing.sessionId, 'HANDOFF');
        this.attachFsWatcherIfReady(existing);
      }
      return;
    }

    if (opts.transcriptPath) {
      this.watchSession({
        sessionId: opts.sessionId,
        transcriptPath: opts.transcriptPath,
        modelId: opts.modelId ?? 'auto',
        workspacePath: opts.workspacePath,
      });
    }
  }

  public drain(
    sessionId: string,
    tailStatus: EventRecord['tailStatus'],
    stopOverrides?: { userInterrupted?: boolean; hasError?: boolean }
  ): StepRecord[] {
    const entry = this.watched.get(sessionId);
    if (!entry) return [];
    entry.lastActivityAt = Date.now();

    if (!fs.existsSync(entry.transcriptPath)) {
      if (
        tailStatus !== 'HANDOFF' &&
        (stopOverrides?.userInterrupted || stopOverrides?.hasError)
      ) {
        entry.eventSeq += 1;
        this.persistEntry(entry);
        this.onCapturedEvent({
          sessionId: entry.sessionId,
          eventId: generateEventId(entry.eventSeq),
          tailStatus,
          agentType: 'antigravity',
          modelId: entry.modelId,
          capturedBy: 'plugin-antigravity',
          workspacePath: entry.workspacePath,
          durationMs: 0,
          signals: {
            hasError: Boolean(stopOverrides.hasError),
            retryCount: 0,
            userInterrupted: Boolean(stopOverrides.userInterrupted),
            userCorrected: false,
          },
          steps: [],
        });
      }
      return [];
    }

    const stat = fs.statSync(entry.transcriptPath);
    // Handle file truncation / rotation safely
    if (stat.size < entry.byteOffset) {
      entry.byteOffset = 0;
    }

    if (stat.size <= entry.byteOffset) {
      if (
        tailStatus !== 'HANDOFF' &&
        (stopOverrides?.userInterrupted || stopOverrides?.hasError)
      ) {
        entry.eventSeq += 1;
        this.persistEntry(entry);
        this.onCapturedEvent({
          sessionId: entry.sessionId,
          eventId: generateEventId(entry.eventSeq),
          tailStatus,
          agentType: 'antigravity',
          modelId: entry.modelId,
          capturedBy: 'plugin-antigravity',
          workspacePath: entry.workspacePath,
          durationMs: 0,
          signals: {
            hasError: Boolean(stopOverrides.hasError),
            retryCount: 0,
            userInterrupted: Boolean(stopOverrides.userInterrupted),
            userCorrected: false,
          },
          steps: [],
        });
      }
      return [];
    }

    const fd = fs.openSync(entry.transcriptPath, 'r');
    const len = stat.size - entry.byteOffset;
    const buf = Buffer.alloc(len);
    try {
      fs.readSync(fd, buf, 0, len, entry.byteOffset);
    } finally {
      fs.closeSync(fd);
    }

    // Find exact byte offset of last '\n' (0x0a) directly on Buffer so split multi-byte UTF-8 chars never drift byteOffset
    const lastNewlineByte = buf.lastIndexOf(0x0a);
    let completeText: string;
    let consumedBytes: number;
    if (lastNewlineByte >= 0) {
      completeText = buf
        .subarray(0, lastNewlineByte)
        .toString('utf8')
        .replace(/^\uFEFF/, '');
      consumedBytes = lastNewlineByte + 1;
    } else if (tailStatus !== 'HANDOFF') {
      // On turn Stop, try parsing a final trailing line without newline if valid JSON
      const trimmedTail = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
      if (!trimmedTail) return [];
      try {
        JSON.parse(trimmedTail);
        completeText = trimmedTail;
        consumedBytes = len;
      } catch {
        return [];
      }
    } else {
      return [];
    }

    entry.byteOffset += consumedBytes;

    const lines = completeText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const parsed = parseAntigravityTranscriptLines(lines, entry.modelId);
    if (parsed.detectedModel) {
      entry.modelId = parsed.detectedModel;
      this.opts.onModelDetected?.(entry.sessionId, parsed.detectedModel);
    }

    const hasError = Boolean(stopOverrides?.hasError) || parsed.hasError;

    if (
      parsed.steps.length > 0 ||
      (tailStatus !== 'HANDOFF' &&
        (stopOverrides?.userInterrupted || stopOverrides?.hasError))
    ) {
      entry.eventSeq += 1;
      const totalDuration = parsed.steps.reduce(
        (acc, s) => acc + s.durationMs,
        0
      );
      this.persistEntry(entry);
      this.onCapturedEvent({
        sessionId: entry.sessionId,
        eventId: generateEventId(entry.eventSeq),
        tailStatus,
        agentType: 'antigravity',
        modelId: entry.modelId,
        capturedBy: 'plugin-antigravity',
        workspacePath: entry.workspacePath,
        durationMs: totalDuration,
        signals: {
          hasError,
          retryCount: parsed.retryCount,
          userInterrupted: Boolean(stopOverrides?.userInterrupted),
          userCorrected: parsed.userCorrected,
        },
        steps: parsed.steps,
      });
    } else {
      this.persistEntry(entry);
    }

    return parsed.steps;
  }

  /**
   * Drains final lines for a completed Antigravity turn WITHOUT discarding watcher/cursor,
   * so multi-turn conversations continue capturing Turn 2, Turn 3, ... seamlessly.
   */
  public markTurnStopped(
    sessionId: string,
    terminationReason?: string,
    error?: string
  ): void {
    const userInterrupted = terminationReason === 'USER_CANCELED';
    const hasError = Boolean(error) || terminationReason === 'ERROR';
    const tailStatus: EventRecord['tailStatus'] =
      userInterrupted || hasError ? 'ABORTED' : 'DONE';
    this.drain(sessionId, tailStatus, { userInterrupted, hasError });
  }

  /**
   * Fully tears down watcher for a session (used on explicit disposal or idle eviction).
   */
  public stopSession(
    sessionId: string,
    terminationReason?: string,
    error?: string
  ): void {
    this.markTurnStopped(sessionId, terminationReason, error);
    const entry = this.watched.get(sessionId);
    if (entry?.watcher) {
      entry.watcher.close();
    }
    this.watched.delete(sessionId);
  }

  /** Evicts long-idle watchers from memory (cursors remain persisted in SQLite). */
  public evictIdleWatchers(maxIdleMs: number, nowMs = Date.now()): number {
    let evicted = 0;
    for (const [id, entry] of [...this.watched.entries()]) {
      if (nowMs - entry.lastActivityAt > maxIdleMs) {
        if (entry.watcher) entry.watcher.close();
        this.watched.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  public stopAll(): void {
    for (const id of [...this.watched.keys()]) {
      const entry = this.watched.get(id);
      if (entry?.watcher) entry.watcher.close();
      this.watched.delete(id);
    }
  }
}
