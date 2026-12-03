import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);

// Topological package build order (protocol -> core-kernel -> consumers)
const PACKAGES_TOPO = [
  'protocol',
  'core-kernel',
  'master',
  'worker-daemon',
  'plugin-dsh',
  'plugin-antigravity',
  'plugin-sleep-distiller',
];

const QUICK_SUITES = [
  'tests/kernel-and-constraints.test.ts',
  'tests/context-and-adapters.test.ts',
  'tests/fixtures-data-driven.test.ts',
];

const DEFAULT_HISTORY_LIMIT = 20;

function printHelp() {
  console.log(`LAN Memory Unified Test Runner

Usage:
  node scripts/test/run-suite.mjs [--tier <quick|all|typecheck|build|live>] [-- <live options>]

Tiers:
  quick      L0 fast check: tsc --noEmit (all 7 pkgs) + core/fixture Vitest suites
  all        L1 release gate: typecheck -> tsc build -> nas/worker bundles -> all Vitest -> sandbox smoke
  typecheck  Run tsc --noEmit across all 7 workspace packages
  build      Run tsc -b / topological build across all 7 workspace packages
  live       Run L2 live smoke (forwards extra flags to scripts/test/smoke-live.mjs)

Environment:
  TEST_REPORT_HISTORY_LIMIT  Max report runs kept in test-reports/history/ (default: ${DEFAULT_HISTORY_LIMIT})
`);
}

function parseArgs(argv) {
  const opts = {
    tier: 'all',
    tierExplicit: false,
    passthrough: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      opts.passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (a === '--tier') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        console.error('[run-suite] Missing value for --tier');
        process.exit(2);
      }
      opts.tier = next;
      opts.tierExplicit = true;
      i += 1;
    } else if (a.startsWith('--tier=')) {
      const val = a.slice('--tier='.length);
      if (!val) {
        console.error('[run-suite] Missing value for --tier');
        process.exit(2);
      }
      opts.tier = val;
      opts.tierExplicit = true;
    } else if (a === '-h' || a === '--help') {
      if (opts.tierExplicit && opts.tier === 'live') {
        opts.passthrough.push(a);
      } else {
        printHelp();
        process.exit(0);
      }
    } else {
      opts.passthrough.push(a);
    }
  }
  return opts;
}

const VITEST_BLOCKED_EXACT_ENV = new Set([
  'PUBLISH_AUTO_MODE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
]);

const VITEST_BLOCKED_PREFIXES = [
  'TEACHER_',
  'MASTER_',
  'MEMD_',
  'SLEEP_',
  'DAILY_MAX_TEACHER_',
];

function buildCleanVitestEnv(extraEnv = undefined) {
  const clean = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    const upper = key.toUpperCase();
    if (
      VITEST_BLOCKED_EXACT_ENV.has(upper) ||
      VITEST_BLOCKED_PREFIXES.some((p) => upper.startsWith(p))
    ) {
      continue;
    }
    clean[key] = val;
  }
  clean.NO_PROXY = '127.0.0.1,localhost';
  clean.no_proxy = '127.0.0.1,localhost';
  if (extraEnv) {
    for (const [key, val] of Object.entries(extraEnv)) {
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
  }
  return clean;
}

function extractUserJsonOut(passthrough) {
  const cleaned = [];
  let userJsonOut = '';
  for (let i = 0; i < passthrough.length; i++) {
    const a = passthrough[i];
    if (a === '--json-out') {
      const next = passthrough[i + 1];
      if (!next || next.startsWith('-')) {
        console.error('[run-suite] Missing value for --json-out');
        process.exit(2);
      }
      userJsonOut = next;
      i += 1;
    } else if (a.startsWith('--json-out=')) {
      const val = a.slice('--json-out='.length);
      if (!val) {
        console.error('[run-suite] Missing value for --json-out');
        process.exit(2);
      }
      userJsonOut = val;
    } else {
      cleaned.push(a);
    }
  }
  return { cleaned, userJsonOut };
}

