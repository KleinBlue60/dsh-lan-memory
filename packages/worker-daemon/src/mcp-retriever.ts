import crypto from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  MemoryHitRecord,
  ProposeLearningRequest,
  ProposeLearningResponse,
} from '@lan-memory/protocol';
import { ReadOnlySnapshotCache } from './readonly-sync.js';
import { ContextPager } from './context-pager.js';

export interface McpRetrieverOptions {
  machineId: string;
  snapshotCache: ReadOnlySnapshotCache;
  contextPager: ContextPager;
  fetchRawFromMaster: (
    machineId: string,
    sessionId: string,
    eventId: string
  ) => Promise<unknown>;
  fetchChainFromMaster: (
    machineId: string,
    sessionId: string,
    eventId: string
  ) => Promise<unknown>;
  proposeLearning?: (
    input: ProposeLearningRequest
  ) => Promise<ProposeLearningResponse>;
  onMemoryHit?: (hit: MemoryHitRecord) => void;
  defaultMaxChars?: number;
  /**
   * When set (e.g. standalone Antigravity MCP stdio mode), forwards all retrieval & proposal calls
   * to the running local `memd` HTTP server (`/local/memory/*`), falling back gracefully to local disk
   * cache/pages if `memd` is offline.
   */
  memdBaseUrl?: string;
  memdTimeoutMs?: number;
}

/**
 * E07 & Wave 3: 4-Level Progressive Disclosure Memory Retriever, Virtual Page-In & /learn Proposal MCP Server.
 * L1: memory_list_anchors      -> dates / topic categories / skill names (~0 tokens)
 * L2: memory_scan_summaries    -> timeline lines with [ERR/PITFALL] & [VERIFIED] or topic file list
 * L3: memory_load_curated      -> curated decision/pitfall/verified or dynamic model-specific skill (token-budgeted)
 * L4: memory_trace_raw         -> on-demand raw event / cross-machine causal chain from Master
 * Paging: memory_read_page     -> recall offloaded external page mem://page/N
 * Learn: memory_propose_learning -> submit consolidated memory/skill proposal onto NAS Master review queue
 */
export class MemoryMcpRetriever {
  private readonly defaultMaxChars: number;
  private readonly memdBaseUrl?: string;
  private readonly memdTimeoutMs: number;

  constructor(private readonly opts: McpRetrieverOptions) {
    this.defaultMaxChars = opts.defaultMaxChars ?? 6000;
    this.memdBaseUrl = opts.memdBaseUrl?.replace(/\/$/, '');
    this.memdTimeoutMs = opts.memdTimeoutMs ?? 5000;
  }

