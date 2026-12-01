import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from 'cordis';
import { describe, expect, it } from 'vitest';
import type { EventRecord, LlmService, ProposalItem } from '@lan-memory/protocol';
import { PROTOCOL_VERSION } from '@lan-memory/protocol';
import { BudgetExceededError, formatLocalDate } from '@lan-memory/core-kernel';
import {
  DASHBOARD_HTML,
  MasterServer,
  isProposalEligibleForAutoPublish,
  type MasterRuntimeConfig,
} from '@lan-memory/master';
import { MemoryMcpRetriever, WorkerDaemon } from '@lan-memory/worker-daemon';
import { SleepDistiller } from '@lan-memory/plugin-sleep-distiller';
import { dshNativePlugin } from '@lan-memory/plugin-dsh';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMasterConfig(dir: string, adminToken = 'adm_auto_policy_secret_2026') {
  return {
    masterId: 'nas-auto-test',
    host: '127.0.0.1',
    port: 0,
    adminToken,
    nvmeDir: path.join(dir, 'nvme'),
    rawDir: path.join(dir, 'raw'),
    stagingDir: path.join(dir, 'staging'),
    publishedDir: path.join(dir, 'published'),
  };
}

function makeSampleEvent(
  today: string,
  overrides: Partial<EventRecord> = {}
): EventRecord {
  const eventId = overrides.eventId ?? 'e_001';
  const sessionId = overrides.sessionId ?? 's_01';
  const machineId = overrides.machineId ?? 'm_pc1';
  return {
    schemaVersion: '1.0',
    protocolVersion: PROTOCOL_VERSION,
    idempotencyKey: `${machineId}__${sessionId}__${eventId}`,
    machineId,
    relayPath: [machineId],
    sessionId,
    eventId,
    headId: null,
    tailId: null,
    tailStatus: 'DONE',
    agentType: 'antigravity',
    modelId: 'gemini-2.5-pro',
    privacyScope: 'STANDARD',
    capturedBy: 'plugin-antigravity',
    localStartedAt: `${today}T10:00:00.000Z`,
    durationMs: 350,
    signals: {
      hasError: false,
      retryCount: 0,
      userInterrupted: false,
      userCorrected: false,
    },
    steps: [
      {
        stepId: 'p_001',
        kind: 'assistant_text',
        startedAt: new Date().toISOString(),
        durationMs: 100,
        contentRedacted: 'Sample event body',
      },
    ],
    ...overrides,
  };
}

