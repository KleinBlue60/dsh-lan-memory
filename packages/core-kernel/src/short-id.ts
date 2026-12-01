import crypto from 'node:crypto';

function dateStamp(date = new Date()): string {
  const yy = String(date.getFullYear()).slice(-2);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

export function generateSessionId(seq?: number, date = new Date()): string {
  const suffix =
    seq !== undefined
      ? String(seq).padStart(2, '0')
      : crypto.randomBytes(2).toString('hex');
  return `s_${dateStamp(date)}_${suffix}`;
}

export function generateEventId(seq: number): string {
  return `e_${String(seq).padStart(3, '0')}`;
}

export function generateStepId(seq: number): string {
  return `p_${String(seq).padStart(3, '0')}`;
}

export function generateHandoffToken(): string {
  return `hk_${crypto.randomBytes(4).toString('hex')}`;
}

export function makeIdempotencyKey(
  machineId: string,
  sessionId: string,
  eventId: string
): string {
  return `${machineId}__${sessionId}__${eventId}`;
}

/**
 * C02: Context Purity verifier — checks that internal distributed trace IDs
 * never leak into live LLM message payloads.
 */
const INTERNAL_TRACE_PATTERNS = [
  /\bhk_[0-9a-f]{8}\b/i,
  /"headId"\s*:/,
  /"tailId"\s*:/,
  /"idempotencyKey"\s*:/,
  /\bs_\d{6}_[0-9a-z]{2,}\b/i,
];

export function detectInternalTraceIdLeak(text: string): string[] {
  const hits: string[] = [];
  for (const pattern of INTERNAL_TRACE_PATTERNS) {
    if (pattern.test(text)) {
      hits.push(pattern.source);
    }
  }
  return hits;
}
