import { UI_STYLES } from './ui/styles.js';
import { UI_ICON_SPRITE } from './ui/icons.js';
import { UI_BODY_HTML } from './ui/templates.js';
import { UI_SCRIPT_CORE } from './ui/script-core.js';
import { UI_SCRIPT_SSE } from './ui/script-sse.js';
import { UI_SCRIPT_OVERVIEW } from './ui/script-overview.js';
import { UI_SCRIPT_TIMELINE } from './ui/script-timeline.js';
import { UI_SCRIPT_PROPOSALS } from './ui/script-proposals.js';
import { UI_SCRIPT_MEMORY } from './ui/script-memory.js';
import { UI_SCRIPT_SETTINGS } from './ui/script-settings.js';

/**
 * Modular, zero-external-dependency LAN Memory Web Console assembled from `packages/master/src/ui/*`:
 * - Minimalist obsidian dark TVA aesthetic with 100% vector SVG icons (zero emojis)
 * - Collapsible left sidebar consolidating 5 cohesive views (Overview, Loki Timeline, Sleep & Proposals, Memory & Debugger, Keys & Settings)
 * - Header-authenticated fetch() SSE live stream (never exposes token in URL)
 * - Loki Sacred Timeline with solid zoom-reveal dots (>=115%), infinite leftward history (beforeSeq), and bidirectional memory traceability
 * - Proposal Diff vs Published + Batch Review + Version Diff + L1->L4 Retrieval Debugger
 */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LAN Memory Master — 记忆系统观测与密钥控制台</title>
  <style>${UI_STYLES}</style>
</head>
<body>
  ${UI_ICON_SPRITE}
  ${UI_BODY_HTML}
  <script>
    ${UI_SCRIPT_CORE}
    ${UI_SCRIPT_SSE}
    ${UI_SCRIPT_OVERVIEW}
    ${UI_SCRIPT_TIMELINE}
    ${UI_SCRIPT_PROPOSALS}
    ${UI_SCRIPT_MEMORY}
    ${UI_SCRIPT_SETTINGS}
  </script>
</body>
</html>
`;
