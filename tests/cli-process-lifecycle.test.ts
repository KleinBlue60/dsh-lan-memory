import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

describe('Compiled dist/ CLI Process Lifecycle & MCP Stdio Tests', () => {
  it('refuses insecure or missing MASTER_ADMIN_TOKEN in both master cli.js and master-entry.js', () => {
    const masterCli = path.join(ROOT_DIR, 'packages', 'master', 'dist', 'cli.js');
    const masterEntry = path.join(
      ROOT_DIR,
      'packages',
      'plugin-sleep-distiller',
      'dist',
      'master-entry.js'
    );
    expect(fs.existsSync(masterCli)).toBe(true);
    expect(fs.existsSync(masterEntry)).toBe(true);

    for (const entry of [masterCli, masterEntry]) {
      for (const badToken of ['', 'change-me-admin-token', 'dev-admin-token']) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-mem-badtok-'));
        cleanups.push(() => rmDirWithRetry(tmp));

        let exitedNonZero = false;
        let stderr = '';
        try {
          execFileSync(process.execPath, [entry], {
            cwd: tmp,
            env: buildCleanSandboxEnv({
              HOME: tmp,
              USERPROFILE: tmp,
              MASTER_DATA_DIR: tmp,
              MASTER_ADMIN_TOKEN: badToken,
              MASTER_PORT: '0',
            }),
            encoding: 'utf8',
            timeout: 5000,
          });
        } catch (err: unknown) {
          exitedNonZero = true;
          const e = err as { status?: number; stderr?: string };
          expect(e.status).toBe(1);
          stderr = String(e.stderr ?? '');
        }
        expect(exitedNonZero).toBe(true);
        expect(stderr).toContain('MASTER_ADMIN_TOKEN');
      }
    }
  });

  it('starts compiled packages/master/dist/cli.js cleanly with a valid MASTER_ADMIN_TOKEN and enforces auth', async () => {
    const masterCli = path.join(ROOT_DIR, 'packages', 'master', 'dist', 'cli.js');
    expect(fs.existsSync(masterCli)).toBe(true);

    const sandboxRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'lan-mem-master-cli-')
    );
    const masterDataDir = path.join(sandboxRoot, 'master-data');
    const fakeHome = path.join(sandboxRoot, 'fake-home');
    fs.mkdirSync(masterDataDir, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });

    const masterPort = await getFreePort();
    const adminToken = 'adm_master_cli_valid_token_0123456789abcdef';
    const masterUrl = `http://127.0.0.1:${masterPort}`;

    const masterProc = spawn(process.execPath, [masterCli], {
      cwd: sandboxRoot,
      env: buildCleanSandboxEnv({
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        MASTER_ID: 'm_cli_master_standalone',
        MASTER_HOST: '127.0.0.1',
        MASTER_PORT: String(masterPort),
        MASTER_DATA_DIR: masterDataDir,
        MASTER_NVME_DIR: path.join(masterDataDir, 'nvme'),
        MASTER_RAW_DIR: path.join(masterDataDir, 'raw'),
        MASTER_STAGING_DIR: path.join(masterDataDir, 'staging'),
        MASTER_PUBLISHED_DIR: path.join(masterDataDir, 'published'),
        MASTER_ADMIN_TOKEN: adminToken,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const logs = attachOutputCapture(masterProc);

    cleanups.push(async () => {
      await stopChild(masterProc);
      await rmDirWithRetry(sandboxRoot);
    });

    const healthRes = await waitForHttpOk(
      `${masterUrl}/health`,
      15000,
      undefined,
      masterProc,
      logs
    );
    const health = (await healthRes.json()) as { ok: boolean; masterId?: string };
    expect(health.ok).toBe(true);
    expect(health.masterId).toBe('m_cli_master_standalone');

    const unauthRes = await fetch(`${masterUrl}/api/admin/overview`);
    expect(unauthRes.status).toBe(401);

    const authRes = await fetch(`${masterUrl}/api/admin/overview`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(authRes.status).toBe(200);
    const overview = (await authRes.json()) as {
      currentRevision: string | null;
      publishAutoMode: string;
    };
    expect(overview.currentRevision).toBeNull();
    expect(overview.publishAutoMode).toBe('tiered');
  });

  it('runs compiled master-entry.js + worker-daemon cli.js pairing, /learn auto-publish, anchor sync & SQLite persistence across restart', async () => {
    const masterEntry = path.join(
      ROOT_DIR,
      'packages',
      'plugin-sleep-distiller',
      'dist',
      'master-entry.js'
    );
    const workerCli = path.join(
      ROOT_DIR,
      'packages',
      'worker-daemon',
      'dist',
      'cli.js'
    );

    const sandboxRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'lan-mem-cli-e2e-')
    );
    const masterDataDir = path.join(sandboxRoot, 'master-data');
    const fakeHome = path.join(sandboxRoot, 'fake-home');
    const workerDataDir = path.join(sandboxRoot, 'worker-data');
    fs.mkdirSync(masterDataDir, { recursive: true });
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(workerDataDir, { recursive: true });

    const masterPort = await getFreePort();
    const workerPort = await getFreePort();
    const probePort = await getFreePort();
    const adminToken = 'adm_cli_lifecycle_test_token_9876543210';
    const masterUrl = `http://127.0.0.1:${masterPort}`;
    const workerUrl = `http://127.0.0.1:${workerPort}`;

    let masterProc: ChildProcess | null = null;
    let workerProc: ChildProcess | null = null;

    cleanups.push(async () => {
      await stopChild(workerProc);
      await stopChild(masterProc);
      await rmDirWithRetry(sandboxRoot);
    });

    const spawnMaster = () => {
      const proc = spawn(process.execPath, [masterEntry], {
        cwd: sandboxRoot,
        env: buildCleanSandboxEnv({
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          MASTER_HOST: '127.0.0.1',
          MASTER_PORT: String(masterPort),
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
      return { proc, logs };
    };

    let masterInstance = spawnMaster();
    masterProc = masterInstance.proc;
    await waitForHttpOk(
      `${masterUrl}/health`,
      15000,
      undefined,
      masterProc,
      masterInstance.logs
    );

    // Verify clean sandbox environment (no host TEACHER_* / PUBLISH_AUTO_MODE leak)
    const overviewRes = await fetch(`${masterUrl}/api/admin/overview`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      publishAutoMode: string;
      teacherProvider: string;
    };
    expect(overview.publishAutoMode).toBe('tiered');
    expect(overview.teacherProvider).toBe('规则降级模式');

    // Issue pairing code
    const pairRes = await fetch(`${masterUrl}/api/admin/pair-code`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${adminToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ttlSeconds: 300 }),
    });
    expect(pairRes.status).toBe(200);
    const { pairingCode } = (await pairRes.json()) as { pairingCode: string };
    expect(pairingCode).toMatch(/^PAIR-[0-9A-F]{8}$/);

    // Launch compiled worker-daemon cli.js with strict clean sandbox env
    workerProc = spawn(process.execPath, [workerCli], {
      cwd: sandboxRoot,
      env: buildCleanSandboxEnv({
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        MEMD_MACHINE_ID: 'm_cli_test_01',
        MEMD_MASTER_URL: masterUrl,
        MEMD_PORT: String(workerPort),
        MEMD_PROBE_PORT: String(probePort),
        MEMD_DATA_DIR: workerDataDir,
        MEMD_PAIR_CODE: pairingCode,
        MEMD_HEARTBEAT_MS: '1000',
        MEMD_FLUSH_MS: '500',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const workerLogs = attachOutputCapture(workerProc);

    await waitForHttpOk(
      `${workerUrl}/local/status`,
      15000,
      undefined,
      workerProc,
      workerLogs
    );

    // Wait until worker reports masterOnline
    const deadline = Date.now() + 10000;
    let statusBody: {
      masterOnline: boolean;
      machineId: string;
      currentRevision?: string | null;
    } | null = null;
    while (Date.now() < deadline) {
      if (workerProc.exitCode !== null || workerProc.signalCode !== null) {
        throw new Error(
          `Worker exited prematurely while waiting for masterOnline: ${workerLogs.formatSummary()}`
        );
      }
      const r = await fetch(`${workerUrl}/local/status`);
      statusBody = (await r.json()) as {
        masterOnline: boolean;
        machineId: string;
        currentRevision?: string | null;
      };
      if (statusBody.masterOnline) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(statusBody?.machineId).toBe('m_cli_test_01');
    expect(statusBody?.masterOnline).toBe(true);

    // Propose a low-risk pitfall -> tiered default auto-publishes rev_0001
    const propRes = await fetch(`${workerUrl}/local/memory/propose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'pitfall',
        title: 'CLI Lifecycle Pitfall',
        summary: 'Always isolate HOME/USERPROFILE in worker tests.',
        content: '# CLI Pitfall\nIsolate HOME and USERPROFILE for child workers.',
        featureTags: ['cli', 'isolation'],
      }),
    });
    expect(propRes.status).toBe(200);
    const propJson = (await propRes.json()) as {
      ok: boolean;
      status: string;
      publishedRevision?: string;
    };
    expect(propJson.ok).toBe(true);
    expect(propJson.status).toBe('published');
    expect(propJson.publishedRevision).toBe('rev_0001');

    // Assert Worker /local/memory/anchors synced rev_0001 and pitfalls category
    const anchorDeadline = Date.now() + 10000;
    let anchors: {
      revision: string | null;
      topicCategories: string[];
      timelineDates: string[];
      skills: string[];
    } | null = null;
    while (Date.now() < anchorDeadline) {
      if (workerProc.exitCode !== null || workerProc.signalCode !== null) {
        throw new Error(
          `Worker exited prematurely while waiting for anchor sync: ${workerLogs.formatSummary()}`
        );
      }
      const aRes = await fetch(`${workerUrl}/local/memory/anchors`);
      if (aRes.ok) {
        const parsed = (await aRes.json()) as {
          revision: string | null;
          topicCategories: string[];
          timelineDates: string[];
          skills: string[];
        };
        anchors = parsed;
        if (parsed.revision === 'rev_0001') break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(anchors?.revision).toBe('rev_0001');
    expect(anchors?.topicCategories).toContain('pitfalls');

    const postSyncStatus = (await (
      await fetch(`${workerUrl}/local/status`)
    ).json()) as { currentRevision: string | null };
    expect(postSyncStatus.currentRevision).toBe('rev_0001');

    // Restart Master and verify device & revision persist
    await stopChild(masterProc);
    masterInstance = spawnMaster();
    masterProc = masterInstance.proc;
    await waitForHttpOk(
      `${masterUrl}/health`,
      15000,
      undefined,
      masterProc,
      masterInstance.logs
    );

    const nodesRes = await fetch(`${masterUrl}/api/admin/nodes`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(nodesRes.status).toBe(200);
    const nodesJson = (await nodesRes.json()) as {
      currentRevision: string | null;
      devices: Array<{ machineId: string }>;
    };
    expect(nodesJson.currentRevision).toBe('rev_0001');
    expect(nodesJson.devices.some((d) => d.machineId === 'm_cli_test_01')).toBe(
      true
    );
  });

  it('serves and executes memory_* tools over real stdio JSON-RPC in worker-daemon/dist/cli.js mcp mode', async () => {
    const workerCli = path.join(
      ROOT_DIR,
      'packages',
      'worker-daemon',
      'dist',
      'cli.js'
    );
    const sandboxRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'lan-mem-mcp-stdio-')
    );
    const fakeHome = path.join(sandboxRoot, 'fake-home');
    const workerDataDir = path.join(sandboxRoot, 'worker-data');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(workerDataDir, { recursive: true });

    const closedPort = await getFreePort();
    const mcpProc = spawn(process.execPath, [workerCli, 'mcp'], {
      cwd: sandboxRoot,
      env: buildCleanSandboxEnv({
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        MEMD_MACHINE_ID: 'm_mcp_stdio_01',
        MEMD_DATA_DIR: workerDataDir,
        MEMD_URL: `http://127.0.0.1:${closedPort}`, // intentionally offline -> exercises disk fallback cleanly
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderrBuf = '';
    mcpProc.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-4096);
    });

    cleanups.push(async () => {
      await stopChild(mcpProc);
      await rmDirWithRetry(sandboxRoot);
    });

    const responses = new Map<number, Record<string, unknown>>();
    let buffer = '';
    mcpProc.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (typeof msg.id === 'number') {
            responses.set(msg.id, msg);
          }
        } catch {
          // ignore non-json noise
        }
      }
    });

    const sendRpc = (msg: Record<string, unknown>) => {
      mcpProc.stdin?.write(`${JSON.stringify(msg)}\n`);
    };

    const waitResponse = async (id: number) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (responses.has(id)) return responses.get(id)!;
        if (mcpProc.exitCode !== null || mcpProc.signalCode !== null) {
          throw new Error(
            `MCP stdio process exited prematurely (code=${mcpProc.exitCode}): ${stderrBuf}`
          );
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(
        `Timed out waiting for MCP JSON-RPC response id=${id} (stderr=${stderrBuf})`
      );
    };

    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'vitest-mcp-check', version: '1.0.0' },
      },
    });

    const initResp = await waitResponse(1);
    expect(initResp.result).toBeDefined();

    sendRpc({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    sendRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {},
    });

    const listResp = await waitResponse(2);
    const tools = (
      listResp.result as { tools?: Array<{ name: string }> } | undefined
    )?.tools;
    const names = (tools ?? []).map((t) => t.name);

    expect(names).toEqual(
      expect.arrayContaining([
        'memory_list_anchors',
        'memory_scan_summaries',
        'memory_load_curated',
        'memory_trace_raw',
        'memory_read_page',
        'memory_propose_learning',
      ])
    );
    expect(names.length).toBe(6);

    // Execute a real tool call over stdio (offline disk fallback)
    sendRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'memory_list_anchors',
        arguments: {},
      },
    });
    const callResp = await waitResponse(3);
    const callResult = callResp.result as {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
    };
    expect(callResult?.isError).not.toBe(true);
    const textPayload = callResult?.content?.[0]?.text ?? '';
    const parsedAnchors = JSON.parse(textPayload) as {
      revision: string | null;
      skills: string[];
    };
    expect(parsedAnchors.revision).toBeNull();
    expect(Array.isArray(parsedAnchors.skills)).toBe(true);
  });
});