function stripAnsi(str) {
  return String(str ?? '').replace(/\u001b\[[0-9;]*m/g, '');
}

function cleanFailureMessage(msg, maxLen = 1500) {
  const cleaned = stripAnsi(msg).replace(/\r\n/g, '\n').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen)}\n... [truncated ${cleaned.length - maxLen} chars]`;
}

function makeCodeFence(text) {
  let maxRun = 2;
  for (const m of String(text ?? '').matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return '`'.repeat(maxRun + 1);
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function resolveHistoryLimit() {
  const raw = process.env.TEST_REPORT_HISTORY_LIMIT;
  if (raw === undefined || raw.trim() === '') return DEFAULT_HISTORY_LIMIT;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return DEFAULT_HISTORY_LIMIT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_HISTORY_LIMIT;
  return parsed;
}

function pruneHistoryDir(historyDir, maxRuns) {
  if (!fs.existsSync(historyDir)) return 0;
  const entries = fs.readdirSync(historyDir);
  const groups = new Map();
  const pattern = /^(report-\d{8}-\d{6}(?:-\d{3})?)\.(json|md)$/;
  for (const name of entries) {
    const m = pattern.exec(name);
    if (!m) continue;
    const base = m[1];
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(name);
  }
  const sortedBases = [...groups.keys()].sort().reverse();
  let removedRuns = 0;
  for (const base of sortedBases.slice(maxRuns)) {
    for (const file of groups.get(base) ?? []) {
      try {
        fs.unlinkSync(path.join(historyDir, file));
      } catch {
        // ignore transient cleanup failure
      }
    }
    removedRuns += 1;
  }
  return removedRuns;
}

function sanitizeArgsForLog(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--admin-token') {
      out.push(a);
      if (i + 1 < args.length) {
        out.push('[REDACTED]');
        i += 1;
      }
    } else if (a.startsWith('--admin-token=')) {
      out.push('--admin-token=[REDACTED]');
    } else {
      out.push(a);
    }
  }
  return out;
}

function runNode(args, label, extraEnv = undefined) {
  const t0 = Date.now();
  console.log(`\n>>> [${label}] node ${sanitizeArgsForLog(args).join(' ')}`);
  const res = spawnSync(process.execPath, args, {
    cwd: ROOT_DIR,
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    stdio: 'inherit',
    encoding: 'utf8',
  });
  const durationMs = Date.now() - t0;
  const ok = res.status === 0;
  return {
    stage: label,
    status: ok ? 'PASS' : 'FAIL',
    exitCode: res.status ?? 1,
    durationMs,
    error: ok
      ? undefined
      : res.signal
        ? `terminated by signal ${res.signal}`
        : `exited with code ${res.status ?? 1}`,
  };
}

function runTypecheckAll() {
  const t0 = Date.now();
  const tscBin = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  console.log('\n>>> [typecheck] Checking all 7 packages in topological order...');
  let emittedMissingDecls = 0;
  for (const pkg of PACKAGES_TOPO) {
    const tsconfig = path.join(ROOT_DIR, 'packages', pkg, 'tsconfig.json');
    const declEntry = path.join(ROOT_DIR, 'packages', pkg, 'dist', 'index.d.ts');
    // On a clean checkout (no dist/ yet), emit .d.ts in topological order so downstream
    // workspace packages can resolve `@lan-memory/*` type declarations during typecheck.
    const needsDecls = !fs.existsSync(declEntry);
    const args = needsDecls
      ? [tscBin, '-p', tsconfig, '--emitDeclarationOnly']
      : [tscBin, '-p', tsconfig, '--noEmit'];
    if (needsDecls) emittedMissingDecls += 1;
    const res = spawnSync(process.execPath, args, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      return {
        stage: 'typecheck',
        status: 'FAIL',
        exitCode: res.status ?? 1,
        durationMs: Date.now() - t0,
        error: `tsc ${needsDecls ? '--emitDeclarationOnly' : '--noEmit'} failed in packages/${pkg}`,
      };
    }
  }
  return {
    stage: 'typecheck',
    status: 'PASS',
    exitCode: 0,
    durationMs: Date.now() - t0,
    detail:
      emittedMissingDecls > 0
        ? `7 packages verified (bootstrapped ${emittedMissingDecls} missing .d.ts)`
        : '7 packages verified',
  };
}

