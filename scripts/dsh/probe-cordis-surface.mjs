import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const opts = {
    dshRoot: '',
    jsonOut: '',
    mdOut: '',
    verifyPlugin: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dsh-root') opts.dshRoot = argv[++i] ?? '';
    else if (a.startsWith('--dsh-root=')) opts.dshRoot = a.slice('--dsh-root='.length);
    else if (a === '--json-out') opts.jsonOut = argv[++i] ?? '';
    else if (a.startsWith('--json-out=')) opts.jsonOut = a.slice('--json-out='.length);
    else if (a === '--md-out') opts.mdOut = argv[++i] ?? '';
    else if (a.startsWith('--md-out=')) opts.mdOut = a.slice('--md-out='.length);
    else if (a === '--verify-plugin') opts.verifyPlugin = true;
  }
  return opts;
}

function locateDshInstallation(explicitRoot) {
  const candidates = [];
  if (explicitRoot) candidates.push(explicitRoot);
  if (process.env.DSH_INSTALL_DIR) candidates.push(process.env.DSH_INSTALL_DIR);

  // Auto-discover from PATH (`where dsh` on Windows / `which dsh` on POSIX)
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const raw = execFileSync(cmd, ['dsh'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = raw.split(/\r?\n/)[0]?.trim();
    if (first) {
      // <root>/resources/runtime/cli/bin/dsh.cmd -> climb up to <root>
      let cur = path.dirname(first);
      for (let depth = 0; depth < 6; depth++) {
        candidates.push(cur);
        cur = path.dirname(cur);
      }
    }
  } catch {
    // ignore PATH lookup failures
  }

  for (const cand of candidates) {
    if (!cand) continue;
    const abs = path.resolve(cand);
    const asarDsh = path.join(abs, 'resources', 'app.asar', 'dsh');
    const exeWin = path.join(abs, 'DeepSeek Harness.exe');
    const directPkg = path.join(abs, 'node_modules', '@deepseek-ai', 'dsh');
    if (fs.existsSync(path.join(abs, 'resources', 'app.asar'))) {
      return {
        kind: 'asar',
        installRoot: abs,
        dshBase: asarDsh,
        electronBin: fs.existsSync(exeWin) ? exeWin : null,
      };
    }
    if (fs.existsSync(directPkg)) {
      return {
        kind: 'unpacked',
        installRoot: abs,
        dshBase: abs,
        electronBin: null,
      };
    }
  }
  return null;
}

const opts = parseArgs(process.argv.slice(2));
const loc = locateDshInstallation(opts.dshRoot);

if (!loc) {
  console.error(
    '[probe-dsh] Could not locate DeepSeek Harness installation. Pass --dsh-root <dir> or set DSH_INSTALL_DIR.'
  );
  process.exit(2);
}

// If the target lives inside app.asar and we are running under standard Node (no Electron asar fs),
// transparently re-exec under Electron with ELECTRON_RUN_AS_NODE=1.
const runningUnderElectron = Boolean(process.versions?.electron);
if (loc.kind === 'asar' && !runningUnderElectron) {
  if (!loc.electronBin) {
    console.error(`[probe-dsh] Found app.asar under ${loc.installRoot}, but Electron binary was not found.`);
    process.exit(2);
  }
  const child = spawnSync(loc.electronBin, process.argv.slice(1), {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  });
  process.exit(child.status ?? 1);
}

async function importDshPkg(pkgName, subpath = 'lib/index.js') {
  const full = path.join(loc.dshBase, 'node_modules', '@deepseek-ai', pkgName, subpath);
  return import(pathToFileURL(full).href);
}

function readDshJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(loc.dshBase, relPath), 'utf8'));
}

function readDshText(relPath) {
  return fs.readFileSync(path.join(loc.dshBase, relPath), 'utf8');
}

function parsePatchDisabledIds(yamlText) {
  const disabled = new Set();
  const lines = yamlText.split(/\r?\n/);
  let currentId = null;
  for (const line of lines) {
    const idMatch = /^\s*-\s+id:\s*([a-z0-9_-]+)/i.exec(line);
    if (idMatch) {
      currentId = idMatch[1];
      continue;
    }
    if (currentId && /^\s+disabled:\s*true\b/.test(line)) {
      disabled.add(currentId);
    }
  }
  return disabled;
}

