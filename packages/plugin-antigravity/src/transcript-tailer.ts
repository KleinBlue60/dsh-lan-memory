import fs from 'node:fs';
import type { EventRecord, StepRecord } from '@lan-memory/protocol';
import {
  generateEventId,
  parseAntigravityTranscriptLines,
} from '@lan-memory/core-kernel';

export interface TranscriptSessionMeta {
  conversationId: string;
  transcriptPath: string;
  modelName: string;
  workspacePath?: string;
}

interface WatchedTranscript {
  meta: TranscriptSessionMeta;
  byteOffset: number;
  eventSeq: number;
  watcher?: fs.FSWatcher;
}

/**
 * C08: Lightweight Antigravity transcript tailer sharing the core-kernel JSONL parser.
 * (Production background tailing lives in `worker-daemon/TranscriptWatcher`; this export
 * remains cleanly maintained for adapter tests and standalone embedding.)
 */
export class AntigravityTranscriptTailer {
  private readonly watched = new Map<string, WatchedTranscript>();

  constructor(
    private readonly onCapturedEvent: (input: {
      sessionId: string;
      eventId: string;
      tailStatus: EventRecord['tailStatus'];
      agentType: string;
      modelId: string;
      capturedBy: string;
      workspacePath?: string;
      durationMs: number;
      signals: EventRecord['signals'];
      steps: StepRecord[];
    }) => void
  ) {}

  private normalizeSessionId(conversationId: string): string {
    const clean = conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    return `ag_${clean || 'session'}`;
  }

  public registerSession(meta: TranscriptSessionMeta): void {
    if (this.watched.has(meta.conversationId)) return;
    const entry: WatchedTranscript = {
      meta: { ...meta },
      byteOffset: 0,
      eventSeq: 0,
    };
    this.watched.set(meta.conversationId, entry);

    if (fs.existsSync(meta.transcriptPath)) {
      this.drainNewLines(meta.conversationId, 'HANDOFF');
      try {
        entry.watcher = fs.watch(meta.transcriptPath, () => {
          this.drainNewLines(meta.conversationId, 'HANDOFF');
        });
      } catch {
        // Fallback: Stop hook will drain any remaining lines
      }
    }
  }

  public drainNewLines(
    conversationId: string,
    tailStatus: EventRecord['tailStatus'],
    stopOverrides?: { userInterrupted?: boolean; hasError?: boolean }
  ): EventRecord['steps'] {
    const entry = this.watched.get(conversationId);
    if (!entry || !fs.existsSync(entry.meta.transcriptPath)) return [];

    const stat = fs.statSync(entry.meta.transcriptPath);
    if (stat.size < entry.byteOffset) {
      entry.byteOffset = 0;
    }
    if (stat.size <= entry.byteOffset) return [];

    const fd = fs.openSync(entry.meta.transcriptPath, 'r');
    const len = stat.size - entry.byteOffset;
    const buf = Buffer.alloc(len);
    try {
      fs.readSync(fd, buf, 0, len, entry.byteOffset);
    } finally {
      fs.closeSync(fd);
    }

    const chunk = buf.toString('utf8');
    const lastNewline = chunk.lastIndexOf('\n');
    if (lastNewline < 0) return [];

    const completeText = chunk.slice(0, lastNewline);
    entry.byteOffset += Buffer.byteLength(completeText + '\n', 'utf8');

    const lines = completeText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const parsed = parseAntigravityTranscriptLines(lines, entry.meta.modelName);
    if (parsed.detectedModel) {
      entry.meta.modelName = parsed.detectedModel;
    }

    const hasError = Boolean(stopOverrides?.hasError) || parsed.hasError;

    if (parsed.steps.length > 0 || tailStatus !== 'HANDOFF') {
      entry.eventSeq += 1;
      const totalDuration = parsed.steps.reduce(
        (acc, s) => acc + s.durationMs,
        0
      );
      this.onCapturedEvent({
        sessionId: this.normalizeSessionId(conversationId),
        eventId: generateEventId(entry.eventSeq),
        tailStatus,
        agentType: 'antigravity',
        modelId: entry.meta.modelName,
        capturedBy: 'plugin-antigravity',
        workspacePath: entry.meta.workspacePath,
        durationMs: totalDuration,
        signals: {
          hasError,
          retryCount: parsed.retryCount,
          userInterrupted: Boolean(stopOverrides?.userInterrupted),
          userCorrected: parsed.userCorrected,
        },
        steps: parsed.steps,
      });
    }

    return parsed.steps;
  }

  public stopSession(
    conversationId: string,
    terminationReason?: string,
    error?: string
  ): void {
    const userInterrupted = terminationReason === 'USER_CANCELED';
    const hasError = Boolean(error) || terminationReason === 'ERROR';
    const tailStatus: EventRecord['tailStatus'] =
      userInterrupted || hasError ? 'ABORTED' : 'DONE';
    this.drainNewLines(conversationId, tailStatus, {
      userInterrupted,
      hasError,
    });
    const entry = this.watched.get(conversationId);
    if (entry?.watcher) {
      entry.watcher.close();
    }
    this.watched.delete(conversationId);
  }

  public stopAll(): void {
    for (const id of [...this.watched.keys()]) {
      const entry = this.watched.get(id);
      if (entry?.watcher) entry.watcher.close();
      this.watched.delete(id);
    }
  }
}
