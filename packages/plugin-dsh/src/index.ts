export {
  dshNativePlugin,
  apply as applyDshNativePlugin,
  type DshNativePluginConfig,
} from './dsh-entry.js';
export {
  createMemdClient,
  resolveMemdUrl,
  type MemdClient,
  type MemdClientConfig,
} from './components/memd-client.js';
export {
  registerDshSessionCapture,
  sanitizeDshSessionId,
  type LiveDshSession,
  type SessionRegistry,
} from './components/session-capture.js';
export { registerDshMemoryTools } from './components/memory-tools.js';
export {
  registerDshPromptRules,
  DEFAULT_DSH_RETRIEVAL_RULES,
} from './components/prompt-rules.js';
export {
  registerDshContextGovernance,
  absorbUserAnchors,
  renderSessionAnchors,
  sanitizeModelVisibleText,
  type ContextGovernanceConfig,
  type SessionGovernanceState,
} from './components/context-governance.js';
export { registerDshLearnCommand } from './components/learn-command.js';

import type { Context } from 'cordis';
import type { EventRecord, StepRecord } from '@lan-memory/protocol';
import { HEADER_MEMD_CAPTURED } from '@lan-memory/protocol';
import {
  generateEventId,
  generateHandoffToken,
  generateSessionId,
  generateStepId,
} from '@lan-memory/core-kernel';

/**
 * Minimal typed contract matching DeepSeek Harness (`dsh`) Cordis events.
 */
export interface DshToolExec {
  id: string;
  name: string;
  args: unknown;
  modelId?: string;
}

export interface DshToolResult {
  id: string;
  name: string;
  output: string;
  error?: string;
  durationMs?: number;
}

export interface DshPreStepPayload {
  sessionId: string;
  modelId: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string }>;
  headers: Record<string, string>;
  activeSkills?: string[];
}

export interface DshTurnCompletePayload {
  sessionId: string;
  modelId: string;
  thinkingText?: string;
  assistantText?: string;
  userInput?: string;
  durationMs: number;
  status: 'done' | 'handoff' | 'aborted';
  userInterrupted?: boolean;
  userCorrected?: boolean;
}

declare module 'cordis' {
  interface Events {
    'dsh/pre-step'(payload: DshPreStepPayload): Promise<DshPreStepPayload> | DshPreStepPayload;
    'dsh/tools/pre-execute'(exec: DshToolExec): void;
    'dsh/tools/result'(res: DshToolResult): Promise<DshToolResult> | DshToolResult;
    'dsh/turn/complete'(turn: DshTurnCompletePayload): Promise<void> | void;
  }
}

export interface DshMemoryPluginConfig {
  memdUrl: string;
  workspacePath?: string;
  /** Optional list of skill names to dynamically resolve per modelId */
  skillNames?: string[];
  offloadThresholdChars?: number;
  timeoutMs?: number;
}

/**
 * Native Cordis Plugin for DeepSeek Harness (`dsh`):
 * - Hooks directly into dsh's Cordis Context (100% reversible via ctx.on / ctx.effect).
 * - Attaches `x-memd-captured` header on outbound LLM calls so downstream llm-proxy never double-captures (C07).
 * - Offloads >4KB tool outputs to memd external pages (mem://page/N).
 * - Dynamically fetches & injects model-specific Skill overlay per modelId in memory (C10).
 */
