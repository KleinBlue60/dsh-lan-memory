import type {
  EventRecord,
  MemoryHitRecord,
  PagingSnapshotRecord,
  ProposalItem,
} from '@lan-memory/protocol';
import { HardenedSqlite } from '@lan-memory/core-kernel';

export interface DeadLetterEntry {
  idempotencyKey: string;
  payload: EventRecord;
  reason: string;
  failedAt: string;
}

export interface PersistedWatcherCursor {
  sessionId: string;
  transcriptPath: string;
  byteOffset: number;
  eventSeq: number;
  modelId: string;
  workspacePath?: string;
  updatedAt: string;
}

/**
 * E05 & C05: Local Worker SQLite WAL Outbox Queue.
 * - Every captured event, paging snapshot, memory hit, and offline /learn proposal lands on local disk FIRST.
 * - Isolates poison-pill HTTP 400 events into `outbox_dead_letters` so one bad event never wedges the queue.
 * - Persists `TranscriptWatcher` cursors (`watcher_cursors`) across memd restarts.
 */
export class LocalOutbox {
  public readonly sqlite: HardenedSqlite;

  constructor(dbPath: string) {
    this.sqlite = new HardenedSqlite({ dbPath });
    this.sqlite.db.exec(`
      CREATE TABLE IF NOT EXISTS outbox_events (
        idempotency_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        head_id TEXT,
        tail_id TEXT,
        created_at TEXT NOT NULL,
        acked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_events_acked ON outbox_events(acked, created_at);
      CREATE INDEX IF NOT EXISTS idx_outbox_events_tokens ON outbox_events(head_id, tail_id);

      CREATE TABLE IF NOT EXISTS outbox_paging (
        idempotency_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        acked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS outbox_hits (
        idempotency_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        acked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS outbox_dead_letters (
        idempotency_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        reason TEXT NOT NULL,
        failed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbox_proposals (
        proposal_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        acked INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS watcher_cursors (
        session_id TEXT PRIMARY KEY,
        transcript_path TEXT NOT NULL,
        byte_offset INTEGER NOT NULL DEFAULT 0,
        event_seq INTEGER NOT NULL DEFAULT 0,
        model_id TEXT NOT NULL DEFAULT 'auto',
        workspace_path TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  public enqueueEvent(event: EventRecord): void {
    this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO outbox_events (idempotency_key, payload_json, head_id, tail_id, created_at, acked)
         VALUES (?, ?, ?, ?, ?, 0)`
      )
      .run(
        event.idempotencyKey,
        JSON.stringify(event),
        event.headId,
        event.tailId,
        new Date().toISOString()
      );
  }

