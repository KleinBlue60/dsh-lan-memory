export const UI_BODY_HTML = `
  <!-- Login Screen -->
  <div id="loginCard" class="login-wrap">
    <div class="login-box">
      <div class="between" style="margin-bottom:14px">
        <div class="brand">
          <div class="brand-icon"><svg class="ico"><use href="#i-hub"/></svg></div>
          <div>
            <div class="brand-title">LAN Memory Master</div>
            <div class="brand-sub">局域网记忆中枢与观测控制台</div>
          </div>
        </div>
        <span id="healthPingBadge" class="badge">检测中...</span>
      </div>
      <div class="muted" style="margin-bottom:12px">
        请输入部署时配置的 <code>MASTER_ADMIN_TOKEN</code> 登录控制台（仅存于本浏览器本地，绝不写入 URL）。
      </div>
      <div class="row" style="margin-bottom:10px">
        <input id="tokenInput" type="password" placeholder="粘贴 MASTER_ADMIN_TOKEN..." style="flex:1;min-width:220px" autocomplete="current-password" />
        <button type="button" class="btn" data-action="login">登录</button>
      </div>
      <div id="loginErrorBox" class="callout danger hidden"></div>
    </div>
  </div>

  <!-- Authenticated App Shell -->
  <div id="appShell" class="app-shell hidden">
    <div id="sidebarBackdrop" class="sidebar-backdrop hidden" data-action="close-mobile-sidebar"></div>

    <!-- Collapsible Minimalist Left Sidebar (5 Core Views) -->
    <aside id="appSidebar" class="sidebar">
      <div class="sidebar-head">
        <div class="brand">
          <div class="brand-icon"><svg class="ico"><use href="#i-hub"/></svg></div>
          <div class="brand-copy">
            <div class="brand-title">LAN Memory</div>
            <div class="brand-sub" id="brandSubText">局域网记忆中枢</div>
          </div>
        </div>
        <button type="button" class="sidebar-toggle" data-action="toggle-sidebar" title="折叠 / 展开左侧导航">
          <svg class="ico"><use href="#i-panel-left"/></svg>
        </button>
      </div>

      <nav id="navTabs" class="sidebar-nav" aria-label="主导航">
        <button type="button" data-action="switch-tab" data-tab="overview" class="active" title="总览">
          <svg class="ico"><use href="#i-grid"/></svg>
          <span class="nav-label">总览</span>
        </button>
        <button type="button" data-action="switch-tab" data-tab="events" title="神圣时间线">
          <svg class="ico"><use href="#i-git-branch"/></svg>
          <span class="nav-label">神圣时间线</span>
        </button>
        <button type="button" data-action="switch-tab" data-tab="proposals" title="睡眠与审核">
          <svg class="ico"><use href="#i-moon"/></svg>
          <span class="nav-label">睡眠与审核</span>
          <span id="navPendingBadge" class="nav-badge hidden">0</span>
        </button>
        <button type="button" data-action="switch-tab" data-tab="published" title="记忆库与检索">
          <svg class="ico"><use href="#i-book"/></svg>
          <span class="nav-label">记忆库与检索</span>
        </button>
        <button type="button" data-action="switch-tab" data-tab="settings" title="密钥与系统设置">
          <svg class="ico"><use href="#i-sliders"/></svg>
          <span class="nav-label">密钥与系统设置</span>
        </button>
      </nav>

      <div class="sidebar-foot">
        <div class="row" style="gap:6px;flex-wrap:nowrap">
          <span id="sidebarSseDot" class="sse-dot"></span>
          <span class="sidebar-foot-text" id="sidebarFootStatus">等待实时流...</span>
        </div>
        <div class="sidebar-foot-text mono" id="sidebarRevText" style="font-size:10.5px">-</div>
      </div>
    </aside>

    <!-- Main Right Workspace -->
    <div class="app-main">
      <header class="topbar">
        <div class="topbar-left">
          <button type="button" class="btn ghost sm mobile-menu-btn" data-action="open-mobile-sidebar" aria-label="打开导航">
            <svg class="ico"><use href="#i-menu"/></svg>
          </button>
          <div>
            <div class="topbar-title" id="topbarViewTitle">总览</div>
            <div class="topbar-sub" id="topbarViewSub">全局记忆流水、睡眠状态与局域网设备健康</div>
          </div>
        </div>

        <div class="topbar-right">
          <span id="sseStatusPill" class="sse-pill" title="基于 fetch 流式 SSE（Header 鉴权）">
            <span class="sse-dot"></span>
            <span id="sseStatusText">实时流连接中</span>
          </span>
          <span class="badge mono" id="masterRevBadge">未登录</span>
          <span class="muted hidden" id="authStatusText"></span>
          <button type="button" id="headerSleepBtn" class="sleep-cta hidden" data-action="open-sleep-modal" title="立即运行一次睡眠记忆整理与技能蒸馏">
            <span id="headerSleepDot" class="pulse-dot"></span>
            <svg class="ico sm"><use href="#i-moon"/></svg>
            <span>手动触发睡眠整理</span>
          </button>
          <button type="button" id="logoutBtn" class="btn ghost sm hidden" data-action="logout">退出</button>
        </div>
      </header>

      <main id="mainApp" class="container">
        <!-- ==================== View 1: Overview ==================== -->
        <section id="tab-overview">
          <div id="pipelineFunnel" class="grid-4"></div>

          <div class="sleep-banner">
            <div style="flex:1;min-width:260px">
              <div class="row" style="gap:8px;margin-bottom:5px">
                <strong class="inline-flex" style="font-size:14px"><svg class="ico"><use href="#i-moon"/></svg><span>睡眠整理与技能蒸馏引擎</span></strong>
                <span id="overviewSleepStateBadge" class="badge ok">就绪</span>
                <span id="overviewPublishModeBadge" class="badge info">策略：分级自动</span>
                <span id="overviewTeacherBadge" class="badge">Teacher: 加载中</span>
              </div>
              <div id="overviewLastSleepText" class="muted">正在读取最近运行记录...</div>
            </div>
            <div class="row">
              <button type="button" class="btn" data-action="open-sleep-modal"><svg class="ico sm"><use href="#i-moon"/></svg><span>立即手动整理</span></button>
              <button type="button" class="btn ghost" data-action="switch-tab" data-tab="proposals"><svg class="ico sm"><use href="#i-check-square"/></svg><span>审核工作台</span></button>
              <button type="button" class="btn ghost" data-action="switch-tab" data-tab="keys"><svg class="ico sm"><use href="#i-key"/></svg><span>密钥配置</span></button>
              <button type="button" class="btn ghost sm" data-action="refresh-overview"><svg class="ico sm"><use href="#i-refresh"/></svg><span>刷新</span></button>
            </div>
          </div>
          <div id="overviewSleepQuickReport" class="hidden" style="margin-bottom:14px"></div>

          <div class="grid-main-side">
            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-bar"/></svg><span>最近 14 天事件采集趋势</span></h3>
                <div class="row muted" style="font-size:11.5px;gap:10px">
                  <span><span class="legend-dot" style="background:#38bdf8"></span>Antigravity</span>
                  <span><span class="legend-dot" style="background:#a78bfa"></span>dsh</span>
                  <span><span class="legend-dot" style="background:#34d399"></span>/learn</span>
                  <span><span class="legend-dot" style="background:#fbbf24"></span>其他</span>
                  <span><span class="legend-dot" style="background:#ef4444"></span>含报错</span>
                </div>
              </div>
              <div id="dailyTrendChart"></div>
              <div id="pagingMetricsStrip" class="row muted" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);gap:14px"></div>
            </div>

            <div style="display:flex;flex-direction:column;gap:14px">
              <div class="card" style="margin-bottom:0">
                <div class="card-header">
                  <h3 class="card-title"><svg class="ico"><use href="#i-cpu"/></svg><span>来源占比（点击直达时间轴）</span></h3>
                  <span class="muted" id="lastRefreshText"></span>
                </div>
                <div id="agentBreakdownList"></div>
              </div>

              <div class="grid-2">
                <div class="card" style="margin-bottom:0">
                  <div class="card-header" style="margin-bottom:8px">
                    <h3 class="card-title"><svg class="ico"><use href="#i-server"/></svg><span>设备贡献</span></h3>
                  </div>
                  <div id="machineBreakdownList"></div>
                </div>
                <div class="card" style="margin-bottom:0">
                  <div class="card-header" style="margin-bottom:8px">
                    <h3 class="card-title"><svg class="ico"><use href="#i-gauge"/></svg><span>Teacher 预算</span></h3>
                  </div>
                  <div id="budgetMetersBox"></div>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <div class="row" style="gap:10px">
                <h3 class="card-title"><svg class="ico"><use href="#i-monitor"/></svg><span>局域网设备健康</span></h3>
                <span class="muted" id="nodesCountLabel"></span>
              </div>
              <div class="row">
                <button type="button" class="btn ok sm" data-action="issue-pair-code"><svg class="ico sm"><use href="#i-plus"/></svg><span>生成配对码</span></button>
                <button type="button" class="btn ghost sm" data-action="trigger-backup"><svg class="ico sm"><use href="#i-database"/></svg><span>SQLite 热备份</span></button>
              </div>
            </div>
            <div id="pairResultCard" class="hidden" style="margin-bottom:12px"></div>
            <div id="nodesList" class="grid-3"></div>
          </div>
        </section>

        <!-- ==================== View 2: Sacred Timeline ==================== -->
        <section id="tab-events" class="hidden">
          <div class="card" style="padding:13px 16px">
            <div class="between" style="margin-bottom:10px">
              <div class="row" style="gap:8px">
                <h3 class="card-title"><svg class="ico"><use href="#i-git-branch"/></svg><span>神圣时间线</span></h3>
                <span class="muted" id="eventsCountInfo"></span>
              </div>
              <div class="row" style="gap:8px">
                <div class="seg-bar">
                  <button type="button" class="seg-btn active" id="btnViewBranch" data-action="set-events-view" data-view="branch"><svg class="ico sm"><use href="#i-git-branch"/></svg><span>分支图</span></button>
                  <button type="button" class="seg-btn" id="btnViewList" data-action="set-events-view" data-view="list"><svg class="ico sm"><use href="#i-list"/></svg><span>列表</span></button>
                </div>
                <button type="button" class="btn sm" data-action="load-events"><svg class="ico sm"><use href="#i-refresh"/></svg><span>查询</span></button>
              </div>
            </div>

            <div class="row" style="margin-bottom:8px">
              <select id="filterDay"><option value="">最近全部流水</option></select>
              <select id="filterMachine"><option value="">全部设备</option></select>
              <select id="filterAgentType">
                <option value="">全部来源</option>
                <option value="antigravity">antigravity</option>
                <option value="dsh">dsh</option>
                <option value="learn">learn (/learn 主动沉淀)</option>
                <option value="llm-proxy">llm-proxy</option>
              </select>
              <input id="filterSearch" placeholder="全文搜索工具名 / 报错 / 提示词..." style="flex:1;min-width:210px" />
            </div>

            <div class="row" style="gap:6px">
              <button type="button" class="chip" data-action="toggle-event-chip" data-chip="onlyErrors"><svg class="ico sm"><use href="#i-alert"/></svg><span>仅看报错</span></button>
              <button type="button" class="chip" data-action="toggle-event-chip" data-chip="onlyLocalOnly"><svg class="ico sm"><use href="#i-lock"/></svg><span>仅看 LOCAL_ONLY</span></button>
              <button type="button" class="chip" data-action="toggle-event-chip" data-chip="onlyPendingLink"><svg class="ico sm"><use href="#i-link"/></svg><span>仅看 PENDING_LINK</span></button>
            </div>
          </div>

          <!-- Sacred Timeline Cosmic Filament Interactive Canvas -->
          <div id="branchTimelineCard" class="card" style="padding:14px 16px">
            <div class="between" style="margin-bottom:10px">
              <div class="row" style="gap:8px">
                <span class="badge" id="btStatsBadge">0 条分支 · 0 节点</span>
                <span class="badge info hidden" id="btLiveBadge"><span class="pulse-dot running"></span><span id="btLiveCountText">0 进行中</span></span>
                <span class="badge info mono" id="btUnitBadge"><svg class="ico sm"><use href="#i-clock"/></svg><span id="btUnitText">刻度：5 分钟</span></span>
                <span class="muted" style="font-size:11.5px;display:inline-flex;gap:10px;align-items:center;flex-wrap:wrap">
                  <span><span class="legend-dot" style="background:#7dd3fc;box-shadow:0 0 5px #38bdf8"></span>未归档发散</span>
                  <span><span class="legend-dot" style="background:#6ee7b7;box-shadow:0 0 5px #34d399"></span>已归档(贴轴增厚)</span>
                  <span><span class="legend-dot" style="background:#f49bac;box-shadow:0 0 5px #e1667e"></span>软删除(贴轴收束)</span>
                  <span><span class="legend-dot" style="background:#d8b4fe;box-shadow:0 0 5px #c084fc"></span>子代理</span>
                  <span><span class="legend-dot" style="background:#f43f5e"></span>报错火花</span>
                </span>
              </div>
              <div class="row" style="gap:5px">
                <button type="button" class="btn ghost sm" data-action="bt-zoom-out" title="缩小"><svg class="ico sm"><use href="#i-zoom-out"/></svg></button>
                <input type="range" id="btZoomSlider" class="bt-zoom-slider" min="-2.0" max="2.8" step="0.02" value="0" aria-label="时间轴语义缩放" />
                <span class="mono muted" id="btZoomLabel" style="min-width:44px;text-align:center">100%</span>
                <button type="button" class="btn ghost sm" data-action="bt-zoom-in" title="放大（>=115% 显示全部实心圆点）"><svg class="ico sm"><use href="#i-zoom-in"/></svg></button>
                <button type="button" class="btn ghost sm" data-action="bt-fit"><svg class="ico sm"><use href="#i-maximize"/></svg><span>全景</span></button>
                <button type="button" class="btn ghost sm" data-action="bt-latest">最新</button>
              </div>
            </div>

            <div id="btStage" class="bt-stage">
              <div class="bt-hint-pill">左拖续载历史 · Ctrl+滚轮(或滑块)缩放切刻度 · 点击光束聚焦完整分支 · 放大&gt;=115% 显现实心节点</div>
              <div class="bt-stage-top-right">
                <div id="btFocusPill" class="bt-focus-pill hidden">
                  <svg class="ico sm"><use href="#i-git-branch"/></svg>
                  <span id="btFocusText"></span>
                  <button type="button" data-action="bt-clear-focus">退出聚焦</button>
                </div>
                <button type="button" id="btHistoryPill" class="bt-history-pill hidden" data-action="bt-load-older">
                  <svg class="ico sm"><use href="#i-arrow-left"/></svg>
                  <span id="btHistoryText">加载更早历史</span>
                </button>
              </div>
              <canvas id="btCanvas" class="bt-canvas" aria-label="神圣时间线因果分支图"></canvas>
              <div id="btEmptyState" class="bt-empty-overlay hidden">当前筛选条件下暂无分支事件。</div>
              <div id="btPopover" class="bt-popover" aria-hidden="true">
                <div class="bt-pop-head">
                  <div class="bt-pop-kind"><span class="legend-dot" id="btPopDot"></span><span id="btPopKind"></span></div>
                  <span class="badge" id="btPopStatus"></span>
                </div>
                <div class="bt-pop-title" id="btPopTitle"></div>
                <div class="bt-pop-sum" id="btPopSummary"></div>
                <div id="btPopMemLinks" class="row hidden" style="gap:5px;margin-bottom:6px"></div>
                <div id="btPopTools" class="row" style="gap:5px;margin-bottom:6px"></div>
                <div class="bt-pop-grid">
                  <div>设备：<b id="btPopMachine"></b></div>
                  <div>模型：<b id="btPopModel"></b></div>
                  <div>时间：<b id="btPopTime"></b></div>
                  <div>耗时：<b id="btPopDur"></b></div>
                </div>
                <div class="bt-pop-foot mono" id="btPopFooter"></div>
              </div>
            </div>

            <div id="btMinimap" class="bt-minimap-wrap" title="点击或拖动缩略图快速定位时间段">
              <canvas id="btMinimapCanvas" class="bt-minimap-canvas"></canvas>
              <div id="btMinimapThumb" class="bt-minimap-thumb"></div>
            </div>
          </div>

          <div id="branchDetailDrawer" class="hidden" style="margin-bottom:14px"></div>
          <div id="chainDrawer" class="card hidden"></div>
          <div id="eventsList" class="hidden"></div>
        </section>

        <!-- ==================== View 3: Sleep & Proposal Workbench ==================== -->
        <section id="tab-proposals" class="hidden">
          <div class="card">
            <div class="card-header">
              <div class="row" style="gap:8px">
                <h3 class="card-title"><svg class="ico"><use href="#i-moon"/></svg><span>手动触发睡眠整理与实时进度</span></h3>
                <span id="proposalsSleepRunningBadge" class="badge ok">引擎就绪</span>
                <span id="proposalsPublishModeBadge" class="badge info">策略：分级自动</span>
              </div>
              <span class="muted" id="sleepScheduleHint"></span>
            </div>
            <div class="row" style="gap:10px;align-items:flex-end">
              <div>
                <label class="field-label">目标日期</label>
                <select id="sleepInlineDay" style="min-width:170px"></select>
              </div>
              <div>
                <label class="field-label">或手动输入日期</label>
                <input id="sleepInlineCustomDay" placeholder="YYYY-MM-DD" style="width:136px" />
              </div>
              <label class="row muted" style="gap:5px;cursor:pointer;padding-bottom:6px">
                <input type="checkbox" id="sleepInlineForce" checked />
                <span>强制立即执行</span>
              </label>
              <label class="row muted" style="gap:5px;cursor:pointer;padding-bottom:6px">
                <input type="checkbox" id="sleepInlineReprocess" />
                <span>重跑已蒸馏</span>
              </label>
              <button type="button" id="sleepInlineRunBtn" class="btn" data-action="run-sleep-inline"><svg class="ico sm"><use href="#i-moon"/></svg><span>立即执行睡眠整理</span></button>
              <button type="button" class="btn ghost sm" data-action="switch-tab" data-tab="keys"><svg class="ico sm"><use href="#i-key"/></svg><span>配置 Teacher 密钥</span></button>
            </div>
            <div id="sleepInlineProgress" class="sleep-progress-box hidden"></div>
            <div id="sleepInlineReport" class="hidden" style="margin-top:10px"></div>
            <div id="sleepHistoryBox" style="margin-top:12px"></div>
          </div>

          <div class="card">
            <div class="between">
              <div class="row" style="gap:8px">
                <h3 class="card-title"><svg class="ico"><use href="#i-check-square"/></svg><span>提案审核工作台（Diff 对比 &amp; 批量操作）</span></h3>
                <select id="proposalStatusFilter">
                  <option value="">全部状态</option>
                  <option value="pending" selected>待审核 (pending)</option>
                  <option value="approved">已批准待发布 (approved)</option>
                  <option value="rejected">已拒绝 (rejected)</option>
                </select>
                <button type="button" class="btn ghost sm" data-action="load-proposals"><svg class="ico sm"><use href="#i-refresh"/></svg><span>刷新</span></button>
                <label class="row muted" style="gap:5px;cursor:pointer;margin-left:6px">
                  <input type="checkbox" id="propSelectAllBox" />
                  <span>全选当前视图</span>
                </label>
                <span class="muted" id="proposalsStatsStrip"></span>
              </div>
              <button type="button" id="publishApprovedBtn" class="btn ok" data-action="publish-approved"><svg class="ico sm"><use href="#i-shield"/></svg><span>四道门控发布已批准提案</span></button>
            </div>
            <div id="publishReportCard" class="hidden" style="margin-top:12px"></div>
            <div id="evidenceInspectDrawer" class="card hidden" style="margin-top:12px;margin-bottom:0;background:var(--bg)"></div>
          </div>

          <!-- Sticky Batch Selection Action Bar -->
          <div id="proposalBatchBar" class="batch-bar hidden">
            <div class="row" style="gap:8px">
              <span class="badge info">已选中 <strong id="batchSelectedCount">0</strong> 条提案</span>
              <input id="batchReviewNote" placeholder="批量审核备注（可选）" style="min-width:220px" />
            </div>
            <div class="row" style="gap:6px">
              <button type="button" class="btn ok sm" data-action="batch-review-proposals" data-decision="approved" data-publish="0"><svg class="ico sm"><use href="#i-check"/></svg><span>批量通过</span></button>
              <button type="button" class="btn sm" data-action="batch-review-proposals" data-decision="approved" data-publish="1"><svg class="ico sm"><use href="#i-shield"/></svg><span>批量通过并四道门控发布</span></button>
              <button type="button" class="btn danger sm" data-action="batch-review-proposals" data-decision="rejected" data-publish="0"><svg class="ico sm"><use href="#i-x"/></svg><span>批量拒绝</span></button>
              <button type="button" class="btn ghost sm" data-action="clear-batch-selection">取消选择</button>
            </div>
          </div>

          <div id="proposalsList"></div>
        </section>

        <!-- ==================== View 4: Memory Explorer, Diff & L1->L4 Debugger ==================== -->
        <section id="tab-published" class="hidden">
          <div class="card">
            <div class="between" style="margin-bottom:10px">
              <div class="row" style="gap:10px">
                <h3 class="card-title"><svg class="ico"><use href="#i-book"/></svg><span>记忆库与检索</span></h3>
                <div class="seg-bar">
                  <button type="button" class="seg-btn active" id="memModeBtnBrowse" data-action="set-memory-mode" data-mode="browse"><svg class="ico sm"><use href="#i-file"/></svg><span>文件与全文检索</span></button>
                  <button type="button" class="seg-btn" id="memModeBtnDiff" data-action="set-memory-mode" data-mode="diff"><svg class="ico sm"><use href="#i-diff"/></svg><span>版本 Diff 对比</span></button>
                  <button type="button" class="seg-btn" id="memModeBtnDebug" data-action="set-memory-mode" data-mode="debug"><svg class="ico sm"><use href="#i-compass"/></svg><span>L1→L4 检索调试器</span></button>
                </div>
              </div>
              <div class="row" style="gap:8px">
                <select id="revisionSelect"></select>
                <button type="button" class="btn ghost sm" data-action="load-published-latest"><svg class="ico sm"><use href="#i-refresh"/></svg><span>刷新</span></button>
                <button type="button" id="rollbackBtn" class="btn warn sm" data-action="rollback-selected"><svg class="ico sm"><use href="#i-undo"/></svg><span>1 秒原子回滚</span></button>
              </div>
            </div>
            <div class="muted" id="publishedRevMeta">加载中...</div>
          </div>

          <!-- Sub-mode A: File Explorer + Full-Text Search -->
          <div id="memoryBrowsePane" class="split-explorer">
            <div class="card" style="margin-bottom:0">
              <div class="row" style="margin-bottom:8px">
                <input id="publishedSearch" placeholder="全文搜索路径或正文内容..." style="width:100%" />
              </div>
              <div class="muted" id="publishedSearchMeta" style="margin-bottom:8px"></div>
              <div id="publishedFileTree"></div>
            </div>
            <div class="card" style="margin-bottom:0">
              <div class="between" style="margin-bottom:8px">
                <div>
                  <strong id="previewFilePath" class="mono">请选择左侧只读文件</strong>
                  <div id="previewFileMeta" class="muted" style="margin-top:2px"></div>
                </div>
                <div class="row">
                  <button type="button" id="togglePublishedViewBtn" class="btn ghost sm" data-action="toggle-published-view">切换原文源码</button>
                  <button type="button" class="btn ghost sm" data-action="copy-published-file"><svg class="ico sm"><use href="#i-copy"/></svg><span>复制内容</span></button>
                </div>
              </div>
              <div id="previewFileSourcesBar" class="row hidden" style="margin-bottom:10px;padding:8px 10px;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-sm);gap:6px"></div>
              <div id="previewFileRendered" class="md-preview"></div>
              <pre id="previewFileContent" class="hidden" style="min-height:360px;max-height:600px"></pre>
            </div>
          </div>

          <!-- Sub-mode B: Version Diff Viewer -->
          <div id="memoryDiffPane" class="hidden">
            <div class="card">
              <div class="row" style="gap:10px;align-items:flex-end;margin-bottom:12px">
                <div>
                  <label class="field-label">基准旧版 (Base)</label>
                  <select id="diffBaseSelect" style="min-width:170px"></select>
                </div>
                <span class="muted" style="padding-bottom:7px"><svg class="ico sm"><use href="#i-arrow-right"/></svg></span>
                <div>
                  <label class="field-label">目标新版 (Target)</label>
                  <select id="diffTargetSelect" style="min-width:170px"></select>
                </div>
                <button type="button" class="btn" data-action="run-version-diff"><svg class="ico sm"><use href="#i-diff"/></svg><span>生成版本 Diff</span></button>
                <span id="diffSummaryBadges" class="row" style="gap:6px;margin-left:auto"></span>
              </div>
              <div id="versionDiffOutput"><div class="muted">选择两个版本并点击「生成版本 Diff」即可对比文件级与行级差异。</div></div>
            </div>
          </div>

          <!-- Sub-mode C: L1->L4 Progressive Retrieval Debugger -->
          <div id="memoryDebugPane" class="hidden">
            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-compass"/></svg><span>L1→L4 渐进式记忆检索 &amp; 模型技能补丁调试器</span></h3>
                <span class="muted">实时复现 Worker 端 L1 目录锚点 → L2 摘要打分 → L3 动态模型 Overlay 叠加 → L4 原始因果溯源</span>
              </div>
              <div class="row" style="gap:10px;align-items:flex-end">
                <div style="flex:1;min-width:260px">
                  <label class="field-label">测试查询语句 / 问题关键词</label>
                  <input id="debugQueryInput" placeholder="例如：docker 端口冲突 或 sqlite nvme 或 nas ssh 公钥..." style="width:100%" />
                </div>
                <div style="width:220px">
                  <label class="field-label">模拟调用模型 (modelId)</label>
                  <input id="debugModelInput" value="gemini-2.5-pro" list="debugModelPresets" style="width:100%" />
                  <datalist id="debugModelPresets">
                    <option value="gemini-2.5-pro"></option>
                    <option value="claude-sonnet-4"></option>
                    <option value="deepseek-reasoner"></option>
                    <option value="qwen2.5:14b"></option>
                    <option value="gpt-4o-mini"></option>
                  </datalist>
                </div>
                <button type="button" class="btn" data-action="run-debug-retrieve"><svg class="ico sm"><use href="#i-search"/></svg><span>执行 L1→L4 实测</span></button>
              </div>
              <div id="debugRetrieveOutput" style="margin-top:14px">
                <div class="callout" style="margin-top:0">输入问题后，将逐层展示当前快照会被命中的目录锚点、摘要得分、模型技能补丁（<code>base.md</code> + <code>models/{family}.md</code>）以及可直达神圣时间线的 L4 原始事件证据。</div>
              </div>
            </div>
          </div>
        </section>

        <!-- ==================== View 5: Unified Keys & System Settings ==================== -->
        <section id="tab-settings" class="hidden">
          <div class="card" style="padding:12px 16px">
            <div class="between">
              <div class="row" style="gap:10px">
                <h3 class="card-title"><svg class="ico"><use href="#i-sliders"/></svg><span>密钥与系统设置</span></h3>
                <div class="seg-bar">
                  <button type="button" class="seg-btn active" id="setSubBtnAll" data-action="set-settings-section" data-section="all">全部视图</button>
                  <button type="button" class="seg-btn" id="setSubBtnPolicy" data-action="set-settings-section" data-section="policy">发布策略与调度</button>
                  <button type="button" class="seg-btn" id="setSubBtnKeys" data-action="switch-tab" data-tab="keys">密钥与凭证库</button>
                </div>
              </div>
              <span class="muted">所有配置更改实时热生效，无需重启 NAS 容器</span>
            </div>
          </div>

          <!-- Section A: Policy, Schedule & Backup -->
          <div id="settingsPolicyGroup">
            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-shield"/></svg><span>记忆发布自动化策略（热生效）</span></h3>
                <span id="settingsPublishModeBadge" class="badge info">策略：分级自动</span>
              </div>
              <div class="row" style="gap:10px;align-items:flex-end">
                <div style="flex:1;min-width:260px">
                  <label class="field-label">当前发布策略 (publishAutoMode)</label>
                  <select id="cfgPublishAutoMode" style="width:100%">
                    <option value="tiered">分级自动 (tiered · 推荐默认) — 记忆自动四道门控发布，技能/删除保留人工审核</option>
                    <option value="manual">手动审核 (manual) — 所有 /learn 与睡眠提案均需人工审核后发布</option>
                    <option value="full_auto">全自动 (full_auto) — 所有非 DPO 提案经四道门控校验通过即自动发布</option>
                  </select>
                </div>
                <button type="button" class="btn ok" data-action="save-publish-mode"><svg class="ico sm"><use href="#i-check"/></svg><span>保存发布策略</span></button>
              </div>
              <div id="settingsPublishModeHint" class="callout info"></div>
            </div>

            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-clock"/></svg><span>夜间调度与预算设置（热生效）</span></h3>
              </div>
              <div id="settingsTeacherSummary" class="callout info" style="margin-top:0;margin-bottom:14px"></div>
              <div class="grid-2">
                <div>
                  <label class="field-label">每日自动睡眠整理小时 (0-23，-1 表示关闭自动定时)</label>
                  <input id="cfgCronHour" type="number" min="-1" max="23" style="width:100%" />
                </div>
                <div>
                  <label class="field-label">在线节点刷盘等待窗口 (ms)</label>
                  <input id="cfgFlushWaitMs" type="number" min="0" step="1000" style="width:100%" />
                </div>
                <div>
                  <label class="field-label">Teacher 每日最高费用上限 (USD)</label>
                  <input id="cfgMaxUsd" type="number" step="0.05" min="0" style="width:100%" />
                </div>
                <div>
                  <label class="field-label">Teacher 每日最高 Token 上限</label>
                  <input id="cfgMaxTokens" type="number" step="10000" min="0" style="width:100%" />
                </div>
              </div>
              <div class="row" style="margin-top:14px">
                <button type="button" class="btn ok" data-action="save-schedule-config"><svg class="ico sm"><use href="#i-check"/></svg><span>保存调度与预算设置</span></button>
                <button type="button" class="btn ghost" data-action="trigger-backup"><svg class="ico sm"><use href="#i-database"/></svg><span>立即执行 SQLite 热备份</span></button>
              </div>
            </div>
          </div>

          <!-- Section B: Keys & Credential Vault -->
          <div id="settingsKeysGroup">
            <div class="card">
              <div class="card-header">
                <div>
                  <h3 class="card-title"><svg class="ico"><use href="#i-key"/></svg><span>Teacher LLM API 密钥库（支持多套配置与热切换）</span></h3>
                  <div class="muted" style="margin-top:3px">所有密钥仅在服务端落盘保存（0600 权限），页面与 GET 接口只展示脱敏掩码与 SHA-256 指纹。</div>
                </div>
                <div class="row">
                  <button type="button" class="btn" data-action="open-teacher-form"><svg class="ico sm"><use href="#i-plus"/></svg><span>新增 Teacher 密钥</span></button>
                  <button type="button" class="btn ghost sm" data-action="deactivate-teacher">切回本地规则降级</button>
                </div>
              </div>
              <div id="teacherActiveStatusBar" class="callout info" style="margin-top:0;margin-bottom:12px"></div>
              <div id="teacherTestResultBanner" class="hidden" style="margin-bottom:12px"></div>
              <div id="teacherProfilesList"></div>

              <div id="teacherFormCard" class="card hidden" style="margin-top:12px;margin-bottom:0;background:var(--bg);border-color:var(--border-strong)">
                <div class="between" style="margin-bottom:10px">
                  <strong id="teacherFormTitle">新增 Teacher API 密钥配置</strong>
                  <button type="button" class="btn ghost sm" data-action="close-teacher-form">取消</button>
                </div>
                <div class="row" style="margin-bottom:12px;gap:6px">
                  <span class="muted">快捷模板：</span>
                  <button type="button" class="chip" data-action="apply-preset" data-preset="deepseek">DeepSeek</button>
                  <button type="button" class="chip" data-action="apply-preset" data-preset="openai">OpenAI</button>
                  <button type="button" class="chip" data-action="apply-preset" data-preset="gemini">Gemini</button>
                  <button type="button" class="chip" data-action="apply-preset" data-preset="ollama">本地 Ollama</button>
                </div>
                <input type="hidden" id="tfProfileId" />
                <div class="grid-2">
                  <div>
                    <label class="field-label">配置名称</label>
                    <input id="tfName" placeholder="例如：DeepSeek 主力" style="width:100%" />
                  </div>
                  <div>
                    <label class="field-label">服务商标识</label>
                    <select id="tfProvider" style="width:100%">
                      <option value="deepseek">DeepSeek</option>
                      <option value="openai">OpenAI / 兼容中转</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="anthropic">Anthropic / 兼容代理</option>
                      <option value="local">本地 Ollama / vLLM</option>
                      <option value="custom">自定义</option>
                    </select>
                  </div>
                  <div>
                    <label class="field-label">API Base URL（OpenAI 兼容，如 https://api.deepseek.com/v1）</label>
                    <input id="tfBaseUrl" placeholder="https://api.openai.com/v1" style="width:100%" />
                  </div>
                  <div>
                    <label class="field-label">模型名称 (Model)</label>
                    <input id="tfModel" placeholder="deepseek-chat / gpt-4o-mini / gemini-2.5-flash" style="width:100%" />
                  </div>
                  <div>
                    <label class="field-label">API Key <span id="tfKeyHint" class="muted"></span></label>
                    <div class="row" style="flex-wrap:nowrap">
                      <input id="tfApiKey" type="password" placeholder="sk-...（编辑时留空保留原密钥）" style="flex:1" autocomplete="new-password" />
                      <button type="button" class="btn ghost sm" data-action="toggle-input-vis" data-target="tfApiKey">显示</button>
                    </div>
                  </div>
                  <div class="grid-2">
                    <div>
                      <label class="field-label">输入单价 (\$/1M tok)</label>
                      <input id="tfInputRate" type="number" step="0.01" min="0" placeholder="默认估算" style="width:100%" />
                    </div>
                    <div>
                      <label class="field-label">输出单价 (\$/1M tok)</label>
                      <input id="tfOutputRate" type="number" step="0.01" min="0" placeholder="默认估算" style="width:100%" />
                    </div>
                  </div>
                </div>
                <div class="between" style="margin-top:12px">
                  <label class="row" style="gap:6px;cursor:pointer">
                    <input type="checkbox" id="tfActivate" checked />
                    <span>保存后立即设为当前生效 Teacher 配置并热重载</span>
                  </label>
                  <div class="row">
                    <button type="button" class="btn purple" data-action="test-teacher-draft"><svg class="ico sm"><use href="#i-zap"/></svg><span>测试连通性</span></button>
                    <button type="button" class="btn ok" data-action="save-teacher-profile"><svg class="ico sm"><use href="#i-check"/></svg><span>保存配置</span></button>
                  </div>
                </div>
              </div>
            </div>

            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-monitor"/></svg><span>Worker 设备凭证与一次性配对码</span></h3>
                <div class="row">
                  <select id="pairTtlSelect">
                    <option value="600">10 分钟有效</option>
                    <option value="1800">30 分钟有效</option>
                    <option value="3600">1 小时有效</option>
                  </select>
                  <button type="button" class="btn ok sm" data-action="issue-pair-code-keys"><svg class="ico sm"><use href="#i-plus"/></svg><span>签发配对码</span></button>
                  <button type="button" class="btn danger sm" data-action="revoke-all-pair-codes">作废全部未使用配对码</button>
                </div>
              </div>
              <div id="keysPairResultCard" class="hidden" style="margin-bottom:12px"></div>
              <div id="deviceRotateResultCard" class="hidden" style="margin-bottom:12px"></div>
              <div id="keysDevicesTable" style="margin-bottom:14px"></div>
              <details>
                <summary class="muted" style="cursor:pointer;user-select:none">配对码签发与审计记录（最近 <span id="pairingCodesCount">0</span> 条）</summary>
                <div id="keysPairingCodesTable" style="margin-top:8px"></div>
              </details>
            </div>

            <div class="card">
              <div class="card-header">
                <h3 class="card-title"><svg class="ico"><use href="#i-shield"/></svg><span>Master Admin Token 安全轮换</span></h3>
                <span id="adminTokenSourceBadge" class="badge">加载中</span>
              </div>
              <div id="adminTokenMetaBox" class="callout" style="margin-top:0;margin-bottom:12px"></div>
              <div id="adminTokenRotateResult" class="hidden" style="margin-bottom:12px"></div>
              <div class="grid-2">
                <div>
                  <label class="field-label">当前 Admin Token（安全二次确认，必填）</label>
                  <input id="rotCurrentToken" type="password" placeholder="输入当前登录所用的 Admin Token" style="width:100%" autocomplete="current-password" />
                </div>
                <div>
                  <label class="field-label">自定义新 Admin Token（留空则使用随机高强度生成）</label>
                  <input id="rotNewToken" type="password" placeholder="至少 16 位无空格强口令..." style="width:100%" autocomplete="new-password" />
                </div>
              </div>
              <div class="row" style="margin-top:12px">
                <button type="button" class="btn warn" data-action="rotate-admin-random"><svg class="ico sm"><use href="#i-refresh"/></svg><span>随机生成强令牌并轮换</span></button>
                <button type="button" class="btn" data-action="rotate-admin-custom">使用自定义新令牌轮换</button>
                <button type="button" id="resetAdminEnvBtn" class="btn ghost hidden" data-action="reset-admin-env">恢复使用容器 .env 初始令牌</button>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  </div>

  <!-- Sleep Trigger Modal (Live SSE Progress + Final Report) -->
  <div id="sleepModal" class="modal-backdrop hidden">
    <div class="modal">
      <div class="between" style="margin-bottom:12px">
        <div>
          <h3 class="card-title" style="font-size:15.5px"><svg class="ico"><use href="#i-moon"/></svg><span>手动触发睡眠记忆整理</span></h3>
          <div class="muted" id="sleepModalSubtitle" style="margin-top:3px"></div>
        </div>
        <button type="button" class="btn ghost sm" data-action="close-sleep-modal"><svg class="ico sm"><use href="#i-x"/></svg></button>
      </div>
      <div class="grid-2" style="margin-bottom:12px">
        <div>
          <label class="field-label">目标整理日期</label>
          <select id="sleepModalDay" style="width:100%"></select>
        </div>
        <div>
          <label class="field-label">或手动输入日期</label>
          <input id="sleepModalCustomDay" placeholder="YYYY-MM-DD" style="width:100%" />
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
        <label class="row" style="gap:7px;cursor:pointer">
          <input type="checkbox" id="sleepModalForce" checked />
          <span><strong>强制立即执行 (force=true)</strong> — 跳过在线节点空闲等待窗</span>
        </label>
        <label class="row" style="gap:7px;cursor:pointer">
          <input type="checkbox" id="sleepModalReprocess" />
          <span><strong>重跑已蒸馏事件 (reprocess=true)</strong> — 切换新 Teacher 模型后重新提炼</span>
        </label>
      </div>
      <div id="sleepModalProgress" class="sleep-progress-box hidden" style="margin-bottom:12px"></div>
      <div id="sleepModalReport" class="hidden" style="margin-bottom:12px"></div>
      <div class="between">
        <span class="muted">将先执行 SQLite 滚动热备份，再按发布策略走四道硬核门控。</span>
        <div class="row">
          <button type="button" class="btn ghost" data-action="close-sleep-modal">取消</button>
          <button type="button" id="sleepModalRunBtn" class="btn" data-action="run-sleep-modal"><svg class="ico sm"><use href="#i-moon"/></svg><span>立即开始整理</span></button>
        </div>
      </div>
    </div>
  </div>

  <div id="toast" class="toast hidden"></div>
`;
