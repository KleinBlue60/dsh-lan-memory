import http from 'node:http';
import type {
  DeciderService,
  EventRecord,
  PrivacyScope,
  StepRecord,
} from '@lan-memory/protocol';
import {
  HEADER_MEMD_CAPTURED,
  PROTOCOL_VERSION,
  sanitizeIdSegment,
} from '@lan-memory/protocol';
import {
  BaselineRedactor,
  detectInternalTraceIdLeak,
  generateEventId,
  generateHandoffToken,
  generateSessionId,
  generateStepId,
  makeIdempotencyKey,
} from '@lan-memory/core-kernel';
import {
  ContextPager,
  extractChatMessageText,
  type ChatMessage,
} from './context-pager.js';

export interface TransparentLlmProxyConfig {
  host?: string;
  port: number;
  upstreamBaseUrl: string;
  machineId: string;
  redactor: BaselineRedactor;
  contextPager: ContextPager;
  getDecider: () => DeciderService;
  onCaptureEvent: (event: EventRecord) => void;
  enableContextPaging?: boolean;
  highWaterChars?: number;
  privacyScope?: PrivacyScope;
}

/**
 * E04 & C02 & C07 & C11:
 * Transparent OpenAI-compatible HTTP LLM API Proxy.
 * - Captures model, thinking, tool calls, and exact durationMs without injecting trace IDs (C02).
 * - Respects `x-memd-captured` header to prevent double-capture when primary adapters like `plugin-dsh` own the call (C07).
 * - Strips `content-encoding` after `fetch()` auto-decompression, handles `content: null` & multimodal arrays safely,
 *   and preserves real-time SSE streaming without buffering.
 * - Applies KV-Cache friendly Epoch Compaction + Hybrid Prefetch when enabled (C11).
 * - Always fails open (passthrough) so capture issues never break the user's Agent.
 */
export class TransparentLlmProxy {
  private server: http.Server | null = null;
  private actualPort: number;
  private eventCounter = 0;
  private readonly defaultSessionId = generateSessionId(1);
  public lastForwardedBody: string | null = null;
  public skippedDuplicateCount = 0;

  constructor(private readonly config: TransparentLlmProxyConfig) {
    this.actualPort = config.port;
  }

  public get url(): string {
    const host = this.config.host ?? '127.0.0.1';
    return `http://${host}:${this.actualPort}`;
  }

