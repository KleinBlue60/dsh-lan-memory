import { createMemdClient } from './components/memd-client.js';
import {
  registerDshSessionCapture,
  type LiveDshSession,
} from './components/session-capture.js';
import { registerDshMemoryTools } from './components/memory-tools.js';
import { registerDshPromptRules } from './components/prompt-rules.js';

export const name = 'lan-memory-dsh';

export interface DshNativePluginConfig {
  memdUrl?: string;
  captureTimeoutMs?: number;
  toolTimeoutMs?: number;
  enableCapture?: boolean;
  enableTools?: boolean;
  enableSystemPrompt?: boolean;
  customPromptRules?: string;
}

interface DshContextLike {
  on(event: string, listener: (...args: any[]) => any): () => void;
  effect(callback: () => (() => void) | void, label?: string): () => void;
  inject(deps: string[], callback: (ctx: DshContextLike) => void): () => void;
  sessions?: {
    list(): any[];
  };
  tools?: {
    register(
      definition: Record<string, unknown>,
      options?: Record<string, unknown>
    ): () => void;
  };
  systemPrompt?: {
    section(section: Record<string, unknown>): () => void;
  };
  logger?: {
    warn?(...args: unknown[]): void;
    info?(...args: unknown[]): void;
  };
}

/**
 * Composable Cordis Plugin for DeepSeek Harness (`dsh` v0.2+):
 * Coordinates four zero-external-dep pluggable components:
 * 1. memd HTTP client (`components/memd-client.ts`)
 * 2. Live session firehose capture (`components/session-capture.ts`)
 * 3. Native 4-level progressive memory tools (`components/memory-tools.ts`)
 * 4. KV-cache-friendly retrieval prompt section (`components/prompt-rules.ts`)
 */
export function apply(ctx: DshContextLike, config: DshNativePluginConfig = {}): void {
  const client = createMemdClient(config);
  const liveSessions = new Map<string, LiveDshSession>();
  const enableCapture = config.enableCapture !== false;
  const enableTools = config.enableTools !== false;
  const enableSystemPrompt = config.enableSystemPrompt !== false;

  if (enableCapture) {
    ctx.inject(['sessions'], (sctx) => {
      registerDshSessionCapture(sctx, client, liveSessions);
    });
  }

  if (enableTools) {
    ctx.inject(['tools'], (tctx) => {
      registerDshMemoryTools(tctx, client, liveSessions, client.toolTimeoutMs);
    });
  }

  if (enableSystemPrompt) {
    ctx.inject(['systemPrompt'], (pctx) => {
      registerDshPromptRules(pctx, config.customPromptRules);
    });
  }

  ctx.logger?.info?.(`[lan-memory-dsh] mounted (memd=${client.memdUrl})`);
}

export const dshNativePlugin = {
  name,
  apply,
};

export default dshNativePlugin;
