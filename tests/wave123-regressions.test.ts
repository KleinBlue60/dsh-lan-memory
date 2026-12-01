import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Context } from 'cordis';
import { describe, expect, it } from 'vitest';
import type { EventRecord, LlmService } from '@lan-memory/protocol';
import { PROTOCOL_VERSION, isSafeIdSegment } from '@lan-memory/protocol';
import {
  BaselineRedactor,
  BudgetGuardedLlmService,
  HeuristicDeciderService,
  OpenAICompatibleLlmService,
  formatLocalDate,
  parseAntigravityTranscriptLines,
  sha256Hex,
  tokenizeText,
} from '@lan-memory/core-kernel';
import {
  DASHBOARD_HTML,
  MasterServer,
  resolveSafeEventDay,
  sanitizeProbeUrl,
} from '@lan-memory/master';
import {
  ContextPager,
  MemoryMcpRetriever,
  ReadOnlySnapshotCache,
  TranscriptWatcher,
  TransparentLlmProxy,
  WorkerDaemon,
} from '@lan-memory/worker-daemon';
import {
  SleepDistiller,
  makeClampedProposalId,
  resolveScheduledSleepDay,
  shouldLockAutoSleepDay,
} from '@lan-memory/plugin-sleep-distiller';
import { dshNativePlugin, sanitizeDshSessionId } from '@lan-memory/plugin-dsh';
import { handleAntigravityHook } from '@lan-memory/plugin-antigravity';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function assertDshSupportedJsonSchema(schema: Record<string, unknown>): void {
  const forbidden = ['oneOf', 'anyOf', 'allOf', '$ref', 'not', 'patternProperties'];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const key of forbidden) {
      expect(obj[key]).toBeUndefined();
    }
    if (obj.type !== undefined) {
      expect(typeof obj.type).toBe('string');
    }
    for (const v of Object.values(obj)) walk(v);
  };
  walk(schema);
}