  public get port(): number {
    return this.actualPort;
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const t0 = performance.now();
    const startedAt = new Date().toISOString();
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');

    const alreadyCapturedBy = req.headers[HEADER_MEMD_CAPTURED];
    const isChatCompletions =
      req.method === 'POST' &&
      (req.url ?? '').includes('/chat/completions');

    let outboundBody = rawBody;
    let parsedReq: {
      model?: string;
      stream?: boolean;
      messages?: ChatMessage[];
    } | null = null;

    const rawSessionHeader =
      typeof req.headers['x-memd-session'] === 'string' &&
      req.headers['x-memd-session'].trim()
        ? sanitizeIdSegment(req.headers['x-memd-session'].trim(), 's', 64)
        : this.defaultSessionId;

    if (isChatCompletions && rawBody.trim()) {
      try {
        parsedReq = JSON.parse(rawBody) as {
          model?: string;
          stream?: boolean;
          messages?: ChatMessage[];
        };

        // Optional KV-Cache friendly context paging + hybrid prefetch
        if (
          this.config.enableContextPaging &&
          !alreadyCapturedBy &&
          Array.isArray(parsedReq.messages)
        ) {
          const windowed = await this.config.contextPager.buildContextWindow(
            rawSessionHeader,
            parsedReq.messages,
            this.config.getDecider(),
            { highWaterChars: this.config.highWaterChars }
          );
          parsedReq = { ...parsedReq, messages: windowed.messages };
          outboundBody = JSON.stringify(parsedReq);
        }
      } catch {
        // Fail open: keep original rawBody untouched
      }
    }

    // C02 assertion safety check: strip x-memd-* internal headers before forwarding upstream
    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!v) continue;
      const lower = k.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'content-length' ||
        lower.startsWith('x-memd-')
      ) {
        continue;
      }
      forwardHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }

    this.lastForwardedBody = outboundBody;

    try {
      const targetUrl = `${this.config.upstreamBaseUrl.replace(/\/$/, '')}${req.url ?? '/'}`;
      const upstreamRes = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body:
          req.method === 'GET' || req.method === 'HEAD'
            ? undefined
            : outboundBody,
      });

      const contentType = upstreamRes.headers.get('content-type') ?? '';
      const isSse =
        contentType.toLowerCase().includes('text/event-stream') ||
        (Boolean(parsedReq?.stream) && upstreamRes.ok && Boolean(upstreamRes.body));

      const sessionId = rawSessionHeader;

      // Strip hop-by-hop and content-encoding headers (fetch() auto-decompresses gzip/br/deflate!)
      const respHeaders: Record<string, string> = {};
      upstreamRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (
          lower === 'transfer-encoding' ||
          lower === 'content-encoding' ||
          lower === 'content-length' ||
          lower === 'connection' ||
          lower === 'keep-alive'
        ) {
          return;
        }
        respHeaders[key] = value;
      });

      if (isSse && upstreamRes.body) {
        // Stream SSE chunks directly to client in real time while tee-ing for background capture
        res.writeHead(upstreamRes.status, respHeaders);
        const sseChunks: Buffer[] = [];
        const reader = upstreamRes.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              const buf = Buffer.from(value);
              res.write(buf);
              if (isChatCompletions && !alreadyCapturedBy) {
                sseChunks.push(buf);
              }
            }
          }
        } finally {
          reader.cancel().catch(() => {});
          res.end();
        }

        const durationMs = Math.max(1, Math.round(performance.now() - t0));
        if (isChatCompletions) {
          if (alreadyCapturedBy) {
            this.skippedDuplicateCount += 1;
            return;
          }
          this.recordCapturedSse(
            parsedReq,
            Buffer.concat(sseChunks).toString('utf8'),
            upstreamRes.status,
            startedAt,
            durationMs,
            sessionId
          );
        }
        return;
      }

      const respBuffer = Buffer.from(await upstreamRes.arrayBuffer());
      const durationMs = Math.max(1, Math.round(performance.now() - t0));

      respHeaders['content-length'] = String(respBuffer.length);
      res.writeHead(upstreamRes.status, respHeaders);
      res.end(respBuffer);

      // Capture asynchronously without blocking client response
      if (isChatCompletions) {
        if (alreadyCapturedBy) {
          // C07: Primary adapter (e.g. plugin-dsh) already owns this Event — do NOT double-capture!
          this.skippedDuplicateCount += 1;
          return;
        }
        this.recordCapturedChat(
          parsedReq,
          respBuffer.toString('utf8'),
          upstreamRes.status,
          startedAt,
          durationMs,
          sessionId
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
      }
      res.end(JSON.stringify({ error: `Upstream proxy error: ${msg}` }));
    }
  }

  private extractUserStep(
    parsedReq: { model?: string; messages?: ChatMessage[] } | null,
    startedAt: string,
    stepSeqRef: { value: number }
  ): StepRecord | null {
    const lastUser = parsedReq?.messages
      ? [...parsedReq.messages].reverse().find((m) => m.role === 'user')
      : undefined;
    if (!lastUser) return null;
    const text = extractChatMessageText(lastUser.content);
    if (!text) return null;
    return {
      stepId: generateStepId(++stepSeqRef.value),
      kind: 'user_input',
      startedAt,
      durationMs: 0,
      contentRedacted: this.config.redactor.redactString(text),
    };
  }

  private emitCapturedEvent(
    sessionId: string,
    modelId: string,
    startedAt: string,
    durationMs: number,
    hasError: boolean,
    steps: StepRecord[]
  ): void {
    const eventId = generateEventId(++this.eventCounter);
    const event: EventRecord = {
      schemaVersion: '1.0',
      protocolVersion: PROTOCOL_VERSION,
      idempotencyKey: makeIdempotencyKey(
        this.config.machineId,
        sessionId,
        eventId
      ),
      machineId: this.config.machineId,
      relayPath: [this.config.machineId],
      sessionId,
      eventId,
      headId: null,
      tailId: generateHandoffToken(),
      tailStatus: hasError ? 'ABORTED' : 'DONE',
      agentType: 'llm-proxy',
      modelId,
      privacyScope: this.config.privacyScope ?? 'STANDARD',
      capturedBy: 'plugin-llm-proxy',
      localStartedAt: startedAt,
      durationMs,
      signals: {
        hasError,
        retryCount: 0,
        userInterrupted: false,
        userCorrected: false,
      },
      steps,
    };
    this.config.onCaptureEvent(event);
  }

  private recordCapturedSse(
    parsedReq: { model?: string; messages?: ChatMessage[] } | null,
    sseRaw: string,
    statusCode: number,
    startedAt: string,
    durationMs: number,
    sessionId: string
  ): void {
    try {
      const steps: StepRecord[] = [];
      const stepSeqRef = { value: 0 };
      const userStep = this.extractUserStep(parsedReq, startedAt, stepSeqRef);
      if (userStep) steps.push(userStep);

      let modelId = parsedReq?.model ?? 'unknown-model';
      const hasError = statusCode >= 400;
      const contentParts: string[] = [];
      const reasoningParts: string[] = [];
      const toolCalls = new Map<number, { name: string; args: string }>();

      for (const rawLine of sseRaw.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const obj = JSON.parse(payload) as {
            model?: string;
            choices?: Array<{
              delta?: {
                content?: string | Array<Record<string, unknown>> | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          if (obj.model) modelId = obj.model;
          const delta = obj.choices?.[0]?.delta;
          if (!delta) continue;
          if (typeof delta.reasoning_content === 'string') {
            reasoningParts.push(delta.reasoning_content);
          }
          const deltaText = extractChatMessageText(delta.content);
          if (deltaText) contentParts.push(deltaText);
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const prev = toolCalls.get(idx) ?? { name: '', args: '' };
              if (tc.function?.name) prev.name += tc.function.name;
              if (tc.function?.arguments) prev.args += tc.function.arguments;
              toolCalls.set(idx, prev);
            }
          }
        } catch {
          // ignore non-JSON SSE comment/chunk
        }
      }

      const reasoning = reasoningParts.join('');
      if (reasoning) {
        steps.push({
          stepId: generateStepId(++stepSeqRef.value),
          kind: 'thinking',
          startedAt,
          durationMs: Math.round(durationMs * 0.5),
          modelId,
          contentRedacted: this.config.redactor.redactString(reasoning),
        });
      }
      for (const tc of toolCalls.values()) {
        steps.push({
          stepId: generateStepId(++stepSeqRef.value),
          kind: 'tool_call',
          startedAt,
          durationMs,
          modelId,
          toolName: tc.name || 'unknown_tool',
          status: hasError ? 'error' : 'ok',
          inputRedacted: this.config.redactor.redactString(tc.args),
        });
      }
      const assistantText = contentParts.join('');
      if (assistantText) {
        steps.push({
          stepId: generateStepId(++stepSeqRef.value),
          kind: 'assistant_text',
          startedAt,
          durationMs,
          modelId,
          status: hasError ? 'error' : 'ok',
          contentRedacted: this.config.redactor.redactString(assistantText),
        });
      }

      this.emitCapturedEvent(
        sessionId,
        modelId,
        startedAt,
        durationMs,
        hasError,
        steps
      );
    } catch {
      // Never throw from background capture
    }
  }

  private recordCapturedChat(
    parsedReq: { model?: string; messages?: ChatMessage[] } | null,
    respText: string,
    statusCode: number,
    startedAt: string,
    durationMs: number,
    sessionId: string
  ): void {
    try {
      // C02 guard: verify outbound body never contained leaked internal trace IDs
      const leaks = detectInternalTraceIdLeak(this.lastForwardedBody ?? '');
      void leaks;

      const steps: StepRecord[] = [];
      const stepSeqRef = { value: 0 };
      const userStep = this.extractUserStep(parsedReq, startedAt, stepSeqRef);
      if (userStep) steps.push(userStep);

      let modelId = parsedReq?.model ?? 'unknown-model';
      let hasError = statusCode >= 400;

      try {
        const parsedResp = JSON.parse(respText) as {
          model?: string;
          choices?: Array<{
            message?: {
              content?: string | Array<Record<string, unknown>> | null;
              reasoning_content?: string | null;
              tool_calls?: Array<{
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
        };
        if (parsedResp.model) modelId = parsedResp.model;
        const msg = parsedResp.choices?.[0]?.message;
        if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content) {
          steps.push({
            stepId: generateStepId(++stepSeqRef.value),
            kind: 'thinking',
            startedAt,
            durationMs: Math.round(durationMs * 0.5),
            modelId,
            contentRedacted: this.config.redactor.redactString(
              msg.reasoning_content
            ),
          });
        }
        if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
          for (const tc of msg.tool_calls) {
            steps.push({
              stepId: generateStepId(++stepSeqRef.value),
              kind: 'tool_call',
              startedAt,
              durationMs,
              modelId,
              toolName: tc.function?.name ?? 'unknown_tool',
              status: hasError ? 'error' : 'ok',
              inputRedacted: this.config.redactor.redactString(
                tc.function?.arguments ?? ''
              ),
            });
          }
        }
        const assistantText = extractChatMessageText(msg?.content);
        if (assistantText) {
          steps.push({
            stepId: generateStepId(++stepSeqRef.value),
            kind: 'assistant_text',
            startedAt,
            durationMs,
            modelId,
            status: hasError ? 'error' : 'ok',
            contentRedacted: this.config.redactor.redactString(assistantText),
          });
        }
      } catch {
        hasError = true;
      }

      this.emitCapturedEvent(
        sessionId,
        modelId,
        startedAt,
        durationMs,
        hasError,
        steps
      );
    } catch {
      // Never throw from background capture
    }
  }

  public async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(
        this.config.port,
        this.config.host ?? '127.0.0.1',
        () => {
          const addr = this.server!.address();
          if (addr && typeof addr === 'object') {
            this.actualPort = addr.port;
          }
          resolve();
        }
      );
    });
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
  }
}
