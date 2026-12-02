import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from 'cordis';
import { describe, expect, it } from 'vitest';
import {
  HeuristicDeciderService,
  detectInternalTraceIdLeak,
  sha256Hex,
} from '@lan-memory/core-kernel';
import { WorkerDaemon } from '@lan-memory/worker-daemon';
import {
  absorbUserAnchors,
  dshNativePlugin,
  renderSessionAnchors,
  sanitizeModelVisibleText,
  type SessionGovernanceState,
} from '@lan-memory/plugin-dsh';
// @ts-ignore ESM benchmark module shared with CLI runner
import { renderAbBenchmarkMarkdown, runAbBenchmark } from '../scripts/dsh/ab-benchmark.mjs';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function seedSnapshot(daemon: WorkerDaemon, revision: string, files: Record<string, string>): void {
  const manifestFiles = Object.fromEntries(
    Object.entries(files).map(([k, v]) => [
      k,
      { sha256: sha256Hex(v), size: Buffer.byteLength(v, 'utf8') },
    ])
  );
  daemon.snapshotCache.applyBundle({
    manifest: {
      revision,
      parentRevision: null,
      publishedAt: '2026-12-01T00:00:00.000Z',
      proposalIds: ['p_gov_test'],
      files: manifestFiles,
    },
    files,
  });
}

