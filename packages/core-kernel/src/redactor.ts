import type { PrivacyScope } from '@lan-memory/protocol';

export interface CustomRedactionRule {
  name: string;
  pattern: RegExp;
  replacement?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIT_SHA_REGEX = /^[0-9a-f]{40}$/i;
const SHORT_SYSTEM_ID_REGEX =
  /^(?:hk_[0-9a-f]{8}|s_\d{6}_[0-9a-z]{2,8}|e_\d{3,6}|p_\d{3,6})$/i;

const SENSITIVE_FIELD_KEY_REGEX =
  /^(password|passwd|pwd|secret|api[_-]?key|x[_-]api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|cookie|set[_-]cookie|authorization|token|auth[_-]?token|x[_-]auth[_-]?token|device[_-]?token|x[_-]device[_-]?token|admin[_-]?token|x[_-]admin[_-]?token|master[_-]?admin[_-]?token|teacher[_-]?api[_-]?key|client[_-]?secret|pair[_-]?code|pairing[_-]?code|db[_-]?pass|bearer[_-]?token|x[_-]probe[_-]?sig)$/i;

/**
 * C03 & C12: Hard-core 3-tier secret redactor.
 * - Tier 1 (Whitelist exemptions): UUID, 40-char Git SHA, strict structural system IDs.
 * - Tier 2 (Known secret prefixes: sk-, ghp_, AIza, memt_, PAIR-, PEM keys, Bearer/Cookie headers, CLI flags).
 * - Tier 3 (Key-name context-aware masking for password/secret/token/cookie/.env assignments).
 * - Additive-only extensibility: plugins may ADD stricter rules, NEVER disable baseline rules.
 */
export class BaselineRedactor {
  private readonly extraRules: CustomRedactionRule[] = [];

  private readonly baselinePatterns: Array<{
    name: string;
    pattern: RegExp;
    replace: (match: string, ...groups: string[]) => string;
  }> = [
    {
      name: 'pem-private-key',
      pattern:
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      replace: () => '[REDACTED:PRIVATE_KEY]',
    },
    {
      name: 'known-api-keys',
      pattern:
        /\b(sk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[0-9A-Z]{16}|memt_[0-9a-f]{24,}|adm_[0-9a-f]{24,}|PAIR-[0-9A-F]{8})\b/g,
      replace: () => '[REDACTED:API_KEY]',
    },
    {
      name: 'bearer-auth-header',
      pattern: /(Authorization\s*[:=]\s*Bearer\s+)([^\s"',;]+)/gi,
      replace: (_m, prefix) => `${prefix}[REDACTED:BEARER_TOKEN]`,
    },
    {
      name: 'cookie-header',
      pattern: /((?:Set-)?Cookie\s*[:=]\s*)([^\r\n;]+)/gi,
      replace: (_m, prefix) => `${prefix}[REDACTED:COOKIE]`,
    },
    {
      name: 'cli-secret-flag',
      pattern:
        /((?:^|[\s"'`])--?(?:Admin[_-]?Token|Pair(?:ing)?[_-]?Code|Teacher[_-]?Api[_-]?Key|Api[_-]?Key|Device[_-]?Token|Auth[_-]?Token|Password)\s+["']?)(\[REDACTED:[^\]]+\]|[^\s"',;}\]]{4,})(["']?)/gi,
      replace: (full, prefix: string, value: string, suffix: string) => {
        if (this.isWhitelistedToken(value)) {
          return full;
        }
        return `${prefix}[REDACTED:CLI_SECRET]${suffix}`;
      },
    },
    {
      name: 'key-context-assignment',
      pattern:
        /(\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|db[_-]?pass|client[_-]?secret|device[_-]?token|admin[_-]?token|master[_-]?admin[_-]?token|auth[_-]?token|teacher[_-]?api[_-]?key|pair(?:ing)?[_-]?code|token)\b\s*[:=]\s*["']?)(\[REDACTED:[^\]]+\]|[^\s"',;}\]]{4,})(["']?)/gi,
      replace: (full, prefix: string, value: string, suffix: string) => {
        if (this.isWhitelistedToken(value)) {
          return full;
        }
        return `${prefix}[REDACTED:SECRET]${suffix}`;
      },
    },
  ];

  public isWhitelistedToken(token: string): boolean {
    const trimmed = token.trim();
    if (UUID_REGEX.test(trimmed)) return true;
    if (GIT_SHA_REGEX.test(trimmed)) return true;
    if (SHORT_SYSTEM_ID_REGEX.test(trimmed)) return true;
    if (/^(\[REDACTED:[^\]]+\])$/.test(trimmed)) return true;
    return false;
  }

  /**
   * Additive-only: plugins can append stricter rules but cannot remove/disable baseline rules (C03).
   */
  public addRule(rule: CustomRedactionRule): () => void {
    this.extraRules.push(rule);
    return () => {
      const idx = this.extraRules.indexOf(rule);
      if (idx >= 0) this.extraRules.splice(idx, 1);
    };
  }

  public redactString(input: string): string {
    if (!input) return input;
    let output = input;
    for (const rule of this.baselinePatterns) {
      output = output.replace(rule.pattern, rule.replace);
    }
    for (const extra of this.extraRules) {
      output = output.replace(
        extra.pattern,
        extra.replacement ?? `[REDACTED:${extra.name.toUpperCase()}]`
      );
    }
    return output;
  }

  public redactUnknown<T>(value: T): T {
    if (typeof value === 'string') {
      return this.redactString(value) as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactUnknown(item)) as T;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (
          SENSITIVE_FIELD_KEY_REGEX.test(k) &&
          typeof v === 'string' &&
          !this.isWhitelistedToken(v)
        ) {
          out[k] = '[REDACTED:FIELD]';
        } else {
          out[k] = this.redactUnknown(v);
        }
      }
      return out as T;
    }
    return value;
  }

  /**
   * Checks whether a string still appears to contain obvious unredacted credentials.
   * Used by Master publish gate (C14). Scans ALL matches across baseline & additive rules.
   */
  public detectPotentialLeak(input: string): string[] {
    const findings: string[] = [];
    for (const rule of this.baselinePatterns) {
      const flags = rule.pattern.flags.includes('g')
        ? rule.pattern.flags
        : `${rule.pattern.flags}g`;
      const re = new RegExp(rule.pattern.source, flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(input)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        const candidate = match[2] ?? match[0];
        if (!this.isWhitelistedToken(candidate)) {
          findings.push(rule.name);
          break;
        }
      }
    }
    for (const extra of this.extraRules) {
      const flags = extra.pattern.flags.includes('g')
        ? extra.pattern.flags
        : `${extra.pattern.flags}g`;
      const re = new RegExp(extra.pattern.source, flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(input)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        const candidate = match[2] ?? match[0];
        if (!this.isWhitelistedToken(candidate)) {
          findings.push(extra.name);
          break;
        }
      }
    }
    return findings;
  }
}

/**
 * Determines privacy scope based on configured LOCAL_ONLY path/workspace patterns (C12).
 */
export function resolvePrivacyScope(
  workspaceOrCwd: string | undefined,
  localOnlyPatterns: string[]
): PrivacyScope {
  if (!workspaceOrCwd || localOnlyPatterns.length === 0) {
    return 'STANDARD';
  }
  const normalized = workspaceOrCwd.replace(/\\/g, '/').toLowerCase();
  for (const rawPattern of localOnlyPatterns) {
    const pat = rawPattern.replace(/\\/g, '/').toLowerCase().trim();
    if (!pat) continue;
    if (normalized.includes(pat)) {
      return 'LOCAL_ONLY';
    }
  }
  return 'STANDARD';
}
