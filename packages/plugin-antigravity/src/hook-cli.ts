import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  handleAntigravityHook,
  type AntigravityHookInput,
} from './hook-runner.js';

function resolveMemdUrl(): string {
  const envUrl = process.env.MEMD_URL?.trim();
  if (envUrl) return envUrl.replace(/\/$/, '');

  const envPort = Number(process.env.MEMD_PORT);
  if (Number.isFinite(envPort) && envPort > 0) {
    return `http://127.0.0.1:${envPort}`;
  }

  try {
    const cfgPath = path.join(os.homedir(), '.lan-memory', 'worker.json');
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw) as { port?: unknown };
      if (typeof parsed.port === 'number' && parsed.port > 0) {
        return `http://127.0.0.1:${parsed.port}`;
      }
    }
  } catch {
    // Fall back to default port
  }
  return 'http://127.0.0.1:7799';
}

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) {
  chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
}

try {
  const raw = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim();
  const payload = raw ? (JSON.parse(raw) as AntigravityHookInput) : null;
  if (!payload) {
    process.stdout.write('{}');
  } else {
    const out = await handleAntigravityHook(payload, {
      memdUrl: resolveMemdUrl(),
      timeoutMs: Number(process.env.MEMD_HOOK_TIMEOUT_MS ?? 300),
    });
    process.stdout.write(JSON.stringify(out));
  }
} catch {
  // C08 fail-open safety net
  process.stdout.write('{}');
}
