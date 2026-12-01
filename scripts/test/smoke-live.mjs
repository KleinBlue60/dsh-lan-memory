import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function printHelp() {
  console.log(`LAN Memory Live Smoke Check (Safe Read-Only by Default)

Usage:
  node scripts/test/smoke-live.mjs [options]

Options:
  --master-url <url>     Master URL (default: auto-read from ~/.lan-memory/worker.json if present)
  --memd-url <url>       Local memd URL (default: auto-read port from ~/.lan-memory/worker.json, fallback http://127.0.0.1:7799)
  --admin-token <token>  Master Admin Token (or env MASTER_ADMIN_TOKEN)
  --allow-write          Run synthetic write/cleanup smoke against test Master (requires --admin-token; leaves rejected proposal record in staging/pending_proposals/)
  --skip-memd            Skip local memd checks
  --skip-master          Skip Master checks
  --json-out <path>      Write JSON summary report
  -h, --help             Show this help
`);
}

const KNOWN_FLAGS = new Set([
  '--master-url',
  '--memd-url',
  '--admin-token',
  '--allow-write',
  '--skip-memd',
  '--skip-master',
  '--json-out',
  '-h',
  '--help',
]);

function takeValue(argv, idx, flagName, allowDashPrefix = false) {
  const val = argv[idx + 1];
  if (
    val === undefined ||
    val === '' ||
    (!allowDashPrefix && val.startsWith('-')) ||
    (allowDashPrefix && KNOWN_FLAGS.has(val))
  ) {
    console.error(`[smoke-live] Missing value for ${flagName}`);
    process.exit(2);
  }
  return val;
}

function takeEqualsValue(arg, prefix, flagName) {
  const val = arg.slice(prefix.length);
  if (!val) {
    console.error(`[smoke-live] Missing value for ${flagName}`);
    process.exit(2);
  }
  return val;
}