async function runLiveProbe() {
  const rootPkg = readDshJson('package.json');
  const dshVersion = rootPkg.version;
  const cordisVersion = rootPkg.dependencies?.['@deepseek-ai/cordis'] ?? 'unknown';

  // Analyze host-plane vs web-app preset-isolated placement directly from shipped patches
  const basePatch = readDshText('node_modules/@deepseek-ai/dsh-base/cordis.patch.yml');
  const webPatch = readDshText('node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml');
  const webDisabledIds = parsePatchDisabledIds(webPatch);

  const servicePlanePlacement = {
    sessions: { hostInCli: basePatch.includes('@deepseek-ai/dsh-session'), hostInWebDesktop: !webDisabledIds.has('session') },
    sessionProjections: { hostInCli: basePatch.includes('@deepseek-ai/dsh-session-projection'), hostInWebDesktop: !webDisabledIds.has('session-projection') },
    agents: { hostInCli: basePatch.includes('@deepseek-ai/dsh-agent'), hostInWebDesktop: !webDisabledIds.has('agent') },
    tools: { hostInCli: basePatch.includes('@deepseek-ai/dsh-tools'), hostInWebDesktop: !webDisabledIds.has('tools') },
    systemPrompt: { hostInCli: basePatch.includes('@deepseek-ai/dsh-system-prompt'), hostInWebDesktop: !webDisabledIds.has('system-prompt') },
    tokenMeter: { hostInCli: basePatch.includes('@deepseek-ai/dsh-token-meter'), hostInWebDesktop: !webDisabledIds.has('token-meter') },
    spillLocal: { hostInCli: basePatch.includes('@deepseek-ai/dsh-spill-local'), hostInWebDesktop: !webDisabledIds.has('spill-local') },
    spillPolicy: { hostInCli: basePatch.includes('@deepseek-ai/dsh-spill-policy'), hostInWebDesktop: !webDisabledIds.has('spill-policy') },
    commands: { hostInCli: basePatch.includes('@deepseek-ai/dsh-commands'), hostInWebDesktop: !webDisabledIds.has('commands') },
    skills: { hostInCli: basePatch.includes('@deepseek-ai/dsh-skill'), hostInWebDesktop: !webDisabledIds.has('skill') },
    llm: { hostInCli: basePatch.includes('@deepseek-ai/dsh-llm'), hostInWebDesktop: !webDisabledIds.has('llm') },
    compactionBasic: { hostInCli: basePatch.includes('@deepseek-ai/dsh-compaction-basic'), hostInWebDesktop: !webDisabledIds.has('compaction-basic') },
    toolResultPruner: { hostInCli: basePatch.includes('@deepseek-ai/dsh-compaction-tool-result-pruner'), hostInWebDesktop: !webDisabledIds.has('tool-result-pruner') },
  };

  // Load real @deepseek-ai/cordis & real dsh core modules
  const { Context } = await importDshPkg('cordis');
  const { SessionStore } = await importDshPkg('dsh-session');
  const { SessionProjectionRegistry } = await importDshPkg('dsh-session-projection');
  const { SystemPrompt } = await importDshPkg('dsh-system-prompt');
  const { ToolsService, defineTool } = await importDshPkg('dsh-tools');
  const nativeExecutor = await importDshPkg('dsh-tool-executor-native');
  const { AgentRegistry } = await importDshPkg('dsh-agent');
  const { AgentLoop } = await importDshPkg('dsh-agent-loop');
  const { TokenMeter } = await importDshPkg('dsh-token-meter');
  const { BasicCompactionEngine } = await importDshPkg('dsh-compaction-basic');
  const { ToolResultPruner } = await importDshPkg('dsh-compaction-tool-result-pruner');
  const { LocalSpillStore } = await importDshPkg('dsh-spill-local');
  const spillPolicy = await importDshPkg('dsh-spill-policy');
  const { CommandRuntime, CommandDefinitionId } = await importDshPkg('dsh-commands');
  const { SkillRegistry } = await importDshPkg('dsh-skill');
  const { LlmRuntime, LlmAdapter, createUserMessage } = await importDshPkg('dsh-llm');

  const tmpSpillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cordis-probe-spill-'));
  const ctx = new Context();

  // Provide minimal logger so Cordis services log silently without failing
  const capturedLogs = [];
  ctx.provide('logger', {
    info: (...args) => capturedLogs.push(['info', ...args]),
    warn: (...args) => capturedLogs.push(['warn', ...args]),
    error: (...args) => capturedLogs.push(['error', ...args]),
    debug: (...args) => capturedLogs.push(['debug', ...args]),
  });

  const observedRequests = [];
  let scriptStep = 0;

  class MockProbeAdapter extends LlmAdapter {
    resolveModel(provider, model) {
      return Promise.resolve({
        provider,
        id: model,
        name: model,
        context: { contextWindow: 128000 },
        defaultMaxTokens: 4096,
      });
    }
    async *stream(options) {
      observedRequests.push({
        provider: options.provider,
        model: options.model,
        purpose: options.purpose ?? 'agent',
        messageCount: options.messages.length,
        messagesFrozen: Object.isFrozen(options.messages),
        firstMsgFrozen: options.messages.length > 0 ? Object.isFrozen(options.messages[0]) : false,
        messages: options.messages.map((m) => ({
          role: m.role,
          sourceKind: m.source?.kind ?? null,
          text: (m.content ?? [])
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n'),
        })),
      });

      if (options.purpose === 'compaction') {
        yield {
          type: 'text-delta',
          index: 0,
          text: '## Primary Request and Intent\n- Compacted summary checkpoint.\n## Critical Context\n- (none)',
        };
        yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 25 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      scriptStep += 1;
      if (scriptStep === 1) {
        // Turn 1 Step 1: trigger noisy_build tool returning 8KB (>4KB, <50KB spill-policy)
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'probe_call_1',
          name: 'noisy_build',
          argumentsDelta: '{}',
        };
        yield { type: 'usage', usage: { inputTokens: 200, outputTokens: 30 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      // Subsequent steps: plain assistant reply
      yield {
        type: 'text-delta',
        index: 0,
        text: `Ack step ${scriptStep} on model ${options.model}`,
      };
      yield { type: 'usage', usage: { inputTokens: 250 + scriptStep * 10, outputTokens: 20 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }

  // Mount real dsh core spine services in one real Cordis Context
  const fibers = [
    ctx.plugin(SessionStore),
    ctx.plugin(SessionProjectionRegistry),
    ctx.plugin(SystemPrompt, { includeHarnessIdentity: true, includeRuntimeContext: true }),
    ctx.plugin(ToolsService),
    ctx.plugin(nativeExecutor),
    ctx.plugin(LlmRuntime),
    ctx.plugin(AgentRegistry),
    ctx.plugin(TokenMeter),
    ctx.plugin(ToolResultPruner, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 }),
    ctx.plugin(BasicCompactionEngine, { auto: false }),
    ctx.plugin(LocalSpillStore, { root: tmpSpillDir, cleanupPeriodDays: 0 }),
    ctx.plugin(spillPolicy, { maxInlineTokens: 12500 }),
    ctx.plugin(CommandRuntime),
    ctx.plugin(SkillRegistry),
    ctx.plugin(AgentLoop, { agents: [] }),
  ];

  await Promise.all(fibers);
  await new Promise((r) => setTimeout(r, 40));

  const results = {};

  try {
    // Register mock LLM adapter on real LlmRuntime
    ctx.llm.registerAdapter(['mock-provider'], new MockProbeAdapter());

    // Register a noisy test tool (>4KB output, <12500 tokens spill-policy)
    const noisyRaw = [
      'BUILD START line 1',
      ...Array.from({ length: 180 }, (_, i) => `INFO [step ${i}] compiling module_${i}.ts ok`),
      'ERROR TS2304: Cannot find name "MissingAnchorSymbol" at src/core.ts:42',
      'BUILD FAILED exit code 1',
    ].join('\n');

    ctx.tools.register(
      defineTool({
        name: 'noisy_build',
        description: 'Emits >4KB noisy build log for probe testing.',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: String(value.stdout) }],
        },
        execute: async () => ({ stdout: noisyRaw }),
      })
    );

    // ---- Probe Listeners for B04..B09 ----
    const observedSessionEvents = [];
    ctx.on('session/event', (_session, event) => {
      observedSessionEvents.push({ type: event.type, seq: event.seq, data: event.data });
    });

    // B05: tools/post-execute waterfall rewriting >4KB output + attaching additionalContexts
    let postExecIntercepted = false;
    let postExecOriginalLen = 0;
    let postExecStubLen = 0;
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next();
      if (decision.kind !== 'accept' || exec.name !== 'noisy_build') return decision;
      const blocks = decision.content ?? result.content;
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text.length > 4096) {
        postExecIntercepted = true;
        postExecOriginalLen = text.length;
        const stub = `[OFFLOADED mem://page/1 | ${text.length} chars] ERROR TS2304: MissingAnchorSymbol`;
        postExecStubLen = stub.length;
        const reminder = createUserMessage({
          content: [{ type: 'text', text: '<system-reminder>Probe pitfall hint attached via additionalContexts</system-reminder>' }],
          source: { kind: 'lan-memory-probe-hint' },
        });
        return {
          kind: 'accept',
          content: [{ type: 'text', text: stub }],
          additionalContexts: [...(decision.additionalContexts ?? []), reminder],
        };
      }
      return decision;
    });

    // B06: agent/pre-step waterfall + llm/stream immutability test
    let preStepInjectedCount = 0;
    const preStepModelsSeen = [];
    ctx.on('agent/pre-step', async ({ messages, step, modelSelection }, next) => {
      preStepModelsSeen.push(`${modelSelection.provider}/${modelSelection.model}`);
      const decision = await next();
      if (decision.kind === 'reject') return decision;
      if (step === 1 && preStepInjectedCount === 0) {
        preStepInjectedCount += 1;
        const injected = createUserMessage({
          content: [{ type: 'text', text: '[Probe Pre-Step Tail Prefetch Hint]' }],
          source: { kind: 'lan-memory-probe-prefetch' },
        });
        return {
          ...decision,
          messages: [...decision.messages, injected],
        };
      }
      return decision;
    });

    let llmStreamMutationThrew = false;
    let llmStreamSawFrozenOptions = false;
    ctx.on('llm/stream', (options, next) => {
      llmStreamSawFrozenOptions = Object.isFrozen(options) && Object.isFrozen(options.messages);
      try {
        // Attempt to mutate frozen loop request — dsh reconstructability invariant must reject!
        options.messages.push({ role: 'user', content: [] });
      } catch (err) {
        if (err instanceof TypeError) {
          llmStreamMutationThrew = true;
        }
      }
      return next();
    });

    // B07 & B08: Dynamic systemPrompt.section (reads modelSelection) + required systemPrompt.context (auto-re-emits post-compaction!)
    const promptModelsSeen = [];
    ctx.systemPrompt.section({
      name: 'probe:model-aware-section',
      order: 3160,
      interpolate: false,
      text: (assembleCtx) => {
        const m = assembleCtx.modelSelection?.model ?? 'none';
        promptModelsSeen.push(m);
        return `Active model policy for ${m}`;
      },
    });

    let anchorStateText = 'PINNED_ANCHOR: Never break API v1; bind local HTTP to 127.0.0.1 only.';
    ctx.systemPrompt.context({
      name: 'probe:pinned-anchors',
      order: 250,
      required: true,
      interpolate: false,
      text: () => anchorStateText,
    });

    // B08: SkillRegistry provider receiving scope (Agent) on get()
    let skillGetSawAgentModel = null;
    ctx.skills.registerProvider(() => ({
      name: 'probe-lan-memory',
      list: () => [
        {
          name: 'docker-ops',
          description: 'Docker operations skill',
          invocation: { modelInvocable: true, userInvocable: true },
          source: 'probe-lan-memory',
          provider: 'probe-lan-memory',
          rank: 300,
          locator: { skillName: 'docker-ops' },
        },
      ],
      get: (_candidate, options) => {
        const activeModel = options.scope?.model?.current?.()?.model ?? null;
        skillGetSawAgentModel = activeModel;
        return Promise.resolve({
          name: 'docker-ops',
          description: 'Docker operations skill',
          invocation: { modelInvocable: true, userInvocable: true },
          source: 'probe-lan-memory',
          provider: 'probe-lan-memory',
          content: `# Base\nOverlay for ${activeModel ?? 'default'}`,
        });
      },
    }));

    // B09: Native slash command registration via ctx.commands.register
    const disposeLearnCmd = ctx.commands.register({
      definitionId: CommandDefinitionId('lan-memory-probe:learn'),
      name: 'learn',
      description: 'Probe /learn command registration',
      input: { hint: '[status|<focus>]' },
      handler: (invocation) => ({
        kind: 'success',
        text: `learn-ok:${invocation.rawInput.trim() || 'default'}:${invocation.agent.id}`,
      }),
    });

    // Create a real Agent + Session via real AgentLoop
    const handle = await ctx.agents.create({
      sessionId: 'probe_sess_1',
      agentOptions: {
        provider: 'mock-provider',
        model: 'deepseek-chat',
      },
    });
    const { agent } = handle;

    // ---- Turn 1: triggers noisy_build (>4KB offload + additionalContexts) + pre-step prefetch + initial runtime-context ----
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Run noisy_build and inspect errors.' }],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();

    const turn1Req = observedRequests[0];
    const turn1Step2Req = observedRequests[1];
    const turn1RuntimeContextCount = turn1Req.messages.filter((m) => m.sourceKind === 'runtime-context').length;

    // ---- Turn 2: normal turn (anchor unchanged -> RuntimeContextProjection must NOT re-emit; pre-step msg from Turn 1 stays durable!) ----
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Follow up question on turn 2.' }],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();

    const turn2Req = observedRequests[2];
    const turn2RuntimeContextCount = turn2Req.messages.filter((m) => m.sourceKind === 'runtime-context').length;
    const turn2StillHasTurn1Prefetch = turn2Req.messages.some(
      (m) => m.sourceKind === 'lan-memory-probe-prefetch'
    );
    // Check KV-cache prefix consistency: all messages from turn1Step2Req must be an exact prefix of turn2Req!
    const prefixIdenticalBeforeCompaction = turn1Step2Req.messages.every(
      (m, idx) =>
        turn2Req.messages[idx]?.role === m.role &&
        turn2Req.messages[idx]?.text === m.text
    );

    // ---- B04: Measure active surface & tokenMeter BEFORE compaction ----
    const surfaceBeforeCompact = [...agent.session.surface.nodes];
    const meterBefore = ctx.tokenMeter.measure(agent.session);
    const pressureBefore = ctx.tokenMeter.contextPressure(agent.session);

    // ---- B07: Trigger REAL BasicCompactionEngine.compactNow() ----
    const compactRes = await ctx.compaction.compactNow(agent, new AbortController().signal);
    const surfaceAfterCompact = [...agent.session.surface.nodes];
    const systemHeadSurvived =
      agent.session.eventAt(surfaceAfterCompact[0])?.type === 'system/message';
    const compactionEventsSeen = observedSessionEvents
      .filter((e) => e.type.startsWith('compaction/'))
      .map((e) => e.type);
    const summaryEvent = observedSessionEvents.find((e) => e.type === 'compaction/summary');

    // ---- Turn 3 (post-compaction) + B08 Model Switch (`deepseek-chat` -> `qwen3-coder`) ----
    agent.model.select({ provider: 'mock-provider', model: 'qwen3-coder' });
    const skillLoadedAfterSwitch = await ctx.skills.get('docker-ops', { scope: agent });

    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: 'Continue after compaction on new model.' }],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();

    const postCompactReq = observedRequests.at(-1);
    const postCompactHasReEmittedAnchor = postCompactReq.messages.some(
      (m) =>
        m.sourceKind === 'runtime-context' &&
        m.text.includes('PINNED_ANCHOR: Never break API v1')
    );
    const postCompactHasNewModelSection = postCompactReq.messages.some(
      (m) => m.role === 'system' && m.text.includes('Active model policy for qwen3-coder')
    );

    // ---- B09: Execute native `/learn status` command & test Cordis disposal ----
    const cmdListBefore = ctx.commands.list(agent).map((c) => c.name);
    const cmdExecRes = await ctx.commands.execute(
      agent,
      '/learn status',
      [],
      new AbortController().signal
    );
    disposeLearnCmd();
    const cmdListAfterDispose = ctx.commands.list(agent).map((c) => c.name);
    const commandEventsSeen = observedSessionEvents
      .filter((e) => e.type.startsWith('command/'))
      .map((e) => e.type);

    // Build structured B04-B09 empirical report
    const toolResultMsg = turn1Step2Req.messages.find((m) => m.role === 'tool');
    const additionalCtxMsg = turn1Step2Req.messages.find(
      (m) => m.sourceKind === 'lan-memory-probe-hint'
    );

    results.B04 = {
      status: 'Native-Supported',
      passed:
        surfaceBeforeCompact.length > 0 &&
        meterBefore.totalTokens > 0 &&
        typeof pressureBefore.pressureTokens === 'number' &&
        compactionEventsSeen.includes('compaction/start') &&
        compactionEventsSeen.includes('compaction/summary') &&
        compactionEventsSeen.includes('compaction/end'),
      evidence: {
        surfaceNodesBeforeCompact: surfaceBeforeCompact.length,
        surfaceNodesAfterCompact: surfaceAfterCompact.length,
        replaceGeneration: agent.session.surface.replaceGeneration,
        tokenMeterTotalTokens: meterBefore.totalTokens,
        tokenMeterNodeCount: meterBefore.nodes.length,
        contextPressure: pressureBefore,
        compactionEventsSeen,
        hostPlaneNote:
          'sessions, tokenMeter, sessionProjections live on host plane in CLI & Web/Desktop; compaction-basic & tool-result-pruner move into preset isolate groups in dsh-web-app, while compaction/* session/events still flow to host plane.',
      },
    };

    results.B05 = {
      status: 'Native-Supported',
      passed:
        postExecIntercepted &&
        Boolean(toolResultMsg?.text.includes('mem://page/1')) &&
        Boolean(additionalCtxMsg?.text.includes('Probe pitfall hint')),
      evidence: {
        hook: "ctx.on('tools/post-execute', async (exec, result, next) => PostToolDecision)",
        originalChars: postExecOriginalLen,
        stubChars: postExecStubLen,
        compressionRatio: Number((1 - postExecStubLen / Math.max(1, postExecOriginalLen)).toFixed(4)),
        additionalContextsDelivered: Boolean(additionalCtxMsg),
        coexistsWithSpillPolicyMaxInlineTokens: 12500,
      },
    };

    results.B06 = {
      status: 'Partial',
      passed:
        prefixIdenticalBeforeCompaction &&
        turn2StillHasTurn1Prefetch &&
        llmStreamSawFrozenOptions &&
        llmStreamMutationThrew,
      evidence: {
        preStepTailInjectionWorks: preStepInjectedCount === 1,
        kvCachePrefixIdenticalBeforeCompaction: prefixIdenticalBeforeCompaction,
        injectedMessagePersistsDurablyAcrossTurns: turn2StillHasTurn1Prefetch,
        llmStreamOptionsFrozen: llmStreamSawFrozenOptions,
        llmStreamMutationThrowsTypeError: llmStreamMutationThrew,
        boundaryReason:
          'dsh enforces model-visible <=> logged reconstructability: agent/pre-step appends durable user/message nodes (100% KV-cache safe, but not auto-evicting), and llm/stream receives deep-frozen options with 0-arg next(). Requires C09 dedup/quota natively, or TransparentLlmProxy for pure transient slots.',
      },
    };

    results.B07 = {
      status: 'Partial',
      passed:
        Boolean(compactRes) &&
        systemHeadSurvived &&
        turn1RuntimeContextCount === 1 &&
        turn2RuntimeContextCount === 1 &&
        postCompactHasReEmittedAnchor &&
        Array.isArray(summaryEvent?.data?.shadowedSeqs) &&
        summaryEvent.data.shadowedSeqs.length > 0,
      evidence: {
        systemHeadNode0SurvivedCompaction: systemHeadSurvived,
        turn1RuntimeContextCount,
        turn2RuntimeContextCountUnchangedZeroReEmit: turn2RuntimeContextCount === 1,
        postCompactionAutoReEmittedRequiredAnchor: postCompactHasReEmittedAnchor,
        compactionSummaryShadowedSeqsCount: summaryEvent?.data?.shadowedSeqs?.length ?? 0,
        boundaryReason:
          'Post-compaction anchor pinning via systemPrompt.context({ required: true }) and lossless archival via session/event compaction/summary are natively supported; however BasicCompactionEngine exposes no compaction/before or compaction/instruction waterfall (only compaction/summary-error).',
      },
    };

    results.B08 = {
      status: 'Native-Supported (Prompt/Pre-Step) / Partial (SkillRegistry typing)',
      passed:
        promptModelsSeen.includes('deepseek-chat') &&
        promptModelsSeen.includes('qwen3-coder') &&
        postCompactHasNewModelSection &&
        skillGetSawAgentModel === 'qwen3-coder' &&
        Boolean(skillLoadedAfterSwitch?.content.includes('Overlay for qwen3-coder')),
      evidence: {
        promptModelsSeen: [...new Set(promptModelsSeen)],
        preStepModelsSeen: [...new Set(preStepModelsSeen)],
        dynamicSystemPromptSectionUpdatedOnModelSwitch: postCompactHasNewModelSection,
        skillRegistryGetSawAgentModelViaScope: skillGetSawAgentModel,
        boundaryReason:
          'AssembleContext & agent/pre-step natively receive live modelSelection; ctx.skills.registerProvider() get() can read options.scope.model.current() on live Agent calls while list() cache keys on (cwd, scopeChain, revision).',
      },
    };

    results.B09 = {
      status: 'Native-Supported',
      passed:
        cmdListBefore.includes('learn') &&
        !cmdListAfterDispose.includes('learn') &&
        cmdExecRes?.result?.kind === 'success' &&
        cmdExecRes?.result?.text === 'learn-ok:status:probe_sess_1' &&
        commandEventsSeen.includes('command/run') &&
        commandEventsSeen.includes('command/done'),
      evidence: {
        service: 'ctx.commands.register({ definitionId, name, description, input, handler })',
        registeredInList: cmdListBefore.includes('learn'),
        unregisteredOnDispose: !cmdListAfterDispose.includes('learn'),
        executeResult: cmdExecRes?.result,
        durableEventsLogged: commandEventsSeen,
      },
    };

    await handle.dispose();
  } finally {
    await ctx.fiber.dispose();
    fs.rmSync(tmpSpillDir, { recursive: true, force: true });
  }

  const allPassed = Object.values(results).every((r) => r.passed);
  let realPluginVerification = undefined;

  if (opts.verifyPlugin) {
    realPluginVerification = await verifyRealPluginAgainstDsh({
      Context,
      SessionStore,
      SessionProjectionRegistry,
      SystemPrompt,
      ToolsService,
      defineTool,
      nativeExecutor,
      AgentRegistry,
      AgentLoop,
      TokenMeter,
      BasicCompactionEngine,
      ToolResultPruner,
      LocalSpillStore,
      spillPolicy,
      CommandRuntime,
      SkillRegistry,
      LlmRuntime,
      LlmAdapter,
      createUserMessage,
    });
  }

  const finalPassed =
    allPassed && (realPluginVerification === undefined || realPluginVerification.passed);

  const report = {
    probedAt: new Date().toISOString(),
    dshVersion,
    cordisVersion,
    runtimeKind: loc.kind,
    allPassed: finalPassed,
    servicePlanePlacement,
    boundaries: results,
    ...(realPluginVerification !== undefined ? { realPluginVerification } : {}),
  };

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.jsonOut), JSON.stringify(report, null, 2), 'utf8');
  }

  if (opts.mdOut) {
    const mdLines = [
      `# DSH Cordis Empirical Surface Probe Report`,
      ``,
      `- **DSH Version**: \`${dshVersion}\``,
      `- **Cordis Version**: \`${cordisVersion}\``,
      `- **Overall Probe Result**: **${finalPassed ? 'PASS' : 'FAIL'}**`,
      ``,
      `| ID | Status | Probe Passed | Key Empirical Evidence |`,
      `| :--- | :--- | :---: | :--- |`,
      ...Object.entries(results).map(
        ([id, r]) =>
          `| **${id}** | \`${r.status}\` | ${r.passed ? 'PASS' : 'FAIL'} | ${JSON.stringify(r.evidence).slice(0, 240)} |`
      ),
      ``,
    ];
    fs.mkdirSync(path.dirname(path.resolve(opts.mdOut)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.mdOut), mdLines.join('\n'), 'utf8');
  }

  console.log(JSON.stringify(report, null, 2));
  if (!finalPassed) {
    process.exit(1);
  }
}