  private async tryForwardToMemd<T>(
    method: 'GET' | 'POST',
    apiPath: string,
    body?: unknown,
    timeoutMsOverride?: number
  ): Promise<{ reached: true; data: T } | { reached: false }> {
    if (!this.memdBaseUrl) return { reached: false };
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      timeoutMsOverride ?? this.memdTimeoutMs
    );
    try {
      const res = await fetch(`${this.memdBaseUrl}${apiPath}`, {
        method,
        headers:
          method === 'POST' ? { 'content-type': 'application/json' } : undefined,
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        let extractedError = text.slice(0, 500) || `HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(text) as { error?: unknown };
          if (typeof errJson.error === 'string' && errJson.error) {
            extractedError = errJson.error;
          }
        } catch {
          // keep raw error text
        }
        return {
          reached: true,
          data: {
            ok: false,
            status: res.status,
            error: extractedError,
          } as T,
        };
      }
      const parsed = text ? (JSON.parse(text) as T) : ({} as T);
      return { reached: true, data: parsed };
    } catch {
      return { reached: false };
    } finally {
      clearTimeout(timer);
    }
  }

  /** L1: Anchors (directory-level progressive entry) */
  public listAnchors(): {
    revision: string | null;
    timelineDates: string[];
    topicCategories: string[];
    skills: string[];
  } {
    const cache = this.opts.snapshotCache;
    const timelineDates = cache
      .listPaths('timeline/')
      .map((p) => p.replace(/^timeline\//, '').replace(/\.md$/, ''));

    const topicCategories = [
      ...new Set(
        cache
          .listPaths('topics/')
          .map((p) => p.split('/')[1])
          .filter(Boolean)
      ),
    ];

    const skills = [
      ...new Set(
        cache
          .listPaths('skills/')
          .filter((p) => p.endsWith('/base.md'))
          .map((p) => p.split('/')[1])
      ),
    ];

    return {
      revision: cache.getCurrentRevision(),
      timelineDates,
      topicCategories,
      skills,
    };
  }

  /** L2: Scan lightweight summaries */
  public scanSummaries(params: {
    scope: 'timeline' | 'topics';
    date?: string;
    category?: string;
    maxChars?: number;
  }): { revision: string | null; entries: string[]; truncated: boolean } {
    const cache = this.opts.snapshotCache;
    const limit = params.maxChars ?? this.defaultMaxChars;

    if (params.scope === 'timeline') {
      const dates = params.date
        ? [params.date]
        : cache
            .listPaths('timeline/')
            .map((p) => p.replace(/^timeline\//, '').replace(/\.md$/, ''))
            .slice(-3);
      const lines: string[] = [];
      let total = 0;
      let truncated = false;
      for (const d of dates) {
        const text = cache.readFile(`timeline/${d}.md`);
        if (!text) continue;
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          if (total + line.length > limit) {
            truncated = true;
            break;
          }
          lines.push(`[${d}] ${line}`);
          total += line.length;
        }
        if (truncated) break;
      }
      return {
        revision: cache.getCurrentRevision(),
        entries: lines,
        truncated,
      };
    }

    const prefix = params.category ? `topics/${params.category}/` : 'topics/';
    const files = cache.listPaths(prefix);
    const entries: string[] = [];
    let total = 0;
    let truncated = false;
    for (const rel of files) {
      const content = cache.readFile(rel) ?? '';
      const firstLine =
        content
          .split(/\r?\n/)
          .find((l) => l.trim().length > 0)
          ?.slice(0, 120) ?? '';
      const line = `${rel} :: ${firstLine}`;
      if (total + line.length > limit) {
        truncated = true;
        break;
      }
      entries.push(line);
      total += line.length;
    }
    return {
      revision: cache.getCurrentRevision(),
      entries,
      truncated,
    };
  }

  /** L3: Load curated memory file or model-specific skill (with strict Token budget) */
  public loadCurated(params: {
    path?: string;
    skillName?: string;
    modelId?: string;
    sessionId?: string;
    eventId?: string;
    maxChars?: number;
  }): {
    found: boolean;
    revision: string | null;
    matchedModelOverlay?: string | null;
    content: string;
    truncated: boolean;
  } {
    const cache = this.opts.snapshotCache;
    const limit = params.maxChars ?? this.defaultMaxChars;

    if (params.skillName) {
      const resolved = cache.resolveSkillForModel(
        params.skillName,
        params.modelId ?? 'default'
      );
      if (!resolved) {
        return {
          found: false,
          revision: cache.getCurrentRevision(),
          content: '',
          truncated: false,
        };
      }
      this.emitHit('skill', params.skillName, params);
      const truncated = resolved.content.length > limit;
      return {
        found: true,
        revision: resolved.revision,
        matchedModelOverlay: resolved.matchedModelOverlay,
        content: truncated
          ? `${resolved.content.slice(0, limit)}\n...[truncated by token budget]`
          : resolved.content,
        truncated,
      };
    }

    if (!params.path) {
      return {
        found: false,
        revision: cache.getCurrentRevision(),
        content: '',
        truncated: false,
      };
    }

    // Security guard: staging/ is NEVER exposed through retrieval
    if (params.path.replace(/\\/g, '/').startsWith('staging/')) {
      throw new Error('Access denied: staging/ memories cannot be retrieved');
    }

    const raw = cache.readFile(params.path);
    if (raw === null) {
      return {
        found: false,
        revision: cache.getCurrentRevision(),
        content: '',
        truncated: false,
      };
    }

    const targetType = params.path.includes('decisions/')
      ? 'decision'
      : params.path.includes('pitfalls/')
        ? 'pitfall'
        : 'verified';
    this.emitHit(targetType, params.path, params);

    const truncated = raw.length > limit;
    return {
      found: true,
      revision: cache.getCurrentRevision(),
      content: truncated
        ? `${raw.slice(0, limit)}\n...[truncated by token budget]`
        : raw,
      truncated,
    };
  }

  private emitHit(
    targetType: MemoryHitRecord['targetType'],
    targetId: string,
    params: { modelId?: string; sessionId?: string; eventId?: string }
  ): void {
    this.opts.onMemoryHit?.({
      idempotencyKey: `hit_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      machineId: this.opts.machineId,
      sessionId: params.sessionId ?? 'mcp_direct',
      eventId: params.eventId ?? 'e_000',
      targetType,
      targetId,
      skillVersion: this.opts.snapshotCache.getCurrentRevision() ?? undefined,
      modelId: params.modelId ?? 'unknown',
      timestamp: new Date().toISOString(),
    });
  }

