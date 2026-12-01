import crypto from 'node:crypto';
import type {
  NodeRole,
  PairIssueResponse,
  PairRedeemRequest,
  PairRedeemResponse,
} from '@lan-memory/protocol';
import {
  PROTOCOL_VERSION,
  checkProtocolCompatibility,
  isSafeIdSegment,
} from '@lan-memory/protocol';
import { HardenedSqlite } from './sqlite.js';
import { sha256Hex } from './atomic-fs.js';

export interface AuthDeviceRecord {
  machineId: string;
  role: NodeRole;
  relayPath: string[];
  tokenHash: string;
  revoked: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface AuthDeviceMeta extends Omit<AuthDeviceRecord, 'tokenHash'> {
  tokenFingerprint: string;
}

export interface PairingCodeMeta {
  codeFingerprint: string;
  createdAt: string;
  expiresAt: string;
  used: boolean;
  revoked: boolean;
  expired: boolean;
  status: 'active' | 'used' | 'revoked' | 'expired';
}

/**
 * C01 & C03: Hard-core LAN zero-trust device pairing & token verification.
 * Tokens are stored exclusively as SHA-256 hashes; each token is bound to a single machineId.
 */
export class DeviceAuthStore {
  constructor(private readonly sqlite: HardenedSqlite) {
    this.sqlite.db.exec(`
      CREATE TABLE IF NOT EXISTS pairing_codes (
        code_hash TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS devices (
        machine_id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        relay_path_json TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
    `);

    // Safe online schema migration for pre-existing SQLite databases lacking pairing_codes.revoked
    const cols = this.sqlite.db
      .prepare(`PRAGMA table_info(pairing_codes)`)
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'revoked')) {
      this.sqlite.db.exec(
        `ALTER TABLE pairing_codes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0`
      );
    }
  }

  public issuePairingCode(ttlSeconds = 600): PairIssueResponse {
    const code = `PAIR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
    this.sqlite.db
      .prepare(
        `INSERT INTO pairing_codes (code_hash, expires_at, used, created_at) VALUES (?, ?, 0, ?)`
      )
      .run(sha256Hex(code), expiresAt, now.toISOString());
    return { pairingCode: code, expiresAt };
  }

  public redeemPairingCode(
    req: PairRedeemRequest,
    masterId: string,
    currentRevision: string | null
  ): PairRedeemResponse {
    const compat = checkProtocolCompatibility(req.protocolVersion);
    if (!compat.compatible) {
      throw new Error(compat.reason ?? 'Incompatible protocol version');
    }
    if (!isSafeIdSegment(req.machineId)) {
      throw new Error(`Invalid machineId: ${req.machineId}`);
    }
    const codeHash = sha256Hex(req.pairingCode.trim());
    const row = this.sqlite.db
      .prepare(
        `SELECT code_hash, expires_at, used, revoked FROM pairing_codes WHERE code_hash = ?`
      )
      .get(codeHash) as
      | { code_hash: string; expires_at: string; used: number; revoked: number }
      | undefined;

    if (!row) {
      throw new Error('Invalid pairing code');
    }
    if (row.used !== 0) {
      throw new Error('Pairing code already used');
    }
    if (row.revoked !== 0) {
      throw new Error('Pairing code has been revoked');
    }
    if (Date.parse(row.expires_at) < Date.now()) {
      throw new Error('Pairing code expired');
    }

    const rawToken = `memt_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const role: NodeRole = req.role ?? 'worker';
    const relayPath =
      req.relayPath && req.relayPath.length > 0
        ? req.relayPath
        : [req.machineId];

    // Atomic compare-and-swap redemption (prevents concurrent reuse or post-revocation race)
    this.sqlite.db.exec('BEGIN IMMEDIATE;');
    try {
      const claimRes = this.sqlite.db
        .prepare(
          `UPDATE pairing_codes SET used = 1 WHERE code_hash = ? AND used = 0 AND revoked = 0`
        )
        .run(codeHash);

      if (Number(claimRes.changes) !== 1) {
        this.sqlite.db.exec('ROLLBACK;');
        throw new Error('Pairing code already used or revoked');
      }

      this.sqlite.db
        .prepare(
          `INSERT INTO devices (machine_id, role, relay_path_json, token_hash, revoked, created_at, revoked_at)
           VALUES (?, ?, ?, ?, 0, ?, NULL)
           ON CONFLICT(machine_id) DO UPDATE SET
             role = excluded.role,
             relay_path_json = excluded.relay_path_json,
             token_hash = excluded.token_hash,
             revoked = 0,
             revoked_at = NULL`
        )
        .run(req.machineId, role, JSON.stringify(relayPath), tokenHash, nowIso);

      this.sqlite.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.sqlite.db.exec('ROLLBACK;');
      } catch {
        // already rolled back
      }
      throw err;
    }

    return {
      machineId: req.machineId,
      token: rawToken,
      masterId,
      protocolVersion: PROTOCOL_VERSION,
      currentRevision,
    };
  }

  public verifyBearerToken(
    authHeader: string | undefined,
    claimedMachineId?: string
  ): { ok: true; device: AuthDeviceRecord } | { ok: false; reason: string } {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return { ok: false, reason: 'Missing Bearer token' };
    }
    const rawToken = authHeader.slice('Bearer '.length).trim();
    if (!rawToken) {
      return { ok: false, reason: 'Empty Bearer token' };
    }
    const hash = sha256Hex(rawToken);
    const row = this.sqlite.db
      .prepare(
        `SELECT machine_id, role, relay_path_json, token_hash, revoked, created_at, revoked_at
         FROM devices WHERE token_hash = ?`
      )
      .get(hash) as
      | {
          machine_id: string;
          role: NodeRole;
          relay_path_json: string;
          token_hash: string;
          revoked: number;
          created_at: string;
          revoked_at: string | null;
        }
      | undefined;

    if (!row) {
      return { ok: false, reason: 'Unknown device token' };
    }
    if (row.revoked !== 0) {
      return { ok: false, reason: 'Device token has been revoked' };
    }
    if (claimedMachineId && claimedMachineId !== row.machine_id) {
      return {
        ok: false,
        reason: `Machine ID spoofing blocked: token belongs to "${row.machine_id}", not "${claimedMachineId}"`,
      };
    }
    return {
      ok: true,
      device: {
        machineId: row.machine_id,
        role: row.role,
        relayPath: JSON.parse(row.relay_path_json) as string[],
        tokenHash: row.token_hash,
        revoked: false,
        createdAt: row.created_at,
        revokedAt: row.revoked_at,
      },
    };
  }

  public getTokenHash(machineId: string): string | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT token_hash FROM devices WHERE machine_id = ? AND revoked = 0 LIMIT 1`
      )
      .get(machineId) as { token_hash: string } | undefined;
    return row?.token_hash ?? null;
  }

  public revokeDevice(machineId: string): boolean {
    const res = this.sqlite.db
      .prepare(
        `UPDATE devices SET revoked = 1, revoked_at = ? WHERE machine_id = ?`
      )
      .run(new Date().toISOString(), machineId);
    return Number(res.changes) > 0;
  }

  public listDevices(): Omit<AuthDeviceRecord, 'tokenHash'>[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT machine_id, role, relay_path_json, revoked, created_at, revoked_at FROM devices ORDER BY created_at ASC`
      )
      .all() as Array<{
      machine_id: string;
      role: NodeRole;
      relay_path_json: string;
      revoked: number;
      created_at: string;
      revoked_at: string | null;
    }>;
    return rows.map((r) => ({
      machineId: r.machine_id,
      role: r.role,
      relayPath: JSON.parse(r.relay_path_json) as string[],
      revoked: r.revoked !== 0,
      createdAt: r.created_at,
      revokedAt: r.revoked_at,
    }));
  }

  public listDevicesWithMeta(): AuthDeviceMeta[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT machine_id, role, relay_path_json, token_hash, revoked, created_at, revoked_at FROM devices ORDER BY created_at ASC`
      )
      .all() as Array<{
      machine_id: string;
      role: NodeRole;
      relay_path_json: string;
      token_hash: string;
      revoked: number;
      created_at: string;
      revoked_at: string | null;
    }>;
    return rows.map((r) => ({
      machineId: r.machine_id,
      role: r.role,
      relayPath: JSON.parse(r.relay_path_json) as string[],
      revoked: r.revoked !== 0,
      createdAt: r.created_at,
      revokedAt: r.revoked_at,
      tokenFingerprint: String(r.token_hash ?? '').slice(0, 12),
    }));
  }

  public listPairingCodes(limit = 30): PairingCodeMeta[] {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const rows = this.sqlite.db
      .prepare(
        `SELECT code_hash, expires_at, used, revoked, created_at FROM pairing_codes ORDER BY created_at DESC LIMIT ?`
      )
      .all(safeLimit) as Array<{
      code_hash: string;
      expires_at: string;
      used: number;
      revoked: number;
      created_at: string;
    }>;
    const now = Date.now();
    return rows.map((r) => {
      const used = r.used !== 0;
      const revoked = r.revoked !== 0;
      const expired = Date.parse(r.expires_at) < now;
      const status: PairingCodeMeta['status'] = used
        ? 'used'
        : revoked
          ? 'revoked'
          : expired
            ? 'expired'
            : 'active';
      return {
        codeFingerprint: r.code_hash.slice(0, 12),
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        used,
        revoked,
        expired,
        status,
      };
    });
  }

  public revokePairingCodes(codeFingerprint?: string): number {
    const nowIso = new Date().toISOString();
    if (codeFingerprint !== undefined && codeFingerprint.trim() !== '') {
      const prefix = codeFingerprint.trim().toLowerCase();
      if (!/^[0-9a-f]{6,64}$/.test(prefix)) {
        throw new Error('Invalid pairing code fingerprint');
      }
      const res = this.sqlite.db
        .prepare(
          `UPDATE pairing_codes SET revoked = 1 WHERE used = 0 AND revoked = 0 AND expires_at > ? AND code_hash LIKE ?`
        )
        .run(nowIso, `${prefix}%`);
      return Number(res.changes);
    }
    const res = this.sqlite.db
      .prepare(
        `UPDATE pairing_codes SET revoked = 1 WHERE used = 0 AND revoked = 0 AND expires_at > ?`
      )
      .run(nowIso);
    return Number(res.changes);
  }

  public rotateDeviceToken(machineId: string): {
    machineId: string;
    token: string;
    tokenFingerprint: string;
    rotatedAt: string;
  } {
    if (!isSafeIdSegment(machineId)) {
      throw new Error(`Invalid machineId: ${machineId}`);
    }
    const existing = this.sqlite.db
      .prepare(`SELECT machine_id FROM devices WHERE machine_id = ? LIMIT 1`)
      .get(machineId) as { machine_id: string } | undefined;
    if (!existing) {
      throw new Error(`Device not found: ${machineId}`);
    }
    const rawToken = `memt_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const rotatedAt = new Date().toISOString();
    this.sqlite.db
      .prepare(
        `UPDATE devices SET token_hash = ?, revoked = 0, revoked_at = NULL WHERE machine_id = ?`
      )
      .run(tokenHash, machineId);
    return {
      machineId,
      token: rawToken,
      tokenFingerprint: tokenHash.slice(0, 12),
      rotatedAt,
    };
  }

  public deleteRevokedDevice(machineId: string): {
    deleted: boolean;
    reason?: string;
  } {
    if (!isSafeIdSegment(machineId)) {
      throw new Error(`Invalid machineId: ${machineId}`);
    }
    const existing = this.sqlite.db
      .prepare(`SELECT revoked FROM devices WHERE machine_id = ? LIMIT 1`)
      .get(machineId) as { revoked: number } | undefined;
    if (!existing) {
      return { deleted: false, reason: 'Device not found' };
    }
    if (existing.revoked === 0) {
      return {
        deleted: false,
        reason: 'Active device must be revoked before deletion',
      };
    }
    const res = this.sqlite.db
      .prepare(`DELETE FROM devices WHERE machine_id = ? AND revoked = 1`)
      .run(machineId);
    return { deleted: Number(res.changes) > 0 };
  }
}

export const HEADER_PROBE_TS = 'x-probe-ts';
export const HEADER_PROBE_SIG = 'x-probe-sig';

/**
 * Computes a timestamped HMAC-SHA256 signature for authenticated LAN `/probe` calls
 * using the device's shared `tokenHash` (= sha256(deviceToken)).
 */
export function computeProbeSignature(
  tokenHash: string,
  timestampMs: string,
  queryToken = ''
): string {
  return crypto
    .createHmac('sha256', tokenHash)
    .update(`${timestampMs}:${queryToken}`)
    .digest('hex');
}

export function verifyProbeSignature(
  deviceToken: string | null,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  queryToken = '',
  maxSkewMs = 5 * 60_000
): boolean {
  if (!deviceToken || !timestampHeader || !signatureHeader) return false;
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > maxSkewMs) {
    return false;
  }
  const tokenHash = sha256Hex(deviceToken);
  const expected = computeProbeSignature(tokenHash, timestampHeader, queryToken);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}
