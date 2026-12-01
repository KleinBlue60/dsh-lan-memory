import { contain, type MemdClient } from './memd-client.js';

export interface ContentBlockLike {
  type?: string;
  text?: string;
  [key: string]: unknown;
}

export interface SessionHeaderLike {
  id?: string;
  cwd?: string;
  parentSession?: string;
  isSeeded?: boolean;
}

export interface SessionLike {
  id: string;
  seq?: number;
  header?: SessionHeaderLike;
}

export interface SessionEventLike {
  type: string;
  seq: number;
  time: number;
  data?: Record<string, unknown>;
}

export interface TurnBuffer {
  turn: number;
  startedAtMs: number;
  steps: Array<Record<string, unknown>>;
  toolStarts: Map<string, { startedAtMs: number; name: string }>;
  hasError: boolean;
  retryCount: number;
  userInterrupted: boolean;
  userCorrected: boolean;
}

export interface LiveDshSession {
  sessionId: string;
  parentSessionId?: string;
  cwd?: string;
  modelId: string;
  turnSeq: number;
  lastCapturedSeq: number;
  currentTurn: TurnBuffer | null;
}

export type SessionRegistry = Map<string, LiveDshSession>;

export interface SessionCaptureContextLike {
  on(event: string, listener: (...args: any[]) => any): () => void;
  effect(callback: () => (() => void) | void, label?: string): () => void;
  sessions?: {
    list(): SessionLike[];
  };
  logger?: {
    info?(...args: unknown[]): void;
  };
}

/**
 * Module-scope HMR cursor (mirrors dsh-session-telemetry):
 * prevents hot-reloading cordis.patch.yml from replaying already-captured events.
 */
const capturedSeqCursor = new WeakMap<object, number>();

const CORRECTION_PATTERN =
  /不对|错了|重新来|撤回|别这样|不要这么|搞错了|wrong|mistake|undo|do not do that|instead/i;

const SAFE_ID_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function sanitizeDshSessionId(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/_+/g, '_')
    .slice(0, 64);
  if (cleaned && SAFE_ID_SEGMENT_RE.test(cleaned)) {
    return cleaned;
  }
  const hash = Math.abs(
    Array.from(String(raw ?? '')).reduce(
      (acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0,
      7
    )
  ).toString(36);
  return `dsh_${hash}`.slice(0, 64);
}

function formatStepId(index: number): string {
  return `p_${String(index).padStart(3, '0')}`;
}

function formatEventId(seq: number): string {
  return `e_${String(Math.max(1, Math.floor(seq))).padStart(3, '0')}`;
}

function safeIso(epochMs?: number): string {
  try {
    return new Date(typeof epochMs === 'number' ? epochMs : Date.now()).toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function extractBlocks(content: unknown, blockType: 'text' | 'reasoning'): string {
  if (typeof content === 'string') {
    return blockType === 'text' ? content : '';
  }
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content as ContentBlockLike[]) {
    if (
      item &&
      item.type === blockType &&
      typeof item.text === 'string' &&
      item.text.length > 0
    ) {
      parts.push(item.text);
    }
  }
  return parts.join('\n').trim();
}

function safeJsonParse(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return { raw: trimmed.slice(0, 2048) };
  }
}

function createTurnBuffer(turn: number, timeMs?: number): TurnBuffer {
  return {
    turn,
    startedAtMs: typeof timeMs === 'number' ? timeMs : Date.now(),
    steps: [],
    toolStarts: new Map(),
    hasError: false,
    retryCount: 0,
    userInterrupted: false,
    userCorrected: false,
  };
}

