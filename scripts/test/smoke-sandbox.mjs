import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);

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
 * HOMEDRIVE/HOMEPATH, HTTP_PROXY/HTTPS_PROXY, etc.) cannot leak into sandbox runs.
 */
function buildCleanSandboxEnv(overrides = {}) {
  const clean = {};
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

function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseArgs(argv) {
  const opts = { jsonOut: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json-out') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) {
        console.error('[smoke-sandbox] Missing value for --json-out');
        process.exit(2);
      }
      opts.jsonOut = next;
    } else if (a.startsWith('--json-out=')) {
      const val = a.slice('--json-out='.length);
      if (!val) {
        console.error('[smoke-sandbox] Missing value for --json-out');
        process.exit(2);
      }
      opts.jsonOut = val;
    } else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node scripts/test/smoke-sandbox.mjs [--json-out <path>]'
      );
      process.exit(0);
    } else {
      console.error(`[smoke-sandbox] Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function getFreePort() {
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

function attachOutputCapture(child, maxChars = 8192) {
  let stdout = '';
  let stderr = '';
  const append = (buf, chunk) => {
    const next = buf + chunk.toString('utf8');
    return next.length > maxChars ? next.slice(-maxChars) : next;
  };
  child.stdout?.on('data', (chunk) => {
    stdout = append(stdout, chunk);
  });
  child.stderr?.on('data', (chunk) => {
    stderr = append(stderr, chunk);
  });
  return {
    formatSummary: () => {
      const parts = [];
      if (stderr.trim()) parts.push(`stderr=${stderr.trim().slice(-1200)}`);
      if (stdout.trim()) parts.push(`stdout=${stdout.trim().slice(-600)}`);
      return parts.join(' | ');
    },
  };
}

async function waitForHttp(
  url,
  timeoutMs = 15000,
  headers = undefined,
  child = null,
  capture = null
) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const detail = capture?.formatSummary();
      throw new Error(
        `Child exited prematurely (code=${child.exitCode}, signal=${child.signalCode}) while waiting for ${url}${detail ? `: ${detail}` : ''}`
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

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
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

async function rmDirWithRetry(dir) {
  for (let i = 0; i < 8; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

export async function runSandboxSmoke() {
  const masterEntry = path.join(
    ROOT_DIR,
    'packages',
    'plugin-sleep-distiller',
    'dist',
    'master-entry.js'
  );
  const workerCli = path.join(
    ROOT_DIR,
    'packages',
    'worker-daemon',
    'dist',
    'cli.js'
  );
  if (!fs.existsSync(masterEntry) || !fs.existsSync(workerCli)) {
    return {
      ok: false,
      error:
        'Compiled dist/ entrypoints not found. Run TypeScript build before smoke-sandbox.',
      steps: [],
    };
  }

  const sandboxRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'lan-mem-smoke-sandbox-')
  );
  const masterDataDir = path.join(sandboxRoot, 'master-data');
  const fakeHome = path.join(sandboxRoot, 'fake-home');
  const workerDataDir = path.join(sandboxRoot, 'worker-data');
  fs.mkdirSync(masterDataDir, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(workerDataDir, { recursive: true });

  const masterPort = await getFreePort();
  const workerPort = await getFreePort();
  const probePort = await getFreePort();
  const adminToken = 'adm_sandbox_smoke_token_abcdef0123456789';
  const masterUrl = `http://127.0.0.1:${masterPort}`;
  const workerUrl = `http://127.0.0.1:${workerPort}`;
  const probeUrl = `http://127.0.0.1:${probePort}`;
  const adminHeaders = { authorization: `Bearer ${adminToken}` };

  let masterProc = null;
  let workerProc = null;
  let masterLogs = null;
  let workerLogs = null;
  const steps = [];

  const runStep = async (id, title, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      steps.push({
        id,
        title,
        status: 'PASS',
        durationMs: Date.now() - t0,
        detail: detail ?? 'ok',
      });
    } catch (err) {
      steps.push({
        id,
        title,
        status: 'FAIL',
        durationMs: Date.now() - t0,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  };

  try {
    masterProc = spawn(process.execPath, [masterEntry], {
      cwd: sandboxRoot,
      env: buildCleanSandboxEnv({
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        MASTER_HOST: '127.0.0.1',
        MASTER_PORT: String(masterPort),
        MASTER_DATA_DIR: masterDataDir,
        MASTER_NVME_DIR: path.join(masterDataDir, 'nvme'),
        MASTER_RAW_DIR: path.join(masterDataDir, 'raw'),
        MASTER_STAGING_DIR: path.join(masterDataDir, 'staging'),
        MASTER_PUBLISHED_DIR: path.join(masterDataDir, 'published'),
        MASTER_ADMIN_TOKEN: adminToken,
        SLEEP_CRON_HOUR: '-1',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    masterLogs = attachOutputCapture(masterProc);

    await runStep('SMK-01', 'Master /health, clean env isolation & unauth 401 guard', async () => {
      const healthRes = await waitForHttp(
        `${masterUrl}/health`,
        15000,
        undefined,
        masterProc,
        masterLogs
      );
      const health = await healthRes.json();
      assert(health.ok === true, 'Master /health did not return ok:true');
      const unauth = await fetch(`${masterUrl}/api/admin/overview`);
      assert(
        unauth.status === 401,
        `Expected 401 on unauthenticated /api/admin/overview, got ${unauth.status}`
      );
      const ovRes = await fetch(`${masterUrl}/api/admin/overview`, {
        headers: adminHeaders,
      });
      assert(ovRes.status === 200, `Expected 200 on /api/admin/overview, got ${ovRes.status}`);
      const ov = await ovRes.json();
      assert(
        ov.publishAutoMode === 'tiered',
        `Expected clean sandbox publishAutoMode=tiered, got ${ov.publishAutoMode}`
      );
      assert(
        ov.teacherProvider === '规则降级模式',
        `Expected clean sandbox heuristic fallback teacherProvider, got ${ov.teacherProvider}`
      );
      return `master=${masterUrl}, mode=${ov.publishAutoMode}`;
    });

    await runStep('SMK-02', 'Pair Worker memd & verify /probe isolation', async () => {
      const pairRes = await fetch(`${masterUrl}/api/admin/pair-code`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ ttlSeconds: 300 }),
      });
      assert(pairRes.status === 200, `pair-code HTTP ${pairRes.status}`);
      const { pairingCode } = await pairRes.json();

      workerProc = spawn(process.execPath, [workerCli], {
        cwd: sandboxRoot,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          MEMD_MACHINE_ID: 'm_smoke_sandbox',
          MEMD_MASTER_URL: masterUrl,
          MEMD_PORT: String(workerPort),
          MEMD_PROBE_PORT: String(probePort),
          MEMD_DATA_DIR: workerDataDir,
          MEMD_PAIR_CODE: pairingCode,
          MEMD_HEARTBEAT_MS: '1000',
          MEMD_FLUSH_MS: '500',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      workerLogs = attachOutputCapture(workerProc);

      await waitForHttp(
        `${workerUrl}/local/status`,
        15000,
        undefined,
        workerProc,
        workerLogs
      );
      const deadline = Date.now() + 10000;
      let online = false;
      while (Date.now() < deadline) {
        if (workerProc.exitCode !== null || workerProc.signalCode !== null) {
          throw new Error(
            `Worker exited prematurely: ${workerLogs.formatSummary()}`
          );
        }
        const st = await (await fetch(`${workerUrl}/local/status`)).json();
        if (st.masterOnline) {
          online = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert(online, 'Worker failed to reach masterOnline=true');

      const probeUnauth = await fetch(`${probeUrl}/probe`);
      assert(
        probeUnauth.status === 401,
        `Expected 401 on unsigned LAN /probe, got ${probeUnauth.status}`
      );
      const probeLocalBlocked = await fetch(`${probeUrl}/local/status`);
      assert(
        probeLocalBlocked.status === 403 || probeLocalBlocked.status === 404,
        `Probe port leaked /local/status (${probeLocalBlocked.status})`
      );

      const signedProbeRes = await fetch(
        `${masterUrl}/api/admin/nodes/m_smoke_sandbox/probe`,
        {
          method: 'POST',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      assert(
        signedProbeRes.status === 200,
        `Admin signed /probe HTTP ${signedProbeRes.status}`
      );
      const signedProbe = await signedProbeRes.json();
      assert(
        signedProbe.reachable === true,
        `Master signed probe failed: ${JSON.stringify(signedProbe)}`
      );
      return `worker=${workerUrl}, probe=${probeUrl} (auth+isolated)`;
    });

    const smokeSessionId = 's_smoke_sandbox_01';
    let capturedEventId = '';
    let capturedDay = formatLocalDate();

    await runStep('SMK-03', 'Capture synthetic event & verify C12 redaction on Master', async () => {
      const capRes = await fetch(`${workerUrl}/local/capture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: smokeSessionId,
          tailStatus: 'DONE',
          agentType: 'dsh',
          modelId: 'deepseek-chat',
          capturedBy: 'smoke-sandbox',
          durationMs: 320,
          signals: {
            hasError: true,
            retryCount: 1,
            userInterrupted: false,
            userCorrected: false,
          },
          steps: [
            {
              stepId: 'p_001',
              kind: 'tool_result',
              startedAt: new Date().toISOString(),
              durationMs: 200,
              toolName: 'run_command',
              status: 'error',
              contentRedacted:
                'Build failed with OPENAI_API_KEY=sk-proj-fakeSmokeSecretKey1234567890',
              errorMessage: 'Command exited with code 1',
            },
          ],
        }),
      });
      assert(capRes.status === 200, `/local/capture HTTP ${capRes.status}`);
      const capJson = await capRes.json();
      capturedEventId = capJson.eventId;

      const deadline = Date.now() + 10000;
      let env = null;
      while (Date.now() < deadline) {
        if (masterProc.exitCode !== null || masterProc.signalCode !== null) {
          throw new Error(`Master exited prematurely: ${masterLogs.formatSummary()}`);
        }
        if (workerProc.exitCode !== null || workerProc.signalCode !== null) {
          throw new Error(`Worker exited prematurely: ${workerLogs.formatSummary()}`);
        }
        const rawRes = await fetch(
          `${masterUrl}/api/admin/raw/m_smoke_sandbox/${smokeSessionId}/${capturedEventId}`,
          { headers: adminHeaders }
        );
        if (rawRes.ok) {
          env = await rawRes.json();
          break;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      assert(env !== null, 'Captured event did not flush to Master raw/ in time');
      if (typeof env.localStartedAt === 'string') {
        const parsed = new Date(env.localStartedAt);
        if (!Number.isNaN(parsed.getTime())) {
          capturedDay = formatLocalDate(parsed);
        }
      }
      const serialized = JSON.stringify(env);
      assert(
        !serialized.includes('sk-proj-fakeSmokeSecretKey1234567890'),
        'Secret leaked into Master raw/ archive!'
      );
      assert(
        serialized.includes('[REDACTED:API_KEY]'),
        'Expected [REDACTED:API_KEY] marker in raw/ event'
      );
      return `eventId=${capturedEventId}, day=${capturedDay}`;
    });

    let skillProposalId = '';

    await runStep('SMK-04', '/learn tiered auto-publish & Worker anchor sync (pitfall->rev_0001, skill->pending)', async () => {
      const p1Res = await fetch(`${workerUrl}/local/memory/propose`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'pitfall',
          title: 'Smoke Sandbox Pitfall',
          summary: 'Verify tiered auto-publish creates rev_0001.',
          content: '# Smoke Pitfall\nAuto-published under tiered policy.',
          featureTags: ['smoke', 'tiered'],
          sessionId: smokeSessionId,
        }),
      });
      const p1 = await p1Res.json();
      assert(p1.ok === true && p1.status === 'published', `Unexpected pitfall result: ${JSON.stringify(p1)}`);
      assert(p1.publishedRevision === 'rev_0001', `Expected rev_0001, got ${p1.publishedRevision}`);

      const anchorDeadline = Date.now() + 10000;
      let syncedAnchors = null;
      while (Date.now() < anchorDeadline) {
        if (masterProc.exitCode !== null || masterProc.signalCode !== null) {
          throw new Error(`Master exited prematurely: ${masterLogs.formatSummary()}`);
        }
        if (workerProc.exitCode !== null || workerProc.signalCode !== null) {
          throw new Error(`Worker exited prematurely: ${workerLogs.formatSummary()}`);
        }
        const aRes = await fetch(`${workerUrl}/local/memory/anchors`);
        if (aRes.ok) {
          const a = await aRes.json();
          if (a.revision === 'rev_0001') {
            syncedAnchors = a;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert(
        syncedAnchors && syncedAnchors.revision === 'rev_0001',
        'Worker /local/memory/anchors did not sync rev_0001 in time'
      );
      assert(
        Array.isArray(syncedAnchors.topicCategories) &&
          syncedAnchors.topicCategories.includes('pitfalls'),
        `Worker anchors missing pitfalls category: ${JSON.stringify(syncedAnchors)}`
      );

      const p2Res = await fetch(`${workerUrl}/local/memory/propose`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'skill_base',
          title: 'Smoke Sandbox Skill',
          summary: 'Skill proposals remain pending in tiered mode.',
          content: '# Smoke Skill\nRequires manual approval under tiered mode.',
          skillName: 'smoke-testing',
          featureTags: ['smoke'],
          sessionId: smokeSessionId,
        }),
      });
      const p2 = await p2Res.json();
      assert(p2.ok === true && p2.status === 'pending', `Expected pending skill, got ${JSON.stringify(p2)}`);
      skillProposalId = p2.proposalId;
      return `rev_0001 synced + pending=${skillProposalId}`;
    });

    let beforeManualPublishRev = 'rev_0001';

    await runStep('SMK-05', 'Manual SleepDistiller consolidation (heuristic fallback)', async () => {
      const sleepRes = await fetch(`${masterUrl}/api/admin/sleep/run`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: true, day: capturedDay }),
      });
      assert(sleepRes.status === 200, `sleep/run HTTP ${sleepRes.status}`);
      const sleepJson = await sleepRes.json();
      assert(
        sleepJson.status === 'completed',
        `Expected sleep status=completed for day=${capturedDay}, got ${JSON.stringify(sleepJson)}`
      );
      const pubState = await (
        await fetch(`${masterUrl}/api/admin/published`, { headers: adminHeaders })
      ).json();
      beforeManualPublishRev = pubState.currentRevision ?? 'rev_0001';
      return `status=${sleepJson.status}, proposals=${(sleepJson.proposalsCreated ?? []).length}, rev=${beforeManualPublishRev}`;
    });

    let manualPublishedRev = '';

    await runStep('SMK-06', 'Approve pending skill & publish next revision', async () => {
      const revRes = await fetch(
        `${masterUrl}/api/admin/proposals/${encodeURIComponent(skillProposalId)}/review`,
        {
          method: 'POST',
          headers: { ...adminHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'approved', reviewNote: 'smoke approved' }),
        }
      );
      assert(revRes.status === 200, `review HTTP ${revRes.status}`);

      const pubRes = await fetch(`${masterUrl}/api/admin/publish`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert(pubRes.status === 200, `publish HTTP ${pubRes.status}`);
      const pubJson = await pubRes.json();
      assert(
        pubJson.ok === true &&
          typeof pubJson.revision === 'string' &&
          pubJson.revision !== beforeManualPublishRev &&
          pubJson.manifest?.parentRevision === beforeManualPublishRev,
        `Unexpected publish: ${JSON.stringify(pubJson)}`
      );
      manualPublishedRev = pubJson.revision;
      return `published=${manualPublishedRev} (parent=${beforeManualPublishRev})`;
    });

    await runStep('SMK-07', 'L1->L4 retrieval debugger check', async () => {
      const dbgRes = await fetch(`${masterUrl}/api/admin/memory/debug-retrieve`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Smoke Sandbox Pitfall', maxResults: 5 }),
      });
      assert(dbgRes.status === 200, `debug-retrieve HTTP ${dbgRes.status}`);
      const dbgJson = await dbgRes.json();
      const bodyStr = JSON.stringify(dbgJson);
      assert(bodyStr.includes('Smoke'), 'Expected retrieval result to match Smoke topic');
      return 'debug-retrieve matched';
    });

    await runStep('SMK-08', '1-second rollback back to pre-publish revision', async () => {
      const rbRes = await fetch(`${masterUrl}/api/admin/rollback`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ revision: beforeManualPublishRev }),
      });
      assert(rbRes.status === 200, `rollback HTTP ${rbRes.status}`);
      const pubState = await (
        await fetch(`${masterUrl}/api/admin/published`, { headers: adminHeaders })
      ).json();
      assert(
        pubState.currentRevision === beforeManualPublishRev,
        `Expected currentRevision=${beforeManualPublishRev} after rollback, got ${pubState.currentRevision}`
      );
      return `rolled back ${manualPublishedRev} -> ${beforeManualPublishRev}`;
    });

    await runStep('SMK-09', 'Dashboard UI HTML & zero raw secrets in keys/overview', async () => {
      const uiRes = await fetch(`${masterUrl}/`);
      assert(uiRes.status === 200, `Dashboard HTTP ${uiRes.status}`);
      const html = await uiRes.text();
      assert(html.includes('LAN Memory'), 'Dashboard HTML missing title marker');

      const keysRes = await fetch(`${masterUrl}/api/admin/keys/overview`, {
        headers: adminHeaders,
      });
      assert(keysRes.status === 200, `keys/overview HTTP ${keysRes.status}`);
      const keysText = await keysRes.text();
      assert(
        !keysText.includes(adminToken),
        'Admin token raw secret leaked in keys/overview!'
      );
      assert(
        !/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/.test(keysText),
        'Raw sk- secret leaked in keys/overview!'
      );
      assert(
        !/\bmemt_[0-9a-f]{24,}/.test(keysText),
        'Raw memt_ device secret leaked in keys/overview!'
      );
      assert(
        !/\badm_[A-Za-z0-9_-]{24,}/.test(keysText),
        'Raw adm_ admin secret leaked in keys/overview!'
      );
      return 'ui=200, keys sanitized';
    });

    return { ok: true, steps };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      steps,
    };
  } finally {
    await stopChild(workerProc);
    await stopChild(masterProc);
    await rmDirWithRetry(sandboxRoot);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await runSandboxSmoke();
  for (const s of result.steps) {
    const tag = s.status === 'PASS' ? '[PASS]' : '[FAIL]';
    console.log(
      `${tag} ${s.id} ${s.title} (${s.durationMs}ms) - ${s.detail ?? s.error}`
    );
  }
  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(
      path.resolve(opts.jsonOut),
      JSON.stringify(result, null, 2),
      'utf8'
    );
  }
  if (!result.ok) {
    console.error(`[smoke-sandbox] FAILED: ${result.error}`);
    process.exit(1);
  }
  console.log('[smoke-sandbox] ALL CHECKS PASSED');
}
