export const UI_SCRIPT_MEMORY = `
    /* ==================== View 4: Memory Explorer, Full-Text Search, Version Diff & L1->L4 Debugger ==================== */
    function setMemoryMode(mode) {
      memorySubMode = mode || 'browse';
      document.getElementById('memModeBtnBrowse')?.classList.toggle('active', memorySubMode === 'browse');
      document.getElementById('memModeBtnDiff')?.classList.toggle('active', memorySubMode === 'diff');
      document.getElementById('memModeBtnDebug')?.classList.toggle('active', memorySubMode === 'debug');
      document.getElementById('memoryBrowsePane')?.classList.toggle('hidden', memorySubMode !== 'browse');
      document.getElementById('memoryDiffPane')?.classList.toggle('hidden', memorySubMode !== 'diff');
      document.getElementById('memoryDebugPane')?.classList.toggle('hidden', memorySubMode !== 'debug');
      if (memorySubMode === 'diff') populateDiffSelectors();
    }

    function highlightSnippetHtml(text, q) {
      const safe = esc(text);
      if (!q) return safe;
      const escapedQ = q.replace(/[.*+?^$()|[\\]\\\\]/g, '\\\\$&');
      try {
        return safe.replace(new RegExp('(' + escapedQ + ')', 'gi'), '<mark class="hl">$1</mark>');
      } catch {
        return safe;
      }
    }

    function renderPublishedTree(filterText) {
      const filesMap = publishedCache?.bundle?.files || {};
      const files = Object.keys(filesMap).sort();
      const q = String(filterText || '').trim().toLowerCase();
      const snippetByFile = new Map();
      let filtered = files;

      if (q) {
        filtered = [];
        for (const f of files) {
          const content = String(filesMap[f] || '');
          const inPath = f.toLowerCase().includes(q);
          const idx = content.toLowerCase().indexOf(q);
          if (inPath || idx >= 0) {
            filtered.push(f);
            if (idx >= 0) {
              const start = Math.max(0, idx - 32);
              const end = Math.min(content.length, idx + q.length + 56);
              const rawSnip = (start > 0 ? '...' : '') + content.slice(start, end).replace(/\\s+/g, ' ') + (end < content.length ? '...' : '');
              snippetByFile.set(f, rawSnip);
            }
          }
        }
      }

      const metaEl = document.getElementById('publishedSearchMeta');
      if (metaEl) {
        metaEl.textContent = q
          ? ('全文匹配 ' + filtered.length + ' / ' + files.length + ' 份文件')
          : ('当前快照共 ' + files.length + ' 份只读文件');
      }

      const groups = [
        { key: 'timeline', icon: 'calendar', title: '每日时间轴 (timeline)', match: f => f.startsWith('timeline/') },
        { key: 'decisions', icon: 'bulb', title: '决策偏好 (decisions)', match: f => f.startsWith('topics/decisions/') },
        { key: 'pitfalls', icon: 'alert', title: '避坑记录 (pitfalls)', match: f => f.startsWith('topics/pitfalls/') },
        { key: 'verified', icon: 'check', title: '已验证方案 (verified)', match: f => f.startsWith('topics/verified/') },
        { key: 'features', icon: 'tag', title: '特征索引 (features)', match: f => f.startsWith('topics/features/') },
        { key: 'skills', icon: 'puzzle', title: '跨模型技能 (skills)', match: f => f.startsWith('skills/') },
        { key: 'other', icon: 'file', title: '其他文件', match: () => true }
      ];

      const assigned = new Set();
      const blocks = [];
      for (const g of groups) {
        const items = filtered.filter(f => !assigned.has(f) && g.match(f));
        items.forEach(f => assigned.add(f));
        if (items.length === 0) continue;
        blocks.push(
          '<details class="tree-group" open>' +
            '<summary class="tree-group-header"><span class="inline-flex">' + ico(g.icon, 'sm') + '<span>' + esc(g.title) + '</span></span><span class="badge">' + items.length + '</span></summary>' +
            items.map(f => {
              const snip = snippetByFile.get(f);
              return '<div class="file-item' + (f === activePublishedFile ? ' active' : '') + '" data-action="preview-file" data-file="' + esc(f) + '">' +
                '<div>' + highlightSnippetHtml(f, q) + '</div>' +
                (snip ? '<span class="file-snippet">' + highlightSnippetHtml(snip, q) + '</span>' : '') +
              '</div>';
            }).join('') +
          '</details>'
        );
      }

      document.getElementById('publishedFileTree').innerHTML = blocks.join('') ||
        '<div class="muted">' + (files.length === 0 ? '尚未发布任何只读记忆快照' : '没有匹配全文检索条件的文件') + '</div>';
    }

    function populateDiffSelectors() {
      const baseSel = document.getElementById('diffBaseSelect');
      const targetSel = document.getElementById('diffTargetSelect');
      if (!baseSel || !targetSel) return;
      const revs = (publishedCache?.revisions || []).slice().reverse();
      const prevBase = baseSel.value;
      const prevTarget = targetSel.value;

      baseSel.innerHTML = '<option value="none">空白初始态 (none)</option>' + revs.map(r =>
        '<option value="' + esc(r) + '">' + esc(r) + (r === publishedCache?.currentRevision ? ' (当前)' : '') + '</option>'
      ).join('');
      targetSel.innerHTML = revs.map(r =>
        '<option value="' + esc(r) + '">' + esc(r) + (r === publishedCache?.currentRevision ? ' (当前)' : '') + '</option>'
      ).join('');

      if (revs.length > 0) {
        targetSel.value = (prevTarget && revs.includes(prevTarget)) ? prevTarget : (publishedCache?.currentRevision || revs[0]);
        if (prevBase && (prevBase === 'none' || revs.includes(prevBase))) {
          baseSel.value = prevBase;
        } else {
          const tIdx = revs.indexOf(targetSel.value);
          baseSel.value = revs[tIdx + 1] || 'none';
        }
      }
    }

    async function loadPublished(preferCurrent = false) {
      const sel = document.getElementById('revisionSelect');
      const rev = preferCurrent ? '' : sel.value;
      const qs = rev ? '?revision=' + encodeURIComponent(rev) : '';
      const { ok, data } = await api('/api/admin/published' + qs);
      if (!ok) return;
      publishedCache = data;
      const revs = (data.revisions || []).slice().reverse();
      sel.innerHTML = revs.map(r =>
        '<option value="' + esc(r) + '">' + esc(r) + (r === data.currentRevision ? ' (当前生效)' : '') + '</option>'
      ).join('');
      const shownRev = data.bundle?.manifest?.revision || '';
      if (shownRev) sel.value = shownRev;

      const m = data.bundle?.manifest;
      document.getElementById('publishedRevMeta').textContent = m
        ? ('发布于 ' + formatShortTime(m.publishedAt) + ' · 父版本 ' + (m.parentRevision || '无') + ' · 共 ' + Object.keys(m.files || {}).length + ' 份文件')
        : '暂无已发布快照';

      const rbBtn = document.getElementById('rollbackBtn');
      const isCurrent = shownRev && shownRev === data.currentRevision;
      rbBtn.disabled = !shownRev || isCurrent;
      rbBtn.innerHTML = isCurrent
        ? ico('check', 'sm') + '<span>当前正在使用此版本</span>'
        : ico('undo', 'sm') + '<span>1 秒原子回滚到此版本</span>';

      populateDiffSelectors();
      const searchVal = document.getElementById('publishedSearch')?.value || '';
      renderPublishedTree(searchVal);

      const files = Object.keys(data.bundle?.files || {}).sort();
      if (files.length > 0) {
        const nextFile = files.includes(activePublishedFile) ? activePublishedFile : files[0];
        previewPublishedFile(nextFile);
      } else {
        activePublishedFile = '';
        document.getElementById('previewFilePath').textContent = '暂无已发布只读文件';
        document.getElementById('previewFileMeta').textContent = '';
        document.getElementById('previewFileSourcesBar')?.classList.add('hidden');
        document.getElementById('previewFileRendered').innerHTML = '<span class="muted">请先审核并通过提案后执行发布。</span>';
        document.getElementById('previewFileContent').textContent = '';
      }
    }

    function previewPublishedFile(rel) {
      activePublishedFile = rel;
      document.querySelectorAll('.file-item').forEach(x => x.classList.toggle('active', x.dataset.file === rel));
      document.getElementById('previewFilePath').textContent = rel;
      const meta = publishedCache?.bundle?.manifest?.files?.[rel];
      document.getElementById('previewFileMeta').textContent = meta
        ? ('SHA-256: ' + meta.sha256.slice(0, 16) + '... · ' + meta.size + ' B')
        : '';

      // Bidirectional source branch links back to Loki Timeline!
      const srcBar = document.getElementById('previewFileSourcesBar');
      const sources = publishedCache?.fileSources?.[rel] || [];
      const uniqueRefs = [];
      const seenRef = new Set();
      for (const s of sources) {
        for (const r of (s.evidenceRefs || [])) {
          const k = r.machineId + '/' + r.sessionId + '/' + r.eventId;
          if (!seenRef.has(k)) { seenRef.add(k); uniqueRefs.push({ ...r, title: s.title }); }
        }
      }
      if (srcBar) {
        if (uniqueRefs.length > 0) {
          srcBar.classList.remove('hidden');
          srcBar.innerHTML =
            '<span class="muted inline-flex">' + ico('git-branch', 'sm') + '<span>因果溯源（点击回源神圣时间线）：</span></span>' +
            uniqueRefs.slice(0, 8).map(r =>
              '<button type="button" class="badge info clickable" data-action="jump-timeline-node" data-machine-id="' + esc(r.machineId) + '" data-session-id="' + esc(r.sessionId) + '" data-event-id="' + esc(r.eventId) + '" title="' + esc(r.title || '') + '">' +
                ico('git-branch', 'sm') + '<span>' + esc(r.machineId + '/' + r.sessionId + '/' + r.eventId) + '</span>' +
              '</button>'
            ).join('');
        } else {
          srcBar.classList.add('hidden');
          srcBar.innerHTML = '';
        }
      }

      const raw = publishedCache?.bundle?.files?.[rel] ?? '';
      document.getElementById('previewFileContent').textContent = raw;
      const rendered = document.getElementById('previewFileRendered');
      if (rel.endsWith('.json')) {
        rendered.innerHTML = '<pre class="md-code" style="margin:0"><code>' + esc(raw) + '</code></pre>';
      } else {
        rendered.innerHTML = renderMarkdownSafe(raw);
      }
      applyPublishedViewMode();
    }

    function applyPublishedViewMode() {
      const rendered = document.getElementById('previewFileRendered');
      const rawEl = document.getElementById('previewFileContent');
      const btn = document.getElementById('togglePublishedViewBtn');
      rendered.classList.toggle('hidden', publishedRawMode);
      rawEl.classList.toggle('hidden', !publishedRawMode);
      btn.textContent = publishedRawMode ? '切换 Markdown 渲染' : '切换原文源码';
    }

    async function runVersionDiff() {
      const base = document.getElementById('diffBaseSelect')?.value || 'none';
      const target = document.getElementById('diffTargetSelect')?.value || '';
      if (!target) return showToast('尚无可对比的已发布版本', 'err');
      const out = document.getElementById('versionDiffOutput');
      out.innerHTML = '<div class="muted">正在计算 ' + esc(base) + ' → ' + esc(target) + ' 的行级差异...</div>';
      const qs = new URLSearchParams({ base, target });
      const { ok, data } = await api('/api/admin/published/diff?' + qs.toString());
      if (!ok) {
        out.innerHTML = '<div class="callout danger" style="margin-top:0">对比失败：' + esc(data.error || '') + '</div>';
        return;
      }
      const sum = data.summary || { added: 0, modified: 0, deleted: 0, unchanged: 0 };
      document.getElementById('diffSummaryBadges').innerHTML =
        '<span class="badge ok">+' + sum.added + ' 新增</span>' +
        '<span class="badge warn">~' + sum.modified + ' 修改</span>' +
        '<span class="badge danger">-' + sum.deleted + ' 删除</span>' +
        '<span class="badge">=' + sum.unchanged + ' 未变</span>';

      const files = data.files || [];
      if (files.length === 0) {
        out.innerHTML = '<div class="callout ok" style="margin-top:0">两个版本的文件内容完全一致，无差异。</div>';
        return;
      }
      out.innerHTML = files.map(f => {
        const badgeCls = f.status === 'added' ? 'ok' : f.status === 'deleted' ? 'danger' : 'warn';
        const stLbl = f.status === 'added' ? 'ADDED' : f.status === 'deleted' ? 'DELETED' : 'MODIFIED';
        return '<details class="card" open style="padding:12px 14px;background:var(--bg)">' +
          '<summary class="between" style="cursor:pointer;list-style:none">' +
            '<div class="row" style="gap:8px">' +
              '<span class="badge ' + badgeCls + '">' + stLbl + '</span>' +
              '<strong class="mono">' + esc(f.path) + '</strong>' +
            '</div>' +
            '<div class="row" style="gap:6px">' +
              '<span class="badge ok">+' + f.additions + '</span>' +
              '<span class="badge danger">-' + f.deletions + '</span>' +
            '</div>' +
          '</summary>' +
          '<div style="margin-top:10px">' + renderDiffLinesHtml(f.lines) + '</div>' +
        '</details>';
      }).join('');
    }

    async function runDebugRetrieve() {
      const query = document.getElementById('debugQueryInput')?.value?.trim() || '';
      const modelId = document.getElementById('debugModelInput')?.value?.trim() || 'gemini-2.5-pro';
      const revision = document.getElementById('revisionSelect')?.value || undefined;
      const out = document.getElementById('debugRetrieveOutput');
      out.innerHTML = '<div class="muted">正在模拟 Worker 执行 L1→L4 渐进式检索...</div>';

      const { ok, data } = await api('/api/admin/memory/debug-retrieve', {
        method: 'POST',
        body: JSON.stringify({ query, modelId, revision, maxResults: 8 })
      });
      if (!ok) {
        out.innerHTML = '<div class="callout danger" style="margin-top:0">检索失败：' + esc(data.error || '') + '</div>';
        return;
      }

      if (!data.revision) {
        out.innerHTML = '<div class="callout warn" style="margin-top:0">当前尚未发布任何只读记忆快照，无法检索。</div>';
        return;
      }

      const l1 = data.l1Anchors || { timelineDates: [], topicCategories: [], skills: [] };
      const l2 = data.l2Hits || [];
      const l3 = data.l3Loaded || [];
      const l4 = data.l4Evidence || [];

      out.innerHTML =
        '<div class="l-stage-card">' +
          '<div class="l-stage-title"><span class="inline-flex">' + ico('tag', 'sm') + '<span>L1 · 目录级锚点（零正文开销 · 快照 ' + esc(data.revision) + '）</span></span>' +
            '<span class="muted">分词：' + ((data.tokens || []).length ? (data.tokens || []).map(t => '<code>' + esc(t) + '</code>').join(' ') : '全量预览') + '</span></div>' +
          '<div class="row" style="gap:10px">' +
            '<span class="badge">时间轴日期: ' + l1.timelineDates.length + '</span>' +
            '<span class="badge info">主题分类: ' + (l1.topicCategories.join(', ') || '无') + '</span>' +
            '<span class="badge purple">托管技能: ' + (l1.skills.join(', ') || '无') + '</span>' +
          '</div>' +
        '</div>' +

        '<div class="l-stage-card">' +
          '<div class="l-stage-title"><span class="inline-flex">' + ico('search', 'sm') + '<span>L2 · 摘要扫描与相关性打分（命中 ' + l2.length + ' 项）</span></span></div>' +
          (l2.length
            ? l2.map(h =>
                '<div class="l-hit-row">' +
                  '<div class="between">' +
                    '<div class="row" style="gap:6px">' +
                      '<span class="badge ' + (h.kind === 'skill' ? 'purple' : h.kind === 'timeline' ? 'info' : 'ok') + '">' + esc(h.kind) + '</span>' +
                      '<button type="button" class="badge clickable mono" data-action="jump-published-file" data-file="' + esc(h.path) + '">' + esc(h.path) + '</button>' +
                    '</div>' +
                    '<span class="badge ok mono">score ' + Number(h.score || 0).toFixed(2) + '</span>' +
                  '</div>' +
                  '<div class="muted" style="margin-top:4px">' + esc(h.snippet || '') + '</div>' +
                '</div>'
              ).join('')
            : '<div class="muted">未命中匹配条目，请换个关键词试试。</div>') +
        '</div>' +

        '<div class="l-stage-card">' +
          '<div class="l-stage-title"><span class="inline-flex">' + ico('puzzle', 'sm') + '<span>L3 · 精选正文与动态模型补丁（目标模型：' + esc(data.modelId) + '）</span></span></div>' +
          (l3.length
            ? l3.map(item =>
                '<div class="l-hit-row">' +
                  '<div class="between" style="margin-bottom:6px">' +
                    '<div class="row" style="gap:6px">' +
                      '<span class="badge ' + (item.kind === 'skill' ? 'purple' : 'ok') + '">' + (item.kind === 'skill' ? '动态技能' : '精选记忆') + '</span>' +
                      '<strong class="mono">' + esc(item.path) + '</strong>' +
                      (item.kind === 'skill'
                        ? (item.matchedModelOverlay
                            ? '<span class="badge ok">已叠加模型补丁：models/' + esc(item.matchedModelOverlay) + '.md</span>'
                            : '<span class="badge">仅加载通用 base.md（无专属补丁）</span>')
                        : '') +
                    '</div>' +
                    '<span class="muted mono">' + item.charCount + ' chars</span>' +
                  '</div>' +
                  '<div class="md-preview" style="min-height:0;max-height:220px;padding:10px 12px">' + renderMarkdownSafe(item.preview) + '</div>' +
                '</div>'
              ).join('')
            : '<div class="muted">无 L3 装载项。</div>') +
        '</div>' +

        '<div class="l-stage-card" style="margin-bottom:0">' +
          '<div class="l-stage-title"><span class="inline-flex">' + ico('git-branch', 'sm') + '<span>L4 · 原始因果证据链溯源（点击直达神圣时间线）</span></span></div>' +
          (l4.length
            ? l4.map(ev =>
                '<div class="l-hit-row">' +
                  '<div class="between">' +
                    '<div class="row" style="gap:6px">' +
                      '<span class="badge ' + (ev.existsInRaw ? 'ok' : 'danger') + '">' + (ev.existsInRaw ? 'raw/ 已核验' : '未找到') + '</span>' +
                      '<strong class="mono">' + esc(ev.machineId + '/' + ev.sessionId + '/' + ev.eventId) + '</strong>' +
                      (ev.hostSeq ? '<span class="badge mono">#' + ev.hostSeq + '</span>' : '') +
                      '<span class="muted">→ ' + esc(ev.path) + '</span>' +
                    '</div>' +
                    '<button type="button" class="btn secondary sm" data-action="jump-timeline-node" data-machine-id="' + esc(ev.machineId) + '" data-session-id="' + esc(ev.sessionId) + '" data-event-id="' + esc(ev.eventId) + '">' + ico('git-branch', 'sm') + '<span>定位分支</span></button>' +
                  '</div>' +
                  (ev.snippet ? '<div class="muted" style="margin-top:4px">' + esc(ev.snippet) + '</div>' : '') +
                '</div>'
              ).join('')
            : '<div class="muted">当前命中文件未关联归档原始证据。</div>') +
        '</div>';
    }

    async function rollbackSelected() {
      const rev = document.getElementById('revisionSelect').value;
      if (!rev || !confirm('确认 1 秒原子回滚全局只读记忆至 ' + rev + ' 吗？全网设备将在下一次心跳自动回滚！')) return;
      const { ok, data } = await api('/api/admin/rollback', { method: 'POST', body: JSON.stringify({ revision: rev }) });
      showToast(ok ? '已 1 秒原子回滚至 ' + rev : '回滚失败: ' + (data.error || ''), ok ? 'ok' : 'err');
      refreshOverview();
      loadPublished(true);
    }
`;