function runBuildAll() {
  const t0 = Date.now();
  const tscBin = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  console.log('\n>>> [build] Compiling all 7 packages in topological order...');
  for (const pkg of PACKAGES_TOPO) {
    const tsconfig = path.join(ROOT_DIR, 'packages', pkg, 'tsconfig.json');
    const res = spawnSync(process.execPath, [tscBin, '-p', tsconfig], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      return {
        stage: 'build',
        status: 'FAIL',
        exitCode: res.status ?? 1,
        durationMs: Date.now() - t0,
        error: `tsc build failed in packages/${pkg}`,
      };
    }
  }
  return {
    stage: 'build',
    status: 'PASS',
    exitCode: 0,
    durationMs: Date.now() - t0,
    detail: '7 packages built',
  };
}

function spawnNodeStreaming(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let stdoutTail = '';
    let stderrTail = '';
    const maxTail = 24576;
    const appendTail = (buf, chunk) => {
      const next = buf + chunk.toString('utf8');
      return next.length > maxTail ? next.slice(-maxTail) : next;
    };
    child.stdout?.on('data', (chunk) => {
      process.stdout.write(chunk);
      stdoutTail = appendTail(stdoutTail, chunk);
    });
    child.stderr?.on('data', (chunk) => {
      process.stderr.write(chunk);
      stderrTail = appendTail(stderrTail, chunk);
    });
    child.once('error', (err) => {
      resolve({
        status: 1,
        signal: null,
        stdoutTail,
        stderrTail: `${stderrTail}\n${err.message}`,
      });
    });
    child.once('close', (status, signal) => {
      resolve({ status, signal, stdoutTail, stderrTail });
    });
  });
}

function extractSuiteStderrHint(relName, stderrTail, stdoutTail) {
  const combined = stripAnsi(stderrTail || stdoutTail).replace(/\r\n/g, '\n');
  if (!combined.trim()) return '';
  const escaped = relName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const failHeaderMatch = new RegExp(`^\\s*FAIL\\s+${escaped}\\b`, 'm').exec(combined);
  const anchorIdx = failHeaderMatch ? failHeaderMatch.index : combined.indexOf(relName);
  if (anchorIdx >= 0) {
    const lineStart = combined.lastIndexOf('\n', anchorIdx) + 1;
    let snippet = combined.slice(lineStart, lineStart + 1400);
    const sepIdx = snippet.search(/\n⎯{4,}/);
    if (sepIdx > 0) snippet = snippet.slice(0, sepIdx);
    snippet = snippet.trim();
    if (snippet) return snippet;
  }
  const errOnly = stripAnsi(stderrTail).trim();
  return errOnly ? errOnly.slice(-1400) : '';
}