  /** L4: On-demand raw event / cross-machine causal trace */
  public async traceRaw(params: {
    machineId: string;
    sessionId: string;
    eventId: string;
    includeChain?: boolean;
  }): Promise<unknown> {
    if (params.includeChain) {
      return this.opts.fetchChainFromMaster(
        params.machineId,
        params.sessionId,
        params.eventId
      );
    }
    return this.opts.fetchRawFromMaster(
      params.machineId,
      params.sessionId,
      params.eventId
    );
  }

  /** Virtual Memory Page-In: read offloaded external page mem://page/N */
  public readPage(params: {
    sessionId: string;
    pageId: string;
    maxChars?: number;
  }): { found: boolean; pageId: string; content: string; truncated: boolean } {
    const res = this.opts.contextPager.readPage(params.sessionId, params.pageId);
    if (!res) {
      return { found: false, pageId: params.pageId, content: '', truncated: false };
    }
    const limit = params.maxChars ?? this.defaultMaxChars;
    const truncated = res.content.length > limit;
    return {
      found: true,
      pageId: params.pageId,
      content: truncated
        ? `${res.content.slice(0, limit)}\n...[truncated by token budget]`
        : res.content,
      truncated,
    };
  }

  /** Wave 3: Submit a consolidated /learn memory or skill proposal into NAS Master review queue */
  public async proposeLearning(
    params: ProposeLearningRequest
  ): Promise<ProposeLearningResponse> {
    if (!this.opts.proposeLearning) {
      throw new Error(
        'proposeLearning handler is not available (memd daemon offline or unconfigured)'
      );
    }
    return this.opts.proposeLearning(params);
  }

