import crypto from 'node:crypto';
import type { MemdClient } from './memd-client.js';

export interface LearnCommandInvocationLike {
  commandId?: string;
  agent?: {
    id?: string;
    status?: string;
    session?: { id?: string };
    followup?(message: Record<string, unknown>): void;
    steer?(message: Record<string, unknown>): void;
  };
  rawInput: string;
  signal?: AbortSignal;
}

export interface CommandRegistryContextLike {
  commands?: {
    register(definition: Record<string, unknown>): () => void;
  };
  logger?: {
    info?(...args: unknown[]): void;
  };
}

const LEARN_USAGE = 'Usage: /learn [status | anchors | <optional focus topic>]';

function buildConsolidationPrompt(focus: string): string {
  const scopeClause = focus
    ? `Focus specifically on: ${focus}.`
    : 'Review the entire current session and extract only high-value verified lessons.';
  return [
    `[Native /learn Trigger] ${scopeClause}`,
    'Consolidate concrete, reusable takeaways into NAS memory by calling `memory_propose_learning` once per distinct item (`pitfall`, `decision`, `verified`, `skill_base`, or `skill_model_overlay`).',
    'Never include raw secrets, tokens, passwords, or internal trace IDs.',
    'After submitting, summarize each item with its `status` (`published` + `publishedRevision`, or `pending` + `reviewUrl`), `proposalId`, and `targetPath`.',
  ].join('\n');
}

function makeFollowupMessage(text: string): Record<string, unknown> {
  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  });
}

/**
 * Track D4 (B09): Native `/learn` slash command registered on `ctx.commands`.
 * - `/learn status`: zero-token direct query to `memd /local/status`.
 * - `/learn anchors`: zero-token direct L1 anchor listing via `memd /local/memory/anchors`.
 * - `/learn [<focus>]`: queues a structured distillation prompt into the active Agent via `followup`/`steer`.
 */
export function registerDshLearnCommand(
  ctx: CommandRegistryContextLike,
  client: MemdClient,
  commandTimeoutMs = 3000
): void {
  if (!ctx.commands || typeof ctx.commands.register !== 'function') return;

  ctx.commands.register({
    definitionId: 'lan-memory-dsh:learn',
    name: 'learn',
    description: 'Check lan-memory status/anchors or consolidate session lessons to NAS',
    input: {
      hint: '[status|anchors|<focus>]',
    },
    handler: async (invocation: LearnCommandInvocationLike) => {
      const arg = String(invocation?.rawInput ?? '').trim();
      const lower = arg.toLowerCase();

      if (lower === 'help' || lower === '-h' || lower === '--help') {
        return { kind: 'success', text: LEARN_USAGE };
      }

      if (lower === 'status') {
        const res = await client.callJson(
          'GET',
          '/local/status',
          undefined,
          invocation?.signal,
          commandTimeoutMs
        );
        if (res.ok === false) {
          return {
            kind: 'error',
            text: `memd unavailable (${client.memdUrl}): ${String(res.error ?? 'offline')}`,
          };
        }
        const currentRevision = res.currentRevision ?? res.snapshotRevision ?? 'none';
        const outboxDepth = res.outboxDepth ?? res.pendingCount ?? 0;
        const lines = [
          'LAN Memory Status',
          `- memd: ${client.memdUrl}`,
          `- machineId: ${String(res.machineId ?? 'unknown')}`,
          `- masterOnline: ${String(Boolean(res.masterOnline))}`,
          `- currentRevision: ${String(currentRevision)}`,
          ...(typeof res.activeSessions === 'number'
            ? [`- activeSessions: ${String(res.activeSessions)}`]
            : []),
          `- outboxDepth: ${String(outboxDepth)} (DLQ: ${String(res.deadLetterCount ?? 0)})`,
        ];
        return { kind: 'success', text: lines.join('\n') };
      }

      if (lower === 'anchors') {
        const res = await client.callJson(
          'GET',
          '/local/memory/anchors',
          undefined,
          invocation?.signal,
          commandTimeoutMs
        );
        if (res.ok === false) {
          return {
            kind: 'error',
            text: `memd unavailable (${client.memdUrl}): ${String(res.error ?? 'offline')}`,
          };
        }
        const dates = Array.isArray(res.timelineDates) ? res.timelineDates : [];
        const cats = Array.isArray(res.topicCategories) ? res.topicCategories : [];
        const skills = Array.isArray(res.skills) ? res.skills : [];
        const lines = [
          'LAN Memory L1 Anchors',
          `- revision: ${String(res.revision ?? 'none')}`,
          `- timelineDates (${dates.length}): ${dates.slice(0, 8).join(', ') || '(none)'}`,
          `- topicCategories (${cats.length}): ${cats.join(', ') || '(none)'}`,
          `- skills (${skills.length}): ${skills.join(', ') || '(none)'}`,
        ];
        return { kind: 'success', text: lines.join('\n') };
      }

      const agent = invocation?.agent;
      const promptMsg = makeFollowupMessage(buildConsolidationPrompt(arg));
      if (agent?.status === 'running' && typeof agent.steer === 'function') {
        agent.steer(promptMsg);
        return {
          kind: 'success',
          text: arg
            ? `Queued /learn consolidation for next step (focus: ${arg}).`
            : 'Queued /learn session consolidation for next step.',
        };
      }
      if (typeof agent?.followup === 'function') {
        agent.followup(promptMsg);
        return {
          kind: 'success',
          text: arg
            ? `Started /learn session consolidation (focus: ${arg}).`
            : 'Started /learn session consolidation.',
        };
      }
      return {
        kind: 'error',
        text: 'Active agent cannot accept follow-up prompts for /learn.',
      };
    },
  });

  ctx.logger?.info?.('[lan-memory-dsh] native /learn command registered');
}