async function runVitest(
  suitePaths,
  reportDir,
  extraEnv = undefined,
  { failOnSkipped = false } = {}
) {
  const t0 = Date.now();
  const vitestBin = path.join(ROOT_DIR, 'node_modules', 'vitest', 'vitest.mjs');
  const jsonPath = path.join(reportDir, 'vitest-raw.json');
  const args = [
    vitestBin,
    'run',
    ...suitePaths,
    '--reporter=default',
    '--reporter=json',
    `--outputFile=${jsonPath}`,
  ];
  console.log(
    `\n>>> [vitest] Running ${suitePaths.length === 0 ? 'all suites' : suitePaths.join(', ')}`
  );
  const res = await spawnNodeStreaming(args, buildCleanVitestEnv(extraEnv));
  let vitestSummary = null;
  if (fs.existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const failures = [];
      const suites = (parsed.testResults ?? []).map((tr) => {
        const relName = path.relative(ROOT_DIR, tr.name).replace(/\\/g, '/');
        const assertions = tr.assertionResults ?? [];
        const failedAssertions = assertions.filter((a) => a.status === 'failed');
        const skippedAssertions = assertions.filter(
          (a) => a.status === 'pending' || a.status === 'skipped' || a.status === 'todo'
        );

        for (const fa of failedAssertions) {
          const testName =
            fa.fullName ||
            [...(fa.ancestorTitles ?? []), fa.title].filter(Boolean).join(' > ') ||
            '(unnamed test)';
          const messages = (fa.failureMessages ?? [])
            .map((m) => cleanFailureMessage(m))
            .filter(Boolean);
          failures.push({
            suite: relName,
            testName,
            messages: messages.length > 0 ? messages : ['Assertion failed (no message captured)'],
          });
        }

        if (tr.status === 'failed' && failedAssertions.length === 0) {
          const rawMsg =
            (typeof tr.message === 'string' && tr.message.trim()) ||
            extractSuiteStderrHint(relName, res.stderrTail, res.stdoutTail) ||
            'Suite failed without individual assertion results';
          failures.push({
            suite: relName,
            testName: '[Suite Load / Hook Error]',
            messages: [cleanFailureMessage(rawMsg)],
          });
        }

        return {
          name: relName,
          status: tr.status,
          passed: assertions.filter((a) => a.status === 'passed').length,
          failed: failedAssertions.length,
          skipped: skippedAssertions.length,
        };
      });

      const totalSkipped =
        (parsed.numPendingTests ?? 0) + (parsed.numTodoTests ?? 0);
      vitestSummary = {
        numTotalTestSuites: parsed.numTotalTestSuites ?? 0,
        numPassedTestSuites: parsed.numPassedTestSuites ?? 0,
        numFailedTestSuites: parsed.numFailedTestSuites ?? 0,
        numTotalTests: parsed.numTotalTests ?? 0,
        numPassedTests: parsed.numPassedTests ?? 0,
        numFailedTests: parsed.numFailedTests ?? 0,
        numPendingTests: totalSkipped,
        suites,
        failures,
      };
    } catch {
      // ignore json parse failure
    }
  }
  const skippedViolation =
    failOnSkipped && (vitestSummary?.numPendingTests ?? 0) > 0;
  const ok = res.status === 0 && !skippedViolation;
  let error;
  let detail;
  if (!ok) {
    if (skippedViolation && res.status === 0) {
      error = `${vitestSummary.numPendingTests} skipped/todo test(s) forbidden in release gate`;
    } else if (vitestSummary) {
      const failedFilesCount = vitestSummary.suites.filter(
        (s) => s.status !== 'passed'
      ).length;
      if (vitestSummary.numFailedTests > 0) {
        error = `${vitestSummary.numFailedTests} failed test(s) across ${failedFilesCount} failed file(s)`;
      } else if (failedFilesCount > 0) {
        error = `${failedFilesCount} failed file(s) (suite load/hook error)`;
      } else {
        error = `vitest exited with code ${res.status ?? 1}`;
      }
    } else {
      error = `vitest exited with code ${res.status ?? 1}`;
    }
  } else if (vitestSummary) {
    detail =
      vitestSummary.numPendingTests > 0
        ? `${vitestSummary.numPassedTests}/${vitestSummary.numTotalTests} tests passed (${vitestSummary.numPendingTests} skipped)`
        : `${vitestSummary.numPassedTests}/${vitestSummary.numTotalTests} tests passed`;
  }
  return {
    stage: 'vitest',
    status: ok ? 'PASS' : 'FAIL',
    exitCode: ok ? 0 : res.status && res.status !== 0 ? res.status : 1,
    durationMs: Date.now() - t0,
    detail,
    error,
    vitestSummary,
  };
}

