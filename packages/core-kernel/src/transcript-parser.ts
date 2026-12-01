import type { StepRecord } from '@lan-memory/protocol';
import { generateStepId } from './short-id.js';

export interface ParsedTranscriptBatch {
  steps: StepRecord[];
  hasError: boolean;
  retryCount: number;
  userCorrected: boolean;
  detectedModel?: string;
}

const USER_CORRECTION_REGEX =
  /不对|错了|重新来|撤回|别这样|不要这么|搞错了|不是这样|换个方案|wrong|mistake|undo|do not do that|don't do that|instead|revert/i;

const GENERIC_ERROR_PATTERNS = [
  /Command exited with (?:code|status)\s+(-?[1-9]\d*)/i,
  /Exit(?:ed)? with (?:code|status)\s+(-?[1-9]\d*)/i,
  /\bexit (?:code|status)[:=\s]+(-?[1-9]\d*)/i,
  /Traceback \(most recent call last\)/i,
  /\b(?:EACCES|ENOENT|ECONNREFUSED|ETIMEDOUT|Permission denied)\b/i,
  /(?:^|\n)\s*(?:fatal|error|exception|syntaxerror|typeerror|referenceerror):/i,
  /Command failed/i,
];

const EXPLICIT_ZERO_EXIT_REGEX =
  /(?:^|\r?\n)\s*(?:Command exited with (?:code|status)|Exit(?:ed)? with (?:code|status))\s+0(?:\.|\b)/i;

function extractTextContent(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    const parts: string[] = [];
    for (const item of val) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.text === 'string') parts.push(rec.text);
        else if (typeof rec.content === 'string') parts.push(rec.content);
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function detectGenericError(
  obj: Record<string, unknown>,
  contentText: string
): string | undefined {
  if (obj.error) {
    return typeof obj.error === 'string'
      ? obj.error
      : JSON.stringify(obj.error).slice(0, 400);
  }
  const hasExplicitExitCode =
    obj.exitCode !== undefined || obj.exit_code !== undefined;
  const exitCode = Number(obj.exitCode ?? obj.exit_code ?? 0);
  if (hasExplicitExitCode && Number.isFinite(exitCode)) {
    if (exitCode !== 0) {
      return `Command exited with code ${exitCode}`;
    }
    // Explicit exitCode === 0: command succeeded; do not false-positive on source/log words in stdout.
    return undefined;
  }
  const status = String(obj.status ?? '').toUpperCase();
  if (status === 'ERROR' || status === 'FAILED' || status === 'FAILURE') {
    return contentText.slice(0, 300) || `Step status ${status}`;
  }
  // If command output explicitly reports exit code 0, avoid false positives on stdout containing words like "error:" or "ENOENT"
  if (EXPLICIT_ZERO_EXIT_REGEX.test(contentText)) {
    return undefined;
  }
  for (const re of GENERIC_ERROR_PATTERNS) {
    const m = re.exec(contentText);
    if (m) {
      const matchedLine =
        contentText
          .split(/\r?\n/)
          .find((line) => re.test(line))
          ?.trim() ?? m[0];
      return matchedLine.slice(0, 300);
    }
  }
  return undefined;
}

/**
 * Parses lines from an Antigravity `transcript.jsonl` file into normalized StepRecords.
 * Supports real Antigravity schemas (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`, `SYSTEM_MESSAGE`)
 * as well as legacy/synthetic lowercase line schemas (`thinking`, `tool_call`, `tool_result`, etc.).
 */
