export const UI_SCRIPT_OVERVIEW = `
    /* ==================== View 1: Overview ==================== */
    async function refreshOverview() {
      try {
        const { ok, data } = await api('/api/admin/overview');
        if (!ok) return showToast(data.error || '加载总览失败', 'err');
        renderOverviewData(data);
      } catch (e) {
        showToast(e.message, 'err');
      }
    }

    function renderOverviewData(data) {
      overviewCache = data;
      const rev = data.currentRevision || '未发布快照';
      const revEl = document.getElementById('masterRevBadge');
      const sbRev = document.getElementById('sidebarRevText');
      if (revEl) revEl.textContent = rev;
      if (sbRev) sbRev.textContent = rev;
      const subEl = document.getElementById('brandSubText');
      if (subEl) subEl.textContent = (data.masterId || 'Master') + ' · 局域网记忆中枢';
      const lastRefEl = document.getElementById('lastRefreshText');
      if (lastRefEl) lastRefEl.textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN');

      const pendingCount = data.proposalCounts?.pending ?? data.pendingProposalCount ?? 0;
      const approvedCount = data.proposalCounts?.approved ?? 0;
      updatePendingBadgeCount(pendingCount);

      const pubBtn = document.getElementById('publishApprovedBtn');
      if (pubBtn) {
        pubBtn.innerHTML = ico('shield', 'sm') + '<span>' + (approvedCount > 0
          ? '四道门控发布已批准提案 (' + approvedCount + ')'
          : '四道门控发布已批准提案') + '</span>';
      }

      const pipe = data.pipeline || {
        totalEvents: data.stats?.totalEvents ?? 0,
        todayEvents: data.stats?.todayEvents ?? 0,
        errorEvents: 0,
        userCorrectedEvents: 0,
        localOnlyEvents: 0,
        pendingLinks: data.stats?.pendingLinks ?? 0,
        distilledEvents: 0,
        pagingSnapshots: { total: 0, fold: 0, prefetch: 0, recall: 0 },
        memoryHitsTotal: 0,
        byAgentType: [],
        byMachine: [],
        dailyTrend: []
      };
      const pubSum = data.publishedSummary || { totalFiles: 0, revisionCount: 0, countsByGroup: {} };
      const distRatio = pipe.totalEvents > 0 ? Math.min(100, Math.round((pipe.distilledEvents / pipe.totalEvents) * 100)) : 0;

      // 1. 4-Stage Pipeline Funnel
      document.getElementById('pipelineFunnel').innerHTML = [
        {
          tab: 'events',
          step: '01 · 原始采集 (raw/)',
          icon: 'arrow-right',
          val: pipe.totalEvents,
          color: '#38bdf8',
          pct: 100,
          sub: '<span>今日 <b>+' + pipe.todayEvents + '</b></span><span>报错 <b style="color:#fca5a5">' + pipe.errorEvents + '</b></span><span>隐私 <b>' + pipe.localOnlyEvents + '</b></span>'
        },
        {
          tab: 'proposals',
          step: '02 · 睡眠蒸馏 (Distilled)',
          icon: 'arrow-right',
          val: pipe.distilledEvents,
          color: '#f59e0b',
          pct: distRatio,
          sub: '<span>覆盖率 <b>' + distRatio + '%</b></span><span>待缝合 <b>' + pipe.pendingLinks + '</b></span><span>命中 <b>' + pipe.memoryHitsTotal + '</b></span>'
        },
        {
          tab: 'proposals',
          step: '03 · 审核队列 (staging/)',
          icon: 'arrow-right',
          val: pendingCount,
          color: '#a78bfa',
          pct: (pendingCount + approvedCount) > 0 ? Math.round((pendingCount / (pendingCount + approvedCount)) * 100) : 0,
          sub: '<span>待审核 <b style="color:#fcd34d">' + pendingCount + '</b></span><span>待发布 <b style="color:#6ee7b7">' + approvedCount + '</b></span><span>点击审核</span>'
        },
        {
          tab: 'published',
          step: '04 · 只读快照 (published/)',
          icon: 'check',
          val: pubSum.totalFiles + ' 份',
          color: '#10b981',
          pct: pubSum.totalFiles > 0 ? 100 : 0,
          sub: '<span>版本 <b>' + esc(data.currentRevision || '无') + '</b></span><span>历史 <b>' + pubSum.revisionCount + '</b> 版</span><span>技能 <b>' + (pubSum.countsByGroup?.skills || 0) + '</b></span>'
        }
      ].map(c =>
        '<div class="funnel-card" data-action="switch-tab" data-tab="' + esc(c.tab) + '">' +
          '<div class="funnel-step"><span>' + esc(c.step) + '</span>' + ico(c.icon, 'sm muted-ico') + '</div>' +
          '<div class="funnel-val">' + esc(c.val) + '</div>' +
          '<div class="funnel-sub">' + c.sub + '</div>' +
          '<div class="funnel-bar"><span style="width:' + c.pct + '%;background:' + c.color + '"></span></div>' +
        '</div>'
      ).join('');

      // 2. Sleep Status Strip
      const sl = data.sleepState || {};
      updateSleepRunningUI(sl.running);
      const activePublishMode = data.publishAutoMode || sl.publishAutoMode || 'tiered';
      applyPublishModeBadges(activePublishMode);
      const tBadge = document.getElementById('overviewTeacherBadge');
      tBadge.className = 'badge ' + (sl.teacherMode === 'llm' ? 'info' : 'warn');
      tBadge.textContent = 'Teacher: ' + (data.teacherProvider || '规则降级模式');
      const lastRun = sl.lastRun;
      const lastRunEl = document.getElementById('overviewLastSleepText');
      if (!sl.enabled) {
        lastRunEl.textContent = '提示：当前 Master 实例未挂载 sleepRunner 插件（NAS 容器默认已挂载）。';
      } else if (lastRun) {
        const autoParts = [];
        if (lastRun.autoPublishedCount > 0) {
          autoParts.push('自动发布 ' + lastRun.autoPublishedCount + ' 条' + (lastRun.autoPublishedRevision ? ' (' + lastRun.autoPublishedRevision + ')' : ''));
        }
        if (lastRun.pendingReviewCount > 0) {
          autoParts.push('待审 ' + lastRun.pendingReviewCount + ' 条');
        }
        if (Array.isArray(lastRun.autoPublishRejectedReasons) && lastRun.autoPublishRejectedReasons.length > 0) {
          autoParts.push('门控保留 ' + lastRun.autoPublishRejectedReasons.length + ' 项');
        }
        const autoPart = autoParts.length > 0 ? (' · ' + autoParts.join(' / ')) : '';
        lastRunEl.textContent =
          '上次运行：' + formatShortTime(lastRun.finishedAt) +
          '（' + (lastRun.triggerSource === 'manual' ? '手动触发' : '定时触发') + ' · 目标日 ' + lastRun.day + '）' +
          ' · 状态 ' + lastRun.status +
          ' · 扫描 ' + lastRun.totalEvents + ' 条 → 命中 ' + lastRun.triagedHighValueCount + ' 条 → 新增提案 ' + lastRun.proposalsCreatedCount + ' 条' +
          autoPart +
          (sl.cronHour >= 0 ? ' · 每日定时 ' + String(sl.cronHour).padStart(2, '0') + ':00' : ' · 定时整理已关闭');
      } else {
        lastRunEl.textContent =
          '尚无运行记录 · ' + (sl.cronHour >= 0 ? '每日定时 ' + String(sl.cronHour).padStart(2, '0') + ':00 自动运行，也可随时手动触发' : '定时已关闭，请手动触发');
      }

      // 3. Daily 14-day Trend Chart
      renderDailyTrendSvg(pipe.dailyTrend || []);
      const pg = pipe.pagingSnapshots || { total: 0, fold: 0, prefetch: 0, recall: 0 };
      document.getElementById('pagingMetricsStrip').innerHTML =
        '<span>上下文分页：折叠 <b>' + pg.fold + '</b> · 预取 <b>' + pg.prefetch + '</b> · 缺页召回 <b>' + pg.recall + '</b></span>' +
        '<span>· 记忆检索命中 <b>' + pipe.memoryHitsTotal + '</b> 次</span>' +
        '<span>· 密钥库：Teacher <b>' + (data.keySummary?.teacherProfileCount ?? 0) + '</b> 套 · 活跃设备 <b>' + (data.keySummary?.activeDeviceCount ?? 0) + '</b> 台</span>';

      // 4. Agent Breakdown
      const agentColors = { antigravity: '#38bdf8', dsh: '#a78bfa', learn: '#34d399', 'explicit-learn': '#34d399', 'llm-proxy': '#fbbf24' };
      const agents = pipe.byAgentType || [];
      const maxAgent = Math.max(1, ...agents.map(a => a.total));
      document.getElementById('agentBreakdownList').innerHTML = agents.length
        ? agents.map(a => {
            const pct = Math.max(4, Math.round((a.total / maxAgent) * 100));
            const share = pipe.totalEvents > 0 ? Math.round((a.total / pipe.totalEvents) * 100) : 0;
            const col = agentColors[a.agentType] || '#94a3b8';
            return '<div class="bar-row clickable" data-action="filter-agent-events" data-agent-type="' + esc(a.agentType) + '" title="点击直达 ' + esc(a.agentType) + ' 神圣时间线">' +
              '<div class="bar-meta">' +
                '<span class="row" style="gap:6px"><strong style="color:' + col + '">' + esc(a.agentType) + '</strong>' +
                (a.today > 0 ? '<span class="badge ok">今日 +' + a.today + '</span>' : '') +
                (a.errors > 0 ? '<span class="badge danger">报错 ' + a.errors + '</span>' : '') +
                '</span>' +
                '<span class="muted">' + a.total + ' 条 (' + share + '%)</span>' +
              '</div>' +
              '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:' + col + '"></div></div>' +
            '</div>';
          }).join('')
        : '<div class="muted">暂无事件采集数据（安装 Worker 并产生对话后将自动汇总）</div>';

      // 5. Machine Breakdown
      const machines = pipe.byMachine || [];
      const maxMach = Math.max(1, ...machines.map(m => m.total));
      document.getElementById('machineBreakdownList').innerHTML = machines.length
        ? machines.map(m => {
            const pct = Math.max(4, Math.round((m.total / maxMach) * 100));
            return '<div class="bar-row clickable" data-action="filter-machine-events" data-machine-id="' + esc(m.machineId) + '" title="点击直达设备 ' + esc(m.machineId) + ' 的神圣时间线">' +
              '<div class="bar-meta">' +
                '<span class="mono" style="font-weight:600">' + esc(m.machineId) + '</span>' +
                '<span class="muted">' + m.total + ' 条（今日 +' + m.today + (m.errors > 0 ? ' · 报错 ' + m.errors : '') + '）</span>' +
              '</div>' +
              '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:linear-gradient(90deg,#22d3ee,#38bdf8)"></div></div>' +
            '</div>';
          }).join('')
        : '<div class="muted">暂无设备上报流水</div>';

      // 6. Teacher Budget Gauge
      const b = sl.budget || { usedTokens: 0, usedUsd: 0, maxTokensPerDay: 200000, maxUsdPerDay: 0.5 };
      const usdPct = b.maxUsdPerDay > 0 ? Math.min(100, Math.round((b.usedUsd / b.maxUsdPerDay) * 100)) : 0;
      const tokPct = b.maxTokensPerDay > 0 ? Math.min(100, Math.round((b.usedTokens / b.maxTokensPerDay) * 100)) : 0;
      const barCol = (p) => p >= 90 ? '#ef4444' : p >= 70 ? '#f59e0b' : '#22c55e';
      document.getElementById('budgetMetersBox').innerHTML =
        '<div class="bar-row">' +
          '<div class="bar-meta"><span>今日费用</span><span class="mono">$' + Number(b.usedUsd || 0).toFixed(4) + ' / $' + Number(b.maxUsdPerDay || 0).toFixed(2) + ' (' + usdPct + '%)</span></div>' +
          '<div class="bar-track"><div class="bar-fill" style="width:' + usdPct + '%;background:' + barCol(usdPct) + '"></div></div>' +
        '</div>' +
        '<div class="bar-row">' +
          '<div class="bar-meta"><span>今日 Token</span><span class="mono">' + Number(b.usedTokens || 0).toLocaleString() + ' / ' + Number(b.maxTokensPerDay || 0).toLocaleString() + ' (' + tokPct + '%)</span></div>' +
          '<div class="bar-track"><div class="bar-fill" style="width:' + tokPct + '%;background:' + barCol(tokPct) + '"></div></div>' +
        '</div>';

      // 7. Populate Filters & Sleep Day Selects
      const daySel = document.getElementById('filterDay');
      const prevDay = daySel.value;
      daySel.innerHTML = '<option value="">最近全部流水</option>' + (data.days || []).map(d => '<option value="' + esc(d) + '">' + esc(d) + '</option>').join('');
      if (prevDay) daySel.value = prevDay;

      const machSel = document.getElementById('filterMachine');
      const prevMach = machSel.value;
      const allMachineIds = [];
      for (const d of (data.devices || [])) {
        if (d.machineId && !allMachineIds.includes(d.machineId)) allMachineIds.push(d.machineId);
      }
      for (const m of machines) {
        if (m.machineId && !allMachineIds.includes(m.machineId)) allMachineIds.push(m.machineId);
      }
      machSel.innerHTML = '<option value="">全部设备</option>' + allMachineIds.map(id => '<option value="' + esc(id) + '">' + esc(id) + '</option>').join('');
      if (prevMach) machSel.value = prevMach;

      const agentSel = document.getElementById('filterAgentType');
      if (agentSel) {
        const prevAgent = agentSel.value;
        const baseOpts = [
          { v: '', label: '全部来源' },
          { v: 'antigravity', label: 'antigravity' },
          { v: 'dsh', label: 'dsh' },
          { v: 'learn', label: 'learn (/learn 主动沉淀)' },
          { v: 'llm-proxy', label: 'llm-proxy' }
        ];
        const knownVals = new Set(['', 'antigravity', 'dsh', 'learn', 'explicit-learn', 'llm-proxy']);
        for (const a of agents) {
          if (a.agentType && !knownVals.has(a.agentType)) {
            knownVals.add(a.agentType);
            baseOpts.push({ v: a.agentType, label: a.agentType });
          }
        }
        agentSel.innerHTML = baseOpts.map(o => '<option value="' + esc(o.v) + '">' + esc(o.label) + '</option>').join('');
        if (prevAgent) agentSel.value = prevAgent;
      }

      populateSleepDaySelects(data.days || []);

      // 8. Node Health Cards
      const nodeMap = new Map();
      for (const n of (data.nodes || [])) nodeMap.set(n.machineId, { ...n });
      for (const d of (data.devices || [])) {
        const existing = nodeMap.get(d.machineId);
        if (existing) {
          existing.revoked = Boolean(d.revoked || existing.revoked);
          if (existing.revoked) existing.status = 'OFFLINE';
        } else {
          nodeMap.set(d.machineId, {
            machineId: d.machineId,
            role: d.role || 'worker',
            status: 'OFFLINE',
            activeSessions: 0,
            outboxDepth: 0,
            protocolVersion: '1.0',
            lastHeartbeatAt: d.createdAt || '',
            revoked: Boolean(d.revoked)
          });
        }
      }
      const machineTotals = new Map((pipe.byMachine || []).map(m => [m.machineId, m]));
      const mergedNodes = [...nodeMap.values()];
      const onlineCount = mergedNodes.filter(n => !n.revoked && n.status !== 'OFFLINE').length;
      document.getElementById('nodesCountLabel').textContent = onlineCount + ' 在线 / ' + mergedNodes.length + ' 总计';

      document.getElementById('nodesList').innerHTML = mergedNodes.length
        ? mergedNodes.map(n => {
            const mStat = machineTotals.get(n.machineId);
            const dotCls = n.revoked || n.status === 'OFFLINE' ? 'offline' : n.status === 'ONLINE_BUSY' ? 'busy' : n.status === 'SUSPECT' ? 'suspect' : '';
            return '<div class="card" style="margin-bottom:0">' +
              '<div class="between" style="margin-bottom:8px">' +
                '<div class="row" style="gap:7px"><span class="dot ' + dotCls + '"></span><strong class="mono">' + esc(n.machineId) + '</strong></div>' +
                '<span class="badge ' + esc(n.revoked ? 'revoked' : n.status) + '">' + esc(n.revoked ? '已吊销' : n.status) + '</span>' +
              '</div>' +
              '<div class="muted" style="line-height:1.8">' +
                '<div>角色：<code>' + esc(n.role) + '</code> · 活跃会话 <b>' + (n.activeSessions ?? 0) + '</b> · Outbox <b>' + (n.outboxDepth ?? 0) + '</b></div>' +
                '<div>累计采集：<b>' + (mStat?.total ?? 0) + '</b> 条（今日 +' + (mStat?.today ?? 0) + '）· 最近心跳 ' + esc(formatShortTime(n.lastHeartbeatAt)) + '</div>' +
              '</div>' +
              '<div class="row" style="margin-top:10px">' +
                '<button type="button" class="btn secondary sm" data-action="filter-machine-events" data-machine-id="' + esc(n.machineId) + '">' + ico('git-branch', 'sm') + '<span>查看分支</span></button>' +
                (n.revoked ? '' : '<button type="button" class="btn ghost sm" data-action="probe-node" data-machine-id="' + esc(n.machineId) + '">主动探活</button>') +
                (n.revoked ? '' : '<button type="button" class="btn danger sm" data-action="revoke-node" data-machine-id="' + esc(n.machineId) + '">吊销</button>') +
              '</div>' +
            '</div>';
          }).join('')
        : '<div class="muted">暂无已配对局域网设备，请点击右上角「生成配对码」接入 PC / 笔记本 Worker。</div>';
    }

    function renderDailyTrendSvg(trend) {
      const box = document.getElementById('dailyTrendChart');
      if (!box) return;
      if (!trend || trend.length === 0) {
        box.innerHTML = '<div class="muted" style="padding:36px 0;text-align:center">暂无 14 天事件数据</div>';
        return;
      }
      const W = 720, H = 172, padL = 32, padR = 10, padT = 18, padB = 26;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const maxVal = Math.max(4, ...trend.map(d => d.total));
      const stepX = plotW / trend.length;
      const barW = Math.max(12, Math.min(28, stepX - 10));

      let gridLines = '';
      for (const ratio of [0, 0.5, 1]) {
        const y = Math.round(padT + plotH * (1 - ratio));
        const val = Math.round(maxVal * ratio);
        gridLines += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3,3" />' +
          '<text x="' + (padL - 6) + '" y="' + (y + 4) + '" text-anchor="end" fill="#71717a" font-size="10">' + val + '</text>';
      }

      let bars = '';
      trend.forEach((d, i) => {
        const gx = padL + i * stepX;
        const bx = gx + (stepX - barW) / 2;
        const baseY = padT + plotH;
        const segs = [
          { v: d.antigravity, col: '#38bdf8' },
          { v: d.dsh, col: '#a78bfa' },
          { v: d.learn, col: '#34d399' },
          { v: d.other, col: '#fbbf24' }
        ];
        let curY = baseY;
        let segSvg = '';
        for (const s of segs) {
          if (!s.v) continue;
          const h = Math.max(2, (s.v / maxVal) * plotH);
          curY -= h;
          segSvg += '<rect x="' + bx.toFixed(1) + '" y="' + curY.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + s.col + '" />';
        }
        const errDot = d.errors > 0
          ? '<circle cx="' + (bx + barW / 2).toFixed(1) + '" cy="' + Math.max(8, curY - 6).toFixed(1) + '" r="3" fill="#ef4444" />'
          : '';
        const lbl = d.day.slice(5);
        const showLbl = i === 0 || i === trend.length - 1 || i % 2 === 0;
        bars += '<g class="chart-bar-group" data-action="filter-day-events" data-day="' + esc(d.day) + '">' +
          '<title>' + esc(d.day) + '：共 ' + d.total + ' 条（Antigravity ' + d.antigravity + ' / dsh ' + d.dsh + ' / learn ' + d.learn + ' / 报错 ' + d.errors + '）— 点击直达神圣时间线</title>' +
          '<rect class="bar-hover-bg" x="' + gx.toFixed(1) + '" y="' + padT + '" width="' + stepX.toFixed(1) + '" height="' + plotH + '" fill="transparent" rx="4" />' +
          segSvg + errDot +
          (showLbl ? '<text x="' + (bx + barW / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#71717a" font-size="10">' + esc(lbl) + '</text>' : '') +
        '</g>';
      });

      box.innerHTML = '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' + gridLines + bars + '</svg>';
    }

    async function issuePairCode(ttlSeconds = 600, targetElId = 'pairResultCard') {
      const { ok, data } = await api('/api/admin/pair-code', {
        method: 'POST',
        body: JSON.stringify({ ttlSeconds })
      });
      if (!ok) return showToast('签发配对码失败: ' + (data.error || ''), 'err');
      const card = document.getElementById(targetElId);
      if (card) {
        card.classList.remove('hidden');
        card.innerHTML =
          '<div class="callout ok" style="margin-top:0">' +
            '<div class="between">' +
              '<strong class="inline-flex">' + ico('key', 'sm') + '<span>一次性配对码（仅本次展示，过期时间 ' + esc(formatShortTime(data.expiresAt)) + '）</span></strong>' +
              '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="' + esc(targetElId) + '">收起</button>' +
            '</div>' +
            '<pre id="' + esc(targetElId) + '_code" style="font-size:15px;font-weight:700;color:#6ee7b7">' + esc(data.pairingCode) + '</pre>' +
            '<div class="row" style="margin-top:8px">' +
              '<button type="button" class="btn ok sm" data-action="copy-el-text" data-target="' + esc(targetElId) + '_code">' + ico('copy', 'sm') + '<span>复制配对码</span></button>' +
              '<span class="muted">从机配对命令：<code>memd pair --master ' + esc(location.origin) + ' --code ' + esc(data.pairingCode) + '</code></span>' +
            '</div>' +
          '</div>';
      }
      showToast('已生成一次性配对码', 'ok');
      if (currentTab === 'settings') loadKeysOverview();
    }

    async function probeNode(machineId) {
      const { ok, data } = await api('/api/admin/nodes/' + encodeURIComponent(machineId) + '/probe', { method: 'POST', body: '{}' });
      showToast(ok ? ('探活 ' + machineId + '：' + (data.reachable ? '在线可达' : '不可达 (' + (data.error || '超时') + ')')) : ('探活失败: ' + (data.error || '')), ok && data.reachable ? 'ok' : 'err');
      refreshOverview();
    }

    async function revokeNode(machineId) {
      if (!confirm('确认吊销设备 ' + machineId + ' 的凭证吗？吊销后该设备将立即无法读写主机。')) return;
      const { ok, data } = await api('/api/admin/nodes/' + encodeURIComponent(machineId) + '/revoke', { method: 'POST', body: '{}' });
      showToast(ok ? '已吊销设备 ' + machineId : ('吊销失败: ' + (data.error || '')), ok ? 'ok' : 'err');
      refreshOverview();
      if (currentTab === 'settings') loadKeysOverview();
    }

    async function triggerBackup() {
      const { ok, data } = await api('/api/admin/backup', { method: 'POST', body: '{}' });
      showToast(ok ? 'SQLite 热备份成功: ' + data.backupFile : '备份失败', ok ? 'ok' : 'err');
    }
`;