function formatTimestamp(d = new Date()) {
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-` +
    `${pad(d.getMilliseconds(), 3)}`
  );
}

function renderMarkdownReport(report) {
  const lines = [
    `# LAN Memory 自动化测试执行报告`,
    ``,
    `- **执行时间**：${report.generatedAt}`,
    `- **执行层级 (Tier)**：\`${report.tier}\``,
    `- **运行环境**：Node \`${report.nodeVersion}\` / \`${report.platform}\``,
    `- **最终判定**：**${report.verdict}**`,
    `- **总耗时**：${(report.totalDurationMs / 1000).toFixed(2)}s`,
    ``,
    `## 1. 阶段执行汇总`,
    ``,
    `| 阶段 | 状态 | 耗时 (ms) | 说明 |`,
    `| :--- | :--- | ---: | :--- |`,
  ];

  for (const s of report.stages) {
    const desc =
      s.error ??
      s.detail ??
      (s.vitestSummary
        ? `${s.vitestSummary.numPassedTests}/${s.vitestSummary.numTotalTests} tests passed`
        : s.status === 'FAIL'
          ? `exited with code ${s.exitCode}`
          : 'ok');
    lines.push(
      `| ${escapeMdCell(s.stage)} | **${s.status}** | ${s.durationMs} | ${escapeMdCell(desc)} |`
    );
  }

  const vitestStage = report.stages.find((s) => s.stage === 'vitest' && s.vitestSummary);
  if (vitestStage?.vitestSummary) {
    const vs = vitestStage.vitestSummary;
    const passedFiles = vs.suites.filter((f) => f.status === 'passed').length;
    lines.push(
      ``,
      `## 2. Vitest 套件明细（${passedFiles}/${vs.suites.length} 文件通过，${vs.numPassedTests}/${vs.numTotalTests} 用例通过）`,
      ``,
      `| 测试文件 | 状态 | 通过 | 失败 | 跳过 |`,
      `| :--- | :--- | ---: | ---: | ---: |`
    );
    for (const f of vs.suites) {
      lines.push(
        `| \`${f.name}\` | ${f.status === 'passed' ? 'PASS' : 'FAIL'} | ${f.passed} | ${f.failed} | ${f.skipped ?? 0} |`
      );
    }

    if (vs.failures?.length) {
      lines.push(``, `### 失败用例明细`, ``);
      for (const fail of vs.failures) {
        lines.push(`- **\`${fail.suite}\`** — ${escapeMdCell(fail.testName)}`);
        for (const msg of fail.messages ?? []) {
          const fence = makeCodeFence(msg);
          lines.push(`${fence}text`, msg, fence);
        }
      }
    }
  }

  if (report.sandboxSmoke) {
    lines.push(``, `## 3. 沙箱真实子进程冒烟明细`, ``);
    if (report.sandboxSmoke.steps?.length) {
      lines.push(
        `| 用例 | 检查项 | 状态 | 耗时 (ms) | 结果说明 |`,
        `| :--- | :--- | :--- | ---: | :--- |`
      );
      for (const st of report.sandboxSmoke.steps) {
        lines.push(
          `| ${escapeMdCell(st.id)} | ${escapeMdCell(st.title)} | **${st.status}** | ${st.durationMs} | ${escapeMdCell(st.detail ?? st.error ?? '')} |`
        );
      }
    }
    if (report.sandboxSmoke.error) {
      lines.push(``, `**失败原因**：${report.sandboxSmoke.error}`);
    }
  }

  if (report.liveSmoke) {
    lines.push(
      ``,
      `## 4. 在线冒烟检查明细（模式：\`${report.liveSmoke.mode ?? 'unknown'}\`）`,
      ``
    );
    if (report.liveSmoke.checks?.length) {
      lines.push(
        `| 检查项 | 说明 | 状态 | 耗时 (ms) | 结果 |`,
        `| :--- | :--- | :--- | ---: | :--- |`
      );
      for (const c of report.liveSmoke.checks) {
        lines.push(
          `| ${escapeMdCell(c.id)} | ${escapeMdCell(c.title)} | **${c.status}** | ${c.durationMs} | ${escapeMdCell(c.detail ?? c.error ?? '')} |`
        );
      }
    }
    if (report.liveSmoke.error) {
      lines.push(``, `**失败原因**：${report.liveSmoke.error}`);
    }
    if (report.liveSmoke.warnings?.length) {
      lines.push('', '### 告警信息', '');
      for (const w of report.liveSmoke.warnings) {
        lines.push(`- ${w}`);
      }
    }
  }

  lines.push(
    ``,
    `## 后续动作建议`,
    report.verdict === 'PASS'
      ? `- 所有自动化门禁通过，可继续打包部署或执行人工 Web UI / 多机昼夜验收（见 \`docs/testing/02-test-cases.md\`）。`
      : `- 门禁未通过（**BLOCKED**）：请排查上方 FAIL 阶段并在修复后重新运行 \`node scripts/test/run-suite.mjs --tier ${report.tier}\`；若为新发现缺陷，请登记至 \`docs/testing/defect-log.md\`。`,
    ``
  );
  return lines.join('\n');
}

const opts = parseArgs(process.argv.slice(2));
const validTiers = new Set(['quick', 'all', 'typecheck', 'build', 'live']);
if (!validTiers.has(opts.tier)) {
  console.error(`[run-suite] Unknown tier: ${opts.tier}`);
  process.exit(2);
}
if (opts.tier !== 'live' && opts.passthrough.length > 0) {
  console.error(
    `[run-suite] Unexpected argument(s) for tier "${opts.tier}": ${opts.passthrough.join(' ')}`
  );
  process.exit(2);
}