describe('Wave 1, Wave 2 & Wave 3 Comprehensive Regression Suite', () => {
  it('Wave 1 #1: strips UTF-8 BOM from worker.json and executes Antigravity hook cleanly under Windows cmd /c', async () => {
    const dir = makeTempDir('lan-mem-w1-bom-');
    try {
      // 1. BOM stripping check via JSON written with leading \uFEFF
      const bomCfgPath = path.join(dir, 'worker.json');
      fs.writeFileSync(
        bomCfgPath,
        '\uFEFF' + JSON.stringify({ machineId: 'm_bom_test', port: 7811 }),
        'utf8'
      );
      const raw = fs.readFileSync(bomCfgPath, 'utf8');
      expect(raw.charCodeAt(0)).toBe(0xfeff);
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as {
        machineId: string;
        port: number;
      };
      expect(parsed.machineId).toBe('m_bom_test');
      expect(parsed.port).toBe(7811);

      // 2. Real Windows `cmd.exe /c` quoting test matching install-antigravity-plugin.ps1 hooks.json
      if (process.platform === 'win32') {
        const hookCliJs = path.resolve(
          process.cwd(),
          'packages/plugin-antigravity/dist/hook-cli.js'
        );
        expect(fs.existsSync(hookCliJs)).toBe(true);
        const cmdLine = `set "MEMD_PORT=59997" && call "${process.execPath}" "${hookCliJs}"`;
        const res = spawnSync(cmdLine, {
          shell: true,
          input: JSON.stringify({
            hookEventName: 'PreInvocation',
            conversationId: 'conv-cmd-c-test',
            lastUserInput: 'test fail open',
          }),
          encoding: 'utf8',
          timeout: 5000,
        });
        expect(res.status).toBe(0);
        expect(res.stdout.trim()).toBe('{}');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 1 #2: unifies MCP with live memd HTTP, falls back gracefully with persisted pages/C09 budget & hot-reloads manifest mtime', async () => {
    const dir = makeTempDir('lan-mem-w1-mcp-');
    const dataDir = path.join(dir, 'worker');
    const daemon = new WorkerDaemon({
      machineId: 'm_pc1',
      masterUrl: 'http://127.0.0.1:1',
      dataDir,
      localPort: 0,
    });
    await daemon.start();

    try {
      const f1 = { 'timeline/2026-11-27.md': '- rev1 line\n' };
      daemon.snapshotCache.applyBundle({
        manifest: {
          revision: 'rev_0001',
          parentRevision: null,
          publishedAt: new Date().toISOString(),
          proposalIds: ['p1'],
          files: {
            'timeline/2026-11-27.md': {
              sha256: sha256Hex(f1['timeline/2026-11-27.md']),
              size: Buffer.byteLength(f1['timeline/2026-11-27.md']),
            },
          },
        },
        files: f1,
      });

      const page = daemon.contextPager.offloadLargeOutput(
        's_live_1',
        'bash',
        'LOG_LINE_DATA '.repeat(400),
        100
      );
      expect(page.offloaded).toBe(true);

      // Persist C09 prefetch budget and verify a fresh ContextPager instance honors it from disk
      const firstPrefetch = daemon.contextPager.filterAntigravityPrefetch(
        'conv_persist_c09',
        [{ key: 'curated:a', text: 'hello' }],
        { maxInjectionsPerSession: 2, maxTotalCharsPerSession: 500 }
      );
      expect(firstPrefetch.length).toBe(1);

      const reloadedPager = new ContextPager(path.join(dataDir, 'pages'), 'm_pc1');
      const dupPrefetch = reloadedPager.filterAntigravityPrefetch(
        'conv_persist_c09',
        [{ key: 'curated:a', text: 'hello' }],
        { maxInjectionsPerSession: 2, maxTotalCharsPerSession: 500 }
      );
      expect(dupPrefetch.length).toBe(0);

      // Standalone MCP retriever pointing at live memd
      const standaloneCache = new ReadOnlySnapshotCache(
        path.join(dataDir, 'readonly_cache')
      );
      const mcp = new MemoryMcpRetriever({
        machineId: 'm_pc1',
        snapshotCache: standaloneCache,
        contextPager: reloadedPager,
        memdBaseUrl: daemon.localUrl,
        fetchRawFromMaster: async () => ({}),
        fetchChainFromMaster: async () => ({}),
      });

      const livePage = (await mcp.invokeTool('memory_read_page', {
        sessionId: 's_live_1',
        pageId: page.pageId,
      })) as { found: boolean; content: string };
      expect(livePage.found).toBe(true);
      expect(livePage.content).toContain('LOG_LINE_DATA');

      // Update snapshot to rev_0002 externally -> standaloneCache hot-reloads via mtime!
      await new Promise((r) => setTimeout(r, 20));
      const f2 = {
        'timeline/2026-11-27.md': '- rev2 updated\n',
        'topics/decisions/new.md': '# New Decision\n',
      };
      daemon.snapshotCache.applyBundle({
        manifest: {
          revision: 'rev_0002',
          parentRevision: 'rev_0001',
          publishedAt: new Date().toISOString(),
          proposalIds: ['p2'],
          files: Object.fromEntries(
            Object.entries(f2).map(([k, v]) => [
              k,
              { sha256: sha256Hex(v), size: Buffer.byteLength(v) },
            ])
          ),
        },
        files: f2,
      });

      // Stop memd -> MCP falls back gracefully to local hot-reloaded cache + persisted page index!
      await daemon.stop();

      const fallbackAnchors = (await mcp.invokeTool(
        'memory_list_anchors'
      )) as { revision: string; topicCategories: string[] };
      expect(fallbackAnchors.revision).toBe('rev_0002');
      expect(fallbackAnchors.topicCategories).toContain('decisions');

      const fallbackPage = (await mcp.invokeTool('memory_read_page', {
        sessionId: 's_live_1',
        pageId: page.pageId,
      })) as { found: boolean; content: string };
      expect(fallbackPage.found).toBe(true);
      expect(fallbackPage.content).toContain('LOG_LINE_DATA');
    } finally {
      await daemon.stop().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 1 #3: parses real Antigravity transcript.jsonl (USER_INPUT/PLANNER_RESPONSE/GENERIC exit-1), keeps multi-turn Stop alive, resolves auto model & survives restart/truncation', async () => {
    const dir = makeTempDir('lan-mem-w1-ag-');
    const daemon = new WorkerDaemon({
      machineId: 'm_ag',
      masterUrl: 'http://127.0.0.1:1',
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await daemon.start();

    try {
      // Seed a Gemini model-specific overlay to verify "auto" -> "gemini-2.5-pro" C10 resolution!
      const files: Record<string, string> = {
        'skills/docker/base.md': '# Docker Skill\nAlways run docker compose up -d.',
        'skills/docker/models/gemini.md': 'For Gemini: Verify docker port mapping before restarting.',
      };
      daemon.snapshotCache.applyBundle({
        manifest: {
          revision: 'rev_0001',
          parentRevision: null,
          publishedAt: new Date().toISOString(),
          proposalIds: ['p1'],
          files: Object.fromEntries(
            Object.entries(files).map(([k, v]) => [
              k,
              { sha256: sha256Hex(v), size: Buffer.byteLength(v) },
            ])
          ),
        },
        files,
      });

      const transcriptPath = path.join(dir, 'lazy-transcript.jsonl');

      // 1. SessionStart fires BEFORE transcript.jsonl exists (lazy creation!)
      await handleAntigravityHook(
        {
          hookEventName: 'SessionStart',
          conversationId: 'conv-multi-01',
          modelName: 'auto',
          transcriptPath,
          workspacePaths: [dir],
        },
        { memdUrl: daemon.localUrl, timeoutMs: 1000 }
      );

      // 2. Transcript appears lazily during Turn 1 with REAL Antigravity schema
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            type: 'USER_INPUT',
            content: '不对，重新来，帮我重启 docker 容器',
            media: [{ mimeType: 'image/png' }],
          }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-pro',
            thinking: 'Need to inspect docker compose logs first.',
            tool_calls: [{ name: 'run_command', arguments: { cmd: 'docker ps' } }],
            response: '正在检查 docker 容器状态。',
          }),
          JSON.stringify({
            type: 'GENERIC',
            status: 'DONE',
            content: 'Command exited with code 1\npermission denied while trying to connect to docker.sock',
          }),
          JSON.stringify({
            type: 'SYSTEM_MESSAGE',
            content: '[记忆预取 topics/pitfalls/docker.md] ignored self-injection',
          }),
        ].join('\n') + '\n',
        'utf8'
      );

      // 3. Turn 1 Stop drains lines, detects exit-1 error & model=gemini-2.5-pro, and marks session idle!
      await handleAntigravityHook(
        {
          hookEventName: 'Stop',
          conversationId: 'conv-multi-01',
          transcriptPath,
        },
        { memdUrl: daemon.localUrl, timeoutMs: 1000 }
      );

      const statusAfterTurn1 = (await (
        await fetch(`${daemon.localUrl}/local/status`)
      ).json()) as { activeSessions: number };
      expect(statusAfterTurn1.activeSessions).toBe(0);

      // 4. Turn 2 PreInvocation with modelName="auto" resolves detected "gemini-2.5-pro" overlay!
      const prefetchTurn2 = await handleAntigravityHook(
        {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-multi-01',
          modelName: 'auto',
          lastUserInput: '请帮我排查 docker compose 端口配置',
          transcriptPath,
        },
        { memdUrl: daemon.localUrl, timeoutMs: 1000 }
      );
      expect(
        prefetchTurn2.injectSteps?.some((s) =>
          s.systemMessage?.systemMessage.includes('For Gemini:')
        )
      ).toBe(true);

      // 5. Turn 2 appends new lines & Stop captures Turn 2 cleanly WITHOUT re-reading Turn 1!
      fs.appendFileSync(
        transcriptPath,
        [
          JSON.stringify({ type: 'USER_INPUT', content: '再检查一次 docker 状态' }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-pro',
            response: '所有容器均已正常运行。',
          }),
        ].join('\n') + '\n',
        'utf8'
      );
      await handleAntigravityHook(
        {
          hookEventName: 'Stop',
          conversationId: 'conv-multi-01',
          transcriptPath,
        },
        { memdUrl: daemon.localUrl, timeoutMs: 1000 }
      );

      const pending = daemon.outbox.getPendingBatch(20).events;
      expect(pending.length).toBeGreaterThanOrEqual(2);
      const turn1Ev = pending[0];
      expect(turn1Ev.modelId).toBe('gemini-2.5-pro');
      expect(turn1Ev.signals.hasError).toBe(true);
      expect(turn1Ev.signals.userCorrected).toBe(true);
      expect(turn1Ev.steps.some((s) => s.kind === 'tool_result' && s.status === 'error')).toBe(true);
      expect(JSON.stringify(turn1Ev.steps)).not.toContain('ignored self-injection');

      const turn2Ev = pending[pending.length - 1];
      expect(turn2Ev.eventId).not.toBe(turn1Ev.eventId);
      expect(JSON.stringify(turn2Ev.steps)).toContain('所有容器均已正常运行');
      expect(JSON.stringify(turn2Ev.steps)).not.toContain('Command exited with code 1');

      // 6. Test SQLite cursor persistence + file truncation recovery
      const capturedAfterTrunc: EventRecord['steps'][] = [];
      const watcher2 = new TranscriptWatcher(
        (ev) => capturedAfterTrunc.push(ev.steps),
        { cursorStore: daemon.outbox }
      );
      const sid = 'ag_conv-multi-01';
      // Truncate file to smaller size -> watcher must reset byteOffset to 0 and read new content
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({ type: 'USER_INPUT', content: 'after truncation' }) + '\n',
        'utf8'
      );
      watcher2.watchSession({
        sessionId: sid,
        transcriptPath,
        modelId: 'auto',
      });
      watcher2.stopAll();
      expect(capturedAfterTrunc.length).toBe(1);
      expect(capturedAfterTrunc[0][0].contentRedacted).toBe('after truncation');
    } finally {
      await daemon.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 1 #4: Chinese System-1 HeuristicDeciderService tokenizes CJK 2-grams/1-grams and scores Chinese errors accurately', async () => {
    const tokens = tokenizeText('数据库权限报错排查');
    expect(tokens.has('数据')).toBe(true);
    expect(tokens.has('权限')).toBe(true);
    expect(tokens.has('报错')).toBe(true);

    const decider = new HeuristicDeciderService();
    const errScore = await decider.score(
      '执行部署脚本时报错失败需要重来',
      '高价值事件：包含报错试错、用户纠正偏好'
    );
    const calmScore = await decider.score(
      '今天下午去公园散步天气很好',
      '高价值事件：包含报错试错、用户纠正偏好'
    );
    expect(errScore.score).toBeGreaterThan(calmScore.score + 0.25);

    const choice = await decider.choice(
      '绿联NAS容器部署失败权限报错',
      ['前端样式美化方案', '容器权限报错避坑指南'],
      '哪份记忆最相关？'
    );
    expect(choice.selected).toBe('容器权限报错避坑指南');
  });

  it('Wave 1 #5: PublishEngine Day-2 4-file non-deadlock, rev_10000, gate-rejected marking, skill manifest & feature index + SleepDistiller fixes', async () => {
    const dir = makeTempDir('lan-mem-w1-pub-');
    const master = new MasterServer({
      masterId: 'nas-test',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_strong_token_123',
      nvmeDir: path.join(dir, 'nvme'),
      rawDir: path.join(dir, 'raw'),
      stagingDir: path.join(dir, 'staging'),
      publishedDir: path.join(dir, 'published'),
      publishAutoMode: 'manual',
    });
    await master.start();

    try {
      const today = formatLocalDate();
      const baseEvent = (overrides: Partial<EventRecord>): EventRecord => ({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: `m_pc1__s_01__${overrides.eventId ?? 'e_001'}`,
        machineId: 'm_pc1',
        relayPath: ['m_pc1'],
        sessionId: 's_01',
        eventId: 'e_001',
        headId: null,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'antigravity',
        modelId: 'autoclaw-cn/zai_glm-x-preview',
        privacyScope: 'STANDARD',
        capturedBy: 'plugin-antigravity',
        localStartedAt: `${today}T10:00:00.000Z`,
        durationMs: 1200,
        signals: {
          hasError: false,
          retryCount: 0,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [],
        ...overrides,
      });

      // 1. Ingest: (a) trivial DONE chat, (b) two high-value errors with very long MCP tool name & slashed modelId
      const longMcpTool =
        'mcp_github_pull_request_review_comments_create_super_long_tool_name_2026';
      master.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_pc1',
        events: [
          baseEvent({
            eventId: 'e_001',
            idempotencyKey: 'm_pc1__s_01__e_001',
            steps: [
              {
                stepId: 'p_001',
                kind: 'user_input',
                startedAt: new Date().toISOString(),
                durationMs: 10,
                contentRedacted: '你好',
              },
            ],
          }),
          baseEvent({
            eventId: 'e_002',
            idempotencyKey: 'm_pc1__s_01__e_002',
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
                durationMs: 500,
                toolName: longMcpTool,
                status: 'error',
                errorMessage: '422 Unprocessable Entity',
              },
            ],
          }),
          baseEvent({
            eventId: 'e_003',
            idempotencyKey: 'm_pc1__s_01__e_003',
            signals: {
              hasError: true,
              retryCount: 1,
              userInterrupted: false,
              userCorrected: false,
            },
            steps: [
              {
                stepId: 'p_001',
                kind: 'tool_call',
                startedAt: new Date().toISOString(),
                durationMs: 400,
                toolName: longMcpTool,
                status: 'error',
                errorMessage: 'missing commit_id parameter',
              },
            ],
          }),
        ],
      });

      // Verify clamped proposalId <= 64 chars & safe segment
      const longId = makeClampedProposalId(
        'prop_skmod',
        `${longMcpTool}_autoclaw-cn/zai_glm-x-preview`
      );
      expect(longId.length).toBeLessThanOrEqual(64);
      expect(isSafeIdSegment(longId)).toBe(true);

      // Verify local yesterday resolution for 02:00 AM cron & yielded_to_foreground lock check
      const fake2am = new Date(2026, 10, 27, 2, 0, 0); // local 2026-11-27 02:00
      expect(resolveScheduledSleepDay(fake2am, 2)).toBe('2026-11-26');
      expect(shouldLockAutoSleepDay('yielded_to_foreground')).toBe(false);
      expect(shouldLockAutoSleepDay('deferred_busy')).toBe(false);
      expect(shouldLockAutoSleepDay('completed')).toBe(true);

      // Run distiller: trivial e_001 skipped, e_002 + e_003 distilled & merged cleanly without crashing!
      const distiller = new SleepDistiller(master);
      const r1 = await distiller.runNightlyConsolidation({ day: today, force: true });
      expect(r1.status).toBe('completed');
      expect(r1.triagedHighValueCount).toBe(2); // e_001 trivial DONE excluded!

      // Pending pitfall proposals for the same longMcpTool were merged into ONE proposal with 2 evidenceRefs!
      const pendingPitfalls = master.publishEngine
        .listProposals('pending')
        .filter((p) => p.kind === 'pitfall');
      expect(pendingPitfalls.length).toBe(1);
      expect(pendingPitfalls[0].evidenceRefs.length).toBe(2);

      // Re-run distiller: distilled_events dedup skips all -> 0 new proposals!
      const r2 = await distiller.runNightlyConsolidation({ day: today, force: true });
      expect(r2.proposalsCreated.length).toBe(0);
      expect(r2.skippedAlreadyDistilledCount).toBe(2);

      // Submit a bad hallucinated proposal + approve everything -> publish rev_0001
      const badProp = master.publishEngine.submitProposal({
        proposalId: 'prop_bad_ev_gate',
        kind: 'decision',
        title: 'Bad',
        summary: 'Bad',
        content: 'Bad',
        featureTags: ['bad'],
        targetPath: 'topics/decisions/bad.md',
        evidenceRefs: [{ machineId: 'm_none', sessionId: 's_none', eventId: 'e_999' }],
        confidence: 0.5,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      for (const p of master.publishEngine.listProposals('pending')) {
        master.publishEngine.reviewProposal(p.proposalId, 'approved');
      }
      const pub1 = master.publishEngine.publishApproved();
      expect(pub1.ok).toBe(true);
      expect(pub1.revision).toBe('rev_0001');

      // Gate-rejected proposal must be marked 'rejected' (NOT stuck in 'approved'!)
      const badAfter = master.publishEngine.getProposal(badProp.proposalId);
      expect(badAfter?.status).toBe('rejected');
      expect(badAfter?.reviewNote).toContain('Evidence Gate');

      // Skill manifest.json & topics/features/*/index.md auto-emitted!
      const pub1Keys = Object.keys(pub1.manifest!.files);
      expect(pub1Keys.some((k) => k.endsWith('/manifest.json'))).toBe(true);
      expect(pub1Keys.some((k) => k.startsWith('topics/features/') && k.endsWith('/index.md'))).toBe(true);

      // Day-2 publish: append timeline + update 1 existing pitfall on small repo -> MUST NOT deadlock!
      const pitfallTarget = pendingPitfalls[0].targetPath;
      const day2Tl = master.publishEngine.submitProposal({
        proposalId: 'prop_day2_tl',
        kind: 'timeline_entry',
        title: 'Day 2 timeline',
        summary: 'Day 2',
        content: '- Day 2 timeline entry',
        featureTags: ['docker'],
        targetPath: `timeline/${today}.md`,
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 's_01', eventId: 'e_002' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      const day2Upsert = master.publishEngine.submitProposal({
        proposalId: 'prop_day2_pit_upd',
        kind: 'pitfall',
        title: 'Updated pitfall',
        summary: 'Refined',
        content: '# Refined pitfall content',
        featureTags: ['docker'],
        targetPath: pitfallTarget,
        evidenceRefs: [{ machineId: 'm_pc1', sessionId: 's_01', eventId: 'e_002' }],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal(day2Tl.proposalId, 'approved');
      master.publishEngine.reviewProposal(day2Upsert.proposalId, 'approved');

      const pub2 = master.publishEngine.publishApproved();
      expect(pub2.ok).toBe(true);
      expect(pub2.revision).toBe('rev_0002');

      // 5-digit revision rev_10000 support
      const rev10kDir = path.join(dir, 'published', 'rev_10000');
      fs.mkdirSync(rev10kDir, { recursive: true });
      const fileText = '# Rev 10000\n';
      fs.mkdirSync(path.join(rev10kDir, 'topics', 'decisions'), { recursive: true });
      fs.writeFileSync(path.join(rev10kDir, 'topics', 'decisions', 'r10k.md'), fileText);
      fs.writeFileSync(
        path.join(rev10kDir, 'manifest.json'),
        JSON.stringify({
          revision: 'rev_10000',
          parentRevision: 'rev_0002',
          publishedAt: new Date().toISOString(),
          proposalIds: [],
          files: {
            'topics/decisions/r10k.md': {
              sha256: sha256Hex(fileText),
              size: Buffer.byteLength(fileText),
            },
          },
        })
      );
      expect(master.publishEngine.listRevisions()).toEqual(['rev_0001', 'rev_0002', 'rev_10000']);
      expect(master.publishEngine.rollbackToRevision('rev_10000').revision).toBe('rev_10000');
    } finally {
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 1 #6: enforces authenticated LAN /probe (isolating /local/* to loopback) & auto-probes SUSPECT nodes during Master sweep', async () => {
    const dir = makeTempDir('lan-mem-w1-probe-');
    const master = new MasterServer({
      masterId: 'nas-probe',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_probe_token_123',
      nvmeDir: path.join(dir, 'master', 'nvme'),
      rawDir: path.join(dir, 'master', 'raw'),
      stagingDir: path.join(dir, 'master', 'staging'),
      publishedDir: path.join(dir, 'master', 'published'),
      heartbeatStaleMs: 100,
      probeTimeoutMs: 1000,
    });
    await master.start();

    const worker = new WorkerDaemon({
      machineId: 'm_lan_worker',
      masterUrl: master.url,
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
      probePort: 0, // Dedicated authenticated probe listener
      probeHost: '127.0.0.1',
      probeAdvertiseHost: '127.0.0.1',
    });
    await worker.start();

    try {
      const code = master.auth.issuePairingCode();
      await worker.pairWithMaster(code.pairingCode);

      // 1. LAN probe port MUST NOT expose /local/* endpoints!
      const localLeakRes = await fetch(`${worker.probeUrl}/local/status`);
      expect(localLeakRes.status).toBe(404);

      // 2. Unsigned /probe on LAN probe port MUST return 401!
      const unauthProbe = await fetch(`${worker.probeUrl}/probe`);
      expect(unauthProbe.status).toBe(401);

      // 3. Master sweep detects stale heartbeat -> SUSPECT -> auto-probes with HMAC signature -> recovers ONLINE_IDLE!
      const node = master.nodeMonitor.getNode('m_lan_worker')!;
      node.lastHeartbeatAt = new Date(Date.now() - 150).toISOString();
      const sweepRes = await master.runHealthSweep(Date.now());
      expect(sweepRes.transitioned).toContain('m_lan_worker');
      expect(sweepRes.probedMachines).toContain('m_lan_worker');
      expect(master.nodeMonitor.getNode('m_lan_worker')?.status).toBe('ONLINE_IDLE');
    } finally {
      await worker.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 2 #7 & #8: isolates Outbox HTTP 400 poison pills, drains >50 backlog, persists Teacher SQLite budget, enforces redaction & LOCAL_ONLY cross-machine isolation', async () => {
    const dir = makeTempDir('lan-mem-w2-sec-');
    const master = new MasterServer({
      masterId: 'nas-sec',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_sec_token_123',
      nvmeDir: path.join(dir, 'master', 'nvme'),
      rawDir: path.join(dir, 'master', 'raw'),
      stagingDir: path.join(dir, 'master', 'staging'),
      publishedDir: path.join(dir, 'master', 'published'),
    });
    await master.start();

    const w1 = new WorkerDaemon({
      machineId: 'm_w1',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w1'),
      localPort: 0,
      localOnlyPatterns: ['vault'],
    });
    const w2 = new WorkerDaemon({
      machineId: 'm_w2',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w2'),
      localPort: 0,
    });
    await w1.start();
    await w2.start();

    try {
      // 1. Atomic pairing code redemption (cannot reuse same code twice)
      const pair1 = master.auth.issuePairingCode();
      const pair2 = master.auth.issuePairingCode();
      await w1.pairWithMaster(pair1.pairingCode);
      await expect(w2.pairWithMaster(pair1.pairingCode)).rejects.toThrow();
      await w2.pairWithMaster(pair2.pairingCode);

      // 2. Poison-pill isolation: inject one invalid event directly into w1 outbox + 2 valid events
      w1.outbox.enqueueEvent({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: 'm_w1__bad__poison',
        machineId: 'm_w1',
        relayPath: ['m_w1'],
        sessionId: '../evil_path', // Triggers HTTP 400 validation failure on Master!
        eventId: 'e_bad',
        headId: null,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'dsh',
        modelId: 'deepseek-chat',
        privacyScope: 'STANDARD',
        capturedBy: 'test',
        localStartedAt: 'invalid-date-format',
        durationMs: 10,
        signals: {
          hasError: false,
          retryCount: 0,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [],
      });
      w1.captureEvent({
        sessionId: 's_ok_1',
        eventId: 'e_001',
        tailStatus: 'DONE',
        agentType: 'dsh',
        modelId: 'deepseek-chat',
        capturedBy: 'plugin-dsh',
        durationMs: 100,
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
            contentRedacted: 'Healthy event 1',
          },
        ],
      });
      w1.captureEvent({
        sessionId: 's_ok_2',
        eventId: 'e_001',
        tailStatus: 'DONE',
        agentType: 'dsh',
        modelId: 'deepseek-chat',
        capturedBy: 'plugin-dsh',
        workspacePath: 'D:\\vault\\secrets',
        durationMs: 100,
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
            contentRedacted: 'Local only vault data',
          },
        ],
      });

      const flush1 = await w1.flushOutbox();
      expect(flush1?.acceptedIds.length).toBe(2);
      expect(w1.outbox.getPendingCount()).toBe(0);
      expect(w1.outbox.getDeadLetterCount()).toBe(1);

      // 3. Drain >50 backlog events in a single drainAll call
      for (let i = 1; i <= 55; i++) {
        w1.captureEvent({
          sessionId: 's_bulk',
          eventId: `e_${String(i).padStart(3, '0')}`,
          tailStatus: 'DONE',
          agentType: 'dsh',
          modelId: 'deepseek-chat',
          capturedBy: 'plugin-dsh',
          durationMs: 10,
          signals: {
            hasError: false,
            retryCount: 0,
            userInterrupted: false,
            userCorrected: false,
          },
          steps: [],
        });
      }
      const bulkFlush = await w1.flushOutbox(20, true);
      expect(bulkFlush?.acceptedIds.length).toBe(55);
      expect(w1.outbox.getPendingCount()).toBe(0);

      // 4. Cross-machine LOCAL_ONLY read guard: w2 gets 403, w1 gets 200!
      const crossLocalRes = await fetch(`${master.url}/api/raw/m_w1/s_ok_2/e_001`, {
        headers: { authorization: `Bearer ${w2.token}` },
      });
      expect(crossLocalRes.status).toBe(403);
      const selfLocalRes = await fetch(`${master.url}/api/raw/m_w1/s_ok_2/e_001`, {
        headers: { authorization: `Bearer ${w1.token}` },
      });
      expect(selfLocalRes.status).toBe(200);

      // 5. Secondary Master redaction on /api/events/ingest & protocol check on /api/sessions/attach
      const rawIngestRes = await fetch(`${master.url}/api/events/ingest`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${w2.token}`,
        },
        body: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_w2',
          events: [
            {
              schemaVersion: '1.0',
              protocolVersion: PROTOCOL_VERSION,
              idempotencyKey: 'm_w2__s_raw__e_001',
              machineId: 'm_w2',
              relayPath: ['m_w2'],
              sessionId: 's_raw',
              eventId: 'e_001',
              headId: null,
              tailId: null,
              tailStatus: 'DONE',
              agentType: 'dsh',
              modelId: 'deepseek-chat',
              privacyScope: 'STANDARD',
              capturedBy: 'rogue',
              localStartedAt: 'bad-timestamp',
              durationMs: 5,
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
                  durationMs: 5,
                  contentRedacted:
                    'deploy -AdminToken SecretAdmin9999 -PairCode PAIR-AABB1122 memt_0123456789abcdef0123456789abcdef',
                },
              ],
            },
          ],
        }),
      });
      expect(rawIngestRes.status).toBe(200);
      const storedRaw = master.causalStore.getEventEnvelope('m_w2', 's_raw', 'e_001');
      expect(JSON.stringify(storedRaw)).not.toContain('SecretAdmin9999');
      expect(JSON.stringify(storedRaw)).not.toContain('PAIR-AABB1122');
      expect(JSON.stringify(storedRaw)).not.toContain('memt_0123456789abcdef0123456789abcdef');

      const badAttachRes = await fetch(`${master.url}/api/sessions/attach`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${w2.token}`,
        },
        body: JSON.stringify({
          protocolVersion: '2.0',
          machineId: 'm_w2',
          mode: 'standalone',
        }),
      });
      expect(badAttachRes.status).toBe(400);

      // 6. Redactor detectPotentialLeak while-loop + extraRules + tightened SHORT_SYSTEM_ID_REGEX
      const redactor = new BaselineRedactor();
      redactor.addRule({ name: 'custom-secret', pattern: /MYSECRET-\d{4}/ });
      const leaks = redactor.detectPotentialLeak(
        'token=hk_9f2a4c11 and token=REAL_LEAK_TOKEN_999 and password=m_mySecretPass and MYSECRET-4242'
      );
      expect(leaks).toContain('key-context-assignment');
      expect(leaks).toContain('custom-secret');
      const redactedObj = redactor.redactUnknown({
        deviceToken: 'memt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        adminToken: 'topsecret123',
        safeId: 'hk_9f2a4c11',
      });
      expect(redactedObj.deviceToken).toBe('[REDACTED:FIELD]');
      expect(redactedObj.adminToken).toBe('[REDACTED:FIELD]');
      expect(redactedObj.safeId).toBe('hk_9f2a4c11');

      // 7. SQLite-backed Teacher budget persists across restarts & estimates omitted usage
      const zeroUsageInner: LlmService = {
        providerName: 'zero-usage-mock',
        async complete() {
          return {
            content: 'Summary guidance text here for testing estimation.',
            promptTokens: 0,
            completionTokens: 0,
            estimatedUsd: 0.01,
            model: 'mock',
          };
        },
      };
      const budget1 = new BudgetGuardedLlmService(
        zeroUsageInner,
        { maxTokensPerDay: 5000, maxUsdPerDay: 1.0 },
        master.sqlite
      );
      await budget1.complete([{ role: 'user', content: 'A'.repeat(350) }]);
      const usage1 = budget1.getUsage();
      expect(usage1.usedTokens).toBeGreaterThan(100);

      // New BudgetGuardedLlmService on same SQLite restores spend!
      const budget2 = new BudgetGuardedLlmService(
        zeroUsageInner,
        { maxTokensPerDay: 5000, maxUsdPerDay: 1.0 },
        master.sqlite
      );
      expect(budget2.getUsage().usedTokens).toBe(usage1.usedTokens);

      // Dashboard HTML checks (XSS single-quote escape, clipboard fallback, agentType filter, reviewNote, forceOverride)
      expect(DASHBOARD_HTML).toContain('&#39;');
      expect(DASHBOARD_HTML).toContain("execCommand('copy')");
      expect(DASHBOARD_HTML).toContain('filterAgentType');
      expect(DASHBOARD_HTML).toContain('prop_note_');
      expect(DASHBOARD_HTML).toContain('forceOverride');
    } finally {
      await w1.stop();
      await w2.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 2 #9: dsh session-capture sanitizes unsafe session IDs, derives monotonic eventId from seq, and unifies stepId to p_001', async () => {
    expect(isSafeIdSegment(sanitizeDshSessionId('../bad/session:id?1'))).toBe(true);

    const dir = makeTempDir('lan-mem-w2-dsh-');
    const daemon = new WorkerDaemon({
      machineId: 'm_dsh',
      masterUrl: 'http://127.0.0.1:1',
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await daemon.start();

    const dshCtx = new Context();
    dshCtx.provide('sessions', { list: () => [] });
    const fiber = dshCtx.use(dshNativePlugin as any, {
      memdUrl: daemon.localUrl,
      enableTools: false,
      enableSystemPrompt: false,
    });
    await fiber;
    await new Promise((r) => setTimeout(r, 20));

    try {
      const weirdSession = { id: '../bad/session:id', seq: 40, header: { cwd: dir } };
      dshCtx.emit('session/created', weirdSession);
      dshCtx.emit('session/event', weirdSession, {
        type: 'turn/start',
        seq: 41,
        time: Date.now(),
        data: { turn: 5 },
      });
      dshCtx.emit('session/event', weirdSession, {
        type: 'user/message',
        seq: 42,
        time: Date.now(),
        data: { role: 'user', source: { kind: 'user' }, content: '测试安全会话ID' },
      });
      dshCtx.emit('session/event', weirdSession, {
        type: 'turn/end',
        seq: 43,
        time: Date.now(),
        data: { turn: 5, reason: { kind: 'completed' } },
      });

      await new Promise((r) => setTimeout(r, 120));
      const events = daemon.outbox.getPendingBatch(10).events;
      expect(events.length).toBe(1);
      expect(isSafeIdSegment(events[0].sessionId)).toBe(true);
      expect(events[0].eventId).toBe('e_043');
      expect(events[0].steps[0].stepId).toBe('p_001');
    } finally {
      await fiber.dispose();
      await daemon.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 3 #10: /learn -> memory_propose_learning E2E (Antigravity MCP + dsh + offline queue -> NAS staging -> publish -> recall) & .managed-skills.json protection', async () => {
    const dir = makeTempDir('lan-mem-w3-learn-');
    const master = new MasterServer({
      masterId: 'nas-learn',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_learn_token_123',
      nvmeDir: path.join(dir, 'master', 'nvme'),
      rawDir: path.join(dir, 'master', 'raw'),
      stagingDir: path.join(dir, 'master', 'staging'),
      publishedDir: path.join(dir, 'master', 'published'),
      publishAutoMode: 'manual',
    });
    await master.start();

    const agSkillsDir = path.join(dir, 'ag-skills');
    const worker = new WorkerDaemon({
      machineId: 'm_pc1_5060ti',
      masterUrl: master.url,
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
      antigravitySkillsDir: agSkillsDir,
    });
    await worker.start();

    try {
      // Create a user-added non-managed skill BEFORE NAS snapshot sync
      const customSkillPath = path.join(agSkillsDir, 'my-personal-skill', 'SKILL.md');
      fs.mkdirSync(path.dirname(customSkillPath), { recursive: true });
      fs.writeFileSync(customSkillPath, '# My Personal Skill\nDo not delete me!', 'utf8');

      const pair = master.auth.issuePairingCode();
      await worker.pairWithMaster(pair.pairingCode);

      // 1. Test /learn via Antigravity MCP (`MemoryMcpRetriever` forwarding to live memd)
      const mcp = new MemoryMcpRetriever({
        machineId: 'm_pc1_5060ti',
        snapshotCache: worker.snapshotCache,
        contextPager: worker.contextPager,
        memdBaseUrl: worker.localUrl,
        fetchRawFromMaster: async () => ({}),
        fetchChainFromMaster: async () => ({}),
      });

      const mcpRes = (await mcp.invokeTool('memory_propose_learning', {
        kind: 'pitfall',
        title: 'Windows PowerShell UTF-8 BOM 陷阱',
        summary: 'Set-Content -Encoding UTF8 在 PS5.1 会写 BOM 导致 Node JSON.parse 失败',
        content:
          '# 避坑\n改用 `[System.IO.File]::WriteAllText(..., [System.Text.UTF8Encoding]::new($false))`。\n不要泄露 api_key=sk-proj-secret1234567890abcdef',
        featureTags: ['windows', 'powershell'],
        targetSlug: 'windows-utf8-bom',
      })) as {
        ok: boolean;
        proposalId: string;
        targetPath: string;
        queuedOffline: boolean;
        status: string;
      };

      expect(mcpRes.ok).toBe(true);
      expect(mcpRes.queuedOffline).toBe(false);
      expect(mcpRes.status).toBe('pending');
      expect(mcpRes.targetPath).toBe('topics/pitfalls/windows-utf8-bom.md');

      // Verify proposal landed in NAS staging as pending (NOT auto-published!) with secret redacted
      const stagedProp = master.publishEngine.getProposal(mcpRes.proposalId);
      expect(stagedProp?.status).toBe('pending');
      expect(stagedProp?.content).not.toContain('sk-proj-secret1234567890abcdef');
      expect(stagedProp?.evidenceRefs.length).toBe(1);
      expect(master.causalStore.hasEvidenceRef(stagedProp!.evidenceRefs[0])).toBe(true);

      // 2. Test /learn via dsh native tool + assertSupportedJsonSchema check!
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

      const proposeTool = dshTools.get('memory_propose_learning')!;
      expect(proposeTool).toBeTruthy();
      assertDshSupportedJsonSchema(proposeTool.parameters);

      const dshSkillRes = (await proposeTool.execute(
        {
          kind: 'skill_base',
          skillName: 'nas-deploy',
          title: '绿联 NAS 部署规范',
          summary: '保留旧 Admin Token 并清理旧包后再解压',
          content: '# NAS Deploy Skill\nAlways preserve MASTER_ADMIN_TOKEN.',
          featureTags: ['nas', 'deploy'],
        },
        { signal: new AbortController().signal }
      )) as { ok: boolean; proposalId: string; targetPath: string };
      expect(dshSkillRes.ok).toBe(true);
      expect(dshSkillRes.targetPath).toBe('skills/nas-deploy/base.md');
      await dshFiber.dispose();

      // 3. Approve & publish on NAS -> sync to worker -> verify recall & .managed-skills.json protection!
      master.publishEngine.reviewProposal(mcpRes.proposalId, 'approved');
      master.publishEngine.reviewProposal(dshSkillRes.proposalId, 'approved');
      const pub1 = master.publishEngine.publishApproved();
      expect(pub1.ok).toBe(true);
      expect(pub1.revision).toBe('rev_0001');

      const synced = await worker.syncSnapshot();
      expect(synced.synced).toBe(true);

      // Recall newly learned pitfall & skill via MCP L1/L3!
      const anchors = (await mcp.invokeTool('memory_list_anchors')) as {
        skills: string[];
        topicCategories: string[];
      };
      expect(anchors.skills).toContain('nas-deploy');
      expect(anchors.topicCategories).toContain('pitfalls');

      const curated = (await mcp.invokeTool('memory_load_curated', {
        path: 'topics/pitfalls/windows-utf8-bom.md',
      })) as { found: boolean; content: string };
      expect(curated.found).toBe(true);
      expect(curated.content).toContain('UTF8Encoding');

      // Both NAS-managed skill AND user personal skill exist!
      expect(fs.existsSync(path.join(agSkillsDir, 'nas-deploy', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(customSkillPath)).toBe(true);
      expect(fs.existsSync(path.join(agSkillsDir, '.managed-skills.json'))).toBe(true);

      // Now delete nas-deploy skill in rev_0002 -> sync -> nas-deploy removed, personal skill PRESERVED!
      const delSkill = master.publishEngine.submitProposal({
        proposalId: 'prop_del_nas_deploy',
        kind: 'skill_base',
        title: 'Remove nas-deploy',
        summary: 'cleanup',
        content: '',
        operation: 'delete',
        featureTags: ['cleanup'],
        targetPath: 'skills/nas-deploy/base.md',
        evidenceRefs: stagedProp!.evidenceRefs,
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      master.publishEngine.reviewProposal(delSkill.proposalId, 'approved');
      const pub2 = master.publishEngine.publishApproved({ forceOverride: true });
      expect(pub2.ok).toBe(true);

      await worker.syncSnapshot();
      expect(fs.existsSync(path.join(agSkillsDir, 'nas-deploy'))).toBe(false);
      expect(fs.existsSync(customSkillPath)).toBe(true);
      expect(fs.readFileSync(customSkillPath, 'utf8')).toContain('Do not delete me!');

      // 4. Offline /learn queueing: simulate offline worker pointing at unreachable port
      const offlineWorker = new WorkerDaemon({
        machineId: 'm_pc1_5060ti',
        masterUrl: 'http://127.0.0.1:59996',
        dataDir: path.join(dir, 'offline-worker'),
        localPort: 0,
        deviceToken: worker.token ?? undefined,
      });
      const offRes = await offlineWorker.proposeLearning({
        kind: 'verified',
        title: '离线记录验证',
        summary: '断网也能先写 WAL 再补传',
        content: '# Offline Verified\nQueued cleanly when NAS is unreachable.',
        targetSlug: 'offline-verified',
      });
      expect(offRes.ok).toBe(true);
      expect(offRes.queuedOffline).toBe(true);
      expect(offlineWorker.outbox.getPendingProposals().length).toBe(1);
      await offlineWorker.stop();

      // Reconnect same dataDir to live Master -> flushOutbox uploads BOTH anchor event and proposal!
      const reconnectedWorker = new WorkerDaemon({
        machineId: 'm_pc1_5060ti',
        masterUrl: master.url,
        dataDir: path.join(dir, 'offline-worker'),
        localPort: 0,
        deviceToken: worker.token ?? undefined,
      });
      await reconnectedWorker.flushOutbox(50, true);
      expect(reconnectedWorker.outbox.getPendingProposals().length).toBe(0);
      expect(master.publishEngine.getProposal(offRes.proposalId)?.status).toBe('pending');
      await reconnectedWorker.stop();
    } finally {
      await worker.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 3 #11: TransparentLlmProxy strips gzip content-encoding, handles content:null & multimodal arrays, streams SSE cleanly + pluggable routes work', async () => {
    const dir = makeTempDir('lan-mem-w3-proxy-');
    const capturedEvents: EventRecord[] = [];

    const upstream = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        stream?: boolean;
        model?: string;
      };

      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.write(
          `data: ${JSON.stringify({ model: 'deepseek-r1', choices: [{ delta: { reasoning_content: 'Step 1 ' } }] })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({ model: 'deepseek-r1', choices: [{ delta: { content: 'Hello ' } }] })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({ model: 'deepseek-r1', choices: [{ delta: { content: 'Stream!' } }] })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Return gzip-compressed response with content: null + tool_calls!
      const payload = JSON.stringify({
        model: 'gpt-4o',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { function: { name: 'check_disk', arguments: '{"path":"/data"}' } },
              ],
            },
          },
        ],
      });
      const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'));
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': String(gz.length),
      });
      res.end(gz);
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const upPort = (upstream.address() as { port: number }).port;

    const pager = new ContextPager(path.join(dir, 'pages'), 'm_prx');
    const decider = new HeuristicDeciderService();
    const proxy = new TransparentLlmProxy({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${upPort}`,
      machineId: 'm_prx',
      redactor: new BaselineRedactor(),
      contextPager: pager,
      getDecider: () => decider,
      onCaptureEvent: (ev) => capturedEvents.push(ev),
    });
    await proxy.start();

    const master = new MasterServer({
      masterId: 'nas-plug',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_plug_123',
      nvmeDir: path.join(dir, 'm-nvme'),
      rawDir: path.join(dir, 'm-raw'),
      stagingDir: path.join(dir, 'm-staging'),
      publishedDir: path.join(dir, 'm-pub'),
    });
    master.registerRoute({
      method: 'GET',
      match: (p) => p === '/custom/ping',
      handle: ({ sendJson }) => {
        sendJson(200, { pong: 'custom-route-ok' });
        return true;
      },
    });
    await master.start();

    try {
      // 1. Gzip + content:null + multimodal array request
      const r1 = await fetch(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Inspect disk usage' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
              ],
            },
          ],
        }),
      });
      expect(r1.status).toBe(200);
      expect(r1.headers.get('content-encoding')).toBeNull();
      const j1 = (await r1.json()) as {
        choices: Array<{ message: { content: null; tool_calls: unknown[] } }>;
      };
      expect(j1.choices[0].message.content).toBeNull();
      expect(j1.choices[0].message.tool_calls.length).toBe(1);

      // 2. SSE streaming passthrough + background capture
      const r2 = await fetch(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'deepseek-r1',
          stream: true,
          messages: [{ role: 'user', content: 'Say hello' }],
        }),
      });
      expect(r2.status).toBe(200);
      const sseText = await r2.text();
      expect(sseText).toContain('Hello ');
      expect(sseText).toContain('Stream!');

      expect(capturedEvents.length).toBe(2);
      expect(capturedEvents[0].steps.some((s) => s.kind === 'tool_call' && s.toolName === 'check_disk')).toBe(true);
      expect(capturedEvents[1].steps.some((s) => s.kind === 'thinking' && s.contentRedacted?.includes('Step 1'))).toBe(true);
      expect(capturedEvents[1].steps.some((s) => s.kind === 'assistant_text' && s.contentRedacted === 'Hello Stream!')).toBe(true);

      // 3. Pluggable Master route extension
      const customRes = (await (await fetch(`${master.url}/custom/ping`)).json()) as {
        pong: string;
      };
      expect(customRes.pong).toBe('custom-route-ok');

      // 4. OpenAICompatibleLlmService omitted-usage estimation check
      const estRes = await new OpenAICompatibleLlmService({
        baseUrl: `${proxy.url}/v1`,
        apiKey: 'dummy',
        defaultModel: 'gpt-4o',
      }).complete([{ role: 'user', content: 'Estimate my tokens please!' }]);
      expect(estRes.promptTokens).toBeGreaterThan(0);

      // 5. Pluggable WorkerDaemon route extension
      const worker = new WorkerDaemon({
        machineId: 'm_plug_w',
        masterUrl: master.url,
        dataDir: path.join(dir, 'w-plug'),
        localPort: 0,
      });
      worker.registerRoute({
        method: 'GET',
        match: (p) => p === '/local/custom/health',
        handle: ({ sendJson }) => {
          sendJson(200, { customWorkerRoute: true });
          return true;
        },
      });
      await worker.start();
      try {
        const wCustom = (await (
          await fetch(`${worker.localUrl}/local/custom/health`)
        ).json()) as { customWorkerRoute: boolean };
        expect(wCustom.customWorkerRoute).toBe(true);
      } finally {
        await worker.stop();
      }
    } finally {
      await master.stop();
      await proxy.stop();
      await new Promise<void>((r) => upstream.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Wave 1 #5 + Wave 2 #7 + Wave 3 #11: SleepDistiller mid-sleep yielded_to_foreground checkpoint resume, pluggable TriageStrategy, Master restart NodeMonitor hydration & missing adminToken guard', async () => {
    const dir = makeTempDir('lan-mem-w-yield-');
    const masterCfg = {
      masterId: 'nas-yield',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_yield_token_123',
      nvmeDir: path.join(dir, 'nvme'),
      rawDir: path.join(dir, 'raw'),
      stagingDir: path.join(dir, 'staging'),
      publishedDir: path.join(dir, 'published'),
    };
    const master1 = new MasterServer(masterCfg);
    await master1.start();

    try {
      const code = master1.auth.issuePairingCode();
      master1.auth.redeemPairingCode(
        {
          protocolVersion: PROTOCOL_VERSION,
          pairingCode: code.pairingCode,
          machineId: 'm_pc_yield',
          role: 'worker',
        },
        'nas-yield',
        null
      );
      master1.nodeMonitor.registerOrUpdateOnPair(
        'm_pc_yield',
        'worker',
        ['m_pc_yield'],
        PROTOCOL_VERSION
      );

      const today = formatLocalDate();
      const mkEv = (id: string): EventRecord => ({
        schemaVersion: '1.0',
        protocolVersion: PROTOCOL_VERSION,
        idempotencyKey: `m_pc_yield__s_y__${id}`,
        machineId: 'm_pc_yield',
        relayPath: ['m_pc_yield'],
        sessionId: 's_y',
        eventId: id,
        headId: null,
        tailId: null,
        tailStatus: 'DONE',
        agentType: 'antigravity',
        modelId: 'gemini-2.5-pro',
        privacyScope: 'STANDARD',
        capturedBy: 'plugin-antigravity',
        localStartedAt: `${today}T12:00:00.000Z`,
        durationMs: 200,
        signals: {
          hasError: true,
          retryCount: 1,
          userInterrupted: false,
          userCorrected: false,
        },
        steps: [
          {
            stepId: 'p_001',
            kind: 'tool_call',
            startedAt: new Date().toISOString(),
            durationMs: 200,
            toolName: `tool_${id}`,
            status: 'error',
            errorMessage: 'boom',
          },
        ],
      });
      master1.causalStore.ingestBatch({
        protocolVersion: PROTOCOL_VERSION,
        machineId: 'm_pc_yield',
        events: [mkEv('e_001'), mkEv('e_002')],
      });

      // Simulate worker waking up into ONLINE_BUSY right after event 1 finishes Teacher LLM!
      let callCount = 0;
      const midBusyLlm: LlmService = {
        providerName: 'mid-busy-mock',
        async complete() {
          callCount += 1;
          if (callCount === 1) {
            master1.nodeMonitor.recordHeartbeat(
              {
                protocolVersion: PROTOCOL_VERSION,
                machineId: 'm_pc_yield',
                status: 'ONLINE_BUSY',
                activeSessions: 1,
                outboxDepth: 0,
                timestamp: new Date().toISOString(),
              },
              null
            );
          }
          return {
            content: 'Summary guidance from teacher.',
            promptTokens: 50,
            completionTokens: 20,
            estimatedUsd: 0.001,
            model: 'mock',
          };
        },
      };

      const distiller = new SleepDistiller(master1, { llm: midBusyLlm });
      const yieldRes = await distiller.runNightlyConsolidation({ day: today });
      expect(yieldRes.status).toBe('yielded_to_foreground');
      expect(yieldRes.deferredCount).toBe(1);
      expect(shouldLockAutoSleepDay(yieldRes.status)).toBe(false);

      // Worker goes idle -> resume processes ONLY remaining e_002!
      master1.nodeMonitor.recordHeartbeat(
        {
          protocolVersion: PROTOCOL_VERSION,
          machineId: 'm_pc_yield',
          status: 'ONLINE_IDLE',
          activeSessions: 0,
          outboxDepth: 0,
          timestamp: new Date().toISOString(),
        },
        null
      );
      const resumeRes = await distiller.runNightlyConsolidation({ day: today });
      expect(resumeRes.status).toBe('completed');
      expect(callCount).toBe(2);

      // Pluggable TriageStrategy override skips everything cleanly
      const customDistiller = new SleepDistiller(master1, {
        triageStrategy: {
          async evaluate() {
            return { keep: false, score: 0 };
          },
        },
      });
      const customRes = await customDistiller.runNightlyConsolidation({
        day: today,
        force: true,
        reprocess: true,
      });
      expect(customRes.triagedHighValueCount).toBe(0);
      expect(customRes.proposalsCreated.length).toBe(0);
    } finally {
      await master1.stop();
    }

    // Restart MasterServer on same nvmeDir -> NodeMonitor must auto-hydrate m_pc_yield as OFFLINE!
    const master2 = new MasterServer(masterCfg);
    try {
      const hydrated = master2.nodeMonitor.getNode('m_pc_yield');
      expect(hydrated).toBeTruthy();
      expect(hydrated?.status).toBe('OFFLINE');
    } finally {
      await master2.stop();
    }

    // Master CLI refuses startup without MASTER_ADMIN_TOKEN (no 'dev-admin-token' fallback!)
    const cliCheck = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'packages/master/dist/cli.js')],
      {
        env: { ...process.env, MASTER_ADMIN_TOKEN: '' },
        encoding: 'utf8',
        timeout: 5000,
      }
    );
    expect(cliCheck.status).toBe(1);
    expect(cliCheck.stderr).toContain('MASTER_ADMIN_TOKEN');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Review Hardening: /learn anchors skipped by SleepDistiller, TZ event_day alignment, >50 backlog /learn drain, /api/proposals/propose security guards, probeUrl SSRF guard, redactor headers/POSIX flags, exit-0 transcript accuracy & Dashboard JS/XSS safety', async () => {
    const dir = makeTempDir('lan-mem-review-hardening-');
    const master = new MasterServer({
      masterId: 'nas-hardened',
      host: '127.0.0.1',
      port: 0,
      adminToken: 'adm_hardened_token_999',
      nvmeDir: path.join(dir, 'm-nvme'),
      rawDir: path.join(dir, 'm-raw'),
      stagingDir: path.join(dir, 'm-staging'),
      publishedDir: path.join(dir, 'm-pub'),
      publishAutoMode: 'manual',
    });
    await master.start();

    const w1 = new WorkerDaemon({
      machineId: 'm_pc1_hardened',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w1'),
      localPort: 0,
    });
    const w2 = new WorkerDaemon({
      machineId: 'm_pc2_hardened',
      masterUrl: master.url,
      dataDir: path.join(dir, 'w2'),
      localPort: 0,
    });
    await w1.start();
    await w2.start();

    try {
      const p1 = master.auth.issuePairingCode();
      const p2 = master.auth.issuePairingCode();
      await w1.pairWithMaster(p1.pairingCode);
      await w2.pairWithMaster(p2.pairingCode);

      // 1. TZ event_day alignment: full ISO timestamp converts to local calendar day (matching formatLocalDate)
      const sampleIso = '2026-11-26T19:30:00.000Z';
      expect(resolveSafeEventDay(sampleIso, sampleIso)).toBe(
        formatLocalDate(new Date(sampleIso))
      );
      expect(resolveSafeEventDay('2026-11-27', sampleIso)).toBe('2026-11-27');

      // 2. probeUrl SSRF sanitizer
      expect(
        sanitizeProbeUrl('http://192.168.3.31:7800/api/admin/backup?x=1#frag')
      ).toBe('http://192.168.3.31:7800');
      expect(sanitizeProbeUrl('file:///etc/passwd')).toBeUndefined();
      expect(sanitizeProbeUrl('http://user:pass@192.168.3.31:7800')).toBeUndefined();

      // 3. Redactor catches hyphenated HTTP header keys & POSIX double-dash secret flags
      const redactor = new BaselineRedactor();
      const hdrRedacted = redactor.redactUnknown({
        headers: {
          'x-admin-token': 'super-secret-admin-999',
          'x-api-key': 'raw-key-value-888',
          'set-cookie': 'sid=xyz123',
          'x-probe-sig': 'abcdef0123456789',
        },
      });
      expect(hdrRedacted.headers['x-admin-token']).toBe('[REDACTED:FIELD]');
      expect(hdrRedacted.headers['x-api-key']).toBe('[REDACTED:FIELD]');
      expect(hdrRedacted.headers['set-cookie']).toBe('[REDACTED:FIELD]');
      expect(hdrRedacted.headers['x-probe-sig']).toBe('[REDACTED:FIELD]');
      const cliRedacted = redactor.redactString(
        'deploy --admin-token SecretCli99 --api-key AnotherSecret88'
      );
      expect(cliRedacted).not.toContain('SecretCli99');
      expect(cliRedacted).not.toContain('AnotherSecret88');

      // 4. Transcript parser: explicit exit code 0 avoids false positive on stdout mentioning ENOENT/error:,
      //    while negative exit code (-1) is detected as error!
      const exit0 = parseAntigravityTranscriptLines(
        [
          JSON.stringify({
            type: 'GENERIC',
            status: 'DONE',
            content: 'Command exited with code 0.\nReading transcript-parser.ts: ENOENT\nerror: example pattern',
          }),
        ],
        'gemini-2.5-pro'
      );
      expect(exit0.hasError).toBe(false);

      const exitNeg = parseAntigravityTranscriptLines(
        [
          JSON.stringify({
            type: 'GENERIC',
            status: 'DONE',
            content: 'Command exited with code -1\nAccess violation',
          }),
        ],
        'gemini-2.5-pro'
      );
      expect(exitNeg.hasError).toBe(true);

      // 5. /learn under >50 outbox backlog drains anchor event #56 before posting proposal!
      for (let i = 1; i <= 55; i++) {
        w1.captureEvent({
          sessionId: 's_backlog',
          eventId: `e_${String(i).padStart(3, '0')}`,
          tailStatus: 'DONE',
          agentType: 'antigravity',
          modelId: 'gemini-2.5-pro',
          capturedBy: 'plugin-antigravity',
          durationMs: 10,
          signals: {
            hasError: false,
            retryCount: 0,
            userInterrupted: false,
            userCorrected: false,
          },
          steps: [],
        });
      }
      const learnRes = await w1.proposeLearning({
        kind: 'pitfall',
        title: '高积压队列下 /learn 必须先清空锚点',
        summary: '验证 >50 积压事件时锚点事件也能立即落库并通过门控 1',
        content: '# Pitfall\nAlways drain outbox before posting /learn proposal.',
        targetSlug: 'backlog-drain-learn',
      });
      expect(learnRes.ok).toBe(true);
      expect(learnRes.status).toBe('pending');
      expect(master.causalStore.hasEvidenceRef(learnRes.evidenceRef)).toBe(true);

      // 6. SleepDistiller MUST skip explicit-learn anchor events (0 bogus memory-propose-learning duplicates!)
      const distiller = new SleepDistiller(master);
      const sleepRes = await distiller.runNightlyConsolidation({
        day: formatLocalDate(),
        force: true,
      });
      expect(sleepRes.status).toBe('completed');
      expect(sleepRes.proposalsCreated.length).toBe(0);

      // 7. SleepDistiller rejects invalid / path-traversal day values
      await expect(
        distiller.runNightlyConsolidation({ day: '../../etc/evil', force: true })
      ).rejects.toThrow(/Invalid sleep consolidation day/);

      // 8. POST /api/proposals/propose security guards
      const postPropose = (token: string, machineId: string, proposal: unknown) =>
        fetch(`${master.url}/api/proposals/propose`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            machineId,
            proposal,
          }),
        });

      // 8a. Rejects dpo_pair kind
      const badKind = await postPropose(w1.token!, 'm_pc1_hardened', {
        proposalId: 'prop_bad_kind_1',
        kind: 'dpo_pair',
        title: 'Bad kind',
        summary: 'Bad',
        content: 'Bad',
        featureTags: [],
        targetPath: 'topics/decisions/bad-kind.md',
        evidenceRefs: [learnRes.evidenceRef],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      expect(badKind.status).toBe(400);

      // 8b. Rejects cross-machine evidenceRef spoofing (w2 citing w1's evidenceRef)
      const spoofRef = await postPropose(w2.token!, 'm_pc2_hardened', {
        proposalId: 'prop_spoof_ref_1',
        kind: 'decision',
        title: 'Spoofed',
        summary: 'Spoofed',
        content: 'Spoofed',
        featureTags: [],
        targetPath: 'topics/decisions/spoof.md',
        evidenceRefs: [learnRes.evidenceRef],
        confidence: 0.9,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
      expect(spoofRef.status).toBe(403);

      // 8c. Rejects overwriting an already-reviewed proposal (409 Conflict)
      master.publishEngine.reviewProposal(learnRes.proposalId, 'approved');
      const overwriteReviewed = await postPropose(w1.token!, 'm_pc1_hardened', {
        proposalId: learnRes.proposalId,
        kind: 'pitfall',
        title: 'Tampered',
        summary: 'Tampered',
        content: 'Tampered',
        featureTags: [],
        targetPath: 'topics/pitfalls/backlog-drain-learn.md',
        evidenceRefs: [learnRes.evidenceRef],
        confidence: 0.9,
        status: 'pending',
        reviewNote: 'Forged admin note',
        createdAt: new Date().toISOString(),
      });
      expect(overwriteReviewed.status).toBe(409);

      // 8d. Strips forged reviewNote/reviewedAt on fresh submission
      const cleanSubmit = await postPropose(w1.token!, 'm_pc1_hardened', {
        proposalId: 'prop_strip_note_1',
        kind: 'decision',
        title: 'Clean decision',
        summary: 'Clean',
        content: 'Clean body',
        featureTags: ['clean'],
        targetPath: 'topics/decisions/clean.md',
        evidenceRefs: [learnRes.evidenceRef],
        confidence: 0.9,
        status: 'approved',
        reviewNote: 'Forged admin approval',
        reviewedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      });
      expect(cleanSubmit.status).toBe(201);
      const savedClean = master.publishEngine.getProposal('prop_strip_note_1');
      expect(savedClean?.status).toBe('pending');
      expect(savedClean?.reviewNote).toBeUndefined();
      expect(savedClean?.reviewedAt).toBeUndefined();

      // 9. Concurrent flushOutbox single-flight safety + >50 pagingSnapshots drain
      for (let i = 1; i <= 55; i++) {
        w1.outbox.enqueuePagingSnapshot({
          idempotencyKey: `snap_bulk_${i}`,
          machineId: 'm_pc1_hardened',
          sessionId: 's_snap_bulk',
          timestamp: new Date().toISOString(),
          kind: 'fold',
          pageId: `mem://page/${i}`,
          summary: `Page ${i}`,
        });
      }
      await Promise.all([w1.flushOutbox(20, true), w1.flushOutbox(20, true)]);
      expect(w1.outbox.getPendingCount()).toBe(0);

      // 10. Dashboard HTML JS syntax compiles cleanly and uses data-* attributes (no inline JS-string quote interpolation)
      const scriptMatch = DASHBOARD_HTML.match(/<script>([\s\S]*?)<\/script>/);
      expect(scriptMatch).toBeTruthy();
      expect(() => new Function(scriptMatch![1])).not.toThrow();
      expect(DASHBOARD_HTML).toContain('data-file="');
      expect(DASHBOARD_HTML).toContain('data-proposal-id="');
      expect(DASHBOARD_HTML).toContain('data-machine-id="');
      expect(DASHBOARD_HTML).not.toContain("previewPublishedFile(\\'");
    } finally {
      await w1.stop();
      await w2.stop();
      await master.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
