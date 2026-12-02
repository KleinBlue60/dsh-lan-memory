import type {
  ChoiceResult,
  DeciderService,
  NoulResult,
  ScoreResult,
} from '@lan-memory/protocol';

const CJK_STOP_CHARS = new Set([
  '的', '了', '是', '在', '和', '与', '及', '或', '这', '那',
  '就', '都', '也', '还', '把', '被', '给', '请', '对', '为',
  '从', '到', '以', '用', '中', '有', '个', '一', '不',
]);

const EN_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'when', 'from', 'that', 'this', 'into',
  'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on',
  'at', 'by', 'as', 'an', 'or', 'if', 'it', 'its', 'do', 'does',
  'did', 'can', 'will', 'should', 'have', 'has', 'had', 'use', 'using',
]);

const TECH_IDENTIFIER_RE =
  /^[a-z0-9]+(?:_[a-z0-9]+)+$|^(?:err|ts|http|exit|econn|enoent|eperm|eacces)[a-z0-9_-]*\d+$/i;

function tokenizeWeighted(text: string): Map<string, number> {
  const weights = new Map<string, number>();
  const lower = text.toLowerCase();

  // ASCII/Latin/numeric/path tokens (weight 1.0; structured technical identifiers like snake_case / error codes get 2.0)
  const asciiMatches = lower.match(/[a-z0-9_./-]{2,}/g);
  if (asciiMatches) {
    for (const m of asciiMatches) {
      if (EN_STOP_WORDS.has(m)) continue;
      const w = TECH_IDENTIFIER_RE.test(m) ? 2.0 : 1.0;
      weights.set(m, Math.max(weights.get(m) ?? 0, w));
    }
  }

  // CJK hybrid 2-gram (weight 0.5) + meaningful 1-gram (weight 0.25) tokenization
  // Weighting prevents overlapping CJK n-grams from overwhelming ASCII terms in mixed-language prompts.
  const cjkRuns = lower.match(/[\u4e00-\u9fa5]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) {
        if (!CJK_STOP_CHARS.has(run)) {
          weights.set(run, Math.max(weights.get(run) ?? 0, 0.5));
        }
        continue;
      }
      for (let i = 0; i < run.length; i++) {
        const ch = run[i];
        if (!CJK_STOP_CHARS.has(ch)) {
          weights.set(ch, Math.max(weights.get(ch) ?? 0, 0.25));
        }
        if (i + 1 < run.length) {
          const bi = run.slice(i, i + 2);
          weights.set(bi, Math.max(weights.get(bi) ?? 0, 0.5));
        }
      }
    }
  }

  return weights;
}

export function tokenizeText(text: string): Set<string> {
  return new Set(tokenizeWeighted(text).keys());
}

