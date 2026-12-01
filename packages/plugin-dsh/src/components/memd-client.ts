import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface MemdClientConfig {
  memdUrl?: string;
  captureTimeoutMs?: number;
  toolTimeoutMs?: number;
}

export interface MemdClient {
  readonly memdUrl: string;
  readonly captureTimeoutMs: number;
  readonly toolTimeoutMs: number;
  postFireAndForget(apiPath: string, body: unknown): void;
  callJson(
    method: 'GET' | 'POST',
    apiPath: string,
    body?: unknown,
    callerSignal?: AbortSignal,
    timeoutMsOverride?: number
  ): Promise<Record<string, unknown>>;
}

export function contain(fn: () => void): void {
  try {
    fn();
  } catch {
    // Cordis emit is stop-on-throw; capture errors must never disrupt dsh.
  }
}

export function toLosslessJson(value: unknown): Record<string, unknown> {
  try {
    const normalized = JSON.parse(JSON.stringify(value ?? {})) as unknown;
    if (
      normalized !== null &&
      typeof normalized === 'object' &&
      !Array.isArray(normalized)
    ) {
      return normalized as Record<string, unknown>;
    }
    return { result: normalized };
  } catch {
    return { ok: false, error: 'Non-serializable response' };
  }
}

function readWorkerPortFromDisk(): number | undefined {
  try {
    const cfgPath = path.join(os.homedir(), '.lan-memory', 'worker.json');
    if (!fs.existsSync(cfgPath)) return undefined;
    const text = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    const raw = JSON.parse(text) as { port?: unknown };
    return typeof raw.port === 'number' && Number.isFinite(raw.port)
      ? raw.port
      : undefined;
  } catch {
    return undefined;
  }
}

export function resolveMemdUrl(config?: MemdClientConfig): string {
  const fromConfig = config?.memdUrl?.trim();
  if (fromConfig) return fromConfig.replace(/\/$/, '');
  const fromEnv = process.env.MEMD_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  const port = Number(process.env.MEMD_PORT ?? readWorkerPortFromDisk() ?? 7799);
  return `http://127.0.0.1:${Number.isFinite(port) && port > 0 ? port : 7799}`;
}

export function createMemdClient(config?: MemdClientConfig): MemdClient {
  const memdUrl = resolveMemdUrl(config);
  const captureTimeoutMs = config?.captureTimeoutMs ?? 500;
  const toolTimeoutMs = config?.toolTimeoutMs ?? 3000;

  return {
    memdUrl,
    captureTimeoutMs,
    toolTimeoutMs,

    postFireAndForget(apiPath: string, body: unknown): void {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), captureTimeoutMs);
        timer.unref?.();
        void fetch(`${memdUrl}${apiPath}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
          .catch(() => {})
          .finally(() => clearTimeout(timer));
      } catch {
        // Fail-open
      }
    },

    async callJson(
      method: 'GET' | 'POST',
      apiPath: string,
      body?: unknown,
      callerSignal?: AbortSignal,
      timeoutMsOverride?: number
    ): Promise<Record<string, unknown>> {
      const effectiveTimeout =
        typeof timeoutMsOverride === 'number' && timeoutMsOverride > 0
          ? timeoutMsOverride
          : toolTimeoutMs;
      const timeoutSignal = AbortSignal.timeout(effectiveTimeout);
      const signal =
        callerSignal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([callerSignal, timeoutSignal])
          : timeoutSignal;
      try {
        const res = await fetch(`${memdUrl}${apiPath}`, {
          method,
          headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
          body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
          signal,
        });
        const text = await res.text();
        if (!res.ok) {
          let extractedError = text.slice(0, 500) || `HTTP ${res.status}`;
          try {
            const errJson = JSON.parse(text) as { error?: unknown };
            if (typeof errJson.error === 'string' && errJson.error) {
              extractedError = errJson.error;
            }
          } catch {
            // keep raw error text
          }
          return toLosslessJson({
            ok: false,
            status: res.status,
            error: extractedError,
          });
        }
        const parsed = text ? (JSON.parse(text) as unknown) : {};
        return toLosslessJson(parsed);
      } catch (err) {
        return toLosslessJson({
          ok: false,
          offline: true,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}
