export const UI_SCRIPT_SSE = `
    /* ==================== Header-Authenticated Streaming SSE Client (Zero Token in URL!) ==================== */
    let sseAbortController = null;
    let sseReconnectTimer = null;
    let sseRetryCount = 0;
    let sseRefreshDebounce = null;

    function setSseUiState(state, label) {
      const pill = document.getElementById('sseStatusPill');
      const txt = document.getElementById('sseStatusText');
      const footDot = document.getElementById('sidebarSseDot');
      const footTxt = document.getElementById('sidebarFootStatus');
      if (pill) pill.className = 'sse-pill ' + (state || '');
      if (txt) txt.textContent = label || '';
      if (footDot) {
        footDot.style.background = state === 'live' ? 'var(--ok)' : state === 'reconnecting' ? 'var(--warn)' : 'var(--muted)';
      }
      if (footTxt) footTxt.textContent = label || '';
    }

    function disconnectAdminStream() {
      if (sseReconnectTimer) { clearTimeout(sseReconnectTimer); sseReconnectTimer = null; }
      if (sseAbortController) {
        try { sseAbortController.abort(); } catch {}
        sseAbortController = null;
      }
      setSseUiState('', '实时流已断开');
    }

    function scheduleOverviewRefresh() {
      if (sseRefreshDebounce) return;
      sseRefreshDebounce = setTimeout(() => {
        sseRefreshDebounce = null;
        if (adminToken && currentTab === 'overview') refreshOverview();
      }, 900);
    }

    const SLEEP_STAGE_ORDER = [
      { key: 'backup', label: '热备份' },
      { key: 'filter', label: '隐私过滤' },
      { key: 'triage', label: '价值分诊' },
      { key: 'distill', label: '技能蒸馏' },
      { key: 'publish_gate', label: '四道门控' },
      { key: 'completed', label: '完成' }
    ];

    function renderSleepLiveProgress(ev) {
      const boxes = [document.getElementById('sleepModalProgress'), document.getElementById('sleepInlineProgress')].filter(Boolean);
      if (boxes.length === 0) return;
      const stage = ev?.stage || 'backup';
      const pct = Math.max(2, Math.min(100, Number(ev?.percent ?? (stage === 'completed' ? 100 : 10))));
      const stageIdx = SLEEP_STAGE_ORDER.findIndex(s => s.key === stage);
      const isDone = stage === 'completed' || stage === 'error';
      updateSleepRunningUI(!isDone);

      const pillsHtml = SLEEP_STAGE_ORDER.map((s, idx) => {
        const cls = stage === 'error'
          ? ''
          : (idx < stageIdx || stage === 'completed') ? 'done' : idx === stageIdx ? 'active' : '';
        return '<span class="sleep-stage-pill ' + cls + '">' + esc(s.label) + '</span>';
      }).join('');

      const html =
        '<div class="between">' +
          '<strong class="inline-flex" style="font-size:12.5px">' +
            ico(stage === 'completed' ? 'check' : stage === 'error' ? 'alert' : 'loader', 'sm' + (isDone ? '' : ' spin')) +
            '<span>睡眠整理实时进度（' + esc(ev?.day || localToday()) + '）</span>' +
          '</strong>' +
          '<span class="mono muted">' + pct + '%</span>' +
        '</div>' +
        '<div class="sleep-progress-track"><div class="sleep-progress-fill" style="width:' + pct + '%;' + (stage === 'error' ? 'background:var(--danger)' : '') + '"></div></div>' +
        '<div class="muted">' + esc(ev?.message || '') + '</div>' +
        '<div class="sleep-stage-pills">' + pillsHtml + '</div>';

      for (const box of boxes) {
        box.classList.remove('hidden');
        box.innerHTML = html;
      }
    }

    function handleAdminSseEvent(eventName, data) {
      if (eventName === 'hello') {
        setSseUiState('live', '实时流在线');
        if (data?.currentRevision) {
          const revEl = document.getElementById('masterRevBadge');
          const sbRev = document.getElementById('sidebarRevText');
          if (revEl) revEl.textContent = data.currentRevision;
          if (sbRev) sbRev.textContent = data.currentRevision;
        }
        if (data?.sleepRunning !== undefined) updateSleepRunningUI(data.sleepRunning);
        if (data?.proposalCounts) updatePendingBadgeCount(data.proposalCounts.pending);
        return;
      }

      if (eventName === 'sleep_progress') {
        renderSleepLiveProgress(data);
        if (data?.stage === 'completed') {
          if (currentTab === 'proposals') { loadSleepStatus(); loadProposals(); }
          if (currentTab === 'overview') scheduleOverviewRefresh();
        }
        return;
      }

      if (eventName === 'ingest') {
        if (currentTab === 'events' && Array.isArray(data?.events) && data.events.length > 0) {
          btHandleLiveIngest(data.events);
        }
        if (currentTab === 'overview') scheduleOverviewRefresh();
        return;
      }

      if (eventName === 'session_lifecycle') {
        if (Array.isArray(data?.records) && data.records.length > 0 && typeof btHandleLiveLifecycle === 'function') {
          btHandleLiveLifecycle(data.records);
        }
        return;
      }

      if (eventName === 'node') {
        if (currentTab === 'overview') scheduleOverviewRefresh();
        if (currentTab === 'settings') loadKeysOverview();
        return;
      }

      if (eventName === 'proposal') {
        if (data?.counts) updatePendingBadgeCount(data.counts.pending);
        if (data?.action === 'worker_proposed_pending' && data?.title) {
          showToast('收到待审提案：' + data.title, 'ok');
        }
        if (currentTab === 'proposals') loadProposals();
        if (currentTab === 'overview') scheduleOverviewRefresh();
        return;
      }

      if (eventName === 'release') {
        if (data?.revision) {
          const revEl = document.getElementById('masterRevBadge');
          const sbRev = document.getElementById('sidebarRevText');
          if (revEl) revEl.textContent = data.revision;
          if (sbRev) sbRev.textContent = data.revision;
          if (data.source === 'auto_publish') {
            showToast('分级自动已签发新记忆快照 ' + data.revision + '（' + (data.fileCount || 0) + ' 份文件）', 'ok');
          }
        }
        if (currentTab === 'published') loadPublished(true);
        if (currentTab === 'overview') scheduleOverviewRefresh();
        return;
      }
    }

    function updatePendingBadgeCount(pending) {
      const navBadge = document.getElementById('navPendingBadge');
      if (!navBadge) return;
      const n = Number(pending || 0);
      if (n > 0) {
        navBadge.textContent = String(n);
        navBadge.classList.remove('hidden');
      } else {
        navBadge.classList.add('hidden');
      }
    }

    async function connectAdminStream() {
      if (!adminToken) return;
      disconnectAdminStream();
      const ctrl = new AbortController();
      sseAbortController = ctrl;
      setSseUiState('reconnecting', '连接实时流...');

      try {
        const res = await fetch('/api/admin/stream', {
          method: 'GET',
          headers: {
            'authorization': 'Bearer ' + adminToken,
            'accept': 'text/event-stream'
          },
          signal: ctrl.signal
        });
        if (res.status === 401) {
          logout();
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error('SSE HTTP ' + res.status);
        }
        sseRetryCount = 0;
        setSseUiState('live', '实时流在线');

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let curEvent = 'message';
        let dataLines = [];

        const dispatchBlock = () => {
          if (dataLines.length === 0) return;
          const raw = dataLines.join('\\n');
          dataLines = [];
          let parsed = raw;
          try { parsed = JSON.parse(raw); } catch {}
          handleAdminSseEvent(curEvent, parsed);
          curEvent = 'message';
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\\r?\\n/);
          buf = lines.pop() ?? '';
          for (const line of lines) {
            if (line === '') {
              dispatchBlock();
            } else if (line.startsWith(':')) {
              // keepalive comment
            } else if (line.startsWith('event:')) {
              curEvent = line.slice(6).trim() || 'message';
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }
        throw new Error('SSE stream ended');
      } catch (err) {
        if (ctrl.signal.aborted || !adminToken) return;
        sseRetryCount = Math.min(6, sseRetryCount + 1);
        const delayMs = Math.min(15000, 1200 * Math.pow(1.6, sseRetryCount));
        setSseUiState('reconnecting', '重连中 (' + Math.round(delayMs / 1000) + 's)');
        sseReconnectTimer = setTimeout(() => {
          if (adminToken) connectAdminStream();
        }, delayMs);
      }
    }
`;