export function registerDshSessionCapture(
  ctx: SessionCaptureContextLike,
  client: MemdClient,
  liveSessions: SessionRegistry
): void {
  const flushTurn = (
    state: LiveDshSession,
    tailStatus: 'DONE' | 'ABORTED' | 'HANDOFF',
    endedAtMs?: number,
    eventSeqHint?: number
  ): void => {
    const turn = state.currentTurn;
    if (!turn) return;
    state.currentTurn = null;
    if (turn.steps.length === 0 && !turn.hasError) return;

    // Derive monotonic event sequence from session event.seq so HMR/reloads never collide on e_001
    const seqFloor =
      typeof eventSeqHint === 'number' && Number.isFinite(eventSeqHint) && eventSeqHint > 0
        ? Math.floor(eventSeqHint)
        : state.lastCapturedSeq > 0
          ? state.lastCapturedSeq
          : state.turnSeq + 1;
    state.turnSeq = Math.max(state.turnSeq + 1, seqFloor);
    const durationMs = Math.max(
      1,
      Math.round((endedAtMs ?? Date.now()) - turn.startedAtMs)
    );

    client.postFireAndForget('/local/capture', {
      sessionId: state.sessionId,
      parentSessionId: state.parentSessionId,
      eventId: formatEventId(state.turnSeq),
      tailStatus,
      agentType: 'dsh',
      modelId: state.modelId || 'unknown',
      capturedBy: 'plugin-dsh',
      workspacePath: state.cwd,
      durationMs,
      signals: {
        hasError: turn.hasError,
        retryCount: turn.retryCount,
        userInterrupted: turn.userInterrupted,
        userCorrected: turn.userCorrected,
      },
      steps: turn.steps,
    });
  };

  const adoptSession = (session: SessionLike, isExistingOnReload: boolean): void => {
    if (!session || typeof session.id !== 'string') return;
    if (liveSessions.has(session.id)) return;

    const existingCursor = capturedSeqCursor.get(session);
    const lastCapturedSeq =
      existingCursor !== undefined
        ? existingCursor
        : isExistingOnReload && typeof session.seq === 'number'
          ? session.seq
          : -1;

    const safeSessionId = sanitizeDshSessionId(session.id);
    const parentRaw = session.header?.parentSession;
    const safeParentSessionId =
      typeof parentRaw === 'string' && parentRaw.trim()
        ? sanitizeDshSessionId(parentRaw)
        : undefined;
    const state: LiveDshSession = {
      sessionId: safeSessionId,
      parentSessionId:
        safeParentSessionId && safeParentSessionId !== safeSessionId
          ? safeParentSessionId
          : undefined,
      cwd: session.header?.cwd,
      modelId: 'unknown',
      turnSeq: Math.max(0, lastCapturedSeq),
      lastCapturedSeq,
      currentTurn: null,
    };
    liveSessions.set(session.id, state);

    client.postFireAndForget('/local/session/start', {
      sessionId: state.sessionId,
      agentType: 'dsh',
      modelId: state.modelId,
      workspacePath: state.cwd,
    });
  };

  const ensureTurn = (
    state: LiveDshSession,
    turnNum: number,
    timeMs?: number
  ): TurnBuffer => {
    if (!state.currentTurn) {
      state.currentTurn = createTurnBuffer(turnNum, timeMs);
    }
    return state.currentTurn;
  };

  const handleSessionEvent = (session: SessionLike, event: SessionEventLike): void => {
    if (!session || typeof session.id !== 'string' || !event) return;
    if (!liveSessions.has(session.id)) {
      adoptSession(session, false);
    }
    const state = liveSessions.get(session.id);
    if (!state) return;

    if (typeof event.seq === 'number') {
      if (event.seq <= state.lastCapturedSeq) return;
      state.lastCapturedSeq = event.seq;
      capturedSeqCursor.set(session, event.seq);
    }

    const data = (event.data ?? {}) as Record<string, any>;

    switch (event.type) {
      case 'request/header': {
        const model = data.header?.config?.model;
        if (typeof model === 'string' && model.trim()) {
          state.modelId = model;
        }
        break;
      }

      case 'request/context': {
        if (typeof data.model === 'string' && data.model.trim()) {
          state.modelId = data.model;
        }
        break;
      }

      case 'turn/start': {
        if (state.currentTurn) {
          flushTurn(state, 'DONE', event.time, event.seq);
        }
        const turnNum = typeof data.turn === 'number' ? data.turn : 0;
        state.currentTurn = createTurnBuffer(turnNum, event.time);
        break;
      }

      case 'user/message': {
        const sourceKind = data.source?.kind;
        if (sourceKind && sourceKind !== 'user') break;
        const text = extractBlocks(data.content, 'text');
        if (!text) break;
        const turn = ensureTurn(state, 0, event.time);
        if (CORRECTION_PATTERN.test(text)) {
          turn.userCorrected = true;
        }
        turn.steps.push({
          stepId: formatStepId(turn.steps.length + 1),
          kind: 'user_input',
          startedAt: safeIso(event.time),
          durationMs: 0,
          status: 'ok',
          contentRedacted: text.slice(0, 16_384),
        });
        break;
      }

      case 'assistant/message': {
        const msg = (data.message ?? {}) as Record<string, any>;
        const msgModel = msg.source?.model;
        if (typeof msgModel === 'string' && msgModel.trim()) {
          state.modelId = msgModel;
        }
        const turnNum = typeof data.turn === 'number' ? data.turn : 0;
        const turn = ensureTurn(state, turnNum, event.time);
        if (data.interrupted === true) {
          turn.userInterrupted = true;
        }
        const reasoning = extractBlocks(msg.content, 'reasoning');
        if (reasoning) {
          turn.steps.push({
            stepId: formatStepId(turn.steps.length + 1),
            kind: 'thinking',
            startedAt: safeIso(event.time),
            durationMs: 0,
            modelId: state.modelId,
            status: 'ok',
            contentRedacted: reasoning.slice(0, 16_384),
          });
        }
        const text = extractBlocks(msg.content, 'text');
        if (text) {
          turn.steps.push({
            stepId: formatStepId(turn.steps.length + 1),
            kind: 'assistant_text',
            startedAt: safeIso(event.time),
            durationMs: 0,
            modelId: state.modelId,
            status: data.interrupted === true ? 'aborted' : 'ok',
            contentRedacted: text.slice(0, 16_384),
          });
        }
        break;
      }

      case 'tool/call': {
        const turnNum = typeof data.turn === 'number' ? data.turn : 0;
        const turn = ensureTurn(state, turnNum, event.time);
        const callId =
          typeof data.callId === 'string'
            ? data.callId
            : `call_${turn.steps.length + 1}`;
        const toolName =
          typeof data.name === 'string' ? data.name : 'unknown_tool';
        turn.toolStarts.set(callId, {
          startedAtMs: typeof event.time === 'number' ? event.time : Date.now(),
          name: toolName,
        });
        turn.steps.push({
          stepId: formatStepId(turn.steps.length + 1),
          kind: 'tool_call',
          startedAt: safeIso(event.time),
          durationMs: 0,
          modelId: state.modelId,
          toolName,
          status: 'ok',
          inputRedacted: safeJsonParse(data.arguments),
        });
        break;
      }

      case 'tool/result': {
        const turnNum = typeof data.turn === 'number' ? data.turn : 0;
        const turn = ensureTurn(state, turnNum, event.time);
        const msg = (data.message ?? {}) as Record<string, any>;
        const callId =
          typeof msg.toolCallId === 'string'
            ? msg.toolCallId
            : typeof msg.source?.callId === 'string'
              ? msg.source.callId
              : '';
        const startInfo = callId ? turn.toolStarts.get(callId) : undefined;
        if (callId) turn.toolStarts.delete(callId);

        const durationMs = startInfo
          ? Math.max(
              0,
              Math.round((event.time ?? Date.now()) - startInfo.startedAtMs)
            )
          : 0;
        const isError = msg.isError === true || Boolean(data.error);
        if (isError) {
          turn.hasError = true;
          turn.retryCount += 1;
        }
        const outputText = extractBlocks(msg.content, 'text');
        const errText =
          typeof data.error?.message === 'string'
            ? data.error.message
            : typeof data.error?.reason === 'string'
              ? data.error.reason
              : isError && outputText
                ? outputText.slice(0, 400)
                : undefined;

        turn.steps.push({
          stepId: formatStepId(turn.steps.length + 1),
          kind: 'tool_result',
          startedAt: safeIso(event.time),
          durationMs,
          toolName: startInfo?.name ?? 'tool',
          status: isError ? 'error' : 'ok',
          outputRedacted: outputText ? outputText.slice(0, 16_384) : undefined,
          errorMessage: errText,
        });
        break;
      }

      case 'turn/end': {
        const turnNum = typeof data.turn === 'number' ? data.turn : 0;
        const turn = ensureTurn(state, turnNum, event.time);
        const reason = (data.reason ?? {}) as Record<string, any>;
        const reasonKind =
          typeof reason.kind === 'string' ? reason.kind : 'completed';

        let tailStatus: 'DONE' | 'ABORTED' | 'HANDOFF' = 'DONE';
        if (reasonKind === 'error') {
          turn.hasError = true;
          tailStatus = 'ABORTED';
          const errMsg =
            typeof reason.error?.message === 'string'
              ? reason.error.message
              : 'Turn failed with error';
          turn.steps.push({
            stepId: formatStepId(turn.steps.length + 1),
            kind: 'assistant_text',
            startedAt: safeIso(event.time),
            durationMs: 0,
            modelId: state.modelId,
            status: 'error',
            errorMessage: errMsg,
          });
        } else if (reasonKind === 'aborted' || reasonKind === 'interrupted') {
          tailStatus = 'ABORTED';
          if (reason.reason?.kind === 'user') {
            turn.userInterrupted = true;
          }
        }

        flushTurn(state, tailStatus, event.time, event.seq);
        break;
      }

      default:
        break;
    }
  };

  ctx.on('session/created', (session: SessionLike) => {
    contain(() => adoptSession(session, false));
  });

  ctx.on('session/event', (session: SessionLike, event: SessionEventLike) => {
    contain(() => handleSessionEvent(session, event));
  });

  // Return void synchronously so turn latency is never blocked.
  ctx.on('session/flush', () => undefined);

  ctx.on('session/disposed', (session: SessionLike) => {
    contain(() => {
      if (!session || typeof session.id !== 'string') return;
      const state = liveSessions.get(session.id);
      const stopSid = state?.sessionId ?? sanitizeDshSessionId(session.id);
      if (state) {
        flushTurn(state, 'ABORTED');
        liveSessions.delete(session.id);
      }
      client.postFireAndForget('/local/session/stop', {
        sessionId: stopSid,
        terminationReason: 'disposed',
        dispose: true,
      });
    });
  });

  ctx.on(
    'agent/error',
    (payload: { agent?: { session?: { id?: string } }; error?: unknown }) => {
      contain(() => {
        const sid = payload?.agent?.session?.id;
        if (!sid) return;
        const state = liveSessions.get(sid);
        if (!state) return;
        const turn = ensureTurn(state, 0);
        turn.hasError = true;
        const msg =
          payload.error instanceof Error
            ? payload.error.message
            : String(payload.error ?? 'Unknown agent error');
        turn.steps.push({
          stepId: formatStepId(turn.steps.length + 1),
          kind: 'assistant_text',
          startedAt: safeIso(),
          durationMs: 0,
          modelId: state.modelId,
          status: 'error',
          errorMessage: msg.slice(0, 1000),
        });
      });
    }
  );

  if (ctx.sessions && typeof ctx.sessions.list === 'function') {
    for (const existing of ctx.sessions.list()) {
      contain(() => adoptSession(existing, true));
    }
  }

  ctx.effect(() => () => {
    for (const state of liveSessions.values()) {
      contain(() => {
        flushTurn(state, 'ABORTED');
        client.postFireAndForget('/local/session/stop', {
          sessionId: state.sessionId,
          terminationReason: 'plugin_unloaded',
        });
      });
    }
    liveSessions.clear();
  }, 'lan-memory session capture cleanup');

  ctx.logger?.info?.('[lan-memory-dsh] session capture active');
}
