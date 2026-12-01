export const UI_SCRIPT_CORE = `
    const TOKEN_STORAGE_KEY = 'lan_mem_admin_token';
    const SIDEBAR_STORAGE_KEY = 'lan_mem_sidebar_collapsed';
    let adminToken = localStorage.getItem(TOKEN_STORAGE_KEY) || '';
    let currentTab = location.pathname === '/review' ? 'proposals' : 'overview';
    let settingsSubSection = 'all';
    let memorySubMode = 'browse';
    let overviewCache = null;
    let publishedCache = null;
    let keysCache = null;
    let proposalsCache = [];
    let selectedProposalIds = new Set();
    let proposalCardMode = {};
    let activePublishedFile = '';
    let publishedRawMode = false;
    let sleepRunning = false;
    let toastTimer = null;
    const eventFilters = { onlyErrors: false, onlyLocalOnly: false, onlyPendingLink: false };
    let eventsViewMode = 'branch';
    let lastEventsPayload = {
      events: [],
      revisions: [],
      nodes: [],
      serverTime: '',
      hasMore: false,
      oldestSeq: null,
      memoryLinks: { byEvent: {}, bySession: {} },
      sessionLifecycles: {}
    };

    const VIEW_META = {
      overview: { title: '总览', sub: '全局记忆流水、睡眠蒸馏状态与局域网设备健康' },
      events: { title: '神圣时间线', sub: '星云光丝因果分支图 · 严格时间标尺对齐 · 点击分支聚焦全长 · 记忆双向溯源' },
      proposals: { title: '睡眠与审核', sub: '实时睡眠阶段进度 · 提案旧版 Diff 对比 · 批量门控发布' },
      published: { title: '记忆库与检索', sub: '全文内容检索 · 任意版本 Diff 对比 · L1→L4 检索调试与 1 秒回滚' },
      settings: { title: '密钥与系统设置', sub: '发布自动化策略 · Teacher 密钥库 · 设备凭证与令牌安全轮换' }
    };

    const TEACHER_PRESETS = {
      deepseek: { name: 'DeepSeek 官方', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', inRate: '0.27', outRate: '1.10' },
      openai: { name: 'OpenAI GPT-4o mini', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', inRate: '0.15', outRate: '0.60' },
      gemini: { name: 'Google Gemini (OpenAI 兼容)', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', inRate: '0.15', outRate: '0.60' },
      ollama: { name: '本地 Ollama', provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', inRate: '0', outRate: '0' }
    };

    const PUBLISH_MODE_META = {
      tiered: {
        label: '分级自动 (tiered)',
        badgeCls: 'info',
        short: '策略：分级自动',
        hint: '当前为「分级自动 (tiered · 推荐默认)」：/learn 与睡眠蒸馏产生的低风险记忆写入（timeline / pitfall / decision / verified）在通过 C01/C12/C14 四道硬核门控（证据溯源、二次脱敏、20% 爆炸半径、不可变快照）后自动发布；技能变更（skills/）与删除操作仍保留在待审队列等待人工审核。'
      },
      manual: {
        label: '手动审核 (manual)',
        badgeCls: 'warn',
        short: '策略：手动审核',
        hint: '当前为「手动审核 (manual)」：所有 /learn 主动沉淀与夜间睡眠蒸馏提案均进入待审队列，需您在「睡眠与审核」页面人工确认后再触发四道门控发布。'
      },
      full_auto: {
        label: '全自动 (full_auto)',
        badgeCls: 'ok',
        short: '策略：全自动',
        hint: '当前为「全自动 (full_auto)」：所有非 DPO 提案（含记忆与技能更新）都会自动走四道硬核门控校验，全部通过即自动签发新版本快照；任何未通过证据溯源、二次脱敏或 20% 爆炸半径门控的提案仍会被自动拦截并保留至待审队列。'
      }
    };

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function ico(name, extraCls) {
      return '<svg class="ico' + (extraCls ? ' ' + extraCls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
    }

    function getPublishModeMeta(mode) {
      return PUBLISH_MODE_META[mode] || PUBLISH_MODE_META.tiered;
    }

    function localToday() {
      const d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function formatShortTime(iso) {
      if (!iso) return '-';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19);
      return String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' +
        String(d.getMinutes()).padStart(2, '0') + ':' +
        String(d.getSeconds()).padStart(2, '0');
    }

    function clipText(str, maxLen = 140) {
      const s = String(str ?? '').replace(/\\s+/g, ' ').trim();
      return s.length > maxLen ? s.slice(0, maxLen) + '...' : s;
    }

    function showToast(msg, kind = '') {
      const el = document.getElementById('toast');
      if (!el) return;
      el.textContent = msg;
      el.className = 'toast ' + kind;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
    }

    function copyText(t) {
      const text = String(t ?? '');
      const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        document.body.removeChild(ta);
        showToast(ok ? '已复制到剪贴板' : '复制失败，请手动选中复制', ok ? 'ok' : 'err');
      };
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(() => showToast('已复制到剪贴板', 'ok')).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
    }

    /* Strictly XSS-safe Markdown Renderer: escapes all raw text before applying formatting */
    function renderInlineMd(rawText) {
      const tokens = [];
      const stash = (html) => {
        const idx = tokens.length;
        tokens.push(html);
        return '\\uE000MD' + idx + '\\uE001';
      };
      const formatSpan = (escapedStr) =>
        escapedStr
          .replace(/\\*\\*([^\\*]+)\\*\\*/g, '<strong>$1</strong>')
          .replace(/\\*([^\\*\\n]+)\\*/g, '<em>$1</em>');

      let safe = esc(rawText);
      safe = safe.replace(/\`([^\`]+)\`/g, (_, code) => stash('<code>' + code + '</code>'));
      safe = safe.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, (_, label, url) => {
        if (/(&quot;|&#39;|&lt;|&gt;|\\uE000|\\uE001|[<>'"\`])/.test(url)) {
          return label + ' (' + url + ')';
        }
        return stash('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + formatSpan(label) + '</a>');
      });
      safe = formatSpan(safe);
      for (let pass = 0; pass < 2; pass++) {
        safe = safe.replace(/\\uE000MD(\\d+)\\uE001/g, (_, idx) => tokens[Number(idx)] || '');
      }
      return safe;
    }

    function renderMarkdownSafe(md) {
      const lines = String(md ?? '').replace(/\\r\\n/g, '\\n').split('\\n');
      let out = [];
      let inCode = false;
      let codeBuf = [];
      let inUl = false;
      let inOl = false;

      const closeLists = () => {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (inOl) { out.push('</ol>'); inOl = false; }
      };

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim().startsWith('\`\`\`')) {
          closeLists();
          if (!inCode) {
            inCode = true;
            codeBuf = [];
          } else {
            out.push('<pre class="md-code"><code>' + esc(codeBuf.join('\\n')) + '</code></pre>');
            inCode = false;
            codeBuf = [];
          }
          continue;
        }
        if (inCode) {
          codeBuf.push(line);
          continue;
        }
        const trimmed = line.trim();
        if (!trimmed) {
          closeLists();
          continue;
        }
        if (/^---+$/.test(trimmed)) {
          closeLists();
          out.push('<hr />');
          continue;
        }
        const hMatch = /^(#{1,6})\\s+(.+)$/.exec(trimmed);
        if (hMatch) {
          closeLists();
          const lvl = Math.min(4, hMatch[1].length);
          out.push('<h' + lvl + '>' + renderInlineMd(hMatch[2]) + '</h' + lvl + '>');
          continue;
        }
        if (trimmed.startsWith('> ')) {
          closeLists();
          out.push('<blockquote>' + renderInlineMd(trimmed.slice(2)) + '</blockquote>');
          continue;
        }
        const ulMatch = /^[-*]\\s+(.+)$/.exec(trimmed);
        if (ulMatch) {
          if (inOl) { out.push('</ol>'); inOl = false; }
          if (!inUl) { out.push('<ul>'); inUl = true; }
          out.push('<li>' + renderInlineMd(ulMatch[1]) + '</li>');
          continue;
        }
        const olMatch = /^\\d+\\.\\s+(.+)$/.exec(trimmed);
        if (olMatch) {
          if (inUl) { out.push('</ul>'); inUl = false; }
          if (!inOl) { out.push('<ol>'); inOl = true; }
          out.push('<li>' + renderInlineMd(olMatch[1]) + '</li>');
          continue;
        }
        closeLists();
        out.push('<p>' + renderInlineMd(trimmed) + '</p>');
      }
      if (inCode) {
        out.push('<pre class="md-code"><code>' + esc(codeBuf.join('\\n')) + '</code></pre>');
      }
      closeLists();
      return out.join('') || '<span class="muted">暂无内容</span>';
    }

    function computeClientLineDiff(oldText, newText, contextLines = 3) {
      const a = !oldText ? [] : String(oldText).replace(/\\r\\n/g, '\\n').split('\\n');
      const b = !newText ? [] : String(newText).replace(/\\r\\n/g, '\\n').split('\\n');
      let prefix = 0;
      while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
      let suffix = 0;
      while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
      const midA = a.slice(prefix, a.length - suffix);
      const midB = b.slice(prefix, b.length - suffix);
      const ops = [];
      for (let i = 0; i < prefix; i++) ops.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });
      if (midA.length * midB.length <= 160000) {
        const m = midA.length, n = midB.length, stride = n + 1;
        const dp = new Int32Array((m + 1) * stride);
        for (let i = m - 1; i >= 0; i--) {
          for (let j = n - 1; j >= 0; j--) {
            dp[i * stride + j] = midA[i] === midB[j]
              ? dp[(i + 1) * stride + j + 1] + 1
              : Math.max(dp[(i + 1) * stride + j], dp[i * stride + j + 1]);
          }
        }
        let i = 0, j = 0;
        while (i < m && j < n) {
          if (midA[i] === midB[j]) {
            ops.push({ type: 'ctx', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: midA[i] });
            i++; j++;
          } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
            ops.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
            i++;
          } else {
            ops.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
            j++;
          }
        }
        while (i < m) { ops.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] }); i++; }
        while (j < n) { ops.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] }); j++; }
      } else {
        for (let i = 0; i < midA.length; i++) ops.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
        for (let j = 0; j < midB.length; j++) ops.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
      }
      for (let k = 0; k < suffix; k++) {
        ops.push({ type: 'ctx', oldLine: a.length - suffix + k + 1, newLine: b.length - suffix + k + 1, text: a[a.length - suffix + k] });
      }
      let additions = 0, deletions = 0;
      const changed = [];
      for (let idx = 0; idx < ops.length; idx++) {
        if (ops[idx].type === 'add') { additions++; changed.push(idx); }
        else if (ops[idx].type === 'del') { deletions++; changed.push(idx); }
      }
      if (changed.length === 0) return { additions: 0, deletions: 0, lines: [] };
      const ranges = [];
      for (const ci of changed) {
        const s = Math.max(0, ci - contextLines);
        const e = Math.min(ops.length - 1, ci + contextLines);
        if (ranges.length && s <= ranges[ranges.length - 1][1] + 1) ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], e);
        else ranges.push([s, e]);
      }
      const lines = [];
      for (const [s, e] of ranges) {
        const f = ops[s];
        lines.push({ type: 'hunk', text: '@@ -' + (f.oldLine || 1) + ' +' + (f.newLine || 1) + ' @@' });
        for (let idx = s; idx <= e; idx++) lines.push(ops[idx]);
      }
      return { additions, deletions, lines };
    }

    function renderDiffLinesHtml(lines) {
      if (!lines || lines.length === 0) {
        return '<div class="muted" style="padding:12px">文件内容完全一致，无行级差异。</div>';
      }
      return '<div class="diff-viewer">' + lines.map(l => {
        if (l.type === 'hunk') {
          return '<div class="diff-line hunk">' + esc(l.text) + '</div>';
        }
        const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
        return '<div class="diff-line ' + esc(l.type) + '">' +
          '<span class="diff-ln">' + (l.oldLine ?? '') + '</span>' +
          '<span class="diff-ln">' + (l.newLine ?? '') + '</span>' +
          '<span class="diff-sign">' + sign + '</span>' +
          '<span>' + esc(l.text) + '</span>' +
        '</div>';
      }).join('') + '</div>';
    }

    async function api(path, opts = {}) {
      const res = await fetch(path, {
        ...opts,
        headers: {
          'authorization': 'Bearer ' + adminToken,
          'content-type': 'application/json',
          ...(opts.headers || {})
        }
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        logout();
        throw new Error('Admin Token 无效或已失效，请重新登录');
      }
      return { ok: res.ok, status: res.status, data };
    }

    async function pingHealth() {
      const badge = document.getElementById('healthPingBadge');
      if (!badge) return;
      try {
        const res = await fetch('/health');
        const data = await res.json();
        if (res.ok && data.ok) {
          badge.className = 'badge ok';
          badge.textContent = '服务在线 · ' + (data.masterId || 'Master');
        } else {
          badge.className = 'badge warn';
          badge.textContent = '状态异常';
        }
      } catch {
        badge.className = 'badge danger';
        badge.textContent = '无法连接';
      }
    }

    function applySidebarState(collapsed) {
      const shell = document.getElementById('appShell');
      const sb = document.getElementById('appSidebar');
      if (!shell || !sb) return;
      shell.classList.toggle('sidebar-collapsed', Boolean(collapsed));
      sb.classList.toggle('collapsed', Boolean(collapsed));
      try { localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0'); } catch {}
      if (currentTab === 'events' && eventsViewMode === 'branch') {
        setTimeout(() => btClampAndApply(), 200);
      }
    }

    function toggleSidebar() {
      const sb = document.getElementById('appSidebar');
      if (!sb) return;
      applySidebarState(!sb.classList.contains('collapsed'));
    }

    function setMobileSidebar(open) {
      const sb = document.getElementById('appSidebar');
      const bd = document.getElementById('sidebarBackdrop');
      if (sb) sb.classList.toggle('mobile-open', Boolean(open));
      if (bd) bd.classList.toggle('hidden', !open);
    }

    function setSettingsSection(sec) {
      settingsSubSection = sec || 'all';
      document.getElementById('setSubBtnAll')?.classList.toggle('active', settingsSubSection === 'all');
      document.getElementById('setSubBtnPolicy')?.classList.toggle('active', settingsSubSection === 'policy');
      document.getElementById('setSubBtnKeys')?.classList.toggle('active', settingsSubSection === 'keys');
      document.getElementById('settingsPolicyGroup')?.classList.toggle('hidden', settingsSubSection === 'keys');
      document.getElementById('settingsKeysGroup')?.classList.toggle('hidden', settingsSubSection === 'policy');
    }

    function switchTab(tab, skipOverviewFetch = false) {
      setMobileSidebar(false);
      let resolvedTab = tab;
      if (tab === 'keys') {
        resolvedTab = 'settings';
        setSettingsSection('keys');
      } else if (tab === 'settings') {
        setSettingsSection(settingsSubSection === 'policy' ? 'policy' : 'all');
      }
      currentTab = resolvedTab;
      document.querySelectorAll('#navTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === resolvedTab));
      document.querySelectorAll('#mainApp > section').forEach(s => s.classList.add('hidden'));
      const target = document.getElementById('tab-' + resolvedTab);
      if (target) target.classList.remove('hidden');

      const meta = VIEW_META[resolvedTab] || VIEW_META.overview;
      const tEl = document.getElementById('topbarViewTitle');
      const sEl = document.getElementById('topbarViewSub');
      if (tEl) tEl.textContent = meta.title;
      if (sEl) sEl.textContent = meta.sub;

      if (resolvedTab === 'overview' && !skipOverviewFetch) refreshOverview();
      if (resolvedTab === 'events') loadEvents();
      if (resolvedTab === 'proposals') { loadSleepStatus(); loadProposals(); }
      if (resolvedTab === 'published') loadPublished(true);
      if (resolvedTab === 'settings') { loadSettings(); loadKeysOverview(); }
      if (typeof btSyncAnimLoop === 'function') btSyncAnimLoop();
    }

    async function jumpToPublishedFile(relPath) {
      if (!relPath) return;
      activePublishedFile = relPath;
      setMemoryMode('browse');
      currentTab = 'published';
      document.querySelectorAll('#navTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === 'published'));
      document.querySelectorAll('#mainApp > section').forEach(s => s.classList.add('hidden'));
      document.getElementById('tab-published')?.classList.remove('hidden');
      const tEl = document.getElementById('topbarViewTitle');
      const sEl = document.getElementById('topbarViewSub');
      if (tEl) tEl.textContent = VIEW_META.published.title;
      if (sEl) sEl.textContent = VIEW_META.published.sub;
      await loadPublished(true);
      if (publishedCache?.bundle?.files && Object.prototype.hasOwnProperty.call(publishedCache.bundle.files, relPath)) {
        previewPublishedFile(relPath);
      } else {
        showToast('目标文件尚未发布在当前版本中：' + relPath, 'err');
      }
    }

    async function jumpToTimelineNode(machineId, sessionId, eventId) {
      if (!machineId || !sessionId || !eventId) return;
      // Clear restrictive filters so the target node can be located cleanly
      document.getElementById('filterDay').value = '';
      document.getElementById('filterMachine').value = '';
      document.getElementById('filterAgentType').value = '';
      document.getElementById('filterSearch').value = '';
      eventFilters.onlyErrors = false;
      eventFilters.onlyLocalOnly = false;
      eventFilters.onlyPendingLink = false;
      document.querySelectorAll('[data-action="toggle-event-chip"]').forEach(b => b.classList.remove('active'));
      eventsViewMode = 'branch';
      document.getElementById('btnViewBranch')?.classList.add('active');
      document.getElementById('btnViewList')?.classList.remove('active');
      document.getElementById('branchTimelineCard')?.classList.remove('hidden');
      document.getElementById('eventsList')?.classList.add('hidden');

      currentTab = 'events';
      document.querySelectorAll('#navTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === 'events'));
      document.querySelectorAll('#mainApp > section').forEach(s => s.classList.add('hidden'));
      document.getElementById('tab-events')?.classList.remove('hidden');
      const tEl = document.getElementById('topbarViewTitle');
      const sEl = document.getElementById('topbarViewSub');
      if (tEl) tEl.textContent = VIEW_META.events.title;
      if (sEl) sEl.textContent = VIEW_META.events.sub;

      await loadEvents();
      await btFocusEventKey(machineId, sessionId, eventId);
    }

    async function loginWithToken() {
      const val = document.getElementById('tokenInput').value.trim();
      const errBox = document.getElementById('loginErrorBox');
      errBox.classList.add('hidden');
      if (!val) {
        errBox.textContent = '请输入 MASTER_ADMIN_TOKEN';
        errBox.classList.remove('hidden');
        return;
      }
      adminToken = val;
      try {
        const res = await api('/api/admin/overview');
        if (!res.ok) {
          errBox.textContent = '登录失败：' + (res.data.error || res.status);
          errBox.classList.remove('hidden');
          return;
        }
        localStorage.setItem(TOKEN_STORAGE_KEY, adminToken);
        enterApp(res.data);
      } catch (e) {
        errBox.textContent = e.message || '认证失败';
        errBox.classList.remove('hidden');
      }
    }

    function logout() {
      disconnectAdminStream();
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      adminToken = '';
      document.getElementById('appShell')?.classList.add('hidden');
      document.getElementById('headerSleepBtn')?.classList.add('hidden');
      document.getElementById('logoutBtn')?.classList.add('hidden');
      document.getElementById('loginCard')?.classList.remove('hidden');
      const revEl = document.getElementById('masterRevBadge');
      if (revEl) revEl.textContent = '未登录';
      const authEl = document.getElementById('authStatusText');
      if (authEl) authEl.textContent = '';
    }

    function enterApp(initialOverview) {
      document.getElementById('loginCard')?.classList.add('hidden');
      document.getElementById('appShell')?.classList.remove('hidden');
      document.getElementById('headerSleepBtn')?.classList.remove('hidden');
      document.getElementById('logoutBtn')?.classList.remove('hidden');
      const authEl = document.getElementById('authStatusText');
      if (authEl) authEl.textContent = '已认证';
      const savedCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
      applySidebarState(savedCollapsed);
      if (initialOverview) renderOverviewData(initialOverview);
      connectAdminStream();
      switchTab(currentTab, Boolean(initialOverview && currentTab === 'overview'));
    }

    function applyPublishModeBadges(mode) {
      const m = getPublishModeMeta(mode);
      for (const id of ['overviewPublishModeBadge', 'proposalsPublishModeBadge', 'settingsPublishModeBadge']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.className = 'badge ' + m.badgeCls;
        el.textContent = m.short;
      }
    }

    function renderPublishModeHint(mode) {
      const m = getPublishModeMeta(mode);
      const hintEl = document.getElementById('settingsPublishModeHint');
      if (!hintEl) return;
      hintEl.className = 'callout ' + (mode === 'manual' ? 'warn' : mode === 'full_auto' ? 'ok' : 'info');
      hintEl.textContent = m.hint;
    }

    function updateSleepModalSubtitle(teacherLabel, publishMode, sleepEnabled) {
      const subEl = document.getElementById('sleepModalSubtitle');
      if (!subEl) return;
      const modeLabel = getPublishModeMeta(publishMode).label;
      subEl.textContent =
        '当前引擎：' + (teacherLabel || '规则降级模式') +
        ' · 发布策略：' + modeLabel +
        (sleepEnabled === false ? '（未挂载 sleepRunner）' : '');
    }

    function updateSleepRunningUI(isRunning) {
      sleepRunning = Boolean(isRunning);
      const dot = document.getElementById('headerSleepDot');
      const modalBtn = document.getElementById('sleepModalRunBtn');
      const inlineBtn = document.getElementById('sleepInlineRunBtn');
      const ovBadge = document.getElementById('overviewSleepStateBadge');
      const prBadge = document.getElementById('proposalsSleepRunningBadge');
      if (dot) dot.className = 'pulse-dot' + (sleepRunning ? ' running' : '');
      if (modalBtn) {
        modalBtn.disabled = sleepRunning;
        modalBtn.innerHTML = sleepRunning
          ? ico('loader', 'sm spin') + '<span>睡眠整理执行中...</span>'
          : ico('moon', 'sm') + '<span>立即开始整理</span>';
      }
      if (inlineBtn) {
        inlineBtn.disabled = sleepRunning;
        inlineBtn.innerHTML = sleepRunning
          ? ico('loader', 'sm spin') + '<span>睡眠整理执行中...</span>'
          : ico('moon', 'sm') + '<span>立即执行睡眠整理</span>';
      }
      if (ovBadge) {
        ovBadge.className = 'badge ' + (sleepRunning ? 'warn' : 'ok');
        ovBadge.textContent = sleepRunning ? '正在整理中...' : '引擎空闲就绪';
      }
      if (prBadge) {
        prBadge.className = 'badge ' + (sleepRunning ? 'warn' : 'ok');
        prBadge.textContent = sleepRunning ? '正在整理中...' : '引擎就绪';
      }
    }

    function populateSleepDaySelects(days) {
      const today = localToday();
      const uniqueDays = [today];
      for (const d of (days || [])) {
        if (d && !uniqueDays.includes(d)) uniqueDays.push(d);
      }
      const optionsHtml = uniqueDays.map((d, i) =>
        '<option value="' + esc(d) + '">' + esc(d) + (d === today ? ' (今日)' : '') + (i === 1 && uniqueDays[0] === today ? ' (最近有事件)' : '') + '</option>'
      ).join('');
      for (const id of ['sleepModalDay', 'sleepInlineDay']) {
        const sel = document.getElementById(id);
        if (!sel) continue;
        const prev = sel.value;
        sel.innerHTML = optionsHtml;
        if (prev && uniqueDays.includes(prev)) sel.value = prev;
      }
    }
`;