function overlapScore(a: string, b: string): number {
  const mapA = tokenizeWeighted(a);
  const mapB = tokenizeWeighted(b);
  if (mapA.size === 0 || mapB.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [tok, wA] of mapA) {
    normA += wA * wA;
    const wB = mapB.get(tok);
    if (wB !== undefined) {
      dot += wA * wB;
    }
  }
  for (const wB of mapB.values()) {
    normB += wB * wB;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

function stripMemoryStatePrefix(text: string): string {
  return text
    .replace(
      /^(?:记忆摘要\s*\([^)]*\)|历史页\s+mem:\/\/page\/\d+\s+摘要)\s*[:：]\s*/i,
      ''
    )
    .replace(/^历史轮次折叠\s*\(\d+\s*条消息\)\s*[:：]\s*/i, '')
    .trim();
}

function extractRelevanceQuery(proposition: string): string | null {
  const m = /「([\s\S]+)」/.exec(proposition);
  if (!m) return null;
  const inner = m[1].trim();
  return inner.length > 0 ? inner : null;
}

/**
 * Default zero-cost System-1 DeciderService implementation (MVP heuristic plugin).
 * Can be hot-swapped to JevDeciderService via Cordis configuration with zero caller changes.
 */
export class HeuristicDeciderService implements DeciderService {
  public readonly providerName = 'decider-rules';

  public async choice<T extends string>(
    state: string,
    options: readonly T[],
    question: string
  ): Promise<ChoiceResult<T>> {
    const t0 = performance.now();
    if (options.length === 0) {
      throw new Error('Decider choice() requires at least one option');
    }
    const query = `${state}\n${question}`;
    const rawScores = options.map((opt) => Math.max(0.05, overlapScore(query, opt)));
    const sum = rawScores.reduce((acc, v) => acc + v, 0);
    const probabilities = {} as Record<T, number>;
    let bestIdx = 0;
    for (let i = 0; i < options.length; i++) {
      const prob = Number((rawScores[i] / sum).toFixed(4));
      probabilities[options[i]] = prob;
      if (rawScores[i] > rawScores[bestIdx]) {
        bestIdx = i;
      }
    }
    return {
      selected: options[bestIdx],
      probabilities,
      latencyMs: Math.round(performance.now() - t0),
      provider: this.providerName,
    };
  }

  public async score(
    state: string,
    rubric: string,
    range = { min: 0, max: 1 }
  ): Promise<ScoreResult> {
    const t0 = performance.now();
    const sim = overlapScore(state, rubric);
    const hasErrorCue =
      /\b(error|failed|exception|denied|timeout)\b|(报错|失败|重来|异常|拒绝|超时|崩溃)/i.test(
        state
      );
    const normalized = Math.min(1, Math.max(0, sim * 0.7 + (hasErrorCue ? 0.42 : 0.1)));
    const value = range.min + normalized * (range.max - range.min);
    return {
      score: Number(value.toFixed(4)),
      min: range.min,
      max: range.max,
      latencyMs: Math.round(performance.now() - t0),
      provider: this.providerName,
    };
  }

  public async noul(
    state: string,
    proposition: string,
    threshold = 0.55
  ): Promise<NoulResult> {
    const t0 = performance.now();
    const relevanceQuery = extractRelevanceQuery(proposition);
    const cleanState = stripMemoryStatePrefix(state);
    const lowerState = cleanState.toLowerCase();
    const lowerProp = proposition.toLowerCase();

    let probability = overlapScore(state, proposition);
    if (relevanceQuery !== null) {
      probability = Math.max(
        probability,
        overlapScore(cleanState, relevanceQuery)
      );
    } else {
      // Built-in fast semantic detectors for direct classification propositions
      // (skipped for quoted relevance queries so generic words like "error" inside
      // a user query do not falsely match unrelated pitfall documents)
      if (
        /correct|纠正|否定|别这么|换个|错了/.test(lowerProp) &&
        /(不对|错了|别这样|不要这么|换个|wrong|don't do|instead|revert|回滚)/.test(
          lowerState
        )
      ) {
        probability = Math.max(probability, 0.88);
      }

      if (
        /fail|error|loop|失败|报错|死循环/.test(lowerProp) &&
        /(error|exception|exit code [1-9]|permission denied|failed|timeout|报错|失败)/.test(
          lowerState
        )
      ) {
        probability = Math.max(probability, 0.86);
      }
    }

    probability = Math.min(0.99, Math.max(0.01, Number(probability.toFixed(4))));
    return {
      probability,
      truthy: probability >= threshold,
      latencyMs: Math.round(performance.now() - t0),
      provider: this.providerName,
    };
  }
}

export interface JevDeciderConfig {
  endpointUrl: string;
  apiKey?: string;
  timeoutMs?: number;
  fallback?: DeciderService;
}

/**
 * Plug-in-ready System-1 Decider client compatible with TypeSafe AI Jev API
 * or a local 5060 Ti System-1 decision model endpoint, with safe fallback.
 */
export class JevDeciderService implements DeciderService {
  public readonly providerName = 'decider-jev';
  private readonly fallback: DeciderService;
  private readonly timeoutMs: number;

  constructor(private readonly config: JevDeciderConfig) {
    this.fallback = config.fallback ?? new HeuristicDeciderService();
    this.timeoutMs = config.timeoutMs ?? 450;
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (this.config.apiKey) {
        headers['authorization'] = `Bearer ${this.config.apiKey}`;
      }
      const res = await fetch(`${this.config.endpointUrl.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Jev HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  public async choice<T extends string>(
    state: string,
    options: readonly T[],
    question: string
  ): Promise<ChoiceResult<T>> {
    const t0 = performance.now();
    try {
      const data = await this.postJson<{
        selected: T;
        probabilities: Record<T, number>;
      }>('/v1/choice', { state, options, question });
      return {
        ...data,
        latencyMs: Math.round(performance.now() - t0),
        provider: this.providerName,
      };
    } catch {
      return this.fallback.choice(state, options, question);
    }
  }

  public async score(
    state: string,
    rubric: string,
    range = { min: 0, max: 1 }
  ): Promise<ScoreResult> {
    const t0 = performance.now();
    try {
      const data = await this.postJson<{ score: number }>('/v1/score', {
        state,
        rubric,
        min: range.min,
        max: range.max,
      });
      return {
        score: data.score,
        min: range.min,
        max: range.max,
        latencyMs: Math.round(performance.now() - t0),
        provider: this.providerName,
      };
    } catch {
      return this.fallback.score(state, rubric, range);
    }
  }

  public async noul(
    state: string,
    proposition: string,
    threshold = 0.55
  ): Promise<NoulResult> {
    const t0 = performance.now();
    try {
      const data = await this.postJson<{ probability: number }>('/v1/noul', {
        state,
        proposition,
      });
      return {
        probability: data.probability,
        truthy: data.probability >= threshold,
        latencyMs: Math.round(performance.now() - t0),
        provider: this.providerName,
      };
    } catch {
      return this.fallback.noul(state, proposition, threshold);
    }
  }
}