  public enqueuePagingSnapshot(snap: PagingSnapshotRecord): void {
    this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO outbox_paging (idempotency_key, payload_json, created_at, acked)
         VALUES (?, ?, ?, 0)`
      )
      .run(snap.idempotencyKey, JSON.stringify(snap), new Date().toISOString());
  }

  public enqueueMemoryHit(hit: MemoryHitRecord): void {
    this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO outbox_hits (idempotency_key, payload_json, created_at, acked)
         VALUES (?, ?, ?, 0)`
      )
      .run(hit.idempotencyKey, JSON.stringify(hit), new Date().toISOString());
  }

  public enqueueProposal(proposal: ProposalItem): void {
    this.sqlite.db
      .prepare(
        `INSERT OR REPLACE INTO outbox_proposals (proposal_id, payload_json, created_at, acked)
         VALUES (?, ?, ?, 0)`
      )
      .run(
        proposal.proposalId,
        JSON.stringify(proposal),
        new Date().toISOString()
      );
  }

  public getPendingProposals(limit = 20): ProposalItem[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT payload_json FROM outbox_proposals WHERE acked = 0 ORDER BY created_at ASC LIMIT ?`
      )
      .all(limit) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as ProposalItem);
  }

  public markProposalsAcked(proposalIds: string[]): void {
    const stmt = this.sqlite.db.prepare(
      `UPDATE outbox_proposals SET acked = 1 WHERE proposal_id = ?`
    );
    for (const id of proposalIds) stmt.run(id);
  }

  public getPendingBatch(limit = 50): {
    events: EventRecord[];
    pagingSnapshots: PagingSnapshotRecord[];
    memoryHits: MemoryHitRecord[];
  } {
    const eRows = this.sqlite.db
      .prepare(
        `SELECT payload_json FROM outbox_events WHERE acked = 0 ORDER BY created_at ASC LIMIT ?`
      )
      .all(limit) as Array<{ payload_json: string }>;
    const pRows = this.sqlite.db
      .prepare(
        `SELECT payload_json FROM outbox_paging WHERE acked = 0 ORDER BY created_at ASC LIMIT ?`
      )
      .all(limit) as Array<{ payload_json: string }>;
    const hRows = this.sqlite.db
      .prepare(
        `SELECT payload_json FROM outbox_hits WHERE acked = 0 ORDER BY created_at ASC LIMIT ?`
      )
      .all(limit) as Array<{ payload_json: string }>;

    return {
      events: eRows.map((r) => JSON.parse(r.payload_json) as EventRecord),
      pagingSnapshots: pRows.map(
        (r) => JSON.parse(r.payload_json) as PagingSnapshotRecord
      ),
      memoryHits: hRows.map((r) => JSON.parse(r.payload_json) as MemoryHitRecord),
    };
  }

  public markAcked(
    eventKeys: string[],
    pagingKeys: string[],
    hitKeys: string[]
  ): void {
    const markEvent = this.sqlite.db.prepare(
      `UPDATE outbox_events SET acked = 1 WHERE idempotency_key = ?`
    );
    for (const k of eventKeys) markEvent.run(k);

    const markPaging = this.sqlite.db.prepare(
      `UPDATE outbox_paging SET acked = 1 WHERE idempotency_key = ?`
    );
    for (const k of pagingKeys) markPaging.run(k);

    const markHit = this.sqlite.db.prepare(
      `UPDATE outbox_hits SET acked = 1 WHERE idempotency_key = ?`
    );
    for (const k of hitKeys) markHit.run(k);
  }

  /**
   * Moves poison-pill events rejected with HTTP 400 out of the active queue into `outbox_dead_letters`.
   */
  public moveEventsToDeadLetter(eventKeys: string[], reason: string): void {
    if (eventKeys.length === 0) return;
    const now = new Date().toISOString();
    const selectStmt = this.sqlite.db.prepare(
      `SELECT payload_json FROM outbox_events WHERE idempotency_key = ?`
    );
    const insertDlq = this.sqlite.db.prepare(
      `INSERT OR REPLACE INTO outbox_dead_letters (idempotency_key, payload_json, reason, failed_at)
       VALUES (?, ?, ?, ?)`
    );
    const delOutbox = this.sqlite.db.prepare(
      `DELETE FROM outbox_events WHERE idempotency_key = ?`
    );

    this.sqlite.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const key of eventKeys) {
        const row = selectStmt.get(key) as { payload_json: string } | undefined;
        if (row) {
          insertDlq.run(key, row.payload_json, reason.slice(0, 1000), now);
          delOutbox.run(key);
        }
      }
      this.sqlite.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.sqlite.db.exec('ROLLBACK;');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  public listDeadLetters(limit = 50): DeadLetterEntry[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT idempotency_key, payload_json, reason, failed_at
         FROM outbox_dead_letters ORDER BY failed_at DESC LIMIT ?`
      )
      .all(limit) as Array<{
      idempotency_key: string;
      payload_json: string;
      reason: string;
      failed_at: string;
    }>;
    return rows.map((r) => ({
      idempotencyKey: r.idempotency_key,
      payload: JSON.parse(r.payload_json) as EventRecord,
      reason: r.reason,
      failedAt: r.failed_at,
    }));
  }

  public getDeadLetterCount(): number {
    const row = this.sqlite.db
      .prepare(`SELECT COUNT(*) AS total FROM outbox_dead_letters`)
      .get() as { total: number };
    return Number(row.total ?? 0);
  }

  public getWatcherCursor(sessionId: string): PersistedWatcherCursor | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT session_id, transcript_path, byte_offset, event_seq, model_id, workspace_path, updated_at
         FROM watcher_cursors WHERE session_id = ? LIMIT 1`
      )
      .get(sessionId) as
      | {
          session_id: string;
          transcript_path: string;
          byte_offset: number;
          event_seq: number;
          model_id: string;
          workspace_path: string | null;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      sessionId: row.session_id,
      transcriptPath: row.transcript_path,
      byteOffset: Number(row.byte_offset ?? 0),
      eventSeq: Number(row.event_seq ?? 0),
      modelId: row.model_id || 'auto',
      workspacePath: row.workspace_path ?? undefined,
      updatedAt: row.updated_at,
    };
  }

  public saveWatcherCursor(cursor: Omit<PersistedWatcherCursor, 'updatedAt'>): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO watcher_cursors (
           session_id, transcript_path, byte_offset, event_seq, model_id, workspace_path, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           transcript_path = excluded.transcript_path,
           byte_offset = excluded.byte_offset,
           event_seq = excluded.event_seq,
           model_id = excluded.model_id,
           workspace_path = excluded.workspace_path,
           updated_at = excluded.updated_at`
      )
      .run(
        cursor.sessionId,
        cursor.transcriptPath,
        Math.max(0, Math.floor(cursor.byteOffset)),
        Math.max(0, Math.floor(cursor.eventSeq)),
        cursor.modelId || 'auto',
        cursor.workspacePath ?? null,
        new Date().toISOString()
      );
  }

  public deleteWatcherCursor(sessionId: string): void {
    this.sqlite.db
      .prepare(`DELETE FROM watcher_cursors WHERE session_id = ?`)
      .run(sessionId);
  }

  /** Prune old acknowledged entries so worker laptops never fill their disks. */
  public pruneAcked(keepRecent = 200): void {
    this.sqlite.db
      .prepare(
        `DELETE FROM outbox_events WHERE acked = 1 AND idempotency_key NOT IN (
          SELECT idempotency_key FROM outbox_events WHERE acked = 1 ORDER BY created_at DESC LIMIT ?
        )`
      )
      .run(keepRecent);
    this.sqlite.db.exec(`DELETE FROM outbox_paging WHERE acked = 1;`);
    this.sqlite.db.exec(`DELETE FROM outbox_hits WHERE acked = 1;`);
    this.sqlite.db.exec(`DELETE FROM outbox_proposals WHERE acked = 1;`);
  }

  public getPendingCount(): number {
    const row = this.sqlite.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM outbox_events WHERE acked = 0) +
                (SELECT COUNT(*) FROM outbox_paging WHERE acked = 0) +
                (SELECT COUNT(*) FROM outbox_hits WHERE acked = 0) +
                (SELECT COUNT(*) FROM outbox_proposals WHERE acked = 0) AS total`
      )
      .get() as { total: number };
    return Number(row.total ?? 0);
  }

  public hasQueuedToken(token: string): boolean {
    const row = this.sqlite.db
      .prepare(
        `SELECT 1 FROM outbox_events WHERE acked = 0 AND (head_id = ? OR tail_id = ?) LIMIT 1`
      )
      .get(token, token);
    return Boolean(row);
  }

  public close(): void {
    this.sqlite.close();
  }
}
