import fs from 'node:fs';
import path from 'node:path';
import type {
  EventRecord,
  EvidenceRef,
  IngestBatchRequest,
  IngestBatchResponse,
  LinkState,
  MemoryHitRecord,
  PagingSnapshotRecord,
  StoredEventEnvelope,
} from '@lan-memory/protocol';
import {
  isSafeIdSegment,
  validateEventRecord,
} from '@lan-memory/protocol';
import {
  HardenedSqlite,
  assertContainedPath,
  atomicWriteFileSync,
  formatLocalDate,
} from '@lan-memory/core-kernel';

const ISO_DAY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export type SessionLifecycleState = 'open' | 'archived' | 'deleted';

export interface SessionLifecycleRecord {
  sessionKey: string;
  machineId: string;
  sessionId: string;
  state: SessionLifecycleState;
  source: string;
  note?: string;
  updatedAt: string;
}

export function resolveSafeEventDay(
  rawTimestamp: string | undefined,
  fallbackIso: string
): string {
  const trimmed = String(rawTimestamp ?? '').trim();
  if (ISO_DAY_REGEX.test(trimmed)) {
    return trimmed;
  }
  if (trimmed) {
    const parsedMs = Date.parse(trimmed);
    if (Number.isFinite(parsedMs)) {
      return formatLocalDate(new Date(parsedMs));
    }
  }
  const fallbackMs = Date.parse(fallbackIso);
  if (Number.isFinite(fallbackMs)) {
    return formatLocalDate(new Date(fallbackMs));
  }
  return formatLocalDate();
}

/**
 * E06 & C06 & C15:
 * Master Append-Only Raw Archiver + Non-Blocking Causal Stitcher.
 * - Strictly isolates raw files by raw/{machineId}/{YYYY-MM-DD}/{sessionId}/events/{eventId}.json
 * - Never blocks on missing upstream events; marks PENDING_LINK and auto-stitches upon late arrival.
 * - Also records context paging snapshots (paging_snapshots.jsonl) and memory hits.
 */