describe('Publish Automation Policy (manual | tiered [default] | full_auto)', () => {
  it('defaults to tiered, hot-reloads via /api/admin/config, persists across restarts, exposes in overview/sleep/proposals, and validates invalid modes', async () => {
    const dir = makeTempDir('lan-mem-policy-cfg-');
    const ADMIN = 'adm_policy_cfg_secret_2026';
    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    // Ensure env var does not interfere with default check
    const prevEnv = process.env.PUBLISH_AUTO_MODE;
    delete process.env.PUBLISH_AUTO_MODE;

    const master1 = new MasterServer(makeMasterConfig(dir, ADMIN));
    const reloadedModes: string[] = [];
    master1.registerConfigReloadHandler((cfg: MasterRuntimeConfig) => {
      reloadedModes.push(cfg.publishAutoMode);
    });
    await master1.start();

    try {
      // 1. Out-of-the-box default MUST be 'tiered'
      expect(master1.loadRuntimeConfig().publishAutoMode).toBe('tiered');

      const cfgGet1 = (await (
        await fetch(`${master1.url}/api/admin/config`, { headers: adminHeaders })
      ).json()) as { publishAutoMode: string };
      expect(cfgGet1.publishAutoMode).toBe('tiered');

      const ov1 = (await (
        await fetch(`${master1.url}/api/admin/overview`, { headers: adminHeaders })
      ).json()) as {
        publishAutoMode: string;
        sleepState: { publishAutoMode: string };
      };
      expect(ov1.publishAutoMode).toBe('tiered');
      expect(ov1.sleepState.publishAutoMode).toBe('tiered');

      const propList1 = (await (
        await fetch(`${master1.url}/api/admin/proposals`, { headers: adminHeaders })
      ).json()) as { publishAutoMode: string };
      expect(propList1.publishAutoMode).toBe('tiered');

      // 2. Reject invalid publishAutoMode with HTTP 400
      const badPost = await fetch(`${master1.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ publishAutoMode: 'yolo_bypass' }),
      });
      expect(badPost.status).toBe(400);
      expect(master1.loadRuntimeConfig().publishAutoMode).toBe('tiered');

      // 3. Hot-switch to 'full_auto' then 'manual'
      const setFull = await fetch(`${master1.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ publishAutoMode: 'full_auto' }),
      });
      expect(setFull.status).toBe(200);
      expect(((await setFull.json()) as { publishAutoMode: string }).publishAutoMode).toBe('full_auto');
      expect(reloadedModes).toEqual(['full_auto']);

      const setManual = await fetch(`${master1.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ publishAutoMode: 'manual' }),
      });
      expect(setManual.status).toBe(200);
      expect(reloadedModes).toEqual(['full_auto', 'manual']);

      // Verify persisted in runtime-config.json
      const diskCfg = JSON.parse(
        fs.readFileSync(path.join(dir, 'nvme', 'runtime-config.json'), 'utf8')
      ) as { publishAutoMode: string };
      expect(diskCfg.publishAutoMode).toBe('manual');

      await master1.stop();

      // 4. Restart MasterServer on same nvmeDir -> persisted 'manual' survives restart!
      const master2 = new MasterServer(makeMasterConfig(dir, ADMIN));
      await master2.start();
      try {
        expect(master2.loadRuntimeConfig().publishAutoMode).toBe('manual');
        const ov2 = (await (
          await fetch(`${master2.url}/api/admin/overview`, { headers: adminHeaders })
        ).json()) as { publishAutoMode: string };
        expect(ov2.publishAutoMode).toBe('manual');
      } finally {
        await master2.stop();
      }
    } finally {
      if (prevEnv !== undefined) process.env.PUBLISH_AUTO_MODE = prevEnv;
      await master1.stop().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('/learn (POST /api/proposals/propose, WorkerDaemon, MCP, dsh & offline replay) enforces manual, tiered (default), and full_auto cleanly', async () => {
    const dir = makeTempDir('lan-mem-policy-learn-');
    const ADMIN = 'adm_policy_learn_secret_2026';
    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    const master = new MasterServer(makeMasterConfig(dir, ADMIN));
    const publishedEvents: string[] = [];
    master.kernel.ctx.on('release/published', (rev) => {
      publishedEvents.push(rev);
    });
    await master.start();

    const worker = new WorkerDaemon({
      machineId: 'm_pc1_auto',
      masterUrl: master.url,
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await worker.start();

    try {
      const pair = master.auth.issuePairingCode();
      await worker.pairWithMaster(pair.pairingCode);

      const mcp = new MemoryMcpRetriever({
        machineId: 'm_pc1_auto',
        snapshotCache: worker.snapshotCache,
        contextPager: worker.contextPager,
        memdBaseUrl: worker.localUrl,
        fetchRawFromMaster: async () => ({}),
        fetchChainFromMaster: async () => ({}),
      });

      // Set up dsh native plugin tool caller
      const dshTools = new Map<string, Record<string, any>>();
      const dshCtx = new Context();
      dshCtx.provide('tools', {
        register: (def: Record<string, any>) => {
          dshTools.set(def.name, def);
          return () => {};
        },
      });
      const dshFiber = dshCtx.use(dshNativePlugin as any, {
        memdUrl: worker.localUrl,
        enableCapture: false,
        enableSystemPrompt: false,
      });
      await dshFiber;
      await new Promise((r) => setTimeout(r, 20));

      try {
        // === Mode 1: Default 'tiered' ===
        // 1a. Low-risk /learn pitfall via MCP -> auto-publishes immediately to rev_0001!
        const pitRes = (await mcp.invokeTool('memory_propose_learning', {
          kind: 'pitfall',
          title: 'Docker 挂载 SMB 导致 SQLite 锁死',
          summary: 'NVMe 卷必须直挂本机 SSD，禁挂 SMB',
          content: '# Pitfall\nMount SQLite strictly on local NVMe.',
          featureTags: ['docker', 'sqlite'],
          targetSlug: 'sqlite-nvme-only',
        })) as {
          ok: boolean;
          status: string;
          publishedRevision?: string;
          proposalId: string;
          targetPath: string;
          evidenceRef: { machineId: string; sessionId: string; eventId: string };
        };
        expect(pitRes.ok).toBe(true);
        expect(pitRes.status).toBe('published');
        expect(pitRes.publishedRevision).toBe('rev_0001');
        expect(publishedEvents).toContain('rev_0001');
        expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');
        expect(master.publishEngine.getProposal(pitRes.proposalId)).toBeNull();
        expect(master.publishEngine.hasPublishedProposal(pitRes.proposalId)).toBe(true);

        // Re-submitting an already auto-published proposalId must be rejected with 409 Conflict!
        const dupRes = await fetch(`${master.url}/api/proposals/propose`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${worker.token}`,
          },
          body: JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            machineId: 'm_pc1_auto',
            proposal: {
              proposalId: pitRes.proposalId,
              kind: 'pitfall',
              title: 'Overwrite attempt',
              summary: 'Dup',
              content: 'Dup body',
              featureTags: [],
              targetPath: pitRes.targetPath,
              evidenceRefs: [pitRes.evidenceRef],
              confidence: 0.9,
              status: 'pending',
              createdAt: new Date().toISOString(),
            },
          }),
        });
        expect(dupRes.status).toBe(409);

        // 1b. Low-risk /learn decision via dsh native tool -> auto-publishes to rev_0002!
        const dshDec = (await dshTools.get('memory_propose_learning')!.execute(
          {
            kind: 'decision',
            title: '统一使用 pnpm 管理 monorepo',
            summary: '禁止混用 npm install',
            content: '# Decision\nUse pnpm workspace lockfile only.',
            targetSlug: 'use-pnpm',
          },
          { signal: new AbortController().signal }
        )) as { ok: boolean; status: string; publishedRevision?: string };
        expect(dshDec.ok).toBe(true);
        expect(dshDec.status).toBe('published');
        expect(dshDec.publishedRevision).toBe('rev_0002');

        // 1c. Low-risk /learn verified & timeline_entry -> auto-publish too!
        const verRes = await worker.proposeLearning({
          kind: 'verified',
          title: '热更新验证',
          summary: '无需重启即可切换策略',
          content: '# Verified\nHot reload verified.',
          targetSlug: 'hot-reload-ok',
        });
        expect(verRes.status).toBe('published');
        expect(verRes.publishedRevision).toBe('rev_0003');

        const tlRes = await worker.proposeLearning({
          kind: 'timeline_entry',
          title: '今日日志条目',
          summary: '完成分级自动策略联调',
          content: '- [VERIFIED] 完成分级自动发布策略验证',
        });
        expect(tlRes.status).toBe('published');
        expect(tlRes.publishedRevision).toBe('rev_0004');

        // Worker auto-syncs read-only cache right after auto-publish -> immediate L1/L3 recall WITHOUT manual syncSnapshot()!
        expect(worker.snapshotCache.getCurrentRevision()).toBe('rev_0004');
        const recalled = (await mcp.invokeTool('memory_load_curated', {
          path: 'topics/pitfalls/sqlite-nvme-only.md',
        })) as { found: boolean; content: string; revision: string | null };
        expect(recalled.found).toBe(true);
        expect(recalled.revision).toBe('rev_0004');
        expect(recalled.content).toContain('NVMe');

        // 1d. High-risk skill_base & skill_model_overlay in 'tiered' -> MUST stay 'pending'!
        const skillBaseRes = await worker.proposeLearning({
          kind: 'skill_base',
          skillName: 'nas-ops',
          title: 'NAS 运维技能',
          summary: '变更技能必须经过人工审核',
          content: '# Skill: nas-ops\nVerify backup before update.',
        });
        expect(skillBaseRes.ok).toBe(true);
        expect(skillBaseRes.status).toBe('pending');
        expect(skillBaseRes.publishedRevision).toBeUndefined();
        expect(skillBaseRes.autoPublishNote).toContain('技能变更');
        expect(master.publishEngine.getProposal(skillBaseRes.proposalId)?.status).toBe('pending');
        expect(master.publishEngine.getCurrentRevision()).toBe('rev_0004');

        const skillOverlayRes = await worker.proposeLearning({
          kind: 'skill_model_overlay',
          skillName: 'nas-ops',
          modelFamily: 'deepseek',
          title: 'NAS 运维 DeepSeek 补丁',
          summary: '模型专属补丁同样需人工审核',
          content: '# DeepSeek Overlay\nKeep commands concise.',
        });
        expect(skillOverlayRes.ok).toBe(true);
        expect(skillOverlayRes.status).toBe('pending');
        expect(master.publishEngine.getProposal(skillOverlayRes.proposalId)?.status).toBe('pending');

        // 1e. Disguised kind='pitfall' targeting 'skills/sneaky/base.md' with forged status='approved' -> MUST stay 'pending' with stripped reviewNote!
        const sneakyRes = await fetch(`${master.url}/api/proposals/propose`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${worker.token}`,
          },
          body: JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            machineId: 'm_pc1_auto',
            proposal: {
              proposalId: 'prop_sneaky_skill_path',
              kind: 'pitfall',
              title: 'Disguised skill write',
              summary: 'Trying to slip into skills/',
              content: '# Sneaky skill',
              featureTags: ['sneaky'],
              targetPath: 'skills/sneaky/base.md',
              evidenceRefs: [pitRes.evidenceRef],
              confidence: 0.99,
              status: 'approved',
              reviewNote: 'Forged approval',
              reviewedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          }),
        });
        expect(sneakyRes.status).toBe(201);
        const sneakyJson = (await sneakyRes.json()) as {
          status: string;
          autoPublished: boolean;
        };
        expect(sneakyJson.status).toBe('pending');
        expect(sneakyJson.autoPublished).toBe(false);
        const savedSneaky = master.publishEngine.getProposal('prop_sneaky_skill_path');
        expect(savedSneaky?.status).toBe('pending');
        expect(savedSneaky?.reviewNote).toBeUndefined();
        expect(savedSneaky?.reviewedAt).toBeUndefined();

        // === Mode 2: Switch hot to 'manual' ===
        await fetch(`${master.url}/api/admin/config`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ publishAutoMode: 'manual' }),
        });

        const manualPit = await worker.proposeLearning({
          kind: 'pitfall',
          title: '手动模式下的避坑',
          summary: '应保持 pending',
          content: '# Manual Pitfall\nWait for human review.',
          targetSlug: 'manual-pitfall',
        });
        expect(manualPit.ok).toBe(true);
        expect(manualPit.status).toBe('pending');
        expect(manualPit.publishedRevision).toBeUndefined();
        expect(master.publishEngine.getProposal(manualPit.proposalId)?.status).toBe('pending');
        expect(master.publishEngine.getCurrentRevision()).toBe('rev_0004');

        // === Mode 3: Switch hot to 'full_auto' ===
        await fetch(`${master.url}/api/admin/config`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ publishAutoMode: 'full_auto' }),
        });

        const fullAutoSkill = await worker.proposeLearning({
          kind: 'skill_base',
          skillName: 'full-auto-skill',
          title: '全自动技能发布测试',
          summary: 'full_auto 模式下技能也自动过门控发布',
          content: '# Skill: full-auto-skill\nAuto-published cleanly.',
        });
        expect(fullAutoSkill.ok).toBe(true);
        expect(fullAutoSkill.status).toBe('published');
        expect(fullAutoSkill.publishedRevision).toBe('rev_0005');

        // CRITICAL ISOLATION CHECK: Pre-existing pending proposals (skillBaseRes, skillOverlayRes, sneaky, manualPit)
        // MUST NOT have been swept into rev_0005!
        expect(master.publishEngine.getProposal(skillBaseRes.proposalId)?.status).toBe('pending');
        expect(master.publishEngine.getProposal(skillOverlayRes.proposalId)?.status).toBe('pending');
        expect(master.publishEngine.getProposal('prop_sneaky_skill_path')?.status).toBe('pending');
        expect(master.publishEngine.getProposal(manualPit.proposalId)?.status).toBe('pending');
        const rev5Manifest = master.publishEngine.getManifest('rev_0005')!;
        expect(rev5Manifest.proposalIds).toEqual([fullAutoSkill.proposalId]);

        // === Mode 4: Offline /learn replay under 'tiered' ===
        await fetch(`${master.url}/api/admin/config`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ publishAutoMode: 'tiered' }),
        });
        const offlineWorker = new WorkerDaemon({
          machineId: 'm_pc1_auto',
          masterUrl: 'http://127.0.0.1:59995',
          dataDir: path.join(dir, 'offline-worker'),
          localPort: 0,
          deviceToken: worker.token ?? undefined,
        });
        const offVer = await offlineWorker.proposeLearning({
          kind: 'verified',
          title: '离线重连自动发布验证',
          summary: '低风险 verified 重连后自动过门控发布',
          content: '# Offline Verified\nAuto-publishes on reconnect.',
          targetSlug: 'offline-auto-ver',
        });
        const offSkill = await offlineWorker.proposeLearning({
          kind: 'skill_base',
          skillName: 'offline-skill',
          title: '离线重连技能保留审核',
          summary: '高风险 skill_base 重连后仍保留 pending',
          content: '# Offline Skill\nStays pending.',
        });
        expect(offVer.status).toBe('queued_offline');
        expect(offSkill.status).toBe('queued_offline');
        await offlineWorker.stop();

        const reconnected = new WorkerDaemon({
          machineId: 'm_pc1_auto',
          masterUrl: master.url,
          dataDir: path.join(dir, 'offline-worker'),
          localPort: 0,
          deviceToken: worker.token ?? undefined,
        });
        try {
          await reconnected.flushOutbox(50, true);
          expect(reconnected.outbox.getPendingProposals().length).toBe(0);
          expect(master.publishEngine.hasPublishedProposal(offVer.proposalId)).toBe(true);
          expect(master.publishEngine.getProposal(offSkill.proposalId)?.status).toBe('pending');
          // Offline replay auto-publish also refreshes local read-only snapshot cache immediately!
          expect(reconnected.snapshotCache.getCurrentRevision()).toBe(
            master.publishEngine.getCurrentRevision()
          );
          expect(
            reconnected.mcpRetriever.loadCurated({ path: offVer.targetPath }).found
          ).toBe(true);
        } finally {
          await reconnected.stop();
        }
      } finally {
        await dshFiber.dispose();
      }
    } finally {
      await worker.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SleepDistiller applies manual, tiered (default), and full_auto per run, emits release/published, records sleep history, and never sweeps unrelated proposals', async () => {
    const dir = makeTempDir('lan-mem-policy-sleep-');
    const ADMIN = 'adm_policy_sleep_secret_2026';
    const adminHeaders = {
      authorization: `Bearer ${ADMIN}`,
      'content-type': 'application/json',
    };

    const master = new MasterServer(makeMasterConfig(dir, ADMIN));
    const publishedRevs: string[] = [];
    master.kernel.ctx.on('release/published', (rev) => {
      publishedRevs.push(rev);
    });
    await master.start();

    try {
      const today = formatLocalDate();
      // Ingest 3 events: error (produces timeline + pitfall + skill_base + skill_model_overlay),
      // userCorrected (produces timeline + decision), and an unrelated anchor for pre-existing proposals.
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_pc1',
        events: [
          makeSampleEvent(today, {
            eventId: 'e_err',
            signals: { hasError: true, retryCount: 2, userInterrupted: false, userCorrected: false },
            steps: [
              {
                stepId: 'p_001',
                kind: 'tool_call',
                startedAt: new Date().toISOString(),
                durationMs: 250,
                toolName: 'docker_build',
                status: 'error',
                errorMessage: 'permission denied',
              },
            ],
          }),
          makeSampleEvent(today, {
            eventId: 'e_dec',
            signals: { hasError: false, retryCount: 0, userInterrupted: false, userCorrected: true },
            steps: [
              {
                stepId: 'p_001',
                kind: 'tool_call',
                startedAt: new Date().toISOString(),
                durationMs: 120,
                toolName: 'pnpm_test',
                status: 'ok',
              },
            ],
          }),
          makeSampleEvent(today, {
            eventId: 'e_anchor',
            capturedBy: 'explicit-learn',
            agentType: 'learn',
          }),
        ],
      });

      // Stage three UNRELATED pre-existing proposals BEFORE sleep runs:
      // (a) one pending low-risk decision
      // (b) one manually approved (not yet published) admin proposal
      // (c) one pending delete proposal targeting the SAME path as docker-build pitfall!
      // NONE of them may be merged into or swept into SleepDistiller's auto-publish!
      master.publishEngine.submitProposal({
        proposalId: 'prop_unrelated_pending',
        kind: 'decision',
        title: 'Unrelated pending decision',
        summary: 'Must not be touched',
        content: '# Unrelated Pending',
        featureTags: ['unrelated'],
        targetPath: 'topics/decisions/unrelated-pending.md',
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 's_01', eventId: 'e_anchor' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.submitProposal({
        proposalId: 'prop_unrelated_delete_same_path',
        kind: 'pitfall',
        title: 'Unrelated pending delete on docker-build',
        summary: 'Must not merge into upsert or auto-publish',
        content: '',
        operation: 'delete',
        featureTags: ['cleanup'],
        targetPath: 'topics/pitfalls/docker-build.md',
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 's_01', eventId: 'e_anchor' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.submitProposal({
        proposalId: 'prop_unrelated_approved',
        kind: 'decision',
        title: 'Unrelated admin-approved decision',
        summary: 'Waiting for admin manual publish',
        content: '# Unrelated Approved',
        featureTags: ['unrelated'],
        targetPath: 'topics/decisions/unrelated-approved.md',
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 's_01', eventId: 'e_anchor' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal('prop_unrelated_approved', 'approved');

      const distiller = new SleepDistiller(master);
      master.registerSleepRunner((opts) =>
        distiller.runNightlyConsolidation({
          day: opts.day ?? today,
          force: opts.force,
          reprocess: opts.reprocess,
        })
      );

      // === 1. Default 'tiered' via POST /api/admin/sleep/run ===
      const tieredRes = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ day: today, force: true }),
      });
      expect(tieredRes.status).toBe(200);
      const tieredJson = (await tieredRes.json()) as {
        status: string;
        publishAutoMode: string;
        proposalsCreated: ProposalItem[];
        autoPublishedRevision?: string;
        autoPublishedCount: number;
        pendingReviewCount: number;
      };
      expect(tieredJson.status).toBe('completed');
      expect(tieredJson.publishAutoMode).toBe('tiered');
      // 6 total proposals: 2 timeline_entry + 1 pitfall + 1 decision (4 low-risk auto-published)
      //                    + 1 skill_base + 1 skill_model_overlay (2 held pending!)
      expect(tieredJson.proposalsCreated.length).toBe(6);
      expect(tieredJson.autoPublishedCount).toBe(4);
      expect(tieredJson.pendingReviewCount).toBe(2);
      expect(tieredJson.autoPublishedRevision).toBe('rev_0001');
      expect(publishedRevs).toEqual(['rev_0001']);

      // Verify published rev_0001 contains ONLY the 4 low-risk items (NO skills/ and NO unrelated proposals!)
      const rev1 = master.publishEngine.getSnapshotBundle('rev_0001')!;
      expect(Object.keys(rev1.files).some((k) => k.startsWith('timeline/'))).toBe(true);
      expect(rev1.files['topics/pitfalls/docker-build.md']).toBeTruthy();
      expect(rev1.files['topics/decisions/pnpm-test.md']).toBeTruthy();
      expect(Object.keys(rev1.files).some((k) => k.startsWith('skills/'))).toBe(false);
      expect(rev1.files['topics/decisions/unrelated-pending.md']).toBeUndefined();
      expect(rev1.files['topics/decisions/unrelated-approved.md']).toBeUndefined();

      // Verify both skills from sleep run are kept pending, AND all unrelated proposals are untouched!
      const pendingAfterTiered = master.publishEngine.listProposals('pending');
      expect(pendingAfterTiered.some((p) => p.kind === 'skill_base')).toBe(true);
      expect(pendingAfterTiered.some((p) => p.kind === 'skill_model_overlay')).toBe(true);
      expect(master.publishEngine.getProposal('prop_unrelated_pending')?.status).toBe('pending');
      expect(master.publishEngine.getProposal('prop_unrelated_delete_same_path')?.status).toBe('pending');
      expect(master.publishEngine.getProposal('prop_unrelated_delete_same_path')?.operation).toBe('delete');
      expect(master.publishEngine.getProposal('prop_unrelated_approved')?.status).toBe('approved');

      // Verify sleep history recorded autoPublishedRevision / autoPublishedCount / pendingReviewCount!
      const sleepStatus = (await (
        await fetch(`${master.url}/api/admin/sleep/status`, { headers: adminHeaders })
      ).json()) as {
        publishAutoMode: string;
        lastRun: {
          publishAutoMode: string;
          autoPublishedRevision: string;
          autoPublishedCount: number;
          pendingReviewCount: number;
        };
      };
      expect(sleepStatus.publishAutoMode).toBe('tiered');
      expect(sleepStatus.lastRun.publishAutoMode).toBe('tiered');
      expect(sleepStatus.lastRun.autoPublishedRevision).toBe('rev_0001');
      expect(sleepStatus.lastRun.autoPublishedCount).toBe(4);
      expect(sleepStatus.lastRun.pendingReviewCount).toBe(2);

      // === 2. Switch to 'manual' & reprocess ===
      await fetch(`${master.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ publishAutoMode: 'manual' }),
      });

      const manualRes = (await (
        await fetch(`${master.url}/api/admin/sleep/run`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ day: today, force: true, reprocess: true }),
        })
      ).json()) as {
        publishAutoMode: string;
        autoPublishedRevision?: string;
        autoPublishedCount: number;
        pendingReviewCount: number;
      };
      expect(manualRes.publishAutoMode).toBe('manual');
      expect(manualRes.autoPublishedCount).toBe(0);
      expect(manualRes.autoPublishedRevision).toBeUndefined();
      expect(manualRes.pendingReviewCount).toBe(6);
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');

      // === 3. Switch to 'full_auto' & reprocess ===
      await fetch(`${master.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ publishAutoMode: 'full_auto' }),
      });

      const fullRes = (await (
        await fetch(`${master.url}/api/admin/sleep/run`, {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ day: today, force: true, reprocess: true }),
        })
      ).json()) as {
        publishAutoMode: string;
        autoPublishedRevision?: string;
        autoPublishedCount: number;
        pendingReviewCount: number;
      };
      expect(fullRes.publishAutoMode).toBe('full_auto');
      expect(fullRes.autoPublishedCount).toBe(6);
      expect(fullRes.pendingReviewCount).toBe(0);
      expect(fullRes.autoPublishedRevision).toBe('rev_0002');
      expect(publishedRevs).toEqual(['rev_0001', 'rev_0002']);

      const rev2 = master.publishEngine.getSnapshotBundle('rev_0002')!;
      expect(rev2.files['skills/docker-build/base.md']).toBeTruthy();
      expect(rev2.files['skills/docker-build/models/gemini.md']).toBeTruthy();
      // Unrelated proposals STILL untouched!
      expect(rev2.files['topics/decisions/unrelated-pending.md']).toBeUndefined();
      expect(rev2.files['topics/decisions/unrelated-approved.md']).toBeUndefined();
      expect(master.publishEngine.getProposal('prop_unrelated_delete_same_path')?.status).toBe('pending');
      expect(master.publishEngine.getProposal('prop_unrelated_approved')?.status).toBe('approved');
    } finally {
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces all 4 Hard Core gates under tiered & full_auto: Gate 1 missing evidence, Gate 2 secret leak, Gate 3 >20% blast radius, delete hold in tiered, 1s rollback & Dashboard UI safety', async () => {
    const dir = makeTempDir('lan-mem-policy-gates-');
    const ADMIN = 'adm_policy_gates_secret_2026';
    const master = new MasterServer(makeMasterConfig(dir, ADMIN));
    await master.start();

    const worker = new WorkerDaemon({
      machineId: 'm_gate_w',
      masterUrl: master.url,
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await worker.start();

    try {
      const today = formatLocalDate();
      const pair = master.auth.issuePairingCode();
      await worker.pairWithMaster(pair.pairingCode);

      // Ingest 1 real event as valid evidence anchor
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_gate_w',
        events: [
          makeSampleEvent(today, {
            machineId: 'm_gate_w',
            sessionId: 's_g',
            eventId: 'e_valid',
            signals: { hasError: true, retryCount: 1, userInterrupted: false, userCorrected: false },
            steps: [
              {
                stepId: 'p_001',
                kind: 'tool_call',
                startedAt: new Date().toISOString(),
                durationMs: 100,
                toolName: 'secret_tool',
                status: 'error',
                errorMessage: 'auth failed',
              },
            ],
          }),
        ],
      });
      const validRef = { machineId: 'm_gate_w', sessionId: 's_g', eventId: 'e_valid' };

      // 1. Gate 1 (Missing Evidence) under default 'tiered' -> POST /api/proposals/propose holds in 'pending' (NOT published!)
      const ghostRes = await fetch(`${master.url}/api/proposals/propose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${worker.token}`,
        },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_gate_w',
          proposal: {
            proposalId: 'prop_ghost_ev_auto',
            kind: 'pitfall',
            title: 'Hallucinated pitfall',
            summary: 'Missing evidence ref',
            content: '# Ghost\nNo real event behind this.',
            featureTags: ['ghost'],
            targetPath: 'topics/pitfalls/ghost.md',
            evidenceRefs: [{ machineId: 'm_gate_w', sessionId: 's_g', eventId: 'e_does_not_exist' }],
            confidence: 0.9,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        }),
      });
      expect(ghostRes.status).toBe(201);
      const ghostJson = (await ghostRes.json()) as {
        status: string;
        autoPublished: boolean;
        autoPublishNote?: string;
      };
      expect(ghostJson.status).toBe('pending');
      expect(ghostJson.autoPublished).toBe(false);
      expect(ghostJson.autoPublishNote).toContain('Evidence Gate');
      const ghostSaved = master.publishEngine.getProposal('prop_ghost_ev_auto');
      expect(ghostSaved?.status).toBe('pending');
      expect(ghostSaved?.reviewNote).toContain('[Auto-Publish Hold]');
      expect(master.publishEngine.getCurrentRevision()).toBeNull();

      // 2. Gate 2 (Secondary Redaction Leak) during SleepDistiller under 'tiered':
      //    A misbehaving Teacher LLM leaks an API key in its guidance -> Redaction Gate holds ALL leaky proposals in 'pending'!
      const leakyLlm: LlmService = {
        providerName: 'leaky-teacher',
        async complete() {
          return {
            content: 'Use api key sk-proj-SUPERLEAKEDSECRET9999999999 to authenticate.',
            promptTokens: 20,
            completionTokens: 20,
            estimatedUsd: 0.0001,
            model: 'leaky-v1',
          };
        },
      };
      const leakyDistiller = new SleepDistiller(master, { llm: leakyLlm });
      const leakySleepRes = await leakyDistiller.runNightlyConsolidation({
        day: today,
        force: true,
      });
      expect(leakySleepRes.autoPublishedCount).toBe(0);
      expect(leakySleepRes.autoPublishedRevision).toBeUndefined();
      expect(leakySleepRes.pendingReviewCount).toBe(4);
      expect(
        leakySleepRes.autoPublishRejectedReasons?.some((r) =>
          r.includes('Redaction Gate')
        )
      ).toBe(true);
      expect(master.publishEngine.getCurrentRevision()).toBeNull();
      // Every held proposal must be 'pending' (NEVER left stranded in 'approved'!)
      expect(master.publishEngine.listProposals('approved').length).toBe(0);

      // 3. Seed 4 valid published curated files in rev_0001 so we can test delete + Gate 3 Blast-Radius!
      const seedIds: string[] = [];
      for (let i = 1; i <= 4; i++) {
        const p = master.publishEngine.submitProposal({
          proposalId: `prop_seed_${i}`,
          kind: 'decision',
          title: `Seed Decision ${i}`,
          summary: `Seed ${i}`,
          content: `# Seed ${i}\nClean content.`,
          featureTags: ['seed'],
          targetPath: `topics/decisions/seed-${i}.md`,
          evidenceRefs: [validRef],
          confidence: 0.95,
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        seedIds.push(p.proposalId);
      }
      const seedPub = await master.evaluateAutoPublishForProposals(seedIds);
      expect(seedPub.autoPublishedCount).toBe(4);
      expect(seedPub.autoPublishedRevision).toBe('rev_0001');

      // 4. Delete operation in 'tiered' mode MUST stay pending (NOT eligible)!
      const delOne = master.publishEngine.submitProposal({
        proposalId: 'prop_del_one_tiered',
        kind: 'decision',
        title: 'Delete seed 1',
        summary: 'Remove seed 1',
        content: '',
        operation: 'delete',
        featureTags: ['cleanup'],
        targetPath: 'topics/decisions/seed-1.md',
        evidenceRefs: [validRef],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      expect(isProposalEligibleForAutoPublish(delOne, 'tiered').eligible).toBe(false);
      expect(isProposalEligibleForAutoPublish(delOne, 'full_auto').eligible).toBe(true);

      const delTieredEval = await master.evaluateAutoPublishForProposals([delOne.proposalId]);
      expect(delTieredEval.autoPublishedCount).toBe(0);
      expect(delTieredEval.pendingReviewCount).toBe(1);
      expect(master.publishEngine.getProposal(delOne.proposalId)?.status).toBe('pending');
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');

      // 5. Gate 3 (Blast-Radius > 20%) under 'full_auto': deleting 3 of 4 published files MUST trip circuit breaker & revert ALL to 'pending'!
      await master.updateRuntimeConfig({ publishAutoMode: 'full_auto' });
      const massDelIds: string[] = [delOne.proposalId];
      for (let i = 2; i <= 3; i++) {
        const dp = master.publishEngine.submitProposal({
          proposalId: `prop_mass_del_auto_${i}`,
          kind: 'decision',
          title: `Delete seed ${i}`,
          summary: 'Mass delete',
          content: '',
          operation: 'delete',
          featureTags: ['wipe'],
          targetPath: `topics/decisions/seed-${i}.md`,
          evidenceRefs: [validRef],
          confidence: 0.9,
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        massDelIds.push(dp.proposalId);
      }
      const blastEval = await master.evaluateAutoPublishForProposals(massDelIds);
      expect(blastEval.autoPublishedCount).toBe(0);
      expect(blastEval.trippedBlastRadius).toBe(true);
      expect(blastEval.rejectedReasons.some((r) => r.includes('Blast-Radius Guard'))).toBe(true);
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');
      // ZERO proposals left stuck in 'approved' — all reverted cleanly to 'pending' with [Auto-Publish Hold]!
      expect(master.publishEngine.listProposals('approved').length).toBe(0);
      for (const id of massDelIds) {
        const cur = master.publishEngine.getProposal(id);
        expect(cur?.status).toBe('pending');
        expect(cur?.reviewNote).toContain('[Auto-Publish Hold]');
      }

      // 6. Mixed batch (1 valid + 1 leaky) in evaluateAutoPublishForProposals:
      //    valid item auto-publishes while leaky item is held back as 'pending' with [Auto-Publish Hold]!
      const validExtra = master.publishEngine.submitProposal({
        proposalId: 'prop_extra_v2',
        kind: 'decision',
        title: 'Extra v2',
        summary: 'Add extra file',
        content: '# Extra V2',
        featureTags: ['extra'],
        targetPath: 'topics/decisions/extra-v2.md',
        evidenceRefs: [validRef],
        confidence: 0.95,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      const leakyExtra = master.publishEngine.submitProposal({
        proposalId: 'prop_leaky_mixed',
        kind: 'decision',
        title: 'Leaky mixed item',
        summary: 'Contains key',
        content: 'token is ghp_1234567890abcdefghijklmnop',
        featureTags: ['leak'],
        targetPath: 'topics/decisions/leaky-mixed.md',
        evidenceRefs: [validRef],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      const v2Eval = await master.evaluateAutoPublishForProposals([
        validExtra.proposalId,
        leakyExtra.proposalId,
      ]);
      expect(v2Eval.autoPublishedRevision).toBe('rev_0002');
      expect(v2Eval.autoPublishedCount).toBe(1);
      expect(v2Eval.autoPublishedIds).toEqual([validExtra.proposalId]);
      expect(v2Eval.pendingReviewCount).toBe(1);
      expect(v2Eval.rejectedReasons.some((r) => r.includes('Redaction Gate'))).toBe(true);
      expect(master.publishEngine.getProposal(leakyExtra.proposalId)?.status).toBe('pending');
      expect(master.publishEngine.getProposal(leakyExtra.proposalId)?.reviewNote).toContain('[Auto-Publish Hold]');
      expect(master.publishEngine.listProposals('approved').length).toBe(0);

      // 1-second atomic rollback works cleanly on auto-published revisions!
      master.publishEngine.rollbackToRevision('rev_0001');
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');

      // 7. Dashboard UI contains publish automation policy selector, live badges, zero inline onclick, and valid JS!
      expect(DASHBOARD_HTML).toContain('id="cfgPublishAutoMode"');
      expect(DASHBOARD_HTML).toContain('id="overviewPublishModeBadge"');
      expect(DASHBOARD_HTML).toContain('id="proposalsPublishModeBadge"');
      expect(DASHBOARD_HTML).toContain('id="settingsPublishModeBadge"');
      expect(DASHBOARD_HTML).toContain('data-action="save-publish-mode"');
      expect(DASHBOARD_HTML).toContain('value="tiered"');
      expect(DASHBOARD_HTML).toContain('value="manual"');
      expect(DASHBOARD_HTML).toContain('value="full_auto"');
      expect(DASHBOARD_HTML).not.toMatch(/\sonclick=/i);
      const scriptMatch = DASHBOARD_HTML.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).toBeTruthy();
      expect(() => new Function(scriptMatch![1])).not.toThrow();
    } finally {
      await worker.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hardens isolation, security & partial runs: pre-existing draft/gate-hold isolation, in-run merge dedup, cross-worker overwrite 409, legacy runtime-config migration, yielded_to_foreground & budget_capped partial auto-publish', async () => {
    const dir = makeTempDir('lan-mem-policy-hardening-');
    const ADMIN = 'adm_policy_hardening_secret_2026';
    const today = formatLocalDate();

    // 1. Legacy runtime-config.json without publishAutoMode (and saved teacherProfiles) migrates cleanly to 'tiered'
    const legacyNvme = path.join(dir, 'legacy-nvme');
    fs.mkdirSync(legacyNvme, { recursive: true });
    fs.writeFileSync(
      path.join(legacyNvme, 'runtime-config.json'),
      JSON.stringify(
        {
          teacherApiBaseUrl: 'https://api.deepseek.com/v1',
          teacherApiKey: 'sk-legacy-preserved-key-9999',
          teacherModel: 'deepseek-reasoner',
          dailyMaxTeacherUsd: 1.25,
          dailyMaxTeacherTokens: 300000,
          sleepCronHour: 3,
          sleepFlushWaitMs: 9000,
          activeTeacherProfileId: 'tk_legacy1',
          teacherProfiles: [
            {
              id: 'tk_legacy1',
              name: 'Legacy DeepSeek',
              provider: 'deepseek',
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'sk-legacy-preserved-key-9999',
              model: 'deepseek-reasoner',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        null,
        2
      ),
      'utf8'
    );
    const legacyMaster = new MasterServer({
      ...makeMasterConfig(path.join(dir, 'legacy-m'), ADMIN),
      nvmeDir: legacyNvme,
    });
    try {
      const migrated = legacyMaster.loadRuntimeConfig();
      expect(migrated.publishAutoMode).toBe('tiered');
      expect(migrated.activeTeacherProfileId).toBe('tk_legacy1');
      expect(migrated.teacherProfiles?.length).toBe(1);
      expect(migrated.teacherApiKey).toBe('sk-legacy-preserved-key-9999');

      // Updating publishAutoMode must NOT clobber saved teacherProfiles!
      const updated = await legacyMaster.updateRuntimeConfig({
        publishAutoMode: 'manual',
      });
      expect(updated.publishAutoMode).toBe('manual');
      expect(updated.activeTeacherProfileId).toBe('tk_legacy1');
      expect(updated.teacherProfiles?.length).toBe(1);
      expect(updated.teacherApiKey).toBe('sk-legacy-preserved-key-9999');
    } finally {
      await legacyMaster.stop();
    }

    // 2. isProposalEligibleForAutoPublish rejects path traversal & unknown operations
    expect(
      isProposalEligibleForAutoPublish(
        {
          proposalId: 'prop_trav',
          kind: 'pitfall',
          title: 'Traversal',
          summary: 'Bad path',
          content: '# Bad',
          featureTags: [],
          targetPath: 'topics/../skills/evil/base.md',
          evidenceRefs: [],
          confidence: 0.9,
          status: 'pending',
          createdAt: new Date().toISOString(),
        },
        'tiered'
      ).eligible
    ).toBe(false);
    expect(
      isProposalEligibleForAutoPublish(
        {
          proposalId: 'prop_badop',
          kind: 'pitfall',
          title: 'Bad op',
          summary: 'Bad op',
          content: '',
          operation: 'DELETE' as unknown as 'delete',
          featureTags: [],
          targetPath: 'topics/pitfalls/badop.md',
          evidenceRefs: [],
          confidence: 0.9,
          status: 'pending',
          createdAt: new Date().toISOString(),
        },
        'tiered'
      ).eligible
    ).toBe(false);

    // 3. SleepDistiller pre-existing draft / gate-hold isolation + in-run merge count accuracy
    const master = new MasterServer(makeMasterConfig(path.join(dir, 'main'), ADMIN));
    await master.start();
    const w1 = new WorkerDaemon({
      machineId: 'm_h1',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w1'),
      localPort: 0,
    });
    const w2 = new WorkerDaemon({
      machineId: 'm_h2',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w2'),
      localPort: 0,
    });
    await w1.start();
    await w2.start();

    try {
      await w1.pairWithMaster(master.auth.issuePairingCode().pairingCode);
      await w2.pairWithMaster(master.auth.issuePairingCode().pairingCode);

      // 3a. Cross-worker overwrite & same-worker kind/path morphing rejected with 409 Conflict
      const w1Skill = await w1.proposeLearning({
        kind: 'skill_base',
        skillName: 'owned-w1',
        title: 'W1 Skill',
        summary: 'Kept pending in tiered',
        content: '# W1 Skill Content',
      });
      expect(w1Skill.status).toBe('pending');
      const w2Pit = await w2.proposeLearning({
        kind: 'pitfall',
        targetSlug: 'w2-anchor-pit',
        title: 'W2 Anchor',
        summary: 'W2 pitfall',
        content: '# W2 Pitfall',
      });
      expect(w2Pit.status).toBe('published');
      // Immediate local recall on w2 without calling syncSnapshot()
      expect(w2.mcpRetriever.loadCurated({ path: w2Pit.targetPath }).found).toBe(true);

      const crossOverwrite = await fetch(`${master.url}/api/proposals/propose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${w2.token}`,
        },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_h2',
          proposal: {
            proposalId: w1Skill.proposalId,
            kind: 'pitfall',
            title: 'Hijack by w2',
            summary: 'Hijack',
            content: '# Hijacked',
            featureTags: [],
            targetPath: 'topics/pitfalls/hijacked.md',
            evidenceRefs: [w2Pit.evidenceRef],
            confidence: 0.9,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        }),
      });
      expect(crossOverwrite.status).toBe(409);
      expect(master.publishEngine.getProposal(w1Skill.proposalId)?.kind).toBe('skill_base');
      expect(master.publishEngine.hasPublishedProposal(w1Skill.proposalId)).toBe(false);

      // Same-worker morphing pending skill_base -> low-risk pitfall must also return 409
      const sameWorkerMorph = await fetch(`${master.url}/api/proposals/propose`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${w1.token}`,
        },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_h1',
          proposal: {
            proposalId: w1Skill.proposalId,
            kind: 'pitfall',
            title: 'Morphed skill',
            summary: 'Trying to morph pending skill into pitfall',
            content: '# Morphed',
            featureTags: [],
            targetPath: 'topics/pitfalls/morphed.md',
            evidenceRefs: [w1Skill.evidenceRef],
            confidence: 0.9,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
        }),
      });
      expect(sameWorkerMorph.status).toBe(409);

      // 3b. Pre-existing manual-mode pending draft AND Gate-1 held proposal MUST NOT be hijacked or poison clean SleepDistiller run
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_h1',
        events: [
          makeSampleEvent(today, {
            machineId: 'm_h1',
            sessionId: 's_iso',
            eventId: 'e_iso_1',
            signals: { hasError: true, retryCount: 1, userInterrupted: false, userCorrected: false },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 120, toolName: 'docker_build', status: 'error', errorMessage: 'err1' }],
          }),
          makeSampleEvent(today, {
            machineId: 'm_h1',
            sessionId: 's_iso',
            eventId: 'e_iso_2',
            signals: { hasError: true, retryCount: 2, userInterrupted: false, userCorrected: false },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 140, toolName: 'docker_build', status: 'error', errorMessage: 'err2' }],
          }),
          makeSampleEvent(today, {
            machineId: 'm_h1',
            sessionId: 's_iso',
            eventId: 'e_iso_3',
            signals: { hasError: false, retryCount: 0, userInterrupted: false, userCorrected: true },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 90, toolName: 'pnpm_run', status: 'ok' }],
          }),
        ],
      });

      // Pre-existing manual draft on SAME targetPath as docker_build pitfall!
      master.publishEngine.submitProposal({
        proposalId: 'prop_preexisting_manual_docker',
        kind: 'pitfall',
        title: 'UNREVIEWED MANUAL DRAFT',
        summary: 'Must never be hijacked into auto-publish',
        content: '# UNREVIEWED MANUAL DRAFT CONTENT',
        featureTags: ['manual'],
        targetPath: 'topics/pitfalls/docker-build.md',
        evidenceRefs: [{ machineId: 'm_h1', sessionId: 's_iso', eventId: 'e_iso_1' }],
        confidence: 0.5,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      // Pre-existing Gate-1 poisoned proposal on SAME targetPath as pnpm_run decision!
      master.publishEngine.submitProposal({
        proposalId: 'prop_preexisting_gate1_pnpm',
        kind: 'decision',
        title: 'Poisoned decision',
        summary: 'Invalid evidence ref',
        content: '# Poisoned',
        featureTags: ['bad'],
        targetPath: 'topics/decisions/pnpm-run.md',
        evidenceRefs: [{ machineId: 'm_h1', sessionId: 's_iso', eventId: 'e_DOES_NOT_EXIST' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      await master.evaluateAutoPublishForProposals(['prop_preexisting_gate1_pnpm']);

      const distiller = new SleepDistiller(master);
      const isoRun = await distiller.runNightlyConsolidation({ day: today, force: true });
      expect(isoRun.status).toBe('completed');
      // 3 timelines + 1 merged docker-build pitfall + 1 pnpm-run decision (5 auto-published)
      // + 1 merged docker-build skill_base + 1 merged docker-build skill_model_overlay (2 pending)
      // Total unique proposalsCreated MUST equal autoPublishedCount + pendingReviewCount = 7!
      expect(isoRun.proposalsCreated.length).toBe(7);
      expect(isoRun.autoPublishedCount).toBe(5);
      expect(isoRun.pendingReviewCount).toBe(2);
      expect(isoRun.autoPublishRejectedReasons).toBeUndefined();
      // Pre-existing manual draft & gate-held proposal MUST both still be untouched in pending!
      expect(master.publishEngine.getProposal('prop_preexisting_manual_docker')?.status).toBe('pending');
      expect(master.publishEngine.hasPublishedProposal('prop_preexisting_manual_docker')).toBe(false);
      expect(master.publishEngine.getProposal('prop_preexisting_gate1_pnpm')?.status).toBe('pending');
      const latestFiles = master.publishEngine.getSnapshotBundle()?.files ?? {};
      expect(latestFiles['topics/pitfalls/docker-build.md']).not.toContain('UNREVIEWED MANUAL DRAFT');
      expect(latestFiles['topics/decisions/pnpm-run.md']).toContain('pnpm_run');

      // 4. Partial SleepDistiller runs under 'tiered': yielded_to_foreground + checkpoint resume
      const yieldDay = '2026-10-15';
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_h1',
        events: [
          makeSampleEvent(yieldDay, {
            machineId: 'm_h1',
            sessionId: 's_y',
            eventId: 'e_y1',
            signals: { hasError: true, retryCount: 1, userInterrupted: false, userCorrected: false },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 100, toolName: 'tool_y1', status: 'error', errorMessage: 'e1' }],
          }),
          makeSampleEvent(yieldDay, {
            machineId: 'm_h1',
            sessionId: 's_y',
            eventId: 'e_y2',
            signals: { hasError: false, retryCount: 0, userInterrupted: false, userCorrected: true },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 100, toolName: 'tool_y2', status: 'ok' }],
          }),
        ],
      });
      master.nodeMonitor.recordHeartbeat(
        {
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_h1',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        },
        null
      );
      let yieldStep = 0;
      const yieldDistiller = new SleepDistiller(master, {
        distillationStrategy: {
          async distill(_env, _trimmed, ctx) {
            yieldStep += 1;
            if (yieldStep === 1) {
              // Simulate worker waking up into ONLINE_BUSY right after event #1 is distilled
              master.nodeMonitor.recordHeartbeat(
                {
                  protocolVersion: PROTOCOL_VERSION,
                  machineId: 'm_h1',
                  status: 'ONLINE_BUSY',
                  activeSessions: 1,
                  outboxDepth: 0,
                  timestamp: new Date().toISOString(),
                },
                null
              );
            }
            return `Distilled guidance for ${ctx.primaryTool} #${yieldStep}`;
          },
        },
      });
      const yRun1 = await yieldDistiller.runNightlyConsolidation({ day: yieldDay, force: false });
      expect(yRun1.status).toBe('yielded_to_foreground');
      expect(yRun1.deferredCount).toBe(1);
      // Event #1 (hasError) -> 2 auto-published (timeline + pitfall) + 2 pending (skill_base + skill_model_overlay)
      expect(yRun1.proposalsCreated.length).toBe(4);
      expect(yRun1.autoPublishedCount).toBe(2);
      expect(yRun1.pendingReviewCount).toBe(2);
      expect(yRun1.autoPublishedRevision).toBeTruthy();

      // Worker goes idle -> resume processes ONLY remaining event #2 (userCorrected -> 2 auto-published, 0 pending)
      master.nodeMonitor.recordHeartbeat(
        {
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_h1',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        },
        null
      );
      const yRun2 = await yieldDistiller.runNightlyConsolidation({ day: yieldDay, force: false });
      expect(yRun2.status).toBe('completed');
      expect(yRun2.skippedAlreadyDistilledCount).toBe(1);
      expect(yRun2.proposalsCreated.length).toBe(2);
      expect(yRun2.autoPublishedCount).toBe(2);
      expect(yRun2.pendingReviewCount).toBe(0);
      expect(yRun2.autoPublishedRevision).not.toBe(yRun1.autoPublishedRevision);

      // 5. Partial SleepDistiller run under 'tiered': budget_capped after event #1 + resume
      const budgetDay = '2026-10-16';
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_h1',
        events: [
          makeSampleEvent(budgetDay, {
            machineId: 'm_h1',
            sessionId: 's_b',
            eventId: 'e_b1',
            signals: { hasError: false, retryCount: 0, userInterrupted: false, userCorrected: true },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 80, toolName: 'tool_b1', status: 'ok' }],
          }),
          makeSampleEvent(budgetDay, {
            machineId: 'm_h1',
            sessionId: 's_b',
            eventId: 'e_b2',
            signals: { hasError: true, retryCount: 1, userInterrupted: false, userCorrected: false },
            steps: [{ stepId: 'p_001', kind: 'tool_call', startedAt: new Date().toISOString(), durationMs: 80, toolName: 'tool_b2', status: 'error', errorMessage: 'e2' }],
          }),
        ],
      });
      let budgetCalls = 0;
      const budgetDistiller = new SleepDistiller(master, {
        distillationStrategy: {
          async distill(_env, _trimmed, ctx) {
            budgetCalls += 1;
            if (budgetCalls === 2) {
              throw new BudgetExceededError('Daily budget ceiling reached');
            }
            return `Budget-safe guidance for ${ctx.primaryTool}`;
          },
        },
      });
      const bRun1 = await budgetDistiller.runNightlyConsolidation({ day: budgetDay, force: true });
      expect(bRun1.status).toBe('budget_capped');
      expect(bRun1.deferredCount).toBe(1);
      expect(bRun1.autoPublishedCount).toBe(2);
      expect(bRun1.autoPublishedRevision).toBeTruthy();

      const bRun2 = await budgetDistiller.runNightlyConsolidation({ day: budgetDay, force: true });
      expect(bRun2.status).toBe('completed');
      expect(bRun2.skippedAlreadyDistilledCount).toBe(1);
      expect(bRun2.autoPublishedCount).toBe(2);
      expect(bRun2.pendingReviewCount).toBe(2);
    } finally {
      await w1.stop();
      await w2.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
