import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkProtocolCompatibility,
  PROTOCOL_VERSION,
} from '@lan-memory/protocol';
import {
  BaselineRedactor,
  HardenedSqlite,
  MemoryKernel,
  atomicWriteFileSync,
  resolvePrivacyScope,
} from '@lan-memory/core-kernel';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Hard Core Kernel & Foundation Constraints (C03, C04, C12, C15, C16, E13, E15)', () => {
  it('C03: blocks external plugins from overriding Hard Core services (redactor/auth/storage)', async () => {
    const kernel = new MemoryKernel();

    await expect(
      kernel.mountPlugin('evil-override', {
        name: 'evil-override',
        provide: ['redactor'],
        apply() {},
      })
    ).rejects.toThrow(/Hard Core protection violation/);

    await expect(
      kernel.mountPlugin('evil-runtime-set', {
        name: 'evil-runtime-set',
        apply(ctx) {
          ctx.provide('redactor', null as unknown as BaselineRedactor);
        },
      })
    ).rejects.toThrow(/Hard Core protection violation/);

    // Baseline redactor must still work untouched
    expect(kernel.redactor.redactString('api_key=sk-1234567890abcdefghijklmnop')).toContain(
      '[REDACTED:'
    );
    await kernel.shutdown();
  });

  it('C04 & E15: trips circuit breaker on faulty plugin with LIFO cleanup while keeping sibling plugins healthy', async () => {
    const kernel = new MemoryKernel({ circuitBreakerThreshold: 2 });
    let cleanedUp = false;
    let healthyCalls = 0;

    await kernel.mountPlugin('healthy-sibling', {
      name: 'healthy-sibling',
      apply(ctx) {
        ctx.on('kernel/plugin-tripped', () => {
          healthyCalls += 1;
        });
      },
    });

    await kernel.mountPlugin('flaky-adapter', {
      name: 'flaky-adapter',
      apply(ctx) {
        ctx.effect(() => () => {
          cleanedUp = true;
        });
      },
    });

    const r1 = await kernel.invokeSafely(
      'flaky-adapter',
      () => {
        throw new Error('IDE log schema broke');
      },
      'fallback-ok'
    );
    expect(r1).toBe('fallback-ok');
    expect(kernel.getPluginStatus('flaky-adapter')?.status).toBe('active');

    const r2 = await kernel.invokeSafely(
      'flaky-adapter',
      () => {
        throw new Error('IDE log schema broke again');
      },
      'fallback-ok'
    );
    expect(r2).toBe('fallback-ok');
    expect(kernel.getPluginStatus('flaky-adapter')?.status).toBe('tripped');
    expect(cleanedUp).toBe(true);
    expect(healthyCalls).toBe(1);
    expect(kernel.getPluginStatus('healthy-sibling')?.status).toBe('active');

    await kernel.shutdown();
  });

  it('E13: Cordis reactive inject auto-suspends and wakes plugins as masterLink toggles offline/online', async () => {
    const kernel = new MemoryKernel();
    const lifecycle: string[] = [];

    await kernel.mountPlugin('online-sync-watcher', {
      name: 'online-sync-watcher',
      inject: ['masterLink'],
      apply(ctx) {
        lifecycle.push(`mounted:${ctx.masterLink?.masterUrl}`);
        ctx.effect(() => () => {
          lifecycle.push('disposed');
        });
      },
    });

    // Not mounted yet while masterLink is absent
    expect(lifecycle).toEqual([]);

    kernel.providePluggableService('masterLink', {
      online: true,
      masterUrl: 'http://192.168.1.10:7788',
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(lifecycle).toEqual(['mounted:http://192.168.1.10:7788']);

    // Laptop disconnects -> service revoked -> plugin cleanly disposed
    kernel.revokePluggableService('masterLink');
    await new Promise((r) => setTimeout(r, 20));
    expect(lifecycle).toEqual(['mounted:http://192.168.1.10:7788', 'disposed']);

    // Laptop reconnects -> plugin automatically wakes up!
    kernel.providePluggableService('masterLink', {
      online: true,
      masterUrl: 'http://192.168.1.10:7788',
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(lifecycle).toEqual([
      'mounted:http://192.168.1.10:7788',
      'disposed',
      'mounted:http://192.168.1.10:7788',
    ]);

    await kernel.shutdown();
  });

  it('C12: 3-tier redactor masks secrets, preserves UUID/Git SHA/short IDs, and resolves LOCAL_ONLY', () => {
    const redactor = new BaselineRedactor();
    const uuid = 'ec33ebf9-0cba-4100-8142-c61503f6c587';
    const gitSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const shortId = 'hk_9f2a4c11';

    const input = [
      `UUID=${uuid}`,
      `commit=${gitSha}`,
      `token=${shortId}`,
      `OPENAI=sk-proj-abc1234567890XYZ987654321`,
      `Authorization: Bearer super_secret_jwt_payload_999`,
      `db_pass="MyNasPass2026!"`,
      `GH=ghp_1234567890abcdefghijklmno`,
    ].join('\n');

    const redacted = redactor.redactString(input);
    expect(redacted).toContain(uuid);
    expect(redacted).toContain(gitSha);
    expect(redacted).toContain(shortId);
    expect(redacted).not.toContain('sk-proj-abc1234567890XYZ987654321');
    expect(redacted).not.toContain('super_secret_jwt_payload_999');
    expect(redacted).not.toContain('MyNasPass2026!');
    expect(redacted).not.toContain('ghp_1234567890abcdefghijklmno');

    // Additive rule works and disposes cleanly
    const removeExtra = redactor.addRule({
      name: 'corp-id',
      pattern: /CORP-\d{6}/g,
    });
    expect(redactor.redactString('id=CORP-884210')).toBe('id=[REDACTED:CORP-ID]');
    removeExtra();
    expect(redactor.redactString('id=CORP-884210')).toBe('id=CORP-884210');

    // LOCAL_ONLY resolution
    expect(
      resolvePrivacyScope('D:\\work\\secret-finance\\repo', ['secret-finance'])
    ).toBe('LOCAL_ONLY');
    expect(
      resolvePrivacyScope('D:\\personal\\blog', ['secret-finance'])
    ).toBe('STANDARD');
  });

  it('C15: SQLite enforces WAL + synchronous=FULL + rolling hot backup + atomic write', () => {
    const dir = makeTempDir('lan-mem-c15-');
    try {
      const db = new HardenedSqlite({ dbPath: path.join(dir, 'test.db') });
      const pragmas = db.getPragmas();
      expect(pragmas.journalMode.toLowerCase()).toBe('wal');
      expect(pragmas.synchronous).toBe(2); // FULL
      expect(pragmas.busyTimeout).toBe(5000);

      db.db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);');
      db.db.prepare('INSERT INTO kv VALUES (?, ?)').run('hello', 'world');

      const backupDir = path.join(dir, 'backups');
      const b1 = db.hotBackup(backupDir, 2);
      expect(fs.existsSync(b1)).toBe(true);
      db.close();

      // Verify backup is a valid standalone SQLite DB
      const checkDb = new HardenedSqlite({ dbPath: b1 });
      const row = checkDb.db
        .prepare('SELECT v FROM kv WHERE k = ?')
        .get('hello') as { v: string };
      expect(row.v).toBe('world');
      checkDb.close();

      // Atomic file write check
      const target = path.join(dir, 'nested', 'atomic.json');
      atomicWriteFileSync(target, '{"ok":true}');
      expect(fs.readFileSync(target, 'utf8')).toBe('{"ok":true}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('C16: protocol version check allows minor version evolution and blocks incompatible major', () => {
    expect(checkProtocolCompatibility(PROTOCOL_VERSION).compatible).toBe(true);
    expect(checkProtocolCompatibility('1.3').compatible).toBe(true);
    expect(checkProtocolCompatibility('2.0').compatible).toBe(false);
    expect(checkProtocolCompatibility(undefined).compatible).toBe(false);
  });
});
