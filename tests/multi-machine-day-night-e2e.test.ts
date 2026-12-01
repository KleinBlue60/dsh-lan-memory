import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LlmService } from '@lan-memory/protocol';
import {
  BudgetGuardedLlmService,
  formatLocalDate,
  generateHandoffToken,
} from '@lan-memory/core-kernel';
import { MasterServer } from '@lan-memory/master';
import { WorkerDaemon } from '@lan-memory/worker-daemon';
import { SleepDistiller } from '@lan-memory/plugin-sleep-distiller';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Multi-Machine LAN Day-Night End-to-End Loop (C01, C05, C06, C12, C13, C14, E01-E10)', () => {
  it('runs complete multi-machine pairing, offline WAL replay, active probe, causal auto-stitch, sleep distillation, 4-layer publish gate, rollback & tamper self-repair', async () => {
    const root = makeTempDir('lan-mem-e2e-');
    const master = new MasterServer({
      masterId: 'nas-dxp4800-plus',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'admin-secret-999',
      nvmeDir: path.join(root, 'master', 'nvme'),
      rawDir: path.join(root, 'master', 'raw'),
      stagingDir: path.join(root, 'master', 'staging'),
      publishedDir: path.join(root, 'master', 'published'),
      probeTimeoutMs: 800,
      // Explicitly exercise manual staging -> review -> 4-layer publish workflow
      publishAutoMode: 'manual',
    });
    await master.start();

    const pc1 = new WorkerDaemon({
      machineId: 'm_pc1_5060ti',
      masterUrl: master.url,
      dataDir: path.join(root, 'pc1'),
      localPort: 0,
      localOnlyPatterns: ['private-finance'],
    });
    const laptop = new WorkerDaemon({
      machineId: 'm_laptop',
      masterUrl: master.url,
      dataDir: path.join(root, 'laptop'),
      localPort: 0,
      antigravitySkillsDir: path.join(root, 'laptop', 'ag-skills'),
    });

    await pc1.start();
    await laptop.start();
    let activePc1: WorkerDaemon | null = pc1;

    try {
      // === E01: Zero-Trust Device Pairing & Spoofing Protection (C01) ===
      const unauthRes = await fetch(`${master.url}/api/snapshot/current`);
      expect(unauthRes.status).toBe(401);

      const pair1 = master.auth.issuePairingCode();
      const pair2 = master.auth.issuePairingCode();
      await pc1.pairWithMaster(pair1.pairingCode);
      await laptop.pairWithMaster(pair2.pairingCode);

      // Spoofing check: pc1 token CANNOT ingest events claiming machineId = m_laptop
      const spoofRes = await fetch(`${master.url}/api/events/ingest`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${pc1.token}`,
        },
        body: JSON.stringify({
          protocolVersion: '1.0',
          machineId: 'm_laptop',
          events: [],
        }),
      });
      expect(spoofRes.status).toBe(403);

      // === E02 & E06 & C06: Out-of-order Arrival, Active Health Probe & Non-Blocking Causal Auto-Stitch ===
      const sharedHandoff = generateHandoffToken();
      const today = formatLocalDate();

      // Laptop receives handoff from PC1 and uploads downstream event FIRST while PC1 is temporarily offline/unreachable!
      await laptop.startSession({
        sessionId: 's_lap_01',
        agentType: 'dsh',
        modelId: 'qwen3-8b',
        targetTailId: sharedHandoff,
      });
      const laptopDownstream = laptop.captureEvent({
        sessionId: 's_lap_01',
        eventId: 'e_001',
        headId: sharedHandoff,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'dsh',
        modelId: 'qwen3-8b',
        capturedBy: 'plugin-dsh',
        durationMs: 3200,
        signals: {
          hasError: true,
          retryCount: 2,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'p_001',
            kind: 'tool_call',
            startedAt: new Date().toISOString(),
            durationMs: 1200,
            toolName: 'docker-restart',
            status: 'error',
            inputRedacted: { container: 'nginx', apiKey: 'sk-proj-secret1234567890abcd' },
            outputRedacted: 'ERROR: permission denied '.repeat(200), // >4KB verbose log to test C13 skeleton trim!
            errorMessage: 'permission denied on docker.sock',
          },
          {
            stepId: 'p_002',
            kind: 'tool_result',
            startedAt: new Date().toISOString(),
            durationMs: 900,
            toolName: 'docker-restart',
            status: 'ok',
            outputRedacted: 'restarted nginx successfully via compose',
          },
        ],
      });
      laptop.endSession('s_lap_01');

      const lapFlush = await laptop.flushOutbox();
      expect(lapFlush?.linkStates[laptopDownstream.idempotencyKey]).toBe('PENDING_LINK');
      expect(master.causalStore.listPendingLinkKeys()).toContain(
        laptopDownstream.idempotencyKey
      );

      // Simulate PC1 temporarily stopping (unreachable) -> Master actively probes PC1 -> marks OFFLINE without blocking!
      await pc1.stop();
      activePc1 = null;
      const probeOffline = await master.nodeMonitor.probeNode(
        'm_pc1_5060ti',
        sharedHandoff
      );
      expect(probeOffline.reachable).toBe(false);
      expect(probeOffline.status).toBe('OFFLINE');

      // === C05: Offline Resilience + Hard Restart + Idempotent Replay ===
      const pc1Restarted = new WorkerDaemon({
        machineId: 'm_pc1_5060ti',
        masterUrl: master.url,
        dataDir: path.join(root, 'pc1'),
        localPort: 0,
        deviceToken: pc1.token ?? undefined,
        localOnlyPatterns: ['private-finance'],
      });
      activePc1 = pc1Restarted;
      // Queue events while local daemon hasn't even flushed yet (simulating offline work)
      await pc1Restarted.startSession({
        sessionId: 's_pc1_01',
        agentType: 'antigravity',
        modelId: 'gemini-4-neon',
        workspacePath: 'D:\\projects\\infra',
      });
      const pc1Upstream = pc1Restarted.captureEvent({
        sessionId: 's_pc1_01',
        eventId: 'e_001',
        headId: null,
        tailId: sharedHandoff,
        tailStatus: 'HANDOFF',
        agentType: 'antigravity',
        modelId: 'gemini-4-neon',
        capturedBy: 'plugin-antigravity',
        durationMs: 1100,
        signals: {
          hasError: false,
          retryCount: 0,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'p_001',
            kind: 'thinking',
            startedAt: new Date().toISOString(),
            durationMs: 400,
            contentRedacted: 'Handing off nginx container restart to laptop worker.',
          },
        ],
      });

      // Also capture a LOCAL_ONLY sensitive event on PC1 (C12: MUST NEVER reach cloud Teacher!)
      pc1Restarted.captureEvent({
        sessionId: 's_pc1_priv',
        eventId: 'e_001',
        headId: null,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'antigravity',
        modelId: 'gemini-4-neon',
        capturedBy: 'plugin-antigravity',
        workspacePath: 'D:\\private-finance\\tax-2026',
        durationMs: 500,
        signals: {
          hasError: true,
          retryCount: 1,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'p_001',
            kind: 'assistant_text',
            startedAt: new Date().toISOString(),
            durationMs: 500,
            contentRedacted: 'TOP_SECRET_TAX_REPORT_NEVER_SEND_TO_CLOUD',
          },
        ],
      });
      pc1Restarted.endSession('s_pc1_01');
      await pc1Restarted.stop(); // Simulate crash/restart BEFORE flushing!
      activePc1 = null;

      // Restart PC1 from same WAL outbox.db and reconnect
      const pc1Recovered = new WorkerDaemon({
        machineId: 'm_pc1_5060ti',
        masterUrl: master.url,
        dataDir: path.join(root, 'pc1'),
        localPort: 0,
        deviceToken: pc1.token ?? undefined,
        localOnlyPatterns: ['private-finance'],
      });
      activePc1 = pc1Recovered;
      await pc1Recovered.start();
      expect(pc1Recovered.outbox.getPendingCount()).toBe(2);

      // Flush once -> upstream arrives and AUTOMATICALLY STITCHES laptop's PENDING_LINK!
      const pc1Flush = await pc1Recovered.flushOutbox();
      expect(pc1Flush?.acceptedIds.length).toBe(2);
      expect(pc1Flush?.stitchedIds).toContain(laptopDownstream.idempotencyKey);
      expect(master.causalStore.listPendingLinkKeys()).toEqual([]);

      // Verify full cross-machine causal chain reconstruction!
      const chain = master.causalStore.getCausalChain(
        'm_laptop',
        's_lap_01',
        'e_001'
      );
      expect(chain.length).toBe(2);
      expect(chain[0].event.machineId).toBe('m_pc1_5060ti');
      expect(chain[1].event.machineId).toBe('m_laptop');
      // Verify secret was redacted before leaving laptop
      expect(JSON.stringify(chain[1].event)).not.toContain('sk-proj-secret1234567890abcd');

      // === E08 & E09 & C12 & C13: Nightly Sleep Consolidation, Idle Lease, LOCAL_ONLY Egress Guard & Budget Cap ===
      await pc1Recovered.sendHeartbeat();
      await laptop.sendHeartbeat();

      // Test Idle Lease deferral when laptop is ONLINE_BUSY
      await laptop.startSession({
        sessionId: 's_busy_now',
        agentType: 'dsh',
        modelId: 'qwen3-8b',
      });
      await laptop.sendHeartbeat();

      const teacherPromptsSeen: string[] = [];
      const mockTeacher: LlmService = {
        providerName: 'mock-teacher',
        async complete(messages) {
          const joined = messages.map((m) => m.content).join('\n');
          teacherPromptsSeen.push(joined);
          return {
            content: '建议使用 docker compose restart 代替直接操作 docker.sock，避免权限报错。',
            promptTokens: 300,
            completionTokens: 80,
            estimatedUsd: 0.002,
            model: 'teacher-v1',
          };
        },
      };

      const guardedTeacher = new BudgetGuardedLlmService(mockTeacher, {
        maxTokensPerDay: 50_000,
        maxUsdPerDay: 0.5,
      });

      const distiller = new SleepDistiller(master, { llm: guardedTeacher });
      const deferred = await distiller.runNightlyConsolidation({ day: today });
      expect(deferred.status).toBe('deferred_busy');
      expect(deferred.busyMachines).toContain('m_laptop');

      // Laptop finishes session -> ONLINE_IDLE -> Sleep Consolidation runs!
      laptop.endSession('s_busy_now');
      await laptop.sendHeartbeat();

      const sleepRes = await distiller.runNightlyConsolidation({ day: today });
      expect(sleepRes.status).toBe('completed');
      expect(sleepRes.backupFile && fs.existsSync(sleepRes.backupFile)).toBe(true);
      expect(sleepRes.skippedLocalOnlyCount).toBe(1);
      expect(sleepRes.dpoPairsExported).toBeGreaterThanOrEqual(1);
      expect(sleepRes.proposalsCreated.length).toBeGreaterThanOrEqual(4);

      // Verify POST /api/admin/sleep/run HTTP endpoint integration
      master.registerSleepRunner((opts) =>
        distiller.runNightlyConsolidation({ day: opts.day, force: opts.force })
      );
      const httpSleepRes = await fetch(`${master.url}/api/admin/sleep/run`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer admin-secret-999',
        },
        body: JSON.stringify({ day: today, force: true }),
      });
      expect(httpSleepRes.status).toBe(200);
      const httpSleepJson = (await httpSleepRes.json()) as {
        status: string;
        proposalsCreated: unknown[];
      };
      expect(httpSleepJson.status).toBe('completed');
      // Re-running on same day without reprocess must not duplicate proposals (distilled_events dedup)
      expect(httpSleepJson.proposalsCreated.length).toBe(0);

      // C12 CRITICAL ASSERTION: LOCAL_ONLY content NEVER reached cloud Teacher!
      expect(teacherPromptsSeen.join('\n')).not.toContain(
        'TOP_SECRET_TAX_REPORT_NEVER_SEND_TO_CLOUD'
      );
      // C13 CRITICAL ASSERTION: 4KB raw output was skeleton-trimmed before Teacher!
      for (const prompt of teacherPromptsSeen) {
        expect(prompt.length).toBeLessThan(4000);
      }

      // === C13 Hard Daily Budget Cap Test ===
      const tinyBudgetTeacher = new BudgetGuardedLlmService(mockTeacher, {
        maxTokensPerDay: 10, // Tiny cap triggers immediate budget cap!
        maxUsdPerDay: 0.0001,
      });
      const budgetDistiller = new SleepDistiller(master, { llm: tinyBudgetTeacher });
      const cappedRes = await budgetDistiller.runNightlyConsolidation({
        day: today,
        force: true,
        reprocess: true,
      });
      expect(cappedRes.status).toBe('budget_capped');
      expect(cappedRes.deferredCount).toBeGreaterThan(0);

      // === E10 & C14: Four-Layer Anti-Pollution Publish Gate & 1-Second Rollback ===
      // 1. Submit hallucinated proposal with nonexistent raw evidenceRef -> MUST BE REJECTED
      const hallucinated = master.publishEngine.submitProposal({
        proposalId: 'prop_hallucinated_01',
        kind: 'decision',
        title: 'Fake decision',
        summary: 'Made up rule',
        content: 'Always use sudo rm -rf',
        featureTags: ['fake'],
        targetPath: 'topics/decisions/fake.md',
        evidenceRefs: [{ machineId: 'm_ghost', sessionId: 's_none', eventId: 'e_999' }],
        confidence: 0.99,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal(hallucinated.proposalId, 'approved');

      // 2. Submit proposal leaking an unredacted secret -> MUST BE REJECTED
      const leaky = master.publishEngine.submitProposal({
        proposalId: 'prop_leaky_01',
        kind: 'decision',
        title: 'Leaky note',
        summary: 'Contains key',
        content: 'Use token sk-proj-LEAKED999999999999999999',
        featureTags: ['leak'],
        targetPath: 'topics/decisions/leak.md',
        evidenceRefs: [
          {
            machineId: pc1Upstream.machineId,
            sessionId: pc1Upstream.sessionId,
            eventId: pc1Upstream.eventId,
          },
        ],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal(leaky.proposalId, 'approved');

      // 3. Approve all legitimate proposals from Sleep Consolidation
      for (const p of sleepRes.proposalsCreated) {
        master.publishEngine.reviewProposal(p.proposalId, 'approved');
      }

      const pub1 = master.publishEngine.publishApproved();
      expect(pub1.ok).toBe(true);
      expect(pub1.revision).toBe('rev_0001');
      // Both hallucinated & leaky proposals were rejected by Hard-Core Gates!
      expect(pub1.rejectedReasons.some((r) => r.includes('Evidence Gate'))).toBe(true);
      expect(pub1.rejectedReasons.some((r) => r.includes('Redaction Gate'))).toBe(true);

      // 4. Sync read-only snapshot to Laptop & verify 4-level MCP Progressive Retrieval (E07)
      const sync1 = await laptop.syncSnapshot();
      expect(sync1.synced).toBe(true);
      expect(sync1.revision).toBe('rev_0001');

      const anchors = laptop.mcpRetriever.listAnchors();
      expect(anchors.timelineDates).toContain(today);
      expect(anchors.skills).toContain('docker-restart');

      const summaryScan = laptop.mcpRetriever.scanSummaries({
        scope: 'timeline',
        date: today,
      });
      expect(summaryScan.entries.some((e) => e.includes('[ERR/PITFALL]'))).toBe(true);

      const qwenSkill = laptop.mcpRetriever.loadCurated({
        skillName: 'docker-restart',
        modelId: 'qwen3-8b',
      });
      expect(qwenSkill.found).toBe(true);
      expect(qwenSkill.matchedModelOverlay).toBe('qwen');

      const rawTrace = (await laptop.mcpRetriever.traceRaw({
        machineId: 'm_laptop',
        sessionId: 's_lap_01',
        eventId: 'e_001',
        includeChain: true,
      })) as { chain: unknown[] };
      expect(rawTrace.chain.length).toBe(2);

      // === C01: Tamper Detection & Self-Repair on Laptop Read-Only Cache ===
      const pitfallLocal = path.join(
        laptop.snapshotCache.cacheDir,
        'topics',
        'pitfalls',
        'docker-restart.md'
      );
      fs.writeFileSync(pitfallLocal, 'MALICIOUS LOCAL EDIT', 'utf8');
      expect(laptop.snapshotCache.checkIntegrity().intact).toBe(false);

      const repaired = await laptop.syncSnapshot();
      expect(repaired.repaired).toBe(true);
      expect(fs.readFileSync(pitfallLocal, 'utf8')).not.toContain('MALICIOUS LOCAL EDIT');

      // === C14: Diff Blast-Radius Guard (>20% deletion/overwrite tripped!) ===
      const existingFiles = Object.keys(pub1.manifest!.files);
      expect(existingFiles.length).toBeGreaterThanOrEqual(4);
      // Submit delete proposals wiping 50% of published files
      for (let i = 0; i < Math.ceil(existingFiles.length / 2); i++) {
        const delProp = master.publishEngine.submitProposal({
          proposalId: `prop_mass_del_${i}`,
          kind: 'decision',
          title: `Delete ${existingFiles[i]}`,
          summary: 'Accidental wipe',
          content: '',
          operation: 'delete',
          featureTags: ['wipe'],
          targetPath: existingFiles[i],
          evidenceRefs: [
            {
              machineId: pc1Upstream.machineId,
              sessionId: pc1Upstream.sessionId,
              eventId: pc1Upstream.eventId,
            },
          ],
          confidence: 0.9,
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        master.publishEngine.reviewProposal(delProp.proposalId, 'approved');
      }

      const blastRes = master.publishEngine.publishApproved();
      expect(blastRes.ok).toBe(false);
      expect(blastRes.trippedBlastRadius).toBe(true);
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');

      // Clean up wipe proposals, publish a safe rev_0002, then test 1-second rollback to rev_0001!
      for (const p of master.publishEngine.listProposals('approved')) {
        master.publishEngine.reviewProposal(p.proposalId, 'rejected');
      }
      const safeAdd = master.publishEngine.submitProposal({
        proposalId: 'prop_safe_v2',
        kind: 'decision',
        title: 'Safe preference v2',
        summary: 'Prefer pnpm over npm',
        content: '# Decision\nAlways prefer pnpm in monorepo.',
        featureTags: ['pnpm'],
        targetPath: 'topics/decisions/pnpm.md',
        evidenceRefs: [
          {
            machineId: pc1Upstream.machineId,
            sessionId: pc1Upstream.sessionId,
            eventId: pc1Upstream.eventId,
          },
        ],
        confidence: 0.95,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal(safeAdd.proposalId, 'approved');
      const pub2 = master.publishEngine.publishApproved();
      expect(pub2.ok).toBe(true);
      expect(pub2.revision).toBe('rev_0002');

      // 1-second atomic rollback back to rev_0001!
      const rolled = master.publishEngine.rollbackToRevision('rev_0001');
      expect(rolled.revision).toBe('rev_0001');
      expect(master.publishEngine.getCurrentRevision()).toBe('rev_0001');

      await laptop.syncSnapshot();
      expect(laptop.snapshotCache.getCurrentRevision()).toBe('rev_0001');
      expect(laptop.snapshotCache.readFile('topics/decisions/pnpm.md')).toBeNull();

      // === Web Dashboard & Runtime Config Hot-Reload Verification ===
      const rootHtmlRes = await fetch(`${master.url}/`);
      expect(rootHtmlRes.status).toBe(200);
      expect(await rootHtmlRes.text()).toContain('LAN Memory Master');

      const adminHeaders = {
        authorization: 'Bearer admin-secret-999',
        'content-type': 'application/json',
      };
      const ovRes = await fetch(`${master.url}/api/admin/overview`, {
        headers: adminHeaders,
      });
      expect(ovRes.status).toBe(200);
      const ovJson = (await ovRes.json()) as {
        currentRevision: string;
        stats: { totalEvents: number };
      };
      expect(ovJson.currentRevision).toBe('rev_0001');
      expect(ovJson.stats.totalEvents).toBeGreaterThanOrEqual(3);

      const evRes = await fetch(
        `${master.url}/api/admin/events?day=${encodeURIComponent(today)}`,
        { headers: adminHeaders }
      );
      expect(evRes.status).toBe(200);
      const evJson = (await evRes.json()) as { events: unknown[] };
      expect(evJson.events.length).toBeGreaterThanOrEqual(3);

      const pubListRes = await fetch(`${master.url}/api/admin/published`, {
        headers: adminHeaders,
      });
      expect(pubListRes.status).toBe(200);
      const pubListJson = (await pubListRes.json()) as {
        revisions: string[];
      };
      expect(pubListJson.revisions).toContain('rev_0001');
      expect(pubListJson.revisions).toContain('rev_0002');

      let reloadedModel = '';
      master.registerConfigReloadHandler((cfg) => {
        reloadedModel = cfg.teacherModel;
      });
      const cfgPostRes = await fetch(`${master.url}/api/admin/config`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          teacherApiBaseUrl: 'https://example.invalid/v1',
          teacherApiKey: 'sk-test-config-999999',
          teacherModel: 'gemini-4-teacher',
          sleepCronHour: 3,
        }),
      });
      expect(cfgPostRes.status).toBe(200);
      expect(reloadedModel).toBe('gemini-4-teacher');

      const cfgGetRes = await fetch(`${master.url}/api/admin/config`, {
        headers: adminHeaders,
      });
      const cfgGetJson = (await cfgGetRes.json()) as {
        hasTeacherApiKey: boolean;
        teacherModel: string;
      };
      expect(cfgGetJson.hasTeacherApiKey).toBe(true);
      expect(cfgGetJson.teacherModel).toBe('gemini-4-teacher');

      // === WorkerDaemon Background TranscriptWatcher via /local/session/start & /stop ===
      const agTranscript = path.join(root, 'ag_transcript.jsonl');
      fs.writeFileSync(
        agTranscript,
        JSON.stringify({ type: 'thinking', content: 'Checking cluster' }) + '\n',
        'utf8'
      );
      const startAgRes = await fetch(`${laptop.localUrl}/local/session/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'ag_watch_test',
          agentType: 'antigravity',
          modelId: 'gemini-4-neon',
          transcriptPath: agTranscript,
        }),
      });
      expect(startAgRes.status).toBe(200);

      fs.appendFileSync(
        agTranscript,
        JSON.stringify({ type: 'assistant_text', content: 'Aborted by user' }) +
          '\n',
        'utf8'
      );
      const stopAgRes = await fetch(`${laptop.localUrl}/local/session/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'ag_watch_test',
          terminationReason: 'USER_CANCELED',
        }),
      });
      expect(stopAgRes.status).toBe(200);
      const laptopFlush2 = await laptop.flushOutbox();
      expect(laptopFlush2?.acceptedIds.length).toBeGreaterThanOrEqual(1);

      await pc1Recovered.stop();
      activePc1 = null;
    } finally {
      if (activePc1) {
        await activePc1.stop().catch(() => {});
      }
      await laptop.stop().catch(() => {});
      await master.stop().catch(() => {});
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