// Direct help passthrough for `--tier live -- --help` / `--tier live --help` without touching test-reports/
if (
  opts.tier === 'live' &&
  opts.passthrough.some((a) => a === '-h' || a === '--help')
) {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT_DIR, 'scripts', 'test', 'smoke-live.mjs'), ...opts.passthrough],
    { cwd: ROOT_DIR, stdio: 'inherit', encoding: 'utf8' }
  );
  process.exit(res.status ?? 0);
}

let livePassthrough = { cleaned: [], userJsonOut: '' };
if (opts.tier === 'live') {
  livePassthrough = extractUserJsonOut(opts.passthrough);
}

const reportDir = process.env.TEST_REPORT_DIR
  ? path.resolve(process.env.TEST_REPORT_DIR)
  : path.join(ROOT_DIR, 'test-reports');
const historyDir = path.join(reportDir, 'history');
const historyLimit = resolveHistoryLimit();
const tmpJsonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-mem-runner-'));

const startedAt = Date.now();
const stages = [];
let sandboxSmoke = null;
let liveSmoke = null;
let allOk = true;
let skipReport = false;
let finalExitCode = 0;

try {
  if (opts.tier === 'typecheck') {
    const r = runTypecheckAll();
    stages.push(r);
    if (r.status !== 'PASS') allOk = false;
  } else if (opts.tier === 'build') {
    const r = runBuildAll();
    stages.push(r);
    if (r.status !== 'PASS') allOk = false;
  } else if (opts.tier === 'quick') {
    const tc = runTypecheckAll();
    stages.push(tc);
    if (tc.status !== 'PASS') allOk = false;

    if (allOk) {
      const vt = await runVitest(QUICK_SUITES, tmpJsonDir);
      stages.push(vt);
      if (vt.status !== 'PASS') allOk = false;
    }
  } else if (opts.tier === 'all') {
    const tc = runTypecheckAll();
    stages.push(tc);
    if (tc.status !== 'PASS') allOk = false;

    if (allOk) {
      const bd = runBuildAll();
      stages.push(bd);
      if (bd.status !== 'PASS') allOk = false;
    }

    if (allOk) {
      const nasPkg = runNode(
        [path.join(ROOT_DIR, 'scripts', 'build-nas-bundle.mjs')],
        'bundle:nas'
      );
      stages.push(nasPkg);
      if (nasPkg.status !== 'PASS') allOk = false;
    }

    if (allOk) {
      const wrkPkg = runNode(
        [path.join(ROOT_DIR, 'scripts', 'build-worker-bundle.mjs')],
        'bundle:worker'
      );
      stages.push(wrkPkg);
      if (wrkPkg.status !== 'PASS') allOk = false;
    }

    if (allOk) {
      // Bundles were just freshly built above; reuse them in packaging-and-scripts.test.ts
      const vt = await runVitest(
        [],
        tmpJsonDir,
        { LAN_MEMORY_PREBUILT_BUNDLES: '1' },
        { failOnSkipped: true }
      );
      stages.push(vt);
      if (vt.status !== 'PASS') allOk = false;
    }

    if (allOk) {
      const smokeJson = path.join(tmpJsonDir, 'smoke-sandbox.json');
      const smk = runNode(
        [path.join(ROOT_DIR, 'scripts', 'test', 'smoke-sandbox.mjs'), '--json-out', smokeJson],
        'smoke:sandbox'
      );
      if (fs.existsSync(smokeJson)) {
        try {
          sandboxSmoke = JSON.parse(fs.readFileSync(smokeJson, 'utf8'));
          if (sandboxSmoke.ok) {
            smk.detail = `${sandboxSmoke.steps.length}/${sandboxSmoke.steps.length} checks passed`;
          } else if (sandboxSmoke.error) {
            smk.error = sandboxSmoke.error;
          }
        } catch (parseErr) {
          smk.status = 'FAIL';
          smk.error = `Failed to parse smoke-sandbox JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
        }
      }
      stages.push(smk);
      if (smk.status !== 'PASS') allOk = false;
    }
  } else if (opts.tier === 'live') {
    const liveJson = path.join(tmpJsonDir, 'smoke-live.json');
    const { cleaned, userJsonOut } = livePassthrough;
    const lv = runNode(
      [
        path.join(ROOT_DIR, 'scripts', 'test', 'smoke-live.mjs'),
        ...cleaned,
        '--json-out',
        liveJson,
      ],
      'smoke:live'
    );
    if (lv.exitCode === 2 && !fs.existsSync(liveJson)) {
      allOk = false;
      skipReport = true;
      finalExitCode = 2;
    } else {
      if (fs.existsSync(liveJson)) {
        const rawJsonText = fs.readFileSync(liveJson, 'utf8');
        try {
          liveSmoke = JSON.parse(rawJsonText);
          if (liveSmoke.ok) {
            lv.detail = `${liveSmoke.checks.length} checks passed (${liveSmoke.mode})`;
          } else if (liveSmoke.error) {
            lv.error = liveSmoke.error;
          }
        } catch (parseErr) {
          lv.status = 'FAIL';
          lv.error = `Failed to parse smoke-live JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
        }
        if (userJsonOut) {
          try {
            fs.mkdirSync(path.dirname(path.resolve(userJsonOut)), { recursive: true });
            fs.writeFileSync(path.resolve(userJsonOut), rawJsonText, 'utf8');
          } catch (writeErr) {
            lv.status = 'FAIL';
            lv.exitCode = 1;
            lv.error = `Failed to write --json-out (${userJsonOut}): ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`;
          }
        }
      }
      stages.push(lv);
      if (lv.status !== 'PASS') allOk = false;
    }
  }
} catch (err) {
  allOk = false;
  finalExitCode = 1;
  const msg = err instanceof Error ? err.message : String(err);
  stages.push({
    stage: 'runner',
    status: 'FAIL',
    exitCode: 1,
    durationMs: Date.now() - startedAt,
    error: msg,
  });
  console.error(`[run-suite] Unexpected runner error: ${msg}`);
} finally {
  if (!skipReport) {
    fs.mkdirSync(historyDir, { recursive: true });
    const report = {
      generatedAt: new Date().toISOString(),
      tier: opts.tier,
      verdict: allOk ? 'PASS' : 'BLOCKED',
      nodeVersion: process.version,
      platform: `${process.platform}-${process.arch}`,
      totalDurationMs: Date.now() - startedAt,
      stages,
      sandboxSmoke,
      liveSmoke,
    };

    const md = renderMarkdownReport(report);
    const stamp = formatTimestamp();
    const jsonPayload = JSON.stringify(report, null, 2);
    fs.writeFileSync(path.join(reportDir, 'latest-report.json'), jsonPayload, 'utf8');
    fs.writeFileSync(path.join(reportDir, 'latest-report.md'), md, 'utf8');
    fs.writeFileSync(path.join(historyDir, `report-${stamp}.json`), jsonPayload, 'utf8');
    fs.writeFileSync(path.join(historyDir, `report-${stamp}.md`), md, 'utf8');
    pruneHistoryDir(historyDir, historyLimit);

    console.log(`\n========================================`);
    console.log(
      `VERDICT: ${report.verdict} (tier=${report.tier}, ${(report.totalDurationMs / 1000).toFixed(2)}s)`
    );

    if (process.env.GITHUB_ACTIONS === 'true' && !allOk) {
      const escapeGh = (s) =>
        String(s ?? '')
          .replace(/%/g, '%25')
          .replace(/\r/g, '%0D')
          .replace(/\n/g, '%0A');
      const escapeGhProp = (s) =>
        escapeGh(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
      for (const st of stages) {
        if (st.status !== 'FAIL') continue;
        if (st.stage === 'vitest' && st.vitestSummary?.failures?.length) {
          for (const f of st.vitestSummary.failures) {
            const firstMsg = (f.messages?.[0] ?? 'Test failed').split('\n').slice(0, 4).join(' | ');
            console.log(
              `::error file=${escapeGhProp(f.suite)},title=${escapeGhProp(f.testName)}::${escapeGh(firstMsg)}`
            );
          }
        } else {
          console.log(
            `::error title=${escapeGhProp(`L1 Stage Failed: ${st.stage}`)}::${escapeGh(st.error ?? `exit code ${st.exitCode}`)}`
          );
        }
      }
    }
    console.log(`Report written to: ${path.relative(ROOT_DIR, path.join(reportDir, 'latest-report.md')).replace(/\\/g, '/')}`);
    console.log(`========================================`);
  }

  try {
    fs.rmSync(tmpJsonDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

process.exit(allOk ? 0 : finalExitCode || 1);
