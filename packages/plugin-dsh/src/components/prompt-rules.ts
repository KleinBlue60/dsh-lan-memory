export interface SystemPromptContextLike {
  systemPrompt?: {
    section(section: Record<string, unknown>): () => void;
  };
}

export const DEFAULT_DSH_RETRIEVAL_RULES = [
  '## LAN Shared Memory Retrieval & `/learn` Consolidation Rules',
  '1. When checking prior project pitfalls, cross-machine debugging history, or curated decisions, retrieve progressively **L1 -> L2 -> L3 -> L4**: call `memory_list_anchors` first, then `memory_scan_summaries`, then `memory_load_curated`, and only call `memory_trace_raw` when exact raw logs are required.',
  '2. When encountering an external virtual-memory stub such as `mem://page/3`, call `memory_read_page` on demand.',
  '3. When the user invokes `/learn` or asks to organize, distill, or save session lessons (pitfalls, decisions, verified fixes, or reusable skills) to NAS, call `memory_propose_learning` for each consolidated item (never include raw secrets/tokens). Depending on the active NAS publish policy (`tiered`/`full_auto`/`manual`), low-risk items may auto-publish immediately through the 4-layer gate (`status: "published"` with `publishedRevision`), while skill updates or manual-mode items stay in `staging/pending_proposals` (`status: "pending"` with `reviewUrl`); report the status, proposal IDs, and revision or review URL.',
].join('\n');

export function registerDshPromptRules(
  ctx: SystemPromptContextLike,
  customRulesText?: string
): void {
  if (!ctx.systemPrompt || typeof ctx.systemPrompt.section !== 'function') return;
  ctx.systemPrompt.section({
    name: 'lan-memory:retrieval-rules',
    order: 3150,
    interpolate: false,
    text: customRulesText?.trim() ? customRulesText : DEFAULT_DSH_RETRIEVAL_RULES,
  });
}
