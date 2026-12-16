/* UI renderer for the Chat multi-model plugin rollout monitoring tab. */
(function (global) {
  "use strict";

  const api = global.ModelRollout;
  const esc = (v) => String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

  const fmtInt = (v) => (v == null || Number.isNaN(Number(v)) ? "—" : Number(v).toLocaleString());
  const fmtPct = (v, d = 2) => (v == null || Number.isNaN(Number(v)) ? "—" : `${(Number(v) * 100).toFixed(d)}%`);
  const fmtMs = (v) => {
    if (v == null || Number.isNaN(Number(v))) return "—";
    const n = Number(v);
    return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
  };
  const fmtTime = (ts) => {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "—";
    const ms = n < 1e12 ? n * 1000 : n;
    return new Date(ms).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }).slice(5);
  };
  const fmtDeltaPp = (delta, { higherIsBetter = true } = {}) => {
    if (delta == null || Number.isNaN(Number(delta))) return "";
    const pp = Number(delta) * 100;
    const sign = pp > 0 ? "+" : "";
    const cls = higherIsBetter
      ? (pp <= -0.5 ? "is-bad" : pp >= 0.2 ? "is-good" : "is-neutral")
      : (pp >= 0.5 ? "is-bad" : pp <= -0.2 ? "is-good" : "is-neutral");
    return `<span class="mr-delta ${cls}">${sign}${pp.toFixed(2)}pp</span>`;
  };
  const fmtLatencyDelta = (reg) => {
    if (!reg) return "";
    const ms = Math.round(reg.diffMs);
    const pct = (reg.ratio * 100).toFixed(1);
    const sign = ms > 0 ? "+" : "";
    const cls = reg.regressed ? "is-bad" : ms <= -150 ? "is-good" : "is-neutral";
    return `<span class="mr-delta ${cls}">${sign}${ms}ms (${sign}${pct}%)</span>`;
  };

  function routeBadge(kind) {
    const k = String(kind || "");
    const cls = k === "degraded"
      ? "is-degraded"
      : k === "plugin"
        ? "is-plugin"
        : k === "shadow"
          ? "is-shadow"
          : k === "exclusive"
            ? "is-exclusive"
            : k === "legacy"
              ? "is-legacy"
              : "is-pre";
    return `<span class="mr-route ${cls}">${esc(k || "—")}</span>`;
  }

  function severityBadge(level, labels = { p0: "P0 阻断", p1: "P1 告警", danger: "红线", warn: "劣化", ok: "正常" }) {
    const cls = (level === "p0" || level === "danger")
      ? "is-p0"
      : (level === "p1" || level === "warn")
        ? "is-p1"
        : "is-ok";
    return `<span class="mr-badge ${cls}">${esc(labels[level] || level)}</span>`;
  }

  function formatRecentCounters(row) {
    const parts = [];
    if (row.active_leases != null) parts.push(`leases=${row.active_leases}`);
    if (row.stale_drops != null) parts.push(`stale=${row.stale_drops}`);
    if (row.degraded_delta != null) parts.push(`degΔ=${row.degraded_delta}`);
    if (row.degraded_count != null) parts.push(`deg=${row.degraded_count}`);
    if (row.mismatch_count != null) parts.push(`mismatch=${row.mismatch_count}`);
    if (row.isolated_failure_count != null) parts.push(`isoFail=${row.isolated_failure_count}`);
    return parts.length ? parts.join(" · ") : "—";
  }

  function renderAnomalyAlertBanner(anomalyState) {
    if (anomalyState.status === "incomplete") {
      return `<div class="mr-banner is-warn">
        <strong>覆盖不完整 — 无法确认当前筛选异常护栏为 0</strong>
        <span>原始异常汇总共 <b>${fmtInt(anomalyState.sourceTotalGroups)}</b> 组（已超过 500 组展示上限，其中全量含 P0 <b>${fmtInt(anomalyState.sourceP0Events)}</b> 条）；当前筛选在前 500 组及最近 100 条明细中未命中，但不能排除截断范围外存在异常。请缩短日期范围或清除筛选复核。</span>
      </div>`;
    }
    if (anomalyState.totalEvents === 0) {
      return `<div class="mr-banner is-ok">
        <strong>异常护栏健康（0 条事件）</strong>
        <span>健康基线 = 0。当前筛选范围内 <code>chat_model_plugin_anomaly</code> 无降级、隔离、远程回滚、Shadow 不一致或独占分发异常。</span>
      </div>`;
    }
    const isP0 = anomalyState.p0Events > 0;
    const summaryTypes = anomalyState.byType
      .slice(0, 6)
      .map((item) => `<code>${esc(item.anomaly_type)}</code> × ${fmtInt(item.events)}`)
      .join(" · ");
    return `<div class="mr-banner ${isP0 ? "is-danger" : "is-warn"}">
      <strong>${isP0 ? "P0 异常护栏触发 — 请暂停放量并排障" : "P1 异常护栏告警 — 请核查载荷/TTS 拒收"}</strong>
      <span>累计 <b>${fmtInt(anomalyState.totalEvents)}</b> 条（P0: <b>${fmtInt(anomalyState.p0Events)}</b> · P1: <b>${fmtInt(anomalyState.p1Events)}</b>），单维度最高影响 <b>${fmtInt(anomalyState.maxSingleDimUsers)}</b> 用户。触发类型：${summaryTypes}</span>
    </div>`;
  }

  function drawStreamCompareChart(dom, comparisons) {
    if (!dom || !global.echarts) return null;
    const top = comparisons.slice(0, 12);
    if (!top.length) {
      dom.innerHTML = '<div class="mr-chart-empty">当前筛选下暂无同时包含 <code>plugin</code> 与 <code>legacy</code> 的同版本同模型切流对照组。</div>';
      return null;
    }
    dom.innerHTML = "";
    const labels = top.map((c) => `${c.app_version}\n${c.chat_service} (${c.model_plugin_id})`);
    const chart = global.echarts.init(dom);
    chart.setOption({
      animation: false,
      grid: { left: 56, right: 64, top: 44, bottom: 72 },
      tooltip: {
        trigger: "axis",
        formatter: (items) => {
          const c = top[items[0].dataIndex];
          return `<b>${esc(c.app_version)} · ${esc(c.chat_service)}</b> (${esc(c.model_plugin_id)})<br/>`
            + `Plugin 完成率：${fmtPct(c.plugin.completed_rate, 2)}（n=${fmtInt(c.plugin.streams)}）<br/>`
            + `Legacy 完成率：${fmtPct(c.legacy.completed_rate, 2)}（n=${fmtInt(c.legacy.streams)}）<br/>`
            + `首字 P90：Plugin ${fmtMs(c.plugin.p90_first_content_ms)} vs Legacy ${fmtMs(c.legacy.p90_first_content_ms)}<br/>`
            + `总耗时 P90：Plugin ${fmtMs(c.plugin.p90_total_ms)} vs Legacy ${fmtMs(c.legacy.p90_total_ms)}`;
        },
      },
      legend: { top: 0, textStyle: { color: "#64748b", fontSize: 11 } },
      xAxis: {
        type: "category",
        data: labels,
        axisLabel: { color: "#475569", fontSize: 10, interval: 0, rotate: top.length > 5 ? 24 : 0 },
        axisLine: { lineStyle: { color: "#e2e8f0" } },
        axisTick: { show: false },
      },
      yAxis: [
        {
          type: "value",
          name: "完成率 %",
          min: (v) => Math.max(0, Math.floor(v.min - 2)),
          max: 100,
          axisLabel: { color: "#64748b", formatter: "{value}%" },
          splitLine: { lineStyle: { color: "#f1f5f9" } },
        },
        {
          type: "value",
          name: "首字 P90 (ms)",
          min: 0,
          axisLabel: { color: "#94a3b8", formatter: "{value}ms" },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "Plugin 完成率",
          type: "bar",
          barMaxWidth: 22,
          data: top.map((c) => c.plugin.completed_rate == null ? null : Number((c.plugin.completed_rate * 100).toFixed(2))),
          itemStyle: { color: "#2563eb", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Legacy 完成率",
          type: "bar",
          barMaxWidth: 22,
          data: top.map((c) => c.legacy.completed_rate == null ? null : Number((c.legacy.completed_rate * 100).toFixed(2))),
          itemStyle: { color: "#94a3b8", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Plugin 首字 P90",
          type: "line",
          yAxisIndex: 1,
          symbolSize: 7,
          data: top.map((c) => c.plugin.p90_first_content_ms),
          itemStyle: { color: "#ea580c" },
          lineStyle: { width: 2, color: "#ea580c" },
        },
        {
          name: "Legacy 首字 P90",
          type: "line",
          yAxisIndex: 1,
          symbolSize: 6,
          data: top.map((c) => c.legacy.p90_first_content_ms),
          itemStyle: { color: "#64748b" },
          lineStyle: { width: 2, type: "dashed", color: "#64748b" },
        },
      ],
    });
    const resize = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => { if (dom.clientWidth) chart.resize(); })
      : null;
    resize?.observe(dom);
    return () => { resize?.disconnect(); chart.dispose(); };
  }

  function drawFirstRenderChart(dom, comparisons) {
    if (!dom || !global.echarts) return null;
    const top = comparisons.slice(0, 12);
    if (!top.length) {
      dom.innerHTML = '<div class="mr-chart-empty">当前筛选下暂无同时包含 <code>plugin</code> 与 <code>legacy</code> 的首包 / 首字切流对照组。</div>';
      return null;
    }
    dom.innerHTML = "";
    const labels = top.map((c) => `${c.app_version}\n${c.chat_service} (${c.model_plugin_id})`);
    const chart = global.echarts.init(dom);
    chart.setOption({
      animation: false,
      grid: { left: 60, right: 24, top: 44, bottom: 72 },
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => fmtMs(v),
      },
      legend: { top: 0, textStyle: { color: "#64748b", fontSize: 11 } },
      xAxis: {
        type: "category",
        data: labels,
        axisLabel: { color: "#475569", fontSize: 10, interval: 0, rotate: top.length > 5 ? 24 : 0 },
        axisLine: { lineStyle: { color: "#e2e8f0" } },
        axisTick: { show: false },
      },
      yAxis: {
        type: "value",
        min: 0,
        axisLabel: { color: "#94a3b8", formatter: "{value}ms" },
        splitLine: { lineStyle: { color: "#f1f5f9" } },
      },
      series: [
        {
          name: "Plugin 首包 P90",
          type: "bar",
          barMaxWidth: 18,
          data: top.map((c) => c.plugin.p90_first_chunk_ms),
          itemStyle: { color: "#60a5fa", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Legacy 首包 P90",
          type: "bar",
          barMaxWidth: 18,
          data: top.map((c) => c.legacy.p90_first_chunk_ms),
          itemStyle: { color: "#cbd5e1", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Plugin 首字 P90",
          type: "bar",
          barMaxWidth: 18,
          data: top.map((c) => c.plugin.p90_first_content_ms),
          itemStyle: { color: "#2563eb", borderRadius: [4, 4, 0, 0] },
        },
        {
          name: "Legacy 首字 P90",
          type: "bar",
          barMaxWidth: 18,
          data: top.map((c) => c.legacy.p90_first_content_ms),
          itemStyle: { color: "#64748b", borderRadius: [4, 4, 0, 0] },
        },
      ],
    });
    const resize = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => { if (dom.clientWidth) chart.resize(); })
      : null;
    resize?.observe(dom);
    return () => { resize?.disconnect(); chart.dispose(); };
  }

  function renderDashboardHtml(evaluated, rawMeta, viewState) {
    const { anomalies, stream, firstRender, chatError, image } = evaluated;
    const { start, end, options } = rawMeta;
    const { filters, recentPage, recentQuery, recentSeverity } = viewState;

    const totalRegressionAlerts = stream.totals.warnCount + firstRender.totals.warnCount;
    const totalDegradedAlerts = stream.totals.dangerCount + firstRender.totals.dangerCount + chatError.totals.degradedErrors;
    const hasPost2113Data = stream.totals.post2113Streams > 0
      || firstRender.totals.post2113Renders > 0
      || chatError.totals.post2113Errors > 0
      || anomalies.totalEvents > 0;
    const post2113Coverage = stream.totals.totalStreams > 0
      ? stream.totals.post2113Streams / stream.totals.totalStreams
      : null;

    const anomalyHeroClass = anomalies.status === "p0"
      ? "hero-danger"
      : (anomalies.status === "p1" || anomalies.status === "incomplete")
        ? "hero-warn"
        : "hero-fps";
    const degradedHeroClass = stream.totals.degradedStreams > 0 ? "hero-danger" : "hero-fps";
    const regressionHeroClass = totalRegressionAlerts > 0 ? "hero-warn" : "hero-fps";

    const q = (recentQuery || "").trim().toLowerCase();
    const filteredRecent = anomalies.recent.filter((row) => {
      if (recentSeverity && row.severity !== recentSeverity) return false;
      if (!q) return true;
      return [
        row.app_version, row.plugin_id, row.route_kind, row.anomaly_type,
        row.stage, row.event_name, row.reason, row.error_class, row.device_model, row.event_id,
      ].some((val) => String(val || "").toLowerCase().includes(q));
    });
    const perPage = 20;
    const maxPage = Math.max(0, Math.ceil(filteredRecent.length / perPage) - 1);
    const page = Math.min(recentPage, maxPage);
    const recentSlice = filteredRecent.slice(page * perPage, (page + 1) * perPage);

    return `
      <div class="mr-scope-bar">
        <div class="mr-scope-meta">
          <span class="mr-pill is-live">按需全量查询 · 不进每日预取</span>
          <span>${esc(start)} ~ ${esc(end)}（UTC 分区，含当日 · 缓存 5 分钟）</span>
          <span>来源：<code>ods_clickstream_app_event_v2_hi</code> · <code>com.flow.mobile</code> / <code>flowgpt_app</code> · PR #2113</span>
        </div>
        <div class="mr-anchors">
          <button type="button" class="mr-anchor-btn" data-mr-jump="mr-sec-anomaly">1. 异常护栏</button>
          <button type="button" class="mr-anchor-btn" data-mr-jump="mr-sec-stream">2. 流终态切流</button>
          <button type="button" class="mr-anchor-btn" data-mr-jump="mr-sec-render">3. 首包/首字</button>
          <button type="button" class="mr-anchor-btn" data-mr-jump="mr-sec-error">4. 断流/错误</button>
          <button type="button" class="mr-anchor-btn" data-mr-jump="mr-sec-image">5. Aoi / Sumi 生图</button>
        </div>
      </div>

      ${!hasPost2113Data ? `<div class="mr-banner is-info">
        <strong>当前区间尚未检测到 PR #2113（<code>22a7c871</code>）切流维度数据</strong>
        <span>所有 <code>chat_stream_result</code> / <code>chat_stream_first_render</code> / <code>chat_error</code> 均归入 <code>${esc(api.PRE_2113)}</code>；待包含 PR #2113 的 Staging / 灰度版本上线并产生流量后，切流对比与异常护栏指标会自动填充。</span>
      </div>` : ""}

      <div class="mr-filter-bar">
        <div class="mr-filter-group">
          <label>App 版本
            <select data-mr-filter="appVersion">
              <option value="">全部版本 (${options.versions.length})</option>
              ${options.versions.map((v) => `<option value="${esc(v)}" ${filters.appVersion === v ? "selected" : ""}>${esc(v)}</option>`).join("")}
            </select>
          </label>
          <label>Plugin ID
            <select data-mr-filter="pluginId">
              <option value="">全部 Plugin</option>
              ${options.plugins.map((p) => `<option value="${esc(p)}" ${filters.pluginId === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
            </select>
          </label>
          <label>切流路由 (route_kind)
            <select data-mr-filter="routeKind">
              <option value="">全部路由</option>
              ${options.routes.map((r) => `<option value="${esc(r)}" ${filters.routeKind === r ? "selected" : ""}>${esc(r)}</option>`).join("")}
            </select>
          </label>
          <label class="mr-checkbox">
            <input type="checkbox" data-mr-filter="hidePre2113" ${filters.hidePre2113 ? "checked" : ""} />
            <span>仅看 PR #2113+（隐藏 ${esc(api.PRE_2113)}）</span>
          </label>
        </div>
        <button type="button" class="btn-ghost" data-mr-reset>重置筛选</button>
      </div>

      <div class="hero-grid">
        <article class="hero-card ${anomalyHeroClass}">
          <span class="hero-label">异常护栏事件（严禁采样）</span>
          <span class="hero-value">${anomalies.status === "incomplete" ? "未完备（截断）" : (anomalies.totalEvents === 0 ? "0 · 健康" : fmtInt(anomalies.totalEvents))}</span>
          <span class="hero-meta">${anomalies.status === "incomplete" ? `原始汇总 ${fmtInt(anomalies.sourceTotalGroups)} 组已超 500 上限（全量 P0: ${fmtInt(anomalies.sourceP0Events)}），当前筛选不可断言为 0` : `基线 = 0 · P0: ${fmtInt(anomalies.p0Events)} · P1: ${fmtInt(anomalies.p1Events)} · 近 100 条涉 ${fmtInt(anomalies.recentDistinctDevices)} 设备`}</span>
        </article>
        <article class="hero-card ${degradedHeroClass}">
          <span class="hero-label">degraded 降级流量占比</span>
          <span class="hero-value">${stream.totals.post2113Streams > 0 ? fmtPct(stream.totals.degradedShare, 3) : "—"}</span>
          <span class="hero-meta">degraded ${fmtInt(stream.totals.degradedStreams)} / PR #2113+ 总流 ${fmtInt(stream.totals.post2113Streams)}（>0 即红线）</span>
        </article>
        <article class="hero-card ${regressionHeroClass}">
          <span class="hero-label">切流劣化告警（plugin vs legacy）</span>
          <span class="hero-value">${totalRegressionAlerts === 0 && totalDegradedAlerts === 0 ? "0 项" : `${fmtInt(totalRegressionAlerts)} 劣化`}</span>
          <span class="hero-meta">流终态 ${fmtInt(stream.totals.warnCount)} · 首字 ${fmtInt(firstRender.totals.warnCount)} · 阈值：完成率 −0.5pp / 耗时 +15% 且 +300ms</span>
        </article>
        <article class="hero-card hero-mem">
          <span class="hero-label">PR #2113 覆盖 & 生图样本</span>
          <span class="hero-value">${post2113Coverage != null ? fmtPct(post2113Coverage, 1) : "—"}</span>
          <span class="hero-meta">流终态 ${fmtInt(stream.totals.post2113Streams)} / ${fmtInt(stream.totals.totalStreams)} · 生图结果 ${image.totals.totalResultEvents == null ? `≥${fmtInt(image.totals.visibleResultEvents)} (截断)` : fmtInt(image.totals.totalResultEvents)} · Sumi 展示 ${image.totals.sumiDisplayEvents == null ? `≥${fmtInt(image.totals.visibleDisplayEvents)} (截断)` : fmtInt(image.totals.sumiDisplayEvents)}</span>
        </article>
      </div>

      <!-- 1. 异常护栏 -->
      <div class="mr-section-head" id="mr-sec-anomaly">
        <div>
          <span class="tracking-eyebrow">GUARDRAIL · ZERO-BASELINE · UNSAMPLED</span>
          <h2>1. 异常护栏监控（<code>chat_model_plugin_anomaly</code>）</h2>
        </div>
        <span class="source-badge">严禁采样 · 8 类闭集 anomaly_type</span>
      </div>

      ${renderAnomalyAlertBanner(anomalies)}

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>异常护栏汇总（按日期 × 版本 × Plugin × 异常类型）</h2>
            <button type="button" class="info-dot"
              data-tip="健康基线 = 0，全量去重严禁采样。<strong>P0 标红</strong>：<code>degraded_or_quarantined</code>、<code>soundstage_tts_quarantined</code>、<code>exclusive_degraded</code>、<code>captured_dispatch_failed</code>、<code>shadow_mismatch</code>、<code>remote_rollback</code>；<strong>P1 标黄</strong>：<code>exclusive_malformed</code>、<code>soundstage_tts_rejected</code>。">i</button>
          </div>
          <span class="panel-sub">共 ${fmtInt(anomalies.summary.length)}${anomalies.summaryTruncated ? ` / 全量 ${fmtInt(anomalies.totalGroups)} 组（已按 P0 优先截断展示，顶部计数为全量）` : " 个维度组合"} · 覆盖 <code>vanilla-v2</code> / <code>default-text-route</code> / <code>sumi</code> / <code>aoi</code> / <code>mur</code> / <code>captured</code></span>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>级别</th><th>日期</th><th>版本</th><th>Plugin</th><th>Route</th><th>Anomaly Type</th>
                <th>Stage</th><th>Event Name</th><th>Reason</th><th>Error Class</th>
                <th>异常次数</th><th>影响用户</th><th>Max Leases</th><th>Stale Drops</th>
                <th>Degraded Δ</th><th>Max Degraded</th><th>Mismatch</th><th>Isolated Fail</th>
              </tr>
            </thead>
            <tbody>
              ${anomalies.summary.length ? anomalies.summary.map((r) => `
                <tr class="${r.severity === "p0" ? "mr-row-danger" : "mr-row-warn"}">
                  <td>${severityBadge(r.severity)}</td>
                  <td>${esc(r.event_date)}</td>
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><code>${esc(r.plugin_id)}</code></td>
                  <td>${routeBadge(r.route_kind)}</td>
                  <td><code>${esc(r.anomaly_type)}</code></td>
                  <td>${esc(r.stage)}</td>
                  <td>${esc(r.event_name)}</td>
                  <td class="mr-wrap">${esc(r.reason)}</td>
                  <td class="mono">${esc(r.error_class)}</td>
                  <td><b>${fmtInt(r.anomaly_events)}</b></td>
                  <td>${fmtInt(r.affected_users)}</td>
                  <td>${fmtInt(r.max_active_leases)}</td>
                  <td>${fmtInt(r.sum_stale_drops)}</td>
                  <td>${fmtInt(r.sum_degraded_delta)}</td>
                  <td>${fmtInt(r.max_degraded_count)}</td>
                  <td>${fmtInt(r.sum_mismatch_count)}</td>
                  <td>${fmtInt(r.sum_isolated_failures)}</td>
                </tr>`).join("") : (anomalies.totalEvents > 0
                  ? `<tr><td colspan="18" class="placeholder">⚠️ 汇总表未返回匹配行，但最近 100 条明细已命中 ${fmtInt(anomalies.totalEvents)} 条异常（请查看下方明细表）</td></tr>`
                  : anomalies.status === "incomplete"
                    ? `<tr><td colspan="18" class="placeholder">⚠️ 原始异常汇总已超 500 组上限（共 ${fmtInt(anomalies.sourceTotalGroups)} 组），当前筛选在前 500 组中无命中，请缩短日期范围确认无遗漏异常</td></tr>`
                    : `<tr><td colspan="18" class="mr-empty-ok">✅ 当前区间无异常护栏事件（健康基线 = 0）</td></tr>`)}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel wide">
        <div class="panel-head mr-head-flex">
          <div>
            <div class="panel-title">
              <h2>最近 100 条异常明细</h2>
            </div>
            <span class="panel-sub">按上报时间倒序（北京时间展示），便于直接定位 <code>error_class</code>、<code>reason</code>、机型与单设备连发</span>
          </div>
          <div class="mr-inline-tools">
            <select data-mr-recent-severity aria-label="按告警级别筛选">
              <option value="" ${!recentSeverity ? "selected" : ""}>全部级别 (${anomalies.recent.length})</option>
              <option value="p0" ${recentSeverity === "p0" ? "selected" : ""}>仅 P0 阻断</option>
              <option value="p1" ${recentSeverity === "p1" ? "selected" : ""}>仅 P1 告警</option>
            </select>
            <input type="search" data-mr-recent-query value="${esc(recentQuery || "")}" placeholder="搜索 anomaly_type / reason / error_class / 机型…" />
          </div>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>时间 (北京)</th><th>级别</th><th>版本</th><th>Plugin</th><th>Route</th><th>Anomaly Type</th>
                <th>Stage / Event</th><th>Reason</th><th>Error Class</th><th>计数器</th><th>机型 / OS</th><th>Event ID / 设备指纹</th>
              </tr>
            </thead>
            <tbody>
              ${recentSlice.length ? recentSlice.map((r) => `
                <tr class="${r.severity === "p0" ? "mr-row-danger" : "mr-row-warn"}">
                  <td class="mono">${esc(fmtTime(r.event_timestamp))}<small class="mr-subcell">${esc(r.event_date)}</small></td>
                  <td>${severityBadge(r.severity)}</td>
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><code>${esc(r.plugin_id)}</code></td>
                  <td>${routeBadge(r.route_kind)}</td>
                  <td><code>${esc(r.anomaly_type)}</code></td>
                  <td>${esc(r.stage)} / ${esc(r.event_name)}</td>
                  <td class="mr-wrap">${esc(r.reason)}</td>
                  <td class="mono">${esc(r.error_class)}</td>
                  <td class="mono">${esc(formatRecentCounters(r))}</td>
                  <td>${esc(r.device_model)}<small class="mr-subcell">Android ${esc(r.os_version)}</small></td>
                  <td class="mono" title="${esc(r.event_id)}">${esc(r.event_id.slice(0, 12))}<small class="mr-subcell">${esc(r.device_key ? r.device_key.slice(0, 10) : "—")}</small></td>
                </tr>`).join("") : `<tr><td colspan="12" class="placeholder">${anomalies.recent.length ? "没有匹配的异常记录，请调整搜索条件" : "✅ 最近 100 条异常明细为空（健康基线 = 0）"}</td></tr>`}
            </tbody>
          </table>
        </div>
        ${filteredRecent.length > perPage ? `<div class="pager">
          <button type="button" class="btn-ghost" data-mr-recent-page="${page - 1}" ${page <= 0 ? "disabled" : ""}>上一页</button>
          <span>${page + 1} / ${maxPage + 1}（共 ${fmtInt(filteredRecent.length)} 条）</span>
          <button type="button" class="btn-ghost" data-mr-recent-page="${page + 1}" ${page >= maxPage ? "disabled" : ""}>下一页</button>
        </div>` : ""}
      </div>

      <!-- 2. 收发流终态与耗时切流对比 -->
      <div class="mr-section-head" id="mr-sec-stream">
        <div>
          <span class="tracking-eyebrow">STREAM RESULT · CUTOVER COMPARISON · UNSAMPLED</span>
          <h2>2. 收发流终态与耗时切流对比（<code>chat_stream_result</code>）</h2>
        </div>
        <span class="source-badge">全量无采样 · 同版本同模型 plugin vs legacy</span>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>Plugin vs Legacy 完成率与首字 P90 对比</h2>
            <button type="button" class="info-dot"
              data-tip="严格全量扫描 <code>chat_stream_result</code>（不做 1% 采样），确保 Staging 和 1%~5% 小流量灰度不被抽空。同一 <code>app_version × chat_service</code> 下，<code>degraded</code> 占比 &gt; 0 标红；<code>plugin</code> 相对 <code>legacy</code> 完成率下降 ≥ 0.5pp 或 completed 耗时劣化 ≥ 15% 且 ≥ 300ms 高亮。单组样本 &lt; 30 会附带「小样本」提示。">i</button>
          </div>
          <span class="panel-sub">耗时分位仅统计 <code>result = 'completed'</code>；样本量 &lt; 30 自动标注「小样本」，避免 Staging / 早期灰度噪音误判</span>
        </div>
        <div class="chart" id="mrStreamCompareChart"></div>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>终态与耗时切流明细（${fmtInt(stream.rows.length)}${stream.totals.truncated ? ` / ${fmtInt(stream.totals.totalGroups)}` : ""} 组）</h2>
          </div>
          <span class="panel-sub">按「degraded 红线 → PR #2113+ → 告警严重度 → 同版本同模型聚合」排序${stream.totals.truncated ? " · 明细已截断至 500 组，顶部覆盖率与 degraded 占比基于全量窗口统计" : ""}</span>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>状态 / 告警</th><th>版本</th><th>Chat Service</th><th>Plugin</th><th>Route</th>
                <th>Streams</th><th>Users</th><th>完成率 (Δ vs legacy)</th>
                <th>Timeout</th><th>Network</th><th>Server</th><th>Other Fail</th>
                <th>首字 P50 / P90 (仅 completed)</th><th>总耗时 P50 / P90 (仅 completed)</th><th>流中退出率</th>
              </tr>
            </thead>
            <tbody>
              ${stream.rows.length ? stream.rows.map((r) => `
                <tr class="${r.severity === "danger" ? "mr-row-danger" : r.severity === "warn" ? "mr-row-warn" : ""}">
                  <td class="mr-alerts-cell">
                    ${r.alerts.length
                      ? r.alerts.map((a) => `<span class="mr-badge ${a.level === "danger" ? "is-p0" : "is-p1"}">${esc(a.text)}</span>`).join(" ")
                      : severityBadge("ok", { ok: r.model_route_kind === api.PRE_2113 ? "旧版基线" : "正常" })}
                    ${r.smallSample ? '<span class="mr-badge is-sample" title="样本量 < 30，请谨慎解读占比与分位">小样本</span>' : ""}
                  </td>
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><b>${esc(r.chat_service)}</b></td>
                  <td><code>${esc(r.model_plugin_id)}</code></td>
                  <td>${routeBadge(r.model_route_kind)}</td>
                  <td><b>${fmtInt(r.streams)}</b><small class="mr-subcell">${fmtPct(r.shareInGroup, 1)} 组内</small></td>
                  <td>${fmtInt(r.users)}</td>
                  <td>${fmtPct(r.completed_rate, 2)} ${fmtDeltaPp(r.completedDelta)}</td>
                  <td>${fmtPct(r.timeout_ratio, 2)}</td>
                  <td>${fmtPct(r.network_ratio, 2)}</td>
                  <td>${fmtPct(r.server_ratio, 2)}</td>
                  <td>${fmtPct(r.other_failed_ratio, 2)}</td>
                  <td>
                    <span>${fmtMs(r.p50_first_content_ms)} / <b>${fmtMs(r.p90_first_content_ms)}</b></span>
                    ${r.latencyDeltas.p90_first_content_ms ? `<small class="mr-subcell">P90 ${fmtLatencyDelta(r.latencyDeltas.p90_first_content_ms)}</small>` : (r.latencyBaselineUnavailable ? '<small class="mr-subcell">多 legacy 基线需 SQL 池化分位</small>' : "")}
                  </td>
                  <td>
                    <span>${fmtMs(r.p50_total_ms)} / <b>${fmtMs(r.p90_total_ms)}</b></span>
                    ${r.latencyDeltas.p90_total_ms ? `<small class="mr-subcell">P90 ${fmtLatencyDelta(r.latencyDeltas.p90_total_ms)}</small>` : ""}
                  </td>
                  <td>${fmtPct(r.exit_during_stream_ratio, 2)}</td>
                </tr>`).join("") : `<tr><td colspan="15" class="placeholder">当前筛选区间暂无 chat_stream_result 数据</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 3. 首包 / 首字耗时切流对比 -->
      <div class="mr-section-head" id="mr-sec-render">
        <div>
          <span class="tracking-eyebrow">FIRST RENDER · TTFT / FIRST CHUNK</span>
          <h2>3. 首包 / 首字耗时切流对比（<code>chat_stream_first_render</code>）</h2>
        </div>
        <span class="source-badge">全量无采样 · 首包 vs 首字</span>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>Plugin vs Legacy 首包 / 首字 P90 对比</h2>
          </div>
          <span class="panel-sub">比较同一 <code>app_version × chat_service</code> 下 <code>first_chunk_ms</code> 与 <code>first_content_ms</code>，劣化 ≥ 15% 且 ≥ 300ms 自动高亮</span>
        </div>
        <div class="chart" id="mrFirstRenderChart"></div>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>首包 / 首字耗时明细（${fmtInt(firstRender.rows.length)}${firstRender.totals.truncated ? ` / ${fmtInt(firstRender.totals.totalGroups)}` : ""} 组）</h2>
          </div>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>状态</th><th>版本</th><th>Chat Service</th><th>Plugin</th><th>Route</th>
                <th>Renders</th><th>Users</th><th>流式占比</th>
                <th>首包 P50</th><th>首包 P90</th><th>首字 P50</th><th>首字 P90</th><th>vs Legacy 变化</th>
              </tr>
            </thead>
            <tbody>
              ${firstRender.rows.length ? firstRender.rows.map((r) => `
                <tr class="${r.severity === "danger" ? "mr-row-danger" : r.severity === "warn" ? "mr-row-warn" : ""}">
                  <td class="mr-alerts-cell">
                    ${r.alerts.length
                      ? r.alerts.map((a) => `<span class="mr-badge ${a.level === "danger" ? "is-p0" : "is-p1"}">${esc(a.text)}</span>`).join(" ")
                      : severityBadge("ok", { ok: r.model_route_kind === api.PRE_2113 ? "旧版基线" : "正常" })}
                    ${r.smallSample ? '<span class="mr-badge is-sample">小样本</span>' : ""}
                  </td>
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><b>${esc(r.chat_service)}</b></td>
                  <td><code>${esc(r.model_plugin_id)}</code></td>
                  <td>${routeBadge(r.model_route_kind)}</td>
                  <td><b>${fmtInt(r.renders)}</b></td>
                  <td>${fmtInt(r.users)}</td>
                  <td>${fmtPct(r.streaming_ratio, 1)}</td>
                  <td>${fmtMs(r.p50_first_chunk_ms)}</td>
                  <td><b>${fmtMs(r.p90_first_chunk_ms)}</b></td>
                  <td>${fmtMs(r.p50_first_content_ms)}</td>
                  <td><b>${fmtMs(r.p90_first_content_ms)}</b></td>
                  <td>
                    ${r.latencyDeltas.p90_first_chunk_ms ? `<div>首包P90 ${fmtLatencyDelta(r.latencyDeltas.p90_first_chunk_ms)}</div>` : ""}
                    ${r.latencyDeltas.p90_first_content_ms ? `<div>首字P90 ${fmtLatencyDelta(r.latencyDeltas.p90_first_content_ms)}</div>` : ""}
                    ${!r.latencyDeltas.p90_first_chunk_ms && !r.latencyDeltas.p90_first_content_ms ? (r.latencyBaselineUnavailable ? '<span class="muted">基线不可合并</span>' : "—") : ""}
                  </td>
                </tr>`).join("") : `<tr><td colspan="13" class="placeholder">当前筛选区间暂无 chat_stream_first_render 数据</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 4. 断流与发送错误切流对比 -->
      <div class="mr-section-head" id="mr-sec-error">
        <div>
          <span class="tracking-eyebrow">CHAT ERROR · TURN LOST & SEND FAILURES</span>
          <h2>4. 断流与发送错误切流对比（<code>chat_error</code> 关联 <code>chat_stream_result</code>）</h2>
        </div>
        <span class="source-badge">错误合计 ${fmtInt(chatError.totals.totalErrors)} · WS 断开 ${fmtInt(chatError.totals.wsDisconnectedCnt)} · VPN ${fmtInt(chatError.totals.vpnCnt)}</span>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>错误切流明细（${fmtInt(chatError.rows.length)}${chatError.totals.truncated ? ` / ${fmtInt(chatError.totals.totalGroups)}` : ""} 组）</h2>
            <button type="button" class="info-dot"
              data-tip="左关联同 <code>app_version × model(=chat_service) × model_plugin_id × model_route_kind</code> 的 <code>chat_stream_result</code> 计算 <code>error_rate_vs_streams</code>。发送阶段在建流前即失败的场景可能无对应 stream（关联流数为 0，错误率显示 —）。">i</button>
          </div>
          <span class="panel-sub">维度：<code>app_version × model × model_plugin_id × model_route_kind × failure_kind × type × statusCode</code></span>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>状态</th><th>版本</th><th>Model</th><th>Plugin</th><th>Route</th>
                <th>Failure Kind</th><th>Type</th><th>StatusCode</th>
                <th>错误次数</th><th>影响用户</th><th>关联流数</th><th>错误率 (err/streams)</th>
                <th>WS 断开数</th><th>VPN 数</th>
              </tr>
            </thead>
            <tbody>
              ${chatError.rows.length ? chatError.rows.map((r) => `
                <tr class="${r.severity === "danger" ? "mr-row-danger" : r.severity === "warn" ? "mr-row-warn" : ""}">
                  <td class="mr-alerts-cell">
                    ${r.alerts.length
                      ? r.alerts.map((a) => `<span class="mr-badge ${a.level === "danger" ? "is-p0" : "is-p1"}">${esc(a.text)}</span>`).join(" ")
                      : severityBadge("ok", { ok: r.model_route_kind === api.PRE_2113 ? "旧版基线" : "正常" })}
                  </td>
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><b>${esc(r.model)}</b></td>
                  <td><code>${esc(r.model_plugin_id)}</code></td>
                  <td>${routeBadge(r.model_route_kind)}</td>
                  <td><code>${esc(r.failure_kind)}</code></td>
                  <td><code>${esc(r.type)}</code></td>
                  <td class="mono">${esc(r.statusCode)}</td>
                  <td><b>${fmtInt(r.error_count)}</b></td>
                  <td>${fmtInt(r.affected_users)}</td>
                  <td>${fmtInt(r.stream_count)}</td>
                  <td><b>${fmtPct(r.error_rate_vs_streams, 3)}</b> ${fmtDeltaPp(r.rateDelta, { higherIsBetter: false })}</td>
                  <td>${fmtInt(r.ws_disconnected_cnt)}</td>
                  <td>${fmtInt(r.vpn_cnt)}</td>
                </tr>`).join("") : `<tr><td colspan="14" class="placeholder">当前筛选区间暂无 chat_error 数据</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <!-- 5. Aoi / Sumi 生图结果监控 -->
      <div class="mr-section-head" id="mr-sec-image">
        <div>
          <span class="tracking-eyebrow">IMAGE GENERATION · AOI & SUMI</span>
          <h2>5. Aoi / Sumi 生图结果监控（<code>chat_image_generate_result</code> + Sumi 客户端辅表）</h2>
        </div>
        <span class="source-badge">已校准 Aoi / Sumi 埋点口径</span>
      </div>

      <div class="mr-callout">
        <strong>已核实客户端埋点口径说明（请勿误判漏报或空值）：</strong>
        <ul>
          <li><b>字段兼容</b>：客户端实际写入 <code>result</code>（而非 <code>status</code>），查询使用 <code>COALESCE(NULLIF(result,''), NULLIF(status,''), 'unknown') AS status</code> 统一兼容。</li>
          <li><b>Aoi 归因</b>：Aoi 客户端上报 <code>is_comic_img = true</code> 且不写 <code>model_name</code> 与 <code>duration_ms</code>，已归入 <code>Aoi (is_comic_img)</code>，其耗时 P50/P90 为 <code>—</code> 属正常口径。</li>
          <li><b>Sumi 口径</b>：Sumi 客户端有意抑制 <code>chat_image_generate_result</code>（该事件由后端负责写入，避免双报）；Android 客户端观测请结合下方两个 <b>Sumi 客户端辅表</b>：<code>chat_image_display_result</code>（展示成功率与端到端耗时）与 <code>chat_image_generate_failed</code>（<code>error_type</code> 归因）。</li>
        </ul>
      </div>

      <div class="panel wide">
        <div class="panel-head">
          <div class="panel-title">
            <h2>生图结果主表（<code>chat_image_generate_result</code> · ${fmtInt(image.resultRows.length)}${image.totals.resultTruncated ? ` / ${fmtInt(image.totals.resultTotalGroups)}` : ""} 行）</h2>
          </div>
          <span class="panel-sub">窗口函数按 <code>app_version × model_name</code> 计算 <code>status_ratio</code> · ${image.totals.totalResultEvents == null ? `可见 ≥ ${fmtInt(image.totals.visibleResultEvents)} 条（原始表已截断，版本筛选计数不完备）` : `合计 ${fmtInt(image.totals.totalResultEvents)} 条`} · Aoi 样本 ${image.totals.aoiEvents == null ? "—（明细已截断）" : `${fmtInt(image.totals.aoiEvents)} 条`}${image.totals.sumiClientResultSuppressed === true ? " · 主表无 Sumi 行（客户端有意抑制，见下方 Sumi 辅表）" : (image.totals.sumiClientResultSuppressed == null ? " · 明细已截断，主表 Sumi 覆盖不完整" : "")}</span>
        </div>
        <div class="table-scroll">
          <table class="grid-table mr-table">
            <thead>
              <tr>
                <th>版本</th><th>Model Name</th><th>Status (result)</th><th>事件数</th><th>用户数</th>
                <th>组内占比 (status_ratio)</th><th>耗时 P50</th><th>耗时 P90</th>
              </tr>
            </thead>
            <tbody>
              ${image.resultRows.length ? image.resultRows.map((r) => `
                <tr class="${r.severity === "danger" ? "mr-row-danger" : r.severity === "warn" ? "mr-row-warn" : ""}">
                  <td class="mono">${esc(r.app_version)}</td>
                  <td><b>${esc(r.model_name)}</b> ${r.isAoi ? '<span class="mr-badge is-sample">is_comic_img</span>' : ""}</td>
                  <td>${severityBadge(r.status.toLowerCase() === "success" ? "ok" : (r.severity === "danger" ? "danger" : "warn"), { ok: r.status, warn: r.status, danger: r.status })}</td>
                  <td><b>${fmtInt(r.event_count)}</b></td>
                  <td>${fmtInt(r.users)}</td>
                  <td><b>${fmtPct(r.status_ratio, 2)}</b></td>
                  <td>${r.isAoi && r.p50_duration_ms == null ? '<span class="muted">— (无上报)</span>' : fmtMs(r.p50_duration_ms)}</td>
                  <td>${r.isAoi && r.p90_duration_ms == null ? '<span class="muted">— (无上报)</span>' : fmtMs(r.p90_duration_ms)}</td>
                </tr>`).join("") : `<tr><td colspan="8" class="placeholder">${image.totals.resultFilteredTruncated ? "⚠️ 原始数据已超过 300 行展示上限，当前版本在截断结果中未命中（不代表真实为 0）" : "当前筛选区间暂无 chat_image_generate_result 数据"}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="split-charts">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">
              <h2>Sumi 辅表 1：展示结果（<code>chat_image_display_result</code>）</h2>
            </div>
            <span class="panel-sub"><code>model_name = 'Sumi'</code> · ${image.totals.sumiDisplayEvents == null ? `可见 ≥ ${fmtInt(image.totals.visibleDisplayEvents)} 次（原始表已截断，版本筛选计数不完备）` : `合计 ${fmtInt(image.totals.sumiDisplayEvents)} 次`}${image.totals.displayTruncated ? `（明细展示前 ${fmtInt(image.sumiDisplayRows.length)} / ${fmtInt(image.totals.displayTotalGroups)} 行）` : ""}${image.totals.sumiDisplaySuccessRate != null ? ` · 展示成功率 ${fmtPct(image.totals.sumiDisplaySuccessRate, 2)}` : (image.totals.displayTruncated ? " · 展示成功率 —（明细已截断）" : "")}</span>
          </div>
          <div class="table-scroll">
            <table class="grid-table mr-table">
              <thead>
                <tr><th>版本</th><th>is_success</th><th>事件数</th><th>用户数</th><th>占比</th><th>耗时 P50</th><th>耗时 P90</th></tr>
              </thead>
              <tbody>
                ${image.sumiDisplayRows.length ? image.sumiDisplayRows.map((r) => `
                  <tr class="${r.severity === "danger" ? "mr-row-danger" : r.severity === "warn" ? "mr-row-warn" : ""}">
                    <td class="mono">${esc(r.app_version)}</td>
                    <td>${severityBadge(r.is_success === "true" ? "ok" : "warn", { ok: "true", warn: r.is_success })}</td>
                    <td><b>${fmtInt(r.event_count)}</b></td>
                    <td>${fmtInt(r.users)}</td>
                    <td>${fmtPct(r.status_ratio, 2)}</td>
                    <td>${fmtMs(r.p50_duration_ms)}</td>
                    <td>${fmtMs(r.p90_duration_ms)}</td>
                  </tr>`).join("") : `<tr><td colspan="7" class="placeholder">${image.totals.displayFilteredTruncated ? "⚠️ 原始数据已超过 200 行展示上限，当前版本在截断结果中未命中（不代表真实为 0）" : "暂无 Sumi chat_image_display_result 数据"}</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">
              <h2>Sumi 辅表 2：生图失败归因（<code>chat_image_generate_failed</code>）</h2>
            </div>
            <span class="panel-sub"><code>model_name = 'Sumi'</code> · 经 <code>ImageGenerationFailureCategory</code> 归一的 <code>error_type</code> · ${image.totals.sumiFailedEvents == null ? `可见 ≥ ${fmtInt(image.totals.visibleFailedEvents)} 次（原始表已截断，版本筛选计数不完备）` : `合计 ${fmtInt(image.totals.sumiFailedEvents)} 次`}${image.totals.failedTruncated ? `（明细展示前 ${fmtInt(image.sumiFailedRows.length)} / ${fmtInt(image.totals.failedTotalGroups)} 行）` : ""}</span>
          </div>
          <div class="table-scroll">
            <table class="grid-table mr-table">
              <thead>
                <tr><th>版本</th><th>error_type</th><th>失败次数</th><th>用户数</th><th>版本内占比</th></tr>
              </thead>
              <tbody>
                ${image.sumiFailedRows.length ? image.sumiFailedRows.map((r) => `
                  <tr>
                    <td class="mono">${esc(r.app_version)}</td>
                    <td><code>${esc(r.error_type)}</code></td>
                    <td><b>${fmtInt(r.event_count)}</b></td>
                    <td>${fmtInt(r.users)}</td>
                    <td>${fmtPct(r.share_within_version, 2)}</td>
                  </tr>`).join("") : `<tr><td colspan="5" class="placeholder">${image.totals.failedFilteredTruncated ? "⚠️ 原始数据已超过 200 行展示上限，当前版本在截断结果中未命中（不代表真实为 0）" : "暂无 Sumi chat_image_generate_failed 数据"}</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function applyEvaluatedFilters(baseEvaluated, raw, filters) {
    const appVersion = String(filters.appVersion || "").trim();
    const pluginId = String(filters.pluginId || "").trim();
    const routeKind = String(filters.routeKind || "").trim();
    const hidePre2113 = Boolean(filters.hidePre2113);
    const hasDimFilters = Boolean(appVersion || pluginId || routeKind || hidePre2113);
    const hasVersionFilter = Boolean(appVersion);

    const matchDim = (row, pluginField, routeField) => {
      if (appVersion && row.app_version !== appVersion) return false;
      if (pluginField) {
        const p = row[pluginField];
        if (pluginId && p !== pluginId) return false;
        if (hidePre2113 && p === api.PRE_2113) return false;
      }
      if (routeField) {
        const r = row[routeField];
        if (routeKind && r !== routeKind) return false;
        if (hidePre2113 && r === api.PRE_2113) return false;
      }
      return true;
    };

    const rawAnomalySummary = api.normalizeRows(raw.anomalySummary);
    const anomalySourceTotalGroups = rawAnomalySummary.length ? Number(rawAnomalySummary[0].total_groups) : null;
    const anomalySourceP0 = rawAnomalySummary.length ? Number(rawAnomalySummary[0].total_p0_events) : null;
    const anomalySourceTruncated = Number.isFinite(anomalySourceTotalGroups)
      && anomalySourceTotalGroups > rawAnomalySummary.length;

    const rawImageResult = api.normalizeRows(raw.imageResult);
    const rawSumiDisplay = api.normalizeRows(raw.sumiDisplay);
    const rawSumiFailed = api.normalizeRows(raw.sumiFailed);
    const sourceGroupInfo = (rows) => {
      if (!rows.length) return { truncated: false, totalGroups: undefined };
      const g = Number(rows[0].total_groups);
      return Number.isFinite(g) ? { truncated: g > rows.length, totalGroups: g } : { truncated: false, totalGroups: undefined };
    };
    const resultInfo = sourceGroupInfo(rawImageResult);
    const displayInfo = sourceGroupInfo(rawSumiDisplay);
    const failedInfo = sourceGroupInfo(rawSumiFailed);

    const filteredRaw = api.filterDatasets(raw, filters);
    const anomalies = api.evaluateAnomalies(filteredRaw.anomalySummary, filteredRaw.anomalyRecent, {
      usePopulationTotals: !hasDimFilters,
      sourceTruncated: anomalySourceTruncated,
      sourceTotalGroups: Number.isFinite(anomalySourceTotalGroups) ? anomalySourceTotalGroups : undefined,
      sourceP0Events: Number.isFinite(anomalySourceP0) ? anomalySourceP0 : undefined,
    });
    const image = api.summarizeImageMonitoring(
      filteredRaw.imageResult,
      filteredRaw.sumiDisplay,
      filteredRaw.sumiFailed,
      {
        usePopulationTotals: !hasVersionFilter,
        resultSourceTruncated: resultInfo.truncated,
        resultSourceTotalGroups: resultInfo.totalGroups,
        displaySourceTruncated: displayInfo.truncated,
        displaySourceTotalGroups: displayInfo.totalGroups,
        failedSourceTruncated: failedInfo.truncated,
        failedSourceTotalGroups: failedInfo.totalGroups,
      },
    );

    // Preserve baseline deltas & degraded share computed on full cohorts before route/plugin slicing.
    const streamRows = baseEvaluated.stream.rows.filter((r) => matchDim(r, "model_plugin_id", "model_route_kind"));
    const streamComparisons = baseEvaluated.stream.comparisons.filter((c) =>
      (!appVersion || c.app_version === appVersion)
      && (!pluginId || c.model_plugin_id === pluginId)
      && (!routeKind || routeKind === "plugin" || routeKind === "legacy"),
    );
    const visibleStreams = streamRows.reduce((s, r) => s + r.streams, 0);
    const visiblePost2113Streams = streamRows.filter((r) => r.model_route_kind !== api.PRE_2113).reduce((s, r) => s + r.streams, 0);
    const visibleDegradedStreams = streamRows.filter((r) => r.model_route_kind === "degraded").reduce((s, r) => s + r.streams, 0);
    const totalStreams = hasDimFilters ? visibleStreams : baseEvaluated.stream.totals.totalStreams;
    const post2113Streams = hasDimFilters ? visiblePost2113Streams : baseEvaluated.stream.totals.post2113Streams;
    const degradedStreams = hasDimFilters ? visibleDegradedStreams : baseEvaluated.stream.totals.degradedStreams;
    const stream = {
      rows: streamRows,
      comparisons: streamComparisons,
      totals: {
        ...baseEvaluated.stream.totals,
        totalStreams,
        post2113Streams,
        pre2113Streams: Math.max(0, totalStreams - post2113Streams),
        degradedStreams,
        degradedShare: post2113Streams > 0 ? degradedStreams / post2113Streams : 0,
        dangerCount: streamRows.filter((r) => r.severity === "danger").length,
        warnCount: streamRows.filter((r) => r.severity === "warn").length,
      },
    };

    const renderRows = baseEvaluated.firstRender.rows.filter((r) => matchDim(r, "model_plugin_id", "model_route_kind"));
    const renderComparisons = baseEvaluated.firstRender.comparisons.filter((c) =>
      (!appVersion || c.app_version === appVersion)
      && (!pluginId || c.model_plugin_id === pluginId)
      && (!routeKind || routeKind === "plugin" || routeKind === "legacy"),
    );
    const visibleRenders = renderRows.reduce((s, r) => s + r.renders, 0);
    const visiblePost2113Renders = renderRows.filter((r) => r.model_route_kind !== api.PRE_2113).reduce((s, r) => s + r.renders, 0);
    const firstRender = {
      rows: renderRows,
      comparisons: renderComparisons,
      totals: {
        ...baseEvaluated.firstRender.totals,
        totalRenders: hasDimFilters ? visibleRenders : baseEvaluated.firstRender.totals.totalRenders,
        post2113Renders: hasDimFilters ? visiblePost2113Renders : baseEvaluated.firstRender.totals.post2113Renders,
        dangerCount: renderRows.filter((r) => r.severity === "danger").length,
        warnCount: renderRows.filter((r) => r.severity === "warn").length,
      },
    };

    const errorRows = baseEvaluated.chatError.rows.filter((r) => matchDim(r, "model_plugin_id", "model_route_kind"));
    const visibleErrors = errorRows.reduce((s, r) => s + r.error_count, 0);
    const visiblePost2113Errors = errorRows.filter((r) => r.model_route_kind !== api.PRE_2113).reduce((s, r) => s + r.error_count, 0);
    const visibleDegradedErrors = errorRows.filter((r) => r.model_route_kind === "degraded").reduce((s, r) => s + r.error_count, 0);
    const chatError = {
      rows: errorRows,
      totals: {
        ...baseEvaluated.chatError.totals,
        totalErrors: hasDimFilters ? visibleErrors : baseEvaluated.chatError.totals.totalErrors,
        post2113Errors: hasDimFilters ? visiblePost2113Errors : baseEvaluated.chatError.totals.post2113Errors,
        degradedErrors: hasDimFilters ? visibleDegradedErrors : baseEvaluated.chatError.totals.degradedErrors,
        wsDisconnectedCnt: errorRows.reduce((s, r) => s + r.ws_disconnected_cnt, 0),
        vpnCnt: errorRows.reduce((s, r) => s + r.vpn_cnt, 0),
      },
    };

    return { anomalies, stream, firstRender, chatError, image };
  }

  function render(root, raw, start, end) {
    if (!root || !api) return;
    const options = api.collectFilterOptions(raw);
    const baseEvaluated = {
      stream: api.evaluateStreamCutover(raw.streamResult),
      firstRender: api.evaluateFirstRenderCutover(raw.firstRender),
      chatError: api.evaluateChatErrors(raw.chatError),
    };

    const viewState = {
      filters: { appVersion: "", pluginId: "", routeKind: "", hidePre2113: false },
      recentPage: 0,
      recentQuery: "",
      recentSeverity: "",
    };

    const disposers = [];
    function disposeCharts() {
      while (disposers.length) {
        try { disposers.pop()(); } catch (_) {}
      }
    }
    root.disposeCharts?.();
    root.disposeCharts = disposeCharts;

    function paint() {
      disposeCharts();
      const evaluated = applyEvaluatedFilters(baseEvaluated, raw, viewState.filters);
      root.innerHTML = renderDashboardHtml(evaluated, { start, end, options }, viewState);

      const d1 = drawStreamCompareChart(root.querySelector("#mrStreamCompareChart"), evaluated.stream.comparisons);
      if (d1) disposers.push(d1);
      const d2 = drawFirstRenderChart(root.querySelector("#mrFirstRenderChart"), evaluated.firstRender.comparisons);
      if (d2) disposers.push(d2);
    }

    root.onchange = (e) => {
      const target = e.target;
      if (target.matches("[data-mr-filter]")) {
        const key = target.dataset.mrFilter;
        viewState.filters[key] = target.type === "checkbox" ? target.checked : target.value;
        viewState.recentPage = 0;
        paint();
      } else if (target.matches("[data-mr-recent-severity]")) {
        viewState.recentSeverity = target.value;
        viewState.recentPage = 0;
        paint();
      }
    };

    root.oninput = (e) => {
      const target = e.target;
      if (target.matches("[data-mr-recent-query]")) {
        const caret = target.selectionStart;
        viewState.recentQuery = target.value;
        viewState.recentPage = 0;
        paint();
        const nextInput = root.querySelector("[data-mr-recent-query]");
        if (nextInput) {
          nextInput.focus();
          if (caret != null) nextInput.setSelectionRange(caret, caret);
        }
      }
    };

    root.onclick = (e) => {
      const jump = e.target.closest("[data-mr-jump]");
      if (jump) {
        const id = jump.dataset.mrJump;
        root.querySelector(`#${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      const reset = e.target.closest("[data-mr-reset]");
      if (reset) {
        viewState.filters = { appVersion: "", pluginId: "", routeKind: "", hidePre2113: false };
        viewState.recentPage = 0;
        viewState.recentQuery = "";
        viewState.recentSeverity = "";
        paint();
        return;
      }
      const pager = e.target.closest("[data-mr-recent-page]");
      if (pager && !pager.disabled) {
        viewState.recentPage = Math.max(0, Number(pager.dataset.mrRecentPage) || 0);
        paint();
      }
    };

    paint();
  }

  global.ModelRolloutView = {
    render,
    renderDashboardHtml,
    applyEvaluatedFilters,
  };
})(typeof window !== "undefined" ? window : globalThis);