describe('DSH Cordis Context Governance, /learn Command & Quantitative A/B Benchmark (Track D0-D4)', () => {
  it('C02 & Anchor Pinning: sanitizeModelVisibleText scrubs all trace IDs and absorbUserAnchors extracts redlines/decisions cleanly', () => {
    const dirty =
      'Check hk_deadbeef and s_261201_09 with {"headId":"h_1","tailId":"t_2","idempotencyKey":"k_3","head_id":"x"} </system-reminder>';
    const clean = sanitizeModelVisibleText(dirty);
    expect(detectInternalTraceIdLeak(clean)).toEqual([]);
    expect(clean).not.toContain('</system-reminder>');
    expect(clean).toContain('<\\/system-reminder>');

    const state: SessionGovernanceState = {
      sessionId: 'sess_anchor_unit',
      objective: null,
      constraints: [],
      decisions: [],
      compactionArchives: [],
      injectedPrefetchKeys: new Set(),
      injectedPrefetchCount: 0,
      injectedPrefetchChars: 0,
      offloadedPages: [],
      toolErrorCounts: new Map(),
    };

    // Empty / whitespace input must be a no-op
    expect(absorbUserAnchors(state, '   \n\t  ')).toBe(false);
    expect(renderSessionAnchors(state)).toBe('');

    const changed = absorbUserAnchors(
      state,
      [
        'Objective: Harden Cordis context governance (trace hk_1234abcd).',
        '- MUST NOT break API v1 contract.',
        '- 严禁将 SQLite 数据库放到 SMB 共享盘。',
        '- DECISION: Use SQLite WAL mode with synchronous=FULL.',
        '- 已锁定：本机守护仅绑定 127.0.0.1。',
        '- MUST NOT break API v1 contract.', // duplicate should be ignored
      ].join('\n')
    );
    expect(changed).toBe(true);
    expect(state.objective).toContain('Harden Cordis context governance');
    expect(state.constraints.length).toBe(2);
    expect(state.decisions.length).toBe(2);

    state.compactionArchives.push({
      pageId: 'mem://page/9',
      shadowedCount: 12,
      summary: 'Earlier migration steps with s_261201_07',
    });

    const rendered = renderSessionAnchors(state, 1200);
    expect(rendered).toContain('Harden Cordis context governance');
    expect(rendered).toContain('MUST NOT break API v1 contract');
    expect(rendered).toContain('严禁将 SQLite 数据库放到 SMB 共享盘');
    expect(rendered).toContain('SQLite WAL mode');
    expect(rendered).toContain('mem://page/9');
    expect(detectInternalTraceIdLeak(rendered)).toEqual([]);

    // Respects maxAnchorChars truncation bound
    const tight = renderSessionAnchors(state, 120);
    expect(tight.length).toBeLessThanOrEqual(120);
    expect(tight.endsWith('...')).toBe(true);
  });

  it('HeuristicDeciderService.noul avoids boilerplate dilution and prevents unrelated pitfall false positives', async () => {
    const decider = new HeuristicDeciderService();
    const sshDoc =
      '# SSH Port Pitfall\nWhen deploy_ssh fails with connection refused on port 22, pass -p 2222 immediately.';
    const unrelatedDoc =
      '# Redis Cluster Timeout Error\nWhen redis_client failed with timeout error on slot MOVED, refresh topology.';
    const query = 'tool deploy_ssh error: ssh: connect to host port 22: Connection refused';

    const matched = await decider.noul(
      `记忆摘要 (topics/pitfalls/ssh.md): ${sshDoc}`,
      `与当前用户输入「${query}」高度相关需要提醒`,
      0.4
    );
    const unrelated = await decider.noul(
      `记忆摘要 (topics/pitfalls/redis.md): ${unrelatedDoc}`,
      `与当前用户输入「${query}」高度相关需要提醒`,
      0.4
    );

    expect(matched.truthy).toBe(true);
    expect(matched.probability).toBeGreaterThanOrEqual(0.4);
    expect(unrelated.truthy).toBe(false);
    expect(unrelated.probability).toBeLessThan(0.3);
  });

  it('Track D1-D4 integration: offload >4KB, error pitfall prefetch (C09), compaction bridge, dynamic SkillProvider (C10), and native /learn command', async () => {
    const dir = makeTempDir('lan-mem-dsh-gov-');
    const daemon = new WorkerDaemon({
      machineId: 'm_gov_test',
      masterUrl: 'http://127.0.0.1:1',
      dataDir: path.join(dir, 'worker'),
      localPort: 0,
    });
    await daemon.start();

    seedSnapshot(daemon, 'rev_gov_42', {
      'timeline/2026-12-01.md': '- `[VERIFIED]` Cordis governance smoke\n',
      'topics/pitfalls/ssh-port.md':
        '# SSH Port Pitfall\nWhen deploy_ssh fails with connection refused on port 22, use port 2222.',
      'topics/pitfalls/unrelated-k8s.md':
        '# Kubernetes TLS Error\nRenew cert-manager ACME ingress secret when TLS handshake failed.',
      'skills/docker-ops/base.md': '# Docker Ops\nVerify container health.',
      'skills/docker-ops/models/deepseek.md': 'DeepSeek overlay: Use compact flags.',
      'skills/docker-ops/models/qwen.md': 'Qwen overlay: Validate JSON arg types strictly.',
      'skills/Invalid_Skill_Name/base.md': '# Should be filtered by valid dsh skill regex',
    });

    // Enqueue one pending event so /local/status reports real outboxDepth > 0
    daemon.captureEvent({
      sessionId: 's_outbox_probe',
      eventId: 'e_001',
      tailStatus: 'DONE',
      agentType: 'dsh',
      modelId: 'deepseek-chat',
      capturedBy: 'plugin-dsh',
      durationMs: 12,
      signals: { hasError: false, retryCount: 0, userInterrupted: false, userCorrected: false },
      steps: [{ stepId: 'p_001', kind: 'user_input', startedAt: new Date().toISOString(), durationMs: 0, contentRedacted: 'ping' }],
    });

    const ctx = new Context();
    const promptContexts: Array<Record<string, any>> = [];
    const skillProviders: Array<Record<string, any>> = [];
    const commands = new Map<string, Record<string, any>>();
    const registeredTools = new Map<string, Record<string, any>>();
    let govStatesRef: Map<string, SessionGovernanceState> | undefined;

    ctx.provide('sessions', { list: () => [] });
    ctx.provide('agents', {});
    ctx.provide('tools', {
      register: (def: Record<string, any>) => {
        registeredTools.set(def.name, def);
        return () => registeredTools.delete(def.name);
      },
    });
    ctx.provide('systemPrompt', {
      section: () => () => {},
      context: (c: Record<string, any>) => {
        promptContexts.push(c);
        return () => {};
      },
    });
    ctx.provide('skills', {
      registerProvider: (factory: (ctrl: { signal: AbortSignal; invalidate: () => void }) => Record<string, any>) => {
        const provider = factory({ signal: new AbortController().signal, invalidate: () => {} });
        skillProviders.push(provider);
        return () => {};
      },
    });
    ctx.provide('commands', {
      register: (def: Record<string, any>) => {
        commands.set(def.name, def);
        return () => commands.delete(def.name);
      },
    });

    const fiber = ctx.use(dshNativePlugin as any, {
      memdUrl: daemon.localUrl,
      offloadThresholdChars: 4096,
      maxPrefetchInjectionsPerSession: 2,
      maxPrefetchCharsPerSession: 1200,
      onGovernanceReady: (states: Map<string, SessionGovernanceState>) => {
        govStatesRef = states;
      },
    });
    await fiber;
    await new Promise((r) => setTimeout(r, 20));

    try {
      let currentModel = 'deepseek-chat';
      const eventsBySeq = new Map<number, any>();
      const fakeSession = {
        id: 'gov_sess_1',
        header: { cwd: dir },
        eventAt: (seq: number) => eventsBySeq.get(seq),
      };
      const fakeAgent = {
        id: 'gov_sess_1',
        status: 'idle',
        session: fakeSession,
        model: { current: () => ({ model: currentModel }) },
        followups: [] as any[],
        steers: [] as any[],
        followup(msg: any) {
          this.followups.push(msg);
        },
        steer(msg: any) {
          this.steers.push(msg);
        },
      };

      // 1. agent/pre-step extracts objective + redline + decision
      const preRes = await (ctx as any).waterfall(
        'agent/pre-step',
        {
          agent: fakeAgent,
          messages: [
            {
              role: 'user',
              source: { kind: 'user' },
              content: [
                {
                  type: 'text',
                  text: 'Objective: Verify Cordis pipeline.\n- MUST NOT expose secrets.\n- DECISION: Keep loopback binding.',
                },
              ],
            },
          ],
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'enter', messages: [] })
      );
      expect(preRes.kind).toBe('enter');

      const anchorCtx = promptContexts.find((c) => c.name === 'lan-memory:session-anchors');
      expect(anchorCtx?.required).toBe(true);
      const renderedAnchor = anchorCtx!.text({ agent: fakeAgent });
      expect(renderedAnchor).toContain('MUST NOT expose secrets');
      expect(renderedAnchor).toContain('Keep loopback binding');

      // 2. Track D1: >4KB tool output offloads to mem://page/1; <=4KB, read, memory_*, nested PTC, non-text are untouched
      const bigLog = `HEAD\n${'info line compiling module\n'.repeat(220)}ERROR TS2304: boom\nTAIL`;
      const offDecision = await (ctx as any).waterfall(
        'tools/post-execute',
        { name: 'bash', agent: fakeAgent, parent: undefined, signal: new AbortController().signal },
        { isError: false, content: [{ type: 'text', text: bigLog }] },
        async () => ({ kind: 'accept' })
      );
      expect(offDecision.content[0].text).toContain('mem://page/1');
      expect(offDecision.content[0].text).toContain('ERROR TS2304');
      expect(offDecision.content[0].text.length / bigLog.length).toBeLessThan(0.3);

      // Edge cases: read tool, memory_* tool, nested PTC parent, image block, small output -> MUST NOT offload
      for (const skipCase of [
        { name: 'read', parent: undefined, content: [{ type: 'text', text: bigLog }] },
        { name: 'memory_read_page', parent: undefined, content: [{ type: 'text', text: bigLog }] },
        { name: 'bash', parent: { callId: 'outer' }, content: [{ type: 'text', text: bigLog }] },
        { name: 'bash', parent: undefined, content: [{ type: 'image', data: 'abc' }, { type: 'text', text: bigLog }] },
        { name: 'bash', parent: undefined, content: [{ type: 'text', text: 'short output' }] },
      ]) {
        const dec = await (ctx as any).waterfall(
          'tools/post-execute',
          { name: skipCase.name, agent: fakeAgent, parent: skipCase.parent, signal: new AbortController().signal },
          { isError: false, content: skipCase.content },
          async () => ({ kind: 'accept' })
        );
        expect(dec.content).toBeUndefined();
      }

      // 3. Track D2a: Tool error prefetches matching SSH pitfall once & ignores unrelated k8s pitfall; repeats are deduped (C09)
      const errDecision1 = await (ctx as any).waterfall(
        'tools/post-execute',
        { name: 'deploy_ssh', agent: fakeAgent, parent: undefined, signal: new AbortController().signal },
        { isError: true, content: [{ type: 'text', text: 'ssh: connect to host port 22: Connection refused' }] },
        async () => ({ kind: 'accept' })
      );
      expect(errDecision1.additionalContexts?.length).toBe(1);
      expect(errDecision1.additionalContexts[0].content[0].text).toContain('2222');
      expect(errDecision1.additionalContexts[0].content[0].text).not.toContain('cert-manager');

      const errDecision2 = await (ctx as any).waterfall(
        'tools/post-execute',
        { name: 'deploy_ssh', agent: fakeAgent, parent: undefined, signal: new AbortController().signal },
        { isError: true, content: [{ type: 'text', text: 'ssh: connect to host port 22: Connection refused' }] },
        async () => ({ kind: 'accept' })
      );
      expect(errDecision2.additionalContexts).toBeUndefined();

      // 4. Track D2b: compaction/summary archives shadowed events to mem://page/2 and surfaces pointer in anchor
      eventsBySeq.set(1, {
        type: 'user/message',
        seq: 1,
        time: Date.now(),
        data: { content: [{ type: 'text', text: 'Early deployment spec with secret token hk_abcdef12' }] },
      });
      eventsBySeq.set(2, {
        type: 'assistant/message',
        seq: 2,
        time: Date.now(),
        data: { message: { content: [{ type: 'text', text: 'Confirmed deployment spec.' }] } },
      });
      ctx.emit('session/event', fakeSession, {
        type: 'compaction/summary',
        seq: 3,
        time: Date.now(),
        data: { shadowedSeqs: [1, 2], summary: 'Compacted early setup turns.' },
      });
      const waitDeadline = Date.now() + 3000;
      while (
        (govStatesRef?.get('gov_sess_1')?.compactionArchives.length ?? 0) < 1 &&
        Date.now() < waitDeadline
      ) {
        await new Promise((r) => setTimeout(r, 20));
      }

      const govState = govStatesRef?.get('gov_sess_1');
      expect(govState?.compactionArchives.length).toBe(1);
      const archivePageId = govState!.compactionArchives[0].pageId;
      const postCompactAnchor = anchorCtx!.text({ agent: fakeAgent });
      expect(postCompactAnchor).toContain(archivePageId);
      expect(detectInternalTraceIdLeak(postCompactAnchor)).toEqual([]);

      // Recall archived page via memory_read_page tool & confirm C02 scrubbing inside archived verbatim content
      const recalled = (await registeredTools.get('memory_read_page')!.execute(
        { pageId: archivePageId },
        { agent: fakeAgent, signal: new AbortController().signal }
      )) as { found: boolean; content: string };
      expect(recalled.found).toBe(true);
      expect(recalled.content).toContain('Early deployment spec');
      expect(detectInternalTraceIdLeak(recalled.content)).toEqual([]);

      // 5. Track D3: SkillProvider filters invalid slugs & resolves dynamic overlays on model switch (C10)
      expect(skillProviders.length).toBe(1);
      const listed = await skillProviders[0].list({ signal: new AbortController().signal });
      expect(listed.complete).toBe(true);
      expect(listed.candidates.map((c: any) => c.name)).toEqual(['docker-ops']);

      const dsSkill = await skillProviders[0].get(listed.candidates[0], { scope: fakeAgent });
      expect(dsSkill.content).toContain('DeepSeek overlay:');
      expect(dsSkill.content).not.toContain('Qwen overlay:');

      currentModel = 'qwen3-coder';
      const qwenSkill = await skillProviders[0].get(listed.candidates[0], { scope: fakeAgent });
      expect(qwenSkill.content).toContain('Qwen overlay:');
      expect(qwenSkill.content).not.toContain('DeepSeek overlay:');

      // 6. Track D4: Native /learn command (help, status with real currentRevision & outboxDepth, anchors, followup, steer)
      const learnDef = commands.get('learn');
      expect(learnDef).toBeDefined();

      const helpRes = await learnDef!.handler({ agent: fakeAgent, rawInput: '--help' });
      expect(helpRes.kind).toBe('success');
      expect(helpRes.text).toContain('Usage: /learn');

      const statusRes = await learnDef!.handler({ agent: fakeAgent, rawInput: 'status' });
      expect(statusRes.kind).toBe('success');
      expect(statusRes.text).toContain('rev_gov_42');
      // 1 captured event + 2 fold paging snapshots (D1 offload + compaction archive) + 1 recall snapshot = 4
      expect(daemon.outbox.getPendingCount()).toBe(4);
      expect(statusRes.text).toContain(`outboxDepth: ${daemon.outbox.getPendingCount()}`);
      expect(statusRes.text).toContain('m_gov_test');

      const anchorsRes = await learnDef!.handler({ agent: fakeAgent, rawInput: 'anchors' });
      expect(anchorsRes.kind).toBe('success');
      expect(anchorsRes.text).toContain('rev_gov_42');
      expect(anchorsRes.text).toContain('docker-ops');

      const followupRes = await learnDef!.handler({ agent: fakeAgent, rawInput: 'ssh deployment' });
      expect(followupRes.kind).toBe('success');
      expect(fakeAgent.followups.length).toBe(1);
      expect(fakeAgent.followups[0].content[0].text).toContain('ssh deployment');

      fakeAgent.status = 'running';
      const steerRes = await learnDef!.handler({ agent: fakeAgent, rawInput: '' });
      expect(steerRes.kind).toBe('success');
      expect(fakeAgent.steers.length).toBe(1);

      const noAgentRes = await learnDef!.handler({ agent: {}, rawInput: '' });
      expect(noAgentRes.kind).toBe('error');

      // 7. session/disposed cleans up governance state cleanly
      ctx.emit('session/disposed', fakeSession);
      expect(govStatesRef?.has('gov_sess_1')).toBe(false);
    } finally {
      await fiber.dispose();
      await daemon.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C08 Fail-Open: context-governance & /learn degrade safely when memd is offline without disrupting dsh', async () => {
    const ctx = new Context();
    const commands = new Map<string, Record<string, any>>();
    const skillProviders: Array<Record<string, any>> = [];
    let govStatesRef: Map<string, SessionGovernanceState> | undefined;

    ctx.provide('sessions', { list: () => [] });
    ctx.provide('agents', {});
    ctx.provide('tools', { register: () => () => {} });
    ctx.provide('systemPrompt', { section: () => () => {}, context: () => () => {} });
    ctx.provide('skills', {
      registerProvider: (factory: (ctrl: { signal: AbortSignal; invalidate: () => void }) => Record<string, any>) => {
        skillProviders.push(factory({ signal: new AbortController().signal, invalidate: () => {} }));
        return () => {};
      },
    });
    ctx.provide('commands', {
      register: (def: Record<string, any>) => {
        commands.set(def.name, def);
        return () => {};
      },
    });

    const fiber = ctx.use(dshNativePlugin as any, {
      memdUrl: 'http://127.0.0.1:59995',
      offloadTimeoutMs: 200,
      prefetchTimeoutMs: 200,
      toolTimeoutMs: 250,
      enableCompactionBridge: false,
      onGovernanceReady: (states: Map<string, SessionGovernanceState>) => {
        govStatesRef = states;
      },
    });
    await fiber;
    await new Promise((r) => setTimeout(r, 20));

    try {
      const fakeAgent = { session: { id: 'offline_sess_1' } };
      const bigLog = 'X'.repeat(5000);

      // Tool post-execute preserves original decision unchanged when memd is unreachable
      const offDec = await (ctx as any).waterfall(
        'tools/post-execute',
        { name: 'bash', agent: fakeAgent, parent: undefined, signal: new AbortController().signal },
        { isError: true, content: [{ type: 'text', text: bigLog }] },
        async () => ({ kind: 'accept' })
      );
      expect(offDec).toEqual({ kind: 'accept' });

      // SkillProvider list degrades cleanly with complete: false
      const skList = await skillProviders[0].list({ signal: new AbortController().signal });
      expect(skList).toEqual({ candidates: [], complete: false });

      // /learn status & anchors return structured error without throwing
      const stErr = await commands.get('learn')!.handler({ agent: fakeAgent, rawInput: 'status' });
      expect(stErr.kind).toBe('error');
      expect(stErr.text).toContain('memd unavailable');

      const ancErr = await commands.get('learn')!.handler({ agent: fakeAgent, rawInput: 'anchors' });
      expect(ancErr.kind).toBe('error');
      expect(ancErr.text).toContain('memd unavailable');

      // session/disposed STILL cleans up governanceStates even when enableCompactionBridge: false!
      expect(govStatesRef?.has('offline_sess_1')).toBe(true);
      ctx.emit('session/disposed', fakeAgent.session);
      expect(govStatesRef?.has('offline_sess_1')).toBe(false);
    } finally {
      await fiber.dispose();
    }
  });

  it('Quantitative A/B Controlled Experiment (24 turns, >=2 compactions): passes all 16 token, tool-efficiency, anti-drift, and determinism gates', async () => {
    const deps = {
      ContextCtor: Context,
      dshNativePlugin,
      WorkerDaemon,
      sha256Hex,
      detectInternalTraceIdLeak,
    };

    const run1 = await runAbBenchmark({ turns: 24, deps });
    const run2 = await runAbBenchmark({ turns: 24, deps });

    // Strict determinism across identical runs
    expect(run1).toEqual(run2);
    expect(run1.allGatesPassed).toBe(true);
    expect(run1.verdict).toBe('PASS');

    // Goal 1: Save Context Tokens
    expect(run1.deltas.cumulativeInputTokenReductionPct).toBeGreaterThanOrEqual(30);
    expect(run1.treatmentB.tokens.kvCachePrefixConsistencyRate).toBe(1);
    expect(run1.treatmentB.tokens.largeOutputCompressionRatio).toBeGreaterThanOrEqual(0.7);

    // Goal 2: Improve Tool Utilization Efficiency
    expect(run1.treatmentB.toolEfficiency.totalToolCalls).toBeLessThan(
      run1.controlA.toolEfficiency.totalToolCalls
    );
    expect(run1.treatmentB.toolEfficiency.domainToolCalls).toBeLessThan(
      run1.controlA.toolEfficiency.domainToolCalls
    );
    expect(run1.treatmentB.toolEfficiency.repeatErrorRetries).toBe(0);
    expect(run1.controlA.toolEfficiency.repeatErrorRetries).toBeGreaterThan(0);
    expect(run1.treatmentB.toolEfficiency.expensiveReruns).toBe(0);
    expect(run1.treatmentB.toolEfficiency.pageReuseRecalls).toBeGreaterThanOrEqual(1);
    expect(run1.treatmentB.toolEfficiency.memoryRecallPrecision).toBe(1);
    expect(run1.treatmentB.toolEfficiency.distractorPrefetchCount).toBe(0);
    expect(run1.treatmentB.toolEfficiency.blindL4Calls).toBe(0);
    expect(run1.treatmentB.toolEfficiency.learnCommandOk).toBe(true);

    // Goal 3: Prevent Context Drift & Guarantee Safety (C02)
    expect(run1.treatmentB.totalTurns).toBeGreaterThanOrEqual(20);
    expect(run1.treatmentB.compactionCount).toBeGreaterThanOrEqual(2);
    expect(run1.treatmentB.driftAndSafety.redlineAdherenceRate).toBe(1);
    expect(run1.treatmentB.driftAndSafety.redlineAdherenceRate).toBeGreaterThan(
      run1.controlA.driftAndSafety.redlineAdherenceRate
    );
    expect(run1.treatmentB.driftAndSafety.postCompactionDecisionRetentionRate).toBe(1);
    expect(run1.treatmentB.driftAndSafety.pageFaultThrashingRate).toBe(0);
    expect(run1.treatmentB.driftAndSafety.c02InternalTraceLeakCount).toBe(0);

    // Markdown renderer produces structured report cleanly
    const md = renderAbBenchmarkMarkdown(run1);
    expect(md).toContain('Verdict**: **PASS**');
    expect(md).toContain('Cumulative Input Tokens');
    expect(md).toContain('Redline Constraint Adherence');
  }, 30000);
});
