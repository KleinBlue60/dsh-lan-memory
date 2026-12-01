export const UI_SCRIPT_SETTINGS = `
    /* ==================== View 5: Unified Keys & System Settings ==================== */
    async function loadKeysOverview() {
      const { ok, data } = await api('/api/admin/keys/overview');
      if (!ok) return showToast('加载密钥库失败: ' + (data.error || ''), 'err');
      keysCache = data;
      renderKeysView(data);
    }

    function renderKeysView(data) {
      const profiles = data.teacherProfiles || [];
      const activeProf = profiles.find(p => p.isActive);
      const statusBar = document.getElementById('teacherActiveStatusBar');
      if (activeProf && (activeProf.canRun || activeProf.hasApiKey)) {
        statusBar.className = 'callout ok';
        const keyDesc = activeProf.hasApiKey
          ? '密钥 <code>' + esc(activeProf.apiKeyMasked) + '</code>'
          : '认证 <code>本地直连（无需密钥）</code>';
        statusBar.innerHTML = '<strong>当前生效 Teacher 配置：</strong>' + esc(activeProf.name) +
          ' · 模型 <code>' + esc(activeProf.model) + '</code> · ' + keyDesc +
          ' · 端点 <code>' + esc(activeProf.baseUrl) + '</code>';
      } else {
        statusBar.className = 'callout warn';
        statusBar.innerHTML = '<strong>当前运行于本地规则降级模式</strong>（未启用带有效密钥或本地直连的 Teacher 配置；可随时在下方新增或激活任意配置热生效）。';
      }

      document.getElementById('teacherProfilesList').innerHTML = profiles.length
        ? profiles.map(p => {
            const testBadge = p.lastTestedAt
              ? '<span class="badge ' + (p.lastTestOk ? 'ok' : 'danger') + '" title="' + esc(p.lastTestMessage || '') + '">' + ico(p.lastTestOk ? 'check' : 'x', 'sm') + esc(p.lastTestMessage || (p.lastTestOk ? '连通正常' : '失败')) + '</span>'
              : '<span class="badge">尚未测试</span>';
            const keyInfoHtml = p.hasApiKey
              ? '<code>' + esc(p.apiKeyMasked) + '</code> (fp:' + esc(p.keyFingerprint) + ')'
              : (p.provider === 'local'
                  ? '<span style="color:#6ee7b7">本地免密钥直连</span>'
                  : '<span style="color:#fca5a5">未配置密钥</span>');
            return '<div class="key-card' + (p.isActive ? ' active-profile' : '') + '">' +
              '<div class="between" style="margin-bottom:8px">' +
                '<div class="row" style="gap:7px">' +
                  '<strong style="font-size:14px">' + esc(p.name) + '</strong>' +
                  '<span class="badge info">' + esc(p.provider || 'custom') + '</span>' +
                  (p.isActive ? '<span class="badge ok"><span class="legend-dot" style="background:var(--ok)"></span>当前启用</span>' : '') +
                  testBadge +
                '</div>' +
                '<div class="row">' +
                  (p.isActive ? '' : '<button type="button" class="btn ok sm" data-action="activate-teacher" data-profile-id="' + esc(p.id) + '">设为启用</button>') +
                  '<button type="button" class="btn purple sm" data-action="test-teacher-profile" data-profile-id="' + esc(p.id) + '">' + ico('zap', 'sm') + '<span>测试连通</span></button>' +
                  '<button type="button" class="btn ghost sm" data-action="edit-teacher-profile" data-profile-id="' + esc(p.id) + '">编辑</button>' +
                  '<button type="button" class="btn danger sm" data-action="delete-teacher-profile" data-profile-id="' + esc(p.id) + '">删除</button>' +
                '</div>' +
              '</div>' +
              '<div class="row muted" style="gap:14px">' +
                '<span>模型：<code>' + esc(p.model) + '</code></span>' +
                '<span>端点：<code>' + esc(p.baseUrl) + '</code></span>' +
                '<span>密钥：' + keyInfoHtml + '</span>' +
                (p.inputUsdPerMillion !== undefined ? '<span>单价：$' + p.inputUsdPerMillion + '/$' + (p.outputUsdPerMillion ?? '-') + ' per 1M</span>' : '') +
              '</div>' +
            '</div>';
          }).join('')
        : '<div class="callout" style="margin-top:0">暂无已保存的 Teacher API 密钥配置。点击右上角「新增 Teacher 密钥」即可添加 DeepSeek / OpenAI / Gemini 或本地模型端点。</div>';

      const devices = data.devices || [];
      document.getElementById('keysDevicesTable').innerHTML = devices.length
        ? '<table class="data-table"><thead><tr><th>设备 ID (machineId)</th><th>角色</th><th>状态</th><th>Token 指纹 (SHA-256)</th><th>配对 / 吊销时间</th><th>操作</th></tr></thead><tbody>' +
          devices.map(d =>
            '<tr>' +
              '<td class="mono"><strong>' + esc(d.machineId) + '</strong></td>' +
              '<td>' + esc(d.role) + '</td>' +
              '<td><span class="badge ' + esc(d.status) + '">' + esc(d.status) + '</span>' + (d.revoked ? ' <span class="badge danger">已吊销</span>' : '') + '</td>' +
              '<td class="mono muted">' + esc(d.tokenFingerprint || '-') + '...</td>' +
              '<td class="muted">' + esc(formatShortTime(d.revoked ? d.revokedAt : d.createdAt)) + '</td>' +
              '<td><div class="row">' +
                '<button type="button" class="btn warn sm" data-action="rotate-device-token" data-machine-id="' + esc(d.machineId) + '">' + ico('refresh', 'sm') + '<span>轮换 Token</span></button>' +
                (d.revoked
                  ? '<button type="button" class="btn danger sm" data-action="delete-device" data-machine-id="' + esc(d.machineId) + '">' + ico('trash', 'sm') + '<span>删除记录</span></button>'
                  : '<button type="button" class="btn danger sm" data-action="revoke-node" data-machine-id="' + esc(d.machineId) + '">吊销</button>') +
              '</div></td>' +
            '</tr>'
          ).join('') +
          '</tbody></table>'
        : '<div class="muted">暂无已配对 Worker 设备</div>';

      const codes = data.pairingCodes || [];
      document.getElementById('pairingCodesCount').textContent = String(codes.length);
      const codeStatusLabel = (st) => st === 'active' ? '可用' : st === 'used' ? '已使用' : st === 'revoked' ? '已作废' : '已过期';
      document.getElementById('keysPairingCodesTable').innerHTML = codes.length
        ? '<table class="data-table"><thead><tr><th>配对码指纹</th><th>状态</th><th>签发时间</th><th>过期时间</th><th>操作</th></tr></thead><tbody>' +
          codes.map(c =>
            '<tr>' +
              '<td class="mono">' + esc(c.codeFingerprint) + '...</td>' +
              '<td><span class="badge ' + esc(c.status) + '">' + codeStatusLabel(c.status) + '</span></td>' +
              '<td class="muted">' + esc(formatShortTime(c.createdAt)) + '</td>' +
              '<td class="muted">' + esc(formatShortTime(c.expiresAt)) + '</td>' +
              '<td>' + (c.status === 'active'
                ? '<button type="button" class="btn danger sm" data-action="revoke-pair-code" data-fingerprint="' + esc(c.codeFingerprint) + '">立即作废</button>'
                : '<span class="muted">-</span>') + '</td>' +
            '</tr>'
          ).join('') +
          '</tbody></table>'
        : '<div class="muted">暂无配对码记录</div>';

      const adm = data.adminTokenMeta || {};
      const srcBadge = document.getElementById('adminTokenSourceBadge');
      srcBadge.className = 'badge ' + (adm.source === 'persisted' ? 'warn' : 'ok');
      srcBadge.textContent = adm.source === 'persisted' ? '已通过 Web 持久化轮换' : '来自容器 .env 环境变量';
      document.getElementById('adminTokenMetaBox').innerHTML =
        '<div class="row" style="gap:16px">' +
          '<span>脱敏预览：<code>' + esc(adm.masked || '****') + '</code></span>' +
          '<span>SHA-256 指纹：<code>' + esc(adm.fingerprint || '-') + '...</code></span>' +
          (adm.updatedAt ? '<span>上次轮换：' + esc(formatShortTime(adm.updatedAt)) + '</span>' : '<span>使用部署初始环境变量令牌</span>') +
        '</div>';
      document.getElementById('resetAdminEnvBtn').classList.toggle('hidden', adm.source !== 'persisted');
    }

    function updateTeacherKeyHint(profile) {
      const provider = document.getElementById('tfProvider').value;
      const hintEl = document.getElementById('tfKeyHint');
      if (!hintEl) return;
      if (profile?.hasApiKey) hintEl.textContent = '（当前已保存 ' + profile.apiKeyMasked + '，留空保持不变）';
      else if (provider === 'local') hintEl.textContent = '（本地 Ollama / vLLM 可选，留空即可直连）';
      else hintEl.textContent = '（必填）';
    }

    function openTeacherForm(profile) {
      const card = document.getElementById('teacherFormCard');
      card.classList.remove('hidden');
      document.getElementById('teacherFormTitle').textContent = profile ? ('编辑 Teacher 配置：' + profile.name) : '新增 Teacher API 密钥配置';
      document.getElementById('tfProfileId').value = profile?.id || '';
      document.getElementById('tfName').value = profile?.name || '';
      document.getElementById('tfProvider').value = profile?.provider || 'openai';
      document.getElementById('tfBaseUrl').value = profile?.baseUrl || '';
      document.getElementById('tfModel').value = profile?.model || '';
      const keyInp = document.getElementById('tfApiKey');
      keyInp.value = ''; keyInp.type = 'password';
      const visBtn = document.querySelector('[data-action="toggle-input-vis"][data-target="tfApiKey"]');
      if (visBtn) visBtn.textContent = '显示';
      updateTeacherKeyHint(profile);
      document.getElementById('tfInputRate').value = profile?.inputUsdPerMillion ?? '';
      document.getElementById('tfOutputRate').value = profile?.outputUsdPerMillion ?? '';
      document.getElementById('tfActivate').checked = profile ? Boolean(profile.isActive) : true;
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    async function saveTeacherProfile() {
      const id = document.getElementById('tfProfileId').value.trim();
      const payload = {
        id: id || undefined,
        name: document.getElementById('tfName').value.trim(),
        provider: document.getElementById('tfProvider').value,
        baseUrl: document.getElementById('tfBaseUrl').value.trim(),
        model: document.getElementById('tfModel').value.trim(),
        activate: document.getElementById('tfActivate').checked
      };
      const apiKey = document.getElementById('tfApiKey').value.trim();
      if (apiKey) payload.apiKey = apiKey;
      const inRate = document.getElementById('tfInputRate').value.trim();
      const outRate = document.getElementById('tfOutputRate').value.trim();
      if (inRate !== '') payload.inputUsdPerMillion = Number(inRate);
      else if (id) payload.inputUsdPerMillion = null;
      if (outRate !== '') payload.outputUsdPerMillion = Number(outRate);
      else if (id) payload.outputUsdPerMillion = null;

      const { ok, data } = await api('/api/admin/keys/teacher', { method: 'POST', body: JSON.stringify(payload) });
      if (!ok) return showToast('保存失败: ' + (data.error || ''), 'err');
      showToast('Teacher 密钥配置已保存并热生效', 'ok');
      document.getElementById('teacherFormCard').classList.add('hidden');
      loadKeysOverview();
      loadSettings();
      refreshOverview();
    }

    async function testTeacher(payload) {
      const box = document.getElementById('teacherTestResultBanner');
      box.classList.remove('hidden');
      box.innerHTML = '<div class="callout info inline-flex" style="margin-top:0;display:flex">' + ico('loader', 'sm spin') + '<span>正在发起实时连通性测试（最长超时 12 秒）...</span></div>';
      const { ok, data } = await api('/api/admin/keys/teacher/test', { method: 'POST', body: JSON.stringify(payload) });
      if (!ok) {
        box.innerHTML = '<div class="callout danger" style="margin-top:0">测试请求无效：' + esc(data.error || '未知错误') + '</div>';
        return;
      }
      if (data.ok) {
        box.innerHTML = '<div class="callout ok inline-flex" style="margin-top:0;display:flex">' + ico('check', 'sm') + '<span>连通性测试成功 · 模型 <code>' + esc(data.model) + '</code> · 延迟 <b>' + data.latencyMs + 'ms</b> · 返回预览：<code>' + esc(data.replyPreview || 'OK') + '</code></span></div>';
        showToast('Teacher API 连通正常 (' + data.latencyMs + 'ms)', 'ok');
      } else {
        box.innerHTML = '<div class="callout danger inline-flex" style="margin-top:0;display:flex">' + ico('x', 'sm') + '<span>连通性测试失败 · 模型 <code>' + esc(data.model) + '</code> · 耗时 ' + data.latencyMs + 'ms · 原因：' + esc(data.error || '未知错误') + '</span></div>';
        showToast('Teacher API 连通失败', 'err');
      }
      loadKeysOverview();
    }

    async function activateTeacherProfile(id) {
      const { ok, data } = await api('/api/admin/keys/teacher/' + encodeURIComponent(id) + '/activate', { method: 'POST', body: '{}' });
      if (!ok) return showToast('切换失败: ' + (data.error || ''), 'err');
      showToast(id === 'none' ? '已切换为本地规则降级模式' : '已切换当前 Teacher 密钥并热生效', 'ok');
      loadKeysOverview();
      loadSettings();
      refreshOverview();
    }

    async function deleteTeacherProfile(id) {
      if (!confirm('确认删除此 Teacher 密钥配置吗？')) return;
      const { ok, data } = await api('/api/admin/keys/teacher/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!ok) return showToast('删除失败: ' + (data.error || ''), 'err');
      showToast('已删除 Teacher 密钥配置', 'ok');
      loadKeysOverview();
      loadSettings();
      refreshOverview();
    }

    async function rotateDeviceToken(machineId) {
      if (!confirm('确认轮换设备 ' + machineId + ' 的凭证吗？旧 Token 将立即失效，需在对应电脑更新 worker.json 并重启 memd。')) return;
      const { ok, data } = await api('/api/admin/nodes/' + encodeURIComponent(machineId) + '/rotate-token', { method: 'POST', body: '{}' });
      if (!ok) return showToast('轮换失败: ' + (data.error || ''), 'err');
      const box = document.getElementById('deviceRotateResultCard');
      box.classList.remove('hidden');
      box.innerHTML =
        '<div class="callout warn" style="margin-top:0">' +
          '<div class="between"><strong class="inline-flex">' + ico('refresh', 'sm') + '<span>设备 ' + esc(data.machineId) + ' 新 Token（仅此一次展示，请立即复制）</span></strong>' +
          '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="deviceRotateResultCard">收起</button></div>' +
          '<pre id="rotatedDeviceTokenPre">' + esc(data.token) + '</pre>' +
          '<div class="row" style="margin-top:8px">' +
            '<button type="button" class="btn ok sm" data-action="copy-el-text" data-target="rotatedDeviceTokenPre">' + ico('copy', 'sm') + '<span>复制新设备 Token</span></button>' +
            '<span class="muted">请替换该电脑 <code>worker.json</code> 中的 <code>deviceToken</code> 字段后重启 <code>memd</code>。</span>' +
          '</div>' +
        '</div>';
      showToast('已轮换设备 Token: ' + machineId, 'ok');
      loadKeysOverview();
      refreshOverview();
    }

    async function deleteRevokedDevice(machineId) {
      if (!confirm('确认彻底移除已吊销设备 ' + machineId + ' 的记录吗？（历史 raw/ 归档文件不受影响）')) return;
      const { ok, data } = await api('/api/admin/nodes/' + encodeURIComponent(machineId), { method: 'DELETE' });
      if (!ok) return showToast('删除失败: ' + (data.error || ''), 'err');
      showToast('已移除设备记录: ' + machineId, 'ok');
      loadKeysOverview();
      refreshOverview();
    }

    async function revokePairingCodes(fingerprint) {
      const { ok, data } = await api('/api/admin/keys/pairing-codes/revoke', {
        method: 'POST',
        body: JSON.stringify(fingerprint ? { codeFingerprint: fingerprint } : {})
      });
      if (!ok) return showToast('作废失败: ' + (data.error || ''), 'err');
      showToast('已作废 ' + (data.revokedCount || 0) + ' 个配对码', 'ok');
      loadKeysOverview();
    }

    async function rotateAdminToken(generateRandom) {
      const currentToken = document.getElementById('rotCurrentToken').value.trim();
      const newToken = document.getElementById('rotNewToken').value.trim();
      if (!currentToken) return showToast('请先输入当前 Admin Token 进行安全确认', 'err');
      if (!generateRandom && newToken.length < 16) return showToast('自定义新 Admin Token 至少需要 16 个字符', 'err');
      if (!confirm('确认轮换 Master Admin Token 吗？旧令牌将立即失效，当前浏览器会话将自动切换到新令牌。')) return;

      const { ok, data } = await api('/api/admin/keys/admin-token/rotate', {
        method: 'POST',
        body: JSON.stringify(generateRandom ? { currentToken, generateRandom: true } : { currentToken, newToken })
      });
      if (!ok) return showToast('轮换失败: ' + (data.error || ''), 'err');

      adminToken = data.newToken;
      localStorage.setItem(TOKEN_STORAGE_KEY, adminToken);
      connectAdminStream();
      document.getElementById('rotCurrentToken').value = '';
      document.getElementById('rotNewToken').value = '';

      const box = document.getElementById('adminTokenRotateResult');
      box.classList.remove('hidden');
      box.innerHTML =
        '<div class="callout ok" style="margin-top:0">' +
          '<div class="between"><strong class="inline-flex">' + ico('check', 'sm') + '<span>Admin Token 轮换成功（已自动更新当前浏览器登录态与 SSE 实时流，请务必保存下方新令牌）</span></strong>' +
          '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="adminTokenRotateResult">收起</button></div>' +
          '<pre id="newAdminTokenPre">' + esc(data.newToken) + '</pre>' +
          '<div class="row" style="margin-top:8px"><button type="button" class="btn ok sm" data-action="copy-el-text" data-target="newAdminTokenPre">' + ico('copy', 'sm') + '<span>复制新 Admin Token</span></button></div>' +
        '</div>';
      showToast('Master Admin Token 轮换成功', 'ok');
      loadKeysOverview();
    }

    async function resetAdminToEnv() {
      const currentToken = document.getElementById('rotCurrentToken').value.trim();
      if (!currentToken) return showToast('请先在上方输入当前 Admin Token 进行安全确认', 'err');
      if (!confirm('确认清除持久化轮换令牌，恢复使用容器 .env 中的 MASTER_ADMIN_TOKEN 吗？')) return;
      const { ok, data } = await api('/api/admin/keys/admin-token/reset-env', {
        method: 'POST',
        body: JSON.stringify({ currentToken })
      });
      if (!ok) return showToast('恢复失败: ' + (data.error || ''), 'err');
      showToast('已恢复为 .env 环境变量令牌，请重新登录', 'ok');
      logout();
    }

    async function loadSettings() {
      const { ok, data } = await api('/api/admin/config');
      if (!ok) return;
      const mode = data.publishAutoMode || 'tiered';
      const modeSel = document.getElementById('cfgPublishAutoMode');
      if (modeSel) modeSel.value = mode;
      applyPublishModeBadges(mode);
      renderPublishModeHint(mode);
      document.getElementById('cfgCronHour').value = data.sleepCronHour ?? 2;
      document.getElementById('cfgFlushWaitMs').value = data.sleepFlushWaitMs ?? 15000;
      document.getElementById('cfgMaxUsd').value = data.dailyMaxTeacherUsd ?? 0.5;
      document.getElementById('cfgMaxTokens').value = data.dailyMaxTeacherTokens ?? 200000;
      const isActive = Boolean(data.teacherActive || data.hasTeacherApiKey);
      document.getElementById('settingsTeacherSummary').innerHTML = isActive
        ? '<strong>当前激活 Teacher：</strong><code>' + esc(data.teacherModel) + '</code> · ' + (data.hasTeacherApiKey ? ('密钥 <code>' + esc(data.teacherApiKeyMasked) + '</code>') : '认证 <code>本地免密钥直连</code>') + ' · 端点 <code>' + esc(data.teacherApiBaseUrl) + '</code>'
        : '<strong>当前 Teacher：</strong>未启用云端密钥或本地模型，正在使用本地规则降级模式。';
    }

    async function savePublishAutoMode() {
      const mode = document.getElementById('cfgPublishAutoMode')?.value || 'tiered';
      const { ok, data } = await api('/api/admin/config', {
        method: 'POST',
        body: JSON.stringify({ publishAutoMode: mode })
      });
      if (!ok) return showToast('保存发布策略失败: ' + (data.error || ''), 'err');
      const savedMode = data.publishAutoMode || mode;
      applyPublishModeBadges(savedMode);
      renderPublishModeHint(savedMode);
      updateSleepModalSubtitle(
        overviewCache?.teacherProvider || overviewCache?.sleepState?.teacherProvider || '规则降级模式',
        savedMode,
        overviewCache?.sleepState?.enabled
      );
      showToast('发布自动化策略已切换为：' + getPublishModeMeta(savedMode).label + '（立即热生效）', 'ok');
      refreshOverview();
    }

    async function saveScheduleConfig() {
      const rawCron = document.getElementById('cfgCronHour').value.trim();
      const rawFlush = document.getElementById('cfgFlushWaitMs').value.trim();
      const rawUsd = document.getElementById('cfgMaxUsd').value.trim();
      const rawTok = document.getElementById('cfgMaxTokens').value.trim();
      if (!rawCron || !rawFlush || !rawUsd || !rawTok) {
        return showToast('调度与预算参数不能为空，请填写有效数字', 'err');
      }
      const sleepCronHour = Number(rawCron);
      const sleepFlushWaitMs = Number(rawFlush);
      const dailyMaxTeacherUsd = Number(rawUsd);
      const dailyMaxTeacherTokens = Number(rawTok);
      if (
        !Number.isFinite(sleepCronHour) || sleepCronHour < -1 || sleepCronHour > 23 ||
        !Number.isFinite(sleepFlushWaitMs) || sleepFlushWaitMs < 0 ||
        !Number.isFinite(dailyMaxTeacherUsd) || dailyMaxTeacherUsd < 0 ||
        !Number.isFinite(dailyMaxTeacherTokens) || dailyMaxTeacherTokens < 0
      ) {
        return showToast('调度小时需在 -1~23 之间，预算与等待窗需为非负数字', 'err');
      }
      const publishAutoMode = document.getElementById('cfgPublishAutoMode')?.value || 'tiered';
      const { ok, data } = await api('/api/admin/config', {
        method: 'POST',
        body: JSON.stringify({ sleepCronHour, sleepFlushWaitMs, dailyMaxTeacherUsd, dailyMaxTeacherTokens, publishAutoMode })
      });
      if (!ok) return showToast('保存失败: ' + (data.error || ''), 'err');
      showToast('调度、预算与发布策略设置已保存并热生效', 'ok');
      loadSettings();
      refreshOverview();
    }

    /* ==================== Global Delegated Event Handlers (Zero Inline onclick!) ==================== */
    document.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-action]');
      if (!btn) {
        if (ev.target.id === 'sleepModal') closeSleepModal();
        return;
      }
      const action = btn.dataset.action;
      if (action === 'toggle-sidebar') return toggleSidebar();
      if (action === 'open-mobile-sidebar') return setMobileSidebar(true);
      if (action === 'close-mobile-sidebar') return setMobileSidebar(false);
      if (action === 'set-settings-section') return setSettingsSection(btn.dataset.section);
      if (action === 'set-memory-mode') return setMemoryMode(btn.dataset.mode);
      if (action === 'switch-tab') return switchTab(btn.dataset.tab);
      if (action === 'jump-published-file') return jumpToPublishedFile(btn.dataset.file);
      if (action === 'jump-timeline-node') return jumpToTimelineNode(btn.dataset.machineId, btn.dataset.sessionId, btn.dataset.eventId);
      if (action === 'login') return loginWithToken();
      if (action === 'logout') return logout();
      if (action === 'refresh-overview') return refreshOverview();
      if (action === 'open-sleep-modal') return openSleepModal();
      if (action === 'close-sleep-modal') return closeSleepModal();
      if (action === 'run-sleep-modal') {
        const customDay = document.getElementById('sleepModalCustomDay').value.trim();
        const day = customDay || document.getElementById('sleepModalDay').value || localToday();
        const force = document.getElementById('sleepModalForce').checked;
        const reprocess = document.getElementById('sleepModalReprocess').checked;
        return runSleep({ day, force, reprocess }, ['sleepModalReport', 'overviewSleepQuickReport', 'sleepInlineReport']);
      }
      if (action === 'run-sleep-inline') {
        const customDay = document.getElementById('sleepInlineCustomDay').value.trim();
        const day = customDay || document.getElementById('sleepInlineDay').value || localToday();
        const force = document.getElementById('sleepInlineForce').checked;
        const reprocess = document.getElementById('sleepInlineReprocess').checked;
        return runSleep({ day, force, reprocess }, ['sleepInlineReport', 'overviewSleepQuickReport']);
      }
      if (action === 'rerun-sleep-reprocess') {
        return runSleep({ day: btn.dataset.day || localToday(), force: true, reprocess: true }, ['sleepModalReport', 'sleepInlineReport', 'overviewSleepQuickReport']);
      }
      if (action === 'jump-proposals-from-modal') {
        closeSleepModal();
        if (currentTab === 'proposals') {
          loadProposals();
          document.getElementById('proposalsList')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        return switchTab('proposals');
      }
      if (action === 'jump-published-from-modal') { closeSleepModal(); return switchTab('published'); }
      if (action === 'jump-keys-from-modal') { closeSleepModal(); return switchTab('keys'); }
      if (action === 'issue-pair-code') return issuePairCode(600, 'pairResultCard');
      if (action === 'issue-pair-code-keys') {
        return issuePairCode(Number(document.getElementById('pairTtlSelect')?.value || 600), 'keysPairResultCard');
      }
      if (action === 'probe-node') return probeNode(btn.dataset.machineId);
      if (action === 'revoke-node') return revokeNode(btn.dataset.machineId);
      if (action === 'filter-machine-events') {
        document.getElementById('filterDay').value = '';
        document.getElementById('filterAgentType').value = '';
        document.getElementById('filterMachine').value = btn.dataset.machineId || '';
        return switchTab('events');
      }
      if (action === 'filter-agent-events') {
        const rawAgent = btn.dataset.agentType || '';
        document.getElementById('filterDay').value = '';
        document.getElementById('filterMachine').value = '';
        document.getElementById('filterAgentType').value = rawAgent === 'explicit-learn' ? 'learn' : rawAgent;
        return switchTab('events');
      }
      if (action === 'filter-day-events') {
        const day = btn.dataset.day || '';
        const daySel = document.getElementById('filterDay');
        if (day && ![...daySel.options].some(o => o.value === day)) {
          const opt = document.createElement('option');
          opt.value = day; opt.textContent = day;
          daySel.appendChild(opt);
        }
        daySel.value = day;
        document.getElementById('filterMachine').value = '';
        document.getElementById('filterAgentType').value = '';
        return switchTab('events');
      }
      if (action === 'trigger-backup') return triggerBackup();
      if (action === 'load-events') return loadEvents();
      if (action === 'bt-load-older') return loadOlderEvents();
      if (action === 'set-events-view') return setEventsViewMode(btn.dataset.view);
      if (action === 'bt-zoom-in') return btZoomBy(1.38);
      if (action === 'bt-zoom-out') return btZoomBy(1 / 1.38);
      if (action === 'bt-fit') return btFitAll(true);
      if (action === 'bt-latest') return btJumpLatest(true);
      if (action === 'bt-clear-focus') return btClearFocus();
      if (action === 'bt-set-lifecycle') {
        return btUpdateSessionLifecycle(btn.dataset.machineId, btn.dataset.sessionId, btn.dataset.state);
      }
      if (action === 'close-branch-detail') return clearBranchSelection();
      if (action === 'toggle-event-chip') {
        const key = btn.dataset.chip;
        eventFilters[key] = !eventFilters[key];
        btn.classList.toggle('active', eventFilters[key]);
        return loadEvents();
      }
      if (action === 'view-chain') return viewChain(btn.dataset.machineId, btn.dataset.sessionId, btn.dataset.eventId);
      if (action === 'load-proposals') return loadProposals();
      if (action === 'set-prop-view') return setProposalCardViewMode(btn.dataset.proposalId, btn.dataset.mode);
      if (action === 'batch-review-proposals') return batchReviewProposals(btn.dataset.decision, btn.dataset.publish === '1');
      if (action === 'clear-batch-selection') {
        selectedProposalIds.clear();
        document.querySelectorAll('.prop-select-cb').forEach(cb => { cb.checked = false; });
        return updateBatchBarUI();
      }
      if (action === 'inspect-evidence') return inspectEvidence(btn.dataset.machineId, btn.dataset.sessionId, btn.dataset.eventId);
      if (action === 'review-proposal') return reviewProposal(btn.dataset.proposalId, btn.dataset.decision);
      if (action === 'publish-approved') return publishApproved(false);
      if (action === 'publish-force-override') return publishApproved(true);
      if (action === 'load-published-latest') return loadPublished(true);
      if (action === 'preview-file') return previewPublishedFile(btn.dataset.file);
      if (action === 'toggle-published-view') { publishedRawMode = !publishedRawMode; return applyPublishedViewMode(); }
      if (action === 'copy-published-file') return copyText(document.getElementById('previewFileContent').textContent);
      if (action === 'rollback-selected') return rollbackSelected();
      if (action === 'run-version-diff') return runVersionDiff();
      if (action === 'run-debug-retrieve') return runDebugRetrieve();
      if (action === 'open-teacher-form') return openTeacherForm(null);
      if (action === 'close-teacher-form') return document.getElementById('teacherFormCard').classList.add('hidden');
      if (action === 'apply-preset') {
        const p = TEACHER_PRESETS[btn.dataset.preset];
        if (!p) return;
        document.getElementById('tfName').value = p.name;
        document.getElementById('tfProvider').value = p.provider;
        document.getElementById('tfBaseUrl').value = p.baseUrl;
        document.getElementById('tfModel').value = p.model;
        document.getElementById('tfInputRate').value = p.inRate;
        document.getElementById('tfOutputRate').value = p.outRate;
        const profId = document.getElementById('tfProfileId').value.trim();
        const existingProf = profId ? (keysCache?.teacherProfiles || []).find(x => x.id === profId) : null;
        updateTeacherKeyHint(existingProf);
        return;
      }
      if (action === 'save-teacher-profile') return saveTeacherProfile();
      if (action === 'edit-teacher-profile') {
        const prof = (keysCache?.teacherProfiles || []).find(p => p.id === btn.dataset.profileId);
        return openTeacherForm(prof || null);
      }
      if (action === 'activate-teacher') return activateTeacherProfile(btn.dataset.profileId);
      if (action === 'deactivate-teacher') return activateTeacherProfile('none');
      if (action === 'delete-teacher-profile') return deleteTeacherProfile(btn.dataset.profileId);
      if (action === 'test-teacher-profile') return testTeacher({ profileId: btn.dataset.profileId });
      if (action === 'test-teacher-draft') {
        return testTeacher({
          profileId: document.getElementById('tfProfileId').value.trim() || undefined,
          provider: document.getElementById('tfProvider').value,
          baseUrl: document.getElementById('tfBaseUrl').value.trim(),
          apiKey: document.getElementById('tfApiKey').value.trim() || undefined,
          model: document.getElementById('tfModel').value.trim()
        });
      }
      if (action === 'rotate-device-token') return rotateDeviceToken(btn.dataset.machineId);
      if (action === 'delete-device') return deleteRevokedDevice(btn.dataset.machineId);
      if (action === 'revoke-pair-code') return revokePairingCodes(btn.dataset.fingerprint);
      if (action === 'revoke-all-pair-codes') {
        if (!confirm('确认立即作废所有未使用的活跃配对码吗？')) return;
        return revokePairingCodes();
      }
      if (action === 'rotate-admin-random') return rotateAdminToken(true);
      if (action === 'rotate-admin-custom') return rotateAdminToken(false);
      if (action === 'reset-admin-env') return resetAdminToEnv();
      if (action === 'save-publish-mode') return savePublishAutoMode();
      if (action === 'save-schedule-config') return saveScheduleConfig();
      if (action === 'hide-el') {
        document.getElementById(btn.dataset.target)?.classList.add('hidden');
        return;
      }
      if (action === 'copy-el-text') {
        const el = document.getElementById(btn.dataset.target);
        if (el) copyText(el.textContent);
        return;
      }
      if (action === 'toggle-input-vis') {
        const inp = document.getElementById(btn.dataset.target);
        if (!inp) return;
        inp.type = inp.type === 'password' ? 'text' : 'password';
        btn.textContent = inp.type === 'password' ? '显示' : '隐藏';
      }
    });

    document.addEventListener('change', (ev) => {
      const id = ev.target?.id;
      if (id === 'proposalStatusFilter') return loadProposals();
      if (id === 'revisionSelect') return loadPublished(false);
      if (id === 'filterDay' || id === 'filterMachine' || id === 'filterAgentType') return loadEvents();
      if (id === 'cfgPublishAutoMode') return renderPublishModeHint(ev.target.value);
      if (id === 'tfProvider') {
        const profId = document.getElementById('tfProfileId')?.value?.trim();
        const existingProf = profId ? (keysCache?.teacherProfiles || []).find(x => x.id === profId) : null;
        return updateTeacherKeyHint(existingProf);
      }
      if (id === 'propSelectAllBox') {
        const checked = Boolean(ev.target.checked);
        selectedProposalIds.clear();
        if (checked) proposalsCache.forEach(p => selectedProposalIds.add(p.proposalId));
        document.querySelectorAll('.prop-select-cb').forEach(cb => { cb.checked = checked; });
        return updateBatchBarUI();
      }
      const propId = ev.target?.dataset?.propSelect;
      if (propId) {
        if (ev.target.checked) selectedProposalIds.add(propId);
        else selectedProposalIds.delete(propId);
        return updateBatchBarUI();
      }
    });

    let searchDebounceTimer = null;
    document.addEventListener('input', (ev) => {
      const el = ev.target;
      if (!el) return;
      if (el.id === 'publishedSearch') return renderPublishedTree(el.value);
      if (el.id === 'btZoomSlider') return btSetZoomFromSlider(Number(el.value));
      if (el.id === 'filterSearch') {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => loadEvents(), 260);
        return;
      }
      const prevId = el.dataset?.proposalPreview;
      if (prevId) {
        const prevEl = document.getElementById(prevId);
        if (prevEl) prevEl.innerHTML = renderMarkdownSafe(el.value);
      }
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        closeSleepModal();
        setMobileSidebar(false);
      }
      if (ev.key === 'Enter' && ev.target?.id === 'tokenInput') loginWithToken();
      if (ev.key === 'Enter' && ev.target?.id === 'debugQueryInput') runDebugRetrieve();
    });

    /* ==================== Initial Bootstrap ==================== */
    (async () => {
      pingHealth();
      if (adminToken) {
        try {
          const res = await api('/api/admin/overview');
          if (res.ok) {
            enterApp(res.data);
            return;
          }
        } catch {
          // fall through to login screen
        }
      }
      logout();
    })();
`;
