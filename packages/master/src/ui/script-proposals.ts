export const UI_SCRIPT_PROPOSALS = `
    /* ==================== View 3: Sleep Control & Proposal Review Workbench ==================== */
    function openSleepModal() {
      const modal = document.getElementById('sleepModal');
      modal.classList.remove('hidden');
      document.getElementById('sleepModalReport').classList.add('hidden');
      updateSleepModalSubtitle(
        overviewCache?.teacherProvider || '规则降级模式',
        overviewCache?.publishAutoMode || overviewCache?.sleepState?.publishAutoMode || 'tiered',
        overviewCache?.sleepState?.enabled
      );
      populateSleepDaySelects(overviewCache?.days || []);
      loadSleepStatus();
    }

    function closeSleepModal() {
      document.getElementById('sleepModal').classList.add('hidden');
    }

    async function loadSleepStatus() {
      const { ok, data } = await api('/api/admin/sleep/status');
      if (!ok) return;
      updateSleepRunningUI(data.running);
      if (data.publishAutoMode) applyPublishModeBadges(data.publishAutoMode);
      const hint = document.getElementById('sleepScheduleHint');
      if (hint) {
        hint.textContent =
          (data.cronHour >= 0 ? '每日定时 ' + String(data.cronHour).padStart(2, '0') + ':00' : '自动定时已关闭') +
          ' · Teacher: ' + (data.teacherProvider || '规则降级模式');
      }
      updateSleepModalSubtitle(data.teacherProvider, data.publishAutoMode || 'tiered', data.enabled);

      const histBox = document.getElementById('sleepHistoryBox');
      if (!histBox) return;
      const hist = data.history || [];
      if (hist.length === 0) {
        histBox.innerHTML = '<div class="muted">暂无历史睡眠整理记录。</div>';
        return;
      }
      histBox.innerHTML =
        '<details open><summary class="muted" style="cursor:pointer;user-select:none">最近睡眠整理运行记录（共 ' + hist.length + ' 次）</summary>' +
        '<div style="overflow:auto;margin-top:8px"><table class="data-table">' +
          '<thead><tr><th>完成时间</th><th>触发</th><th>目标日</th><th>状态</th><th>扫描→命中→提案</th><th>自动发布 / 策略</th></tr></thead><tbody>' +
          hist.slice(0, 8).map(h => {
            const stCls = h.status === 'completed' ? 'ok' : h.status === 'error' ? 'danger' : 'warn';
            const autoInfo = h.autoPublishedCount > 0
              ? '<span class="badge ok">+' + h.autoPublishedCount + (h.autoPublishedRevision ? ' · ' + esc(h.autoPublishedRevision) : '') + '</span>'
              : '<span class="muted">待审 ' + (h.pendingReviewCount ?? h.proposalsCreatedCount ?? 0) + '</span>';
            return '<tr>' +
              '<td class="muted">' + esc(formatShortTime(h.finishedAt)) + '</td>' +
              '<td><span class="badge">' + (h.triggerSource === 'manual' ? '手动' : '定时') + '</span></td>' +
              '<td class="mono">' + esc(h.day) + '</td>' +
              '<td><span class="badge ' + stCls + '">' + esc(h.status) + '</span></td>' +
              '<td class="mono">' + (h.totalEvents ?? 0) + ' → ' + (h.triagedHighValueCount ?? 0) + ' → <b>' + (h.proposalsCreatedCount ?? 0) + '</b></td>' +
              '<td>' + autoInfo + ' <span class="muted">(' + esc(h.publishAutoMode || 'tiered') + ')</span></td>' +
            '</tr>';
          }).join('') +
        '</tbody></table></div></details>';
    }

    function renderSleepReportHtml(data, opts) {
      const status = data?.status || 'completed';
      const created = Array.isArray(data?.proposalsCreated) ? data.proposalsCreated.length : (data?.proposalsCreatedCount ?? 0);
      const autoCount = Number(data?.autoPublishedCount ?? 0);
      const pendingCount = Number(data?.pendingReviewCount ?? Math.max(0, created - autoCount));
      const calloutCls = status === 'completed' ? 'ok' : (status === 'already_running' || status === 'deferred_busy' ? 'warn' : 'danger');
      const reasons = (data?.autoPublishRejectedReasons || []).concat(data?.teacherErrors || []);

      return '<div class="callout ' + calloutCls + '" style="margin-top:0">' +
        '<div class="between">' +
          '<strong class="inline-flex">' + ico(status === 'completed' ? 'check' : 'alert', 'sm') +
            '<span>睡眠整理报告（' + esc(data?.day || opts?.day || localToday()) + ' · ' + esc(status) + '）</span></strong>' +
          '<div class="row">' +
            (pendingCount > 0 ? '<button type="button" class="btn sm" data-action="jump-proposals-from-modal">前往审核 (' + pendingCount + ')</button>' : '') +
            (autoCount > 0 ? '<button type="button" class="btn ok sm" data-action="jump-published-from-modal">查看已发布 ' + esc(data?.autoPublishedRevision || '') + '</button>' : '') +
            (status === 'completed' && created === 0 ? '<button type="button" class="btn ghost sm" data-action="rerun-sleep-reprocess" data-day="' + esc(data?.day || opts?.day || localToday()) + '">强制重跑</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="muted" style="margin-top:6px">扫描事件 <b>' + (data?.totalEvents ?? 0) + '</b> 条 · 跳过隐私 ' + (data?.skippedLocalOnlyCount ?? 0) + ' / 已蒸馏 ' + (data?.skippedAlreadyDistilledCount ?? 0) +
          ' · 高价值命中 <b>' + (data?.triagedHighValueCount ?? 0) + '</b> · 新增提案 <b>' + created + '</b>' +
          (autoCount > 0 ? ' · 自动发布 <b>' + autoCount + '</b> (' + esc(data?.autoPublishedRevision || '') + ')' : '') + '</div>' +
        (reasons.length ? '<div style="margin-top:6px;color:#fcd34d;font-size:11.5px">' + reasons.map(r => '<div>· ' + esc(r) + '</div>').join('') + '</div>' : '') +
      '</div>';
    }

    async function runSleep(opts, targetReportIds) {
      updateSleepRunningUI(true);
      renderSleepLiveProgress({ stage: 'backup', day: opts.day || localToday(), message: '正在向 Master 发起睡眠整理任务...', percent: 5 });
      try {
        const { ok, data } = await api('/api/admin/sleep/run', {
          method: 'POST',
          body: JSON.stringify(opts)
        });
        if (!ok) {
          showToast('睡眠整理启动失败: ' + (data.error || ''), 'err');
          renderSleepLiveProgress({ stage: 'error', day: opts.day || localToday(), message: data.error || '执行失败', percent: 100 });
          return;
        }
        const reportHtml = renderSleepReportHtml(data, opts);
        for (const id of (targetReportIds || [])) {
          const el = document.getElementById(id);
          if (el) { el.classList.remove('hidden'); el.innerHTML = reportHtml; }
        }
        showToast(data.status === 'already_running' ? '睡眠整理已在运行中' : '睡眠整理已完成', data.status === 'completed' ? 'ok' : '');
        refreshOverview();
        loadSleepStatus();
        if (currentTab === 'proposals') loadProposals();
        if (currentTab === 'published' && data.autoPublishedRevision) loadPublished(true);
      } catch (e) {
        showToast('睡眠整理失败: ' + e.message, 'err');
      } finally {
        updateSleepRunningUI(false);
      }
    }

    function updateBatchBarUI() {
      const bar = document.getElementById('proposalBatchBar');
      const cntEl = document.getElementById('batchSelectedCount');
      const allBox = document.getElementById('propSelectAllBox');
      if (!bar || !cntEl) return;
      const validIds = new Set(proposalsCache.map(p => p.proposalId));
      for (const id of [...selectedProposalIds]) {
        if (!validIds.has(id)) selectedProposalIds.delete(id);
      }
      const n = selectedProposalIds.size;
      cntEl.textContent = String(n);
      bar.classList.toggle('hidden', n === 0);
      if (allBox) {
        allBox.checked = proposalsCache.length > 0 && n === proposalsCache.length;
      }
    }

    function renderProposalDiffHtml(p, currentEditedText) {
      if (p.operation === 'delete') {
        const diff = computeClientLineDiff(p.existingContent || '', '');
        return '<div class="callout danger" style="margin:0 0 8px">删除操作：将移除现有已发布文件 <code>' + esc(p.targetPath) + '</code>（-' + diff.deletions + ' 行）</div>' +
          renderDiffLinesHtml(diff.lines);
      }
      if (p.existingContent === null || p.existingContent === undefined) {
        const diff = computeClientLineDiff('', currentEditedText);
        return '<div class="callout ok" style="margin:0 0 8px">新建文件：当前已发布快照中尚无 <code>' + esc(p.targetPath) + '</code>（+' + diff.additions + ' 行）</div>' +
          renderDiffLinesHtml(diff.lines);
      }
      const nextContent = p.targetPath.startsWith('timeline/')
        ? (p.existingContent.includes(currentEditedText.trim()) ? p.existingContent : p.existingContent.trimEnd() + '\\n' + currentEditedText.trim() + '\\n')
        : currentEditedText;
      const diff = computeClientLineDiff(p.existingContent, nextContent);
      return '<div class="row" style="margin-bottom:8px;gap:8px">' +
        '<span class="badge ok">+' + diff.additions + ' 新增行</span>' +
        '<span class="badge danger">-' + diff.deletions + ' 删除行</span>' +
        '<span class="muted">对比目标：当前已发布版本中的 <code>' + esc(p.targetPath) + '</code></span>' +
      '</div>' + renderDiffLinesHtml(diff.lines);
    }

    function setProposalCardViewMode(proposalId, mode) {
      proposalCardMode[proposalId] = mode;
      const editPane = document.getElementById('prop_edit_pane_' + proposalId);
      const diffPane = document.getElementById('prop_diff_pane_' + proposalId);
      const btnEdit = document.getElementById('prop_mode_edit_' + proposalId);
      const btnDiff = document.getElementById('prop_mode_diff_' + proposalId);
      if (!editPane || !diffPane) return;
      const isDiff = mode === 'diff';
      editPane.classList.toggle('hidden', isDiff);
      diffPane.classList.toggle('hidden', !isDiff);
      btnEdit?.classList.toggle('active', !isDiff);
      btnDiff?.classList.toggle('active', isDiff);
      if (isDiff) {
        const prop = proposalsCache.find(x => x.proposalId === proposalId);
        const curText = document.getElementById('prop_edit_' + proposalId)?.value ?? prop?.content ?? '';
        if (prop) diffPane.innerHTML = renderProposalDiffHtml(prop, curText);
      }
    }

    async function loadProposals() {
      const st = document.getElementById('proposalStatusFilter')?.value ?? '';
      const qs = st ? '?status=' + encodeURIComponent(st) : '';
      const { ok, data } = await api('/api/admin/proposals' + qs);
      if (!ok) return;
      if (data.publishAutoMode) applyPublishModeBadges(data.publishAutoMode);
      const list = data.proposals || [];
      proposalsCache = list;
      document.getElementById('proposalsStatsStrip').textContent = '当前视图 ' + list.length + ' 条提案';

      const html = list.map(p => {
        const isChecked = selectedProposalIds.has(p.proposalId);
        const isDiffMode = proposalCardMode[p.proposalId] === 'diff';
        const hasExisting = p.existingContent !== null && p.existingContent !== undefined;
        const evChips = (p.evidenceRefs || []).map(r =>
          '<span class="row" style="gap:4px">' +
            '<button type="button" class="badge clickable" data-action="inspect-evidence" data-machine-id="' + esc(r.machineId) + '" data-session-id="' + esc(r.sessionId) + '" data-event-id="' + esc(r.eventId) + '" title="展开原始事件明细">' +
              ico('search', 'sm') + esc(r.machineId + '/' + r.sessionId + '/' + r.eventId) +
            '</button>' +
            '<button type="button" class="badge info clickable" data-action="jump-timeline-node" data-machine-id="' + esc(r.machineId) + '" data-session-id="' + esc(r.sessionId) + '" data-event-id="' + esc(r.eventId) + '" title="在神圣时间线定位此源节点">' +
              ico('git-branch', 'sm') + '<span>定位分支</span>' +
            '</button>' +
          '</span>'
        ).join(' ');
        const tagChips = (p.featureTags || []).map(t => '<span class="badge">#' + esc(t) + '</span>').join(' ');
        return '<div class="card">' +
          '<div class="between" style="margin-bottom:8px">' +
            '<div class="row" style="gap:7px">' +
              '<input type="checkbox" class="prop-select-cb" data-prop-select="' + esc(p.proposalId) + '"' + (isChecked ? ' checked' : '') + ' aria-label="选中提案" />' +
              '<span class="badge ' + esc(p.kind) + '">' + esc(p.kind) + '</span>' +
              '<span class="badge ' + esc(p.status) + '">' + esc(p.status) + '</span>' +
              (p.operation === 'delete' ? '<span class="badge danger">DELETE</span>' : (hasExisting ? '<span class="badge warn">更新旧版</span>' : '<span class="badge ok">新增文件</span>')) +
              '<strong style="font-size:14.5px">' + esc(p.title) + '</strong>' +
            '</div>' +
            '<div class="row" style="gap:8px">' +
              '<code class="muted">' + esc(p.targetPath) + '</code>' +
              '<div class="seg-bar">' +
                '<button type="button" id="prop_mode_edit_' + esc(p.proposalId) + '" class="seg-btn' + (isDiffMode ? '' : ' active') + '" data-action="set-prop-view" data-proposal-id="' + esc(p.proposalId) + '" data-mode="edit">编辑与预览</button>' +
                '<button type="button" id="prop_mode_diff_' + esc(p.proposalId) + '" class="seg-btn' + (isDiffMode ? ' active' : '') + '" data-action="set-prop-view" data-proposal-id="' + esc(p.proposalId) + '" data-mode="diff">' + ico('diff', 'sm') + '<span>对比旧版 Diff</span></button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="between" style="margin-bottom:8px">' +
            '<div class="row" style="gap:6px"><span class="muted">C14 溯源证据：</span>' + evChips + '</div>' +
            '<div class="row" style="gap:5px">' + tagChips + '<span class="muted">置信度 ' + Math.round((p.confidence || 0) * 100) + '%</span></div>' +
          '</div>' +
          '<p class="muted" style="margin:0 0 8px">' + esc(p.summary) + '</p>' +
          (p.reviewNote ? '<div class="callout warn" style="margin:0 0 10px">审核 / 门控备注：' + esc(p.reviewNote) + '</div>' : '') +
          '<div id="prop_edit_pane_' + esc(p.proposalId) + '" class="split-half' + (isDiffMode ? ' hidden' : '') + '">' +
            '<div>' +
              '<div class="muted" style="margin-bottom:4px;font-weight:600">Markdown 源码编辑</div>' +
              '<textarea id="prop_edit_' + esc(p.proposalId) + '" data-proposal-preview="prop_prev_' + esc(p.proposalId) + '">' + esc(p.content) + '</textarea>' +
            '</div>' +
            '<div>' +
              '<div class="muted" style="margin-bottom:4px;font-weight:600">实时渲染预览（安全脱敏）</div>' +
              '<div class="md-preview" id="prop_prev_' + esc(p.proposalId) + '">' + renderMarkdownSafe(p.content) + '</div>' +
            '</div>' +
          '</div>' +
          '<div id="prop_diff_pane_' + esc(p.proposalId) + '" class="' + (isDiffMode ? '' : 'hidden') + '">' +
            (isDiffMode ? renderProposalDiffHtml(p, p.content) : '') +
          '</div>' +
          '<div class="row" style="margin-top:10px">' +
            '<input id="prop_note_' + esc(p.proposalId) + '" placeholder="审核备注（可选，记录批准/修订/拒绝原因）" value="' + esc(p.reviewNote || '') + '" style="flex:1;min-width:220px" />' +
            '<button type="button" class="btn ok sm" data-action="review-proposal" data-decision="approved" data-proposal-id="' + esc(p.proposalId) + '">' + ico('check', 'sm') + '<span>通过</span></button>' +
            '<button type="button" class="btn secondary sm" data-action="review-proposal" data-decision="edited" data-proposal-id="' + esc(p.proposalId) + '">' + ico('edit', 'sm') + '<span>保存修改并通过</span></button>' +
            '<button type="button" class="btn danger sm" data-action="review-proposal" data-decision="rejected" data-proposal-id="' + esc(p.proposalId) + '">' + ico('x', 'sm') + '<span>拒绝</span></button>' +
          '</div>' +
        '</div>';
      }).join('');

      document.getElementById('proposalsList').innerHTML = html ||
        '<div class="card muted">当前筛选条件下暂无提案。您可以点击上方「立即执行睡眠整理」或切换状态筛选查看已审核提案。</div>';
      updateBatchBarUI();
    }

    async function inspectEvidence(m, s, e) {
      const box = document.getElementById('evidenceInspectDrawer');
      box.classList.remove('hidden');
      box.innerHTML = '<div class="muted">正在加载 C14 原始证据 ' + esc(m + '/' + s + '/' + e) + ' ...</div>';
      const { ok, data } = await api('/api/admin/raw/' + encodeURIComponent(m) + '/' + encodeURIComponent(s) + '/' + encodeURIComponent(e));
      if (!ok) {
        box.innerHTML = '<div class="callout danger" style="margin-top:0">未找到原始证据事件：' + esc(data.error || 'Not Found') + '</div>';
        return;
      }
      box.innerHTML =
        '<div class="card-header">' +
          '<strong class="inline-flex">' + ico('search', 'sm') + '<span>C14 原始证据核验</span></strong>' +
          '<div class="row">' +
            '<button type="button" class="btn secondary sm" data-action="jump-timeline-node" data-machine-id="' + esc(m) + '" data-session-id="' + esc(s) + '" data-event-id="' + esc(e) + '">' + ico('git-branch', 'sm') + '<span>在神圣时间线定位</span></button>' +
            '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="evidenceInspectDrawer">关闭</button>' +
          '</div>' +
        '</div>' +
        renderEventCardHtml(data);
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    async function reviewProposal(id, decision) {
      const content = document.getElementById('prop_edit_' + id)?.value;
      const reviewNote = document.getElementById('prop_note_' + id)?.value?.trim() || undefined;
      const body = decision === 'edited' ? { decision, content, reviewNote } : { decision, reviewNote };
      const { ok, data } = await api('/api/admin/proposals/' + encodeURIComponent(id) + '/review', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (!ok) return showToast('审核更新失败: ' + (data.error || ''), 'err');
      selectedProposalIds.delete(id);
      showToast('提案状态已更新为：' + decision, 'ok');
      loadProposals();
      refreshOverview();
    }

    async function batchReviewProposals(decision, publishAfter) {
      const ids = [...selectedProposalIds];
      if (ids.length === 0) return showToast('请先勾选至少 1 条提案', 'err');
      const label = decision === 'rejected' ? '批量拒绝' : (publishAfter ? '批量通过并四道门控发布' : '批量通过');
      if (!confirm('确认对已选中的 ' + ids.length + ' 条提案执行「' + label + '」吗？')) return;
      const reviewNote = document.getElementById('batchReviewNote')?.value?.trim() || undefined;
      const { ok, data } = await api('/api/admin/proposals/batch-review', {
        method: 'POST',
        body: JSON.stringify({ proposalIds: ids, decision, reviewNote, publishAfter })
      });
      if (!ok) return showToast('批量审核失败: ' + (data.error || ''), 'err');
      selectedProposalIds.clear();
      if (data.publishResult) {
        renderPublishReportCard(Boolean(data.publishResult.ok), data.publishResult);
      }
      showToast(
        label + '完成（更新 ' + (data.updatedIds?.length || 0) + ' 条' +
        (data.publishResult?.ok ? ' · 已签发 ' + data.publishResult.revision : '') + '）',
        data.publishResult && !data.publishResult.ok ? 'err' : 'ok'
      );
      loadProposals();
      refreshOverview();
    }

    function renderPublishReportCard(ok, data) {
      const card = document.getElementById('publishReportCard');
      if (!card) return;
      card.classList.remove('hidden');
      const overrideBtn = (!ok && data.trippedBlastRadius)
        ? '<div class="row" style="margin-top:10px"><button type="button" class="btn danger" data-action="publish-force-override">' + ico('alert', 'sm') + '<span>确认强制覆盖发布 (forceOverride)</span></button></div>'
        : '';
      const reasonsHtml = (data.rejectedReasons && data.rejectedReasons.length)
        ? '<ul style="margin:8px 0 0;padding-left:20px">' + data.rejectedReasons.map(r => '<li>' + esc(r) + '</li>').join('') + '</ul>'
        : '';
      card.innerHTML =
        '<div class="callout ' + (ok ? 'ok' : 'danger') + '" style="margin-top:0">' +
          '<div class="between"><strong class="inline-flex">' + ico('shield', 'sm') + '<span>四道门控发布结果：' + (ok ? '成功签发版本 ' + esc(data.revision) : '发布未通过 / 被防污染门控拦截') + '</span></strong>' +
          '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="publishReportCard">收起</button></div>' +
          (ok && data.manifest ? '<div class="muted" style="margin-top:6px">包含 ' + Object.keys(data.manifest.files || {}).length + ' 份 SHA-256 校验文件，各从机将在下一次心跳自动热同步。</div>' : '') +
          reasonsHtml +
          overrideBtn +
        '</div>';
    }

    async function publishApproved(forceOverride = false) {
      if (forceOverride && !confirm('确认绕过 20% 爆炸半径门控强制发布吗？仅在确认本次批量修改/重组无误时使用。')) return;
      const { ok, data } = await api('/api/admin/publish', {
        method: 'POST',
        body: JSON.stringify(forceOverride ? { forceOverride: true } : {})
      });
      renderPublishReportCard(ok, data);
      showToast(ok ? '已成功发布只读快照 ' + data.revision : '发布被门控拦截，请查看报告', ok ? 'ok' : 'err');
      refreshOverview();
      loadProposals();
    }
`;