export const dshMemoryPlugin = {
  name: 'lan-memory-dsh',
  apply(ctx: Context, config: DshMemoryPluginConfig): void {
    const baseUrl = config.memdUrl.replace(/\/$/, '');
    const timeoutMs = config.timeoutMs ?? 500;
    const toolStartTimes = new Map<string, number>();
    const pendingSteps = new Map<string, StepRecord[]>();
    const eventSeqBySession = new Map<string, number>();
    const toolErrorCounts = new Map<string, number>();
    let activeSessionId = generateSessionId(1);

    const postLocal = async <T>(apiPath: string, body: unknown): Promise<T | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${baseUrl}${apiPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const getLocal = async <T>(apiPath: string): Promise<T | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${baseUrl}${apiPath}`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    // 1. Pre-step: attach C07 dedup header + dynamic model-specific Skill injection (C10)
    ctx.on('dsh/pre-step', async (payload) => {
      activeSessionId = payload.sessionId || activeSessionId;
      const nextEventSeq = (eventSeqBySession.get(activeSessionId) ?? 0) + 1;
      const plannedEventId = generateEventId(nextEventSeq);

      // C07: Mark outbound LLM traffic as already captured by primary owner `plugin-dsh`
      // NOTE: Header is stripped by llm-proxy before upstream, NEVER placed in message body (C02)!
      payload.headers[HEADER_MEMD_CAPTURED] = `${activeSessionId}/${plannedEventId}`;

      // C10: Dynamically fetch model-specific skill overlays in memory per modelId
      const skillNames = payload.activeSkills ?? config.skillNames ?? [];
      for (const skillName of skillNames) {
        const resolved = await getLocal<{
          skillName: string;
          matchedModelOverlay: string | null;
          content: string;
        }>(
          `/local/skill/${encodeURIComponent(skillName)}?modelId=${encodeURIComponent(payload.modelId)}`
        );
        if (resolved?.content) {
          const alreadyInjected = payload.messages.some(
            (m) => m.role === 'system' && m.content.includes(`[Skill:${skillName}]`)
          );
          if (!alreadyInjected) {
            // Insert into top system block (KV-Cache friendly)
            payload.messages.unshift({
              role: 'system',
              content: `[Skill:${skillName}${resolved.matchedModelOverlay ? ` (${resolved.matchedModelOverlay})` : ''}]\n${resolved.content}`,
            });
          }
        }
      }
      return payload;
    });

    // 2. Pre-tool timing
    ctx.on('dsh/tools/pre-execute', (exec) => {
      toolStartTimes.set(exec.id, performance.now());
      const steps = pendingSteps.get(activeSessionId) ?? [];
      steps.push({
        stepId: generateStepId(steps.length + 1),
        kind: 'tool_call',
        startedAt: new Date().toISOString(),
        durationMs: 0,
        modelId: exec.modelId,
        toolName: exec.name,
        status: 'ok',
        inputRedacted: exec.args,
      });
      pendingSteps.set(activeSessionId, steps);
    });

    // 3. Post-tool timing + >4KB auto-offload to external page
    ctx.on('dsh/tools/result', async (res) => {
      const t0 = toolStartTimes.get(res.id);
      toolStartTimes.delete(res.id);
      const durationMs =
        res.durationMs ?? (t0 ? Math.max(1, Math.round(performance.now() - t0)) : 0);

      if (res.error) {
        toolErrorCounts.set(res.name, (toolErrorCounts.get(res.name) ?? 0) + 1);
      }

      let finalOutput = res.output;
      let truncatedToPageId: string | undefined;

      if (res.output.length > (config.offloadThresholdChars ?? 4096)) {
        const offloaded = await postLocal<{
          offloaded: boolean;
          pageId?: string;
          text: string;
        }>('/local/offload', {
          sessionId: activeSessionId,
          toolName: res.name,
          output: res.output,
          thresholdChars: config.offloadThresholdChars ?? 4096,
        });
        if (offloaded?.offloaded) {
          finalOutput = offloaded.text;
          truncatedToPageId = offloaded.pageId;
        }
      }

      const steps = pendingSteps.get(activeSessionId) ?? [];
      steps.push({
        stepId: generateStepId(steps.length + 1),
        kind: 'tool_result',
        startedAt: new Date().toISOString(),
        durationMs,
        toolName: res.name,
        status: res.error ? 'error' : 'ok',
        outputRedacted: finalOutput,
        errorMessage: res.error,
        truncatedToPageId,
      });
      pendingSteps.set(activeSessionId, steps);

      return { ...res, output: finalOutput, durationMs };
    });

    // 4. Turn complete: push full EventRecord to memd local WAL Outbox
    ctx.on('dsh/turn/complete', async (turn) => {
      const sid = turn.sessionId || activeSessionId;
      const seq = (eventSeqBySession.get(sid) ?? 0) + 1;
      eventSeqBySession.set(sid, seq);

      const steps: StepRecord[] = [];
      if (turn.userInput) {
        steps.push({
          stepId: generateStepId(steps.length + 1),
          kind: 'user_input',
          startedAt: new Date().toISOString(),
          durationMs: 0,
          contentRedacted: turn.userInput,
        });
      }
      if (turn.thinkingText) {
        steps.push({
          stepId: generateStepId(steps.length + 1),
          kind: 'thinking',
          startedAt: new Date().toISOString(),
          durationMs: Math.round(turn.durationMs * 0.4),
          modelId: turn.modelId,
          contentRedacted: turn.thinkingText,
        });
      }

      const toolSteps = pendingSteps.get(sid) ?? [];
      pendingSteps.delete(sid);
      for (const ts of toolSteps) {
        steps.push({ ...ts, stepId: generateStepId(steps.length + 1) });
      }

      if (turn.assistantText) {
        steps.push({
          stepId: generateStepId(steps.length + 1),
          kind: 'assistant_text',
          startedAt: new Date().toISOString(),
          durationMs: turn.durationMs,
          modelId: turn.modelId,
          status: turn.status === 'aborted' ? 'aborted' : 'ok',
          contentRedacted: turn.assistantText,
        });
      }

      const hasError = steps.some((s) => s.status === 'error');
      const retryCount = [...toolErrorCounts.values()].reduce(
        (acc, c) => acc + c,
        0
      );
      toolErrorCounts.clear();

      const tailStatus: EventRecord['tailStatus'] =
        turn.status === 'handoff'
          ? 'HANDOFF'
          : turn.status === 'aborted'
            ? 'ABORTED'
            : 'DONE';

      await postLocal('/local/capture', {
        sessionId: sid,
        eventId: generateEventId(seq),
        tailId: tailStatus === 'HANDOFF' ? generateHandoffToken() : null,
        tailStatus,
        agentType: 'dsh',
        modelId: turn.modelId,
        capturedBy: 'plugin-dsh',
        workspacePath: config.workspacePath,
        durationMs: turn.durationMs,
        signals: {
          hasError,
          retryCount,
          userInterrupted: Boolean(turn.userInterrupted),
          userCorrected: Boolean(turn.userCorrected),
        },
        steps,
      });
    });

    // Reversible cleanup on unload
    ctx.effect(() => () => {
      toolStartTimes.clear();
      pendingSteps.clear();
      toolErrorCounts.clear();
    });
  },
};
