import type { MemdClient } from './memd-client.js';
import type { SessionRegistry } from './session-capture.js';

export interface ToolRunContextLike {
  callId?: string;
  agent?: {
    id?: string;
    session?: {
      id?: string;
    };
  };
  signal?: AbortSignal;
}

export interface ToolRegistryContextLike {
  tools?: {
    register(
      definition: Record<string, unknown>,
      options?: Record<string, unknown>
    ): () => void;
  };
}

export function registerDshMemoryTools(
  ctx: ToolRegistryContextLike,
  client: MemdClient,
  liveSessions: SessionRegistry,
  toolTimeoutMs: number
): void {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return;

  const outputContract = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args: unknown, value: unknown) => [
      { type: 'text', text: JSON.stringify(value, null, 2) },
    ],
  };

  const resolveExecContext = (
    exec?: ToolRunContextLike
  ): { sessionId?: string; modelId?: string; workspacePath?: string } => {
    const sid = exec?.agent?.session?.id;
    const live = sid ? liveSessions.get(sid) : undefined;
    return {
      sessionId: live?.sessionId ?? sid,
      modelId:
        live?.modelId && live.modelId !== 'unknown' ? live.modelId : undefined,
      workspacePath: live?.cwd,
    };
  };

  ctx.tools.register({
    name: 'memory_list_anchors',
    description:
      'L1 Progressive Retrieval: List available timeline dates, topic categories, and distilled skills from lan-memory (ultra-low token cost). Always call this first before scanning summaries.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    timeoutMs: toolTimeoutMs,
    isConcurrencySafe: () => true,
    output: outputContract,
    execute: async (_args: unknown, exec: ToolRunContextLike) =>
      client.callJson('GET', '/local/memory/anchors', undefined, exec?.signal),
  });

  ctx.tools.register({
    name: 'memory_scan_summaries',
    description:
      'L2 Progressive Retrieval: Scan timeline event summaries (with [ERR/PITFALL] & [VERIFIED] tags) or curated topic entries.',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['timeline', 'topics'],
          description: 'Scan either recent timeline summaries or topic summaries.',
        },
        date: {
          type: 'string',
          description: 'Optional YYYY-MM-DD date when scope=timeline.',
        },
        category: {
          type: 'string',
          description:
            'Optional category (e.g. pitfalls, decisions) when scope=topics.',
        },
        maxChars: {
          type: 'integer',
          description: 'Optional response character budget.',
        },
      },
      required: ['scope'],
      additionalProperties: false,
    },
    timeoutMs: toolTimeoutMs,
    isConcurrencySafe: () => true,
    output: outputContract,
    execute: async (args: Record<string, unknown>, exec: ToolRunContextLike) =>
      client.callJson('POST', '/local/memory/summaries', args ?? {}, exec?.signal),
  });

  ctx.tools.register({
    name: 'memory_load_curated',
    description:
      'L3 Progressive Retrieval: Load curated topic markdown (path) or a cross-model distilled skill (skillName) with automatic overlay matching the active model.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Curated relative path, e.g. topics/pitfalls/<file>.md',
        },
        skillName: {
          type: 'string',
          description: 'Distilled skill name to resolve for the current model.',
        },
        modelId: {
          type: 'string',
          description: 'Optional target model ID; defaults to the active session model.',
        },
        maxChars: {
          type: 'integer',
          description: 'Optional response character budget.',
        },
      },
      additionalProperties: false,
    },
    timeoutMs: toolTimeoutMs,
    isConcurrencySafe: () => true,
    output: outputContract,
    execute: async (args: Record<string, unknown>, exec: ToolRunContextLike) => {
      const ctxInfo = resolveExecContext(exec);
      return client.callJson(
        'POST',
        '/local/memory/curated',
        {
          ...(args ?? {}),
          sessionId: ctxInfo.sessionId,
          modelId:
            typeof args?.modelId === 'string' && args.modelId.trim()
              ? args.modelId
              : ctxInfo.modelId,
        },
        exec?.signal
      );
    },
  });

  ctx.tools.register({
    name: 'memory_trace_raw',
    description:
      'L4 Progressive Retrieval: Trace full raw event steps or cross-machine causal chain from NAS Master when L3 curated summaries are insufficient.',
    parameters: {
      type: 'object',
      properties: {
        machineId: {
          type: 'string',
          description: 'Source machine ID (e.g. m_pc1_5060ti).',
        },
        sessionId: {
          type: 'string',
          description: 'Session ID of the event.',
        },
        eventId: {
          type: 'string',
          description: 'Event ID (e.g. e_001).',
        },
        includeChain: {
          type: 'boolean',
          description: 'Set true to fetch the entire cross-machine causal chain.',
        },
      },
      required: ['machineId', 'sessionId', 'eventId'],
      additionalProperties: false,
    },
    timeoutMs: toolTimeoutMs,
    isConcurrencySafe: () => true,
    output: outputContract,
    execute: async (args: Record<string, unknown>, exec: ToolRunContextLike) =>
      client.callJson('POST', '/local/memory/trace', args ?? {}, exec?.signal),
  });

  ctx.tools.register({
    name: 'memory_read_page',
    description:
      'Virtual Memory Page-In: Retrieve full content of an offloaded external page stub (mem://page/N).',
    parameters: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description: 'Optional session ID; defaults to current session.',
        },
        pageId: {
          type: 'string',
          description: 'External page stub such as mem://page/1.',
        },
        maxChars: {
          type: 'integer',
          description: 'Optional character budget.',
        },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    timeoutMs: toolTimeoutMs,
    isConcurrencySafe: () => true,
    output: outputContract,
    execute: async (args: Record<string, unknown>, exec: ToolRunContextLike) => {
      const ctxInfo = resolveExecContext(exec);
      return client.callJson(
        'POST',
        '/local/memory/page',
        {
          ...(args ?? {}),
          sessionId:
            typeof args?.sessionId === 'string' && args.sessionId.trim()
              ? args.sessionId
              : ctxInfo.sessionId ?? 'dsh_current',
        },
        exec?.signal
      );
    },
  });

  ctx.tools.register({
    name: 'memory_propose_learning',
    description:
      'Consolidate and submit a verified learning (pitfall, decision, verified fix, or reusable skill) to NAS Master (/learn -> NAS pipeline). Eligible low-risk items auto-publish immediately through the 4-layer gate under tiered/full_auto policy (status: "published" + publishedRevision); skill changes or manual mode remain "pending" for review.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [
            'decision',
            'pitfall',
            'verified',
            'skill_base',
            'skill_model_overlay',
            'timeline_entry',
          ],
          description:
            'Memory category: decision, pitfall, verified, skill_base, skill_model_overlay, or timeline_entry.',
        },
        title: {
          type: 'string',
          description: 'Concise title for the memory proposal.',
        },
        summary: {
          type: 'string',
          description: 'One-sentence summary of the lesson or preference.',
        },
        content: {
          type: 'string',
          description: 'Actionable Markdown body (secrets are auto-redacted).',
        },
        featureTags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional lowercase feature/topic tags.',
        },
        targetSlug: {
          type: 'string',
          description: 'Optional safe filename slug.',
        },
        skillName: {
          type: 'string',
          description: 'Required when kind is skill_base or skill_model_overlay.',
        },
        modelFamily: {
          type: 'string',
          description:
            'Target model family when kind is skill_model_overlay (e.g. deepseek, gemini).',
        },
      },
      required: ['kind', 'title', 'summary', 'content'],
      additionalProperties: false,
    },
    timeoutMs: Math.max(toolTimeoutMs, 12_000),
    isConcurrencySafe: () => false,
    output: outputContract,
    execute: async (args: Record<string, unknown>, exec: ToolRunContextLike) => {
      const ctxInfo = resolveExecContext(exec);
      return client.callJson(
        'POST',
        '/local/memory/propose',
        {
          ...(args ?? {}),
          sessionId: ctxInfo.sessionId,
          modelId: ctxInfo.modelId,
          workspacePath: ctxInfo.workspacePath,
        },
        exec?.signal,
        Math.max(toolTimeoutMs, 12_000)
      );
    },
  });
}
