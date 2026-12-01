export interface AntigravityHookInput {
  hookEventName:
    | 'SessionStart'
    | 'PreInvocation'
    | 'PreToolUse'
    | 'PostToolUse'
    | 'PostInvocation'
    | 'Stop';
  conversationId: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  modelName?: string;
  lastUserInput?: string;
  cwd?: string;
  terminationReason?: string;
  error?: string;
}

export interface AntigravityHookOutput {
  injectSteps?: Array<{
    systemMessage?: {
      systemMessage: string;
      metadata?: Record<string, unknown>;
    };
  }>;
  terminationBehavior?: '' | 'terminate' | 'force_continue';
  decision?: 'allow' | 'deny' | 'ask' | 'continue';
  reason?: string;
}

export interface HookBridgeOptions {
  memdUrl: string;
  /** C08 hard timeout ceiling (default 300ms): fail open returning {} so Antigravity never hangs */
  timeoutMs?: number;
}

/**
 * C08 & C09: Ultra-fast fail-open hook bridge for Antigravity `hooks.json`.
 * - Hard 300ms timeout; returns `{}` immediately if memd is offline or slow.
 * - Handles SessionStart (registers transcriptPath), PreInvocation (deduplicated hybrid prefetch),
 *   and Stop (marks DONE/ABORTED + drains transcript).
 */
export async function handleAntigravityHook(
  input: AntigravityHookInput,
  options: HookBridgeOptions
): Promise<AntigravityHookOutput> {
  const timeoutMs = options.timeoutMs ?? 300;
  const baseUrl = options.memdUrl.replace(/\/$/, '');

  const postWithTimeout = async <T>(
    apiPath: string,
    body: unknown
  ): Promise<T | null> => {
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
      // C08: Fail open silently — never block Antigravity!
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const sessionId = `ag_${input.conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'session'}`;

  if (input.hookEventName === 'SessionStart') {
    await postWithTimeout('/local/session/start', {
      sessionId,
      agentType: 'antigravity',
      modelId: input.modelName ?? 'auto',
      workspacePath: input.workspacePaths?.[0] ?? input.cwd,
      transcriptPath: input.transcriptPath,
      mode: 'standalone',
    });
    return {};
  }

  if (input.hookEventName === 'PreInvocation') {
    const data = await postWithTimeout<{
      items: Array<{ key: string; text: string }>;
    }>('/local/prefetch', {
      conversationId: input.conversationId,
      sessionId,
      userInput: input.lastUserInput ?? '',
      modelName: input.modelName ?? 'auto',
      transcriptPath: input.transcriptPath,
      workspacePath: input.workspacePaths?.[0] ?? input.cwd,
    });

    if (!data || !data.items || data.items.length === 0) {
      return {};
    }

    return {
      injectSteps: data.items.map((item) => ({
        systemMessage: {
          systemMessage: item.text,
          metadata: { source: 'lan-memory-prefetch', key: item.key },
        },
      })),
    };
  }

  if (input.hookEventName === 'Stop') {
    await postWithTimeout('/local/session/stop', {
      sessionId,
      terminationReason: input.terminationReason,
      error: input.error,
      transcriptPath: input.transcriptPath,
      modelId: input.modelName,
    });
    return {};
  }

  return {};
}