function parseArgs(argv) {
  const opts = {
    masterUrl: '',
    memdUrl: '',
    adminToken: process.env.MASTER_ADMIN_TOKEN ?? '',
    allowWrite: false,
    skipMemd: false,
    skipMaster: false,
    jsonOut: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--master-url') {
      opts.masterUrl = takeValue(argv, i, '--master-url');
      i += 1;
    } else if (a.startsWith('--master-url=')) {
      opts.masterUrl = takeEqualsValue(a, '--master-url=', '--master-url');
    } else if (a === '--memd-url') {
      opts.memdUrl = takeValue(argv, i, '--memd-url');
      i += 1;
    } else if (a.startsWith('--memd-url=')) {
      opts.memdUrl = takeEqualsValue(a, '--memd-url=', '--memd-url');
    } else if (a === '--admin-token') {
      opts.adminToken = takeValue(argv, i, '--admin-token', true);
      i += 1;
    } else if (a.startsWith('--admin-token=')) {
      opts.adminToken = takeEqualsValue(a, '--admin-token=', '--admin-token');
    } else if (a === '--allow-write') {
      opts.allowWrite = true;
    } else if (a === '--skip-memd') {
      opts.skipMemd = true;
    } else if (a === '--skip-master') {
      opts.skipMaster = true;
    } else if (a === '--json-out') {
      opts.jsonOut = takeValue(argv, i, '--json-out');
      i += 1;
    } else if (a.startsWith('--json-out=')) {
      opts.jsonOut = takeEqualsValue(a, '--json-out=', '--json-out');
    } else if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else {
      console.error(`[smoke-live] Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function normalizeLoopbackHost(hostname) {
  const h = String(hostname ?? '').toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || h === '127.0.0.1'
    ? '127.0.0.1'
    : h;
}

function isSameEndpoint(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const portA = ua.port || (ua.protocol === 'https:' ? '443' : '80');
    const portB = ub.port || (ub.protocol === 'https:' ? '443' : '80');
    return (
      ua.protocol === ub.protocol &&
      portA === portB &&
      normalizeLoopbackHost(ua.hostname) === normalizeLoopbackHost(ub.hostname)
    );
  } catch {
    return a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');
  }
}

function readLocalWorkerConfig() {
  const cfgPath = path.join(os.homedir(), '.lan-memory', 'worker.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function resolveDefaultMemdUrl(workerCfg) {
  const parsedPort = Number(workerCfg?.port);
  if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
    return `http://127.0.0.1:${parsedPort}`;
  }
  return 'http://127.0.0.1:7799';
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readFirstSseEvent(url, headers, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    assert(res.status === 200, `SSE /api/admin/stream HTTP ${res.status}`);
    const reader = res.body?.getReader();
    assert(reader, 'SSE response body missing stream reader');
    let text = '';
    const dec = new TextDecoder();
    while (text.length < 4096) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      if (text.includes('event: hello')) {
        return text;
      }
    }
    throw new Error('Did not receive expected "event: hello" SSE frame');
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
}

export async function runLiveSmoke(rawOpts) {
  const mode = rawOpts.allowWrite ? 'allow-write' : 'read-only';
  const checks = [];
  const warnings = [];

  const check = async (id, title, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      checks.push({
        id,
        title,
        status: 'PASS',
        durationMs: Date.now() - t0,
        detail: detail ?? 'ok',
      });
    } catch (err) {
      checks.push({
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
    const workerCfg = readLocalWorkerConfig();
    const masterUrl = (rawOpts.masterUrl || workerCfg?.masterUrl || '')
      .trim()
      .replace(/\/$/, '');
    const memdUrl = (rawOpts.memdUrl || resolveDefaultMemdUrl(workerCfg))
      .trim()
      .replace(/\/$/, '');
    const adminToken = (rawOpts.adminToken || '').trim();

    if (rawOpts.allowWrite && rawOpts.skipMaster) {
      throw new Error('--allow-write cannot be combined with --skip-master');
    }
    if (rawOpts.allowWrite && (!masterUrl || !adminToken)) {
      throw new Error(
        '--allow-write requires both --master-url (or ~/.lan-memory/worker.json) and --admin-token / MASTER_ADMIN_TOKEN'
      );
    }

    // 1. Local memd read-only checks
    if (!rawOpts.skipMemd) {
      let memdStatus = null;
      await check('LIVE-MEMD-01', 'Local memd /local/status health', async () => {
        const res = await fetchWithTimeout(`${memdUrl}/local/status`);
        assert(res.status === 200, `/local/status HTTP ${res.status}`);
        memdStatus = await res.json();
        assert(
          typeof memdStatus.machineId === 'string' && memdStatus.machineId.length > 0,
          'Invalid machineId from memd'
        );
        if ((memdStatus.deadLetterCount ?? 0) > 0) {
          warnings.push(
            `memd deadLetterCount=${memdStatus.deadLetterCount} (inspect outbox_dead_letters)`
          );
        }
        return `url=${memdUrl}, machineId=${memdStatus.machineId}, masterOnline=${memdStatus.masterOnline}, rev=${memdStatus.currentRevision ?? 'none'}, dlq=${memdStatus.deadLetterCount ?? 0}`;
      });

      await check('LIVE-MEMD-02', 'Local memd L1 /local/memory/anchors & /probe isolation', async () => {
        const res = await fetchWithTimeout(`${memdUrl}/local/memory/anchors`);
        assert(res.status === 200, `/local/memory/anchors HTTP ${res.status}`);
        const anchors = await res.json();
        assert(Array.isArray(anchors.skills), 'anchors.skills missing');
        const rawProbeUrl =
          typeof memdStatus?.probeUrl === 'string'
            ? memdStatus.probeUrl.trim().replace(/\/+$/, '')
            : '';
        if (rawProbeUrl && !isSameEndpoint(rawProbeUrl, memdUrl)) {
          const pRes = await fetchWithTimeout(`${rawProbeUrl}/probe`);
          assert(
            pRes.status === 401,
            `Expected 401 on unsigned LAN /probe, got ${pRes.status}`
          );
          const blocked = await fetchWithTimeout(`${rawProbeUrl}/local/status`);
          assert(
            blocked.status === 403 || blocked.status === 404,
            `LAN probe port exposed /local/status (${blocked.status})`
          );
        }
        return `skills=${anchors.skills.length}, topics=${(anchors.topicCategories ?? []).length}`;
      });
    }

    // 2. Master read-only checks
    if (!rawOpts.skipMaster) {
      if (!masterUrl) {
        warnings.push(
          'No --master-url provided and no ~/.lan-memory/worker.json found; Master checks skipped.'
        );
      } else {
        await check('LIVE-MASTER-01', 'Master /health, Dashboard UI & unauth 401 guard', async () => {
          const hRes = await fetchWithTimeout(`${masterUrl}/health`);
          assert(hRes.status === 200, `/health HTTP ${hRes.status}`);
          const h = await hRes.json();
          assert(h.ok === true, '/health ok !== true');

          const unauth = await fetchWithTimeout(`${masterUrl}/api/admin/overview`);
          assert(unauth.status === 401, `Expected 401 unauth guard, got ${unauth.status}`);

          const ui = await fetchWithTimeout(`${masterUrl}/`);
          assert(ui.status === 200, `Dashboard / HTTP ${ui.status}`);
          return `masterId=${h.masterId ?? 'unknown'}`;
        });

        if (adminToken) {
          const headers = { authorization: `Bearer ${adminToken}` };

          await check('LIVE-MASTER-02', 'Admin overview, nodes, config & sleep status', async () => {
            const ovRes = await fetchWithTimeout(`${masterUrl}/api/admin/overview`, { headers });
            assert(ovRes.status === 200, `/api/admin/overview HTTP ${ovRes.status}`);
            const ov = await ovRes.json();
            const nodesRes = await fetchWithTimeout(`${masterUrl}/api/admin/nodes`, { headers });
            assert(nodesRes.status === 200, `/api/admin/nodes HTTP ${nodesRes.status}`);
            const nodes = await nodesRes.json();
            assert(Array.isArray(nodes.devices), '/api/admin/nodes missing devices array');
            const cfgRes = await fetchWithTimeout(`${masterUrl}/api/admin/config`, { headers });
            assert(cfgRes.status === 200, `/api/admin/config HTTP ${cfgRes.status}`);
            const slRes = await fetchWithTimeout(`${masterUrl}/api/admin/sleep/status`, { headers });
            assert(slRes.status === 200, `/api/admin/sleep/status HTTP ${slRes.status}`);
            return `rev=${ov.currentRevision ?? 'none'}, mode=${ov.publishAutoMode}, devices=${nodes.devices.length}, events=${ov.stats?.totalEvents ?? 0}`;
          });

          await check('LIVE-MASTER-03', 'Keys vault zero-secret-leak & L1->L4 debug-retrieve', async () => {
            const kRes = await fetchWithTimeout(`${masterUrl}/api/admin/keys/overview`, { headers });
            assert(kRes.status === 200, `/api/admin/keys/overview HTTP ${kRes.status}`);
            const kText = await kRes.text();
            assert(!kText.includes(adminToken), 'Admin token leaked in keys/overview!');
            assert(!/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/.test(kText), 'Raw sk- secret leaked in keys/overview!');
            assert(!/\bmemt_[0-9a-f]{24,}/.test(kText), 'Raw memt_ secret leaked in keys/overview!');
            assert(!/\badm_[A-Za-z0-9_-]{24,}/.test(kText), 'Raw adm_ secret leaked in keys/overview!');

            const dRes = await fetchWithTimeout(
              `${masterUrl}/api/admin/memory/debug-retrieve`,
              {
                method: 'POST',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ query: 'pitfall', maxResults: 3 }),
              }
            );
            assert(dRes.status === 200, `debug-retrieve HTTP ${dRes.status}`);
            return 'keys sanitized, debug-retrieve ok';
          });

          await check('LIVE-MASTER-04', 'Header-authenticated SSE /api/admin/stream hello frame', async () => {
            const sseText = await readFirstSseEvent(
              `${masterUrl}/api/admin/stream`,
              headers,
              5000
            );
            assert(sseText.includes('event: hello'), 'Missing SSE hello event');
            return 'hello frame received';
          });

          // 3. Explicit --allow-write synthetic probe (test environments ONLY) with cleanup
          if (rawOpts.allowWrite) {
            const stamp = Date.now();
            const testMachineId = `smoke_test_${stamp}`;
            const testSessionId = `s_smoke_live_${stamp}`;
            const testEventId = 'e_001';
            const headersJson = { ...headers, 'content-type': 'application/json' };
            let testProposalId = '';
            let registeredDevice = false;
            let ingestedEvent = false;

            try {
              await check('LIVE-WRITE-01', 'Synthetic pair -> ingest + C12 redaction -> proposal (no publish)', async () => {
                const pairCodeRes = await fetchWithTimeout(`${masterUrl}/api/admin/pair-code`, {
                  method: 'POST',
                  headers: headersJson,
                  body: JSON.stringify({ ttlSeconds: 120 }),
                });
                assert(pairCodeRes.status === 200, `pair-code HTTP ${pairCodeRes.status}`);
                const { pairingCode } = await pairCodeRes.json();

                const redeemRes = await fetchWithTimeout(`${masterUrl}/api/pair/redeem`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({
                    protocolVersion: '1.0',
                    pairingCode,
                    machineId: testMachineId,
                    role: 'worker',
                  }),
                });
                assert(redeemRes.status === 200, `redeem HTTP ${redeemRes.status}`);
                const { token: deviceToken } = await redeemRes.json();
                registeredDevice = true;

                const devHeaders = {
                  authorization: `Bearer ${deviceToken}`,
                  'content-type': 'application/json',
                };

                const ingestRes = await fetchWithTimeout(`${masterUrl}/api/events/ingest`, {
                  method: 'POST',
                  headers: devHeaders,
                  body: JSON.stringify({
                    protocolVersion: '1.0',
                    machineId: testMachineId,
                    events: [
                      {
                        schemaVersion: '1.0',
                        protocolVersion: '1.0',
                        idempotencyKey: `idem_live_smoke_${stamp}`,
                        machineId: testMachineId,
                        relayPath: [],
                        sessionId: testSessionId,
                        eventId: testEventId,
                        headId: null,
                        tailId: null,
                        tailStatus: 'DONE',
                        agentType: 'smoke-live',
                        modelId: 'smoke-test',
                        privacyScope: 'STANDARD',
                        capturedBy: 'smoke-live',
                        localStartedAt: new Date().toISOString(),
                        durationMs: 120,
                        signals: {
                          hasError: false,
                          retryCount: 0,
                          userInterrupted: false,
                          userCorrected: false,
                        },
                        steps: [
                          {
                            stepId: 'p_001',
                            kind: 'tool_result',
                            startedAt: new Date().toISOString(),
                            durationMs: 50,
                            toolName: 'smoke_check',
                            status: 'ok',
                            contentRedacted:
                              'synthetic token sk-proj-fakeLiveSmokeSecret1234567890 should be redacted',
                          },
                        ],
                      },
                    ],
                  }),
                });
                assert(ingestRes.status === 200, `ingest HTTP ${ingestRes.status}`);
                ingestedEvent = true;

                const rawRes = await fetchWithTimeout(
                  `${masterUrl}/api/admin/raw/${testMachineId}/${testSessionId}/${testEventId}`,
                  { headers }
                );
                assert(rawRes.status === 200, `admin raw GET HTTP ${rawRes.status}`);
                const rawText = await rawRes.text();
                assert(
                  !rawText.includes('sk-proj-fakeLiveSmokeSecret1234567890'),
                  'Live Master failed C12 redaction on ingested event!'
                );
                assert(rawText.includes('[REDACTED:API_KEY]'), 'Missing redaction marker on live Master');

                // POST /api/admin/proposals only stores a pending proposal in staging/pending_proposals/ (never publishes).
                const propRes = await fetchWithTimeout(`${masterUrl}/api/admin/proposals`, {
                  method: 'POST',
                  headers: headersJson,
                  body: JSON.stringify({
                    proposalId: `prop_smoke_live_${stamp}`,
                    kind: 'skill_base',
                    title: 'Live Smoke Synthetic Proposal (Auto-Rejected)',
                    summary: 'Created by smoke-live --allow-write and immediately rejected during cleanup.',
                    content: '# Smoke Synthetic\nTemporary proposal.',
                    featureTags: ['smoke-live'],
                    targetPath: `skills/smoke-live-${stamp}/base.md`,
                    operation: 'upsert',
                    status: 'pending',
                    createdAt: new Date().toISOString(),
                    evidenceRefs: [
                      {
                        machineId: testMachineId,
                        sessionId: testSessionId,
                        eventId: testEventId,
                      },
                    ],
                    confidence: 0.5,
                  }),
                });
                assert(propRes.status === 200 || propRes.status === 201, `admin proposal POST HTTP ${propRes.status}`);
                const propJson = await propRes.json();
                testProposalId = propJson.proposalId ?? `prop_smoke_live_${stamp}`;
                return `machine=${testMachineId}, event=${testEventId}, proposal=${testProposalId}`;
              });
            } finally {
              const runCleanup = async (label, url, init) => {
                try {
                  const res = await fetchWithTimeout(url, init);
                  if (!res.ok) {
                    warnings.push(`cleanup(${label}) returned HTTP ${res.status}`);
                  }
                } catch (err) {
                  warnings.push(
                    `cleanup(${label}) failed: ${err instanceof Error ? err.message : String(err)}`
                  );
                }
              };

              if (testProposalId) {
                await runCleanup(
                  'reject-proposal',
                  `${masterUrl}/api/admin/proposals/${encodeURIComponent(testProposalId)}/review`,
                  {
                    method: 'POST',
                    headers: headersJson,
                    body: JSON.stringify({
                      decision: 'rejected',
                      reviewNote: 'smoke-live auto-cleanup',
                    }),
                  }
                );
              }
              if (ingestedEvent) {
                await runCleanup(
                  'soft-delete-session',
                  `${masterUrl}/api/admin/sessions/lifecycle`,
                  {
                    method: 'POST',
                    headers: headersJson,
                    body: JSON.stringify({
                      machineId: testMachineId,
                      sessionId: testSessionId,
                      state: 'deleted',
                      note: 'smoke-live auto-cleanup',
                    }),
                  }
                );
              }
              if (registeredDevice) {
                await runCleanup(
                  'revoke-device',
                  `${masterUrl}/api/admin/nodes/${encodeURIComponent(testMachineId)}/revoke`,
                  { method: 'POST', headers }
                );
                await runCleanup(
                  'delete-device',
                  `${masterUrl}/api/admin/nodes/${encodeURIComponent(testMachineId)}`,
                  { method: 'DELETE', headers }
                );
              }
            }
          }
        } else {
          warnings.push(
            'No --admin-token / MASTER_ADMIN_TOKEN provided; authenticated Admin API & SSE checks skipped.'
          );
        }
      }
    }

    if (checks.length === 0) {
      return {
        ok: false,
        mode,
        error:
          'No smoke checks were executed (all targets were skipped or unconfigured; provide --master-url or omit --skip-memd/--skip-master).',
        checks,
        warnings,
      };
    }

    return { ok: true, mode, checks, warnings };
  } catch (err) {
    return {
      ok: false,
      mode,
      error: err instanceof Error ? err.message : String(err),
      checks,
      warnings,
    };
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const result = await runLiveSmoke(opts);
  for (const c of result.checks) {
    const tag = c.status === 'PASS' ? '[PASS]' : '[FAIL]';
    console.log(
      `${tag} ${c.id} ${c.title} (${c.durationMs}ms) - ${c.detail ?? c.error}`
    );
  }
  for (const w of result.warnings) {
    console.log(`[WARN] ${w}`);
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
    console.error(`[smoke-live] FAILED: ${result.error}`);
    process.exit(1);
  }
  console.log(`[smoke-live] COMPLETED (${result.mode})`);
}