export class CausalEventStore {
  constructor(
    private readonly sqlite: HardenedSqlite,
    private readonly rawDir: string
  ) {
    fs.mkdirSync(this.rawDir, { recursive: true });
    this.sqlite.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        host_seq INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        machine_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        head_id TEXT,
        tail_id TEXT,
        tail_status TEXT NOT NULL,
        link_state TEXT NOT NULL,
        agent_type TEXT NOT NULL,
        model_id TEXT NOT NULL,
        privacy_scope TEXT NOT NULL,
        has_error INTEGER NOT NULL,
        retry_count INTEGER NOT NULL,
        user_interrupted INTEGER NOT NULL,
        user_corrected INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        local_started_at TEXT NOT NULL,
        host_ingested_at TEXT NOT NULL,
        event_day TEXT NOT NULL,
        raw_path TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_tail ON events(tail_id);
      CREATE INDEX IF NOT EXISTS idx_events_head ON events(head_id);
      CREATE INDEX IF NOT EXISTS idx_events_day ON events(event_day);
      CREATE INDEX IF NOT EXISTS idx_events_ref ON events(machine_id, session_id, event_id);

      CREATE TABLE IF NOT EXISTS paging_snapshots (
        idempotency_key TEXT PRIMARY KEY,
        machine_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event_id TEXT,
        kind TEXT NOT NULL,
        page_id TEXT NOT NULL,
        summary TEXT,
        score REAL,
        hit INTEGER,
        token_estimate INTEGER,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS memory_hits (
        idempotency_key TEXT PRIMARY KEY,
        machine_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        skill_version TEXT,
        model_id TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_lifecycle (
        session_key TEXT PRIMARY KEY,
        machine_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        state TEXT NOT NULL,
        source TEXT NOT NULL,
        note TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_session_lifecycle_state ON session_lifecycle(state);
    `);
  }

  public ingestBatch(req: IngestBatchRequest): IngestBatchResponse {
    const acceptedIds: string[] = [];
    const duplicateIds: string[] = [];
    const hostSeqMap: Record<string, number> = {};
    const linkStates: Record<string, LinkState> = {};
    const stitchedIds: string[] = [];

    for (const event of req.events) {
      if (event.machineId !== req.machineId) {
        throw new Error(
          `Cross-machine write violation (C01): batch machineId "${req.machineId}" cannot write event for "${event.machineId}"`
        );
      }
      const errors = validateEventRecord(event);
      if (errors.length > 0) {
        throw new Error(
          `Invalid event "${event.idempotencyKey}": ${errors.join('; ')}`
        );
      }

      // Idempotency check (C05)
      const existing = this.sqlite.db
        .prepare(
          `SELECT host_seq, link_state FROM events WHERE idempotency_key = ?`
        )
        .get(event.idempotencyKey) as
        | { host_seq: number; link_state: LinkState }
        | undefined;

      if (existing) {
        duplicateIds.push(event.idempotencyKey);
        hostSeqMap[event.idempotencyKey] = existing.host_seq;
        linkStates[event.idempotencyKey] = existing.link_state;
        continue;
      }

      // Determine linkState non-blockingly (C06)
      let linkState: LinkState = 'ROOT';
      if (event.headId) {
        const upstream = this.sqlite.db
          .prepare(`SELECT host_seq FROM events WHERE tail_id = ? LIMIT 1`)
          .get(event.headId) as { host_seq: number } | undefined;
        linkState = upstream ? 'LINKED' : 'PENDING_LINK';
      }

      const nowIso = new Date().toISOString();
      const eventDay = resolveSafeEventDay(event.localStartedAt, nowIso);
      const relRawPath = `${event.machineId}/${eventDay}/${event.sessionId}/events/${event.eventId}.json`;
      const absRawPath = assertContainedPath(this.rawDir, relRawPath);
      const metaRel = `${event.machineId}/${eventDay}/${event.sessionId}/session_meta.json`;
      const metaAbs = assertContainedPath(this.rawDir, metaRel);

      let hostSeq = 0;
      const newlyStitched: string[] = [];

      // Atomic raw/ write BEFORE SQLite COMMIT so DB never points to missing raw files (C15)
      this.sqlite.db.exec('BEGIN IMMEDIATE;');
      try {
        const insertRes = this.sqlite.db
          .prepare(
            `INSERT INTO events (
              idempotency_key, machine_id, session_id, event_id,
              head_id, tail_id, tail_status, link_state,
              agent_type, model_id, privacy_scope,
              has_error, retry_count, user_interrupted, user_corrected,
              duration_ms, local_started_at, host_ingested_at, event_day, raw_path
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            event.idempotencyKey,
            event.machineId,
            event.sessionId,
            event.eventId,
            event.headId,
            event.tailId,
            event.tailStatus,
            linkState,
            event.agentType,
            event.modelId,
            event.privacyScope,
            event.signals.hasError ? 1 : 0,
            event.signals.retryCount,
            event.signals.userInterrupted ? 1 : 0,
            event.signals.userCorrected ? 1 : 0,
            event.durationMs,
            event.localStartedAt,
            nowIso,
            eventDay,
            relRawPath
          );

        hostSeq = Number(insertRes.lastInsertRowid);

        // Append-only atomic write to isolated raw directory BEFORE committing SQLite transaction
        const envelope: StoredEventEnvelope = {
          hostSeq,
          hostIngestedAt: nowIso,
          linkState,
          rawPath: relRawPath,
          event,
        };
        atomicWriteFileSync(absRawPath, JSON.stringify(envelope, null, 2));

        // Update session_meta.json atomically
        const meta = {
          machineId: event.machineId,
          sessionId: event.sessionId,
          lastEventId: event.eventId,
          lastTailId: event.tailId,
          lastTailStatus: event.tailStatus,
          agentType: event.agentType,
          modelId: event.modelId,
          privacyScope: event.privacyScope,
          updatedAt: nowIso,
        };
        atomicWriteFileSync(metaAbs, JSON.stringify(meta, null, 2));

        // Auto-stitch any previously PENDING_LINK downstream events waiting on this tailId!
        if (event.tailId) {
          const waitingRows = this.sqlite.db
            .prepare(
              `SELECT idempotency_key FROM events WHERE head_id = ? AND link_state = 'PENDING_LINK'`
            )
            .all(event.tailId) as Array<{ idempotency_key: string }>;
          if (waitingRows.length > 0) {
            this.sqlite.db
              .prepare(
                `UPDATE events SET link_state = 'LINKED' WHERE head_id = ? AND link_state = 'PENDING_LINK'`
              )
              .run(event.tailId);
            for (const w of waitingRows) {
              newlyStitched.push(w.idempotency_key);
            }
          }
        }

        this.sqlite.db.exec('COMMIT;');
      } catch (err) {
        try {
          this.sqlite.db.exec('ROLLBACK;');
        } catch {
          // ignore rollback race
        }
        throw err;
      }

      acceptedIds.push(event.idempotencyKey);
      hostSeqMap[event.idempotencyKey] = hostSeq;
      linkStates[event.idempotencyKey] = linkState;
      for (const s of newlyStitched) {
        stitchedIds.push(s);
      }
    }

    if (req.pagingSnapshots) {
      for (const snap of req.pagingSnapshots) {
        this.recordPagingSnapshot(req.machineId, snap);
      }
    }

    if (req.memoryHits) {
      for (const hit of req.memoryHits) {
        this.recordMemoryHit(req.machineId, hit);
      }
    }

    return {
      acceptedIds,
      duplicateIds,
      hostSeqMap,
      linkStates,
      stitchedIds,
    };
  }

  private recordPagingSnapshot(
    batchMachineId: string,
    snap: PagingSnapshotRecord
  ): void {
    if (snap.machineId !== batchMachineId) return;
    if (!isSafeIdSegment(snap.machineId) || !isSafeIdSegment(snap.sessionId)) {
      return;
    }
    const res = this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO paging_snapshots (
          idempotency_key, machine_id, session_id, event_id, kind,
          page_id, summary, score, hit, token_estimate, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snap.idempotencyKey,
        snap.machineId,
        snap.sessionId,
        snap.eventId ?? null,
        snap.kind,
        snap.pageId,
        snap.summary ?? null,
        snap.score ?? null,
        snap.hit === undefined ? null : snap.hit ? 1 : 0,
        snap.tokenEstimate ?? null,
        snap.timestamp
      );

    if (Number(res.changes) > 0) {
      const day = resolveSafeEventDay(snap.timestamp, new Date().toISOString());
      const rel = `${snap.machineId}/${day}/${snap.sessionId}/paging_snapshots.jsonl`;
      const abs = assertContainedPath(this.rawDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.appendFileSync(abs, `${JSON.stringify(snap)}\n`, 'utf8');
    }
  }

  private recordMemoryHit(
    batchMachineId: string,
    hit: MemoryHitRecord
  ): void {
    if (hit.machineId !== batchMachineId) return;
    this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO memory_hits (
          idempotency_key, machine_id, session_id, event_id,
          target_type, target_id, skill_version, model_id, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        hit.idempotencyKey,
        hit.machineId,
        hit.sessionId,
        hit.eventId,
        hit.targetType,
        hit.targetId,
        hit.skillVersion ?? null,
        hit.modelId,
        hit.timestamp
      );
  }

  public hasEvidenceRef(ref: EvidenceRef): boolean {
    const row = this.sqlite.db
      .prepare(
        `SELECT 1 FROM events WHERE machine_id = ? AND session_id = ? AND event_id = ? LIMIT 1`
      )
      .get(ref.machineId, ref.sessionId, ref.eventId);
    return Boolean(row);
  }

  public getEventEnvelope(
    machineId: string,
    sessionId: string,
    eventId: string
  ): StoredEventEnvelope | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT raw_path, link_state FROM events WHERE machine_id = ? AND session_id = ? AND event_id = ? LIMIT 1`
      )
      .get(machineId, sessionId, eventId) as
      | { raw_path: string; link_state: LinkState }
      | undefined;
    if (!row) return null;
    const abs = assertContainedPath(this.rawDir, row.raw_path);
    if (!fs.existsSync(abs)) return null;
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as StoredEventEnvelope;
    parsed.linkState = row.link_state;
    return parsed;
  }

  public resolveAttachTailId(ref?: EvidenceRef): string | null {
    if (!ref) return null;
    const row = this.sqlite.db
      .prepare(
        `SELECT tail_id FROM events WHERE machine_id = ? AND session_id = ? AND event_id = ? LIMIT 1`
      )
      .get(ref.machineId, ref.sessionId, ref.eventId) as
      | { tail_id: string | null }
      | undefined;
    return row?.tail_id ?? null;
  }

  /**
   * Reconstructs the full cross-machine causal chain containing the given event.
   */
  public getCausalChain(
    machineId: string,
    sessionId: string,
    eventId: string
  ): StoredEventEnvelope[] {
    const start = this.getEventEnvelope(machineId, sessionId, eventId);
    if (!start) return [];

    // Walk backward via headId
    const visited = new Set<string>([start.event.idempotencyKey]);
    const back: StoredEventEnvelope[] = [];
    let currentHead = start.event.headId;
    while (currentHead) {
      const prevRow = this.sqlite.db
        .prepare(
          `SELECT machine_id, session_id, event_id, idempotency_key FROM events WHERE tail_id = ? ORDER BY host_seq ASC LIMIT 1`
        )
        .get(currentHead) as
        | {
            machine_id: string;
            session_id: string;
            event_id: string;
            idempotency_key: string;
          }
        | undefined;
      if (!prevRow || visited.has(prevRow.idempotency_key)) break;
      visited.add(prevRow.idempotency_key);
      const env = this.getEventEnvelope(
        prevRow.machine_id,
        prevRow.session_id,
        prevRow.event_id
      );
      if (!env) break;
      back.unshift(env);
      currentHead = env.event.headId;
    }

    // Walk forward BFS via tailId (supports 1-to-many branches!)
    const forward: StoredEventEnvelope[] = [];
    const queue: string[] = [];
    if (start.event.tailId) queue.push(start.event.tailId);
    while (queue.length > 0) {
      const token = queue.shift()!;
      const nextRows = this.sqlite.db
        .prepare(
          `SELECT machine_id, session_id, event_id, idempotency_key FROM events WHERE head_id = ? ORDER BY host_seq ASC`
        )
        .all(token) as Array<{
        machine_id: string;
        session_id: string;
        event_id: string;
        idempotency_key: string;
      }>;
      for (const nr of nextRows) {
        if (visited.has(nr.idempotency_key)) continue;
        visited.add(nr.idempotency_key);
        const env = this.getEventEnvelope(
          nr.machine_id,
          nr.session_id,
          nr.event_id
        );
        if (env) {
          forward.push(env);
          if (env.event.tailId) queue.push(env.event.tailId);
        }
      }
    }

    return [...back, start, ...forward];
  }

  public getEventsByDay(day: string): StoredEventEnvelope[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT machine_id, session_id, event_id FROM events WHERE event_day = ? ORDER BY host_seq ASC`
      )
      .all(day) as Array<{
      machine_id: string;
      session_id: string;
      event_id: string;
    }>;
    const out: StoredEventEnvelope[] = [];
    for (const r of rows) {
      const env = this.getEventEnvelope(r.machine_id, r.session_id, r.event_id);
      if (env) out.push(env);
    }
    return out;
  }

