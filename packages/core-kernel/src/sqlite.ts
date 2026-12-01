import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface HardenedSqliteOptions {
  dbPath: string;
  busyTimeoutMs?: number;
}

/**
 * C15: Hardened SQLite wrapper using Node 22 built-in node:sqlite.
 * Enforces WAL + synchronous=FULL + busy_timeout, plus rolling hot backup via VACUUM INTO.
 */
export class HardenedSqlite {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(options: HardenedSqliteOptions) {
    this.dbPath = options.dbPath;
    if (options.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(options.dbPath);
    const busyTimeout = options.busyTimeoutMs ?? 5000;
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = FULL;');
    this.db.exec(`PRAGMA busy_timeout = ${Math.floor(busyTimeout)};`);
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  public getPragmas(): {
    journalMode: string;
    synchronous: number;
    busyTimeout: number;
  } {
    const jm = this.db.prepare('PRAGMA journal_mode;').get() as Record<
      string,
      unknown
    >;
    const sync = this.db.prepare('PRAGMA synchronous;').get() as Record<
      string,
      unknown
    >;
    const bt = this.db.prepare('PRAGMA busy_timeout;').get() as Record<
      string,
      unknown
    >;
    return {
      journalMode: String(Object.values(jm)[0] ?? ''),
      synchronous: Number(Object.values(sync)[0] ?? 0),
      busyTimeout: Number(Object.values(bt)[0] ?? 0),
    };
  }

  /**
   * Online hot backup via SQLite VACUUM INTO + rolling retention (default 7 days / 7 files).
   */
  public hotBackup(backupDir: string, retainCount = 7): string {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19);
    const targetFile = path.join(backupDir, `backup-${stamp}.db`);
    if (fs.existsSync(targetFile)) {
      fs.unlinkSync(targetFile);
    }
    const escaped = targetFile.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);

    // Rolling retention
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith('backup-') && f.endsWith('.db'))
      .sort();
    while (files.length > retainCount) {
      const oldest = files.shift();
      if (oldest) {
        try {
          fs.unlinkSync(path.join(backupDir, oldest));
        } catch {
          // ignore cleanup race
        }
      }
    }
    return targetFile;
  }

  public close(): void {
    this.db.close();
  }
}
