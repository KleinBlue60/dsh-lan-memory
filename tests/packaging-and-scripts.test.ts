import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  attachOutputCapture,
  buildCleanSandboxEnv,
  getFreePort,
  rmDirWithRetry,
  stopChild,
  waitForHttpOk,
} from './helpers/process-sandbox.js';

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);

const cleanups: Array<() => Promise<void>> = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => rmDirWithRetry(dir));
  return dir;
}

function assertNoBrokenSymlinks(rootDir: string): void {
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        expect(
          fs.existsSync(full),
          `Broken symlink inside bundle: ${full}`
        ).toBe(true);
      } else if (lst.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(rootDir);
}

function copyDirRecursiveSync(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursiveSync(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    } else if (entry.isSymbolicLink()) {
      const targetStat = fs.statSync(src);
      if (targetStat.isDirectory()) {
        copyDirRecursiveSync(src, dst);
      } else {
        fs.copyFileSync(src, dst);
      }
    }
  }
}

function runNodeAsync(
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`Timed out waiting for node ${args.join(' ')}`));
    }, opts.timeoutMs ?? 10000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

function assertWorkspaceDistBuilt(): void {
  const requiredDist = [
    'protocol',
    'core-kernel',
    'master',
    'worker-daemon',
    'plugin-dsh',
    'plugin-antigravity',
    'plugin-sleep-distiller',
  ].every((pkg) =>
    fs.existsSync(path.join(ROOT_DIR, 'packages', pkg, 'dist', 'index.js'))
  );
  expect(
    requiredDist,
    'Workspace dist/ outputs must be built before packaging test (run build first)'
  ).toBe(true);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('Packaging, Antigravity/dsh Config Patching & PowerShell Script Integrity', () => {
  it('validates antigravity-bundle manifests and AGENTS.md /learn rules', () => {
    const bundleDir = path.join(
      ROOT_DIR,
      'packages',
      'plugin-antigravity',
      'antigravity-bundle'
    );
    const pluginJson = JSON.parse(
      fs.readFileSync(path.join(bundleDir, 'plugin.json'), 'utf8')
    ) as { name?: string };
    expect(pluginJson.name).toBe('lan-memory');

    const hooksJson = JSON.parse(
      fs.readFileSync(path.join(bundleDir, 'hooks.json'), 'utf8')
    ) as Record<string, Record<string, unknown[]>>;
    const lifecycle = hooksJson['lan-memory-lifecycle'];
    expect(lifecycle).toBeDefined();
    expect(Array.isArray(lifecycle.SessionStart)).toBe(true);
    expect(Array.isArray(lifecycle.PreInvocation)).toBe(true);
    expect(Array.isArray(lifecycle.Stop)).toBe(true);

    const mcpJson = JSON.parse(
      fs.readFileSync(path.join(bundleDir, 'mcp_config.json'), 'utf8')
    ) as {
      mcpServers?: { 'lan-memory'?: { command?: string; args?: string[] } };
    };
    expect(mcpJson.mcpServers?.['lan-memory']?.command).toBe('node');
    expect(mcpJson.mcpServers?.['lan-memory']?.args).toContain('mcp');

    const agentsMd = fs.readFileSync(
      path.join(bundleDir, 'rules', 'AGENTS.md'),
      'utf8'
    );
    expect(agentsMd).toContain('/learn');
    expect(agentsMd).toContain('memory_propose_learning');
    expect(agentsMd).toContain('memory_list_anchors');
  });

  it('patches, deduplicates, preserves siblings, and cleanly uninstalls dsh cordis.patch.yml', () => {
    const tmp = makeTmpDir('lan-mem-patch-dsh-');
    const patchFile = path.join(tmp, 'cordis.patch.yml');
    const fakeEntry = path.join(tmp, 'dsh-entry.js');
    fs.writeFileSync(fakeEntry, '// dummy\n', 'utf8');

    const patchScript = path.join(ROOT_DIR, 'scripts', 'patch-dsh-config.mjs');

    // 1. Empty initial file -> creates clean entry
    execFileSync(
      process.execPath,
      [
        patchScript,
        '--patch-file',
        patchFile,
        '--entry-path',
        fakeEntry,
        '--memd-url',
        'http://127.0.0.1:7799',
      ],
      { encoding: 'utf8' }
    );
    const first = fs.readFileSync(patchFile, 'utf8');
    expect(first).toContain('id: lan-memory-dsh');
    expect(first).toContain('http://127.0.0.1:7799');

    // 2. Inject sibling plugin + remove markers (simulating dsh Desktop rewrite) -> still deduplicates cleanly
    fs.writeFileSync(
      patchFile,
      [
        '- insert:',
        '    - id: other-plugin',
        '      name: "@other/plugin"',
        '    - id: lan-memory-dsh',
        '      name: file:///old/path.js',
        '      config:',
        '        memdUrl: http://127.0.0.1:7700',
      ].join('\n') + '\n',
      'utf8'
    );

    execFileSync(
      process.execPath,
      [
        patchScript,
        '--patch-file',
        patchFile,
        '--entry-path',
        fakeEntry,
        '--memd-url',
        'http://127.0.0.1:7799',
      ],
      { encoding: 'utf8' }
    );
    const second = fs.readFileSync(patchFile, 'utf8');
    expect(second).toContain('id: other-plugin');
    expect(second.match(/id:\s*lan-memory-dsh/g)?.length).toBe(1);
    expect(second).not.toContain('http://127.0.0.1:7700');
    expect(fs.existsSync(`${patchFile}.bak`)).toBe(true);

    // 3. Uninstall -> removes lan-memory-dsh while keeping sibling
    execFileSync(
      process.execPath,
      [patchScript, '--patch-file', patchFile, '--uninstall'],
      { encoding: 'utf8' }
    );
    const uninstalled = fs.readFileSync(patchFile, 'utf8');
    expect(uninstalled).toContain('id: other-plugin');
    expect(uninstalled).not.toContain('lan-memory-dsh');
  });

  it('verifies deploy/nas-bundle integrity and boots isolated master-entry.js outside repo node_modules', async () => {
    assertWorkspaceDistBuilt();

    const nasDir = path.join(ROOT_DIR, 'deploy', 'nas-bundle');
    const reusePrebuilt =
      process.env.LAN_MEMORY_PREBUILT_BUNDLES === '1' &&
      fs.existsSync(path.join(nasDir, 'package.json'));
    if (!reusePrebuilt) {
      execFileSync(
        process.execPath,
        [path.join(ROOT_DIR, 'scripts', 'build-nas-bundle.mjs')],
        { cwd: ROOT_DIR, encoding: 'utf8' }
      );
    }

    expect(fs.existsSync(path.join(nasDir, 'Dockerfile'))).toBe(true);
    expect(fs.existsSync(path.join(nasDir, 'docker-compose.yml'))).toBe(true);
    expect(fs.existsSync(path.join(nasDir, '.env.example'))).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          nasDir,
          'packages',
          'plugin-sleep-distiller',
          'dist',
          'master-entry.js'
        )
      )
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          nasDir,
          'node_modules',
          '@lan-memory',
          'master',
          'dist',
          'server.js'
        )
      )
    ).toBe(true);
    assertNoBrokenSymlinks(nasDir);

    // Copy bundle into an isolated tmpdir outside the repo so Node cannot resolve repo node_modules
    const isolatedRoot = makeTmpDir('lan-mem-nas-bundle-boot-');
    const isolatedBundle = path.join(isolatedRoot, 'nas-bundle');
    const masterDataDir = path.join(isolatedRoot, 'master-data');
    const fakeHome = path.join(isolatedRoot, 'fake-home');
    copyDirRecursiveSync(nasDir, isolatedBundle);
    fs.mkdirSync(masterDataDir, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });

    const port = await getFreePort();
    const adminToken = 'adm_nas_bundle_boot_token_0123456789abcdef';
    const masterUrl = `http://127.0.0.1:${port}`;
    const entry = path.join(
      isolatedBundle,
      'packages',
      'plugin-sleep-distiller',
      'dist',
      'master-entry.js'
    );

    const proc = spawn(process.execPath, [entry], {
      cwd: isolatedBundle,
      env: buildCleanSandboxEnv({
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        MASTER_HOST: '127.0.0.1',
        MASTER_PORT: String(port),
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
    const logs = attachOutputCapture(proc);
    cleanups.push(() => stopChild(proc));

    const healthRes = await waitForHttpOk(
      `${masterUrl}/health`,
      15000,
      undefined,
      proc,
      logs
    );
    expect(((await healthRes.json()) as { ok: boolean }).ok).toBe(true);

    const unauth = await fetch(`${masterUrl}/api/admin/overview`);
    expect(unauth.status).toBe(401);

    const ovRes = await fetch(`${masterUrl}/api/admin/overview`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(ovRes.status).toBe(200);
    const ov = (await ovRes.json()) as {
      publishAutoMode: string;
      teacherProvider: string;
    };
    expect(ov.publishAutoMode).toBe('tiered');
    expect(ov.teacherProvider).toBe('规则降级模式');

    // Also trigger SleepDistiller inside isolated nas-bundle to prove full server stack loads cleanly
    const sleepRes = await fetch(`${masterUrl}/api/admin/sleep/run`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ force: true }),
    });
    expect(sleepRes.status).toBe(200);
    const sleepJson = (await sleepRes.json()) as { status: string };
    expect(['completed', 'no_events']).toContain(sleepJson.status);
  });

  it(
    'verifies deploy/worker-bundle integrity and boots all isolated entrypoints outside repo node_modules',
    async () => {
      assertWorkspaceDistBuilt();

      const workerDir = path.join(ROOT_DIR, 'deploy', 'worker-bundle');
      const reusePrebuilt =
        process.env.LAN_MEMORY_PREBUILT_BUNDLES === '1' &&
        fs.existsSync(path.join(workerDir, 'package.json'));
      if (!reusePrebuilt) {
        execFileSync(
          process.execPath,
          [path.join(ROOT_DIR, 'scripts', 'build-worker-bundle.mjs')],
          { cwd: ROOT_DIR, encoding: 'utf8' }
        );
      }

      expect(fs.existsSync(path.join(workerDir, 'README-WORKER.txt'))).toBe(
        true
      );
      expect(
        fs.existsSync(
          path.join(workerDir, 'packages', 'worker-daemon', 'dist', 'cli.js')
        )
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(
            workerDir,
            'packages',
            'plugin-antigravity',
            'antigravity-bundle',
            'hooks.json'
          )
        )
      ).toBe(true);
      for (const psScript of [
        'install-worker.ps1',
        'worker-ctl.ps1',
        'start-worker.ps1',
        'install-antigravity-plugin.ps1',
        'install-dsh-plugin.ps1',
        'patch-dsh-config.mjs',
      ]) {
        expect(
          fs.existsSync(path.join(workerDir, 'scripts', psScript)),
          psScript
        ).toBe(true);
      }
      assertNoBrokenSymlinks(workerDir);

      // Copy worker-bundle into isolated tmpdir outside the repo to catch any missing transitive deps
      const isolatedRoot = makeTmpDir('lan-mem-worker-bundle-boot-');
      const isolatedBundle = path.join(isolatedRoot, 'worker-bundle');
      const fakeHome = path.join(isolatedRoot, 'fake-home');
      const workerDataDir = path.join(isolatedRoot, 'worker-data');
      copyDirRecursiveSync(workerDir, isolatedBundle);
      fs.mkdirSync(fakeHome, { recursive: true });
      fs.mkdirSync(workerDataDir, { recursive: true });

      const workerCli = path.join(
        isolatedBundle,
        'packages',
        'worker-daemon',
        'dist',
        'cli.js'
      );

      // 1. Boot worker-daemon cli.js (daemon mode)
      const workerPort = await getFreePort();
      const offlinePort = await getFreePort();
      const workerUrl = `http://127.0.0.1:${workerPort}`;
      const daemonProc: ChildProcess = spawn(process.execPath, [workerCli], {
        cwd: isolatedBundle,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          MEMD_MACHINE_ID: 'm_worker_bundle_smoke',
          MEMD_MASTER_URL: `http://127.0.0.1:${offlinePort}`,
          MEMD_PORT: String(workerPort),
          MEMD_PROBE_PORT: '-1',
          MEMD_DATA_DIR: workerDataDir,
          MEMD_HEARTBEAT_MS: '60000',
          MEMD_FLUSH_MS: '60000',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const daemonLogs = attachOutputCapture(daemonProc);
      cleanups.push(() => stopChild(daemonProc));

      const stRes = await waitForHttpOk(
        `${workerUrl}/local/status`,
        15000,
        undefined,
        daemonProc,
        daemonLogs
      );
      const st = (await stRes.json()) as { machineId: string };
      expect(st.machineId).toBe('m_worker_bundle_smoke');
      const ancRes = await fetch(`${workerUrl}/local/memory/anchors`);
      expect(ancRes.status).toBe(200);
      await stopChild(daemonProc);

      // 2. Boot worker-daemon cli.js mcp (verifies @modelcontextprotocol/sdk + zod inside bundle)
      const mcpProc = spawn(process.execPath, [workerCli, 'mcp'], {
        cwd: isolatedBundle,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          MEMD_MACHINE_ID: 'm_worker_bundle_mcp',
          MEMD_DATA_DIR: workerDataDir,
          MEMD_URL: `http://127.0.0.1:${offlinePort}`,
        }),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let mcpStderr = '';
      mcpProc.stderr?.on('data', (c: Buffer) => {
        mcpStderr = (mcpStderr + c.toString('utf8')).slice(-4096);
      });
      cleanups.push(() => stopChild(mcpProc));

      const mcpResponses = new Map<number, Record<string, unknown>>();
      let mcpBuf = '';
      mcpProc.stdout?.on('data', (c: Buffer) => {
        mcpBuf += c.toString('utf8');
        const lines = mcpBuf.split(/\r?\n/);
        mcpBuf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (typeof msg.id === 'number') mcpResponses.set(msg.id, msg);
          } catch {
            // ignore non-json lines
          }
        }
      });

      const waitMcp = async (id: number) => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (mcpResponses.has(id)) return mcpResponses.get(id)!;
          if (mcpProc.exitCode !== null || mcpProc.signalCode !== null) {
            throw new Error(
              `Isolated worker-bundle MCP exited prematurely (code=${mcpProc.exitCode}): ${mcpStderr}`
            );
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error(
          `Timed out waiting for isolated bundle MCP id=${id}: ${mcpStderr}`
        );
      };

      mcpProc.stdin?.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'bundle-smoke', version: '1.0.0' },
          },
        })}\n`
      );
      expect((await waitMcp(1)).result).toBeDefined();
      mcpProc.stdin?.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
      );
      mcpProc.stdin?.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`
      );
      const listRes = await waitMcp(2);
      const toolNames = (
        (listRes.result as { tools?: Array<{ name: string }> })?.tools ?? []
      ).map((t) => t.name);
      expect(toolNames.length).toBe(6);
      expect(toolNames).toContain('memory_propose_learning');

      // Exercise tools/call inside isolated bundle to verify zod schema parsing & execution
      mcpProc.stdin?.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'memory_list_anchors', arguments: {} },
        })}\n`
      );
      const callRes = await waitMcp(3);
      const callResult = callRes.result as {
        isError?: boolean;
        content?: Array<{ text?: string }>;
      };
      expect(callResult?.isError).not.toBe(true);
      const callParsed = JSON.parse(callResult?.content?.[0]?.text ?? '{}') as {
        skills?: unknown[];
      };
      expect(Array.isArray(callParsed.skills)).toBe(true);
      await stopChild(mcpProc);

      // 3. Run Antigravity hook-cli.js from isolated worker-bundle
      const hookCli = path.join(
        isolatedBundle,
        'packages',
        'plugin-antigravity',
        'dist',
        'hook-cli.js'
      );
      const hookRes = spawnSync(process.execPath, [hookCli], {
        cwd: isolatedBundle,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          MEMD_PORT: String(offlinePort),
        }),
        input: JSON.stringify({
          hookEventName: 'PreInvocation',
          conversationId: 'conv_bundle_smoke',
          lastUserInput: 'check isolated hook',
        }),
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(hookRes.status, hookRes.stderr).toBe(0);
      expect(hookRes.stdout.trim()).toBe('{}');

      // 4. Import & apply plugin-dsh dsh-entry.js from isolated worker-bundle
      const dshEntry = path.join(
        isolatedBundle,
        'packages',
        'plugin-dsh',
        'dist',
        'dsh-entry.js'
      );
      const dshUrl = pathToFileURL(dshEntry).href;
      const dshLoad = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
const m = await import(process.argv[1]);
if (typeof m.apply !== 'function') throw new Error('missing apply');
const tools = [];
let sections = 0;
let events = 0;
const mockCtx = {
  on: () => { events += 1; return () => {}; },
  effect: (fn) => { fn(); return () => {}; },
  inject: (_deps, cb) => { cb(mockCtx); return () => {}; },
  sessions: { list: () => [] },
  tools: { register: (def) => { tools.push(def.name); return () => {}; } },
  systemPrompt: { section: () => { sections += 1; return () => {}; } },
  logger: { info: () => {}, warn: () => {} },
};
m.apply(mockCtx, { memdUrl: 'http://127.0.0.1:1' });
console.log(JSON.stringify({ name: m.name, toolCount: tools.length, sections, events }));
`,
          dshUrl,
        ],
        {
          cwd: isolatedBundle,
          env: buildCleanSandboxEnv({
            HOME: fakeHome,
            USERPROFILE: fakeHome,
          }),
          encoding: 'utf8',
          timeout: 8000,
        }
      );
      expect(dshLoad.status, dshLoad.stderr).toBe(0);
      const dshMeta = JSON.parse(dshLoad.stdout.trim()) as {
        name: string;
        toolCount: number;
        sections: number;
        events: number;
      };
      expect(dshMeta.name).toBe('lan-memory-dsh');
      expect(dshMeta.toolCount).toBe(6);
      expect(dshMeta.sections).toBe(1);
      expect(dshMeta.events).toBeGreaterThan(0);
    },
    45000
  );

  it('parses all PowerShell scripts in scripts/ with zero syntax errors on Windows', () => {
    if (process.platform !== 'win32') return;
    const scriptsDir = path.join(ROOT_DIR, 'scripts');
    const psFiles = fs
      .readdirSync(scriptsDir)
      .filter((f) => f.endsWith('.ps1'))
      .map((f) => path.join(scriptsDir, f));
    expect(psFiles.length).toBeGreaterThan(0);

    const psCheck = [
      '$ErrorActionPreference = "Stop"',
      '$files = @(' +
        psFiles.map((f) => `'${f.replace(/'/g, "''")}'`).join(', ') +
        ')',
      'foreach ($f in $files) {',
      '  $tokens = $null; $errs = $null',
      '  [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$errs)',
      '  if ($errs -and $errs.Count -gt 0) {',
      '    $msg = ($errs | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }) -join "; "',
      '    throw "PowerShell syntax error in ${f}: $msg"',
      '  }',
      '}',
    ].join('; ');

    execFileSync(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCheck],
      { encoding: 'utf8' }
    );
  });

  it('verifies smoke-live.mjs worker.json port auto-detection, zero-check failure & run-suite.mjs --tier live passthrough', async () => {
    const tmp = makeTmpDir('lan-mem-smoke-cli-');
    const fakeHome = path.join(tmp, 'home');
    const cfgDir = path.join(fakeHome, '.lan-memory');
    const reportDir = path.join(tmp, 'reports');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.mkdirSync(reportDir, { recursive: true });

    // Start a tiny mock memd HTTP server on a non-default ephemeral port
    // (probeUrl points to same local listener using 127.0.0.1 so localhost alias check is exercised too)
    const mockPort = await getFreePort();
    const mockServer = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/local/status') {
        res.end(
          JSON.stringify({
            machineId: 'm_autodetect_test',
            masterOnline: false,
            probeUrl: `http://127.0.0.1:${mockPort}`,
            currentRevision: null,
            deadLetterCount: 0,
          })
        );
        return;
      }
      if (req.url === '/local/memory/anchors') {
        res.end(
          JSON.stringify({
            revision: null,
            timelineDates: [],
            topicCategories: [],
            skills: [],
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) =>
      mockServer.listen(mockPort, '127.0.0.1', () => resolve())
    );
    cleanups.push(
      () => new Promise<void>((resolve) => mockServer.close(() => resolve()))
    );

    // Write ~/.lan-memory/worker.json with UTF-8 BOM and custom port
    fs.writeFileSync(
      path.join(cfgDir, 'worker.json'),
      `\uFEFF${JSON.stringify({ machineId: 'm_autodetect_test', port: mockPort })}`,
      'utf8'
    );

    const smokeLive = path.join(ROOT_DIR, 'scripts', 'test', 'smoke-live.mjs');
    const runSuite = path.join(ROOT_DIR, 'scripts', 'test', 'run-suite.mjs');

    // 1. Auto-detect custom port from worker.json when --memd-url is omitted
    const autoJson = path.join(tmp, 'auto.json');
    const autoRes = await runNodeAsync(
      [smokeLive, '--skip-master', '--json-out', autoJson],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({ HOME: fakeHome, USERPROFILE: fakeHome }),
      }
    );
    expect(autoRes.status, autoRes.stderr + autoRes.stdout).toBe(0);
    const autoReport = JSON.parse(fs.readFileSync(autoJson, 'utf8')) as {
      ok: boolean;
      checks: Array<{ id: string; detail?: string }>;
    };
    expect(autoReport.ok).toBe(true);
    expect(autoReport.checks[0]?.detail).toContain(`127.0.0.1:${mockPort}`);

    // 2. Zero checks executed MUST fail non-zero (--skip-memd --skip-master)
    const zeroRes = await runNodeAsync(
      [smokeLive, '--skip-memd', '--skip-master'],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({ HOME: fakeHome, USERPROFILE: fakeHome }),
      }
    );
    expect(zeroRes.status).toBe(1);
    expect(zeroRes.stderr).toContain('No smoke checks were executed');

    // 3. Zero checks when --skip-memd and no masterUrl configured MUST also fail non-zero
    const emptyHome = path.join(tmp, 'empty-home');
    fs.mkdirSync(emptyHome, { recursive: true });
    const zeroMasterRes = await runNodeAsync([smokeLive, '--skip-memd'], {
      cwd: ROOT_DIR,
      env: buildCleanSandboxEnv({ HOME: emptyHome, USERPROFILE: emptyHome }),
    });
    expect(zeroMasterRes.status).toBe(1);
    expect(zeroMasterRes.stderr).toContain('No smoke checks were executed');

    // 4. run-suite.mjs --tier live -- --help forwards --help without literal '--' and does not write reports
    const helpRes = await runNodeAsync(
      [runSuite, '--tier', 'live', '--', '--help'],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          TEST_REPORT_DIR: reportDir,
        }),
      }
    );
    expect(helpRes.status, helpRes.stderr).toBe(0);
    expect(helpRes.stdout).toContain('LAN Memory Live Smoke Check');
    expect(fs.readdirSync(reportDir)).toEqual([]);

    // 5. run-suite.mjs --tier live -- --skip-master consumes '--' cleanly and passes remaining args
    const livePassRes = await runNodeAsync(
      [runSuite, '--tier', 'live', '--', '--skip-master'],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          TEST_REPORT_DIR: reportDir,
        }),
      }
    );
    expect(livePassRes.status, livePassRes.stderr + livePassRes.stdout).toBe(0);
    const mdReport = fs.readFileSync(
      path.join(reportDir, 'latest-report.md'),
      'utf8'
    );
    expect(mdReport).toContain('LIVE-MEMD-01');
    expect(mdReport).toContain('**PASS**');

    // 6. --memd-url http://localhost:<port> matches probeUrl http://127.0.0.1:<port> without false positive
    const localhostRes = await runNodeAsync(
      [smokeLive, '--skip-master', '--memd-url', `http://localhost:${mockPort}`],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({ HOME: fakeHome, USERPROFILE: fakeHome }),
      }
    );
    expect(
      localhostRes.status,
      localhostRes.stderr + localhostRes.stdout
    ).toBe(0);

    // 7. Strict CLI validation rejects empty --flag= and flag-as-value in smoke-live & run-suite
    for (const badArgs of [
      [smokeLive, '--master-url='],
      [smokeLive, '--master-url', '--skip-memd'],
      [smokeLive, '--json-out='],
      [runSuite, '--tier', 'live', '--', '--skip-master', '--json-out'],
      [runSuite, '--tier', 'live', '--', '--skip-master', '--json-out='],
      [runSuite, '--tier', 'live', '--', '--json-out', '--skip-master'],
    ]) {
      const badRes = await runNodeAsync(badArgs, {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          TEST_REPORT_DIR: path.join(tmp, 'unused-reports'),
        }),
      });
      expect(badRes.status, badArgs.join(' ')).toBe(2);
    }

    // 8. run-suite error while writing user --json-out MUST record BLOCKED (never PASS)
    const errReportDir = path.join(tmp, 'err-reports');
    const existingDirAsFile = path.join(tmp, 'dir-as-json-out');
    fs.mkdirSync(existingDirAsFile, { recursive: true });
    const badOutRes = await runNodeAsync(
      [
        runSuite,
        '--tier',
        'live',
        '--',
        '--skip-master',
        '--json-out',
        existingDirAsFile,
      ],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          TEST_REPORT_DIR: errReportDir,
        }),
      }
    );
    expect(badOutRes.status).toBe(1);
    const errReport = JSON.parse(
      fs.readFileSync(path.join(errReportDir, 'latest-report.json'), 'utf8')
    ) as { verdict: string };
    expect(errReport.verdict).toBe('BLOCKED');

    // 9. History pruning respects TEST_REPORT_HISTORY_LIMIT=2 across 3 runs (keeps 4 files = 2 runs)
    const pruneReportDir = path.join(tmp, 'prune-reports');
    for (let i = 0; i < 3; i++) {
      const pr = await runNodeAsync(
        [runSuite, '--tier', 'live', '--', '--skip-master'],
        {
          cwd: ROOT_DIR,
          env: buildCleanSandboxEnv({
            HOME: fakeHome,
            USERPROFILE: fakeHome,
            TEST_REPORT_DIR: pruneReportDir,
            TEST_REPORT_HISTORY_LIMIT: '2',
          }),
        }
      );
      expect(pr.status, pr.stderr).toBe(0);
    }
    const histFiles = fs.readdirSync(path.join(pruneReportDir, 'history'));
    expect(histFiles.length).toBe(4);

    // 10. smoke-live --allow-write mid-way failure runs finally cleanup & records cleanup warnings
    const cleanupCalls: string[] = [];
    const mockMasterPort = await getFreePort();
    const mockMaster = http.createServer((req, res) => {
      const urlPath = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (urlPath === '/health') {
        res.end(JSON.stringify({ ok: true, masterId: 'mock-midfail' }));
        return;
      }
      if (urlPath === '/') {
        res.setHeader('content-type', 'text/html');
        res.end('<html>LAN Memory</html>');
        return;
      }
      if (urlPath.startsWith('/api/admin/') && !req.headers.authorization) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (urlPath === '/api/admin/overview') {
        res.end(JSON.stringify({ currentRevision: null, publishAutoMode: 'tiered', stats: { totalEvents: 0 } }));
        return;
      }
      if (urlPath === '/api/admin/nodes' && req.method === 'GET') {
        res.end(JSON.stringify({ devices: [] }));
        return;
      }
      if (urlPath === '/api/admin/config' || urlPath === '/api/admin/sleep/status') {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (urlPath === '/api/admin/keys/overview') {
        res.end(JSON.stringify({ devices: [], teacherProfiles: [] }));
        return;
      }
      if (urlPath === '/api/admin/memory/debug-retrieve') {
        res.end(JSON.stringify({ hits: [] }));
        return;
      }
      if (urlPath === '/api/admin/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: hello\ndata: {}\n\n');
        res.end();
        return;
      }
      if (urlPath === '/api/admin/pair-code') {
        res.end(JSON.stringify({ pairingCode: 'PAIR-1234ABCD' }));
        return;
      }
      if (urlPath === '/api/pair/redeem') {
        res.end(JSON.stringify({ token: 'memt_mock_0123456789abcdef0123456789' }));
        return;
      }
      if (urlPath === '/api/events/ingest') {
        res.end(JSON.stringify({ acceptedIds: ['ok'], duplicateIds: [] }));
        return;
      }
      if (urlPath.startsWith('/api/admin/raw/')) {
        res.end(JSON.stringify({ contentRedacted: '[REDACTED:API_KEY]' }));
        return;
      }
      if (urlPath === '/api/admin/proposals' && req.method === 'POST') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'simulated mid-way failure' }));
        return;
      }
      if (urlPath === '/api/admin/sessions/lifecycle') {
        cleanupCalls.push('soft-delete-session');
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (urlPath.endsWith('/revoke')) {
        cleanupCalls.push('revoke-device');
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (urlPath.startsWith('/api/admin/nodes/') && req.method === 'DELETE') {
        cleanupCalls.push('delete-device');
        res.statusCode = 500;
        res.end(JSON.stringify({ error: 'simulated delete failure' }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) =>
      mockMaster.listen(mockMasterPort, '127.0.0.1', () => resolve())
    );
    cleanups.push(
      () => new Promise<void>((resolve) => mockMaster.close(() => resolve()))
    );

    const midFailJson = path.join(tmp, 'midfail.json');
    const midFailRes = await runNodeAsync(
      [
        smokeLive,
        '--skip-memd',
        '--master-url',
        `http://127.0.0.1:${mockMasterPort}`,
        '--admin-token',
        'adm_mock_midfail_token_0123456789abcdef',
        '--allow-write',
        '--json-out',
        midFailJson,
      ],
      {
        cwd: ROOT_DIR,
        env: buildCleanSandboxEnv({ HOME: fakeHome, USERPROFILE: fakeHome }),
      }
    );
    expect(midFailRes.status).toBe(1);
    expect(cleanupCalls).toEqual([
      'soft-delete-session',
      'revoke-device',
      'delete-device',
    ]);
    const midFailReport = JSON.parse(fs.readFileSync(midFailJson, 'utf8')) as {
      ok: boolean;
      error: string;
      warnings: string[];
    };
    expect(midFailReport.ok).toBe(false);
    expect(midFailReport.error).toContain('admin proposal POST HTTP 500');
    expect(
      midFailReport.warnings.some((w) => w.includes('cleanup(delete-device)'))
    ).toBe(true);
  });
});