  public getPagingSnapshotsBySession(
    machineId: string,
    sessionId: string
  ): PagingSnapshotRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT idempotency_key, machine_id, session_id, event_id, kind, page_id, summary, score, hit, token_estimate, timestamp
         FROM paging_snapshots WHERE machine_id = ? AND session_id = ? ORDER BY timestamp ASC`
      )
      .all(machineId, sessionId) as Array<{
      idempotency_key: string;
      machine_id: string;
      session_id: string;
      event_id: string | null;
      kind: 'fold' | 'prefetch' | 'recall';
      page_id: string;
      summary: string | null;
      score: number | null;
      hit: number | null;
      token_estimate: number | null;
      timestamp: string;
    }>;
    return rows.map((r) => ({
      idempotencyKey: r.idempotency_key,
      machineId: r.machine_id,
      sessionId: r.session_id,
      eventId: r.event_id ?? undefined,
      kind: r.kind,
      pageId: r.page_id,
      summary: r.summary ?? undefined,
      score: r.score ?? undefined,
      hit: r.hit === null ? undefined : r.hit === 1,
      tokenEstimate: r.token_estimate ?? undefined,
      timestamp: r.timestamp,
    }));
  }

  public listPendingLinkKeys(): string[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT idempotency_key FROM events WHERE link_state = 'PENDING_LINK' ORDER BY host_seq ASC`
      )
      .all() as Array<{ idempotency_key: string }>;
    return rows.map((r) => r.idempotency_key);
  }

  public listStalePendingLinkEvents(olderThanMs: number): Array<{
    idempotencyKey: string;
    machineId: string;
    sessionId: string;
    eventId: string;
    headId: string;
    hostIngestedAt: string;
  }> {
    const cutoffIso = new Date(Date.now() - Math.max(0, olderThanMs)).toISOString();
    const rows = this.sqlite.db
      .prepare(
        `SELECT idempotency_key, machine_id, session_id, event_id, head_id, host_ingested_at
         FROM events
         WHERE link_state = 'PENDING_LINK' AND head_id IS NOT NULL AND host_ingested_at <= ?
         ORDER BY host_seq ASC LIMIT 50`
      )
      .all(cutoffIso) as Array<{
      idempotency_key: string;
      machine_id: string;
      session_id: string;
      event_id: string;
      head_id: string;
      host_ingested_at: string;
    }>;
    return rows.map((r) => ({
      idempotencyKey: r.idempotency_key,
      machineId: r.machine_id,
      sessionId: r.session_id,
      eventId: r.event_id,
      headId: r.head_id,
      hostIngestedAt: r.host_ingested_at,
    }));
  }

  public listEventDays(limit = 60): string[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT DISTINCT event_day FROM events ORDER BY event_day DESC LIMIT ?`
      )
      .all(limit) as Array<{ event_day: string }>;
    return rows.map((r) => r.event_day);
  }

  public getStatsSummary(): {
    totalEvents: number;
    todayEvents: number;
    pendingLinks: number;
  } {
    const today = formatLocalDate();
    const row = this.sqlite.db
      .prepare(
        `SELECT
           COUNT(*) AS totalEvents,
           SUM(CASE WHEN event_day = ? THEN 1 ELSE 0 END) AS todayEvents,
           SUM(CASE WHEN link_state = 'PENDING_LINK' THEN 1 ELSE 0 END) AS pendingLinks
         FROM events`
      )
      .get(today) as {
      totalEvents: number | null;
      todayEvents: number | null;
      pendingLinks: number | null;
    };
    return {
      totalEvents: Number(row.totalEvents ?? 0),
      todayEvents: Number(row.todayEvents ?? 0),
      pendingLinks: Number(row.pendingLinks ?? 0),
    };
  }

  public getObservabilitySummary(daysCount = 14): {
    totalEvents: number;
    todayEvents: number;
    errorEvents: number;
    userCorrectedEvents: number;
    localOnlyEvents: number;
    pendingLinks: number;
    distilledEvents: number;
    pagingSnapshots: {
      total: number;
      fold: number;
      prefetch: number;
      recall: number;
    };
    memoryHitsTotal: number;
    byAgentType: Array<{
      agentType: string;
      total: number;
      today: number;
      errors: number;
    }>;
    byMachine: Array<{
      machineId: string;
      total: number;
      today: number;
      errors: number;
    }>;
    dailyTrend: Array<{
      day: string;
      total: number;
      errors: number;
      antigravity: number;
      dsh: number;
      learn: number;
      other: number;
    }>;
  } {
    const safeDays = Math.min(30, Math.max(1, Math.floor(daysCount)));
    const today = formatLocalDate();

    const totals = this.sqlite.db
      .prepare(
        `SELECT
           COUNT(*) AS totalEvents,
           SUM(CASE WHEN event_day = ? THEN 1 ELSE 0 END) AS todayEvents,
           SUM(CASE WHEN has_error = 1 THEN 1 ELSE 0 END) AS errorEvents,
           SUM(CASE WHEN user_corrected = 1 THEN 1 ELSE 0 END) AS userCorrectedEvents,
           SUM(CASE WHEN privacy_scope = 'LOCAL_ONLY' THEN 1 ELSE 0 END) AS localOnlyEvents,
           SUM(CASE WHEN link_state = 'PENDING_LINK' THEN 1 ELSE 0 END) AS pendingLinks
         FROM events`
      )
      .get(today) as Record<string, number | null>;

    // Safely query distilled_events only if SleepDistiller has created the table
    let distilledEvents = 0;
    const hasDistilledTable = this.sqlite.db
      .prepare(
        `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'distilled_events' LIMIT 1`
      )
      .get();
    if (hasDistilledTable) {
      const distRow = this.sqlite.db
        .prepare(`SELECT COUNT(*) AS cnt FROM distilled_events`)
        .get() as { cnt: number | null };
      distilledEvents = Number(distRow.cnt ?? 0);
    }

    const pagingRow = this.sqlite.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN kind = 'fold' THEN 1 ELSE 0 END) AS fold,
           SUM(CASE WHEN kind = 'prefetch' THEN 1 ELSE 0 END) AS prefetch,
           SUM(CASE WHEN kind = 'recall' THEN 1 ELSE 0 END) AS recall
         FROM paging_snapshots`
      )
      .get() as Record<string, number | null>;

    const hitsRow = this.sqlite.db
      .prepare(`SELECT COUNT(*) AS cnt FROM memory_hits`)
      .get() as { cnt: number | null };

    const agentRows = this.sqlite.db
      .prepare(
        `SELECT
           agent_type AS agentType,
           COUNT(*) AS total,
           SUM(CASE WHEN event_day = ? THEN 1 ELSE 0 END) AS today,
           SUM(CASE WHEN has_error = 1 THEN 1 ELSE 0 END) AS errors
         FROM events
         GROUP BY agent_type
         ORDER BY total DESC, agent_type ASC`
      )
      .all(today) as Array<{
      agentType: string;
      total: number | null;
      today: number | null;
      errors: number | null;
    }>;

    const machineRows = this.sqlite.db
      .prepare(
        `SELECT
           machine_id AS machineId,
           COUNT(*) AS total,
           SUM(CASE WHEN event_day = ? THEN 1 ELSE 0 END) AS today,
           SUM(CASE WHEN has_error = 1 THEN 1 ELSE 0 END) AS errors
         FROM events
         GROUP BY machine_id
         ORDER BY total DESC, machine_id ASC`
      )
      .all(today) as Array<{
      machineId: string;
      total: number | null;
      today: number | null;
      errors: number | null;
    }>;

    // Build continuous local date series for the last `safeDays` days
    const now = new Date();
    const daySlots: string[] = [];
    for (let i = safeDays - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      daySlots.push(formatLocalDate(d));
    }
    const minDay = daySlots[0];

    const trendRows = this.sqlite.db
      .prepare(
        `SELECT
           event_day AS day,
           COUNT(*) AS total,
           SUM(CASE WHEN has_error = 1 THEN 1 ELSE 0 END) AS errors,
           SUM(CASE WHEN agent_type = 'antigravity' THEN 1 ELSE 0 END) AS antigravity,
           SUM(CASE WHEN agent_type = 'dsh' THEN 1 ELSE 0 END) AS dsh,
           SUM(CASE WHEN agent_type IN ('learn', 'explicit-learn') THEN 1 ELSE 0 END) AS learn,
           SUM(CASE WHEN agent_type NOT IN ('antigravity', 'dsh', 'learn', 'explicit-learn') THEN 1 ELSE 0 END) AS other
         FROM events
         WHERE event_day >= ?
         GROUP BY event_day`
      )
      .all(minDay) as Array<{
      day: string;
      total: number | null;
      errors: number | null;
      antigravity: number | null;
      dsh: number | null;
      learn: number | null;
      other: number | null;
    }>;

    const trendMap = new Map(trendRows.map((r) => [r.day, r]));
    const dailyTrend = daySlots.map((day) => {
      const r = trendMap.get(day);
      return {
        day,
        total: Number(r?.total ?? 0),
        errors: Number(r?.errors ?? 0),
        antigravity: Number(r?.antigravity ?? 0),
        dsh: Number(r?.dsh ?? 0),
        learn: Number(r?.learn ?? 0),
        other: Number(r?.other ?? 0),
      };
    });

    return {
      totalEvents: Number(totals.totalEvents ?? 0),
      todayEvents: Number(totals.todayEvents ?? 0),
      errorEvents: Number(totals.errorEvents ?? 0),
      userCorrectedEvents: Number(totals.userCorrectedEvents ?? 0),
      localOnlyEvents: Number(totals.localOnlyEvents ?? 0),
      pendingLinks: Number(totals.pendingLinks ?? 0),
      distilledEvents,
      pagingSnapshots: {
        total: Number(pagingRow.total ?? 0),
        fold: Number(pagingRow.fold ?? 0),
        prefetch: Number(pagingRow.prefetch ?? 0),
        recall: Number(pagingRow.recall ?? 0),
      },
      memoryHitsTotal: Number(hitsRow.cnt ?? 0),
      byAgentType: agentRows.map((r) => ({
        agentType: r.agentType,
        total: Number(r.total ?? 0),
        today: Number(r.today ?? 0),
        errors: Number(r.errors ?? 0),
      })),
      byMachine: machineRows.map((r) => ({
        machineId: r.machineId,
        total: Number(r.total ?? 0),
        today: Number(r.today ?? 0),
        errors: Number(r.errors ?? 0),
      })),
      dailyTrend,
    };
  }

  public queryEvents(filters: {
    day?: string;
    machineId?: string;
    agentType?: string;
    onlyErrors?: boolean;
    onlyLocalOnly?: boolean;
    onlyPendingLink?: boolean;
    q?: string;
    beforeSeq?: number;
    limit?: number;
  }): StoredEventEnvelope[] {
    return this.queryEventsPage(filters).events;
  }

  public queryEventsPage(filters: {
    day?: string;
    machineId?: string;
    agentType?: string;
    onlyErrors?: boolean;
    onlyLocalOnly?: boolean;
    onlyPendingLink?: boolean;
    q?: string;
    beforeSeq?: number;
    limit?: number;
  }): {
    events: StoredEventEnvelope[];
    hasMore: boolean;
    oldestSeq: number | null;
  } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filters.day) {
      clauses.push('event_day = ?');
      params.push(filters.day);
    }
    if (filters.machineId) {
      clauses.push('machine_id = ?');
      params.push(filters.machineId);
    }
    if (filters.agentType) {
      if (filters.agentType === 'explicit-learn' || filters.agentType === 'learn') {
        clauses.push(`agent_type IN ('learn', 'explicit-learn')`);
      } else {
        clauses.push('agent_type = ?');
        params.push(filters.agentType);
      }
    }
    if (filters.onlyErrors) {
      clauses.push('has_error = 1');
    }
    if (filters.onlyLocalOnly) {
      clauses.push(`privacy_scope = 'LOCAL_ONLY'`);
    }
    if (filters.onlyPendingLink) {
      clauses.push(`link_state = 'PENDING_LINK'`);
    }
    if (
      filters.beforeSeq !== undefined &&
      Number.isFinite(filters.beforeSeq) &&
      filters.beforeSeq > 0
    ) {
      clauses.push('host_seq < ?');
      params.push(Math.floor(filters.beforeSeq));
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(400, Math.max(1, filters.limit ?? 80));
    const searchQuery = filters.q?.trim().toLowerCase() ?? '';
    const sqlLimit = searchQuery ? Math.min(600, limit * 5 + 1) : limit + 1;
    params.push(sqlLimit);

    const rows = this.sqlite.db
      .prepare(
        `SELECT host_seq, machine_id, session_id, event_id FROM events ${where} ORDER BY host_seq DESC LIMIT ?`
      )
      .all(...params) as Array<{
      host_seq: number;
      machine_id: string;
      session_id: string;
      event_id: string;
    }>;

    const out: StoredEventEnvelope[] = [];
    let hasMore = false;
    let lastScannedSeq: number | null = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      lastScannedSeq = r.host_seq;
      const env = this.getEventEnvelope(r.machine_id, r.session_id, r.event_id);
      if (!env) continue;
      if (searchQuery) {
        const e = env.event;
        const haystack = [
          e.machineId,
          e.sessionId,
          e.eventId,
          e.agentType,
          e.modelId,
          e.capturedBy,
          e.workspaceTag ?? '',
          ...e.steps.flatMap((s) => [
            s.toolName ?? '',
            s.errorMessage ?? '',
            s.contentRedacted ?? '',
          ]),
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(searchQuery)) continue;
      }
      if (out.length >= limit) {
        hasMore = true;
        break;
      }
      out.push(env);
    }
    if (!hasMore && searchQuery && rows.length >= sqlLimit) {
      hasMore = true;
    }
    const oldestSeq =
      out.length > 0
        ? out.reduce((min, item) => Math.min(min, item.hostSeq), out[0].hostSeq)
        : lastScannedSeq;
    return { events: out, hasMore, oldestSeq };
  }

  public setSessionLifecycle(opts: {
    machineId: string;
    sessionId: string;
    state: SessionLifecycleState;
    source?: string;
    note?: string;
  }): SessionLifecycleRecord {
    const machineId = String(opts.machineId ?? '').trim();
    const sessionId = String(opts.sessionId ?? '').trim();
    if (!isSafeIdSegment(machineId) || !isSafeIdSegment(sessionId)) {
      throw new Error('Invalid machineId or sessionId for session lifecycle');
    }
    if (
      opts.state !== 'open' &&
      opts.state !== 'archived' &&
      opts.state !== 'deleted'
    ) {
      throw new Error(`Invalid session lifecycle state: ${String(opts.state)}`);
    }
    const sessionKey = `${machineId}/${sessionId}`;
    const source = String(opts.source ?? 'manual').trim().slice(0, 64) || 'manual';
    const note = opts.note ? String(opts.note).trim().slice(0, 300) : null;
    const updatedAt = new Date().toISOString();

    this.sqlite.db
      .prepare(
        `INSERT INTO session_lifecycle (
          session_key, machine_id, session_id, state, source, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_key) DO UPDATE SET
          state = excluded.state,
          source = excluded.source,
          note = excluded.note,
          updated_at = excluded.updated_at`
      )
      .run(sessionKey, machineId, sessionId, opts.state, source, note, updatedAt);

    return {
      sessionKey,
      machineId,
      sessionId,
      state: opts.state,
      source,
      note: note ?? undefined,
      updatedAt,
    };
  }

  public getSessionLifecycle(
    machineId: string,
    sessionId: string
  ): SessionLifecycleRecord | null {
    const key = `${machineId}/${sessionId}`;
    const row = this.sqlite.db
      .prepare(
        `SELECT session_key, machine_id, session_id, state, source, note, updated_at
         FROM session_lifecycle WHERE session_key = ?`
      )
      .get(key) as
      | {
          session_key: string;
          machine_id: string;
          session_id: string;
          state: SessionLifecycleState;
          source: string;
          note: string | null;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      sessionKey: row.session_key,
      machineId: row.machine_id,
      sessionId: row.session_id,
      state: row.state,
      source: row.source,
      note: row.note ?? undefined,
      updatedAt: row.updated_at,
    };
  }

  public getSessionLifecycleMap(
    sessionKeys?: string[]
  ): Record<string, SessionLifecycleRecord> {
    const out: Record<string, SessionLifecycleRecord> = {};
    if (sessionKeys && sessionKeys.length === 0) return out;

    const rows =
      sessionKeys && sessionKeys.length > 0
        ? (this.sqlite.db
            .prepare(
              `SELECT session_key, machine_id, session_id, state, source, note, updated_at
               FROM session_lifecycle
               WHERE session_key IN (${sessionKeys.map(() => '?').join(',')})`
            )
            .all(...sessionKeys) as Array<{
            session_key: string;
            machine_id: string;
            session_id: string;
            state: SessionLifecycleState;
            source: string;
            note: string | null;
            updated_at: string;
          }>)
        : (this.sqlite.db
            .prepare(
              `SELECT session_key, machine_id, session_id, state, source, note, updated_at
               FROM session_lifecycle`
            )
            .all() as Array<{
            session_key: string;
            machine_id: string;
            session_id: string;
            state: SessionLifecycleState;
            source: string;
            note: string | null;
            updated_at: string;
          }>);

    for (const r of rows) {
      out[r.session_key] = {
        sessionKey: r.session_key,
        machineId: r.machine_id,
        sessionId: r.session_id,
        state: r.state,
        source: r.source,
        note: r.note ?? undefined,
        updatedAt: r.updated_at,
      };
    }
    return out;
  }

  public listSoftDeletedSessionKeys(): Set<string> {
    const rows = this.sqlite.db
      .prepare(`SELECT session_key FROM session_lifecycle WHERE state = 'deleted'`)
      .all() as Array<{ session_key: string }>;
    return new Set(rows.map((r) => r.session_key));
  }

  public isSessionSoftDeleted(machineId: string, sessionId: string): boolean {
    const rec = this.getSessionLifecycle(machineId, sessionId);
    return rec?.state === 'deleted';
  }
}
