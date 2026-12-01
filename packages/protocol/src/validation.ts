import {
  PROTOCOL_MAJOR,
  PROTOCOL_VERSION,
  type EventRecord,
  type ProposalItem,
  type TailStatus,
} from './types.js';

export interface ProtocolCheckResult {
  compatible: boolean;
  reason?: string;
}

/**
 * C16: Backward-compatible minor version check.
 * Master 1.x accepts any Worker 1.y (including older minor versions like 1.0 or 0.9-compat if ever needed).
 */
export function checkProtocolCompatibility(
  incomingVersion: string | undefined
): ProtocolCheckResult {
  if (!incomingVersion || typeof incomingVersion !== 'string') {
    return { compatible: false, reason: 'Missing protocolVersion' };
  }
  const match = /^(\d+)\.(\d+)$/.exec(incomingVersion.trim());
  if (!match) {
    return {
      compatible: false,
      reason: `Invalid protocolVersion format: ${incomingVersion}`,
    };
  }
  const major = Number(match[1]);
  if (major !== PROTOCOL_MAJOR) {
    return {
      compatible: false,
      reason: `Incompatible protocol major version ${major} (expected ${PROTOCOL_MAJOR}.x, server is ${PROTOCOL_VERSION})`,
    };
  }
  return { compatible: true };
}

const VALID_TAIL_STATUSES = new Set<TailStatus>(['HANDOFF', 'DONE', 'ABORTED']);

/** Safe machine/session/event segment validation to prevent path traversal */
const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function isSafeIdSegment(value: string): boolean {
  if (!SAFE_SEGMENT.test(value)) return false;
  if (value.includes('..') || value.includes('/') || value.includes('\\')) {
    return false;
  }
  return true;
}

/**
 * Normalizes an arbitrary string into a safe path/ID segment matching SAFE_SEGMENT (<= 64 chars).
 */
export function sanitizeIdSegment(
  value: string,
  fallbackPrefix = 'id',
  maxLen = 64
): string {
  const limit = Math.min(64, Math.max(4, maxLen));
  const cleaned = String(value ?? '')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/_+/g, '_')
    .slice(0, limit);
  if (cleaned && isSafeIdSegment(cleaned)) {
    return cleaned;
  }
  const safePrefix = fallbackPrefix.replace(/[^a-zA-Z0-9]/g, '') || 'id';
  return `${safePrefix}_${Math.abs(
    Array.from(String(value ?? '')).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 7)
  ).toString(36)}`.slice(0, limit);
}

export function validateEventRecord(event: EventRecord): string[] {
  const errors: string[] = [];
  if (!event || typeof event !== 'object') {
    return ['Event payload must be an object'];
  }
  const compat = checkProtocolCompatibility(event.protocolVersion);
  if (!compat.compatible) {
    errors.push(compat.reason ?? 'Incompatible protocol version');
  }
  if (!event.idempotencyKey || event.idempotencyKey.length > 160) {
    errors.push('Invalid idempotencyKey');
  }
  if (!isSafeIdSegment(event.machineId)) {
    errors.push(`Unsafe machineId: ${event.machineId}`);
  }
  if (!isSafeIdSegment(event.sessionId)) {
    errors.push(`Unsafe sessionId: ${event.sessionId}`);
  }
  if (
    event.parentSessionId !== undefined &&
    event.parentSessionId !== '' &&
    !isSafeIdSegment(event.parentSessionId)
  ) {
    errors.push(`Unsafe parentSessionId: ${event.parentSessionId}`);
  }
  if (!isSafeIdSegment(event.eventId)) {
    errors.push(`Unsafe eventId: ${event.eventId}`);
  }
  if (!VALID_TAIL_STATUSES.has(event.tailStatus)) {
    errors.push(`Invalid tailStatus: ${String(event.tailStatus)}`);
  }
  if (event.tailStatus === 'HANDOFF' && !event.tailId) {
    errors.push('HANDOFF event must specify a non-null tailId');
  }
  if (!Array.isArray(event.steps)) {
    errors.push('steps must be an array');
  }
  if (
    event.privacyScope !== 'STANDARD' &&
    event.privacyScope !== 'LOCAL_ONLY'
  ) {
    errors.push(`Invalid privacyScope: ${String(event.privacyScope)}`);
  }
  return errors;
}

export function isSafeRelativePublishPath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\')) {
    return false;
  }
  if (relPath.includes('..') || relPath.includes('\0')) {
    return false;
  }
  const normalized = relPath.replace(/\\/g, '/');
  return (
    normalized.startsWith('timeline/') ||
    normalized.startsWith('topics/') ||
    normalized.startsWith('skills/')
  );
}

export function validateProposalItem(item: ProposalItem): string[] {
  const errors: string[] = [];
  if (!item.proposalId || !isSafeIdSegment(item.proposalId)) {
    errors.push('Invalid proposalId');
  }
  if (!isSafeRelativePublishPath(item.targetPath)) {
    errors.push(
      `Proposal targetPath must be under timeline/, topics/, or skills/: ${item.targetPath}`
    );
  }
  if (!Array.isArray(item.evidenceRefs) || item.evidenceRefs.length === 0) {
    errors.push('Proposal must include at least one evidenceRef (C14)');
  }
  if (!item.title?.trim()) {
    errors.push('Proposal title is required');
  }
  return errors;
}
