/**
 * Vitest worker setup: strip host application & proxy environment variables before
 * any test module runs so host `.env` / shell exports (TEACHER_*, MASTER_*, MEMD_*,
 * PUBLISH_AUTO_MODE, SLEEP_*, DAILY_MAX_TEACHER_*, HTTP_PROXY/HTTPS_PROXY/ALL_PROXY)
 * can never pollute in-process MasterServer/WorkerDaemon tests or child processes.
 */
const BLOCKED_EXACT = new Set([
  'PUBLISH_AUTO_MODE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
]);

const BLOCKED_PREFIXES = [
  'TEACHER_',
  'MASTER_',
  'MEMD_',
  'SLEEP_',
  'DAILY_MAX_TEACHER_',
];

for (const key of Object.keys(process.env)) {
  const upper = key.toUpperCase();
  if (
    BLOCKED_EXACT.has(upper) ||
    BLOCKED_PREFIXES.some((prefix) => upper.startsWith(prefix))
  ) {
    delete process.env[key];
  }
}

process.env.NO_PROXY = '127.0.0.1,localhost';
process.env.no_proxy = '127.0.0.1,localhost';
