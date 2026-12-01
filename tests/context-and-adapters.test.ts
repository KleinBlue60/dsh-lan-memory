import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Context } from 'cordis';
import { describe, expect, it } from 'vitest';
import {
  BaselineRedactor,
  HeuristicDeciderService,
  detectInternalTraceIdLeak,
  sha256Hex,
} from '@lan-memory/core-kernel';
import {
  ContextPager,
  ReadOnlySnapshotCache,
  TransparentLlmProxy,
  WorkerDaemon,
} from '@lan-memory/worker-daemon';
import { MasterServer } from '@lan-memory/master';
import { dshMemoryPlugin, dshNativePlugin } from '@lan-memory/plugin-dsh';
import {
  AntigravityTranscriptTailer,
  handleAntigravityHook,
} from '@lan-memory/plugin-antigravity';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Context Engineering, dsh Plugin, Antigravity Plugin & LLM Proxy (C02, C07, C08, C09, C10, C11)', () => {
  it('C11: KV-Cache friendly sandwich layout preserves prefix below high-water and folds epoch + ephemeral prefetch above', async () => {
    const dir = makeTempDir('lan-mem-c11-');
    const snapshots: Array<{ kind: string; pageId: string }> = [];
    try {
      const pager = new ContextPager(dir, 'm_pc1', (s) =>
        snapshots.push({ kind: s.kind, pageId: s.pageId })
      );
      const decider = new HeuristicDeciderService();

      const baseMsgs = [
        { role: 'system' as const, content: 'You are a helpful coding assistant.' },
        { role: 'user' as const, content: 'Nginx 502 error on upstream port 8080' },
        { role: 'assistant' as const, content: 'Check upstream port 8080 vs 7788 in nginx.conf.' },
        { role: 'user' as const, content: 'Thanks, let us check docker next.' },
      ];

      // Turn 1 (below high-water): prefix stays 100% identical (KV-cache friendly!)
      const r1 = await pager.buildContextWindow('s_01', baseMsgs, decider, {
        highWaterChars: 5000,
      });
      expect(r1.foldedPageId).toBeUndefined();
      expect(r1.messages).toEqual(baseMsgs);

      // Turn 2 (above low highWaterChars): folds oldest epoch into mem://page/1
      const longHistory = [
        { role: 'system' as const, content: 'You are a helpful coding assistant.' },
        { role: 'user' as const, content: 'Nginx 502 error on upstream port 8080 '.repeat(15) },
        { role: 'assistant' as const, content: 'Confirmed nginx upstream port mismatch fixed by changing to 7788 '.repeat(15) },
        { role: 'user' as const, content: 'Now let us inspect git status.' },
        { role: 'assistant' as const, content: 'git status is clean.' },
        { role: 'user' as const, content: 'What was that Nginx upstream 502 port fix again?' },
      ];

      const r2 = await pager.buildContextWindow('s_01', longHistory, decider, {
        highWaterChars: 400,
        keepRecentMessages: 3,
        prefetchThreshold: 0.2,
      });
      expect(r2.foldedPageId).toBe('mem://page/1');
      // Top system message preserved at index 0
      expect(r2.messages[0].role).toBe('system');
      expect(r2.messages[0].content).toBe('You are a helpful coding assistant.');
      // Hybrid prefetch placed right before final user message (bottom ephemeral slot!)
      expect(r2.prefetchedPageIds).toContain('mem://page/1');
      const lastIdx = r2.messages.length - 1;
      expect(r2.messages[lastIdx].role).toBe('user');
      expect(r2.messages[lastIdx - 1].content).toContain('[临时预取外部记忆 mem://page/1');

      // Page-In recall records recall snapshot
      const recalled = pager.readPage('s_01', 'mem://page/1');
      expect(recalled?.content).toContain('Nginx 502 error');
      expect(snapshots.some((s) => s.kind === 'fold')).toBe(true);
      expect(snapshots.some((s) => s.kind === 'prefetch')).toBe(true);
      expect(snapshots.some((s) => s.kind === 'recall')).toBe(true);

      // C02: verify zero distributed trace IDs leaked into messages
      expect(detectInternalTraceIdLeak(JSON.stringify(r2.messages))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C09: Antigravity PreInvocation deduplicates memory keys and enforces cumulative session budget', () => {
    const dir = makeTempDir('lan-mem-c09-');
    try {
      const pager = new ContextPager(dir, 'm_pc1');
      const budget = { maxInjectionsPerSession: 3, maxTotalCharsPerSession: 300 };

      // 10 consecutive PreInvocation turns trying to inject overlapping/new items
      const totalInjected: string[] = [];
      for (let i = 0; i < 10; i++) {
        const res = pager.filterAntigravityPrefetch(
          'conv_01',
          [
            { key: 'pitfall:nginx', text: 'A'.repeat(90) },
            { key: `extra:${i}`, text: 'B'.repeat(90) },
          ],
          budget
        );
        for (const item of res) {
          totalInjected.push(item.key);
        }
      }

      // Strictly deduplicated & bounded to max 3 injections (<= 300 chars)
      expect(totalInjected.length).toBe(3);
      expect(new Set(totalInjected).size).toBe(3);
      expect(totalInjected.filter((k) => k === 'pitfall:nginx').length).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C10: static exported SKILL.md contains ONLY base.md while concurrent sessions get model-specific overlays', () => {
    const dir = makeTempDir('lan-mem-c10-');
    try {
      const cache = new ReadOnlySnapshotCache(path.join(dir, 'cache'));
      const baseContent = '# Docker Skill\nUse docker compose up -d safely.';
      const qwenOverlay = 'For Qwen: Always validate JSON args before calling docker tool.';
      const deepseekOverlay = 'For DeepSeek: Prefer concise flags without redundant retries.';

      const files: Record<string, string> = {
        'skills/docker/base.md': baseContent,
        'skills/docker/models/qwen.md': qwenOverlay,
        'skills/docker/models/deepseek.md': deepseekOverlay,
      };
      const manifestFiles = Object.fromEntries(
        Object.entries(files).map(([k, v]) => [
          k,
          { sha256: sha256Hex(v), size: Buffer.byteLength(v, 'utf8') },
        ])
      );

      cache.applyBundle({
        manifest: {
          revision: 'rev_0001',
          parentRevision: null,
          publishedAt: new Date().toISOString(),
          proposalIds: ['p1'],
          files: manifestFiles,
        },
        files,
      });

      // Static disk export for Antigravity must ONLY contain model-agnostic base.md
      const staticDir = path.join(dir, 'antigravity-skills');
      cache.exportStaticBaseSkills(staticDir);
      const staticSkill = fs.readFileSync(
        path.join(staticDir, 'docker', 'SKILL.md'),
        'utf8'
      );
      expect(staticSkill).toContain('Use docker compose up -d safely.');
      expect(staticSkill).not.toContain('For Qwen:');
      expect(staticSkill).not.toContain('For DeepSeek:');

      // Dynamic in-memory resolution serves isolated model overlays concurrently
      const forQwen = cache.resolveSkillForModel('docker', 'qwen3-8b-instruct');
      const forDeepseek = cache.resolveSkillForModel('docker', 'deepseek-v3');
      const forGemini = cache.resolveSkillForModel('docker', 'gemini-4-neon');

      expect(forQwen?.matchedModelOverlay).toBe('qwen');
      expect(forQwen?.content).toContain('For Qwen:');
      expect(forQwen?.content).not.toContain('For DeepSeek:');

      expect(forDeepseek?.matchedModelOverlay).toBe('deepseek');
      expect(forDeepseek?.content).toContain('For DeepSeek:');
      expect(forDeepseek?.content).not.toContain('For Qwen:');

      expect(forGemini?.matchedModelOverlay).toBeNull();
      expect(forGemini?.content).toBe(baseContent);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C02 & C07: plugin-dsh + TransparentLlmProxy prevent double capture via x-memd-captured and leak zero trace IDs upstream', async () => {
    const dir = makeTempDir('lan-mem-c07-');
    let upstreamReceivedHeaders: http.IncomingHttpHeaders = {};
    let upstreamReceivedBody = '';

    // Mock upstream LLM server
    const upstream = http.createServer(async (req, res) => {
      upstreamReceivedHeaders = req.headers;
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      upstreamReceivedBody = Buffer.concat(chunks).toString('utf8');
      const resp = JSON.stringify({
        model: 'deepseek-chat',
        choices: [
          {
            message: {
              reasoning_content: 'Checking docker status first.',
              content: 'Docker is running.',
            },
          },
        ],
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(resp);
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const upstreamPort = (upstream.address() as { port: number }).port;

    const daemon = new WorkerDaemon({
      machineId: 'm_pc1',
      masterUrl: 'http://127.0.0.1:1', // offline ok, local outbox only
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await daemon.start();

    const proxy = new TransparentLlmProxy({
      port: 0,
      upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}`,
      machineId: 'm_pc1',
      redactor: new BaselineRedactor(),
      contextPager: daemon.contextPager,
      getDecider: () => daemon.kernel.ctx.decider,
      onCaptureEvent: (ev) => daemon.outbox.enqueueEvent(ev),
    });
    await proxy.start();

    const dshCtx = new Context();
    const fiber = dshCtx.use(dshMemoryPlugin, {
      memdUrl: daemon.localUrl,
    });
    await fiber;

    try {
      // 1. dsh pre-step attaches x-memd-captured dedup header
      const stepPayload = {
        sessionId: 's_dsh_01',
        modelId: 'deepseek-chat',
        messages: [{ role: 'user' as const, content: 'Check docker status' }],
        headers: {} as Record<string, string>,
      };
      await dshCtx.parallel('dsh/pre-step', stepPayload);
      expect(stepPayload.headers['x-memd-captured']).toBeTruthy();

      // 2. dsh sends LLM request THROUGH TransparentLlmProxy carrying x-memd-captured
      const res = await fetch(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...stepPayload.headers,
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: stepPayload.messages,
        }),
      });
      expect(res.ok).toBe(true);

      // Verify C07: proxy skipped duplicate capture!
      expect(proxy.skippedDuplicateCount).toBe(1);
      // Verify C02: x-memd-* header stripped before reaching upstream & zero trace IDs in body!
      expect(upstreamReceivedHeaders['x-memd-captured']).toBeUndefined();
      expect(detectInternalTraceIdLeak(upstreamReceivedBody)).toEqual([]);

      // 3. dsh completes turn -> pushes ONE clean EventRecord to memd outbox
      await dshCtx.parallel('dsh/turn/complete', {
        sessionId: 's_dsh_01',
        modelId: 'deepseek-chat',
        userInput: 'Check docker status',
        thinkingText: 'Checking docker status first.',
        assistantText: 'Docker is running.',
        durationMs: 420,
        status: 'done',
      });

      const pending = daemon.outbox.getPendingBatch(20);
      expect(pending.events.length).toBe(1);
      expect(pending.events[0].capturedBy).toBe('plugin-dsh');
    } finally {
      await fiber.dispose();
      await proxy.stop();
      await daemon.stop();
      await new Promise<void>((r) => upstream.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C08: Antigravity hook fails open fast when memd is offline, and background tailer reads transcript.jsonl asynchronously', async () => {
    const dir = makeTempDir('lan-mem-c08-');
    try {
      // 1. Offline fail-open latency test (memd not running on unused port)
      const t0 = performance.now();
      const hookOut = await handleAntigravityHook(
        {
          hookEventName: 'PreInvocation',
          conversationId: 'conv-offline-test',
          lastUserInput: 'Fix nginx error',
          modelName: 'gemini-4-neon',
        },
        { memdUrl: 'http://127.0.0.1:59991', timeoutMs: 250 }
      );
      const elapsed = performance.now() - t0;
      expect(hookOut).toEqual({});
      expect(elapsed).toBeLessThan(1000);

      // 2. Background incremental transcript.jsonl tailing test
      const transcriptPath = path.join(dir, 'transcript.jsonl');
      fs.writeFileSync(
        transcriptPath,
        [
          JSON.stringify({
            type: 'thinking',
            content: 'Inspecting nginx logs',
            durationMs: 120,
          }),
          JSON.stringify({
            type: 'tool_call',
            toolName: 'run_command',
            args: { CommandLine: 'nginx -t' },
            durationMs: 80,
          }),
          JSON.stringify({
            type: 'tool_result',
            toolName: 'run_command',
            output: 'nginx: configuration file test failed',
            error: 'exit status 1',
            durationMs: 80,
          }),
        ].join('\n') + '\n',
        'utf8'
      );

      const captured: Array<{ tailStatus: string; hasError: boolean; stepsCount: number }> = [];
      const tailer = new AntigravityTranscriptTailer((ev) => {
        captured.push({
          tailStatus: ev.tailStatus,
          hasError: ev.signals.hasError,
          stepsCount: ev.steps.length,
        });
      });

      tailer.registerSession({
        conversationId: 'conv-real-123',
        transcriptPath,
        modelName: 'gemini-4-neon',
        workspacePath: dir,
      });

      // Append final line & stop with USER_CANCELED
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({ type: 'assistant_text', content: 'Stopping now.' }) + '\n',
        'utf8'
      );
      tailer.stopSession('conv-real-123', 'USER_CANCELED');
      tailer.stopAll();

      expect(captured.length).toBe(2);
      expect(captured[0].hasError).toBe(true);
      expect(captured[0].stepsCount).toBe(3);
      expect(captured[1].tailStatus).toBe('ABORTED');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('DSH native entry captures real dsh session events, exposes 6 memory_* tools via /local/memory/*, and fails open when memd is offline', async () => {
    const dir = makeTempDir('lan-mem-dsh-native-');
    const daemon = new WorkerDaemon({
      machineId: 'm_pc1',
      masterUrl: 'http://127.0.0.1:1',
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await daemon.start();

    // Seed snapshot cache with timeline, topic, and model-specific skill overlay
    const seedFiles: Record<string, string> = {
      'timeline/2026-11-27.md': '- `[DONE]` Resolved NAS port 922 SSH quoting issue\n',
      'topics/pitfalls/ssh-port.md': '# SSH Port Pitfall\nAlways verify custom SSH port (-p 922).\n',
      'skills/docker/base.md': '# Docker Skill\nVerify compose health checks.',
      'skills/docker/models/deepseek.md': 'For DeepSeek: Output concise command flags without extra prose.',
    };
    const manifestFiles = Object.fromEntries(
      Object.entries(seedFiles).map(([k, v]) => [
        k,
        { sha256: sha256Hex(v), size: Buffer.byteLength(v, 'utf8') },
      ])
    );
    daemon.snapshotCache.applyBundle({
      manifest: {
        revision: 'rev_test_dsh',
        parentRevision: null,
        publishedAt: new Date().toISOString(),
        proposalIds: ['p_dsh_1'],
        files: manifestFiles,
      },
      files: seedFiles,
    });

    const offloadedPage = daemon.contextPager.offloadLargeOutput(
      's_dsh_native_1',
      'bash',
      'L'.repeat(5000),
      100
    );

    // Mock dsh services (sessions, tools, systemPrompt) on a real Cordis Context
    const liveList: Array<{ id: string; seq: number; header?: { cwd?: string } }> = [];
    const registeredTools = new Map<string, Record<string, any>>();
    const registeredSections: Array<Record<string, any>> = [];

    const dshCtx = new Context();
    dshCtx.provide('sessions', { list: () => liveList });
    dshCtx.provide('tools', {
      register: (def: Record<string, any>) => {
        registeredTools.set(def.name, def);
        return () => registeredTools.delete(def.name);
      },
    });
    dshCtx.provide('systemPrompt', {
      section: (sec: Record<string, any>) => {
        registeredSections.push(sec);
        return () => {};
      },
    });

    const fiber = dshCtx.use(dshNativePlugin as any, {
      memdUrl: daemon.localUrl,
      captureTimeoutMs: 1000,
      toolTimeoutMs: 2000,
    });
    await fiber;
    await new Promise((r) => setTimeout(r, 20));

    try {
      // 1. Verify systemPrompt section & all 6 tools registered (including /learn memory_propose_learning)
      expect(registeredSections.some((s) => s.name === 'lan-memory:retrieval-rules' && s.interpolate === false)).toBe(true);
      expect([...registeredTools.keys()].sort()).toEqual([
        'memory_list_anchors',
        'memory_load_curated',
        'memory_propose_learning',
        'memory_read_page',
        'memory_scan_summaries',
        'memory_trace_raw',
      ]);

      // 2. Simulate real dsh session event sequence
      const fakeSession = {
        id: 's_dsh_native_1',
        seq: 0,
        header: { cwd: dir },
      };
      liveList.push(fakeSession);
      dshCtx.emit('session/created', fakeSession);
      dshCtx.emit('session/event', fakeSession, {
        type: 'request/context',
        seq: 1,
        time: Date.now(),
        data: { provider: 'deepseek', model: 'deepseek-reasoner' },
      });
      dshCtx.emit('session/event', fakeSession, {
        type: 'turn/start',
        seq: 2,
        time: Date.now(),
        data: { turn: 1 },
      });
      dshCtx.emit('session/event', fakeSession, {
        type: 'user/message',
        seq: 3,
        time: Date.now(),
        data: {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: '帮我排查 docker 报错' }],
        },
      });
      // Synthetic non-user message should be ignored as user_input
      dshCtx.emit('session/event', fakeSession, {
        type: 'user/message',
        seq: 4,
        time: Date.now(),
        data: {
          role: 'user',
          source: { kind: 'system-prompt' },
          content: [{ type: 'text', text: 'internal context' }],
        },
      });
      dshCtx.emit('session/event', fakeSession, {
        type: 'tool/call',
        seq: 5,
        time: Date.now() - 25,
        data: {
          turn: 1,
          step: 1,
          callId: 'tc_1',
          name: 'bash',
          arguments: '{"cmd":"docker ps"}',
        },
      });
      dshCtx.emit('session/event', fakeSession, {
        type: 'tool/result',
        seq: 6,
        time: Date.now(),
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            toolCallId: 'tc_1',
            isError: true,
            content: [{ type: 'text', text: 'daemon not running' }],
          },
          error: { name: 'ExecError', code: 'EXIT_1', message: 'exit status 1' },
        },
      });
      dshCtx.emit('session/event', fakeSession, {
        type: 'assistant/message',
        seq: 7,
        time: Date.now(),
        data: {
          turn: 1,
          step: 2,
          message: {
            role: 'assistant',
            source: { kind: 'model', provider: 'deepseek', model: 'deepseek-reasoner' },
            content: [
              { type: 'reasoning', text: 'Docker service appears stopped.' },
              { type: 'text', text: 'Docker 守护进程未启动。' },
            ],
          },
        },
      });

      // 3. Test native dsh tools against active session (modelId auto-detected!)
      const execCtx = {
        callId: 'call_mem_1',
        agent: { session: fakeSession },
        signal: new AbortController().signal,
      };
      const anchors = (await registeredTools.get('memory_list_anchors')!.execute({}, execCtx)) as any;
      expect(anchors.timelineDates).toContain('2026-11-27');
      expect(anchors.skills).toContain('docker');

      const summaries = (await registeredTools
        .get('memory_scan_summaries')!
        .execute({ scope: 'topics', category: 'pitfalls' }, execCtx)) as any;
      expect(summaries.entries[0]).toContain('topics/pitfalls/ssh-port.md');

      const curatedSkill = (await registeredTools
        .get('memory_load_curated')!
        .execute({ skillName: 'docker' }, execCtx)) as any;
      expect(curatedSkill.found).toBe(true);
      expect(curatedSkill.matchedModelOverlay).toBe('deepseek');
      expect(curatedSkill.content).toContain('For DeepSeek:');

      const paged = (await registeredTools
        .get('memory_read_page')!
        .execute({ pageId: offloadedPage.pageId, maxChars: 200 }, execCtx)) as any;
      expect(paged.found).toBe(true);
      expect(paged.content).toContain('truncated');

      // 4. End turn + dispose session and wait briefly for fire-and-forget HTTP flush
      dshCtx.emit('session/event', fakeSession, {
        type: 'turn/end',
        seq: 8,
        time: Date.now(),
        data: { turn: 1, reason: { kind: 'completed' } },
      });
      dshCtx.emit('session/flush', fakeSession);
      dshCtx.emit('session/disposed', fakeSession);

      await new Promise((r) => setTimeout(r, 150));

      const pending = daemon.outbox.getPendingBatch(20);
      expect(pending.events.length).toBe(1);
      const ev = pending.events[0];
      expect(ev.agentType).toBe('dsh');
      expect(ev.modelId).toBe('deepseek-reasoner');
      expect(ev.capturedBy).toBe('plugin-dsh');
      expect(ev.tailStatus).toBe('DONE');
      expect(ev.signals.hasError).toBe(true);
      expect(ev.signals.retryCount).toBe(1);
      expect(ev.steps.some((s) => s.kind === 'user_input' && s.contentRedacted?.includes('docker'))).toBe(true);
      expect(ev.steps.some((s) => s.kind === 'thinking')).toBe(true);
      expect(ev.steps.some((s) => s.kind === 'tool_call' && s.toolName === 'bash')).toBe(true);
      expect(ev.steps.some((s) => s.kind === 'tool_result' && s.status === 'error')).toBe(true);
      expect(detectInternalTraceIdLeak(JSON.stringify(ev.steps))).toEqual([]);

      // 5. Offline fail-open test for dsh native plugin
      const offlineCtx = new Context();
      const offlineTools = new Map<string, Record<string, any>>();
      offlineCtx.provide('tools', {
        register: (def: Record<string, any>) => {
          offlineTools.set(def.name, def);
          return () => {};
        },
      });
      const offFiber = offlineCtx.use(dshNativePlugin as any, {
        memdUrl: 'http://127.0.0.1:59992',
        toolTimeoutMs: 300,
      });
      await offFiber;
      await new Promise((r) => setTimeout(r, 20));
      const offRes = (await offlineTools
        .get('memory_list_anchors')!
        .execute({}, { signal: new AbortController().signal })) as any;
      expect(offRes.ok).toBe(false);
      expect(offRes.offline).toBe(true);
      await offFiber.dispose();
    } finally {
      await fiber.dispose();
      await daemon.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Pluggable Components: dsh per-component switches, WorkerDaemon slots, and MasterServer dashboardRenderer swap work cleanly', async () => {
    const dir = makeTempDir('lan-mem-components-');
    try {
      // 1. dsh per-component switches (capture enabled, tools & prompt disabled)
      const capCtx = new Context();
      const capTools = new Map<string, Record<string, any>>();
      const capSections: Array<Record<string, any>> = [];
      capCtx.provide('sessions', { list: () => [] });
      capCtx.provide('tools', {
        register: (def: Record<string, any>) => {
          capTools.set(def.name, def);
          return () => {};
        },
      });
      capCtx.provide('systemPrompt', {
        section: (sec: Record<string, any>) => {
          capSections.push(sec);
          return () => {};
        },
      });

      const compFiber = capCtx.use(dshNativePlugin as any, {
        memdUrl: 'http://127.0.0.1:59994',
        enableCapture: true,
        enableTools: false,
        enableSystemPrompt: false,
      });
      await compFiber;
      await new Promise((r) => setTimeout(r, 20));
      expect(capTools.size).toBe(0);
      expect(capSections.length).toBe(0);
      await compFiber.dispose();

      // 2. WorkerDaemon pluggable component injection + Cordis kernel exposure
      const customPager = new ContextPager(path.join(dir, 'custom-pages'), 'm_custom');
      const daemon = new WorkerDaemon({
        machineId: 'm_custom',
        masterUrl: 'http://127.0.0.1:1',
        dataDir: path.join(dir, 'worker'),
        localPort: 0,
        components: { contextPager: customPager },
      });
      expect(daemon.contextPager).toBe(customPager);
      expect((daemon.kernel.ctx as Record<string, any>).contextPager).toBe(customPager);
      expect((daemon.kernel.ctx as Record<string, any>).mcpRetriever).toBe(daemon.mcpRetriever);
      await daemon.stop();

      // 3. MasterServer pluggable dashboardRenderer swap without editing server.ts
      const master = new MasterServer({
        masterId: 'm_test_ui',
        host: '127.0.0.1',
        port: 0,
        adminToken: 'adm_test',
        nvmeDir: path.join(dir, 'nvme'),
        rawDir: path.join(dir, 'raw'),
        stagingDir: path.join(dir, 'staging'),
        publishedDir: path.join(dir, 'published'),
        components: {
          dashboardRenderer: () => '<!doctype html><html><body>CUSTOM_UI_V2</body></html>',
        },
      });
      await master.start();
      try {
        const homeHtml = await (await fetch(`${master.url}/`)).text();
        const reviewHtml = await (await fetch(`${master.url}/review`)).text();
        expect(homeHtml).toContain('CUSTOM_UI_V2');
        expect(reviewHtml).toContain('CUSTOM_UI_V2');
        expect((master.kernel.ctx as Record<string, any>).publishEngine).toBe(master.publishEngine);
      } finally {
        await master.stop();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
