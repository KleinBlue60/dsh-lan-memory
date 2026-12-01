export const UI_STYLES = `
    :root {
      color-scheme: dark;
      --bg: #09090b;
      --surface: #111215;
      --surface-2: #18191e;
      --surface-3: #22232a;
      --border: rgba(255,255,255,0.08);
      --border-strong: rgba(255,255,255,0.16);
      --text: #fafafa;
      --text-2: #d4d4d8;
      --muted: #8b8b96;
      --accent: #38bdf8;
      --accent-soft: rgba(56,189,248,0.12);
      --ok: #10b981;
      --warn: #f59e0b;
      --danger: #ef4444;
      --purple: #a78bfa;
      --sidebar-w: 224px;
      --sidebar-collapsed-w: 58px;
      --radius: 10px;
      --radius-sm: 7px;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.55;
      font-size: 13.5px;
      -webkit-font-smoothing: antialiased;
    }
    /* Sleek Dark Scrollbar: transparent track, no arrow buttons, floating pill thumb */
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track,
    ::-webkit-scrollbar-track-piece { background: transparent; }
    ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
    ::-webkit-scrollbar-corner,
    ::-webkit-resizer { background: transparent; }
    ::-webkit-scrollbar-thumb {
      background: rgba(255,255,255,0.2);
      border-radius: 999px;
      border: 2px solid transparent;
      background-clip: content-box;
      min-height: 36px;
    }
    ::-webkit-scrollbar-thumb:hover {
      background: rgba(255,255,255,0.36);
      border: 2px solid transparent;
      background-clip: content-box;
    }
    ::-webkit-scrollbar-thumb:active {
      background: rgba(255,255,255,0.5);
      border: 2px solid transparent;
      background-clip: content-box;
    }
    @supports (-moz-appearance: none) {
      * {
        scrollbar-width: thin;
        scrollbar-color: rgba(255,255,255,0.24) transparent;
      }
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .hidden { display: none !important; }
    .muted { color: var(--muted); font-size: 12px; }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .between { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .inline-flex { display: inline-flex; align-items: center; gap: 6px; }
    .ico { width: 15px; height: 15px; display: inline-block; vertical-align: -2px; flex-shrink: 0; }
    .ico.sm { width: 13px; height: 13px; }
    .ico.lg { width: 18px; height: 18px; }
    .ico.muted-ico { color: var(--muted); }
    .ico.spin { animation: icoSpin 1s linear infinite; }
    @keyframes icoSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

    /* ===== App Shell: Collapsible Left Sidebar + Fluid Main Canvas ===== */
    .app-shell {
      display: flex;
      min-height: 100vh;
      width: 100%;
    }
    .sidebar {
      position: fixed;
      top: 0; left: 0; bottom: 0;
      width: var(--sidebar-w);
      background: #0c0c0f;
      border-right: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      z-index: 40;
      transition: width 0.18s ease, transform 0.2s ease;
      overflow: hidden;
    }
    .sidebar.collapsed {
      width: var(--sidebar-collapsed-w);
    }
    .sidebar-head {
      height: 54px;
      padding: 0 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    .sidebar.collapsed .sidebar-head {
      padding: 0 10px;
      justify-content: center;
    }
    .brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
    .brand-icon {
      width: 28px; height: 28px; border-radius: 7px;
      background: var(--surface-2); border: 1px solid var(--border-strong);
      color: var(--text); display: grid; place-items: center; flex-shrink: 0;
    }
    .brand-copy { min-width: 0; overflow: hidden; }
    .brand-title { font-weight: 600; font-size: 13.5px; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .brand-sub { font-size: 10.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sidebar.collapsed .brand-copy { display: none; }
    .sidebar-toggle {
      width: 28px; height: 28px; border-radius: 6px;
      border: 1px solid transparent; background: transparent;
      color: var(--muted); display: grid; place-items: center;
      cursor: pointer; flex-shrink: 0; transition: all 0.15s;
    }
    .sidebar-toggle:hover { background: var(--surface-2); color: var(--text); border-color: var(--border); }
    .sidebar.collapsed .brand { display: none; }

    .sidebar-nav {
      flex: 1;
      padding: 10px 8px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      overflow-y: auto;
    }
    .sidebar-nav button {
      width: 100%;
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      padding: 9px 10px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 10px;
      text-align: left;
      transition: all 0.14s ease;
      position: relative;
      white-space: nowrap;
    }
    .sidebar.collapsed .sidebar-nav button {
      justify-content: center;
      padding: 9px 0;
    }
    .sidebar-nav button .nav-label {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sidebar.collapsed .sidebar-nav button .nav-label { display: none; }
    .sidebar-nav button:hover {
      color: var(--text);
      background: rgba(255,255,255,0.04);
    }
    .sidebar-nav button.active {
      background: var(--surface-2);
      color: var(--text);
      border-color: var(--border-strong);
      font-weight: 600;
    }
    .sidebar-nav button.active::before {
      content: '';
      position: absolute;
      left: -8px; top: 8px; bottom: 8px;
      width: 2.5px;
      border-radius: 2px;
      background: var(--accent);
    }
    .nav-badge {
      background: var(--warn); color: #09090b; border-radius: 999px;
      padding: 1px 6px; font-size: 10.5px; font-weight: 700; line-height: 1.4;
      flex-shrink: 0;
    }
    .sidebar.collapsed .nav-badge {
      position: absolute;
      top: 4px; right: 6px;
      padding: 0 4px; font-size: 9.5px;
    }

    .sidebar-foot {
      padding: 10px 12px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 11px;
      color: var(--muted);
    }
    .sidebar.collapsed .sidebar-foot {
      align-items: center;
      padding: 10px 6px;
    }
    .sidebar.collapsed .sidebar-foot-text { display: none; }
    .sidebar-backdrop {
      position: fixed; inset: 0; z-index: 35;
      background: rgba(0,0,0,0.65);
      backdrop-filter: blur(2px);
    }

    .app-main {
      flex: 1;
      margin-left: var(--sidebar-w);
      min-width: 0;
      display: flex;
      flex-direction: column;
      transition: margin-left 0.18s ease;
    }
    .app-shell.sidebar-collapsed .app-main {
      margin-left: var(--sidebar-collapsed-w);
    }

    /* Compact Top Utility Bar */
    .topbar {
      position: sticky; top: 0; z-index: 25;
      height: 54px;
      background: rgba(9,9,11,0.88);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      padding: 0 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .topbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .topbar-title { font-size: 14.5px; font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; }
    .topbar-sub { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .topbar-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .btn.mobile-menu-btn { display: none; }

    .sse-pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 4px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 500;
      background: var(--surface); border: 1px solid var(--border);
      color: var(--muted); white-space: nowrap;
    }
    .sse-pill.live { color: #6ee7b7; border-color: rgba(16,185,129,0.28); background: rgba(16,185,129,0.08); }
    .sse-pill.reconnecting { color: #fcd34d; border-color: rgba(245,158,11,0.3); background: rgba(245,158,11,0.08); }
    .sse-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
    .sse-pill.live .sse-dot { background: var(--ok); box-shadow: 0 0 0 2px rgba(16,185,129,0.22); }
    .sse-pill.reconnecting .sse-dot { background: var(--warn); animation: pulse 1.2s infinite; }

    /* Prominent Persistent Sleep CTA */
    .sleep-cta {
      background: var(--text);
      color: #09090b;
      border: 1px solid var(--text);
      padding: 6px 12px;
      border-radius: var(--radius-sm);
      font-weight: 600;
      font-size: 12.5px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      transition: opacity 0.15s ease;
      white-space: nowrap;
    }
    .sleep-cta:hover { opacity: 0.88; }
    .sleep-cta:disabled { opacity: 0.5; cursor: wait; }
    .pulse-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
    .pulse-dot.running { background: var(--warn); animation: pulse 1.2s infinite; }
    @keyframes pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.75); } }

    .container {
      width: 100%;
      max-width: 1560px;
      margin: 0 auto;
      padding: 18px 22px 56px;
    }

    /* Login Card */
    .login-wrap {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
    }
    .login-box {
      width: 100%;
      max-width: 440px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px;
    }

    /* Cards & Layout Grids */
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
      margin-bottom: 14px;
    }
    .card-header { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
    .card-title { font-size: 14px; font-weight: 600; margin: 0; display: flex; align-items: center; gap: 7px; letter-spacing: -0.01em; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 14px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
    .grid-main-side { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr); gap: 14px; }
    .split-explorer { display: grid; grid-template-columns: 310px minmax(0, 1fr); gap: 14px; align-items: start; }
    .split-half { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; align-items: stretch; }
    .split-half > div { display: flex; flex-direction: column; min-width: 0; }
    .split-half textarea { flex: 1; min-height: 180px; max-height: 400px; resize: none; line-height: 1.55; padding: 12px 14px; }
    .split-half .md-preview { flex: 1; min-height: 180px; max-height: 400px; }
    @media (max-width: 1120px) {
      .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-main-side, .split-explorer, .split-half { grid-template-columns: 1fr; }
    }
    @media (max-width: 860px) {
      .sidebar { transform: translateX(-100%); width: var(--sidebar-w) !important; }
      .sidebar.mobile-open { transform: translateX(0); }
      .app-main, .app-shell.sidebar-collapsed .app-main { margin-left: 0; }
      .btn.mobile-menu-btn { display: inline-flex; }
      .topbar-sub { display: none; }
      .container { padding: 14px 14px 48px; }
    }
    @media (max-width: 680px) {
      .grid-4, .grid-3, .grid-2 { grid-template-columns: 1fr; }
      .topbar { padding: 0 12px; gap: 8px; }
      .topbar-right { gap: 6px; }
      #sseStatusText, #masterRevBadge { display: none; }
      .sse-pill { padding: 5px; }
      .sleep-cta { padding: 5px 9px; font-size: 11.5px; gap: 5px; }
    }

    /* Pipeline Funnel KPI Cards */
    .funnel-card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 14px 16px;
      cursor: pointer; transition: border-color 0.15s ease, background 0.15s ease;
    }
    .funnel-card:hover { border-color: var(--border-strong); background: var(--surface-2); }
    .funnel-step { font-size: 11px; font-weight: 500; color: var(--muted); display: flex; justify-content: space-between; align-items: center; }
    .funnel-val { font-size: 26px; font-weight: 600; margin: 6px 0 4px; letter-spacing: -0.02em; }
    .funnel-sub { font-size: 11.5px; color: var(--muted); display: flex; gap: 10px; flex-wrap: wrap; }
    .funnel-bar { height: 2px; border-radius: 99px; background: var(--surface-3); margin-top: 10px; overflow: hidden; }
    .funnel-bar > span { display: block; height: 100%; border-radius: 99px; }

    /* Sub-tabs / Segmented Controls */
    .seg-bar {
      display: inline-flex; align-items: center; gap: 2px;
      padding: 3px; border-radius: 8px;
      background: var(--bg); border: 1px solid var(--border);
    }
    .seg-btn {
      background: transparent; color: var(--muted); border: 1px solid transparent;
      padding: 5px 11px; border-radius: 6px; font-size: 12px; font-weight: 500;
      cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
      transition: all 0.14s ease;
    }
    .seg-btn:hover { color: var(--text); }
    .seg-btn.active { background: var(--surface-2); color: var(--text); border-color: var(--border-strong); font-weight: 600; }

    /* Badges & Status Dots */
    .badge {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 500;
      background: var(--surface-2); color: var(--text-2); border: 1px solid var(--border);
    }
    .badge.ok, .badge.ONLINE_IDLE, .badge.approved, .badge.active, .badge.verified {
      background: rgba(16,185,129,0.1); color: #6ee7b7; border-color: rgba(16,185,129,0.24);
    }
    .badge.warn, .badge.ONLINE_BUSY, .badge.SUSPECT, .badge.pending, .badge.PENDING_LINK {
      background: rgba(245,158,11,0.1); color: #fcd34d; border-color: rgba(245,158,11,0.24);
    }
    .badge.danger, .badge.OFFLINE, .badge.rejected, .badge.pitfall, .badge.revoked, .badge.error {
      background: rgba(239,68,68,0.1); color: #fca5a5; border-color: rgba(239,68,68,0.24);
    }
    .badge.info, .badge.decision, .badge.antigravity {
      background: rgba(56,189,248,0.1); color: #7dd3fc; border-color: rgba(56,189,248,0.24);
    }
    .badge.purple, .badge.skill_base, .badge.skill_model_overlay, .badge.dsh {
      background: rgba(167,139,250,0.1); color: #c4b5fd; border-color: rgba(167,139,250,0.24);
    }
    .badge.clickable { cursor: pointer; }
    .badge.clickable:hover { border-color: var(--border-strong); background: var(--surface-3); }
    .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; background: var(--ok); flex-shrink: 0; }
    .dot.busy { background: var(--warn); }
    .dot.suspect { background: #fb923c; }
    .dot.offline { background: var(--danger); }

    /* Buttons & Form Inputs */
    .btn {
      background: var(--text); color: #09090b; border: 1px solid var(--text);
      padding: 6px 12px; border-radius: var(--radius-sm);
      cursor: pointer; font-weight: 500; font-size: 12.5px;
      display: inline-flex; align-items: center; gap: 6px; transition: all 0.14s ease;
    }
    .btn:hover { opacity: 0.88; }
    .btn.secondary { background: var(--surface-2); color: var(--text); border-color: var(--border-strong); }
    .btn.secondary:hover { background: var(--surface-3); opacity: 1; }
    .btn.ok { background: rgba(16,185,129,0.14); color: #6ee7b7; border-color: rgba(16,185,129,0.32); }
    .btn.ok:hover { background: rgba(16,185,129,0.22); opacity: 1; }
    .btn.warn { background: rgba(245,158,11,0.14); color: #fcd34d; border-color: rgba(245,158,11,0.32); }
    .btn.warn:hover { background: rgba(245,158,11,0.22); opacity: 1; }
    .btn.danger { background: rgba(239,68,68,0.12); color: #fca5a5; border-color: rgba(239,68,68,0.3); }
    .btn.danger:hover { background: rgba(239,68,68,0.22); opacity: 1; }
    .btn.purple { background: rgba(167,139,250,0.12); color: #c4b5fd; border-color: rgba(167,139,250,0.3); }
    .btn.purple:hover { background: rgba(167,139,250,0.2); opacity: 1; }
    .btn.ghost { background: transparent; color: var(--text-2); border-color: var(--border); }
    .btn.ghost:hover { background: var(--surface-2); color: var(--text); border-color: var(--border-strong); opacity: 1; }
    .btn.sm { padding: 4px 9px; font-size: 11.5px; border-radius: 6px; }
    .btn:disabled { opacity: 0.4; cursor: not-allowed; }

    input, select, textarea {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: var(--radius-sm); padding: 7px 10px; font-size: 13px;
      outline: none; transition: border-color 0.14s ease;
    }
    input:focus, select:focus, textarea:focus { border-color: rgba(255,255,255,0.35); }
    input[type="checkbox"] { width: 14px; height: 14px; accent-color: var(--accent); cursor: pointer; }
    textarea { width: 100%; min-height: 165px; font-family: ui-monospace, Consolas, monospace; font-size: 12.5px; resize: vertical; }
    pre {
      background: var(--bg); border: 1px solid var(--border); padding: 11px 12px;
      border-radius: var(--radius-sm); overflow: auto; font-size: 12px;
      white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; color: var(--text-2);
    }
    code {
      background: var(--surface-2); padding: 1px 5px; border-radius: 4px;
      font-size: 12px; font-family: ui-monospace, Consolas, monospace; color: var(--text);
    }
    .field-label { display: block; font-size: 11.5px; color: var(--muted); margin-bottom: 5px; font-weight: 500; }

    /* Callouts & Sleep Banner */
    .callout {
      padding: 10px 13px; border-radius: var(--radius-sm); font-size: 12.5px;
      border: 1px solid var(--border); background: var(--surface-2); margin-top: 10px; color: var(--text-2);
    }
    .callout.ok { border-color: rgba(16,185,129,0.28); background: rgba(16,185,129,0.06); }
    .callout.warn { border-color: rgba(245,158,11,0.28); background: rgba(245,158,11,0.06); }
    .callout.danger { border-color: rgba(239,68,68,0.28); background: rgba(239,68,68,0.06); }
    .callout.info { border-color: rgba(56,189,248,0.28); background: rgba(56,189,248,0.06); }

    .sleep-banner {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 14px 18px; margin-bottom: 14px;
      display: flex; justify-content: space-between; align-items: center; gap: 14px; flex-wrap: wrap;
    }

    /* Live SSE Sleep Progress Bar */
    .sleep-progress-box {
      margin-top: 12px; padding: 12px 14px;
      background: var(--surface-2); border: 1px solid rgba(56,189,248,0.28);
      border-radius: var(--radius-sm);
    }
    .sleep-progress-track {
      height: 6px; border-radius: 99px; background: var(--bg);
      border: 1px solid var(--border); overflow: hidden; margin: 8px 0 6px;
    }
    .sleep-progress-fill {
      height: 100%; border-radius: 99px;
      background: linear-gradient(90deg, #38bdf8, #10b981);
      transition: width 0.25s ease;
    }
    .sleep-stage-pills { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
    .sleep-stage-pill {
      font-size: 11px; padding: 2px 8px; border-radius: 999px;
      border: 1px solid var(--border); color: var(--muted); background: var(--bg);
    }
    .sleep-stage-pill.active { color: #7dd3fc; border-color: rgba(56,189,248,0.45); background: rgba(56,189,248,0.12); }
    .sleep-stage-pill.done { color: #6ee7b7; border-color: rgba(16,185,129,0.35); background: rgba(16,185,129,0.08); }

    /* Charts & Bars */
    .bar-row { margin-bottom: 10px; }
    .bar-row:last-child { margin-bottom: 0; }
    .bar-row.clickable { cursor: pointer; padding: 6px 8px; margin: 0 -8px 4px; border-radius: var(--radius-sm); transition: background 0.14s; }
    .bar-row.clickable:hover { background: var(--surface-2); }
    .bar-meta { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px; margin-bottom: 5px; }
    .bar-meta > span:first-child { flex-shrink: 0; white-space: nowrap; }
    .bar-track { height: 5px; background: var(--surface-3); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; transition: width 0.3s ease; }
    .chart-svg { width: 100%; height: 172px; display: block; }
    .chart-bar-group { cursor: pointer; }
    .chart-bar-group:hover rect.bar-hover-bg { fill: rgba(255,255,255,0.04); }
    .legend-dot { width: 7px; height: 7px; border-radius: 2px; display: inline-block; margin-right: 4px; vertical-align: middle; }

    /* Filter Chips & Event Cards */
    .chip {
      background: transparent; color: var(--muted); border: 1px solid var(--border);
      padding: 4px 10px; border-radius: 6px; font-size: 12px; cursor: pointer;
      display: inline-flex; align-items: center; gap: 5px; transition: all 0.14s;
    }
    .chip:hover { color: var(--text); border-color: var(--border-strong); }
    .chip.active { background: var(--surface-2); color: var(--text); border-color: var(--border-strong); }
    .ev-card {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 13px 15px; margin-bottom: 10px;
    }
    .ev-card.has-err { border-left: 2px solid var(--danger); }
    .ev-card.is-local { border-left: 2px solid var(--warn); }
    .ev-snippet {
      margin: 8px 0 0; padding: 8px 11px; background: var(--bg);
      border-radius: var(--radius-sm); border: 1px solid var(--border);
      font-size: 12.5px; color: var(--text-2);
    }
    .ev-steps { margin-top: 8px; }
    .ev-steps summary { cursor: pointer; color: var(--muted); font-size: 12px; user-select: none; }
    .ev-steps summary:hover { color: var(--text); }
    .step-item {
      margin-top: 6px; padding: 8px 10px; background: var(--bg);
      border-radius: 6px; border: 1px solid var(--border); font-size: 12px;
    }

    /* Sacred Timeline Cosmic Filament Canvas Stage */
    .bt-stage {
      position: relative;
      height: 520px;
      background: #050c1b;
      border: 1px solid rgba(125,211,252,0.18);
      border-radius: var(--radius-sm);
      overflow: hidden;
      cursor: grab;
      user-select: none;
      touch-action: none;
      box-shadow: inset 0 0 56px rgba(2,6,23,0.72);
    }
    .bt-stage.dragging { cursor: grabbing; }
    .bt-canvas { width: 100%; height: 100%; display: block; }
    .bt-zoom-slider { width: 108px; accent-color: var(--accent); cursor: pointer; }
    .bt-hint-pill {
      position: absolute; top: 10px; left: 12px; z-index: 6;
      background: rgba(5,11,24,0.86); border: 1px solid rgba(148,163,184,0.18);
      border-radius: 6px; padding: 3px 9px; font-size: 11px; color: #9fb0c7;
      pointer-events: none;
    }
    .bt-stage-top-right {
      position: absolute; top: 10px; right: 12px; z-index: 8;
      display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end;
    }
    .bt-focus-pill {
      background: rgba(8,17,36,0.92); border: 1px solid rgba(56,189,248,0.5);
      border-radius: 6px; padding: 3px 9px; font-size: 11.5px; color: #e0f2fe;
      display: inline-flex; align-items: center; gap: 7px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.55);
    }
    .bt-focus-pill button {
      background: rgba(255,255,255,0.1); color: var(--text); border: 1px solid rgba(255,255,255,0.2);
      border-radius: 4px; padding: 1px 7px; font-size: 11px; cursor: pointer;
    }
    .bt-focus-pill button:hover { background: rgba(255,255,255,0.2); }
    .bt-history-pill {
      background: rgba(8,15,30,0.9); border: 1px solid rgba(148,163,184,0.28);
      border-radius: 6px; padding: 4px 10px; font-size: 11.5px; color: var(--text-2);
      display: inline-flex; align-items: center; gap: 6px;
      cursor: pointer; transition: border-color 0.15s, color 0.15s;
    }
    .bt-history-pill:hover { border-color: var(--accent); color: var(--text); }
    .bt-history-pill.done { color: var(--muted); cursor: default; border-color: var(--border); }
    .bt-empty-overlay {
      position: absolute; inset: 0; display: grid; place-items: center;
      color: var(--muted); font-size: 13px; pointer-events: none;
    }
    .bt-minimap-wrap {
      margin-top: 10px; height: 34px; position: relative;
      background: #050b18; border: 1px solid var(--border);
      border-radius: 6px; overflow: hidden; cursor: pointer;
    }
    .bt-minimap-canvas { width: 100%; height: 100%; display: block; }
    .bt-minimap-thumb {
      position: absolute; left: 0; top: 2px; bottom: 2px;
      border-radius: 4px; background: rgba(56,189,248,0.16);
      border: 1px solid rgba(125,211,252,0.66); pointer-events: none;
      will-change: transform;
    }
    .bt-popover {
      position: absolute; z-index: 20; width: 332px; max-width: calc(100% - 20px);
      background: rgba(7,14,28,0.96);
      border: 1px solid rgba(125,211,252,0.3); border-radius: 9px;
      padding: 11px 13px; pointer-events: none;
      opacity: 0; transform: translateY(4px); transition: opacity 0.12s ease, transform 0.12s ease;
      box-shadow: 0 16px 40px rgba(0,0,0,0.68), 0 0 24px rgba(56,189,248,0.1);
    }
    .bt-popover.show { opacity: 1; transform: translateY(0); }
    .bt-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: nowrap; margin-bottom: 6px; }
    .bt-pop-kind { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; color: var(--muted); }
    .bt-pop-kind span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bt-pop-head .badge { flex-shrink: 0; white-space: nowrap; }
    .bt-pop-title { font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 4px; word-break: break-word; }
    .bt-pop-sum { font-size: 12px; color: var(--text-2); margin-bottom: 7px; word-break: break-word; }
    .bt-pop-grid {
      display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px;
      font-size: 11px; color: var(--muted); padding-top: 7px; border-top: 1px solid var(--border);
    }
    .bt-pop-grid b { color: var(--text-2); font-weight: 500; }
    .bt-pop-foot { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); font-size: 11px; color: var(--muted); }

    /* Legacy animation helpers & dot-visibility class state */
    #btStage.bt-dots-visible .bt-zoom-indicator { color: #7dd3fc; }
    .bt-flow { animation: btFlowMove 1.15s linear infinite; }
    .bt-ripple { animation: btRippleOut 2.1s cubic-bezier(0.16,1,0.3,1) infinite; }
    @keyframes btFlowMove { from { stroke-dashoffset: 32; } to { stroke-dashoffset: 0; } }
    @keyframes btRippleOut { 0% { transform: scale(0.75); opacity: 0.85; } 100% { transform: scale(3.2); opacity: 0; } }
    @media (max-width: 680px) {
      .bt-stage { height: 420px; }
      .bt-hint-pill { display: none; }
      .bt-zoom-slider { width: 74px; }
    }

    /* Safe Markdown Preview */
    .md-preview {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: var(--radius-sm); padding: 14px 16px; min-height: 165px;
      max-height: 540px; overflow: auto; font-size: 13px; color: var(--text-2);
    }
    .md-preview h1, .md-preview h2, .md-preview h3 { margin: 12px 0 6px; color: var(--text); font-weight: 600; }
    .md-preview h1 { font-size: 16.5px; border-bottom: 1px solid var(--border); padding-bottom: 5px; }
    .md-preview h2 { font-size: 14.5px; }
    .md-preview h3 { font-size: 13.5px; }
    .md-preview p { margin: 6px 0; }
    .md-preview ul, .md-preview ol { margin: 6px 0; padding-left: 20px; }
    .md-preview li { margin: 3px 0; }
    .md-preview blockquote { margin: 8px 0; padding: 6px 11px; border-left: 2px solid var(--border-strong); background: var(--surface); color: var(--muted); }
    .md-preview pre.md-code { margin: 8px 0; background: var(--surface); border: 1px solid var(--border); }
    .md-preview a { color: var(--accent); text-decoration: underline; }
    .md-preview hr { border: 0; border-top: 1px solid var(--border); margin: 10px 0; }

    /* Unified Diff Viewer */
    .diff-viewer {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: var(--radius-sm); overflow: auto; max-height: 460px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px; line-height: 1.5;
    }
    .diff-line {
      display: grid; grid-template-columns: 44px 44px 18px minmax(0, 1fr);
      padding: 1px 8px; white-space: pre-wrap; word-break: break-word;
    }
    .diff-line.ctx { color: var(--muted); }
    .diff-line.add { background: rgba(16,185,129,0.12); color: #a7f3d0; }
    .diff-line.del { background: rgba(239,68,68,0.12); color: #fecaca; }
    .diff-line.hunk {
      display: block; padding: 4px 10px;
      background: rgba(56,189,248,0.08); color: #7dd3fc;
      border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
    }
    .diff-ln { color: #52525b; user-select: none; text-align: right; padding-right: 8px; }
    .diff-sign { user-select: none; font-weight: 700; text-align: center; }

    /* Batch Review Sticky Toolbar */
    .batch-bar {
      position: sticky; top: 62px; z-index: 18;
      background: rgba(17,18,21,0.95); backdrop-filter: blur(10px);
      border: 1px solid rgba(56,189,248,0.35); border-radius: var(--radius);
      padding: 10px 14px; margin-bottom: 12px;
      display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
      box-shadow: 0 10px 28px rgba(0,0,0,0.4);
    }

    /* Grouped File Tree & Full-Text Search Snippets */
    .tree-group { margin-bottom: 10px; }
    .tree-group-header {
      font-size: 12px; font-weight: 600; color: var(--text-2); padding: 6px 8px;
      border-radius: 6px; background: var(--surface-2); cursor: pointer;
      display: flex; justify-content: space-between; align-items: center; user-select: none;
    }
    .file-item {
      padding: 6px 10px; border-radius: 6px; cursor: pointer; font-size: 12px;
      font-family: ui-monospace, Consolas, monospace; margin-top: 2px;
      word-break: break-all; border: 1px solid transparent; color: var(--text-2);
    }
    .file-item:hover { background: var(--surface-2); color: var(--text); }
    .file-item.active { background: var(--surface-3); border-color: var(--border-strong); color: var(--text); }
    .file-snippet {
      display: block; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 11px; color: var(--muted); margin-top: 3px; line-height: 1.35;
    }
    mark.hl {
      background: rgba(56,189,248,0.25); color: #e0f2fe; padding: 0 2px; border-radius: 3px;
    }

    /* L1->L4 Retrieval Debugger */
    .l-stage-card {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: var(--radius-sm); padding: 12px 14px; margin-bottom: 12px;
    }
    .l-stage-title {
      font-size: 12.5px; font-weight: 600; color: var(--text);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px;
    }
    .l-hit-row {
      padding: 8px 10px; background: var(--surface); border: 1px solid var(--border);
      border-radius: 6px; margin-bottom: 6px;
    }
    .l-hit-row:last-child { margin-bottom: 0; }

    /* Key Cards & Tables */
    .key-card {
      background: var(--bg); border: 1px solid var(--border);
      border-radius: var(--radius-sm); padding: 13px 15px; margin-bottom: 10px;
    }
    .key-card.active-profile { border-color: rgba(16,185,129,0.45); background: rgba(16,185,129,0.03); }
    .data-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .data-table th, .data-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
    .data-table th { color: var(--muted); font-weight: 500; font-size: 11.5px; }

    /* Modal & Toast */
    .modal-backdrop {
      position: fixed; inset: 0; z-index: 80; background: rgba(0,0,0,0.72);
      backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .modal {
      width: 100%; max-width: 560px; background: var(--surface);
      border: 1px solid var(--border-strong); border-radius: 12px; padding: 20px 22px;
      max-height: 90vh; overflow: auto;
    }
    .toast {
      position: fixed; right: 20px; bottom: 20px; z-index: 120; max-width: 440px;
      background: var(--surface-2); border: 1px solid var(--border-strong); color: var(--text);
      padding: 10px 14px; border-radius: 8px; font-size: 12.5px;
      box-shadow: 0 12px 30px rgba(0,0,0,0.5);
    }
    .toast.ok { border-color: rgba(16,185,129,0.45); }
    .toast.err { border-color: rgba(239,68,68,0.5); }
`;
