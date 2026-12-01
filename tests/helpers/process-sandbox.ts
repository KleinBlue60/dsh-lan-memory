import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

const SAFE_SYSTEM_ENV_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'SYSTEMDRIVE',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
]);

/**
 * Builds an isolated child-process environment from a strict OS allowlist so host
 * application variables (TEACHER_*, MASTER_*, MEMD_*, PUBLISH_AUTO_MODE, SLEEP_*,
 * HOMEDRIVE/HOMEPATH, HTTP_PROXY/HTTPS_PROXY, etc.) can never leak into sandbox runs.
 */
export function buildCleanSandboxEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    if (SAFE_SYSTEM_ENV_KEYS.has(key.toUpperCase())) {
      clean[key] = val;
    }
  }
  clean.NO_PROXY = '127.0.0.1,localhost';
  clean.no_proxy = '127.0.0.1,localhost';

  for (const [key, val] of Object.entries(overrides)) {
    const upper = key.toUpperCase();
    for (const existing of Object.keys(clean)) {
      if (existing.toUpperCase() === upper) {
        delete clean[existing];
      }
    }
    if (val !== undefined) {
      clean[key] = val;
    }
  }
  return clean;
}

export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate free port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export interface OutputCapture {
  getStdout: () => string;
  getStderr: () => string;
  formatSummary: () => string;
}

/**
 * Continuously drains stdout/stderr pipes into bounded buffers to prevent OS pipe
 * backpressure deadlocks and surface diagnostics immediately if a child exits early.
 */
export function attachOutputCapture(
  child: ChildProcess,
  maxChars = 8192
): OutputCapture {
  let stdout = '';
  let stderr = '';
  const append = (buf: string, chunk: Buffer | string) => {
    const next = buf + chunk.toString();
    return next.length > maxChars ? next.slice(-maxChars) : next;
  };
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout = append(stdout, chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = append(stderr, chunk);
  });
  return {
    getStdout: () => stdout,
    getStderr: () => stderr,
    formatSummary: () => {
      const parts: string[] = [];
      if (stderr.trim()) parts.push(`stderr=${stderr.trim().slice(-1200)}`);
      if (stdout.trim()) parts.push(`stdout=${stdout.trim().slice(-600)}`);
      return parts.join(' | ');
    },
  };
}

export async function waitForHttpOk(
  url: string,
  timeoutMs = 15000,
  headers?: Record<string, string>,
  child?: ChildProcess | null,
  capture?: OutputCapture
): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const detail = capture?.formatSummary();
      throw new Error(
        `Child process exited prematurely (code=${child.exitCode}, signal=${child.signalCode}) while waiting for ${url}${detail ? `: ${detail}` : ''}`
      );
    }
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return res;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const detail = capture?.formatSummary();
  throw new Error(
    `Timed out waiting for ${url}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}${detail ? ` (${detail})` : ''}`
  );
}

export async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

export async function rmDirWithRetry(dir: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}