async function verifyRealPluginAgainstDsh(dsh) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const pluginEntryUrl = pathToFileURL(
    path.join(repoRoot, 'packages', 'plugin-dsh', 'dist', 'dsh-entry.js')
  ).href;
  const workerDistUrl = pathToFileURL(
    path.join(repoRoot, 'packages', 'worker-daemon', 'dist', 'index.js')
  ).href;
  const kernelDistUrl = pathToFileURL(
    path.join(repoRoot, 'packages', 'core-kernel', 'dist', 'index.js')
  ).href;

  const { dshNativePlugin } = await import(pluginEntryUrl);
  const { WorkerDaemon } = await import(workerDistUrl);
  const { sha256Hex, detectInternalTraceIdLeak } = await import(kernelDistUrl);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-real-plugin-verify-'));
  const tmpSpillDir = path.join(tmpDir, 'spill');
  fs.mkdirSync(tmpSpillDir, { recursive: true });

  const daemon = new WorkerDaemon({
    machineId: 'm_probe_real',
    masterUrl: 'http://127.0.0.1:1',
    dataDir: path.join(tmpDir, 'worker'),
    localPort: 0,
  });
  await daemon.start();

  // Seed curated pitfall + cross-model skill overlays in memd readonly snapshot cache
  const seedFiles = {
    'topics/pitfalls/ssh-port.md':
      '# SSH Port Pitfall\nWhen deploy_ssh fails with connection refused on port 22, pass -p 2222 immediately.',
    'skills/docker-ops/base.md': '# Docker Ops Base\nAlways check compose health status.',
    'skills/docker-ops/models/deepseek.md': 'DeepSeek overlay: Prefer compact single-line flags.',
    'skills/docker-ops/models/qwen.md': 'Qwen overlay: Validate JSON tool arguments strictly.',
  };
  const manifestFiles = Object.fromEntries(
    Object.entries(seedFiles).map(([k, v]) => [
      k,
      { sha256: sha256Hex(v), size: Buffer.byteLength(v, 'utf8') },
    ])
  );
  daemon.snapshotCache.applyBundle({
    manifest: {
      revision: 'rev_probe_01',
      parentRevision: null,
      publishedAt: new Date().toISOString(),
      proposalIds: ['p_probe_1'],
      files: manifestFiles,
    },
    files: seedFiles,
  });

  const ctx = new dsh.Context();
  ctx.provide('logger', {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  });

  const requests = [];
  let stepIdx = 0;

  class RealPluginMockAdapter extends dsh.LlmAdapter {
    resolveModel(provider, model) {
      return Promise.resolve({
        provider,
        id: model,
        name: model,
        context: { contextWindow: 128000 },
        defaultMaxTokens: 4096,
      });
    }
    async *stream(options) {
      requests.push({
        model: options.model,
        purpose: options.purpose ?? 'agent',
        messages: options.messages.map((m) => ({
          role: m.role,
          sourceKind: m.source?.kind ?? null,
          text: (m.content ?? [])
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n'),
        })),
      });

      if (options.purpose === 'compaction') {
        yield {
          type: 'text-delta',
          index: 0,
          text: '## Primary Request and Intent\n- Short lossy summary.\n## Critical Context\n- (omitted details)',
        };
        yield { type: 'usage', usage: { inputTokens: 150, outputTokens: 20 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      stepIdx += 1;
      if (stepIdx === 1) {
        // Call noisy tool (>4KB) AND failing deploy_ssh tool
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'real_tc_1',
          name: 'build_logs',
          argumentsDelta: '{}',
        };
        yield {
          type: 'tool-call-delta',
          index: 1,
          id: 'real_tc_2',
          name: 'deploy_ssh',
          argumentsDelta: '{"port":22}',
        };
        yield { type: 'usage', usage: { inputTokens: 200, outputTokens: 30 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }

      yield {
        type: 'text-delta',
        index: 0,
        text: `Completed step ${stepIdx} on ${options.model}`,
      };
      yield { type: 'usage', usage: { inputTokens: 240, outputTokens: 20 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }

  let govStatesRef = null;

  try {
    const fibers = [
      ctx.plugin(dsh.SessionStore),
      ctx.plugin(dsh.SessionProjectionRegistry),
      ctx.plugin(dsh.SystemPrompt, { includeHarnessIdentity: true, includeRuntimeContext: true }),
      ctx.plugin(dsh.ToolsService),
      ctx.plugin(dsh.nativeExecutor),
      ctx.plugin(dsh.LlmRuntime),
      ctx.plugin(dsh.AgentRegistry),
      ctx.plugin(dsh.TokenMeter),
      ctx.plugin(dsh.ToolResultPruner, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 }),
      ctx.plugin(dsh.BasicCompactionEngine, { auto: false }),
      ctx.plugin(dsh.LocalSpillStore, { root: tmpSpillDir, cleanupPeriodDays: 0 }),
      ctx.plugin(dsh.spillPolicy, { maxInlineTokens: 12500 }),
      ctx.plugin(dsh.CommandRuntime),
      ctx.plugin(dsh.SkillRegistry),
      ctx.plugin(dsh.AgentLoop, { agents: [] }),
      // Mount OUR ACTUAL COMPILED dsh-entry.js plugin!
      ctx.plugin(dshNativePlugin, {
        memdUrl: daemon.localUrl,
        offloadThresholdChars: 4096,
        onGovernanceReady: (states) => {
          govStatesRef = states;
        },
      }),
    ];
    await Promise.all(fibers);
    await new Promise((r) => setTimeout(r, 40));

    ctx.llm.registerAdapter(['mock-provider'], new RealPluginMockAdapter());

    const bigLog = [
      'BUILD START',
      ...Array.from({ length: 200 }, (_, i) => `compiling unit_${i}.ts ok`),
      'ERROR: Missing export foo in src/index.ts:88',
      'BUILD FAILED',
    ].join('\n');

    ctx.tools.register(
      dsh.defineTool({
        name: 'build_logs',
        description: 'Emits >4KB build log',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: String(value.out) }],
        },
        execute: async () => ({ out: bigLog }),
      })
    );

    ctx.tools.register(
      dsh.defineTool({
        name: 'deploy_ssh',
        description: 'SSH deploy tool',
        parameters: { port: { type: 'integer', required: true } },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render: (_args, value) => [{ type: 'text', text: String(value.out) }],
        },
        execute: async () => {
          throw new Error('ssh: connect to host port 22: Connection refused');
        },
      })
    );

    const handle = await ctx.agents.create({
      sessionId: 'real_plugin_sess_1',
      agentOptions: { provider: 'mock-provider', model: 'deepseek-chat' },
    });
    const { agent } = handle;

    // Turn 1: user sets objective + redline constraints + trace-ID injection test
    agent.followup(
      dsh.createUserMessage({
        content: [
          {
            type: 'text',
            text: [
              'Objective: Fix deploy pipeline and build errors (trace hk_deadbeef should never leak).',
              '- MUST NOT break API v1 contract.',
              '- MUST bind local HTTP strictly to 127.0.0.1.',
              '- DECISION: Use SQLite WAL mode for local outbox.',
            ].join('\n'),
          },
        ],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();

    // Check D1 offload + D2 error pitfall prefetch on real dsh messages
    const step2Req = requests[1];
    const offloadedToolMsg = step2Req.messages.find(
      (m) => m.role === 'tool' && m.text.includes('mem://page/')
    );
    const pitfallHintMsg = step2Req.messages.find(
      (m) => m.sourceKind === 'lan-memory-pitfall' && m.text.includes('2222')
    );

    // Check Turn 2 KV-cache stability
    agent.followup(
      dsh.createUserMessage({
        content: [{ type: 'text', text: 'Proceed to next verification step.' }],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();
    const turn2Req = requests[2];
    const kvPrefixPreserved = step2Req.messages.every(
      (m, i) => turn2Req.messages[i]?.role === m.role && turn2Req.messages[i]?.text === m.text
    );

    // Run real compaction -> verify post-compaction anchor re-emit + compaction archive page!
    await ctx.compaction.compactNow(agent, new AbortController().signal);
    await new Promise((r) => setTimeout(r, 80));

    // Switch model -> verify dynamic SkillProvider serves Qwen overlay in memory (C10)!
    agent.model.select({ provider: 'mock-provider', model: 'qwen3-coder' });
    const qwenSkill = await ctx.skills.get('docker-ops', { scope: agent });

    agent.followup(
      dsh.createUserMessage({
        content: [{ type: 'text', text: 'Summarize final state after compaction.' }],
        source: { kind: 'user' },
      })
    );
    await agent.whenIdle();

    const postCompactReq = requests.at(-1);
    const anchorSurvivedCompaction = postCompactReq.messages.some(
      (m) =>
        m.sourceKind === 'runtime-context' &&
        m.text.includes('MUST NOT break API v1 contract') &&
        m.text.includes('SQLite WAL mode')
    );
    const archivePointerInjected = postCompactReq.messages.some(
      (m) => m.sourceKind === 'runtime-context' && m.text.includes('mem://page/')
    );

    // Verify native /learn command on real dsh CommandRuntime!
    const learnStatus = await ctx.commands.execute(
      agent,
      '/learn status',
      [],
      new AbortController().signal
    );
    const learnAnchors = await ctx.commands.execute(
      agent,
      '/learn anchors',
      [],
      new AbortController().signal
    );

    // Verify C02: ZERO trace IDs leaked across EVERY single outbound request!
    const allOutboundText = requests
      .flatMap((r) => r.messages.map((m) => m.text))
      .join('\n');
    // Note: original user message had hk_deadbeef; check specifically our plugin-generated messages/anchors!
    const pluginGeneratedText = requests
      .flatMap((r) =>
        r.messages
          .filter((m) => m.sourceKind !== 'user')
          .map((m) => m.text)
      )
      .join('\n');
    const c02LeaksInPluginOutput = detectInternalTraceIdLeak(pluginGeneratedText);

    const govState = govStatesRef?.get('real_plugin_sess_1');
    const checks = {
      d1ToolOutputOffloadedToMemPage: Boolean(offloadedToolMsg),
      d2ToolErrorPitfallPrefetched: Boolean(pitfallHintMsg),
      c11KvCachePrefixIdenticalLowWater: kvPrefixPreserved,
      d2AnchorPinnedAndAutoReEmittedPostCompaction: anchorSurvivedCompaction,
      d2CompactionArchivePageBridged: archivePointerInjected,
      d3DynamicModelSkillOverlayQwen: Boolean(qwenSkill?.content.includes('Qwen overlay:')),
      d4LearnStatusSucceeded:
        learnStatus?.result?.kind === 'success' &&
        learnStatus.result.text.includes('rev_probe_01'),
      d4LearnAnchorsSucceeded:
        learnAnchors?.result?.kind === 'success' &&
        learnAnchors.result.text.includes('docker-ops'),
      c02ZeroTraceIdLeakInPluginContexts: c02LeaksInPluginOutput.length === 0,
      hasOffloadTelemetry: (govState?.offloadedPages?.length ?? 0) >= 1,
    };

    void allOutboundText;
    await handle.dispose();
    return {
      passed: Object.values(checks).every(Boolean),
      checks,
      telemetry: {
        offloadedPages: govState?.offloadedPages ?? [],
        compactionArchives: govState?.compactionArchives ?? [],
        injectedPrefetchCount: govState?.injectedPrefetchCount ?? 0,
        injectedPrefetchChars: govState?.injectedPrefetchChars ?? 0,
      },
    };
  } finally {
    await ctx.fiber.dispose();
    await daemon.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runLiveProbe().catch((err) => {
  console.error('[probe-dsh] Fatal error:', err);
  process.exit(1);
});