  /**
   * Executes an MCP tool call by name, routing through live `memd` when `memdBaseUrl` is configured
   * and falling back gracefully to local disk cache/pages when `memd` is offline.
   */
  public async invokeTool(
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<unknown> {
    switch (name) {
      case 'memory_list_anchors': {
        const fwd = await this.tryForwardToMemd('GET', '/local/memory/anchors');
        return fwd.reached ? fwd.data : this.listAnchors();
      }
      case 'memory_scan_summaries': {
        const fwd = await this.tryForwardToMemd(
          'POST',
          '/local/memory/summaries',
          args
        );
        return fwd.reached
          ? fwd.data
          : this.scanSummaries(
              args as Parameters<MemoryMcpRetriever['scanSummaries']>[0]
            );
      }
      case 'memory_load_curated': {
        const fwd = await this.tryForwardToMemd(
          'POST',
          '/local/memory/curated',
          args
        );
        return fwd.reached
          ? fwd.data
          : this.loadCurated(
              args as Parameters<MemoryMcpRetriever['loadCurated']>[0]
            );
      }
      case 'memory_trace_raw': {
        const fwd = await this.tryForwardToMemd(
          'POST',
          '/local/memory/trace',
          args
        );
        return fwd.reached
          ? fwd.data
          : this.traceRaw(
              args as Parameters<MemoryMcpRetriever['traceRaw']>[0]
            );
      }
      case 'memory_read_page': {
        const fwd = await this.tryForwardToMemd(
          'POST',
          '/local/memory/page',
          args
        );
        return fwd.reached
          ? fwd.data
          : this.readPage(
              args as Parameters<MemoryMcpRetriever['readPage']>[0]
            );
      }
      case 'memory_propose_learning': {
        const fwd = await this.tryForwardToMemd(
          'POST',
          '/local/memory/propose',
          args,
          Math.max(this.memdTimeoutMs, 12_000)
        );
        if (fwd.reached) return fwd.data;
        if (this.opts.proposeLearning) {
          return this.proposeLearning(
            args as unknown as ProposeLearningRequest
          );
        }
        return {
          ok: false,
          offline: true,
          error:
            'Local memd daemon is offline; start memd so /learn proposals can be anchored to WAL and uploaded to NAS Master.',
        };
      }
      default:
        throw new Error(`Unknown MCP memory tool: ${name}`);
    }
  }

  /**
   * Builds a standard MCP Server instance (compatible with Antigravity, Claude Code, dsh, etc.).
   */
  public createMcpServer(): Server {
    const server = new Server(
      { name: 'lan-memory-mcp', version: '0.2.0' },
      { capabilities: { tools: {} } }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'memory_list_anchors',
          description:
            'L1 Progressive Retrieval: List available timeline dates, topic categories, and skills (ultra-low token).',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'memory_scan_summaries',
          description:
            'L2 Progressive Retrieval: Scan timeline event summaries (with [ERR/PITFALL] & [VERIFIED] tags) or topic index.',
          inputSchema: {
            type: 'object',
            properties: {
              scope: { type: 'string', enum: ['timeline', 'topics'] },
              date: { type: 'string' },
              category: { type: 'string' },
              maxChars: { type: 'number' },
            },
            required: ['scope'],
          },
        },
        {
          name: 'memory_load_curated',
          description:
            'L3 Progressive Retrieval: Load curated decision/pitfall/verified memory or model-specific distilled skill.',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              skillName: { type: 'string' },
              modelId: { type: 'string' },
              maxChars: { type: 'number' },
            },
          },
        },
        {
          name: 'memory_trace_raw',
          description:
            'L4 Progressive Retrieval: On-demand trace of raw event steps or cross-machine causal chain from Master.',
          inputSchema: {
            type: 'object',
            properties: {
              machineId: { type: 'string' },
              sessionId: { type: 'string' },
              eventId: { type: 'string' },
              includeChain: { type: 'boolean' },
            },
            required: ['machineId', 'sessionId', 'eventId'],
          },
        },
        {
          name: 'memory_read_page',
          description:
            'Context Paging Page-In: Retrieve full content of an offloaded external page (e.g., mem://page/1).',
          inputSchema: {
            type: 'object',
            properties: {
              sessionId: { type: 'string' },
              pageId: { type: 'string' },
              maxChars: { type: 'number' },
            },
            required: ['sessionId', 'pageId'],
          },
        },
        {
          name: 'memory_propose_learning',
          description:
            'Consolidate and submit a verified learning (pitfall, decision, verified fix, or reusable skill) to NAS Master (/learn -> NAS pipeline). Depending on the Master publish automation policy (tiered/full_auto/manual), eligible low-risk items auto-publish immediately through the 4-layer gate (status: "published" with publishedRevision), while skill changes or manual mode wait in staging review (status: "pending" with reviewUrl).',
          inputSchema: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: [
                  'decision',
                  'pitfall',
                  'verified',
                  'skill_base',
                  'skill_model_overlay',
                  'timeline_entry',
                ],
                description:
                  'Category of memory: decision (preference/architecture), pitfall (bug/gotcha), verified (proven fix), skill_base (reusable workflow), skill_model_overlay (model-specific patch), or timeline_entry.',
              },
              title: {
                type: 'string',
                description: 'Concise human-readable title.',
              },
              summary: {
                type: 'string',
                description: 'One-sentence summary of the lesson or preference.',
              },
              content: {
                type: 'string',
                description: 'Actionable Markdown content (secrets are automatically redacted).',
              },
              featureTags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional lowercase feature/topic tags (e.g. ["docker", "windows"]).',
              },
              targetSlug: {
                type: 'string',
                description: 'Optional filename slug (e.g. "windows-utf8-bom").',
              },
              skillName: {
                type: 'string',
                description: 'Required when kind is skill_base or skill_model_overlay.',
              },
              modelFamily: {
                type: 'string',
                description: 'Target model family when kind is skill_model_overlay (e.g. "deepseek", "gemini").',
              },
              sessionId: { type: 'string' },
              modelId: { type: 'string' },
              workspacePath: { type: 'string' },
            },
            required: ['kind', 'title', 'summary', 'content'],
          },
        },
      ],
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args = {} } = request.params;
      const result = await this.invokeTool(
        name,
        args as Record<string, unknown>
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    });

    return server;
  }

  public async serveStdio(): Promise<void> {
    const server = this.createMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
  }
}