export function parseAntigravityTranscriptLines(
  lines: string[],
  defaultModelId: string
): ParsedTranscriptBatch {
  const steps: StepRecord[] = [];
  let hasError = false;
  let retryCount = 0;
  let userCorrected = false;
  let detectedModel: string | undefined;
  let activeModel = defaultModelId;
  let lastToolName: string | undefined;

  const pushStep = (step: Omit<StepRecord, 'stepId'>): void => {
    steps.push({
      stepId: generateStepId(steps.length + 1),
      ...step,
    });
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const rawType = String(obj.type ?? obj.kind ?? obj.role ?? '');
    const upperType = rawType.toUpperCase();
    const startedAt = String(
      obj.timestamp ?? obj.createdAt ?? new Date().toISOString()
    );
    const durationMs = Number(obj.durationMs ?? obj.duration_ms ?? 0) || 0;

    // 1. Real Antigravity USER_INPUT
    if (upperType === 'USER_INPUT') {
      let text = extractTextContent(obj.content ?? obj.text);
      if (Array.isArray(obj.media) && obj.media.length > 0) {
        const mediaNote = `[media attachments: ${obj.media.length}]`;
        text = text ? `${text}\n${mediaNote}` : mediaNote;
      }
      if (text) {
        if (USER_CORRECTION_REGEX.test(text)) {
          userCorrected = true;
        }
        pushStep({
          kind: 'user_input',
          startedAt,
          durationMs,
          status: 'ok',
          contentRedacted: text,
        });
      }
      continue;
    }

    // 2. Real Antigravity PLANNER_RESPONSE
    if (upperType === 'PLANNER_RESPONSE') {
      const modelField =
        typeof obj.model === 'string' && obj.model.trim()
          ? obj.model.trim()
          : typeof obj.modelId === 'string' && obj.modelId.trim()
            ? obj.modelId.trim()
            : undefined;
      if (modelField && modelField.toLowerCase() !== 'auto') {
        detectedModel = modelField;
        activeModel = modelField;
      }

      const thinkingText = extractTextContent(
        obj.thinking ?? obj.reasoning ?? obj.thought
      );
      if (thinkingText) {
        pushStep({
          kind: 'thinking',
          startedAt,
          durationMs: Math.round(durationMs * 0.4),
          modelId: activeModel,
          status: 'ok',
          contentRedacted: thinkingText,
        });
      }

      const rawToolCalls = Array.isArray(obj.tool_calls)
        ? obj.tool_calls
        : Array.isArray(obj.toolCalls)
          ? obj.toolCalls
          : [];
      for (const rawTc of rawToolCalls) {
        if (!rawTc || typeof rawTc !== 'object') continue;
        const tc = rawTc as Record<string, unknown>;
        const fn =
          tc.function && typeof tc.function === 'object'
            ? (tc.function as Record<string, unknown>)
            : undefined;
        const toolName = String(
          tc.name ?? tc.toolName ?? fn?.name ?? 'unknown_tool'
        );
        lastToolName = toolName;
        const args = tc.arguments ?? tc.args ?? tc.input ?? fn?.arguments;
        pushStep({
          kind: 'tool_call',
          startedAt,
          durationMs: 0,
          modelId: activeModel,
          toolName,
          status: 'ok',
          inputRedacted: args,
        });
      }

      const responseText = extractTextContent(
        obj.response ?? obj.content ?? obj.text
      );
      if (responseText) {
        pushStep({
          kind: 'assistant_text',
          startedAt,
          durationMs,
          modelId: activeModel,
          status: 'ok',
          contentRedacted: responseText,
        });
      }
      continue;
    }

    // 3. Real Antigravity GENERIC (tool/command results; status often stays "DONE" on exit code 1!)
    if (upperType === 'GENERIC') {
      const contentText = extractTextContent(
        obj.content ?? obj.output ?? obj.result ?? obj.text
      );
      const errText = detectGenericError(obj, contentText);
      if (errText) {
        hasError = true;
        retryCount += 1;
      }
      const toolName =
        typeof obj.toolName === 'string' && obj.toolName
          ? obj.toolName
          : typeof obj.tool === 'string' && obj.tool
            ? obj.tool
            : typeof obj.name === 'string' && obj.name
              ? obj.name
              : lastToolName;
      pushStep({
        kind: 'tool_result',
        startedAt,
        durationMs,
        modelId: activeModel,
        toolName,
        status: errText ? 'error' : 'ok',
        outputRedacted: obj.output ?? obj.result,
        contentRedacted: contentText || undefined,
        errorMessage: errText,
      });
      continue;
    }

    // 4. Real Antigravity SYSTEM_MESSAGE (ignore self-injected prefetch loops)
    if (upperType === 'SYSTEM_MESSAGE') {
      const contentText = extractTextContent(obj.content ?? obj.text);
      if (
        contentText.includes('[记忆预取') ||
        contentText.includes('[模型专属技能补丁') ||
        contentText.includes('lan-memory-prefetch')
      ) {
        continue;
      }
      if (obj.error) {
        hasError = true;
        pushStep({
          kind: 'tool_result',
          startedAt,
          durationMs,
          modelId: activeModel,
          status: 'error',
          contentRedacted: contentText || undefined,
          errorMessage: String(obj.error),
        });
      }
      continue;
    }

    // 5. Legacy / synthetic JSONL shapes (backward compatibility)
    const lowerType = (rawType || 'assistant_text').toLowerCase();
    const kind: StepRecord['kind'] = lowerType.includes('think')
      ? 'thinking'
      : lowerType.includes('tool_call')
        ? 'tool_call'
        : lowerType.includes('tool_result')
          ? 'tool_result'
          : lowerType.includes('user')
            ? 'user_input'
            : 'assistant_text';
    const contentText = extractTextContent(obj.content ?? obj.text);
    if (kind === 'user_input' && contentText && USER_CORRECTION_REGEX.test(contentText)) {
      userCorrected = true;
    }
    const errText = obj.error ? String(obj.error) : undefined;
    if (errText) {
      hasError = true;
      retryCount += 1;
    }
    const toolName = obj.toolName ? String(obj.toolName) : undefined;
    if (kind === 'tool_call' && toolName) {
      lastToolName = toolName;
    }
    pushStep({
      kind,
      startedAt,
      durationMs,
      modelId: activeModel,
      toolName,
      status: errText ? 'error' : 'ok',
      inputRedacted: obj.args ?? obj.input,
      outputRedacted: obj.output ?? obj.result,
      contentRedacted: contentText || undefined,
      errorMessage: errText,
    });
  }

  return {
    steps,
    hasError,
    retryCount,
    userCorrected,
    detectedModel,
  };
}
