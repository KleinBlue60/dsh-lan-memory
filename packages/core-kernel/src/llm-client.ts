import type {
  LlmCompletionResult,
  LlmMessage,
  LlmService,
} from '@lan-memory/protocol';
import type { HardenedSqlite } from './sqlite.js';

export interface DailyBudgetLimits {
  maxTokensPerDay: number;
  maxUsdPerDay: number;
}

export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

export function formatLocalDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * C13: Hard daily token & USD ceiling wrapper around any System-2 Teacher LlmService.
 * Optionally backed by SQLite so daily spend survives restarts and config hot-reloads.
 */
export class BudgetGuardedLlmService implements LlmService {
  public providerName: string;
  private currentDay = formatLocalDate();
  private usedTokens = 0;
  private usedUsd = 0;
  private inner: LlmService;
  private limits: DailyBudgetLimits;

  constructor(
    inner: LlmService,
    limits: DailyBudgetLimits,
    private readonly sqlite?: HardenedSqlite
  ) {
    this.inner = inner;
    this.limits = { ...limits };
    this.providerName = `budget-guarded(${inner.providerName})`;

    if (this.sqlite) {
      this.sqlite.db.exec(`
        CREATE TABLE IF NOT EXISTS teacher_daily_budget (
          day TEXT PRIMARY KEY,
          used_tokens INTEGER NOT NULL DEFAULT 0,
          used_usd REAL NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
      `);
      this.loadDayFromDb(this.currentDay);
    }
  }

  private loadDayFromDb(day: string): void {
    if (!this.sqlite) return;
    const row = this.sqlite.db
      .prepare(
        `SELECT used_tokens, used_usd FROM teacher_daily_budget WHERE day = ?`
      )
      .get(day) as { used_tokens: number; used_usd: number } | undefined;
    if (row) {
      this.usedTokens = Number(row.used_tokens ?? 0);
      this.usedUsd = Number(row.used_usd ?? 0);
    } else {
      this.usedTokens = 0;
      this.usedUsd = 0;
    }
  }

  private persistDayToDb(): void {
    if (!this.sqlite) return;
    this.sqlite.db
      .prepare(
        `INSERT INTO teacher_daily_budget (day, used_tokens, used_usd, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET
           used_tokens = excluded.used_tokens,
           used_usd = excluded.used_usd,
           updated_at = excluded.updated_at`
      )
      .run(
        this.currentDay,
        this.usedTokens,
        this.usedUsd,
        new Date().toISOString()
      );
  }

  public setInner(inner: LlmService): void {
    this.inner = inner;
    this.providerName = `budget-guarded(${inner.providerName})`;
  }

  public updateLimits(patch: Partial<DailyBudgetLimits>): void {
    if (
      patch.maxTokensPerDay !== undefined &&
      Number.isFinite(patch.maxTokensPerDay)
    ) {
      this.limits.maxTokensPerDay = patch.maxTokensPerDay;
    }
    if (
      patch.maxUsdPerDay !== undefined &&
      Number.isFinite(patch.maxUsdPerDay)
    ) {
      this.limits.maxUsdPerDay = patch.maxUsdPerDay;
    }
  }

  private rollDayIfNeeded(): void {
    const today = formatLocalDate();
    if (today !== this.currentDay) {
      this.currentDay = today;
      if (this.sqlite) {
        this.loadDayFromDb(today);
      } else {
        this.usedTokens = 0;
        this.usedUsd = 0;
      }
    }
  }

  public getUsage(): {
    day: string;
    usedTokens: number;
    usedUsd: number;
    remainingTokens: number;
    remainingUsd: number;
  } {
    this.rollDayIfNeeded();
    return {
      day: this.currentDay,
      usedTokens: this.usedTokens,
      usedUsd: Number(this.usedUsd.toFixed(6)),
      remainingTokens: Math.max(0, this.limits.maxTokensPerDay - this.usedTokens),
      remainingUsd: Math.max(
        0,
        Number((this.limits.maxUsdPerDay - this.usedUsd).toFixed(6))
      ),
    };
  }

  public async complete(
    messages: LlmMessage[],
    options?: { model?: string; maxTokens?: number; temperature?: number }
  ): Promise<LlmCompletionResult> {
    this.rollDayIfNeeded();
    const estInputTokens = Math.ceil(
      messages.reduce((acc, m) => acc + m.content.length, 0) / 3.5
    );
    if (this.usedTokens + estInputTokens > this.limits.maxTokensPerDay) {
      throw new BudgetExceededError(
        `Daily token ceiling reached (${this.usedTokens}/${this.limits.maxTokensPerDay})`
      );
    }
    if (this.usedUsd >= this.limits.maxUsdPerDay) {
      throw new BudgetExceededError(
        `Daily USD ceiling reached ($${this.usedUsd.toFixed(4)}/$${this.limits.maxUsdPerDay.toFixed(4)})`
      );
    }

    const res = await this.inner.complete(messages, options);
    const actualPrompt =
      res.promptTokens > 0 ? res.promptTokens : estInputTokens;
    const actualCompletion =
      res.completionTokens > 0
        ? res.completionTokens
        : Math.ceil(res.content.length / 3.5);
    this.usedTokens += actualPrompt + actualCompletion;
    this.usedUsd += res.estimatedUsd;
    this.persistDayToDb();
    return res;
  }
}

export interface OpenAICompatibleLlmConfig {
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  inputUsdPerMillion?: number;
  outputUsdPerMillion?: number;
  timeoutMs?: number;
}

export class OpenAICompatibleLlmService implements LlmService {
  public readonly providerName = 'openai-compatible-llm';

  constructor(private readonly config: OpenAICompatibleLlmConfig) {}

  public async complete(
    messages: LlmMessage[],
    options?: { model?: string; maxTokens?: number; temperature?: number }
  ): Promise<LlmCompletionResult> {
    const model = options?.model ?? this.config.defaultModel;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.config.timeoutMs ?? 60_000
    );
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
      };
      const trimmedKey = this.config.apiKey.trim();
      if (trimmedKey) {
        headers.authorization = `Bearer ${trimmedKey}`;
      }
      const cleanBase = this.config.baseUrl
        .replace(/\/+$/, '')
        .replace(/\/chat\/completions$/i, '');
      const res = await fetch(`${cleanBase}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          max_tokens: options?.maxTokens ?? 2048,
          temperature: options?.temperature ?? 0.2,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      const estPrompt = Math.ceil(
        messages.reduce((acc, m) => acc + m.content.length, 0) / 3.5
      );
      const estCompletion = Math.ceil(content.length / 3.5);
      const promptTokens =
        typeof data.usage?.prompt_tokens === 'number' &&
        data.usage.prompt_tokens > 0
          ? data.usage.prompt_tokens
          : estPrompt;
      const completionTokens =
        typeof data.usage?.completion_tokens === 'number' &&
        data.usage.completion_tokens > 0
          ? data.usage.completion_tokens
          : estCompletion;
      const inRate = this.config.inputUsdPerMillion ?? 1.5;
      const outRate = this.config.outputUsdPerMillion ?? 6.0;
      const estimatedUsd =
        (promptTokens / 1_000_000) * inRate +
        (completionTokens / 1_000_000) * outRate;
      return {
        content,
        promptTokens,
        completionTokens,
        estimatedUsd,
        model,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
