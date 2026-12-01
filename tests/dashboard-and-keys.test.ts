import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { EventRecord, LlmService } from '@lan-memory/protocol';
import { PROTOCOL_VERSION } from '@lan-memory/protocol';
import { BaselineRedactor, formatLocalDate } from '@lan-memory/core-kernel';
import {
  DASHBOARD_HTML,
  MasterServer,
  isTeacherConfigActive,
  type MasterRuntimeConfig,
} from '@lan-memory/master';
import { SleepDistiller } from '@lan-memory/plugin-sleep-distiller';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMasterConfig(dir: string, adminToken = 'adm_initial_secret_token_2026') {
  return {
    masterId: 'nas-ui-test',
    host: '127.0.0.1',
    port: 0,
    adminToken,
    nvmeDir: path.join(dir, 'nvme'),
    rawDir: path.join(dir, 'raw'),
    stagingDir: path.join(dir, 'staging'),
    publishedDir: path.join(dir, 'published'),
  };
}

describe('Dashboard Observability, Sleep Controls & Key/Credential Management', () => {
  it('manages multiple Teacher LLM API key profiles with hot-reload, live connectivity test, SSRF guard, and zero raw secret leaks', async () => {
    const dir = makeTempDir('lan-mem-keys-teacher-');
    const SECRET_A = 'sk-deepseek-SUPERSECRET-ALPHA-9999';
    const SECRET_B = 'sk-openai-SUPERSECRET-BETA-8888';

    // Real local mock OpenAI-compatible Teacher API endpoint
    let lastAuthHeader = '';
    const mockUpstream = http.createServer(async (req, res) => {
      lastAuthHeader = String(req.headers.authorization ?? '');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        model?: string;
      };
      if (lastAuthHeader.includes('BAD_ECHO_KEY')) {
        // Misbehaving upstream echoes secret key back in error text!
        res.writeHead(401, { 'content-type': 'text/plain' });
        res.end(`Unauthorized: invalid key ${lastAuthHeader}`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model ?? 'mock',
          choices: [{ message: { content: 'OK' } }],
        })
      );
    });
    await new Promise<void>((r) => mockUpstream.listen(0, '127.0.0.1', r));
    const upPort = (mockUpstream.address() as { port: number }).port;
    const mockBaseUrl = `http://127.0.0.1:${upPort}/v1`;

    const master = new MasterServer(makeMasterConfig(dir));
    const reloads: MasterRuntimeConfig[] = [];
    master.registerConfigReloadHandler((cfg) => {
      reloads.push(cfg);
    });
    await master.start();

    const adminHeaders = {
      authorization: 'Bearer adm_initial_secret_token_2026',
      'content-type': 'application/json',
    };

    try {
      // 1. Add Profile A (activated)
      const addA = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'DeepSeek 主力',
          provider: 'deepseek',
          baseUrl: mockBaseUrl,
          apiKey: SECRET_A,
          model: 'deepseek-reasoner',
          inputUsdPerMillion: 0.55,
          outputUsdPerMillion: 2.19,
          activate: true,
        }),
      });
      expect(addA.status).toBe(201);
      const addAText = await addA.text();
      expect(addAText).not.toContain(SECRET_A);
      const addAJson = JSON.parse(addAText) as {
        profile: { id: string; apiKeyMasked: string; keyFingerprint: string; isActive: boolean };
        activeTeacherProfileId: string;
      };
      expect(addAJson.profile.isActive).toBe(true);
      expect(addAJson.profile.apiKeyMasked).toBe('sk-d****9999');
      expect(addAJson.profile.keyFingerprint.length).toBe(12);
      expect(reloads[reloads.length - 1].teacherApiKey).toBe(SECRET_A);

      // 2. Add Profile B (not activated)
      const addB = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'OpenAI 备用',
          provider: 'openai',
          baseUrl: mockBaseUrl,
          apiKey: SECRET_B,
          model: 'gpt-4o-mini',
          activate: false,
        }),
      });
      expect(addB.status).toBe(201);
      const addBJson = (await addB.json()) as {
        profile: { id: string; isActive: boolean };
        activeTeacherProfileId: string;
      };
      expect(addBJson.profile.isActive).toBe(false);
      expect(addBJson.activeTeacherProfileId).toBe(addAJson.profile.id);

      // 3. Edit Profile A WITHOUT providing apiKey -> must preserve SECRET_A!
      const editA = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          id: addAJson.profile.id,
          name: 'DeepSeek 主力 (已更新)',
          baseUrl: mockBaseUrl,
          model: 'deepseek-chat',
          activate: true,
        }),
      });
      expect(editA.status).toBe(200);
      expect(reloads[reloads.length - 1].teacherApiKey).toBe(SECRET_A);
      expect(reloads[reloads.length - 1].teacherModel).toBe('deepseek-chat');

      // 4. Live connectivity test using saved profileId (no raw key sent from client!)
      const testOk = await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ profileId: addAJson.profile.id }),
      });
      expect(testOk.status).toBe(200);
      const testOkJson = (await testOk.json()) as {
        ok: boolean;
        latencyMs: number;
        replyPreview?: string;
      };
      expect(testOkJson.ok).toBe(true);
      expect(testOkJson.replyPreview).toBe('OK');
      expect(lastAuthHeader).toBe(`Bearer ${SECRET_A}`);

      // 5. Live connectivity test failure with upstream echoing key -> secret MUST be redacted!
      const BAD_KEY = 'sk-BAD_ECHO_KEY_999988887777';
      const testFail = await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          baseUrl: mockBaseUrl,
          apiKey: BAD_KEY,
          model: 'gpt-4o-mini',
        }),
      });
      expect(testFail.status).toBe(200);
      const testFailText = await testFail.text();
      expect(testFailText).not.toContain(BAD_KEY);
      const testFailJson = JSON.parse(testFailText) as { ok: boolean; status: number; error: string };
      expect(testFailJson.ok).toBe(false);
      expect(testFailJson.status).toBe(401);

      // 6. Reject unsafe Base URL schemes / embedded credentials
      for (const badUrl of [
        'file:///etc/passwd',
        'ftp://example.com/v1',
        'http://user:pass@127.0.0.1:8080/v1',
        'https://api.openai.com/v1?secret=1',
      ]) {
        const badRes = await fetch(`${master.url}/api/admin/keys/teacher`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: 'Bad URL',
            baseUrl: badUrl,
            apiKey: 'sk-test-1234567890',
            model: 'gpt-4o-mini',
          }),
        });
        expect(badRes.status).toBe(400);
      }

      // 7. Zero raw secrets in ALL GET endpoints
      for (const ep of [
        '/api/admin/keys/overview',
        '/api/admin/config',
        '/api/admin/overview',
        '/api/admin/sleep/status',
      ]) {
        const bodyText = await (
          await fetch(`${master.url}${ep}`, { headers: adminHeaders })
        ).text();
        expect(bodyText).not.toContain(SECRET_A);
        expect(bodyText).not.toContain(SECRET_B);
        expect(bodyText).not.toContain('adm_initial_secret_token_2026');
      }

      // 8. Activate Profile B -> Deactivate ('none') -> Delete Profile B
      const actB = await fetch(
        `${master.url}/api/admin/keys/teacher/${encodeURIComponent(addBJson.profile.id)}/activate`,
        { method: 'POST', headers: adminHeaders, body: '{}' }
      );
      expect(actB.status).toBe(200);
      expect(reloads[reloads.length - 1].teacherApiKey).toBe(SECRET_B);

      const deact = await fetch(
        `${master.url}/api/admin/keys/teacher/none/activate`,
        { method: 'POST', headers: adminHeaders, body: '{}' }
      );
      expect(deact.status).toBe(200);
      expect(reloads[reloads.length - 1].teacherApiKey).toBe('');
      expect(reloads[reloads.length - 1].teacherApiBaseUrl).toBe('');

      // Re-activate B then delete B -> falls back to A!
      await fetch(
        `${master.url}/api/admin/keys/teacher/${encodeURIComponent(addBJson.profile.id)}/activate`,
        { method: 'POST', headers: adminHeaders, body: '{}' }
      );
      const delB = await fetch(
        `${master.url}/api/admin/keys/teacher/${encodeURIComponent(addBJson.profile.id)}`,
        { method: 'DELETE', headers: adminHeaders }
      );
      expect(delB.status).toBe(200);
      const delBJson = (await delB.json()) as { activeTeacherProfileId: string };
      expect(delBJson.activeTeacherProfileId).toBe(addAJson.profile.id);
      expect(reloads[reloads.length - 1].teacherApiKey).toBe(SECRET_A);
    } finally {
      await master.stop();
      await new Promise<void>((r) => mockUpstream.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('manages Worker device tokens, pairing code revocation, token rotation (preserving C01), and Master Admin Token safe rotation/persistence/recovery', async () => {
    const dir = makeTempDir('lan-mem-keys-auth-');
    const INITIAL_ADMIN = 'adm_initial_secret_token_2026';
    const master1 = new MasterServer(makeMasterConfig(dir, INITIAL_ADMIN));
    await master1.start();

    const makeHeaders = (tok: string) => ({
      authorization: `Bearer ${tok}`,
      'content-type': 'application/json',
    });

    try {
      // === Part A: Pairing Code Revocation & Worker Token Rotation ===
      const pair1Res = await fetch(`${master1.url}/api/admin/pair-code`, {
        method: 'POST',
        headers: makeHeaders(INITIAL_ADMIN),
        body: JSON.stringify({ ttlSeconds: 1800 }),
      });
      expect(pair1Res.status).toBe(200);
      const pair1 = (await pair1Res.json()) as { pairingCode: string; expiresAt: string };

      const keysOv1 = (await (
        await fetch(`${master1.url}/api/admin/keys/overview`, {
          headers: makeHeaders(INITIAL_ADMIN),
        })
      ).json()) as {
        pairingCodes: Array<{ codeFingerprint: string; status: string }>;
      };
      // Raw pairing code is NEVER returned by GET
      expect(JSON.stringify(keysOv1)).not.toContain(pair1.pairingCode);
      expect(keysOv1.pairingCodes[0].status).toBe('active');

      // Revoke active pairing code -> redemption must FAIL
      const revPairRes = await fetch(
        `${master1.url}/api/admin/keys/pairing-codes/revoke`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: JSON.stringify({ codeFingerprint: keysOv1.pairingCodes[0].codeFingerprint }),
        }
      );
      expect(revPairRes.status).toBe(200);

      const badRedeem = await fetch(`${master1.url}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: pair1.pairingCode,
          machineId: 'm_should_fail',
        }),
      });
      expect(badRedeem.status).toBe(400);

      // Pair a real worker device
      const pair2 = master1.auth.issuePairingCode(600);
      const redeem2 = await fetch(`${master1.url}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: pair2.pairingCode,
          machineId: 'm_worker_rot',
        }),
      });
      expect(redeem2.status).toBe(200);
      const dev1 = (await redeem2.json()) as { token: string };

      // Rotate device token -> old token immediately rejected, new token works & enforces C01 machineId binding!
      const rotDevRes = await fetch(
        `${master1.url}/api/admin/nodes/m_worker_rot/rotate-token`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: '{}',
        }
      );
      expect(rotDevRes.status).toBe(200);
      const rotDev = (await rotDevRes.json()) as { token: string; tokenFingerprint: string };
      expect(rotDev.token).toMatch(/^memt_/);
      expect(rotDev.token).not.toBe(dev1.token);

      const oldHb = await fetch(`${master1.url}/api/heartbeat`, {
        method: 'POST',
        headers: makeHeaders(dev1.token),
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_worker_rot',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        }),
      });
      expect(oldHb.status).toBe(403);

      const newHb = await fetch(`${master1.url}/api/heartbeat`, {
        method: 'POST',
        headers: makeHeaders(rotDev.token),
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_worker_rot',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        }),
      });
      expect(newHb.status).toBe(200);

      // C01 machineId spoofing still blocked with rotated token!
      const spoofHb = await fetch(`${master1.url}/api/heartbeat`, {
        method: 'POST',
        headers: makeHeaders(rotDev.token),
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_other_machine',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        }),
      });
      expect(spoofHb.status).toBe(403);

      // Cannot delete an active (unrevoked) device (409), MUST revoke first
      const delActive = await fetch(`${master1.url}/api/admin/nodes/m_worker_rot`, {
        method: 'DELETE',
        headers: makeHeaders(INITIAL_ADMIN),
      });
      expect(delActive.status).toBe(409);

      await fetch(`${master1.url}/api/admin/nodes/m_worker_rot/revoke`, {
        method: 'POST',
        headers: makeHeaders(INITIAL_ADMIN),
        body: '{}',
      });
      const delRevoked = await fetch(`${master1.url}/api/admin/nodes/m_worker_rot`, {
        method: 'DELETE',
        headers: makeHeaders(INITIAL_ADMIN),
      });
      expect(delRevoked.status).toBe(200);

      // Rotating nonexistent device -> 404
      const rotMissing = await fetch(
        `${master1.url}/api/admin/nodes/m_nonexistent/rotate-token`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: '{}',
        }
      );
      expect(rotMissing.status).toBe(404);

      // === Part B: Master Admin Token Safe Rotation, Persistence & Emergency Recovery ===
      // Wrong currentToken -> 403
      const badCurrent = await fetch(
        `${master1.url}/api/admin/keys/admin-token/rotate`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: JSON.stringify({ currentToken: 'wrong-token', generateRandom: true }),
        }
      );
      expect(badCurrent.status).toBe(403);

      // Weak / short newToken -> 400
      const weakNew = await fetch(
        `${master1.url}/api/admin/keys/admin-token/rotate`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: JSON.stringify({ currentToken: INITIAL_ADMIN, newToken: 'short' }),
        }
      );
      expect(weakNew.status).toBe(400);

      // Valid random rotation -> old token rejected, new token works, disk stores HASH ONLY!
      const rotAdmRes = await fetch(
        `${master1.url}/api/admin/keys/admin-token/rotate`,
        {
          method: 'POST',
          headers: makeHeaders(INITIAL_ADMIN),
          body: JSON.stringify({ currentToken: INITIAL_ADMIN, generateRandom: true }),
        }
      );
      expect(rotAdmRes.status).toBe(200);
      const rotAdm = (await rotAdmRes.json()) as { newToken: string; source: string };
      expect(rotAdm.newToken).toMatch(/^adm_[0-9a-f]{48}$/);
      expect(rotAdm.source).toBe('persisted');

      const adminAuthDisk = fs.readFileSync(
        path.join(dir, 'nvme', 'admin-auth.json'),
        'utf8'
      );
      expect(adminAuthDisk).not.toContain(rotAdm.newToken);
      expect(adminAuthDisk).not.toContain(INITIAL_ADMIN);

      const oldAdmCheck = await fetch(`${master1.url}/api/admin/overview`, {
        headers: makeHeaders(INITIAL_ADMIN),
      });
      expect(oldAdmCheck.status).toBe(401);

      const newAdmCheck = await fetch(`${master1.url}/api/admin/overview`, {
        headers: makeHeaders(rotAdm.newToken),
      });
      expect(newAdmCheck.status).toBe(200);

      await master1.stop();

      // Restart with SAME .env token -> rotated token MUST persist across container restart!
      const master2 = new MasterServer(makeMasterConfig(dir, INITIAL_ADMIN));
      await master2.start();
      try {
        expect(
          (await fetch(`${master2.url}/api/admin/overview`, { headers: makeHeaders(INITIAL_ADMIN) })).status
        ).toBe(401);
        expect(
          (await fetch(`${master2.url}/api/admin/overview`, { headers: makeHeaders(rotAdm.newToken) })).status
        ).toBe(200);

        // Reset back to .env token -> original token works again!
        const resetRes = await fetch(
          `${master2.url}/api/admin/keys/admin-token/reset-env`,
          {
            method: 'POST',
            headers: makeHeaders(rotAdm.newToken),
            body: JSON.stringify({ currentToken: rotAdm.newToken }),
          }
        );
        expect(resetRes.status).toBe(200);
        expect(
          (await fetch(`${master2.url}/api/admin/overview`, { headers: makeHeaders(INITIAL_ADMIN) })).status
        ).toBe(200);

        // Rotate again to test emergency lockout recovery via .env change
        const rot2 = (await (
          await fetch(`${master2.url}/api/admin/keys/admin-token/rotate`, {
            method: 'POST',
            headers: makeHeaders(INITIAL_ADMIN),
            body: JSON.stringify({
              currentToken: INITIAL_ADMIN,
              newToken: 'adm_rotated_custom_secret_2026_v2',
            }),
          })
        ).json()) as { newToken: string };
        expect(rot2.newToken).toBe('adm_rotated_custom_secret_2026_v2');
      } finally {
        await master2.stop();
      }

      // Emergency recovery: operator updates .env MASTER_ADMIN_TOKEN -> new env token takes over cleanly!
      const EMERGENCY_ENV = 'adm_emergency_recovery_env_2026';
      const master3 = new MasterServer(makeMasterConfig(dir, EMERGENCY_ENV));
      await master3.start();
      try {
        expect(
          (await fetch(`${master3.url}/api/admin/overview`, { headers: makeHeaders(EMERGENCY_ENV) })).status
        ).toBe(200);
        expect(
          (await fetch(`${master3.url}/api/admin/overview`, { headers: makeHeaders('adm_rotated_custom_secret_2026_v2') })).status
        ).toBe(401);
        expect(fs.existsSync(path.join(dir, 'nvme', 'admin-auth.json'))).toBe(false);
      } finally {
        await master3.stop();
      }
    } finally {
      await master1.stop().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves rich observability analytics, event filters, redacted sleep run history, and XSS-safe Dashboard UI', async () => {
    const dir = makeTempDir('lan-mem-obs-ui-');
    const ADMIN = 'adm_obs_secret_token_2026';
    const master = new MasterServer({
      ...makeMasterConfig(dir, ADMIN),
      publishAutoMode: 'manual',
    });
    await master.start();

    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    try {
      const today = formatLocalDate();
      const mkEvent = (overrides: Partial<EventRecord>): EventRecord => ({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: `m_pc1__s_1__${overrides.eventId ?? 'e_001'}`,
        machineId: 'm_pc1',
        relayPath: ['m_pc1'],
        sessionId: 's_1',
        eventId: 'e_001',
        headId: null,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'antigravity',
        modelId: 'gemini-2.5-pro',
        privacyScope: 'STANDARD',
        capturedBy: 'plugin-antigravity',
        localStartedAt: `${today}T09:00:00.000Z`,
        durationMs: 420,
        signals: {
          hasError: false,
          retryCount: 0,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'p_001',
            kind: 'user_input',
            startedAt: new Date().toISOString(),
            durationMs: 10,
            contentRedacted: '排查 Docker 端口映射冲突',
          },
        ],
        ...overrides,
      });

      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_pc1',
        events: [
          mkEvent({
            eventId: 'e_001',
            idempotencyKey: 'm_pc1__s_1__e_001',
            agentType: 'antigravity',
            signals: { hasError: true, retryCount: 1, userInterrupted: false, userCorrected: false },
            steps: [
              {
                stepId: 'p_001',
                kind: 'tool_call',
                startedAt: new Date().toISOString(),
                durationMs: 220,
                toolName: 'docker_compose',
                status: 'error',
                errorMessage: 'bind: address already in use 7788',
              },
            ],
          }),
          mkEvent({
            eventId: 'e_002',
            idempotencyKey: 'm_pc1__s_1__e_002',
            agentType: 'dsh',
            headId: 'hk_missing_upstream',
            privacyScope: 'LOCAL_ONLY',
            capturedBy: 'plugin-dsh',
          }),
          mkEvent({
            eventId: 'e_003',
            idempotencyKey: 'm_pc1__s_1__e_003',
            agentType: 'learn',
            capturedBy: 'explicit-learn',
            steps: [
              {
                stepId: 'p_001',
                kind: 'assistant_text',
                startedAt: new Date().toISOString(),
                durationMs: 1,
                contentRedacted: '# [/learn] 绿联 NAS 端口避坑',
              },
            ],
          }),
        ],
      });

      // Attach a SleepDistiller with a failing Teacher LLM that leaks a key in its error -> must be redacted in history!
      const LEAKED_TEACHER_KEY = 'sk-proj-LEAKED_SLEEP_ERR_99999999';
      const failingLlm: LlmService = {
        providerName: 'failing-teacher',
        async complete() {
          throw new Error(`HTTP 401 invalid bearer ${LEAKED_TEACHER_KEY}`);
        },
      };
      const distiller = new SleepDistiller(master, { llm: failingLlm });
      master.registerSleepRunner((opts) =>
        distiller.runNightlyConsolidation({
          day: opts.day ?? today,
          force: opts.force,
          reprocess: opts.reprocess,
        })
      );

      const sleepRunRes = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ day: today, force: true }),
      });
      expect(sleepRunRes.status).toBe(200);
      const sleepRunText = await sleepRunRes.text();
      expect(sleepRunText).not.toContain(LEAKED_TEACHER_KEY);

      // Check GET /api/admin/sleep/status history & redaction
      const sleepStatusText = await (
        await fetch(`${master.url}/api/admin/sleep/status`, { headers: adminHeaders })
      ).text();
      expect(sleepStatusText).not.toContain(LEAKED_TEACHER_KEY);
      const sleepStatus = JSON.parse(sleepStatusText) as {
        enabled: boolean;
        history: Array<{ totalEvents: number; proposalsCreatedCount: number; teacherErrors?: string[] }>;
      };
      expect(sleepStatus.enabled).toBe(true);
      expect(sleepStatus.history.length).toBe(1);
      expect(sleepStatus.history[0].totalEvents).toBe(3);
      expect(sleepStatus.history[0].proposalsCreatedCount).toBeGreaterThanOrEqual(4);
      expect(sleepStatus.history[0].teacherErrors?.length).toBeGreaterThan(0);

      // Check enriched GET /api/admin/overview observability metrics
      const ov = (await (
        await fetch(`${master.url}/api/admin/overview`, { headers: adminHeaders })
      ).json()) as {
        pipeline: {
          totalEvents: number;
          errorEvents: number;
          localOnlyEvents: number;
          pendingLinks: number;
          distilledEvents: number;
          byAgentType: Array<{ agentType: string; total: number }>;
          byMachine: Array<{ machineId: string; total: number }>;
          dailyTrend: Array<{ day: string; total: number }>;
        };
        proposalCounts: { pending: number };
        sleepState: { lastRun: { status: string } | null };
      };
      expect(ov.pipeline.totalEvents).toBe(3);
      expect(ov.pipeline.errorEvents).toBe(1);
      expect(ov.pipeline.localOnlyEvents).toBe(1);
      expect(ov.pipeline.pendingLinks).toBe(1);
      expect(ov.pipeline.distilledEvents).toBe(1);
      expect(ov.pipeline.dailyTrend.length).toBe(14);
      expect(ov.pipeline.byAgentType.map((a) => a.agentType).sort()).toEqual([
        'antigravity',
        'dsh',
        'learn',
      ]);
      expect(ov.proposalCounts.pending).toBeGreaterThanOrEqual(4);
      expect(ov.sleepState.lastRun?.status).toBe('completed');

      // Check enhanced GET /api/admin/events filters & /api/admin/raw lookup
      const onlyErr = (await (
        await fetch(`${master.url}/api/admin/events?onlyErrors=1`, { headers: adminHeaders })
      ).json()) as { events: Array<{ event: { eventId: string } }> };
      expect(onlyErr.events.map((e) => e.event.eventId)).toEqual(['e_001']);

      const onlyLocal = (await (
        await fetch(`${master.url}/api/admin/events?onlyLocalOnly=1`, { headers: adminHeaders })
      ).json()) as { events: Array<{ event: { eventId: string } }> };
      expect(onlyLocal.events.map((e) => e.event.eventId)).toEqual(['e_002']);

      const onlyPending = (await (
        await fetch(`${master.url}/api/admin/events?onlyPendingLink=1`, { headers: adminHeaders })
      ).json()) as { events: Array<{ event: { eventId: string } }> };
      expect(onlyPending.events.map((e) => e.event.eventId)).toEqual(['e_002']);

      const searchQ = (await (
        await fetch(`${master.url}/api/admin/events?q=${encodeURIComponent('7788')}`, { headers: adminHeaders })
      ).json()) as { events: Array<{ event: { eventId: string } }> };
      expect(searchQ.events.map((e) => e.event.eventId)).toEqual(['e_001']);

      const rawEvRes = await fetch(`${master.url}/api/admin/raw/m_pc1/s_1/e_001`, {
        headers: adminHeaders,
      });
      expect(rawEvRes.status).toBe(200);

      // === Dashboard HTML Structural & Runtime XSS Safety Checks ===
      const htmlHome = await (await fetch(`${master.url}/`)).text();
      const htmlReview = await (await fetch(`${master.url}/review`)).text();
      expect(htmlHome).toBe(DASHBOARD_HTML);
      expect(htmlReview).toBe(DASHBOARD_HTML);

      // Persistent prominent 「手动触发睡眠整理」 CTA & key management tab exist
      expect(DASHBOARD_HTML).toContain('id="headerSleepBtn"');
      expect(DASHBOARD_HTML).toContain('手动触发睡眠整理');
      expect(DASHBOARD_HTML).toContain('id="sleepModal"');
      expect(DASHBOARD_HTML).toContain('data-tab="keys"');
      expect(DASHBOARD_HTML).toContain('id="teacherProfilesList"');
      expect(DASHBOARD_HTML).toContain('id="rotCurrentToken"');

      // Zero inline onclick="..." attributes (100% delegated data-action handlers)
      expect(DASHBOARD_HTML).not.toMatch(/\sonclick=/i);

      // Minimalist vector-only UI: inline SVG symbol sprite present, zero emojis anywhere
      expect(DASHBOARD_HTML).toContain('id="iconSprite"');
      expect(DASHBOARD_HTML).toContain('function ico(');
      expect(DASHBOARD_HTML).toContain('id="branchTimelineCard"');
      expect(DASHBOARD_HTML).toContain('id="btStage"');
      expect(DASHBOARD_HTML).toContain('id="btPopover"');
      expect(DASHBOARD_HTML).toContain('id="btMinimap"');
      expect(DASHBOARD_HTML).toContain('bt-flow');
      expect(DASHBOARD_HTML).toContain('bt-ripple');
      expect(DASHBOARD_HTML).not.toMatch(/[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F]/u);
      expect(DASHBOARD_HTML).not.toMatch(/%F0%9F/i);

      // Execute dashboard client helper functions in sandboxed VM to prove XSS safety & Markdown rendering!
      const scriptMatch = DASHBOARD_HTML.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).toBeTruthy();
      expect(() => new Function(scriptMatch![1])).not.toThrow();

      const helperSlice = scriptMatch![1].slice(
        scriptMatch![1].indexOf('function esc(s)'),
        scriptMatch![1].indexOf('async function api(')
      );
      const sandbox: Record<string, unknown> = {
        resultEsc: '',
        resultMdXss: '',
        resultMdValid: '',
      };
      vm.runInNewContext(
        `${helperSlice}
         resultEsc = esc("<script>alert('x')</script>&\\"");
         resultMdXss = renderMarkdownSafe("# Title\\n<script>alert(1)</script>\\n<img src=x onerror=alert(1)>\\n[bad](javascript:alert(1))\\n[break](https://example.com\\"onclick=\\"alert(1))\\n[star](https://example.com/*x*y)\\n[code](https://example.com/\`foo\`)");
         resultMdValid = renderMarkdownSafe("# 避坑指南\\n- 使用 **pnpm** 运行 \`vitest\`\\n[文档](https://example.com/docs)");`,
        sandbox
      );

      expect(sandbox.resultEsc).toBe(
        '&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;&quot;'
      );
      const mdXss = String(sandbox.resultMdXss);
      expect(mdXss).not.toContain('<script>');
      expect(mdXss).not.toContain('<img');
      expect(mdXss).not.toContain('href="javascript:');
      expect(mdXss).not.toContain('href="https://example.com"onclick=');
      expect(mdXss).not.toContain('<em>x</em>');
      expect(mdXss).not.toContain('href="https://example.com/<code>');
      expect(mdXss).toContain('href="https://example.com/*x*y"');
      expect(mdXss).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

      const mdValid = String(sandbox.resultMdValid);
      expect(mdValid).toContain('<h1>避坑指南</h1>');
      expect(mdValid).toContain('<strong>pnpm</strong>');
      expect(mdValid).toContain('<code>vitest</code>');
      expect(mdValid).toContain('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">文档</a>');
    } finally {
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hardens key/credential edge cases: adm_* C12/C14 redaction, keyless local Ollama, cross-origin test guard, pairing revoked vs expired audit, rate clearing, revoked probe 409 & sleep concurrency', async () => {
    const dir = makeTempDir('lan-mem-hardening-');
    const ADMIN = 'adm_hardening_secret_token_2026';
    let lastAuthHeader: string | undefined;

    const mockLocalOllama = http.createServer(async (req, res) => {
      lastAuthHeader = req.headers.authorization;
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'qwen2.5:14b',
          choices: [{ message: { content: 'OK' } }],
        })
      );
    });
    await new Promise<void>((r) => mockLocalOllama.listen(0, '127.0.0.1', r));
    const ollamaPort = (mockLocalOllama.address() as { port: number }).port;
    const ollamaBaseUrl = `http://127.0.0.1:${ollamaPort}/v1`;

    const master = new MasterServer(makeMasterConfig(dir, ADMIN));
    await master.start();

    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    try {
      // 1. C12/C14: Randomly rotated adm_<48 hex> Master Admin Token MUST be caught by BaselineRedactor
      const redactor = new BaselineRedactor();
      const sampleRotatedAdmin = 'adm_0123456789abcdef0123456789abcdef0123456789abcdef';
      expect(redactor.redactString(`token is ${sampleRotatedAdmin}`)).toBe(
        'token is [REDACTED:API_KEY]'
      );
      expect(redactor.detectPotentialLeak(sampleRotatedAdmin)).toContain('known-api-keys');

      // 2. Keyless local Ollama profile works end-to-end (save, active status, live test without Authorization header, trailing /chat/completions stripped)
      const addLocal = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: '本地 Ollama',
          provider: 'local',
          baseUrl: `${ollamaBaseUrl}/chat/completions`,
          model: 'qwen2.5:14b',
          inputUsdPerMillion: 0,
          outputUsdPerMillion: 0,
          activate: true,
        }),
      });
      expect(addLocal.status).toBe(201);
      const localJson = (await addLocal.json()) as {
        profile: { id: string; baseUrl: string; canRun: boolean; hasApiKey: boolean };
      };
      expect(localJson.profile.baseUrl).toBe(ollamaBaseUrl);
      expect(localJson.profile.hasApiKey).toBe(false);
      expect(localJson.profile.canRun).toBe(true);
      expect(isTeacherConfigActive(master.loadRuntimeConfig())).toBe(true);

      const cfgRes = (await (
        await fetch(`${master.url}/api/admin/config`, { headers: adminHeaders })
      ).json()) as { teacherActive: boolean; activeTeacherProvider: string };
      expect(cfgRes.teacherActive).toBe(true);
      expect(cfgRes.activeTeacherProvider).toBe('local');

      const sleepStatusLocal = (await (
        await fetch(`${master.url}/api/admin/sleep/status`, { headers: adminHeaders })
      ).json()) as { teacherMode: string };
      expect(sleepStatusLocal.teacherMode).toBe('llm');

      const testLocal = await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ profileId: localJson.profile.id }),
      });
      expect(testLocal.status).toBe(200);
      const testLocalJson = (await testLocal.json()) as { ok: boolean };
      expect(testLocalJson.ok).toBe(true);
      expect(lastAuthHeader).toBeUndefined();

      // 3. Cross-origin key leak prevention + unsaved draft must NOT overwrite saved profile test metadata
      const addCloud = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          name: 'Cloud Keyed',
          provider: 'openai',
          baseUrl: ollamaBaseUrl,
          apiKey: 'sk-saved-secret-key-123456789012',
          model: 'gpt-4o-mini',
          inputUsdPerMillion: 0.15,
          outputUsdPerMillion: 0.6,
          activate: true,
        }),
      });
      const cloudId = ((await addCloud.json()) as { profile: { id: string } }).profile.id;

      // Test saved profile first so lastTestOk = true is recorded
      await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ profileId: cloudId }),
      });

      // Attempt to test a DIFFERENT baseUrl using saved profileId without supplying a new apiKey -> 400 blocked!
      const crossOriginAttempt = await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          profileId: cloudId,
          baseUrl: 'http://127.0.0.1:1/v1',
          model: 'gpt-4o-mini',
        }),
      });
      expect(crossOriginAttempt.status).toBe(400);

      // Test an unsaved draft with different model -> must NOT overwrite saved profile's lastTestedAt/lastTestOk
      const beforeOv = (await (
        await fetch(`${master.url}/api/admin/keys/overview`, { headers: adminHeaders })
      ).json()) as { teacherProfiles: Array<{ id: string; lastTestedAt?: string; lastTestOk?: boolean }> };
      const savedBefore = beforeOv.teacherProfiles.find((p) => p.id === cloudId)!;
      expect(savedBefore.lastTestOk).toBe(true);

      await fetch(`${master.url}/api/admin/keys/teacher/test`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          profileId: cloudId,
          baseUrl: ollamaBaseUrl,
          model: 'draft-unsaved-model',
        }),
      });
      const afterOv = (await (
        await fetch(`${master.url}/api/admin/keys/overview`, { headers: adminHeaders })
      ).json()) as { teacherProfiles: Array<{ id: string; lastTestedAt?: string; lastTestOk?: boolean }> };
      const savedAfter = afterOv.teacherProfiles.find((p) => p.id === cloudId)!;
      expect(savedAfter.lastTestedAt).toBe(savedBefore.lastTestedAt);

      // 4. Clearing custom pricing rates (null) & deactivating currently active profile (activate: false)
      const clearRes = await fetch(`${master.url}/api/admin/keys/teacher`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          id: cloudId,
          name: 'Cloud Keyed',
          provider: 'openai',
          baseUrl: ollamaBaseUrl,
          model: 'gpt-4o-mini',
          inputUsdPerMillion: null,
          outputUsdPerMillion: null,
          activate: false,
        }),
      });
      expect(clearRes.status).toBe(200);
      const clearJson = (await clearRes.json()) as {
        profile: { inputUsdPerMillion?: number; outputUsdPerMillion?: number; isActive: boolean };
        activeTeacherProfileId: string | null;
      };
      expect(clearJson.profile.inputUsdPerMillion).toBeUndefined();
      expect(clearJson.profile.outputUsdPerMillion).toBeUndefined();
      expect(clearJson.profile.isActive).toBe(false);
      expect(clearJson.activeTeacherProfileId).toBeNull();

      // 5. Pairing code revocation: expired stays 'expired', active becomes 'revoked' (NOT 'used'), exact revokedCount
      const activePair = master.auth.issuePairingCode(1800);
      master.auth.issuePairingCode(-60); // already expired!
      const revAllRes = await fetch(`${master.url}/api/admin/keys/pairing-codes/revoke`, {
        method: 'POST',
        headers: adminHeaders,
        body: '{}',
      });
      expect(revAllRes.status).toBe(200);
      const revAllJson = (await revAllRes.json()) as { revokedCount: number };
      expect(revAllJson.revokedCount).toBe(1);

      const codesAfter = master.auth.listPairingCodes(10);
      expect(codesAfter.some((c) => c.status === 'revoked')).toBe(true);
      expect(codesAfter.some((c) => c.status === 'expired')).toBe(true);
      expect(codesAfter.some((c) => c.status === 'used')).toBe(false);

      // Redeeming revoked pairing code fails with revoked error
      const redeemRevoked = await fetch(`${master.url}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: activePair.pairingCode,
          machineId: 'm_revoked_code',
        }),
      });
      expect(redeemRevoked.status).toBe(400);

      // 6. Probing a revoked device is refused with 409 (must not flip status to SUSPECT)
      const pairOk = master.auth.issuePairingCode(600);
      await fetch(`${master.url}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: pairOk.pairingCode,
          machineId: 'm_revoked_probe',
        }),
      });
      await fetch(`${master.url}/api/admin/nodes/m_revoked_probe/revoke`, {
        method: 'POST',
        headers: adminHeaders,
        body: '{}',
      });
      const probeRevoked = await fetch(`${master.url}/api/admin/nodes/m_revoked_probe/probe`, {
        method: 'POST',
        headers: adminHeaders,
        body: '{}',
      });
      expect(probeRevoked.status).toBe(409);

      // 7. Sleep concurrency race + empty day normalization + invalid day 400
      let releaseFirstSleep!: () => void;
      const firstSleepGate = new Promise<void>((r) => {
        releaseFirstSleep = r;
      });
      let receivedDay: string | undefined;
      master.registerSleepRunner(async (opts) => {
        receivedDay = opts.day;
        await firstSleepGate;
        return {
          status: 'completed',
          day: opts.day || formatLocalDate(),
          totalEvents: 0,
          skippedLocalOnlyCount: 0,
          skippedAlreadyDistilledCount: 0,
          triagedHighValueCount: 0,
          proposalsCreated: [],
          dpoPairsExported: 0,
          pagingThrashSessions: [],
          deferredCount: 0,
        };
      });

      // Invalid day rejected with 400 without polluting history
      const badDayRes = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ day: 'not-a-date', force: true }),
      });
      expect(badDayRes.status).toBe(400);

      // Fire first sleep run with empty day "" (should normalize to undefined, NOT fail 400)
      const pRun1 = fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ day: '', force: true }),
      });
      await new Promise((r) => setTimeout(r, 30));

      // Fire overlapping second sleep run while first is in flight
      const run2Res = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ force: true }),
      });
      expect(run2Res.status).toBe(200);
      const run2Json = (await run2Res.json()) as { status: string };
      expect(run2Json.status).toBe('already_running');

      // Crucial: sleepInFlight MUST still be true while run 1 is still active!
      const midStatus = (await (
        await fetch(`${master.url}/api/admin/sleep/status`, { headers: adminHeaders })
      ).json()) as { running: boolean; history: unknown[] };
      expect(midStatus.running).toBe(true);
      expect(midStatus.history.length).toBe(0);

      releaseFirstSleep();
      const run1Res = await pRun1;
      expect(run1Res.status).toBe(200);
      expect(receivedDay).toBeUndefined();

      const finalStatus = (await (
        await fetch(`${master.url}/api/admin/sleep/status`, { headers: adminHeaders })
      ).json()) as { running: boolean; history: unknown[] };
      expect(finalStatus.running).toBe(false);
      expect(finalStatus.history.length).toBe(1);
    } finally {
      await master.stop();
      await new Promise<void>((r) => mockLocalOllama.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports header-authenticated SSE streaming, beforeSeq cursor history with memoryLinks, batch proposal review, revision diff, and L1->L4 retrieval debugger', async () => {
    const dir = makeTempDir('lan-mem-console-v2-');
    const ADMIN = 'adm_console_v2_secret_token_2026';
    const master = new MasterServer({
      ...makeMasterConfig(dir, ADMIN),
      publishAutoMode: 'manual',
    });
    const distiller = new SleepDistiller(master);
    master.registerSleepRunner((opts) =>
      distiller.runNightlyConsolidation({
        day: opts.day ?? formatLocalDate(),
        force: opts.force,
        reprocess: opts.reprocess,
        onProgress: opts.onProgress as any,
      })
    );
    await master.start();

    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    try {
      // 1. SSE auth guard: 401 without Authorization header
      const unauthSse = await fetch(`${master.url}/api/admin/stream`);
      expect(unauthSse.status).toBe(401);

      // Pair a worker to ingest live events through HTTP
      const pair = master.auth.issuePairingCode(600);
      const pairRes = await fetch(`${master.url}/api/pair/redeem`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: pair.pairingCode,
          machineId: 'm_v2_pc',
        }),
      });
      const devToken = ((await pairRes.json()) as { token: string }).token;

      // Open live header-authenticated SSE stream
      const sseCtrl = new AbortController();
      const sseRes = await fetch(`${master.url}/api/admin/stream`, {
        headers: {
          authorization: `Bearer ${ADMIN}`,
          accept: 'text/event-stream',
        },
        signal: sseCtrl.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

      const receivedEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let sseBuf = '';
      const pumpSse = (async () => {
        let curEvent = 'message';
        let dataLines: string[] = [];
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            sseBuf += decoder.decode(value, { stream: true });
            const lines = sseBuf.split(/\r?\n/);
            sseBuf = lines.pop() ?? '';
            for (const line of lines) {
              if (line === '') {
                if (dataLines.length > 0) {
                  let parsed: Record<string, unknown> = {};
                  try {
                    parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
                  } catch {
                    // ignore
                  }
                  receivedEvents.push({ event: curEvent, data: parsed });
                  dataLines = [];
                  curEvent = 'message';
                }
              } else if (line.startsWith('event:')) {
                curEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
          }
        } catch {
          // aborted cleanly
        }
      })();

      // Wait briefly for initial hello event
      await new Promise((r) => setTimeout(r, 40));
      expect(receivedEvents.some((e) => e.event === 'hello')).toBe(true);

      // 2. Ingest 5 events via worker endpoint -> triggers SSE `ingest` + enables cursor pagination test
      const today = formatLocalDate();
      const evBatch: EventRecord[] = [1, 2, 3, 4, 5].map((n) => ({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: `m_v2_pc__s_main__e_00${n}`,
        machineId: 'm_v2_pc',
        relayPath: ['m_v2_pc'],
        sessionId: 's_main',
        eventId: `e_00${n}`,
        headId: n === 1 ? null : `hk_00${n - 1}`,
        tailId: `hk_00${n}`,
        tailStatus: n === 5 ? 'HANDOFF' : 'DONE',
        agentType: 'antigravity',
        modelId: 'gemini-2.5-pro',
        privacyScope: 'STANDARD',
        capturedBy: 'plugin-antigravity',
        localStartedAt: `${today}T10:0${n}:00.000Z`,
        durationMs: 120 * n,
        signals: {
          hasError: n === 2,
          retryCount: n === 2 ? 1 : 0,
          userInterrupted: false,
          userCorrected: n === 4,
        },
        steps: [
          {
            stepId: 'st_1',
            kind: n === 2 ? 'tool_call' : 'user_input',
            toolName: n === 2 ? 'docker_compose' : undefined,
            status: n === 2 ? 'error' : 'ok',
            errorMessage: n === 2 ? 'port 7788 already bound on NAS' : undefined,
            startedAt: `${today}T10:0${n}:00.000Z`,
            durationMs: 100,
            contentRedacted: `Step ${n} investigating docker compose port mapping`,
          },
        ],
      }));

      const ingestRes = await fetch(`${master.url}/api/events/ingest`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${devToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_v2_pc',
          events: evBatch,
        }),
      });
      expect(ingestRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 40));
      expect(receivedEvents.some((e) => e.event === 'ingest')).toBe(true);

      // 3. Test beforeSeq cursor pagination (page 1: 2 newest -> page 2: next 2 -> page 3: final 1)
      const p1 = (await (
        await fetch(`${master.url}/api/admin/events?limit=2`, { headers: adminHeaders })
      ).json()) as {
        events: Array<{ hostSeq: number; event: { eventId: string } }>;
        hasMore: boolean;
        oldestSeq: number;
      };
      expect(p1.events.map((e) => e.event.eventId)).toEqual(['e_005', 'e_004']);
      expect(p1.hasMore).toBe(true);
      expect(p1.oldestSeq).toBe(p1.events[1].hostSeq);

      const p2 = (await (
        await fetch(`${master.url}/api/admin/events?limit=2&beforeSeq=${p1.oldestSeq}`, {
          headers: adminHeaders,
        })
      ).json()) as {
        events: Array<{ hostSeq: number; event: { eventId: string } }>;
        hasMore: boolean;
        oldestSeq: number;
      };
      expect(p2.events.map((e) => e.event.eventId)).toEqual(['e_003', 'e_002']);
      expect(p2.hasMore).toBe(true);

      const p3 = (await (
        await fetch(`${master.url}/api/admin/events?limit=2&beforeSeq=${p2.oldestSeq}`, {
          headers: adminHeaders,
        })
      ).json()) as {
        events: Array<{ hostSeq: number; event: { eventId: string } }>;
        hasMore: boolean;
      };
      expect(p3.events.map((e) => e.event.eventId)).toEqual(['e_001']);
      expect(p3.hasMore).toBe(false);

      // 4. Trigger manual sleep run -> verifies SSE sleep_progress events fire cleanly
      const slpRes = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ day: today, force: true }),
      });
      expect(slpRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 40));
      const sleepStages = receivedEvents
        .filter((e) => e.event === 'sleep_progress')
        .map((e) => e.data.stage);
      expect(sleepStages).toContain('backup');
      expect(sleepStages).toContain('completed');

      // 5. Batch review + publish -> rev_0001, then submit an update proposal to verify existingContent + rev_0001 vs rev_0002 diff
      const propsRes1 = (await (
        await fetch(`${master.url}/api/admin/proposals?status=pending`, {
          headers: adminHeaders,
        })
      ).json()) as {
        proposals: Array<{ proposalId: string; existingContent: string | null; targetPath: string }>;
      };
      expect(propsRes1.proposals.length).toBeGreaterThanOrEqual(4);
      expect(propsRes1.proposals.every((p) => p.existingContent === null)).toBe(true);

      const batchIds = propsRes1.proposals.map((p) => p.proposalId);
      const batchRes = await fetch(`${master.url}/api/admin/proposals/batch-review`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          proposalIds: batchIds,
          decision: 'approved',
          reviewNote: 'Batch approved in v2 test',
          publishAfter: true,
        }),
      });
      expect(batchRes.status).toBe(200);
      const batchJson = (await batchRes.json()) as {
        ok: boolean;
        updatedIds: string[];
        publishResult?: { ok: boolean; revision?: string };
      };
      expect(batchJson.ok).toBe(true);
      expect(batchJson.updatedIds.length).toBe(batchIds.length);
      expect(batchJson.publishResult?.ok).toBe(true);
      expect(batchJson.publishResult?.revision).toBe('rev_0001');

      await new Promise((r) => setTimeout(r, 40));
      expect(receivedEvents.some((e) => e.event === 'release')).toBe(true);

      // Verify bidirectional memoryLinks appear in GET /api/admin/events and fileSources in GET /api/admin/published
      const evWithLinks = (await (
        await fetch(`${master.url}/api/admin/events?limit=10`, { headers: adminHeaders })
      ).json()) as {
        memoryLinks: {
          byEvent: Record<string, Array<{ targetPath: string; status: string }>>;
          bySession: Record<string, Array<{ targetPath: string; status: string }>>;
        };
      };
      expect(evWithLinks.memoryLinks.bySession['m_v2_pc/s_main']?.length).toBeGreaterThan(0);
      expect(
        evWithLinks.memoryLinks.byEvent['m_v2_pc/s_main/e_002']?.some(
          (l) => l.status === 'published'
        )
      ).toBe(true);

      // Submit an update to an existing published file -> existingContent must be populated!
      const updatePropId = 'prop_update_pitfall_v2';
      await fetch(`${master.url}/api/admin/proposals`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          proposalId: updatePropId,
          kind: 'pitfall',
          title: '避坑记录：docker_compose 端口更新版',
          summary: '补充容器重启前先释放 7788 端口',
          content: '# 避坑记录：docker_compose\n\n- 补充：先执行 docker compose down 释放 7788 端口。\n',
          featureTags: ['docker-compose', 'pitfall'],
          targetPath: 'topics/pitfalls/docker-compose.md',
          evidenceRefs: [{ machineId: 'm_v2_pc', sessionId: 's_main', eventId: 'e_002' }],
          confidence: 0.92,
          status: 'pending',
          createdAt: new Date().toISOString(),
        }),
      });

      const propsRes2 = (await (
        await fetch(`${master.url}/api/admin/proposals?status=pending`, {
          headers: adminHeaders,
        })
      ).json()) as {
        proposals: Array<{ proposalId: string; existingContent: string | null }>;
      };
      const updProp = propsRes2.proposals.find((p) => p.proposalId === updatePropId);
      expect(updProp?.existingContent).toContain('docker_compose');

      // Publish rev_0002 and verify GET /api/admin/published/diff?base=rev_0001&target=rev_0002
      await fetch(`${master.url}/api/admin/proposals/batch-review`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          proposalIds: [updatePropId],
          decision: 'approved',
          publishAfter: true,
        }),
      });

      const diffRes = await fetch(
        `${master.url}/api/admin/published/diff?base=rev_0001&target=rev_0002`,
        { headers: adminHeaders }
      );
      expect(diffRes.status).toBe(200);
      const diffJson = (await diffRes.json()) as {
        baseRevision: string;
        targetRevision: string;
        summary: { added: number; modified: number; deleted: number; unchanged: number };
        files: Array<{ path: string; status: string; additions: number; deletions: number; lines: unknown[] }>;
      };
      expect(diffJson.baseRevision).toBe('rev_0001');
      expect(diffJson.targetRevision).toBe('rev_0002');
      expect(diffJson.summary.modified).toBeGreaterThanOrEqual(1);
      const modFile = diffJson.files.find((f) => f.path === 'topics/pitfalls/docker-compose.md');
      expect(modFile?.status).toBe('modified');
      expect(modFile?.additions).toBeGreaterThan(0);

      // 6. Test L1->L4 Memory Retrieval Debugger with model-specific overlay resolution
      const dbgGemini = (await (
        await fetch(`${master.url}/api/admin/memory/debug-retrieve`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            query: 'docker compose 7788',
            modelId: 'gemini-2.5-pro',
          }),
        })
      ).json()) as {
        revision: string;
        l1Anchors: { skills: string[]; topicCategories: string[] };
        l2Hits: Array<{ path: string; score: number }>;
        l3Loaded: Array<{ path: string; kind: string; matchedModelOverlay?: string | null }>;
        l4Evidence: Array<{ machineId: string; sessionId: string; eventId: string; existsInRaw: boolean }>;
      };
      expect(dbgGemini.revision).toBe('rev_0002');
      expect(dbgGemini.l1Anchors.skills).toContain('docker-compose');
      expect(dbgGemini.l2Hits.length).toBeGreaterThan(0);
      const gemSkill = dbgGemini.l3Loaded.find((x) => x.kind === 'skill');
      expect(gemSkill?.matchedModelOverlay).toBe('gemini');
      expect(dbgGemini.l4Evidence.some((e) => e.eventId === 'e_002' && e.existsInRaw)).toBe(true);

      // Different model without overlay should gracefully get matchedModelOverlay: null
      const dbgClaude = (await (
        await fetch(`${master.url}/api/admin/memory/debug-retrieve`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            query: 'docker compose',
            modelId: 'claude-sonnet-4',
          }),
        })
      ).json()) as {
        l3Loaded: Array<{ kind: string; matchedModelOverlay?: string | null }>;
      };
      const claudeSkill = dbgClaude.l3Loaded.find((x) => x.kind === 'skill');
      expect(claudeSkill?.matchedModelOverlay).toBeNull();

      // 7. Verify modular DASHBOARD_HTML contains new sidebar, SSE, diff, batch & debugger features
      expect(DASHBOARD_HTML).toContain('id="appSidebar"');
      expect(DASHBOARD_HTML).toContain('id="sseStatusPill"');
      expect(DASHBOARD_HTML).toContain('/api/admin/stream');
      expect(DASHBOARD_HTML).toContain('bt-dots-visible');
      expect(DASHBOARD_HTML).toContain('id="proposalBatchBar"');
      expect(DASHBOARD_HTML).toContain('id="memoryDiffPane"');
      expect(DASHBOARD_HTML).toContain('id="memoryDebugPane"');

      sseCtrl.abort();
      await pumpSse;
    } finally {
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('converges timeline branches on memory archive and soft-delete (manual + publish-driven), skips pruned sessions in SleepDistiller and retrieval, and supports clean restore', async () => {
    const dir = makeTempDir('lan-mem-lifecycle-');
    const ADMIN = 'adm_lifecycle_secret_token_2026';
    const master = new MasterServer({
      ...makeMasterConfig(dir, ADMIN),
      publishAutoMode: 'manual',
    });
    await master.start();

    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    try {
      const today = formatLocalDate();
      const mkEv = (sessionId: string, eventId: string, prompt: string, hasError = true): EventRecord => ({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: `m_pc1__${sessionId}__${eventId}`,
        machineId: 'm_pc1',
        relayPath: ['m_pc1'],
        sessionId,
        eventId,
        headId: null,
        tailId: `t_${sessionId}_${eventId}`,
        tailStatus: 'DONE',
        agentType: 'antigravity',
        modelId: 'gemini-2.5-pro',
        privacyScope: 'STANDARD',
        capturedBy: 'plugin-antigravity',
        localStartedAt: `${today}T10:00:00.000Z`,
        durationMs: 320,
        signals: {
          hasError,
          retryCount: hasError ? 1 : 0,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'st_1',
            kind: 'tool_call',
            startedAt: `${today}T10:00:00.000Z`,
            durationMs: 200,
            toolName: 'nas_mount_check',
            status: hasError ? 'error' : 'ok',
            errorMessage: hasError ? prompt : undefined,
            contentRedacted: prompt,
          },
        ],
      });

      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_pc1',
        events: [
          mkEv('sess_archive_auto', 'e_001', 'NFS 挂载超时排查'),
          mkEv('sess_soft_del', 'e_001', '临时敏感试错命令'),
          mkEv('sess_child_sub', 'e_001', '子代理跟随收束'),
        ],
      });

      // 1. Publishing an upsert proposal automatically transitions its evidence session to 'archived'
      master.publishEngine.submitProposal({
        proposalId: 'prop_arch_01',
        kind: 'pitfall',
        title: 'NFS 挂载超时避坑',
        summary: '添加 soft,timeo=30 防止挂载卡死',
        content: '# NFS 挂载超时避坑\n\n使用 `soft,timeo=30` 参数。\n',
        featureTags: ['nfs-mount'],
        targetPath: 'topics/pitfalls/nfs-mount.md',
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 'sess_archive_auto', eventId: 'e_001' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      await fetch(`${master.url}/api/admin/proposals/prop_arch_01/review`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ decision: 'approved' }),
      });
      const pubRes = await fetch(`${master.url}/api/admin/publish`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({}),
      });
      expect(pubRes.status).toBe(200);

      const ev1 = (await (
        await fetch(`${master.url}/api/admin/events?limit=20`, { headers: adminHeaders })
      ).json()) as {
        sessionLifecycles: Record<string, { state: string; source: string }>;
      };
      expect(ev1.sessionLifecycles['m_pc1/sess_archive_auto']?.state).toBe('archived');
      expect(ev1.sessionLifecycles['m_pc1/sess_archive_auto']?.source).toBe('auto_publish');

      // 2. Manual soft-delete API with cascadeSessionKeys persists both parent and child as 'deleted'
      const badLc = await fetch(`${master.url}/api/admin/sessions/lifecycle`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ machineId: 'm_pc1', sessionId: 'sess_soft_del', state: 'invalid_state' }),
      });
      expect(badLc.status).toBe(400);

      const delRes = await fetch(`${master.url}/api/admin/sessions/lifecycle`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          machineId: 'm_pc1',
          sessionId: 'sess_soft_del',
          state: 'deleted',
          cascadeSessionKeys: ['m_pc1/sess_child_sub'],
        }),
      });
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as {
        ok: boolean;
        records: Array<{ sessionKey: string; state: string }>;
      };
      expect(delJson.records.map((r) => `${r.sessionKey}:${r.state}`).sort()).toEqual([
        'm_pc1/sess_child_sub:deleted',
        'm_pc1/sess_soft_del:deleted',
      ]);

      // 3. SleepDistiller skips soft-deleted sessions while keeping immutable raw/ files intact!
      const distiller = new SleepDistiller(master);
      const run1 = await distiller.runNightlyConsolidation({ day: today, force: true });
      expect(run1.status).toBe('completed');
      expect(run1.skippedSoftDeletedCount).toBe(2);
      expect(
        master.causalStore.getEventEnvelope('m_pc1', 'sess_soft_del', 'e_001')
      ).not.toBeNull();

      // 4. Retrieval debugger excludes files backed solely by soft-deleted sessions & restores cleanly!
      const hitBefore = (await (
        await fetch(`${master.url}/api/admin/memory/debug-retrieve`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ query: 'NFS 挂载超时', modelId: 'gemini-2.5-pro' }),
        })
      ).json()) as { l2Hits: Array<{ path: string }>; l4Evidence: Array<{ sessionId: string }> };
      expect(hitBefore.l2Hits.some((h) => h.path === 'topics/pitfalls/nfs-mount.md')).toBe(true);
      expect(hitBefore.l4Evidence.some((e) => e.sessionId === 'sess_archive_auto')).toBe(true);

      // Soft-delete sess_archive_auto -> nfs-mount.md (solely backed by sess_archive_auto) excluded from retrieval!
      await fetch(`${master.url}/api/admin/sessions/lifecycle`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ machineId: 'm_pc1', sessionId: 'sess_archive_auto', state: 'deleted' }),
      });
      const hitAfterDel = (await (
        await fetch(`${master.url}/api/admin/memory/debug-retrieve`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ query: 'NFS 挂载超时', modelId: 'gemini-2.5-pro' }),
        })
      ).json()) as { l2Hits: Array<{ path: string }>; l4Evidence: Array<{ sessionId: string }> };
      expect(hitAfterDel.l2Hits.some((h) => h.path === 'topics/pitfalls/nfs-mount.md')).toBe(false);
      expect(hitAfterDel.l4Evidence.some((e) => e.sessionId === 'sess_archive_auto')).toBe(false);

      // Restore sess_archive_auto to 'open' -> back in retrieval & lifecycle API reflects 'open'!
      await fetch(`${master.url}/api/admin/sessions/lifecycle`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ machineId: 'm_pc1', sessionId: 'sess_archive_auto', state: 'open' }),
      });
      const hitRestored = (await (
        await fetch(`${master.url}/api/admin/memory/debug-retrieve`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ query: 'NFS 挂载超时', modelId: 'gemini-2.5-pro' }),
        })
      ).json()) as { l2Hits: Array<{ path: string }> };
      expect(hitRestored.l2Hits.some((h) => h.path === 'topics/pitfalls/nfs-mount.md')).toBe(true);
      expect(DASHBOARD_HTML).toContain('bt-set-lifecycle');
    } finally {
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
