export const UI_SCRIPT_TIMELINE = `
    /* ==================== View 2: Sacred Timeline (Slender Branches + Soft River-Thickening Convergence) ==================== */
    function summarizeEventSteps(steps) {
      let userPrompt = '';
      let assistantText = '';
      let firstError = '';
      const tools = [];
      for (const st of (steps || [])) {
        if (st.kind === 'user_input' && !userPrompt && st.contentRedacted) userPrompt = st.contentRedacted;
        if (st.kind === 'assistant_text' && st.contentRedacted) assistantText = st.contentRedacted;
        if (st.toolName) tools.push({ name: st.toolName, status: st.status || 'ok' });
        if ((st.status === 'error' || st.errorMessage) && !firstError) {
          firstError = st.errorMessage || ('工具 ' + (st.toolName || st.kind) + ' 返回错误');
        }
      }
      return { userPrompt, assistantText, firstError, tools };
    }

    function getMemoryLinksForEvent(evKey, sessKey) {
      const ml = lastEventsPayload.memoryLinks || { byEvent: {}, bySession: {} };
      const list = [];
      const seen = new Set();
      for (const item of [...(ml.byEvent?.[evKey] || []), ...(ml.bySession?.[sessKey] || [])]) {
        const k = item.proposalId || item.targetPath;
        if (seen.has(k)) continue;
        seen.add(k);
        list.push(item);
      }
      return list;
    }

    function renderMemoryLinkButtonsHtml(links) {
      if (!links || links.length === 0) return '';
      return '<div class="row" style="gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border)">' +
        '<span class="muted inline-flex">' + ico('book', 'sm') + '<span>关联记忆：</span></span>' +
        links.map(l => {
          if (l.status === 'published') {
            return '<button type="button" class="badge ok clickable" data-action="jump-published-file" data-file="' + esc(l.targetPath) + '" title="点击直达记忆正文">' +
              ico('book', 'sm') + '<span>' + esc(l.targetPath) + '</span>' + ico('arrow-right', 'sm') +
            '</button>';
          }
          return '<button type="button" class="badge warn clickable" data-action="switch-tab" data-tab="proposals" title="点击前往审核提案">' +
            ico('moon', 'sm') + '<span>[' + esc(l.status) + '] ' + esc(clipText(l.title || l.targetPath, 34)) + '</span>' +
          '</button>';
        }).join('') +
      '</div>';
    }

    function renderEventCardHtml(env) {
      const e = env.event;
      const sum = summarizeEventSteps(e.steps);
      const isErr = Boolean(e.signals?.hasError);
      const isLocal = e.privacyScope === 'LOCAL_ONLY';
      const evKey = e.machineId + '/' + e.sessionId + '/' + e.eventId;
      const sessKey = e.machineId + '/' + e.sessionId;
      const memLinks = getMemoryLinksForEvent(evKey, sessKey);
      const toolBadges = sum.tools.slice(0, 6).map(t =>
        '<span class="badge ' + (t.status === 'error' ? 'danger' : '') + ' mono">' + esc(t.name) + '</span>'
      ).join('');
      const stepsHtml = (e.steps || []).map((st, idx) =>
        '<div class="step-item">' +
          '<div class="between">' +
            '<span><strong class="mono">#' + (idx + 1) + ' ' + esc(st.kind) + '</strong>' + (st.toolName ? ' · <code>' + esc(st.toolName) + '</code>' : '') + '</span>' +
            '<span class="muted">' + (st.durationMs || 0) + 'ms ' + (st.status ? '· ' + esc(st.status) : '') + '</span>' +
          '</div>' +
          (st.errorMessage ? '<div style="color:#fca5a5;margin-top:4px">' + esc(st.errorMessage) + '</div>' : '') +
          (st.contentRedacted ? '<div class="muted" style="margin-top:4px;color:var(--text-2)">' + esc(clipText(st.contentRedacted, 260)) + '</div>' : '') +
        '</div>'
      ).join('');

      return '<div class="ev-card' + (isErr ? ' has-err' : '') + (isLocal ? ' is-local' : '') + '">' +
        '<div class="between">' +
          '<div class="row" style="gap:6px">' +
            '<span class="badge mono">#' + env.hostSeq + '</span>' +
            '<span class="badge ' + esc(e.agentType) + '">' + esc(e.agentType) + '</span>' +
            '<strong class="mono">' + esc(e.machineId) + ' / ' + esc(e.sessionId) + ' / ' + esc(e.eventId) + '</strong>' +
            '<span class="badge">' + esc(e.modelId) + '</span>' +
            '<span class="badge ' + esc(env.linkState) + '">' + esc(env.linkState) + '</span>' +
            (isLocal ? '<span class="badge warn">' + ico('lock', 'sm') + 'LOCAL_ONLY</span>' : '') +
            (isErr ? '<span class="badge danger">' + ico('alert', 'sm') + 'ERROR</span>' : '') +
            (e.signals?.userCorrected ? '<span class="badge purple">用户纠正</span>' : '') +
          '</div>' +
          '<div class="row">' +
            '<span class="muted">' + esc(formatShortTime(e.localStartedAt || env.hostIngestedAt)) + ' · ' + (e.durationMs || 0) + 'ms</span>' +
            '<button type="button" class="btn ghost sm" data-action="view-chain" data-machine-id="' + esc(e.machineId) + '" data-session-id="' + esc(e.sessionId) + '" data-event-id="' + esc(e.eventId) + '">' + ico('link', 'sm') + '<span>追溯因果链</span></button>' +
          '</div>' +
        '</div>' +
        (sum.userPrompt ? '<div class="ev-snippet"><strong>输入：</strong>' + esc(clipText(sum.userPrompt, 220)) + '</div>' : '') +
        (sum.firstError ? '<div class="ev-snippet" style="border-color:rgba(239,68,68,0.35);color:#fecaca"><strong>报错：</strong>' + esc(clipText(sum.firstError, 240)) + '</div>' : '') +
        (sum.assistantText && !sum.userPrompt ? '<div class="ev-snippet">' + esc(clipText(sum.assistantText, 240)) + '</div>' : '') +
        (toolBadges ? '<div class="row" style="margin-top:8px;gap:5px"><span class="muted">工具：</span>' + toolBadges + '</div>' : '') +
        renderMemoryLinkButtonsHtml(memLinks) +
        '<details class="ev-steps"><summary>展开 ' + (e.steps?.length || 0) + ' 个步骤明细 · head=' + esc(e.headId || 'ROOT') + ' → tail=' + esc(e.tailId || e.tailStatus) + '</summary>' +
          (stepsHtml || '<div class="muted" style="margin-top:6px">无步骤记录</div>') +
        '</details>' +
      '</div>';
    }

    /* ==================== Deterministic Seeded PRNG & Fractal Plasma Lightning ==================== */
    function btHashStr(str) {
      let h = 2166136261;
      for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    }

    function btMakeRng(seed) {
      let s = seed >>> 0;
      return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    function btRgba(rgb, a) {
      return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + Math.max(0, Math.min(1, a)).toFixed(3) + ')';
    }

    function btLerp(a, b, t) {
      return a + (b - a) * t;
    }

    function btLerpRgb(c1, c2, t) {
      return [
        Math.round(c1[0] + (c2[0] - c1[0]) * t),
        Math.round(c1[1] + (c2[1] - c1[1]) * t),
        Math.round(c1[2] + (c2[2] - c1[2]) * t)
      ];
    }

    function btSmoothstep(t) {
      const c = Math.max(0, Math.min(1, t));
      return c * c * (3 - 2 * c);
    }

    function btFmtClock(ms, withSec) {
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return '-';
      const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      return withSec ? (hhmm + ':' + String(d.getSeconds()).padStart(2, '0')) : hhmm;
    }

    function btFmtDur(ms) {
      const s = Math.max(1, Math.round(ms / 1000));
      if (s < 60) return s + ' 秒';
      const m = Math.floor(s / 60);
      const rs = s % 60;
      if (m < 60) return rs ? (m + ' 分 ' + rs + ' 秒') : (m + ' 分钟');
      const h = Math.floor(m / 60);
      const rm = m % 60;
      return rm ? (h + ' 小时 ' + rm + ' 分') : (h + ' 小时');
    }

    function btBuildLightningChain(rng, x0, y0, x1, y1, jitter, depth) {
      let pts = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
      let j = jitter;
      for (let d = 0; d < depth; d++) {
        const next = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const disp = (rng() - 0.5) * 2 * j;
          next.push({ x: mx + nx * disp, y: my + ny * disp });
          next.push(b);
        }
        pts = next;
        j *= 0.56;
      }
      return pts;
    }

    function btGenFractalTendril(rng, length, spreadAngle, depthLevel) {
      const ex = Math.cos(spreadAngle) * length;
      const ey = Math.sin(spreadAngle) * length;
      const mainPts = btBuildLightningChain(rng, 0, 0, ex, ey, length * 0.24, 3);
      const forks = [];
      if (depthLevel > 0) {
        const forkCount = depthLevel === 2 ? (2 + (rng() > 0.45 ? 1 : 0)) : 1;
        for (let k = 0; k < forkCount; k++) {
          const idx = Math.max(1, Math.min(mainPts.length - 2, Math.floor((0.28 + rng() * 0.56) * mainPts.length)));
          const origin = mainPts[idx];
          const fAng = spreadAngle + (rng() > 0.5 ? 1 : -1) * (0.32 + rng() * 0.55);
          const fLen = length * (0.36 + rng() * 0.34);
          const child = btGenFractalTendril(rng, fLen, fAng, depthLevel - 1);
          forks.push({ ox: origin.x, oy: origin.y, child });
        }
      }
      return { pts: mainPts, forks };
    }

    function btFlattenLightningTree(tree, ox = 0, oy = 0, out = []) {
      if (!tree || !tree.pts || tree.pts.length < 2) return out;
      const shifted = tree.pts.map(p => ({ x: p.x + ox, y: p.y + oy }));
      out.push(shifted);
      for (const fk of (tree.forks || [])) {
        btFlattenLightningTree(fk.child, ox + fk.ox, oy + fk.oy, out);
      }
      return out;
    }

    function btSamplePolyline(pts, frac) {
      const last = pts.length - 1;
      if (last <= 0) return pts[0] || { x: 0, y: 0 };
      const f = Math.max(0, Math.min(1, frac)) * last;
      const i = Math.min(last - 1, Math.floor(f));
      const t = f - i;
      const a = pts[i], b = pts[i + 1];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }

    const BT_RULER_H = 30;
    const BT_TICK_LADDER = [
      { sec: 5,     minor: 1,     label: '5 秒',    showSec: true  },
      { sec: 10,    minor: 2,     label: '10 秒',   showSec: true  },
      { sec: 15,    minor: 5,     label: '15 秒',   showSec: true  },
      { sec: 30,    minor: 10,    label: '30 秒',   showSec: true  },
      { sec: 60,    minor: 15,    label: '1 分钟',  showSec: false },
      { sec: 120,   minor: 30,    label: '2 分钟',  showSec: false },
      { sec: 300,   minor: 60,    label: '5 分钟',  showSec: false },
      { sec: 600,   minor: 120,   label: '10 分钟', showSec: false },
      { sec: 900,   minor: 300,   label: '15 分钟', showSec: false },
      { sec: 1800,  minor: 300,   label: '30 分钟', showSec: false },
      { sec: 3600,  minor: 900,   label: '1 小时',  showSec: false },
      { sec: 7200,  minor: 1800,  label: '2 小时',  showSec: false },
      { sec: 14400, minor: 3600,  label: '4 小时',  showSec: false },
      { sec: 43200, minor: 10800, label: '12 小时', showSec: false },
      { sec: 86400, minor: 21600, label: '1 天',    showSec: false }
    ];

    function btPickTickSpec(pxPerSec) {
      for (const spec of BT_TICK_LADDER) {
        if (spec.sec * pxPerSec >= 104) return spec;
      }
      return BT_TICK_LADDER[BT_TICK_LADDER.length - 1];
    }

    const BT_SPINE_WISPS = (() => {
      const rng = btMakeRng(449921);
      return Array.from({ length: 14 }, () => {
        const tree = btGenFractalTendril(rng, 20 + rng() * 26, (rng() > 0.5 ? 1 : -1) * (0.28 + rng() * 0.6), 1);
        return {
          uFrac: 0.04 + rng() * 0.92,
          tree,
          flat: btFlattenLightningTree(tree),
          phase: rng() * Math.PI * 2,
          useAccent: rng() > 0.48
        };
      });
    })();

    const BT_STATUS_META = {
      ACTIVE: { label: '进行中 · LIVE', badgeCls: 'info', color: '#38bdf8' },
      PENDING: { label: '待缝合 · PENDING', badgeCls: 'warn', color: '#f59e0b' },
      DONE: { label: '待归档 · DONE', badgeCls: 'info', color: '#7dd3fc' },
      ARCHIVED: { label: '已归档 · 贴轴收束', badgeCls: 'ok', color: '#6ee7b7' },
      DELETED: { label: '软删除 · 贴轴收束', badgeCls: 'danger', color: '#f49bac' },
      ERROR: { label: '含报错 · ERROR', badgeCls: 'danger', color: '#f43f5e' },
      ABORTED: { label: '已中断 · ABORTED', badgeCls: 'warn', color: '#f97316' },
      MILESTONE: { label: '只读快照', badgeCls: 'ok', color: '#34d399' }
    };

    /* Soft pastel-ethereal palette for river-thickening converged ribbons ("颜色要淡一点") */
    const BT_ARCHIVED_RGB_A = [74, 212, 168];
    const BT_ARCHIVED_RGB_B = [134, 239, 202];
    const BT_DELETED_RGB_A  = [225, 102, 126];
    const BT_DELETED_RGB_B  = [244, 155, 172];

    const btState = {
      zoom: 1.0,
      minZoom: 0.2,
      maxZoom: 24.0,
      viewLeftU: 0,
      focusedSessKey: null,
      selectedKey: null,
      hoveredHit: null,
      pointerX: null,
      pointerY: null,
      hoverDirty: false,
      lastCursor: '',
      lastPopoverKey: null,
      popW: 332,
      popH: 185,
      dragMoved: false,
      model: null,
      bound: false,
      loadingOlder: false,
      camAnim: null,
      rafId: null,
      lastFrameNow: 0,
      stageW: 1000,
      stageH: 520,
      miniW: 1000,
      miniH: 34,
      bgCache: null,
      bgW: 0,
      bgH: 0,
      flareSprites: new Map(),
      miniDirty: true,
      lastMiniL: -9999,
      lastMiniW: -9999,
      lastZoomPct: -1,
      lastShowDots: null,
      lastSliderVal: '',
      eventsListDirty: false,
      lastGeos: [],
      lastEvents: [],
      lastMilestones: [],
      lastArcs: [],
      lastUnitLabel: ''
    };

    function btBranchHues(sess) {
      if (sess.depth > 0) return { primary: [192, 132, 252], accent: [125, 211, 252], hex: '#c084fc' };
      if (sess.stateKey === 'PENDING') return { primary: [245, 158, 11], accent: [251, 191, 36], hex: '#f59e0b' };
      if (sess.stateKey === 'ABORTED') return { primary: [249, 115, 22], accent: [251, 146, 60], hex: '#f97316' };
      if (sess.stateKey === 'ERROR') return { primary: [244, 63, 94], accent: [192, 132, 252], hex: '#f43f5e' };
      if (sess.agentType === 'learn' || sess.agentType === 'explicit-learn') {
        return { primary: [74, 212, 168], accent: [125, 211, 252], hex: '#6ee7b7' };
      }
      if (sess.agentType === 'dsh') {
        return { primary: [56, 189, 248], accent: [167, 139, 250], hex: '#38bdf8' };
      }
      if (sess.stateKey === 'ACTIVE') {
        return { primary: [96, 165, 250], accent: [232, 121, 249], hex: '#60a5fa' };
      }
      return { primary: [125, 211, 252], accent: [192, 132, 252], hex: '#7dd3fc' };
    }

    function btResolveSessionLifecycle(sessKey) {
      const rec = lastEventsPayload.sessionLifecycles?.[sessKey];
      if (rec && (rec.state === 'open' || rec.state === 'archived' || rec.state === 'deleted')) {
        return rec;
      }
      const links = lastEventsPayload.memoryLinks?.bySession?.[sessKey] || [];
      if (links.some(l => l.status === 'published')) {
        return { sessionKey: sessKey, state: 'archived', source: 'auto_publish', note: '已归档至只读记忆快照' };
      }
      return { sessionKey: sessKey, state: 'open', source: 'default' };
    }

    function btRefreshSessionItemMeta(s) {
      const lc = s.lifecycle || 'open';
      const stMeta = lc === 'archived'
        ? BT_STATUS_META.ARCHIVED
        : lc === 'deleted'
          ? BT_STATUS_META.DELETED
          : (BT_STATUS_META[s.stateKey] || BT_STATUS_META.DONE);
      if (s.sessItem) {
        s.sessItem.lifecycle = lc;
        s.sessItem.lifecycleNote = s.lifecycleNote || '';
        s.sessItem.statusLabel = stMeta.label;
        s.sessItem.statusCls = stMeta.badgeCls;
        s.sessItem.color = lc === 'archived' ? '#6ee7b7' : (lc === 'deleted' ? '#f49bac' : s.colorHex);
      }
    }

    function btExtractUuids(val) {
      if (!val) return [];
      const raw = typeof val === 'string' ? val : JSON.stringify(val);
      const matches = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi);
      return matches ? [...new Set(matches.map(s => s.toLowerCase()))] : [];
    }

    function btShortSessionLabel(sess) {
      if (sess.subagentRole) return sess.subagentRole.slice(0, 22);
      const sid = String(sess.sessionId || '');
      const clean = sid.replace(/^(ag_|session-)/, '');
      const tag = clean.length > 10 ? clean.slice(0, 8) : clean;
      return (sess.agentType || 'session') + ' · ' + tag;
    }

    /* ==================== Build Causal Model + Piecewise Time Scale ==================== */
    function btBuildModel(events, revisions, nodes, serverTime, prevModel) {
      const sorted = (events || []).slice().sort((a, b) => {
        const ta = Date.parse(a.event?.localStartedAt || a.hostIngestedAt) || 0;
        const tb = Date.parse(b.event?.localStartedAt || b.hostIngestedAt) || 0;
        if (ta !== tb) return ta - tb;
        return (a.hostSeq || 0) - (b.hostSeq || 0);
      });

      const nodesByMachine = new Map((nodes || []).map(n => [n.machineId, n]));
      const sessMap = new Map();
      const tailIndex = new Map();
      const sidLookup = new Map();

      for (const env of sorted) {
        const e = env.event;
        const key = e.machineId + '/' + e.sessionId;
        const tsMs = Date.parse(e.localStartedAt || env.hostIngestedAt) || 0;
        if (!sessMap.has(key)) {
          sessMap.set(key, {
            key,
            machineId: e.machineId,
            sessionId: e.sessionId,
            agentType: e.agentType,
            modelId: e.modelId,
            parentKey: null,
            parentEventKey: null,
            crossMachineParentKey: null,
            subagentRole: e.subagentRole || '',
            events: [],
            children: [],
            inlineSubagents: [],
            firstMs: tsMs,
            lastMs: tsMs,
            firstSeq: env.hostSeq || 0,
            depth: 0
          });
        }
        const s = sessMap.get(key);
        if (tsMs < s.firstMs) s.firstMs = tsMs;
        if (tsMs > s.lastMs) s.lastMs = tsMs;
        if (e.modelId && e.modelId !== 'auto' && e.modelId !== 'unknown') s.modelId = e.modelId;
        if (e.subagentRole && !s.subagentRole) s.subagentRole = e.subagentRole;
        s.events.push(env);
        if (e.tailId) tailIndex.set(e.tailId, { sessKey: key, env });

        sidLookup.set(e.sessionId.toLowerCase(), key);
        const rawSid = e.sessionId.toLowerCase().replace(/^ag_/, '');
        if (rawSid.length >= 16) sidLookup.set(rawSid.slice(0, 16), key);
      }

      const sessions = [...sessMap.values()].sort((a, b) => (a.firstMs - b.firstMs) || (a.firstSeq - b.firstSeq));

      const createsCycle = (childKey, candParentKey) => {
        let cur = candParentKey;
        const seen = new Set([childKey]);
        while (cur) {
          if (seen.has(cur)) return true;
          seen.add(cur);
          cur = sessMap.get(cur)?.parentKey || null;
        }
        return false;
      };

      for (const s of sessions) {
        const firstEv = s.events[0]?.event;
        const explicitParentSid = s.events.find(x => x.event.parentSessionId)?.event.parentSessionId;
        if (explicitParentSid) {
          const sameMachKey = s.machineId + '/' + explicitParentSid;
          const pKey = sessMap.has(sameMachKey) ? sameMachKey : sidLookup.get(explicitParentSid.toLowerCase());
          if (pKey && pKey !== s.key && !createsCycle(s.key, pKey)) s.parentKey = pKey;
        }
        if (!s.parentKey && firstEv?.headId && tailIndex.has(firstEv.headId)) {
          const hit = tailIndex.get(firstEv.headId);
          if (hit.sessKey !== s.key && !createsCycle(s.key, hit.sessKey)) {
            const pSess = sessMap.get(hit.sessKey);
            if (pSess && pSess.machineId === s.machineId) {
              s.parentKey = hit.sessKey;
              s.parentEventKey = hit.env.event.machineId + '/' + hit.env.event.sessionId + '/' + hit.env.event.eventId;
            } else if (pSess) {
              s.crossMachineParentKey = hit.sessKey;
            }
          }
        }
      }

      for (const s of sessions) {
        for (const env of s.events) {
          const evKey = env.event.machineId + '/' + env.event.sessionId + '/' + env.event.eventId;
          const steps = env.event.steps || [];
          for (let si = 0; si < steps.length; si++) {
            const st = steps[si];
            const tName = String(st.toolName || '');
            if (!/subagent|swarm|spawn_agent/i.test(tName)) continue;
            const role = (st.inputRedacted && typeof st.inputRedacted === 'object')
              ? String(st.inputRedacted.Role || st.inputRedacted.role || st.inputRedacted.TypeName || st.inputRedacted.name || '')
              : '';
            const uuids = [
              ...btExtractUuids(st.outputRedacted),
              ...btExtractUuids(st.contentRedacted),
              ...btExtractUuids(steps[si + 1]?.outputRedacted),
              ...btExtractUuids(steps[si + 1]?.contentRedacted)
            ];
            let matchedChild = null;
            for (const u of uuids) {
              const cand = sidLookup.get('ag_' + u.slice(0, 24)) || sidLookup.get(u) || sidLookup.get(u.slice(0, 16));
              if (cand && cand !== s.key && !sessMap.get(cand)?.parentKey && !createsCycle(cand, s.key)) {
                matchedChild = sessMap.get(cand);
                break;
              }
            }
            if (matchedChild) {
              matchedChild.parentKey = s.key;
              matchedChild.parentEventKey = evKey;
              if (role && !matchedChild.subagentRole) matchedChild.subagentRole = role;
            } else if (st.kind === 'tool_call' && role) {
              s.inlineSubagents.push({
                id: 'inlinesub_' + evKey + '_' + si,
                parentEventKey: evKey,
                role: role.slice(0, 28),
                toolName: tName,
                env
              });
            }
          }
        }
      }

      const roots = [];
      let liveCount = 0;
      for (const s of sessions) {
        const lastEnv = s.events[s.events.length - 1];
        const lastEv = lastEnv.event;
        const hasPending = s.events.some(x => x.linkState === 'PENDING_LINK');
        const hasErr = s.events.some(x => x.event.signals?.hasError);
        const lastErr = Boolean(lastEv.signals?.hasError);
        const nodeInfo = nodesByMachine.get(s.machineId);
        const isOnline = nodeInfo && (nodeInfo.status === 'ONLINE_BUSY' || nodeInfo.status === 'ONLINE_IDLE');

        if (hasPending) { s.stateKey = 'PENDING'; s.isLive = true; }
        else if (lastEv.tailStatus === 'HANDOFF') { s.stateKey = 'ACTIVE'; s.isLive = true; }
        else if (lastEv.tailStatus === 'ABORTED' || lastEv.signals?.userInterrupted) { s.stateKey = 'ABORTED'; s.isLive = false; }
        else if (lastErr) { s.stateKey = 'ERROR'; s.isLive = false; }
        else { s.stateKey = 'DONE'; s.isLive = false; }

        const lcRec = btResolveSessionLifecycle(s.key);
        s.lifecycle = lcRec.state;
        s.lifecycleNote = lcRec.note || '';
        s.hasAnyError = hasErr;
        s.nodeOnline = Boolean(isOnline);
        if (s.isLive && s.lifecycle === 'open') liveCount += 1;

        if (s.parentKey && sessMap.has(s.parentKey)) {
          sessMap.get(s.parentKey).children.push(s);
        } else {
          roots.push(s);
        }
      }

      const assignDepth = (s, d) => {
        s.depth = d;
        for (const c of s.children) assignDepth(c, d + 1);
      };
      for (const r of roots) assignDepth(r, 0);

      // Piecewise-linear U time scale (compresses idle gaps > 15 min)
      const IDLE_GAP_SEC = 900;
      const rawTs = [];
      for (const env of sorted) {
        const t = Date.parse(env.event?.localStartedAt || env.hostIngestedAt);
        if (Number.isFinite(t)) rawTs.push(t);
      }
      const evMin = rawTs.length ? Math.min(...rawTs) : Date.now();
      const evMax = rawTs.length ? Math.max(...rawTs) : evMin;
      for (const rev of (revisions || [])) {
        const rt = Date.parse(rev.publishedAt);
        if (Number.isFinite(rt) && rt >= evMin - 3600 * 1000 * 6 && rt <= evMax + 3600 * 1000) rawTs.push(rt);
      }
      rawTs.sort((a, b) => a - b);
      const ts = [];
      for (const t of rawTs) {
        if (ts.length === 0 || t > ts[ts.length - 1]) ts.push(t);
      }
      if (ts.length === 0) {
        const now = Date.now();
        ts.push(now, now + 60000);
      } else if (ts.length === 1) {
        ts.push(ts[0] + 60000);
      }

      const knots = [{ t: ts[0], u: 0 }];
      const activeSegments = [];
      const idleGaps = [];
      let segStart = ts[0];
      let curU = 0;
      for (let i = 1; i < ts.length; i++) {
        const dtSec = (ts[i] - ts[i - 1]) / 1000;
        if (dtSec <= IDLE_GAP_SEC) {
          curU += dtSec;
        } else {
          activeSegments.push({ startMs: segStart, endMs: ts[i - 1] });
          const eqSec = Math.min(480, Math.round(140 + Math.log10(1 + (dtSec - IDLE_GAP_SEC) / 600) * 140));
          idleGaps.push({ u1: curU, u2: curU + eqSec, fromMs: ts[i - 1], toMs: ts[i], dtSec });
          curU += eqSec;
          segStart = ts[i];
        }
        knots.push({ t: ts[i], u: curU });
      }
      activeSegments.push({ startMs: segStart, endMs: ts[ts.length - 1] });
      const totalU = Math.max(60, curU);

      const timeToU = (ms) => {
        if (!Number.isFinite(ms)) return 0;
        const f = knots[0], l = knots[knots.length - 1];
        if (ms <= f.t) return f.u - (f.t - ms) / 1000;
        if (ms >= l.t) return l.u + (ms - l.t) / 1000;
        let lo = 0, hi = knots.length - 1;
        while (lo + 1 < hi) {
          const m = (lo + hi) >> 1;
          if (knots[m].t <= ms) lo = m; else hi = m;
        }
        const k0 = knots[lo], k1 = knots[hi];
        return k0.u + (k1.t === k0.t ? 0 : (ms - k0.t) / (k1.t - k0.t)) * (k1.u - k0.u);
      };

      const uToTime = (u) => {
        const f = knots[0], l = knots[knots.length - 1];
        if (u <= f.u) return f.t - (f.u - u) * 1000;
        if (u >= l.u) return l.t + (u - l.u) * 1000;
        let lo = 0, hi = knots.length - 1;
        while (lo + 1 < hi) {
          const m = (lo + hi) >> 1;
          if (knots[m].u <= u) lo = m; else hi = m;
        }
        const k0 = knots[lo], k1 = knots[hi];
        return k0.t + (k1.u === k0.u ? 0 : (u - k0.u) / (k1.u - k0.u)) * (k1.t - k0.t);
      };

      const basePxPerU = (1020 * 1.42) / Math.max(120, totalU);

      const TIERS = [
        { dir: -1, reach: 126, hugSlot: 0, rightU: -Infinity },
        { dir: 1,  reach: 120, hugSlot: 0, rightU: -Infinity },
        { dir: -1, reach: 174, hugSlot: 1, rightU: -Infinity },
        { dir: 1,  reach: 168, hugSlot: 1, rightU: -Infinity },
        { dir: -1, reach: 208, hugSlot: 2, rightU: -Infinity },
        { dir: 1,  reach: 200, hugSlot: 2, rightU: -Infinity }
      ];

      const orderedSessions = [];
      const itemMap = new Map();
      const denseMode = sessions.length > 16;

      const buildBranchEntry = (s, dir, reach, hugSlot) => {
        s.startU = timeToU(s.firstMs);
        s.endU = timeToU(s.lastMs);
        s.dir = dir;
        s.reach = reach;
        s.hugSlot = hugSlot;
        const hues = btBranchHues(s);
        s.huePrimary = hues.primary;
        s.hueAccent = hues.accent;
        s.colorHex = hues.hex;
        s.shortLabel = btShortSessionLabel(s);
        s.seedPhase = (btHashStr(s.key) % 100) * 0.0628;
        s.sessMemLinks = lastEventsPayload.memoryLinks?.bySession?.[s.key] || [];

        // Carry over live animation progress smoothly if this session already existed
        const prevS = prevModel?.sessMap?.get(s.key);
        s.targetArchive = s.lifecycle === 'archived' ? 1 : 0;
        s.targetDelete = s.lifecycle === 'deleted' ? 1 : 0;
        s.archiveT = prevS ? prevS.archiveT : s.targetArchive;
        s.deleteT = prevS ? prevS.deleteT : s.targetDelete;
        s.shockStartMs = prevS ? prevS.shockStartMs : -9999;
        s.shockKind = prevS ? prevS.shockKind : null;

        const rng = btMakeRng(btHashStr(s.key));
        const clusterCount = s.depth > 0 ? (denseMode ? 3 : 5) : (denseMode ? 5 : 9);
        s.lightningClusters = [];
        for (let i = 0; i < clusterCount; i++) {
          const frac = 0.16 + Math.pow(rng(), 0.85) * 0.80;
          const side = rng() > 0.5 ? 1 : -1;
          const baseAngle = side * (0.22 + rng() * 0.58);
          const len = (s.depth > 0 ? 18 : 26) + rng() * (s.depth > 0 ? 20 : 32);
          const tree = btGenFractalTendril(rng, len, baseAngle, 1);
          s.lightningClusters.push({
            frac, tree,
            flat: btFlattenLightningTree(tree),
            useAccent: rng() > 0.52,
            phase: rng() * Math.PI * 2,
            intensity: 0.50 + rng() * 0.40
          });
        }
        const moteCount = s.depth > 0 ? (denseMode ? 4 : 6) : (denseMode ? 6 : 12);
        s.motes = Array.from({ length: moteCount }, () => ({
          u: rng(),
          offsetY: (rng() - 0.5) * 30,
          speed: 0.03 + rng() * 0.07,
          size: 0.65 + rng() * 1.25,
          phase: rng() * Math.PI * 2,
          isAccent: rng() > 0.55
        }));

        const firstSum = summarizeEventSteps(s.events[0]?.event?.steps);
        const lastSum = summarizeEventSteps(s.events[s.events.length - 1]?.event?.steps);
        const sessTitle = s.subagentRole
          ? ('子代理 · ' + s.subagentRole)
          : clipText(firstSum.userPrompt || lastSum.assistantText || s.sessionId, 52);

        const sessItem = {
          itemKey: 'sess:' + s.key,
          sessKey: s.key,
          machineId: s.machineId,
          sessionId: s.sessionId,
          isSessionRoot: true,
          color: s.colorHex,
          memLinks: s.sessMemLinks,
          kind: s.depth === 0 ? ('会话分支 · ' + (s.agentType || 'agent')) : ('子代理分支 · L' + (s.depth + 1)),
          statusLabel: '',
          statusCls: '',
          title: sessTitle,
          summary: '沿因果链顺序延伸 ' + s.events.length + ' 个事件节点' +
            (s.children.length > 0 ? ' · 派生 ' + s.children.length + ' 条子代理分支' : '') +
            (s.sessMemLinks.length > 0 ? ' · 沉淀 ' + s.sessMemLinks.length + ' 条关联记忆' : '') +
            (s.hasAnyError ? ' · 含报错节点' : ''),
          tools: [...new Set(s.events.flatMap(x => (x.event.steps || []).map(st => st.toolName).filter(Boolean)))].slice(0, 6),
          modelId: s.modelId,
          time: formatShortTime(s.events[0]?.event?.localStartedAt) + (s.events.length > 1 ? ' → ' + formatShortTime(s.events[s.events.length - 1]?.event?.localStartedAt).slice(6) : ''),
          durationText: btFmtDur(Math.max(1000, s.lastMs - s.firstMs)),
          footer: s.machineId + ' / ' + s.sessionId + ' · 点击聚焦分支全长并管理归档/软删除',
          env: s.events[s.events.length - 1]
        };
        s.sessItem = sessItem;
        btRefreshSessionItemMeta(s);
        itemMap.set(sessItem.itemKey, sessItem);

        s.eventItems = s.events.map((env, idx) => {
          const e = env.event;
          const evKey = e.machineId + '/' + e.sessionId + '/' + e.eventId;
          const ms = Date.parse(e.localStartedAt || env.hostIngestedAt) || s.firstMs;
          const evU = timeToU(ms);
          const evMemLinks = lastEventsPayload.memoryLinks?.byEvent?.[evKey] || [];
          const sum = summarizeEventSteps(e.steps);
          const isErr = Boolean(e.signals?.hasError);
          const isCorr = Boolean(e.signals?.userCorrected);
          const isLearn = e.agentType === 'learn' || e.agentType === 'explicit-learn' || e.capturedBy === 'explicit-learn';
          const isLocal = e.privacyScope === 'LOCAL_ONLY';
          const evStateKey = isErr ? 'ERROR' : (env.linkState === 'PENDING_LINK' ? 'PENDING' : (e.tailStatus === 'ABORTED' ? 'ABORTED' : (e.tailStatus === 'HANDOFF' && idx === s.events.length - 1 && s.isLive ? 'ACTIVE' : 'DONE')));
          const evTools = [...new Set(sum.tools.map(t => t.name))].slice(0, 5);
          const evTitle = sum.firstError
            ? ('报错：' + clipText(sum.firstError, 64))
            : sum.userPrompt
              ? clipText(sum.userPrompt, 64)
              : sum.assistantText
                ? clipText(sum.assistantText, 64)
                : (evTools.length > 0 ? ('工具执行：' + evTools.join(', ')) : ('步骤事件 ' + e.eventId));
          const evSummary = sum.firstError
            ? clipText(sum.assistantText || sum.userPrompt || sum.firstError, 120)
            : clipText(sum.assistantText || sum.userPrompt || ('共 ' + (e.steps?.length || 0) + ' 个步骤'), 120);

          const evItem = {
            itemKey: 'ev:' + evKey,
            evKey,
            sessKey: s.key,
            machineId: e.machineId,
            sessionId: e.sessionId,
            isEventNode: true,
            isErr,
            isCorr,
            isLearn,
            isLocal,
            memLinks: evMemLinks,
            ms,
            u: evU,
            color: isErr ? '#f43f5e' : isLearn ? '#6ee7b7' : isCorr ? '#c084fc' : s.colorHex,
            kind: '因果节点 · #' + env.hostSeq + ' (' + e.eventId + ' · 第 ' + (idx + 1) + '/' + s.events.length + ' 步)',
            statusLabel: (BT_STATUS_META[evStateKey] || BT_STATUS_META.DONE).label,
            statusCls: (BT_STATUS_META[evStateKey] || BT_STATUS_META.DONE).badgeCls,
            title: evTitle,
            summary: evSummary,
            tools: evTools,
            modelId: e.modelId,
            time: formatShortTime(e.localStartedAt || env.hostIngestedAt),
            durationText: (e.durationMs || 0) + 'ms · ' + (e.steps?.length || 0) + ' 步',
            footer: 'head=' + (e.headId || 'ROOT') + ' → tail=' + (e.tailId || e.tailStatus) + ' · 点击展开步骤与归档控制',
            env
          };
          itemMap.set(evItem.itemKey, evItem);
          return evItem;
        });

        orderedSessions.push(s);

        s.children.forEach((child, cIdx) => {
          const cDir = (cIdx % 2 === 0) ? dir : -dir;
          const cReach = 62 + (cIdx % 2) * 24;
          buildBranchEntry(child, cDir, cReach, cIdx % 2);
        });

        s.inlineSubEntries = s.inlineSubagents.map((sub, idx) => {
          const pEv = s.eventItems.find(x => x.evKey === sub.parentEventKey) || s.eventItems[s.eventItems.length - 1];
          const startMs = pEv ? pEv.ms : s.firstMs;
          const durMs = Math.max(4000, sub.env.event.durationMs || 8000);
          const subKey = 'inlinesub:' + sub.id;
          const subItem = {
            itemKey: subKey,
            sessKey: s.key,
            machineId: sub.env.event.machineId,
            sessionId: sub.env.event.sessionId,
            isInlineSub: true,
            color: '#c084fc',
            kind: '子代理分支 · ' + sub.toolName,
            statusLabel: 'SUBAGENT',
            statusCls: 'purple',
            title: sub.role,
            summary: '由父节点 ' + sub.env.event.eventId + ' 派发的子代理分支',
            tools: [sub.toolName],
            modelId: sub.env.event.modelId,
            time: formatShortTime(sub.env.event.localStartedAt),
            durationText: (sub.env.event.durationMs || 0) + 'ms',
            footer: '父节点 ' + sub.parentEventKey + ' · 点击查看派发上下文',
            env: sub.env
          };
          itemMap.set(subKey, subItem);
          return {
            subKey,
            role: sub.role,
            startU: timeToU(startMs),
            endU: timeToU(startMs + durMs),
            dir: idx % 2 === 0 ? dir : -dir,
            reach: 46 + (idx % 2) * 16,
            item: subItem
          };
        });
      };

      const padU = Math.max(12, 36 / Math.max(0.05, basePxPerU));
      roots.forEach((s, rIdx) => {
        const sU1 = timeToU(s.firstMs);
        const sU2 = Math.max(timeToU(s.lastMs), sU1 + padU);
        const prefOrder = (rIdx % 2 === 0) ? [0, 1, 2, 3, 4, 5] : [1, 0, 3, 2, 5, 4];
        let chosen = prefOrder[0];
        let bestRight = Infinity;
        for (const ti of prefOrder) {
          if (TIERS[ti].rightU + padU * 0.5 <= sU1) { chosen = ti; break; }
          if (TIERS[ti].rightU < bestRight) { bestRight = TIERS[ti].rightU; chosen = ti; }
        }
        const tier = TIERS[chosen];
        tier.rightU = Math.max(tier.rightU, sU2);
        buildBranchEntry(s, tier.dir, tier.reach, tier.hugSlot);
      });

      const arcs = [];
      for (const s of roots) {
        if (!s.crossMachineParentKey) continue;
        const pSess = sessMap.get(s.crossMachineParentKey);
        if (!pSess) continue;
        const arcId = 'arc_xm_' + s.key;
        const arcItem = {
          itemKey: arcId,
          sessKey: s.key,
          linkedSessKeys: [pSess.key, s.key],
          color: '#22d3ee',
          kind: '跨机因果链长弧 (Attach)',
          statusLabel: 'LINKED',
          statusCls: 'info',
          title: pSess.machineId + ' → ' + s.machineId + ' 跨设备接力',
          summary: '会话 ' + s.sessionId + ' 通过 headId 自动缝合延续自 ' + pSess.sessionId,
          tools: [],
          machineId: pSess.machineId + ' → ' + s.machineId,
          modelId: s.modelId,
          time: formatShortTime(pSess.events[0]?.event?.localStartedAt) + ' → ' + formatShortTime(s.events[0]?.event?.localStartedAt),
          durationText: '跨机缝合',
          footer: pSess.key + ' → ' + s.key
        };
        itemMap.set(arcId, arcItem);
        arcs.push({ id: arcId, fromU: pSess.endU, toU: s.startU, fromKey: pSess.key, toKey: s.key, item: arcItem });
      }

      const milestones = [];
      if (roots.length > 0 && Array.isArray(revisions) && revisions.length > 0) {
        for (const rev of revisions) {
          const rms = Date.parse(rev.publishedAt) || 0;
          if (rms < ts[0] - 3600 * 1000 * 6 || rms > ts[ts.length - 1] + 3600 * 1000) continue;
          const mItem = {
            itemKey: 'rev:' + rev.revision,
            isMilestone: true,
            ms: rms,
            u: timeToU(rms),
            color: '#6ee7b7',
            kind: '只读记忆快照',
            statusLabel: 'PUBLISHED',
            statusCls: 'ok',
            title: '签发不可变版本 ' + rev.revision,
            summary: '包含 ' + (rev.fileCount || 0) + ' 份 SHA-256 校验文件，合并 ' + (rev.proposalCount || 0) + ' 条提案',
            tools: [],
            machineId: overviewCache?.masterId || 'Master',
            modelId: 'publish-gate',
            time: formatShortTime(rev.publishedAt),
            durationText: '不可变快照',
            footer: rev.revision + ' · 四道门控已发布',
            label: rev.revision
          };
          milestones.push(mItem);
          itemMap.set(mItem.itemKey, mItem);
        }
      }

      return {
        minMs: ts[0],
        maxMs: ts[ts.length - 1],
        totalU,
        basePxPerU,
        timeToU,
        uToTime,
        activeSegments,
        idleGaps,
        sessions: orderedSessions,
        sessionsCount: sessions.length,
        subagentCount: sessions.filter(s => s.depth > 0).length,
        eventsCount: sorted.length,
        liveCount,
        arcs,
        milestones,
        itemMap,
        sessMap
      };
    }

    /* ==================== Camera & Semantic Horizontal Coordinate System ==================== */
    function btGetPxPerU() {
      const base = btState.model ? btState.model.basePxPerU : 0.5;
      return base * btState.zoom;
    }
    function btUToScreenX(u) { return (u - btState.viewLeftU) * btGetPxPerU(); }
    function btScreenXToU(x) { return btState.viewLeftU + x / btGetPxPerU(); }
    function btTimeToScreenX(ms) { return btState.model ? btUToScreenX(btState.model.timeToU(ms)) : 0; }
    function btScreenXToTime(x) { return btState.model ? btState.model.uToTime(btScreenXToU(x)) : Date.now(); }

    function btUpdateHistoryPill() {
      const pill = document.getElementById('btHistoryPill');
      const txt = document.getElementById('btHistoryText');
      if (!pill || !txt) return;
      if (lastEventsPayload.events.length === 0) { pill.classList.add('hidden'); return; }
      pill.classList.remove('hidden');
      if (btState.loadingOlder) {
        pill.classList.remove('done');
        txt.textContent = '正在续载更早历史...';
      } else if (lastEventsPayload.hasMore) {
        pill.classList.remove('done');
        txt.textContent = '左拖或点击续载历史';
      } else {
        pill.classList.add('done');
        txt.textContent = '已达最早记录';
      }
    }

    function btUpdateFocusPill() {
      const pill = document.getElementById('btFocusPill');
      const txt = document.getElementById('btFocusText');
      if (!pill || !txt) return;
      const s = btState.focusedSessKey ? btState.model?.sessMap?.get(btState.focusedSessKey) : null;
      if (!s) { pill.classList.add('hidden'); return; }
      pill.classList.remove('hidden');
      const tag = s.lifecycle === 'archived' ? ' · 已归档' : (s.lifecycle === 'deleted' ? ' · 软删除' : '');
      txt.textContent = '已聚焦：' + s.shortLabel + tag + ' (' + btFmtClock(s.firstMs, true) + ' → ' + btFmtClock(s.lastMs, true) + ')';
    }

    function btUpdateLiveCounterBadge() {
      const model = btState.model;
      const liveBadge = document.getElementById('btLiveBadge');
      if (!model || !liveBadge) return;
      const liveCnt = model.sessions.filter(s => s.isLive && s.lifecycle === 'open').length;
      if (liveCnt > 0) {
        liveBadge.classList.remove('hidden');
        document.getElementById('btLiveCountText').textContent = liveCnt + ' 进行中';
      } else {
        liveBadge.classList.add('hidden');
      }
    }

    function btMeasureStage() {
      const stage = document.getElementById('btStage');
      const mini = document.getElementById('btMinimap');
      if (stage) {
        const w = stage.clientWidth;
        const h = stage.clientHeight;
        if (w > 0) btState.stageW = w;
        if (h > 0) btState.stageH = h;
      }
      if (mini) {
        const mw = mini.clientWidth;
        const mh = mini.clientHeight;
        if (mw > 0) btState.miniW = mw;
        if (mh > 0) btState.miniH = mh;
      }
    }

    function btClampAndApply(allowAutoLoadOlder = true) {
      const stage = document.getElementById('btStage');
      const model = btState.model;
      if (!stage || !model) return;
      if (!btState.stageW) btMeasureStage();
      const sw = btState.stageW || 1000;
      btState.zoom = Math.max(btState.minZoom, Math.min(btState.maxZoom, btState.zoom));
      const pxPerU = btGetPxPerU();
      const padU = 84 / pxPerU;
      const visU = sw / pxPerU;
      const minLeft = -padU;
      const maxLeft = Math.max(minLeft, model.totalU + padU - visU);
      btState.viewLeftU = Math.max(minLeft, Math.min(maxLeft, btState.viewLeftU));

      const showDots = btState.zoom >= 1.15;
      if (btState.lastShowDots !== showDots) {
        btState.lastShowDots = showDots;
        stage.classList.toggle('bt-dots-visible', showDots);
      }
      const zoomPct = Math.round(btState.zoom * 100);
      if (btState.lastZoomPct !== zoomPct) {
        btState.lastZoomPct = zoomPct;
        const zl = document.getElementById('btZoomLabel');
        if (zl) {
          zl.textContent = zoomPct + '%';
          zl.style.color = showDots ? '#7dd3fc' : '';
        }
      }
      const slider = document.getElementById('btZoomSlider');
      if (slider && document.activeElement !== slider) {
        const minStr = Math.log(btState.minZoom).toFixed(2);
        const maxStr = Math.log(btState.maxZoom).toFixed(2);
        const valStr = Math.log(btState.zoom).toFixed(2);
        if (slider.min !== minStr) slider.min = minStr;
        if (slider.max !== maxStr) slider.max = maxStr;
        if (btState.lastSliderVal !== valStr) {
          btState.lastSliderVal = valStr;
          slider.value = valStr;
        }
      }

      if (allowAutoLoadOlder && lastEventsPayload.hasMore && !btState.loadingOlder && btState.viewLeftU <= minLeft + 20 / pxPerU) {
        void loadOlderEvents();
      }
    }

    function btAnimateCameraTo(targetZoom, targetLeftU, durationMs = 360) {
      const tz = Math.max(btState.minZoom, Math.min(btState.maxZoom, targetZoom));
      btState.camAnim = {
        sz: btState.zoom,
        sl: btState.viewLeftU,
        tz,
        tl: targetLeftU,
        t0: performance.now(),
        dur: Math.max(60, durationMs)
      };
    }

    function btFocusBranch(sessKey, animate = true) {
      const model = btState.model;
      const s = model?.sessMap?.get(sessKey);
      const stage = document.getElementById('btStage');
      if (!s || !stage || !model) return;
      btMeasureStage();
      btState.focusedSessKey = s.key;
      const sw = btState.stageW || 1000;
      const spanU = Math.max(10, s.endU - s.startU);
      const desiredPxPerU = (sw * 0.72) / spanU;
      const targetZoom = Math.max(btState.minZoom, Math.min(btState.maxZoom, desiredPxPerU / model.basePxPerU));
      const finalPxPerU = model.basePxPerU * targetZoom;
      const centerU = (s.startU + s.endU) / 2;
      const targetLeftU = centerU - (sw / 2) / finalPxPerU;
      btUpdateFocusPill();
      if (animate) btAnimateCameraTo(targetZoom, targetLeftU, 360);
      else { btState.camAnim = null; btState.zoom = targetZoom; btState.viewLeftU = targetLeftU; btClampAndApply(false); }
    }

    function btClearFocus() {
      btState.focusedSessKey = null;
      btUpdateFocusPill();
      btFitAll(true);
    }

    function btZoomBy(factor, anchorClientX) {
      btState.camAnim = null;
      const stage = document.getElementById('btStage');
      if (!stage || !btState.model) return;
      const rect = stage.getBoundingClientRect();
      const cx = anchorClientX !== undefined ? (anchorClientX - rect.left) : (rect.width / 2);
      const anchorU = btScreenXToU(cx);
      btState.zoom = Math.max(btState.minZoom, Math.min(btState.maxZoom, btState.zoom * factor));
      btState.viewLeftU = anchorU - cx / btGetPxPerU();
      btClampAndApply(false);
    }

    function btSetZoomFromSlider(logVal) {
      if (!btState.model || !Number.isFinite(logVal)) return;
      const targetZoom = Math.exp(logVal);
      if (btState.zoom > 0) btZoomBy(targetZoom / btState.zoom);
    }

    function btFitAll(animate = false) {
      const stage = document.getElementById('btStage');
      const model = btState.model;
      if (!stage || !model) return;
      btMeasureStage();
      btState.focusedSessKey = null;
      btUpdateFocusPill();
      const sw = btState.stageW || 1000;
      const desiredPxPerU = (sw * 0.88) / Math.max(30, model.totalU);
      const targetZoom = Math.max(btState.minZoom, Math.min(1.05, desiredPxPerU / model.basePxPerU));
      const finalPxPerU = model.basePxPerU * targetZoom;
      const targetLeftU = (model.totalU / 2) - (sw / 2) / finalPxPerU;
      if (animate) btAnimateCameraTo(targetZoom, targetLeftU, 320);
      else { btState.camAnim = null; btState.zoom = targetZoom; btState.viewLeftU = targetLeftU; btClampAndApply(false); }
    }

    function btJumpLatest(animate = false) {
      const stage = document.getElementById('btStage');
      const model = btState.model;
      if (!stage || !model) return;
      btMeasureStage();
      btState.focusedSessKey = null;
      btUpdateFocusPill();
      const sw = btState.stageW || 1000;
      const targetZoom = 1.0;
      const pxPerU = model.basePxPerU * targetZoom;
      const targetLeftU = model.totalU + 84 / pxPerU - sw / pxPerU;
      if (animate) btAnimateCameraTo(targetZoom, targetLeftU, 300);
      else { btState.camAnim = null; btState.zoom = targetZoom; btState.viewLeftU = targetLeftU; btClampAndApply(false); }
    }

    /* ==================== Pre-Rendered Deep Cosmic Aurora Nebula Backdrop ==================== */
    function btEnsureBackdrop(sw, sh) {
      if (btState.bgCache && btState.bgW === sw && btState.bgH === sh) return btState.bgCache;
      btState.bgW = sw;
      btState.bgH = sh;
      const off = document.createElement('canvas');
      off.width = sw;
      off.height = sh;
      const bc = off.getContext('2d');

      const baseGrad = bc.createLinearGradient(0, 0, 0, sh);
      baseGrad.addColorStop(0, '#040a18');
      baseGrad.addColorStop(0.32, '#08152b');
      baseGrad.addColorStop(0.56, '#0d2240');
      baseGrad.addColorStop(0.82, '#071326');
      baseGrad.addColorStop(1, '#040812');
      bc.fillStyle = baseGrad;
      bc.fillRect(0, 0, sw, sh);

      bc.save();
      bc.globalCompositeOperation = 'lighter';
      const rng = btMakeRng(771239);
      const pillarColors = [
        [14, 116, 144],
        [37, 99, 235],
        [109, 40, 217],
        [180, 83, 9],
        [8, 145, 178]
      ];
      for (let i = 0; i < 24; i++) {
        const px = rng() * sw;
        const pw = 36 + rng() * 130;
        const topY = rng() * sh * 0.25;
        const botY = sh * (0.55 + rng() * 0.45);
        const col = pillarColors[Math.floor(rng() * pillarColors.length)];
        const alpha = col[0] > 150 ? (0.042 + rng() * 0.036) : (0.038 + rng() * 0.06);
        const hg = bc.createLinearGradient(px - pw, 0, px + pw, 0);
        hg.addColorStop(0, 'rgba(0,0,0,0)');
        hg.addColorStop(0.5, btRgba(col, alpha));
        hg.addColorStop(1, 'rgba(0,0,0,0)');
        bc.fillStyle = hg;
        bc.fillRect(px - pw, topY, pw * 2, botY - topY);
      }

      const midY = (sh - BT_RULER_H) * 0.55;
      const horizonGlow = bc.createRadialGradient(sw * 0.48, midY, 18, sw * 0.48, midY, sw * 0.58);
      horizonGlow.addColorStop(0, 'rgba(56, 189, 248, 0.20)');
      horizonGlow.addColorStop(0.35, 'rgba(30, 64, 175, 0.13)');
      horizonGlow.addColorStop(0.75, 'rgba(88, 28, 135, 0.05)');
      horizonGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      bc.fillStyle = horizonGlow;
      bc.fillRect(0, 0, sw, sh);

      for (let i = 0; i < 150; i++) {
        const sx = rng() * sw;
        const sy = rng() * (sh - BT_RULER_H);
        const r = 0.4 + rng() * 1.1;
        const a = 0.08 + rng() * 0.22;
        bc.fillStyle = rng() > 0.7 ? ('rgba(196,181,253,' + a.toFixed(3) + ')') : ('rgba(186,230,253,' + a.toFixed(3) + ')');
        bc.beginPath();
        bc.arc(sx, sy, r, 0, Math.PI * 2);
        bc.fill();
      }
      bc.restore();

      const vig = bc.createRadialGradient(sw * 0.5, sh * 0.5, sh * 0.25, sw * 0.5, sh * 0.5, sw * 0.72);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(2,5,14,0.52)');
      bc.fillStyle = vig;
      bc.fillRect(0, 0, sw, sh);

      btState.bgCache = off;
      return off;
    }

    function btSpineYAtU(u, sh, timeSec) {
      const base = (sh - BT_RULER_H) * 0.55;
      const totalU = Math.max(120, btState.model ? btState.model.totalU : 3600);
      const waveFreq = (Math.PI * 2.2) / totalU;
      return base + Math.sin(u * waveFreq + 0.5) * 14 + Math.cos(u * waveFreq * 2.1 - timeSec * 0.28) * 3.5;
    }

    function btTraceFlatLightning(c, ox, oy, cos, sin, scale, flatChains) {
      if (!flatChains || flatChains.length === 0) return;
      for (let ci = 0; ci < flatChains.length; ci++) {
        const pts = flatChains[ci];
        if (pts.length < 2) continue;
        const p0 = pts[0];
        c.moveTo(ox + (p0.x * cos - p0.y * sin) * scale, oy + (p0.x * sin + p0.y * cos) * scale);
        for (let i = 1; i < pts.length; i++) {
          const p = pts[i];
          c.lineTo(ox + (p.x * cos - p.y * sin) * scale, oy + (p.x * sin + p.y * cos) * scale);
        }
      }
    }

    function btGetFlareSprite(rgb, variant = 'flare') {
      const key = variant + ':' + rgb[0] + ',' + rgb[1] + ',' + rgb[2];
      let sp = btState.flareSprites.get(key);
      if (sp) return sp;
      if (btState.flareSprites.size > 48) btState.flareSprites.clear();
      const sz = 64;
      const half = sz * 0.5;
      sp = document.createElement('canvas');
      sp.width = sz;
      sp.height = sz;
      const sc = sp.getContext('2d');
      const g = sc.createRadialGradient(half, half, 0, half, half, half);
      if (variant === 'err') {
        g.addColorStop(0, 'rgba(255,228,230,0.92)');
        g.addColorStop(0.38, btRgba(rgb, 0.74));
        g.addColorStop(1, 'rgba(0,0,0,0)');
      } else if (variant === 'milestone') {
        g.addColorStop(0, 'rgba(134,239,202,0.88)');
        g.addColorStop(0.45, btRgba(rgb, 0.40));
        g.addColorStop(1, 'rgba(0,0,0,0)');
      } else {
        g.addColorStop(0, 'rgba(255,255,255,0.86)');
        g.addColorStop(0.24, btRgba(rgb, 0.46));
        g.addColorStop(0.62, btRgba(rgb, 0.12));
        g.addColorStop(1, 'rgba(0,0,0,0)');
      }
      sc.fillStyle = g;
      sc.fillRect(0, 0, sz, sz);
      btState.flareSprites.set(key, sp);
      return sp;
    }

    function btDrawAnamorphicFlare(c, x, y, rx, ry, rgb, alpha, variant = 'flare') {
      if (alpha <= 0.01 || rx <= 0.5 || ry <= 0.5) return;
      const sp = btGetFlareSprite(rgb, variant);
      const prevAlpha = c.globalAlpha;
      c.globalAlpha = prevAlpha * Math.min(1, alpha);
      c.drawImage(sp, x - rx, y - ry, rx * 2, ry * 2);
      c.globalAlpha = prevAlpha;
    }

    function btFillTaperedCore(c, pts, baseW, conv, sw, fillStyle) {
      const n = pts.length;
      if (n < 2) return;
      let startIdx = 0;
      while (startIdx < n - 1 && pts[startIdx + 1].x < -90) startIdx++;
      let endIdx = n - 1;
      while (endIdx > startIdx && pts[endIdx - 1].x > sw + 90) endIdx--;
      if (endIdx <= startIdx) return;

      const count = endIdx - startIdx + 1;
      const lx = new Float32Array(count);
      const ly = new Float32Array(count);
      const rx = new Float32Array(count);
      const ry = new Float32Array(count);
      const minW = baseW * 0.34;
      const maxW = baseW * btLerp(1.02, 0.92, conv);

      for (let k = 0; k < count; k++) {
        const i = startIdx + k;
        const pt = pts[i];
        const prev = pts[i > 0 ? i - 1 : i];
        const next = pts[i < n - 1 ? i + 1 : i];
        let dx = next.x - prev.x;
        let dy = next.y - prev.y;
        const len = Math.hypot(dx, dy);
        const nx = len > 0.001 ? (-dy / len) : 0;
        const ny = len > 0.001 ? (dx / len) : -1;
        const p = pt.p;
        const openTaper = 1 - Math.pow(p, 0.78) * 0.70;
        const convSwell = Math.pow(Math.sin(p * Math.PI), 0.52);
        const shape = btLerp(openTaper, convSwell, conv);
        const hw = Math.max(0.28, (minW + (maxW - minW) * shape) * 0.5);
        lx[k] = pt.x + nx * hw;
        ly[k] = pt.y + ny * hw;
        rx[k] = pt.x - nx * hw;
        ry[k] = pt.y - ny * hw;
      }

      c.beginPath();
      c.moveTo(lx[0], ly[0]);
      for (let k = 1; k < count; k++) c.lineTo(lx[k], ly[k]);
      for (let k = count - 1; k >= 0; k--) c.lineTo(rx[k], ry[k]);
      c.closePath();
      c.fillStyle = fillStyle;
      c.fill();
    }

    /* Slender diverging geometry morphing smoothly into tight river-thickening hug when archived/soft-deleted */
    function btMakeBranchGeo(s, sh, timeSec, parentGeo) {
      const pxPerU = btGetPxPerU();
      const rawSpanU = Math.max(0, s.endU - s.startU);
      const minVisualU = Math.max(2, 28 / Math.max(0.04, pxPerU));
      const spanU = Math.max(rawSpanU, minVisualU);
      const startX = btUToScreenX(s.startU);
      const endX = btUToScreenX(s.startU + spanU);
      const horizPx = Math.max(12, Math.abs(endX - startX));
      const effectiveReach = Math.min(s.reach, Math.max(44, horizPx * 0.84 + 30));
      const baseLineY = (u) => parentGeo ? parentGeo.yAtU(u) : btSpineYAtU(u, sh, timeSec);
      const maxTop = 36;
      const maxBot = sh - BT_RULER_H - 32;

      const arch = btSmoothstep(s.archiveT || 0);
      const del = btSmoothstep(s.deleteT || 0);
      const converged = Math.max(arch, del);

      const yAtP = (pRaw) => {
        const p = Math.max(0, Math.min(1, pRaw));
        const u = s.startU + p * spanU;
        const anchorY = baseLineY(u);

        // Open slender diverging trajectory
        const openSweep = 0.26 * btSmoothstep(p * 1.9) + 0.74 * Math.pow(p, 1.24);
        const openOrganic = Math.sin(p * Math.PI * 1.55 + s.seedPhase) * (s.depth > 0 ? 5.0 : 9.5) * p;
        const openOffset = s.dir * effectiveReach * openSweep + openOrganic;

        // Tight river-thickening hug along the Sacred Timeline's outer luminous shoulder
        const hugEnvelope = Math.pow(Math.sin(p * Math.PI), 0.52);
        const hugWave = Math.sin(p * Math.PI * 3.5 + s.seedPhase - timeSec * 0.9) * 2.2 * hugEnvelope;
        const hugRadius = s.depth > 0 ? 9.5 : (14.5 + (s.hugSlot || 0) * 5.8);
        const hugOffset = s.dir * hugRadius * hugEnvelope + hugWave;

        const offset = btLerp(openOffset, hugOffset, converged);
        return Math.max(maxTop, Math.min(maxBot, anchorY + offset));
      };

      const yAtU = (u) => yAtP((u - s.startU) / spanU);

      const samplePts = (steps) => {
        const pts = [];
        for (let i = 0; i <= steps; i++) {
          const p = i / steps;
          const u = s.startU + p * spanU;
          pts.push({ p, u, x: btUToScreenX(u), y: yAtP(p) });
        }
        return pts;
      };
      return { s, startX, endX, spanU, arch, del, converged, parentGeo, yAtU, samplePts };
    }

    function btDrawBranchStrand(c, geo, pts, sh, sw, timeSec, nowMs, alphaMult) {
      if (pts.length < 2) return;
      const s = geo.s;
      const arch = geo.arch;
      const del = geo.del;
      const conv = geo.converged;

      // Soft pastel-ethereal colors when converged onto Sacred Timeline ("颜色要淡一点")
      let rgbA = s.huePrimary;
      let rgbB = s.hueAccent;
      if (arch > 0.01) {
        rgbA = btLerpRgb(rgbA, BT_ARCHIVED_RGB_A, arch);
        rgbB = btLerpRgb(rgbB, BT_ARCHIVED_RGB_B, arch);
      }
      if (del > 0.01) {
        rgbA = btLerpRgb(rgbA, BT_DELETED_RGB_A, del);
        rgbB = btLerpRgb(rgbB, BT_DELETED_RGB_B, del);
      }

      // Slender open branches (1.42 root / 0.92 sub) -> smoothly braided river-thickening ribbon when converged
      const openBaseW = s.depth > 0 ? 0.92 : 1.42;
      const convBaseW = s.depth > 0 ? 1.50 : 2.30;
      const baseW = btLerp(openBaseW, convBaseW, conv);

      c.save();
      c.lineCap = 'round';
      c.lineJoin = 'round';

      const strokeContinuous = (w, col, offFn) => {
        c.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          const oy = offFn ? offFn(pt.p) : 0;
          if (i === 0) c.moveTo(pt.x, pt.y + oy); else c.lineTo(pt.x, pt.y + oy);
        }
        c.strokeStyle = col;
        c.lineWidth = Math.max(0.42, w);
        c.stroke();
      };

      // Pass 1: Zero-blur soft translucent source-over membrane & layered pastel sheath bridging tightly into Sacred Timeline
      if (conv > 0.06) {
        c.save();
        c.globalCompositeOperation = 'source-over';
        c.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          if (i === 0) c.moveTo(pt.x, pt.y); else c.lineTo(pt.x, pt.y);
        }
        for (let i = pts.length - 1; i >= 0; i--) {
          const pt = pts[i];
          const sy = geo.parentGeo ? geo.parentGeo.yAtU(pt.u) : btSpineYAtU(pt.u, sh, timeSec);
          c.lineTo(pt.x, sy);
        }
        c.closePath();
        c.fillStyle = btRgba(rgbA, (del > 0.5 ? 0.12 : 0.14) * conv * alphaMult);
        c.fill();

        // Layered soft translucent strokes replace expensive Canvas2D shadowBlur (10-20x faster!)
        strokeContinuous(baseW * 6.0, btRgba(rgbA, (del > 0.5 ? 0.095 : 0.115) * conv * alphaMult));
        strokeContinuous(baseW * 3.6, btRgba(rgbA, (del > 0.5 ? 0.19 : 0.22) * conv * alphaMult));
        strokeContinuous(baseW * 1.9, btRgba(rgbB, (del > 0.5 ? 0.34 : 0.39) * conv * alphaMult));
        c.restore();
      }

      // Pass 2: Additive slender cosmic silk & single-fill smooth tapered core (1 fill call instead of 44 strokes!)
      c.globalCompositeOperation = 'lighter';
      if (conv < 0.95) {
        const oMult = (1 - conv) * alphaMult;
        strokeContinuous(baseW * 5.2, btRgba(rgbA, 0.13 * oMult));
        strokeContinuous(baseW * 2.6, btRgba(rgbB, 0.20 * oMult));
      }

      const braidAmp = btLerp(2.6, 3.0, conv);
      const speedA = s.isLive && conv < 0.2 ? 2.0 : 0.9;
      const speedB = s.isLive && conv < 0.2 ? 1.6 : 0.7;
      strokeContinuous(baseW * btLerp(0.92, 0.96, conv), btRgba(rgbA, btLerp(0.52, 0.44, conv) * alphaMult), (p) => Math.sin(p * 11 + s.seedPhase - timeSec * speedA) * braidAmp * Math.sin(p * Math.PI));
      strokeContinuous(baseW * btLerp(0.76, 0.82, conv), btRgba(rgbB, btLerp(0.42, 0.36, conv) * alphaMult), (p) => Math.cos(p * 9.0 + s.seedPhase + 1.2 - timeSec * speedB) * braidAmp * Math.sin(p * Math.PI));

      const corePrefix = arch > 0.5
        ? 'rgba(209,250,229,'
        : (del > 0.5 ? 'rgba(255,216,224,' : 'rgba(255,255,255,');
      const coreAlpha = btLerp(0.92, del > 0.5 ? 0.46 : 0.58, conv) * alphaMult;
      btFillTaperedCore(c, pts, baseW, conv, sw, corePrefix + coreAlpha.toFixed(3) + ')');

      // Pass 3: Batched fractal lightning ONLY on slender open diverging branches (3 strokes total per branch!)
      const lightningKeep = Math.max(0, 1 - conv * 1.05);
      if (s.lightningClusters && lightningKeep > 0.05 && alphaMult > 0.22) {
        const scale = Math.min(1.15, 0.56 + 0.30 * Math.sqrt(btState.zoom)) * lightningKeep;
        const avgShimmer = 0.72 + 0.22 * Math.sin(timeSec * 1.6 + s.seedPhase);
        const lAlpha = avgShimmer * alphaMult * lightningKeep * 0.58;
        c.beginPath();
        let tracedAny = false;
        for (let ci = 0; ci < s.lightningClusters.length; ci++) {
          const cl = s.lightningClusters[ci];
          const idx = Math.min(pts.length - 2, Math.max(1, Math.floor(cl.frac * (pts.length - 1))));
          const pt = pts[idx], next = pts[idx + 1];
          if (pt.x < -70 || pt.x > sw + 70) continue;
          const dx = next.x - pt.x, dy = next.y - pt.y;
          const len = Math.hypot(dx, dy) || 1;
          btTraceFlatLightning(c, pt.x, pt.y, dx / len, dy / len, scale, cl.flat);
          tracedAny = true;
        }
        if (tracedAny) {
          c.strokeStyle = btRgba(rgbA, lAlpha * 0.18);
          c.lineWidth = 2.1;
          c.stroke();
          c.strokeStyle = btRgba(rgbB, lAlpha * 0.38);
          c.lineWidth = 0.9;
          c.stroke();
          c.strokeStyle = 'rgba(232,244,255,' + Math.min(1, lAlpha * 0.64).toFixed(3) + ')';
          c.lineWidth = 0.45;
          c.stroke();
        }
      }

      // Root flare & continuous sub-pixel interpolated confluence sheen
      const root = pts[0];
      if (root.x >= -60 && root.x <= sw + 60) {
        btDrawAnamorphicFlare(c, root.x, root.y, baseW * 10, baseW * 4, rgbA, 0.52 * alphaMult);
      }
      const tip = pts[pts.length - 1];
      if (conv > 0.15 && tip.x >= -60 && tip.x <= sw + 60) {
        btDrawAnamorphicFlare(c, tip.x, tip.y, 26 * conv, 8 * conv, rgbB, (del > 0.5 ? 0.42 : 0.56) * conv * alphaMult);
        const fp = btSamplePolyline(pts, (timeSec * 0.22 + s.seedPhase) % 1);
        if (fp.x >= -40 && fp.x <= sw + 40) {
          btDrawAnamorphicFlare(c, fp.x, fp.y, 22, 6, rgbB, (del > 0.5 ? 0.34 : 0.48) * conv * alphaMult);
        }
      }

      // Open LIVE pulse & breathing tip (continuous sub-pixel interpolation -> buttery 60/144fps!)
      if (s.isLive && conv < 0.2) {
        const liveFade = 1 - conv * 5;
        const pp = btSamplePolyline(pts, (timeSec * 0.34 + s.seedPhase * 0.12) % 1);
        if (pp.x >= -40 && pp.x <= sw + 40) {
          btDrawAnamorphicFlare(c, pp.x, pp.y, 22, 9, rgbA, 0.84 * alphaMult * liveFade);
        }
        if (tip.x >= -40 && tip.x <= sw + 40) {
          const pulseR = 14 + Math.sin(timeSec * 3.8) * 3.5;
          btDrawAnamorphicFlare(c, tip.x, tip.y, pulseR * 1.6, pulseR * 0.8, rgbA, 0.88 * alphaMult * liveFade);
        }
      }

      // Live transition ripple when user archives / soft-deletes a branch (continuous interpolation!)
      const shockElapsed = (nowMs - (s.shockStartMs || -9999)) / 850;
      if (shockElapsed >= 0 && shockElapsed < 1) {
        const e = 1 - Math.pow(1 - shockElapsed, 3);
        const waveCol = s.shockKind === 'archive' ? BT_ARCHIVED_RGB_B : BT_DELETED_RGB_B;
        const wp = btSamplePolyline(pts, e);
        if (wp.x >= -60 && wp.x <= sw + 60) {
          btDrawAnamorphicFlare(c, wp.x, wp.y, 50 * (1 - shockElapsed * 0.35), 15 * (1 - shockElapsed * 0.35), waveCol, 0.88 * (1 - shockElapsed * 0.55));
        }
      }

      c.restore();
    }

    function btComputeRelatedSessions(sessKey) {
      const rel = new Set();
      if (!sessKey || !btState.model) return rel;
      const m = btState.model.sessMap;
      let cur = m.get(sessKey);
      while (cur) {
        rel.add(cur.key);
        cur = cur.parentKey ? m.get(cur.parentKey) : null;
      }
      const stack = [sessKey];
      while (stack.length) {
        const k = stack.pop();
        const s = m.get(k);
        if (!s) continue;
        for (const c of s.children) {
          if (!rel.has(c.key)) { rel.add(c.key); stack.push(c.key); }
        }
      }
      return rel;
    }

    function btProcessPendingHover() {
      if (!btState.hoverDirty) return;
      btState.hoverDirty = false;
      const stage = document.getElementById('btStage');
      if (!stage) return;
      if (btState.dragMoved || btState.pointerX === null || btState.pointerY === null) {
        btState.hoveredHit = null;
        if (btState.lastCursor !== 'grab') { btState.lastCursor = 'grab'; stage.style.cursor = 'grab'; }
        btHidePopover();
        return;
      }
      const hit = btHitTest(btState.pointerX, btState.pointerY);
      btState.hoveredHit = hit;
      const nextCursor = hit ? 'pointer' : 'grab';
      if (btState.lastCursor !== nextCursor) {
        btState.lastCursor = nextCursor;
        stage.style.cursor = nextCursor;
      }
      if (hit && hit.item) btShowPopover(hit.item, btState.pointerX, btState.pointerY);
      else btHidePopover();
    }

    /* ==================== Main 60fps Canvas Render Loop ==================== */
    function btDrawFrame(nowMs) {
      btState.rafId = null;
      const shouldRun = currentTab === 'events' && eventsViewMode === 'branch' && !document.hidden;
      const canvas = document.getElementById('btCanvas');
      const stage = document.getElementById('btStage');
      const model = btState.model;
      if (!canvas || !stage) return;

      const curNow = nowMs || performance.now();
      const dt = btState.lastFrameNow ? Math.min(0.05, Math.max(0.001, (curNow - btState.lastFrameNow) * 0.001)) : 0.016;
      btState.lastFrameNow = curNow;

      // Advance unified camera focus animation cleanly inside main RAF (zero dual-RAF jitter!)
      if (btState.camAnim) {
        const ca = btState.camAnim;
        const p = Math.min(1, (curNow - ca.t0) / ca.dur);
        const e = 1 - Math.pow(1 - p, 3);
        btState.zoom = Math.exp(Math.log(ca.sz) + (Math.log(ca.tz) - Math.log(ca.sz)) * e);
        btState.viewLeftU = ca.sl + (ca.tl - ca.sl) * e;
        if (p >= 1) btState.camAnim = null;
        btClampAndApply(false);
      }

      if (!btState.stageW || !btState.stageH) btMeasureStage();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const sw = btState.stageW || 1000;
      const sh = btState.stageH || 520;
      const targetW = Math.round(sw * dpr);
      const targetH = Math.round(sh * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.drawImage(btEnsureBackdrop(sw, sh), 0, 0, sw, sh);

      if (!model || model.sessionsCount === 0) {
        if (shouldRun) btState.rafId = requestAnimationFrame(btDrawFrame);
        return;
      }

      // Smooth live convergence morph transitions
      const morphStep = Math.min(1, 4.2 * dt);
      for (const s of model.sessions) {
        if (s.archiveT !== s.targetArchive) {
          s.archiveT += (s.targetArchive - s.archiveT) * morphStep;
          if (Math.abs(s.archiveT - s.targetArchive) < 0.003) s.archiveT = s.targetArchive;
        }
        if (s.deleteT !== s.targetDelete) {
          s.deleteT += (s.targetDelete - s.deleteT) * morphStep;
          if (Math.abs(s.deleteT - s.targetDelete) < 0.003) s.deleteT = s.targetDelete;
        }
      }

      const timeSec = curNow * 0.001;
      const pxPerU = btGetPxPerU();
      const tickSpec = btPickTickSpec(pxPerU);
      const showAllDots = btState.zoom >= 1.15;

      if (btState.lastUnitLabel !== tickSpec.label) {
        btState.lastUnitLabel = tickSpec.label;
        const unitTxt = document.getElementById('btUnitText');
        if (unitTxt) unitTxt.textContent = '刻度：' + tickSpec.label;
      }

      // 1. Batched Subtle Vertical Time Gridlines & Idle Gap Shading
      const tzOffsetMs = new Date(model.minMs).getTimezoneOffset() * 60000;
      const majorMs = tickSpec.sec * 1000;
      const minorMs = tickSpec.minor * 1000;
      const majorTicks = [];
      let lastMajX = -Infinity;
      let lastDayKey = '';

      for (const seg of model.activeSegments) {
        const sx1 = btTimeToScreenX(seg.startMs);
        const sx2 = btTimeToScreenX(seg.endMs);
        if (sx2 < -60 || sx1 > sw + 60) continue;
        const firstMaj = Math.ceil((seg.startMs - tzOffsetMs) / majorMs) * majorMs + tzOffsetMs;
        for (let t = firstMaj; t <= seg.endMs; t += majorMs) {
          const mx = btTimeToScreenX(t);
          if (mx < 4 || mx > sw - 48) continue;
          if (mx - lastMajX < 76) continue;
          lastMajX = mx;
          const d = new Date(t);
          const dk = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
          const showDay = dk !== lastDayKey;
          lastDayKey = dk;
          const lbl = (showDay ? (String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ') : '') + btFmtClock(t, tickSpec.showSec);
          majorTicks.push({ x: mx, lbl, showDay });
        }
      }

      ctx.save();
      ctx.setLineDash([2, 6]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      let hasNormGrid = false;
      for (const tk of majorTicks) {
        if (!tk.showDay) { ctx.moveTo(tk.x, 14); ctx.lineTo(tk.x, sh - BT_RULER_H); hasNormGrid = true; }
      }
      if (hasNormGrid) { ctx.strokeStyle = 'rgba(148,163,184,0.065)'; ctx.stroke(); }

      ctx.beginPath();
      let hasDayGrid = false;
      for (const tk of majorTicks) {
        if (tk.showDay) { ctx.moveTo(tk.x, 14); ctx.lineTo(tk.x, sh - BT_RULER_H); hasDayGrid = true; }
      }
      if (hasDayGrid) { ctx.strokeStyle = 'rgba(148,163,184,0.16)'; ctx.stroke(); }
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(255,255,255,0.018)';
      for (const gap of model.idleGaps) {
        const gx1 = btUToScreenX(gap.u1);
        const gx2 = btUToScreenX(gap.u2);
        if (gx2 < 0 || gx1 > sw) continue;
        ctx.fillRect(gx1, 14, Math.max(2, gx2 - gx1), sh - BT_RULER_H - 14);
      }
      ctx.restore();

      // 2. THE SACRED TIMELINE COSMIC RIVER (single-path silky strokes + batched wisps + smooth sub-pixel flares!)
      const spineSteps = 84;
      const spinePts = [];
      for (let i = 0; i <= spineSteps; i++) {
        const x = (i / spineSteps) * sw;
        const u = btScreenXToU(x);
        spinePts.push({ x, u, y: btSpineYAtU(u, sh, timeSec) });
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const waveScale = (Math.PI * 2.2) / Math.max(120, model.totalU);
      const strokeSpine = (width, style, dyFn) => {
        ctx.beginPath();
        for (let i = 0; i < spinePts.length; i++) {
          const p = spinePts[i];
          const y = p.y + (dyFn ? dyFn(p.u) : 0);
          if (i === 0) ctx.moveTo(p.x, y); else ctx.lineTo(p.x, y);
        }
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.stroke();
      };

      strokeSpine(48, 'rgba(14, 116, 144, 0.13)');
      strokeSpine(26, 'rgba(37, 99, 235, 0.19)');
      strokeSpine(15, 'rgba(56, 189, 248, 0.25)');
      strokeSpine(11, 'rgba(192, 132, 252, 0.15)', (u) => Math.sin(u * waveScale * 5.2 - timeSec * 0.9) * 4.0);
      strokeSpine(2.6, 'rgba(56, 189, 248, 0.52)', (u) => Math.sin(u * waveScale * 7.6 - timeSec * 1.5) * 5.6);
      strokeSpine(2.0, 'rgba(216, 180, 254, 0.42)', (u) => Math.cos(u * waveScale * 6.5 + 1.1 - timeSec * 1.2) * 5.0);
      strokeSpine(1.4, 'rgba(244, 114, 182, 0.28)', (u) => Math.sin(u * waveScale * 9.8 + 2.4 - timeSec * 1.8) * 4.2);
      strokeSpine(7.4, 'rgba(224, 242, 254, 0.46)');
      strokeSpine(3.1, 'rgba(255, 255, 255, 0.98)');

      // Batched spine wisps (2 color buckets x 3 strokes = 6 draw calls instead of 84!)
      const spineShimmer = 0.62 + 0.24 * Math.sin(timeSec * 1.3);
      for (let bucket = 0; bucket < 2; bucket++) {
        ctx.beginPath();
        let anyWisp = false;
        for (let wi = 0; wi < BT_SPINE_WISPS.length; wi++) {
          const swisp = BT_SPINE_WISPS[wi];
          if ((swisp.useAccent ? 1 : 0) !== bucket) continue;
          const u = swisp.uFrac * model.totalU;
          const sx = btUToScreenX(u);
          if (sx < -60 || sx > sw + 60) continue;
          const sy = btSpineYAtU(u, sh, timeSec);
          btTraceFlatLightning(ctx, sx, sy, 1, 0, 0.62, swisp.flat);
          anyWisp = true;
        }
        if (anyWisp) {
          const col = bucket === 1 ? [192, 132, 252] : [56, 189, 248];
          const wa = 0.34 * spineShimmer;
          ctx.strokeStyle = btRgba(col, wa * 0.18);
          ctx.lineWidth = 2.0;
          ctx.stroke();
          ctx.strokeStyle = btRgba([125, 211, 252], wa * 0.38);
          ctx.lineWidth = 0.85;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(232,244,255,' + (wa * 0.62).toFixed(3) + ')';
          ctx.lineWidth = 0.42;
          ctx.stroke();
        }
      }

      // Smooth sub-pixel flowing anamorphic flares along Sacred Timeline (eliminates 6.9 FPS discrete jumping!)
      for (let k = 0; k < 3; k++) {
        const frac = (timeSec * 0.075 + k * 0.333) % 1;
        const sp = btSamplePolyline(spinePts, frac);
        btDrawAnamorphicFlare(ctx, sp.x, sp.y, 118, 11, [125, 211, 252], 0.50);
      }
      ctx.restore();

      // 3. Determine Focus / Hover Highlight Family
      const activeFocusSessKey = (btState.hoveredHit && btState.hoveredHit.sessKey) || btState.focusedSessKey || (btState.selectedKey && model.itemMap.get(btState.selectedKey)?.sessKey) || null;
      const focusSet = activeFocusSessKey ? btComputeRelatedSessions(activeFocusSessKey) : new Set();
      if (btState.hoveredHit?.kind === 'arc' && btState.hoveredHit.item?.linkedSessKeys) {
        for (const k of btState.hoveredHit.item.linkedSessKeys) focusSet.add(k);
      }

      // 4. Cross-Machine Handoff Arcs
      btState.lastArcs = [];
      for (const arc of model.arcs) {
        const x1 = btUToScreenX(arc.fromU);
        const x2 = btUToScreenX(arc.toU);
        if (Math.max(x1, x2) < -60 || Math.min(x1, x2) > sw + 60) continue;
        const y1 = btSpineYAtU(arc.fromU, sh, timeSec);
        const y2 = btSpineYAtU(arc.toU, sh, timeSec);
        const depth = Math.min(92, Math.max(46, 42 + Math.abs(x2 - x1) * 0.06));
        const isLit = btState.hoveredHit?.kind === 'arc' && btState.hoveredHit.item?.itemKey === arc.id;
        const isDimmed = focusSet.size > 0 && !isLit && !focusSet.has(arc.fromKey) && !focusSet.has(arc.toKey);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.setLineDash([5, 5]);
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(x1 + (x2 - x1) * 0.2, y1 + depth, x2 - (x2 - x1) * 0.2, y2 + depth, x2, y2);
        ctx.strokeStyle = btRgba([34, 211, 238], isDimmed ? 0.14 : (isLit ? 0.92 : 0.56));
        ctx.lineWidth = isLit ? 2.1 : 1.3;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        btState.lastArcs.push({ arc, x1, y1, x2, y2, depth });
      }

      // 5. Render All Slender Open Branches & Soft River-Thickening Converged Ribbons
      const geoMap = new Map();
      btState.lastGeos = [];
      btState.lastEvents = [];
      const pendingLabels = [];

      for (const s of model.sessions) {
        const parentGeo = s.parentKey ? geoMap.get(s.parentKey) : null;
        const geo = btMakeBranchGeo(s, sh, timeSec, parentGeo);
        geoMap.set(s.key, geo);

        if (geo.endX < -100 || geo.startX > sw + 100) continue;

        const pts = geo.samplePts(s.depth > 0 ? 24 : 38);
        geo.pts = pts;
        btState.lastGeos.push(geo);

        const isLit = focusSet.has(s.key);
        const isDimmed = focusSet.size > 0 && !isLit;
        const alphaMult = isDimmed ? 0.18 : (isLit ? 1.18 : 0.94);

        btDrawBranchStrand(ctx, geo, pts, sh, sw, timeSec, curNow, alphaMult);

        // Inline subagent tendrils (hide gently when parent converges tightly)
        if (geo.converged < 0.85) {
          for (const isub of (s.inlineSubEntries || [])) {
            const sx = btUToScreenX(isub.startU);
            const ex = Math.max(sx + 24, btUToScreenX(isub.endU));
            if (ex < -40 || sx > sw + 40) continue;
            const sy = geo.yAtU(isub.startU);
            const ey = Math.max(36, Math.min(sh - BT_RULER_H - 32, sy + isub.dir * isub.reach * (1 - geo.converged * 0.7)));
            const subPts = [];
            for (let k = 0; k <= 12; k++) {
              const p = k / 12;
              subPts.push({ p, u: isub.startU + p * (isub.endU - isub.startU), x: sx + (ex - sx) * p, y: sy + (ey - sy) * btSmoothstep(p) });
            }
            const subFakeGeo = {
              s: { depth: 1, huePrimary: [192, 132, 252], hueAccent: [125, 211, 252], seedPhase: isub.startU, isLive: false, lightningClusters: null },
              arch: geo.arch, del: geo.del, converged: geo.converged, parentGeo: geo
            };
            btDrawBranchStrand(ctx, subFakeGeo, subPts, sh, sw, timeSec, curNow, alphaMult * (1 - geo.converged * 0.5));
            btState.lastEvents.push({ item: isub.item, sessKey: s.key, x: subPts[subPts.length - 1].x, y: subPts[subPts.length - 1].y, isSubTip: true });
          }
        }

        // Batched ambient drifting cosmic dust motes (2 fill calls per branch instead of 12!)
        if (!isDimmed && geo.converged < 0.75) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const mFade = (1 - geo.converged) * alphaMult * (0.38 + 0.16 * Math.sin(timeSec * 1.9 + s.seedPhase));
          const speedScale = s.isLive ? 1 : 0.22;
          for (let bucket = 0; bucket < 2; bucket++) {
            ctx.beginPath();
            let anyMote = false;
            for (let mi = 0; mi < s.motes.length; mi++) {
              const m = s.motes[mi];
              if ((m.isAccent ? 1 : 0) !== bucket) continue;
              const mp = (m.u + timeSec * m.speed * speedScale) % 1;
              const mu = s.startU + mp * geo.spanU;
              const mx = btUToScreenX(mu);
              if (mx < -16 || mx > sw + 16) continue;
              const my = geo.yAtU(mu) + m.offsetY * (0.35 + mp * 0.65);
              ctx.moveTo(mx + m.size, my);
              ctx.arc(mx, my, m.size, 0, Math.PI * 2);
              anyMote = true;
            }
            if (anyMote) {
              ctx.fillStyle = btRgba(bucket === 1 ? s.hueAccent : s.huePrimary, mFade);
              ctx.fill();
            }
          }
          ctx.restore();
        }

        // Solid causal event dots: hidden ("光溜溜") when zoom < 115% EXCEPT error sparks (on open branches), memory diamonds & hovered/selected!
        for (const evItem of s.eventItems) {
          const ex = btUToScreenX(evItem.u);
          if (ex < -20 || ex > sw + 20) continue;
          const ey = geo.yAtU(evItem.u);
          const isHovEv = btState.hoveredHit?.kind === 'event' && btState.hoveredHit.item?.itemKey === evItem.itemKey;
          const isSelEv = btState.selectedKey === evItem.itemKey;
          const hasMem = evItem.memLinks && evItem.memLinks.length > 0;
          btState.lastEvents.push({ item: evItem, sessKey: s.key, x: ex, y: ey });

          if (hasMem && geo.del < 0.6) {
            const hasPub = evItem.memLinks.some(l => l.status === 'published');
            ctx.save();
            ctx.translate(ex, ey - 9);
            ctx.rotate(Math.PI / 4);
            ctx.fillStyle = hasPub ? '#6ee7b7' : '#fcd34d';
            ctx.globalAlpha = isDimmed ? 0.22 : 0.88;
            ctx.fillRect(-2.4, -2.4, 4.8, 4.8);
            ctx.restore();
          }

          if ((evItem.isErr && geo.converged < 0.65) || showAllDots || isHovEv || isSelEv) {
            ctx.save();
            if (evItem.isErr && geo.del < 0.6) {
              ctx.globalCompositeOperation = 'lighter';
              btDrawAnamorphicFlare(ctx, ex, ey, 11, 11, [244, 63, 94], Math.min(1, alphaMult), 'err');
            }
            ctx.globalCompositeOperation = 'source-over';
            ctx.beginPath();
            ctx.arc(ex, ey, evItem.isErr ? 4.0 : (isHovEv || isSelEv ? 5.0 : 3.6), 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(4, 10, 24, ' + (0.88 * Math.min(1, alphaMult)).toFixed(3) + ')';
            ctx.fill();

            if (evItem.isLocal) {
              ctx.beginPath();
              ctx.setLineDash([2, 2]);
              ctx.arc(ex, ey, 5.8, 0, Math.PI * 2);
              ctx.strokeStyle = 'rgba(245,158,11,0.82)';
              ctx.lineWidth = 1.1;
              ctx.stroke();
              ctx.setLineDash([]);
            }
            if (isHovEv || isSelEv) {
              ctx.beginPath();
              ctx.arc(ex, ey, 7.0, 0, Math.PI * 2);
              ctx.strokeStyle = 'rgba(125,211,252,0.96)';
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(ex, ey, evItem.isErr ? 2.6 : (isHovEv || isSelEv ? 3.0 : 2.2), 0, Math.PI * 2);
            ctx.fillStyle = evItem.isErr
              ? '#fb7185'
              : (geo.arch > 0.5 ? '#a7f3d0' : (geo.del > 0.5 ? '#fbcfe8' : (s.depth > 0 ? '#e9d5ff' : '#e0f2fe')));
            ctx.fill();
            ctx.restore();
          }
        }

        // Queue collision-free dark-frosted capsule label
        if (geo.endX > 18 && geo.startX < sw - 18) {
          const anchorFrac = geo.converged > 0.5 ? 0.5 : 0.72;
          let anchorPt = pts[Math.floor(pts.length * anchorFrac)];
          if (anchorPt.x < 42 || anchorPt.x > sw - 150) {
            const visPts = pts.filter(p => p.x >= 44 && p.x <= sw - 150);
            if (visPts.length) anchorPt = visPts[Math.floor(visPts.length * 0.56)];
          }
          if (anchorPt && anchorPt.x >= 16 && anchorPt.x <= sw - 20) {
            pendingLabels.push({
              s, geo, pt: anchorPt, isLit, isDimmed,
              priority: (isLit ? 1000 : 0) + (s.isLive && s.lifecycle === 'open' ? 200 : 0) + s.events.length
            });
          }
        }
      }

      // 6. Published Snapshot Milestones on Sacred Timeline (sprite halo + non-overlapping label stagger)
      btState.lastMilestones = [];
      let lastMsLblX = -999;
      let msRow = 0;
      for (const ms of model.milestones) {
        const mx = btUToScreenX(ms.u);
        if (mx < -24 || mx > sw + 24) continue;
        const my = btSpineYAtU(ms.u, sh, timeSec);
        const isHovM = btState.hoveredHit?.kind === 'milestone' && btState.hoveredHit.item?.itemKey === ms.itemKey;
        btState.lastMilestones.push({ item: ms, x: mx, y: my });

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const mr = isHovM ? 18 : 13;
        btDrawAnamorphicFlare(ctx, mx, my, mr, mr, [74, 212, 168], 1, 'milestone');

        ctx.globalCompositeOperation = 'source-over';
        ctx.translate(mx, my);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = '#06131f';
        ctx.strokeStyle = '#6ee7b7';
        ctx.lineWidth = isHovM ? 2.1 : 1.6;
        ctx.fillRect(-4.6, -4.6, 9.2, 9.2);
        ctx.strokeRect(-4.6, -4.6, 9.2, 9.2);
        ctx.restore();

        if (mx - lastMsLblX < 48) msRow = (msRow + 1) % 2;
        else msRow = 0;
        lastMsLblX = mx;

        ctx.save();
        ctx.font = '600 10px ui-monospace, Consolas, monospace';
        ctx.fillStyle = '#a7f3d0';
        ctx.textAlign = 'center';
        ctx.fillText(ms.label, mx, my + 19 + msRow * 12);
        ctx.restore();
      }

      // 7. Render Collision-Free Frosted Micro-Labels (with cached measureText width!)
      pendingLabels.sort((a, b) => b.priority - a.priority);
      const placedRects = [];
      const maxLabels = 16;
      let drawnLabels = 0;
      for (const item of pendingLabels) {
        if (drawnLabels >= maxLabels && !item.isLit) continue;
        const { s, geo, pt, isLit, isDimmed } = item;
        const durStr = s.events.length > 1 ? btFmtDur(Math.max(1000, s.lastMs - s.firstMs)) : '1 步';
        const stateTag = geo.arch > 0.5
          ? ' · 已归档'
          : (geo.del > 0.5 ? ' · 软删除' : (s.isLive ? (s.stateKey === 'PENDING' ? ' · PENDING' : ' · LIVE') : ''));
        const text = s.shortLabel + ' · ' + durStr + stateTag;
        const fontStr = (s.depth > 0 ? '500 10.5px' : '600 11px') + ' -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.save();
        ctx.font = fontStr;
        if (s._lblKey !== text || s._lblFont !== fontStr) {
          s._lblKey = text;
          s._lblFont = fontStr;
          s._lblW = ctx.measureText(text).width;
        }
        const tw = s._lblW;
        const pw = tw + 22 + (s.sessMemLinks.length > 0 && geo.del < 0.5 ? 10 : 0);
        const ph = 20;

        let bx = geo.converged > 0.5 ? (pt.x - pw * 0.5) : (s.dir < 0 ? (pt.x - pw * 0.72) : (pt.x - pw * 0.88));
        bx = Math.max(10, Math.min(sw - pw - 10, bx));
        const extraPush = geo.converged > 0.5 ? (28 + (s.hugSlot || 0) * 24) : 16;
        let by = s.dir < 0 ? (pt.y - ph - extraPush) : (pt.y + extraPush);
        by = Math.max(42, Math.min(sh - BT_RULER_H - ph - 8, by));

        let collided = false;
        for (const r of placedRects) {
          if (bx < r.x + r.w + 6 && bx + pw + 6 > r.x && by < r.y + r.h + 4 && by + ph + 4 > r.y) {
            by += (s.dir < 0 ? -(ph + 6) : (ph + 6));
            by = Math.max(42, Math.min(sh - BT_RULER_H - ph - 8, by));
          }
        }
        for (const r of placedRects) {
          if (bx < r.x + r.w + 4 && bx + pw + 4 > r.x && by < r.y + r.h + 2 && by + ph + 2 > r.y) {
            collided = true;
            break;
          }
        }
        if (collided && !isLit) { ctx.restore(); continue; }

        placedRects.push({ x: bx, y: by, w: pw, h: ph });
        drawnLabels += 1;

        const accentRgb = geo.arch > 0.5 ? BT_ARCHIVED_RGB_B : (geo.del > 0.5 ? BT_DELETED_RGB_B : s.huePrimary);
        ctx.globalAlpha = isDimmed ? 0.24 : (isLit ? 1.0 : 0.92);
        ctx.beginPath();
        ctx.moveTo(pt.x, pt.y);
        ctx.lineTo(bx + Math.min(pw * 0.5, Math.max(12, pt.x - bx)), s.dir < 0 ? (by + ph) : by);
        ctx.strokeStyle = btRgba(accentRgb, 0.36);
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = isLit ? 'rgba(9, 20, 42, 0.90)' : 'rgba(5, 11, 24, 0.78)';
        ctx.strokeStyle = geo.arch > 0.5
          ? 'rgba(110,231,183,0.40)'
          : (geo.del > 0.5 ? 'rgba(244,155,172,0.40)' : (isLit ? btRgba(s.huePrimary, 0.68) : 'rgba(148,163,184,0.22)'));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, pw, ph, 5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = geo.arch > 0.5 ? '#6ee7b7' : (geo.del > 0.5 ? '#f49bac' : (s.isLive ? '#7dd3fc' : btRgba(s.huePrimary, 0.95)));
        ctx.beginPath();
        ctx.arc(bx + 9, by + ph / 2, 2.5, 0, Math.PI * 2);
        ctx.fill();

        if (s.sessMemLinks.length > 0 && geo.del < 0.5) {
          const hasPub = s.sessMemLinks.some(l => l.status === 'published');
          ctx.save();
          ctx.translate(bx + pw - 9, by + ph / 2);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = hasPub ? '#6ee7b7' : '#fcd34d';
          ctx.fillRect(-2.4, -2.4, 4.8, 4.8);
          ctx.restore();
        }

        ctx.fillStyle = isLit ? '#ffffff' : (geo.arch > 0.5 ? '#d1fae5' : (geo.del > 0.5 ? '#fecdd3' : '#e2e8f0'));
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + 16, by + ph / 2 + 0.5);
        ctx.restore();
      }

      // 8. Glass Bottom Time Axis Ruler (batched minor + major ticks!)
      const rulerTop = sh - BT_RULER_H;
      ctx.save();
      ctx.fillStyle = 'rgba(4, 9, 20, 0.90)';
      ctx.fillRect(0, rulerTop, sw, BT_RULER_H);
      ctx.beginPath();
      ctx.moveTo(0, rulerTop);
      ctx.lineTo(sw, rulerTop);
      ctx.strokeStyle = 'rgba(125,211,252,0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();

      if (tickSpec.minor * pxPerU >= 14) {
        ctx.beginPath();
        let anyMinor = false;
        for (const seg of model.activeSegments) {
          const sx1 = btTimeToScreenX(seg.startMs);
          const sx2 = btTimeToScreenX(seg.endMs);
          if (sx2 < 0 || sx1 > sw) continue;
          const firstMin = Math.ceil((seg.startMs - tzOffsetMs) / minorMs) * minorMs + tzOffsetMs;
          for (let t = firstMin; t <= seg.endMs; t += minorMs) {
            const mx = btTimeToScreenX(t);
            if (mx < 0 || mx > sw) continue;
            ctx.moveTo(mx, rulerTop);
            ctx.lineTo(mx, rulerTop + 5);
            anyMinor = true;
          }
        }
        if (anyMinor) {
          ctx.strokeStyle = 'rgba(148,163,184,0.28)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }

      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let anyNormMaj = false;
      for (const tk of majorTicks) {
        if (!tk.showDay) { ctx.moveTo(tk.x, rulerTop); ctx.lineTo(tk.x, rulerTop + 8); anyNormMaj = true; }
      }
      if (anyNormMaj) { ctx.strokeStyle = 'rgba(148,163,184,0.48)'; ctx.stroke(); }

      ctx.beginPath();
      let anyDayMaj = false;
      for (const tk of majorTicks) {
        if (tk.showDay) { ctx.moveTo(tk.x, rulerTop); ctx.lineTo(tk.x, rulerTop + 8); anyDayMaj = true; }
      }
      if (anyDayMaj) { ctx.strokeStyle = 'rgba(226,232,240,0.72)'; ctx.stroke(); }

      ctx.font = '500 10.5px ui-monospace, Consolas, monospace';
      ctx.textBaseline = 'middle';
      for (const tk of majorTicks) {
        ctx.fillStyle = tk.showDay ? '#e2e8f0' : '#94a3b8';
        ctx.fillText(tk.lbl, tk.x + 5, rulerTop + 17);
      }

      for (const gap of model.idleGaps) {
        const midX = (btUToScreenX(gap.u1) + btUToScreenX(gap.u2)) / 2;
        if (midX < 28 || midX > sw - 28) continue;
        const mins = Math.round(gap.dtSec / 60);
        const gapLbl = mins >= 120 ? ('// ' + (mins / 60).toFixed(1).replace(/\\.0$/, '') + 'h') : ('// ' + mins + 'm');
        ctx.font = '500 9.5px ui-monospace, Consolas, monospace';
        ctx.fillStyle = '#64748b';
        ctx.textAlign = 'center';
        ctx.fillText(gapLbl, midX, rulerTop + 17);
        ctx.textAlign = 'left';
      }
      ctx.restore();

      // 9. Live Vertical Alignment Crosshair Beam down to Bottom Time Ruler
      if (btState.pointerX !== null && !btState.dragMoved) {
        const snapped = (btState.hoveredHit && (btState.hoveredHit.kind === 'event' || btState.hoveredHit.kind === 'milestone')) ? btState.hoveredHit : null;
        const cx = snapped ? snapped.x : btState.pointerX;
        const cms = snapped && Number.isFinite(snapped.item?.ms) ? snapped.item.ms : btScreenXToTime(cx);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([3, 3]);
        ctx.moveTo(cx, 12);
        ctx.lineTo(cx, rulerTop);
        ctx.strokeStyle = 'rgba(125,211,252,0.52)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        const lbl = formatShortTime(new Date(cms).toISOString());
        ctx.font = '600 10px ui-monospace, Consolas, monospace';
        const pw = Math.max(92, ctx.measureText(lbl).width + 14);
        const px = Math.max(4, Math.min(sw - pw - 4, cx - pw / 2));
        ctx.fillStyle = 'rgba(11, 24, 48, 0.96)';
        ctx.strokeStyle = 'rgba(56,189,248,0.72)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(px, rulerTop + 5, pw, 20, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, px + pw / 2, rulerTop + 15.5);
        ctx.restore();
      }

      // Run throttled pointer hit-test at most once per animation frame (eliminates 1000Hz pointermove DOM thrash!)
      btProcessPendingHover();

      btRenderMinimap(sw);

      if (shouldRun) btState.rafId = requestAnimationFrame(btDrawFrame);
    }

    function btRenderMinimap(sw) {
      const mCanvas = document.getElementById('btMinimapCanvas');
      const thumb = document.getElementById('btMinimapThumb');
      const model = btState.model;
      if (!mCanvas || !thumb || !model) return;
      const mw = btState.miniW || 1000;
      const mh = btState.miniH || 34;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const targetW = Math.round(mw * dpr);
      const targetH = Math.round(mh * dpr);
      if (btState.miniDirty || mCanvas.width !== targetW || mCanvas.height !== targetH) {
        btState.miniDirty = false;
        mCanvas.width = targetW;
        mCanvas.height = targetH;
        const mc = mCanvas.getContext('2d');
        mc.setTransform(dpr, 0, 0, dpr, 0, 0);
        mc.clearRect(0, 0, mw, mh);
        mc.globalCompositeOperation = 'lighter';
        mc.strokeStyle = 'rgba(224,242,254,0.48)';
        mc.lineWidth = 1.6;
        mc.beginPath();
        mc.moveTo(0, mh * 0.56);
        mc.lineTo(mw, mh * 0.56);
        mc.stroke();
        for (const s of model.sessions) {
          const x1 = (s.startU / model.totalU) * mw;
          const x2 = Math.max(x1 + 3, (s.endU / model.totalU) * mw);
          const y1 = mh * 0.56;
          if (s.lifecycle === 'archived' || s.lifecycle === 'deleted') {
            mc.strokeStyle = s.lifecycle === 'archived' ? 'rgba(110,231,183,0.72)' : 'rgba(244,155,172,0.68)';
            mc.lineWidth = 2.6;
            mc.beginPath();
            mc.moveTo(x1, y1 + s.dir * 2.5);
            mc.lineTo(x2, y1 + s.dir * 2.5);
            mc.stroke();
          } else {
            const y2 = y1 + s.dir * (s.depth > 0 ? 13 : 10);
            mc.strokeStyle = btRgba(s.huePrimary, 0.72);
            mc.lineWidth = 1.3;
            mc.beginPath();
            mc.moveTo(x1, y1);
            mc.quadraticCurveTo((x1 + x2) / 2, y1 + s.dir * 3, x2, y2);
            mc.stroke();
          }
        }
      }
      const visU = sw / btGetPxPerU();
      const leftRatio = Math.max(0, Math.min(1, btState.viewLeftU / model.totalU));
      const widthRatio = Math.max(0.03, Math.min(1, visU / model.totalU));
      const wPx = Math.min(mw, Math.max(26, widthRatio * mw));
      const lPx = Math.min(mw - wPx, leftRatio * mw);
      if (Math.abs(lPx - btState.lastMiniL) >= 0.25) {
        btState.lastMiniL = lPx;
        thumb.style.transform = 'translate3d(' + lPx.toFixed(1) + 'px, 0, 0)';
      }
      if (Math.abs(wPx - btState.lastMiniW) >= 0.25) {
        btState.lastMiniW = wPx;
        thumb.style.width = wPx.toFixed(1) + 'px';
      }
    }

    function btSyncAnimLoop() {
      const shouldRun = currentTab === 'events' && eventsViewMode === 'branch' && !document.hidden;
      if (shouldRun && !btState.rafId) {
        btMeasureStage();
        btState.miniDirty = true;
        btState.lastMiniL = -9999;
        btState.lastMiniW = -9999;
        btState.lastFrameNow = performance.now();
        btState.rafId = requestAnimationFrame(btDrawFrame);
      } else if (!shouldRun && btState.rafId) {
        cancelAnimationFrame(btState.rafId);
        btState.rafId = null;
      }
    }

    /* ==================== Hit Testing, Popover, Selection Drawer & Lifecycle Actions ==================== */
    function btDistToSegment(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1, dy = y2 - y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) return Math.hypot(px - x1, py - y1);
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }

    function btHitTest(mx, my) {
      for (const m of btState.lastMilestones) {
        if (Math.hypot(mx - m.x, my - m.y) < 12) {
          return { kind: 'milestone', item: m.item, x: m.x, y: m.y, sessKey: null };
        }
      }
      let bestEv = null, bestEvDist = 11;
      for (const ev of btState.lastEvents) {
        const d = Math.hypot(mx - ev.x, my - ev.y);
        if (d < bestEvDist) { bestEvDist = d; bestEv = ev; }
      }
      if (bestEv) return { kind: 'event', item: bestEv.item, x: bestEv.x, y: bestEv.y, sessKey: bestEv.sessKey };

      let bestGeo = null, bestDist = 14;
      for (const geo of btState.lastGeos) {
        const pts = geo.pts || [];
        for (let i = 1; i < pts.length; i++) {
          const d = btDistToSegment(mx, my, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
          if (d < bestDist) { bestDist = d; bestGeo = geo; }
        }
      }
      if (bestGeo) return { kind: 'branch', item: bestGeo.s.sessItem, geo: bestGeo, sessKey: bestGeo.s.key };

      for (const a of btState.lastArcs) {
        const midX = (a.x1 + a.x2) * 0.5;
        const midY = (a.y1 + a.y2) * 0.5 + a.depth * 0.75;
        if (Math.hypot(mx - midX, my - midY) < 18) {
          return { kind: 'arc', item: a.arc.item, sessKey: a.arc.toKey };
        }
      }
      return null;
    }

    function btShowPopover(item, px, py) {
      const pop = document.getElementById('btPopover');
      const stage = document.getElementById('btStage');
      if (!pop || !stage || !item) return;
      const key = item.itemKey || (item.title + '|' + item.time);
      if (btState.lastPopoverKey !== key) {
        btState.lastPopoverKey = key;
        document.getElementById('btPopDot').style.background = item.color || 'var(--accent)';
        document.getElementById('btPopKind').textContent = item.kind || '';
        const stEl = document.getElementById('btPopStatus');
        stEl.className = 'badge ' + (item.statusCls || '');
        stEl.textContent = item.statusLabel || '';
        document.getElementById('btPopTitle').textContent = item.title || '';
        document.getElementById('btPopSummary').textContent = item.summary || '';

        const memBox = document.getElementById('btPopMemLinks');
        if (memBox) {
          if (item.memLinks && item.memLinks.length > 0) {
            memBox.classList.remove('hidden');
            memBox.innerHTML = item.memLinks.slice(0, 3).map(l =>
              '<span class="badge ' + (l.status === 'published' ? 'ok' : 'warn') + '">' +
                ico('book', 'sm') + esc(clipText(l.targetPath, 34)) +
              '</span>'
            ).join('');
          } else {
            memBox.classList.add('hidden');
            memBox.innerHTML = '';
          }
        }

        const toolsBox = document.getElementById('btPopTools');
        toolsBox.innerHTML = (item.tools && item.tools.length)
          ? item.tools.map(t => '<span class="badge mono">' + esc(t) + '</span>').join('')
          : '';
        toolsBox.classList.toggle('hidden', !(item.tools && item.tools.length));
        document.getElementById('btPopMachine').textContent = item.machineId || '-';
        document.getElementById('btPopModel').textContent = item.modelId || '-';
        document.getElementById('btPopTime').textContent = item.time || '-';
        document.getElementById('btPopDur').textContent = item.durationText || '-';
        document.getElementById('btPopFooter').textContent = item.footer || '';
        pop.classList.add('show');
        btState.popW = pop.offsetWidth || 332;
        btState.popH = pop.offsetHeight || 185;
      } else {
        pop.classList.add('show');
      }
      btPositionPopover(px, py);
    }

    function btPositionPopover(px, py) {
      const pop = document.getElementById('btPopover');
      if (!pop || !Number.isFinite(px) || !Number.isFinite(py)) return;
      const sw = btState.stageW || 1000;
      const sh = btState.stageH || 520;
      const pw = btState.popW || 332;
      const ph = btState.popH || 185;
      let left = px + 16;
      let top = py - ph / 2;
      if (left + pw > sw - 10) left = px - pw - 16;
      if (left < 10) left = 10;
      if (top < 10) top = 10;
      if (top + ph > sh - BT_RULER_H - 8) top = sh - BT_RULER_H - ph - 8;
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
    }

    function btHidePopover() {
      btState.lastPopoverKey = null;
      document.getElementById('btPopover')?.classList.remove('show');
    }

    function btRenderLifecycleButtonsHtml(sess) {
      if (!sess) return '';
      const lc = sess.lifecycle || 'open';
      const mAttr = ' data-machine-id="' + esc(sess.machineId) + '" data-session-id="' + esc(sess.sessionId) + '"';
      return '<div class="row" style="gap:6px">' +
        (lc !== 'archived'
          ? '<button type="button" class="btn ok sm" data-action="bt-set-lifecycle" data-state="archived"' + mAttr + ' title="将本分支（及子代理）标记为已归档并贴轴收束">' + ico('archive', 'sm') + '<span>归档收束</span></button>'
          : '') +
        (lc !== 'deleted'
          ? '<button type="button" class="btn danger sm" data-action="bt-set-lifecycle" data-state="deleted"' + mAttr + ' title="软删除（剪枝）：不再参与睡眠蒸馏与记忆检索，保留审计与恢复入口">' + ico('trash', 'sm') + '<span>软删除收束</span></button>'
          : '') +
        (lc !== 'open'
          ? '<button type="button" class="btn ghost sm" data-action="bt-set-lifecycle" data-state="open"' + mAttr + ' title="恢复为发散状态并重新参与蒸馏与检索">' + ico('undo', 'sm') + '<span>恢复发散</span></button>'
          : '') +
      '</div>';
    }

    function btSelectItem(item) {
      if (!item) return;
      btState.selectedKey = item.itemKey;
      const drawer = document.getElementById('branchDetailDrawer');
      if (!drawer) return;
      const sess = item.sessKey ? btState.model?.sessMap?.get(item.sessKey) : null;
      const lc = sess?.lifecycle || 'open';
      const lcBadge = lc === 'archived'
        ? '<span class="badge ok">已归档 · 贴轴收束</span>'
        : lc === 'deleted'
          ? '<span class="badge danger">软删除 · 贴轴收束</span>'
          : '<span class="badge ' + esc(item.statusCls || '') + '">' + esc(item.statusLabel || '') + '</span>';

      if (item.env) {
        drawer.classList.remove('hidden');
        drawer.innerHTML =
          '<div class="card" style="border-color:var(--border-strong)">' +
            '<div class="card-header" style="margin-bottom:8px">' +
              '<div class="row" style="gap:8px">' +
                '<strong class="inline-flex">' + ico('git-branch', 'sm') + '<span>节点详情：' + esc(item.title) + '</span></strong>' +
                lcBadge +
                (sess?.lifecycleNote ? '<span class="muted">' + esc(sess.lifecycleNote) + '</span>' : '') +
              '</div>' +
              '<div class="row" style="gap:6px">' +
                btRenderLifecycleButtonsHtml(sess) +
                '<button type="button" class="btn ghost sm" data-action="close-branch-detail">' + ico('x', 'sm') + '<span>收起</span></button>' +
              '</div>' +
            '</div>' +
            renderEventCardHtml(item.env) +
          '</div>';
      } else {
        drawer.classList.remove('hidden');
        drawer.innerHTML =
          '<div class="card">' +
            '<div class="between">' +
              '<strong class="inline-flex">' + ico('book', 'sm') + '<span>' + esc(item.title) + '</span></strong>' +
              '<div class="row">' +
                '<button type="button" class="btn sm" data-action="switch-tab" data-tab="published">前往记忆库查看</button>' +
                '<button type="button" class="btn ghost sm" data-action="close-branch-detail">收起</button>' +
              '</div>' +
            '</div>' +
            '<div class="muted" style="margin-top:6px">' + esc(item.summary) + ' · ' + esc(item.time) + '</div>' +
          '</div>';
      }
    }

    function btApplyLifecycleRecordsLocal(records) {
      if (!Array.isArray(records) || records.length === 0) return;
      const now = performance.now();
      if (!lastEventsPayload.sessionLifecycles) lastEventsPayload.sessionLifecycles = {};
      for (const rec of records) {
        if (!rec || !rec.sessionKey) continue;
        lastEventsPayload.sessionLifecycles[rec.sessionKey] = rec;
        const s = btState.model?.sessMap?.get(rec.sessionKey);
        if (!s) continue;
        const changed = s.lifecycle !== rec.state;
        s.lifecycle = rec.state;
        s.lifecycleNote = rec.note || '';
        s.targetArchive = rec.state === 'archived' ? 1 : 0;
        s.targetDelete = rec.state === 'deleted' ? 1 : 0;
        if (changed && (rec.state === 'archived' || rec.state === 'deleted')) {
          s.shockStartMs = now;
          s.shockKind = rec.state === 'archived' ? 'archive' : 'delete';
        }
        btRefreshSessionItemMeta(s);
      }
      btState.miniDirty = true;
      btUpdateLiveCounterBadge();
      btUpdateFocusPill();

      if (btState.selectedKey && btState.model) {
        const curItem = btState.model.itemMap.get(btState.selectedKey);
        if (curItem) btSelectItem(curItem);
      }
    }

    function btHandleLiveLifecycle(records) {
      btApplyLifecycleRecordsLocal(records);
    }

    async function btUpdateSessionLifecycle(machineId, sessionId, state) {
      if (!machineId || !sessionId || !state) return;
      const sessKey = machineId + '/' + sessionId;
      const cascadeSessionKeys = [];
      if ((state === 'archived' || state === 'deleted') && btState.model?.sessMap) {
        const stack = [sessKey];
        const visited = new Set([sessKey]);
        while (stack.length) {
          const k = stack.pop();
          const cur = btState.model.sessMap.get(k);
          if (!cur) continue;
          for (const child of (cur.children || [])) {
            if (!visited.has(child.key)) {
              visited.add(child.key);
              cascadeSessionKeys.push(child.key);
              stack.push(child.key);
            }
          }
        }
      }

      const { ok, data } = await api('/api/admin/sessions/lifecycle', {
        method: 'POST',
        body: JSON.stringify({ machineId, sessionId, state, cascadeSessionKeys })
      });
      if (!ok) return showToast('更新分支状态失败：' + (data.error || ''), 'err');
      btApplyLifecycleRecordsLocal(data.records || (data.record ? [data.record] : []));
      const msg = state === 'archived'
        ? '已归档收束至神圣时间线' + (cascadeSessionKeys.length ? '（含 ' + cascadeSessionKeys.length + ' 条子代理）' : '')
        : state === 'deleted'
          ? '已软删除并贴轴收束（后续睡眠蒸馏与检索将自动跳过）'
          : '已恢复分支发散状态';
      showToast(msg, 'ok');
    }

    function clearBranchSelection() {
      btState.selectedKey = null;
      const drawer = document.getElementById('branchDetailDrawer');
      if (drawer) { drawer.classList.add('hidden'); drawer.innerHTML = ''; }
    }

    async function btFocusEventKey(machineId, sessionId, eventId) {
      const targetKey = 'ev:' + machineId + '/' + sessionId + '/' + eventId;
      let item = btState.model?.itemMap?.get(targetKey);
      if (!item) {
        const { ok, data } = await api('/api/admin/raw/' + encodeURIComponent(machineId) + '/' + encodeURIComponent(sessionId) + '/' + encodeURIComponent(eventId));
        if (ok && data?.event) {
          const exists = lastEventsPayload.events.some(x => x.event.idempotencyKey === data.event.idempotencyKey);
          if (!exists) {
            lastEventsPayload.events = [...lastEventsPayload.events, data];
            renderBranchTimeline(lastEventsPayload.events, lastEventsPayload.revisions, lastEventsPayload.nodes, lastEventsPayload.serverTime, { preserveViewport: false });
          }
          item = btState.model?.itemMap?.get(targetKey);
        }
      }
      if (!item) {
        showToast('未在当前神圣时间线中找到事件：' + machineId + '/' + sessionId + '/' + eventId, 'err');
        return;
      }
      const stage = document.getElementById('btStage');
      const sw = stage?.clientWidth || 1000;
      const targetZoom = Math.max(1.4, btState.zoom);
      const pxPerU = btState.model.basePxPerU * targetZoom;
      btState.focusedSessKey = item.sessKey || null;
      btUpdateFocusPill();
      btAnimateCameraTo(targetZoom, item.u - (sw / 2) / pxPerU, 360);
      btSelectItem(item);
      document.getElementById('branchTimelineCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    /* ==================== Stage Pointer, Wheel, Minimap & Resize Interactions ==================== */
    function btBindInteractions() {
      if (btState.bound) return;
      btState.bound = true;
      const stage = document.getElementById('btStage');
      const mini = document.getElementById('btMinimap');
      if (!stage || !mini) return;

      btMeasureStage();
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
          btMeasureStage();
          btState.miniDirty = true;
          btState.lastMiniL = -9999;
          btState.lastMiniW = -9999;
          if (currentTab === 'events' && eventsViewMode === 'branch') btClampAndApply(false);
        });
        ro.observe(stage);
        ro.observe(mini);
      }

      let dragActive = false, dragPointerId = null, startX = 0, startLeftU = 0, suppressClick = false;
      let stageRectCache = null;
      let stageRectTs = 0;
      const getStageRect = () => {
        const now = performance.now();
        if (!stageRectCache || now - stageRectTs > 180) {
          stageRectCache = stage.getBoundingClientRect();
          stageRectTs = now;
        }
        return stageRectCache;
      };

      stage.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('button')) return;
        btState.camAnim = null;
        dragActive = true;
        btState.dragMoved = false;
        dragPointerId = ev.pointerId;
        startX = ev.clientX;
        startLeftU = btState.viewLeftU;
        stageRectCache = stage.getBoundingClientRect();
        stageRectTs = performance.now();
      });

      stage.addEventListener('pointermove', (ev) => {
        if (dragActive) {
          const dx = ev.clientX - startX;
          if (!btState.dragMoved && Math.abs(dx) > 4) {
            btState.dragMoved = true;
            stage.classList.add('dragging');
            btHidePopover();
            try { stage.setPointerCapture(dragPointerId); } catch {}
          }
          if (btState.dragMoved) {
            btState.viewLeftU = startLeftU - dx / btGetPxPerU();
            btClampAndApply(true);
            return;
          }
        }

        const rect = getStageRect();
        btState.pointerX = ev.clientX - rect.left;
        btState.pointerY = ev.clientY - rect.top;
        btState.hoverDirty = true;
      });

      const endDrag = () => {
        if (btState.dragMoved) {
          suppressClick = true;
          setTimeout(() => { suppressClick = false; }, 60);
        }
        dragActive = false;
        btState.dragMoved = false;
        dragPointerId = null;
        stage.classList.remove('dragging');
      };
      stage.addEventListener('pointerup', endDrag);
      stage.addEventListener('pointercancel', endDrag);
      stage.addEventListener('pointerleave', () => {
        btState.pointerX = null;
        btState.pointerY = null;
        btState.hoveredHit = null;
        btState.hoverDirty = false;
        btHidePopover();
      });

      stage.addEventListener('click', (ev) => {
        if (suppressClick || ev.target.closest('button')) return;
        const rect = stage.getBoundingClientRect();
        const hit = btHitTest(ev.clientX - rect.left, ev.clientY - rect.top);
        if (!hit || !hit.item) return;

        if (hit.kind === 'branch' && hit.sessKey) {
          btFocusBranch(hit.sessKey, true);
          btSelectItem(hit.item);
        } else if (hit.kind === 'event') {
          if (btState.zoom < 1.15 && hit.sessKey) btFocusBranch(hit.sessKey, true);
          btSelectItem(hit.item);
        } else {
          btSelectItem(hit.item);
        }
      });

      stage.addEventListener('dblclick', (ev) => {
        if (ev.target.closest('button')) return;
        const rect = stage.getBoundingClientRect();
        if (!btHitTest(ev.clientX - rect.left, ev.clientY - rect.top)) btFitAll(true);
      });

      stage.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        btState.camAnim = null;
        if (ev.ctrlKey || ev.metaKey) {
          btZoomBy(ev.deltaY < 0 ? 1.24 : (1 / 1.24), ev.clientX);
        } else {
          const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
          btState.viewLeftU += delta / btGetPxPerU();
          btClampAndApply(true);
        }
      }, { passive: false });

      let miniDown = false;
      const scrubMini = (clientX) => {
        const model = btState.model;
        if (!model) return;
        btState.camAnim = null;
        const rect = mini.getBoundingClientRect();
        const sw = btState.stageW || 1000;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        btState.viewLeftU = ratio * model.totalU - (sw / 2) / btGetPxPerU();
        btClampAndApply(true);
      };
      mini.addEventListener('pointerdown', (ev) => {
        miniDown = true;
        try { mini.setPointerCapture(ev.pointerId); } catch {}
        scrubMini(ev.clientX);
      });
      mini.addEventListener('pointermove', (ev) => { if (miniDown) scrubMini(ev.clientX); });
      mini.addEventListener('pointerup', () => { miniDown = false; });

      window.addEventListener('resize', () => {
        stageRectCache = null;
        btMeasureStage();
        btState.miniDirty = true;
        btState.lastMiniL = -9999;
        btState.lastMiniW = -9999;
        if (currentTab === 'events' && eventsViewMode === 'branch') btClampAndApply(false);
      });
      window.addEventListener('scroll', () => { stageRectCache = null; }, { passive: true });
      document.addEventListener('visibilitychange', () => btSyncAnimLoop());
    }

    function renderBranchTimeline(events, revisions, nodes, serverTime, opts = {}) {
      btBindInteractions();
      const emptyEl = document.getElementById('btEmptyState');
      const canvas = document.getElementById('btCanvas');
      if (!canvas) return;

      const prevModel = btState.model;
      const prevAnchorMs = (opts.compensatePrepend && prevModel)
        ? prevModel.uToTime(btState.viewLeftU)
        : null;
      const prevPxPerU = (opts.compensatePrepend && prevModel) ? btGetPxPerU() : null;

      if (!events || events.length === 0) {
        if (emptyEl) emptyEl.classList.remove('hidden');
        document.getElementById('btStatsBadge').textContent = '0 条分支 · 0 节点';
        document.getElementById('btLiveBadge').classList.add('hidden');
        btState.model = null;
        btState.focusedSessKey = null;
        btUpdateFocusPill();
        btUpdateHistoryPill();
        btSyncAnimLoop();
        return;
      }
      if (emptyEl) emptyEl.classList.add('hidden');

      const model = btBuildModel(events, revisions, nodes, serverTime, prevModel);
      btState.model = model;
      btState.miniDirty = true;
      btState.minZoom = 0.18;
      btState.maxZoom = Math.max(16, Math.min(180, 42 / Math.max(0.01, model.basePxPerU)));

      document.getElementById('btStatsBadge').textContent =
        model.sessionsCount + ' 条分支' +
        (model.subagentCount > 0 ? '（含 ' + model.subagentCount + ' 子代理）' : '') +
        ' · ' + model.eventsCount + ' 因果节点';

      btUpdateLiveCounterBadge();

      if (opts.compensatePrepend && Number.isFinite(prevAnchorMs) && prevPxPerU) {
        btState.zoom = Math.max(btState.minZoom, Math.min(btState.maxZoom, prevPxPerU / model.basePxPerU));
        btState.viewLeftU = model.timeToU(prevAnchorMs);
        btClampAndApply(false);
      } else if (opts.preserveViewport && prevModel) {
        btClampAndApply(false);
      } else {
        btFitAll(false);
      }

      btUpdateFocusPill();
      btUpdateHistoryPill();
      btSyncAnimLoop();
    }

    function btEnsureEventsListRendered() {
      if (!btState.eventsListDirty) return;
      btState.eventsListDirty = false;
      const list = lastEventsPayload.events || [];
      const el = document.getElementById('eventsList');
      if (!el) return;
      el.innerHTML = list.length
        ? list.map(renderEventCardHtml).join('')
        : '<div class="card muted">当前筛选条件下暂无事件流水。</div>';
    }

    function setEventsViewMode(mode) {
      eventsViewMode = mode === 'list' ? 'list' : 'branch';
      document.getElementById('btnViewBranch')?.classList.toggle('active', eventsViewMode === 'branch');
      document.getElementById('btnViewList')?.classList.toggle('active', eventsViewMode === 'list');
      document.getElementById('branchTimelineCard')?.classList.toggle('hidden', eventsViewMode !== 'branch');
      document.getElementById('eventsList')?.classList.toggle('hidden', eventsViewMode !== 'list');
      if (eventsViewMode === 'list') {
        document.getElementById('branchDetailDrawer')?.classList.add('hidden');
        btEnsureEventsListRendered();
      } else if (lastEventsPayload.events) {
        btMeasureStage();
        renderBranchTimeline(lastEventsPayload.events, lastEventsPayload.revisions, lastEventsPayload.nodes, lastEventsPayload.serverTime, { preserveViewport: true });
      }
      btSyncAnimLoop();
    }

    function buildEventQueryParams(extra = {}) {
      const day = document.getElementById('filterDay')?.value || '';
      const machineId = document.getElementById('filterMachine')?.value || '';
      const agentType = document.getElementById('filterAgentType')?.value || '';
      const q = document.getElementById('filterSearch')?.value?.trim() || '';
      const qs = new URLSearchParams();
      if (day) qs.set('day', day);
      if (machineId) qs.set('machineId', machineId);
      if (agentType) qs.set('agentType', agentType);
      if (q) qs.set('q', q);
      if (eventFilters.onlyErrors) qs.set('onlyErrors', '1');
      if (eventFilters.onlyLocalOnly) qs.set('onlyLocalOnly', '1');
      if (eventFilters.onlyPendingLink) qs.set('onlyPendingLink', '1');
      if (extra.beforeSeq) qs.set('beforeSeq', String(extra.beforeSeq));
      qs.set('limit', String(extra.limit || 240));
      return qs;
    }

    function mergeMemoryLinks(target, incoming) {
      if (!incoming) return target;
      const mergeMap = (dst, src) => {
        for (const [k, arr] of Object.entries(src || {})) {
          if (!dst[k]) dst[k] = [];
          for (const item of arr) {
            if (!dst[k].some(x => x.proposalId === item.proposalId)) dst[k].push(item);
          }
        }
      };
      mergeMap(target.byEvent, incoming.byEvent);
      mergeMap(target.bySession, incoming.bySession);
      return target;
    }

    async function loadEvents() {
      const qs = buildEventQueryParams({ limit: 240 });
      const { ok, data } = await api('/api/admin/events?' + qs.toString());
      if (!ok) return showToast('加载事件失败', 'err');
      const list = data.events || [];
      lastEventsPayload = {
        events: list,
        revisions: data.revisions || [],
        nodes: data.nodes || overviewCache?.nodes || [],
        serverTime: data.serverTime || '',
        hasMore: Boolean(data.hasMore),
        oldestSeq: data.oldestSeq ?? null,
        memoryLinks: data.memoryLinks || { byEvent: {}, bySession: {} },
        sessionLifecycles: data.sessionLifecycles || {}
      };
      document.getElementById('eventsCountInfo').textContent =
        '已加载 ' + list.length + ' 条事件' + (lastEventsPayload.hasMore ? '（左拖可续载更早历史）' : '');
      btState.eventsListDirty = true;
      if (eventsViewMode === 'list') btEnsureEventsListRendered();
      clearBranchSelection();
      if (eventsViewMode === 'branch') {
        renderBranchTimeline(lastEventsPayload.events, lastEventsPayload.revisions, lastEventsPayload.nodes, lastEventsPayload.serverTime);
      }
    }

    async function loadOlderEvents() {
      if (btState.loadingOlder || !lastEventsPayload.hasMore || !lastEventsPayload.oldestSeq) return;
      btState.loadingOlder = true;
      btUpdateHistoryPill();
      try {
        const qs = buildEventQueryParams({ beforeSeq: lastEventsPayload.oldestSeq, limit: 160 });
        const { ok, data } = await api('/api/admin/events?' + qs.toString());
        if (!ok) return;
        const incoming = data.events || [];
        const existingKeys = new Set(lastEventsPayload.events.map(e => e.event.idempotencyKey));
        const fresh = incoming.filter(e => !existingKeys.has(e.event.idempotencyKey));
        lastEventsPayload.events = [...lastEventsPayload.events, ...fresh];
        lastEventsPayload.hasMore = Boolean(data.hasMore);
        if (data.oldestSeq !== null && data.oldestSeq !== undefined) {
          lastEventsPayload.oldestSeq = lastEventsPayload.oldestSeq
            ? Math.min(lastEventsPayload.oldestSeq, data.oldestSeq)
            : data.oldestSeq;
        }
        mergeMemoryLinks(lastEventsPayload.memoryLinks, data.memoryLinks);
        lastEventsPayload.sessionLifecycles = {
          ...(data.sessionLifecycles || {}),
          ...(lastEventsPayload.sessionLifecycles || {})
        };
        document.getElementById('eventsCountInfo').textContent =
          '已加载 ' + lastEventsPayload.events.length + ' 条事件' + (lastEventsPayload.hasMore ? '（左拖可续载更早历史）' : '（已达最早记录）');
        btState.eventsListDirty = true;
        if (eventsViewMode === 'list') btEnsureEventsListRendered();
        if (fresh.length > 0 && eventsViewMode === 'branch') {
          renderBranchTimeline(lastEventsPayload.events, lastEventsPayload.revisions, lastEventsPayload.nodes, lastEventsPayload.serverTime, { compensatePrepend: true });
          showToast('已续载更早历史 +' + fresh.length + ' 条事件', 'ok');
        }
      } finally {
        btState.loadingOlder = false;
        btUpdateHistoryPill();
      }
    }

    function btHandleLiveIngest(incomingEvents) {
      if (!Array.isArray(incomingEvents) || incomingEvents.length === 0) return;
      const dayFilter = document.getElementById('filterDay')?.value || '';
      const machFilter = document.getElementById('filterMachine')?.value || '';
      const agentFilter = document.getElementById('filterAgentType')?.value || '';
      const existingKeys = new Set(lastEventsPayload.events.map(e => e.event.idempotencyKey));

      const matched = incomingEvents.filter(env => {
        const e = env?.event;
        if (!e || existingKeys.has(e.idempotencyKey)) return false;
        if (machFilter && e.machineId !== machFilter) return false;
        if (dayFilter && String(e.localStartedAt || '').slice(0, 10) !== dayFilter) return false;
        if (agentFilter) {
          if (agentFilter === 'learn' && e.agentType !== 'learn' && e.agentType !== 'explicit-learn') return false;
          if (agentFilter !== 'learn' && e.agentType !== agentFilter) return false;
        }
        if (eventFilters.onlyErrors && !e.signals?.hasError) return false;
        if (eventFilters.onlyLocalOnly && e.privacyScope !== 'LOCAL_ONLY') return false;
        if (eventFilters.onlyPendingLink && env.linkState !== 'PENDING_LINK') return false;
        return true;
      });
      if (matched.length === 0) return;

      lastEventsPayload.events = [...matched, ...lastEventsPayload.events];
      document.getElementById('eventsCountInfo').textContent =
        '已加载 ' + lastEventsPayload.events.length + ' 条事件（实时同步中）';
      btState.eventsListDirty = true;
      if (eventsViewMode === 'list') btEnsureEventsListRendered();
      if (eventsViewMode === 'branch') {
        renderBranchTimeline(lastEventsPayload.events, lastEventsPayload.revisions, lastEventsPayload.nodes, new Date().toISOString(), { preserveViewport: true });
      }
    }

    async function viewChain(m, s, e) {
      const { ok, data } = await api('/api/admin/chain/' + encodeURIComponent(m) + '/' + encodeURIComponent(s) + '/' + encodeURIComponent(e));
      if (!ok) return showToast('加载因果链失败', 'err');
      const chain = data.chain || [];
      const box = document.getElementById('chainDrawer');
      box.classList.remove('hidden');
      box.innerHTML =
        '<div class="card-header">' +
          '<strong class="inline-flex">' + ico('link', 'sm') + '<span>跨机因果链回溯（共 ' + chain.length + ' 节点）</span></strong>' +
          '<button type="button" class="btn ghost sm" data-action="hide-el" data-target="chainDrawer">关闭</button>' +
        '</div>' +
        chain.map((env, idx) => {
          const ev = env.event;
          const isCurrent = ev.machineId === m && ev.sessionId === s && ev.eventId === e;
          const sum = summarizeEventSteps(ev.steps);
          return '<div style="margin-top:8px;padding:10px 12px;background:var(--surface-2);border-radius:9px;border:1px solid ' + (isCurrent ? 'rgba(56,189,248,0.65)' : 'var(--border)') + '">' +
            '<div class="between">' +
              '<div class="row">' +
                '<span class="badge info">[' + (idx + 1) + ']</span>' +
                '<strong class="mono">' + esc(ev.machineId) + ' / ' + esc(ev.sessionId) + ' / ' + esc(ev.eventId) + '</strong>' +
                '<span class="badge ' + esc(ev.agentType) + '">' + esc(ev.agentType) + '</span>' +
                (isCurrent ? '<span class="badge ok">当前选中</span>' : '') +
              '</div>' +
              '<span class="muted mono">head=' + esc(ev.headId || 'ROOT') + ' → tail=' + esc(ev.tailId || ev.tailStatus) + '</span>' +
            '</div>' +
            (sum.userPrompt || sum.assistantText ? '<div class="muted" style="margin-top:5px">' + esc(clipText(sum.userPrompt || sum.assistantText, 180)) + '</div>' : '') +
          '</div>';
        }).join('');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
`;
