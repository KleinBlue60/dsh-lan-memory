import type { StoredEventEnvelope } from '@lan-memory/protocol';

/**
 * C13: Zero-cost Step Skeleton Trimmer.
 * Compresses verbose >2KB tool outputs (e.g. npm install logs, full file dumps) into
 * a compact head + error lines + tail skeleton (~90% token reduction) before Teacher LLM.
 */
export function trimToSkeleton(text: string, maxChars = 2048): string {
  if (text.length <= maxChars) return text;
  const lines = text.split(/\r?\n/);
  const head = lines.slice(0, 10).join('\n');
  const errorLines = lines
    .filter((l) =>
      /error|exception|failed|denied|fatal|traceback|exit code|报错|失败/i.test(l)
    )
    .slice(0, 10)
    .join('\n');
  const tail = lines.slice(-6).join('\n');

  const assembled = [
    head,
    ...(errorLines ? ['... [ERROR LINES] ...', errorLines] : []),
    '... [TAIL] ...',
    tail,
    `[skeleton trimmed from ${text.length} chars]`,
  ].join('\n');

  if (assembled.length <= maxChars) {
    return assembled;
  }
  const half = Math.floor((maxChars - 60) / 2);
  return `${assembled.slice(0, half)}\n... [trimmed ${text.length} chars] ...\n${assembled.slice(-half)}`;
}

export interface TrimmedStepView {
  stepId: string;
  kind: string;
  toolName?: string;
  status?: string;
  durationMs: number;
  snippet: string;
  errorMessage?: string;
}

export interface TrimmedEventView {
  hostSeq: number;
  machineId: string;
  sessionId: string;
  eventId: string;
  modelId: string;
  agentType: string;
  tailStatus: string;
  durationMs: number;
  signals: StoredEventEnvelope['event']['signals'];
  steps: TrimmedStepView[];
}

export function trimEventForTeacher(
  env: StoredEventEnvelope,
  maxStepChars = 2048
): TrimmedEventView {
  return {
    hostSeq: env.hostSeq,
    machineId: env.event.machineId,
    sessionId: env.event.sessionId,
    eventId: env.event.eventId,
    modelId: env.event.modelId,
    agentType: env.event.agentType,
    tailStatus: env.event.tailStatus,
    durationMs: env.event.durationMs,
    signals: env.event.signals,
    steps: env.event.steps.map((s) => {
      const rawText =
        s.contentRedacted ??
        (typeof s.outputRedacted === 'string'
          ? s.outputRedacted
          : s.outputRedacted !== undefined
            ? JSON.stringify(s.outputRedacted)
            : typeof s.inputRedacted === 'string'
              ? s.inputRedacted
              : s.inputRedacted !== undefined
                ? JSON.stringify(s.inputRedacted)
                : '');
      return {
        stepId: s.stepId,
        kind: s.kind,
        toolName: s.toolName,
        status: s.status,
        durationMs: s.durationMs,
        snippet: trimToSkeleton(rawText, maxStepChars),
        errorMessage: s.errorMessage
          ? trimToSkeleton(s.errorMessage, 512)
          : undefined,
      };
    }),
  };
}
