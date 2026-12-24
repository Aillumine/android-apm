import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function loadModules() {
  const window = {};
  const context = { window, globalThis: window };
  for (const file of ["model-rollout.js", "model-rollout-view.js"]) {
    runInNewContext(readFileSync(new URL("../" + file, import.meta.url), "utf8"), context);
  }
  return {
    ModelRollout: window.ModelRollout,
    ModelRolloutView: window.ModelRolloutView,
  };
}

const { ModelRollout, ModelRolloutView } = loadModules();

test("anomaly severity classifies all 8 closed-set types and healthy zero baseline", () => {
  const p0Types = [
    "degraded_or_quarantined",
    "soundstage_tts_quarantined",
    "exclusive_degraded",
    "captured_dispatch_failed",
    "shadow_mismatch",
    "remote_rollback",
  ];
  const p1Types = [
    "exclusive_malformed",
    "soundstage_tts_rejected",
  ];

  for (const t of p0Types) assert.equal(ModelRollout.classifyAnomalySeverity(t), "p0", t);
  for (const t of p1Types) assert.equal(ModelRollout.classifyAnomalySeverity(t), "p1", t);

  const healthy = ModelRollout.evaluateAnomalies([], []);
  assert.equal(healthy.status, "ok");
  assert.equal(healthy.totalEvents, 0);
  assert.equal(healthy.p0Events, 0);
  assert.equal(healthy.p1Events, 0);

  const p1Only = ModelRollout.evaluateAnomalies([
    {
      event_date: "2026-12-16", app_version: "2.40.0", plugin_id: "aoi", route_kind: "exclusive",
      anomaly_type: "exclusive_malformed", stage: "parse", event_name: "narrativeMessage",
      reason: "null_plan", error_class: "-", anomaly_events: 3, affected_users: 2,
      max_active_leases: 1, sum_stale_drops: 0, sum_degraded_delta: 0, max_degraded_count: 0,
      sum_mismatch_count: 0, sum_isolated_failures: 0,
    },
  ], [
    { event_date: "2026-12-16", event_timestamp: 1765880000000, event_id: "e1", device_key: "d1", anomaly_type: "exclusive_malformed" },
    { event_date: "2026-12-16", event_timestamp: 1765880001000, event_id: "e2", device_key: "d1", anomaly_type: "exclusive_malformed" },
  ]);
  assert.equal(p1Only.status, "p1");
  assert.equal(p1Only.p0Events, 0);
  assert.equal(p1Only.p1Events, 3);
  assert.equal(p1Only.recentDistinctDevices, 1);

  const mixed = ModelRollout.evaluateAnomalies([
    { event_date: "2026-12-16", plugin_id: "sumi", route_kind: "plugin", anomaly_type: "soundstage_tts_rejected", anomaly_events: 4, affected_users: 3 },
    { event_date: "2026-12-16", plugin_id: "sumi", route_kind: "plugin", anomaly_type: "degraded_or_quarantined", anomaly_events: 2, affected_users: 2 },
  ], []);
  assert.equal(mixed.status, "p0");
  assert.equal(mixed.totalEvents, 6);
  assert.equal(mixed.p0Events, 2);
  assert.equal(mixed.p1Events, 4);
  assert.equal(mixed.summary[0].anomaly_type, "degraded_or_quarantined");
});

test("stream cutover highlights degraded traffic in red and plugin vs legacy regressions by exact thresholds", () => {
  // Latency threshold check: >= 15% AND >= 300ms
  assert.equal(ModelRollout.isLatencyRegression(1200, 1000).regressed, false); // +20% but +200ms < 300ms
  assert.equal(ModelRollout.isLatencyRegression(4400, 4000).regressed, false); // +400ms but +10% < 15%
  assert.equal(ModelRollout.isLatencyRegression(2300, 2000).regressed, true);  // +15% and +300ms exact
  assert.equal(ModelRollout.isLatencyRegression(1300, 1000).regressed, true);  // +30% and +300ms

  const res = ModelRollout.evaluateStreamCutover([
    // Version 2.40.0 / Sumi: plugin has -0.50pp completion drop + p90 first_content regression + degraded row
    {
      app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
      streams: 1000, users: 400, completed_rate: 0.985, timeout_ratio: 0.005, network_ratio: 0.005,
      server_ratio: 0.005, other_failed_ratio: 0, p50_first_content_ms: 800, p90_first_content_ms: 2000,
      p50_total_ms: 3000, p90_total_ms: 6000, exit_during_stream_ratio: 0.02,
    },
    {
      app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
      streams: 500, users: 200, completed_rate: 0.980, timeout_ratio: 0.010, network_ratio: 0.005,
      server_ratio: 0.005, other_failed_ratio: 0, p50_first_content_ms: 950, p90_first_content_ms: 2350,
      p50_total_ms: 3100, p90_total_ms: 6400, exit_during_stream_ratio: 0.02,
    },
    {
      app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "degraded",
      streams: 10, users: 6, completed_rate: 0.90, timeout_ratio: 0.05, network_ratio: 0.05,
      server_ratio: 0, other_failed_ratio: 0, p50_first_content_ms: 900, p90_first_content_ms: 2100,
      p50_total_ms: 3000, p90_total_ms: 6000, exit_during_stream_ratio: 0.01,
    },
    // Version 2.40.0 / Vanilla V2: healthy within threshold (-0.49pp completion, +200ms/+20% latency)
    {
      app_version: "2.40.0", chat_service: "Vanilla V2", model_plugin_id: "vanilla-v2", model_route_kind: "legacy",
      streams: 800, users: 300, completed_rate: 0.990, p50_first_content_ms: 1000, p90_first_content_ms: 1000,
      p50_total_ms: 4000, p90_total_ms: 4000,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V2", model_plugin_id: "vanilla-v2", model_route_kind: "plugin",
      streams: 20, users: 15, completed_rate: 0.9851, p50_first_content_ms: 1200, p90_first_content_ms: 1200,
      p50_total_ms: 4400, p90_total_ms: 4400,
    },
    // Old pre-2113 version must sort after post-2113 rows
    {
      app_version: "2.39.0", chat_service: "Sumi", model_plugin_id: "(pre-2113)", model_route_kind: "(pre-2113)",
      streams: 50000, users: 12000, completed_rate: 0.99, p50_first_content_ms: 800, p90_first_content_ms: 1900,
      p50_total_ms: 3000, p90_total_ms: 5800,
    },
  ]);

  assert.equal(res.totals.degradedStreams, 10);
  assert.ok(res.totals.degradedShare > 0);
  assert.equal(res.totals.dangerCount, 1);
  assert.equal(res.totals.warnCount, 1);

  const sumiDegraded = res.rows.find((r) => r.chat_service === "Sumi" && r.model_route_kind === "degraded");
  assert.equal(sumiDegraded.severity, "danger");
  assert.equal(sumiDegraded.smallSample, true);
  assert.equal(sumiDegraded.alerts[0].code, "degraded_traffic");

  const sumiPlugin = res.rows.find((r) => r.chat_service === "Sumi" && r.model_route_kind === "plugin");
  assert.equal(sumiPlugin.severity, "warn");
  assert.deepEqual(
    Array.from(sumiPlugin.alerts, (a) => a.code),
    ["completed_rate_drop", "latency_p90_first_content_ms"],
  );

  const vanillaPlugin = res.rows.find((r) => r.chat_service === "Vanilla V2" && r.model_route_kind === "plugin");
  assert.equal(vanillaPlugin.severity, "ok");
  assert.equal(vanillaPlugin.smallSample, true);

  // Post-2113 cohorts sort before pre-2113 regardless of higher legacy volume
  assert.equal(res.rows[0].app_version, "2.40.0");
  assert.equal(res.rows[res.rows.length - 1].model_route_kind, "(pre-2113)");
});

test("first render, chat error, and Aoi/Sumi image monitoring summarize correctly", () => {
  const renderEval = ModelRollout.evaluateFirstRenderCutover([
    {
      app_version: "2.40.0", chat_service: "Aoi", model_plugin_id: "aoi", model_route_kind: "legacy",
      renders: 200, users: 90, streaming_ratio: 0.95, p50_first_chunk_ms: 600, p90_first_chunk_ms: 1200,
      p50_first_content_ms: 700, p90_first_content_ms: 1500,
    },
    {
      app_version: "2.40.0", chat_service: "Aoi", model_plugin_id: "aoi", model_route_kind: "plugin",
      renders: 150, users: 75, streaming_ratio: 0.96, p50_first_chunk_ms: 650, p90_first_chunk_ms: 1560,
      p50_first_content_ms: 750, p90_first_content_ms: 1650,
    },
  ]);
  assert.equal(renderEval.totals.warnCount, 1);
  assert.equal(renderEval.rows[0].alerts[0].code, "latency_p90_first_chunk_ms");

  const errEval = ModelRollout.evaluateChatErrors([
    {
      app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
      failure_kind: "turn_lost", type: "turn_lost", statusCode: "-", error_count: 5,
      affected_users: 4, stream_count: 1000, error_rate_vs_streams: 0.005, ws_disconnected_cnt: 2, vpn_cnt: 1,
    },
    {
      app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
      failure_kind: "turn_lost", type: "turn_lost", statusCode: "-", error_count: 12,
      affected_users: 9, stream_count: 1000, error_rate_vs_streams: 0.012, ws_disconnected_cnt: 4, vpn_cnt: 3,
    },
  ]);
  assert.equal(errEval.totals.totalErrors, 17);
  assert.equal(errEval.totals.wsDisconnectedCnt, 6);
  assert.equal(errEval.totals.vpnCnt, 4);
  const pluginErr = errEval.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(pluginErr.severity, "warn");
  assert.ok(pluginErr.rateDelta > 0.006);

  const img = ModelRollout.summarizeImageMonitoring(
    [
      { app_version: "2.40.0", model_name: "Aoi (is_comic_img)", status: "success", event_count: 90, users: 40, status_ratio: 0.9, p50_duration_ms: null, p90_duration_ms: null },
      { app_version: "2.40.0", model_name: "Aoi (is_comic_img)", status: "fail", event_count: 10, users: 8, status_ratio: 0.1, p50_duration_ms: null, p90_duration_ms: null },
    ],
    [
      { app_version: "2.40.0", is_success: "true", event_count: 95, users: 50, status_ratio: 0.95, p50_duration_ms: 4200, p90_duration_ms: 7800 },
      { app_version: "2.40.0", is_success: "false", event_count: 5, users: 5, status_ratio: 0.05, p50_duration_ms: 6100, p90_duration_ms: 9000 },
    ],
    [
      { app_version: "2.40.0", error_type: "timeout", event_count: 4, users: 4, share_within_version: 0.8 },
    ],
  );
  assert.equal(img.totals.aoiEvents, 100);
  assert.equal(img.totals.sumiClientResultSuppressed, true);
  assert.equal(img.totals.sumiDisplayEvents, 100);
  assert.equal(img.totals.sumiDisplaySuccessRate, 0.95);
  assert.equal(img.totals.sumiFailedEvents, 4);
  assert.equal(img.resultRows[1].severity, "warn");
});

test("view filter preserves plugin-vs-legacy baselines and HTML renderer escapes untrusted text", () => {
  const raw = {
    anomalySummary: [
      {
        event_date: "2026-12-16", app_version: "2.40.0", plugin_id: "sumi", route_kind: "plugin",
        anomaly_type: "remote_rollback", stage: "-", event_name: "-", reason: "<img src=x onerror=alert(1)>",
        error_class: "-", anomaly_events: 1, affected_users: 1,
      },
    ],
    anomalyRecent: [],
    streamResult: [
      {
        app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
        streams: 1000, users: 400, completed_rate: 0.99, p50_first_content_ms: 800, p90_first_content_ms: 1500,
        p50_total_ms: 3000, p90_total_ms: 5000,
      },
      {
        app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
        streams: 500, users: 200, completed_rate: 0.98, p50_first_content_ms: 900, p90_first_content_ms: 2100,
        p50_total_ms: 3100, p90_total_ms: 5200,
      },
    ],
    firstRender: [],
    chatError: [
      {
        app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
        failure_kind: "turn_lost", type: "turn_lost", statusCode: "-", error_count: 1,
        affected_users: 1, stream_count: 1000, error_rate_vs_streams: 0.001, ws_disconnected_cnt: 0, vpn_cnt: 0,
      },
      {
        app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
        failure_kind: "turn_lost", type: "turn_lost", statusCode: "-", error_count: 10,
        affected_users: 8, stream_count: 1000, error_rate_vs_streams: 0.010, ws_disconnected_cnt: 1, vpn_cnt: 1,
      },
    ],
    imageResult: [],
    sumiDisplay: [],
    sumiFailed: [],
  };

  const baseEvaluated = {
    stream: ModelRollout.evaluateStreamCutover(raw.streamResult),
    firstRender: ModelRollout.evaluateFirstRenderCutover(raw.firstRender),
    chatError: ModelRollout.evaluateChatErrors(raw.chatError),
  };

  // Filtering to routeKind = "plugin" must STILL preserve the legacy comparison alert!
  const filtered = ModelRolloutView.applyEvaluatedFilters(baseEvaluated, raw, {
    appVersion: "", pluginId: "", routeKind: "plugin", hidePre2113: false,
  });
  assert.equal(filtered.stream.rows.length, 1);
  assert.equal(filtered.stream.rows[0].severity, "warn");
  assert.equal(filtered.stream.totals.warnCount, 1);

  const html = ModelRolloutView.renderDashboardHtml(
    filtered,
    { start: "2026-12-10", end: "2026-12-16", options: ModelRollout.collectFilterOptions(raw) },
    { filters: { appVersion: "", pluginId: "", routeKind: "plugin", hidePre2113: false }, recentPage: 0, recentQuery: "", recentSeverity: "" },
  );
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("P0 异常护栏触发"));
  assert.ok(html.includes("Aoi (is_comic_img)"));
  assert.ok(html.includes("chat_image_display_result"));
  assert.ok(html.includes("chat_image_generate_failed"));
  // Higher error rate vs legacy must render with is-bad, not is-good
  assert.ok(html.includes('mr-delta is-bad">+0.90pp'));
});

test("B1: anomaly guardrail never downgrades recent or population P0 when summary is incomplete", () => {
  // Exact reproduction from review: 1 P1 summary row + 1 recent remote_rollback (P0)
  const mixed = ModelRollout.evaluateAnomalies(
    [
      {
        event_date: "2026-12-16", app_version: "2.40.0", plugin_id: "aoi", route_kind: "exclusive",
        anomaly_type: "exclusive_malformed", anomaly_events: 1, affected_users: 1,
      },
    ],
    [
      {
        event_date: "2026-12-16", event_timestamp: 1765880000000, event_id: "p0-1",
        app_version: "2.40.0", plugin_id: "sumi", route_kind: "plugin",
        anomaly_type: "remote_rollback", reason: "remote-config-disabled",
      },
    ],
  );
  assert.equal(mixed.status, "p0");
  assert.equal(mixed.p0Events, 1);
  assert.equal(mixed.p1Events, 1);
  assert.equal(mixed.totalEvents, 2);
  assert.ok(mixed.byType.some((t) => t.anomaly_type === "remote_rollback" && t.severity === "p0"));

  // Population totals from SQL also preserve P0 and flag truncation when summary hits 500-row cap
  const truncated = ModelRollout.evaluateAnomalies(
    [
      {
        event_date: "2026-12-16", app_version: "2.40.0", plugin_id: "aoi", route_kind: "exclusive",
        anomaly_type: "exclusive_malformed", anomaly_events: 10, affected_users: 5,
        total_anomaly_events: 512, total_p0_events: 2, total_p1_events: 510, total_groups: 505,
      },
    ],
    [],
  );
  assert.equal(truncated.status, "p0");
  assert.equal(truncated.p0Events, 2);
  assert.equal(truncated.totalEvents, 512);
  assert.equal(truncated.summaryTruncated, true);
  assert.equal(truncated.totalGroups, 505);

  // Filtered view against a truncated summary must NEVER report green healthy ("ok")
  const rawTruncated = {
    anomalySummary: [
      {
        event_date: "2026-12-16", app_version: "2.40.0", plugin_id: "aoi", route_kind: "exclusive",
        anomaly_type: "exclusive_malformed", anomaly_events: 10, affected_users: 5,
        total_anomaly_events: 512, total_p0_events: 2, total_p1_events: 510, total_groups: 505,
      },
    ],
    anomalyRecent: [],
    streamResult: [],
    firstRender: [],
    chatError: [],
    imageResult: [],
    sumiDisplay: [],
    sumiFailed: [],
  };
  const baseEval = {
    stream: ModelRollout.evaluateStreamCutover([]),
    firstRender: ModelRollout.evaluateFirstRenderCutover([]),
    chatError: ModelRollout.evaluateChatErrors([]),
  };
  const filteredTrunc = ModelRolloutView.applyEvaluatedFilters(baseEval, rawTruncated, {
    appVersion: "", pluginId: "sumi", routeKind: "", hidePre2113: false,
  });
  assert.equal(filteredTrunc.anomalies.status, "incomplete");
  assert.equal(filteredTrunc.anomalies.summaryTruncated, true);
  assert.equal(filteredTrunc.anomalies.sourceTruncated, true);
  assert.equal(filteredTrunc.anomalies.totalGroups, 505);
  const truncHtml = ModelRolloutView.renderDashboardHtml(
    filteredTrunc,
    { start: "2026-12-10", end: "2026-12-16", options: ModelRollout.collectFilterOptions(rawTruncated) },
    { filters: { appVersion: "", pluginId: "sumi", routeKind: "", hidePre2113: false }, recentPage: 0, recentQuery: "", recentSeverity: "" },
  );
  assert.ok(truncHtml.includes("覆盖不完整"));
  assert.ok(truncHtml.includes("全量 505 组"));
  assert.ok(!truncHtml.includes("全量 0"));
  assert.ok(!truncHtml.includes("异常护栏健康（0 条事件）"));

  // Recent-only P0 with empty summary must never render the contradictory green healthy summary row
  const rawRecentOnly = {
    anomalySummary: [],
    anomalyRecent: [
      {
        event_date: "2026-12-16", event_timestamp: 1765880000000, event_id: "p0-recent-1",
        app_version: "2.40.0", plugin_id: "sumi", route_kind: "plugin",
        anomaly_type: "remote_rollback", reason: "remote-config-disabled",
      },
    ],
    streamResult: [],
    firstRender: [],
    chatError: [],
    imageResult: [],
    sumiDisplay: [],
    sumiFailed: [],
  };
  const recentOnlyEval = ModelRolloutView.applyEvaluatedFilters(baseEval, rawRecentOnly, {
    appVersion: "", pluginId: "", routeKind: "", hidePre2113: false,
  });
  const recentOnlyHtml = ModelRolloutView.renderDashboardHtml(
    recentOnlyEval,
    { start: "2026-12-10", end: "2026-12-16", options: ModelRollout.collectFilterOptions(rawRecentOnly) },
    { filters: { appVersion: "", pluginId: "", routeKind: "", hidePre2113: false }, recentPage: 0, recentQuery: "", recentSeverity: "" },
  );
  assert.ok(recentOnlyHtml.includes("P0 异常护栏触发"));
  assert.ok(!recentOnlyHtml.includes("mr-empty-ok"));
  assert.ok(!recentOnlyHtml.includes("当前区间无异常护栏事件"));
});

test("I1: multi-legacy percentile comparisons never average group quantiles and use SQL pooled baselines when available", () => {
  // Exact reproduction from review: 950 @ 1000ms + 50 @ 10000ms vs plugin 1400ms
  // Without SQL pooled percentiles, latency comparison must be suppressed instead of averaging to 1450ms.
  const withoutPool = ModelRollout.evaluateStreamCutover([
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "default-text-route",
      model_route_kind: "plugin", streams: 300, users: 150, completed_rate: 0.99,
      p50_first_content_ms: 800, p90_first_content_ms: 1400, p50_total_ms: 2500, p90_total_ms: 4000,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "none",
      model_route_kind: "legacy", streams: 950, users: 400, completed_rate: 0.99,
      p50_first_content_ms: 600, p90_first_content_ms: 1000, p50_total_ms: 2000, p90_total_ms: 3500,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "other-legacy",
      model_route_kind: "legacy", streams: 50, users: 30, completed_rate: 0.99,
      p50_first_content_ms: 5000, p90_first_content_ms: 10000, p50_total_ms: 8000, p90_total_ms: 15000,
    },
  ]);
  const pluginNoPool = withoutPool.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(pluginNoPool.latencyBaselineUnavailable, true);
  assert.equal(pluginNoPool.baseline.p90_first_content_ms, null);
  assert.equal(Object.keys(pluginNoPool.latencyDeltas).length, 0);

  // With SQL observation-level pooled legacy baseline (true P90 = 1000ms), 1400ms MUST trigger regression!
  const withPool = ModelRollout.evaluateStreamCutover([
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "default-text-route",
      model_route_kind: "plugin", streams: 300, users: 150, completed_rate: 0.99,
      p50_first_content_ms: 800, p90_first_content_ms: 1400, p50_total_ms: 2500, p90_total_ms: 4000,
      legacy_pool_streams: 1000, legacy_pool_completed_rate: 0.99,
      legacy_pool_p50_first_content_ms: 750, legacy_pool_p90_first_content_ms: 1000,
      legacy_pool_p50_total_ms: 2400, legacy_pool_p90_total_ms: 3800,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "none",
      model_route_kind: "legacy", streams: 950, users: 400, completed_rate: 0.99,
      p50_first_content_ms: 600, p90_first_content_ms: 1000, p50_total_ms: 2000, p90_total_ms: 3500,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "other-legacy",
      model_route_kind: "legacy", streams: 50, users: 30, completed_rate: 0.99,
      p50_first_content_ms: 5000, p90_first_content_ms: 10000, p50_total_ms: 8000, p90_total_ms: 15000,
    },
  ]);
  const pluginPool = withPool.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(pluginPool.latencyBaselineUnavailable, false);
  assert.equal(pluginPool.severity, "warn");
  assert.deepEqual(Array.from(pluginPool.alerts, (a) => a.code), ["latency_p90_first_content_ms"]);

  // Same rule holds for first render cutover
  const renderNoPool = ModelRollout.evaluateFirstRenderCutover([
    { app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "default-text-route", model_route_kind: "plugin", renders: 100, p90_first_content_ms: 1400 },
    { app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "none", model_route_kind: "legacy", renders: 950, p90_first_content_ms: 1000 },
    { app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "other", model_route_kind: "legacy", renders: 50, p90_first_content_ms: 10000 },
  ]);
  const rPlugin = renderNoPool.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(rPlugin.latencyBaselineUnavailable, true);
  assert.equal(renderNoPool.comparisons.length, 0);

  // Re-review I1 reproduction: when a single visible NON-MATCHING legacy cohort (1000ms) coexists with
  // SQL pooled legacy baseline (1600ms), SQL pool MUST win after exact plugin match -> plugin 1500ms is healthy!
  const poolBeatsNonmatchingSingle = ModelRollout.evaluateStreamCutover([
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "default-text-route",
      model_route_kind: "plugin", streams: 300, users: 150, completed_rate: 0.99,
      p50_first_content_ms: 700, p90_first_content_ms: 1500, p50_total_ms: 2500, p90_total_ms: 4000,
      legacy_pool_streams: 2000, legacy_pool_completed_rate: 0.99,
      legacy_pool_p50_first_content_ms: 750, legacy_pool_p90_first_content_ms: 1600,
      legacy_pool_p50_total_ms: 2500, legacy_pool_p90_total_ms: 4200,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "none",
      model_route_kind: "legacy", streams: 500, users: 200, completed_rate: 0.99,
      p50_first_content_ms: 600, p90_first_content_ms: 1000, p50_total_ms: 2000, p90_total_ms: 3500,
    },
  ]);
  const pPoolWin = poolBeatsNonmatchingSingle.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(pPoolWin.baseline.source, "sql_pool");
  assert.equal(pPoolWin.severity, "ok");

  const renderPoolWins = ModelRollout.evaluateFirstRenderCutover([
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "default-text-route",
      model_route_kind: "plugin", renders: 300, p90_first_content_ms: 1500,
      legacy_pool_renders: 2000, legacy_pool_p90_first_content_ms: 1600,
    },
    {
      app_version: "2.40.0", chat_service: "Vanilla V3", model_plugin_id: "none",
      model_route_kind: "legacy", renders: 500, p90_first_content_ms: 1000,
    },
  ]);
  const rPoolWin = renderPoolWins.rows.find((r) => r.model_route_kind === "plugin");
  assert.equal(rPoolWin.baseline.source, "sql_pool");
  assert.equal(rPoolWin.severity, "ok");
});

test("I2: chat-error comparison matches exact statusCode and never mixes HTTP 500 with HTTP 503", () => {
  // Exact reproduction from review: legacy 500 (0.1%), legacy 503 (5%), plugin 500 (1%)
  const res = ModelRollout.evaluateChatErrors([
    {
      app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
      failure_kind: "http_error", type: "send_failed", statusCode: "500",
      error_count: 1, affected_users: 1, stream_count: 1000, error_rate_vs_streams: 0.001,
    },
    {
      app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "legacy",
      failure_kind: "http_error", type: "send_failed", statusCode: "503",
      error_count: 50, affected_users: 40, stream_count: 1000, error_rate_vs_streams: 0.050,
    },
    {
      app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
      failure_kind: "http_error", type: "send_failed", statusCode: "500",
      error_count: 10, affected_users: 9, stream_count: 1000, error_rate_vs_streams: 0.010,
    },
  ]);
  const plugin500 = res.rows.find((r) => r.model_route_kind === "plugin" && r.statusCode === "500");
  assert.equal(plugin500.severity, "warn");
  assert.ok(Math.abs(plugin500.rateDelta - 0.009) < 1e-9);
});

test("I3 & M1: population totals preserve true coverage under SQL limits and error-only post-2113 suppresses no-data banner", () => {
  const streamEval = ModelRollout.evaluateStreamCutover([
    {
      app_version: "2.40.0", chat_service: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
      streams: 100, users: 50, completed_rate: 0.99,
      total_all_streams: 10000, total_post2113_streams: 200, total_degraded_streams: 5, total_groups: 620,
    },
  ]);
  assert.equal(streamEval.totals.totalStreams, 10000);
  assert.equal(streamEval.totals.post2113Streams, 200);
  assert.equal(streamEval.totals.degradedStreams, 5);
  assert.equal(streamEval.totals.degradedShare, 0.025);
  assert.equal(streamEval.totals.truncated, true);

  // Error-only post-2113 traffic (send failures before stream creation) must NOT show the no-PR-2113 banner
  const rawErrorOnly = {
    anomalySummary: [],
    anomalyRecent: [],
    streamResult: [],
    firstRender: [],
    chatError: [
      {
        app_version: "2.40.0", model: "Sumi", model_plugin_id: "sumi", model_route_kind: "plugin",
        failure_kind: "http_error", type: "send_failed", statusCode: "500",
        error_count: 3, affected_users: 2, stream_count: 0, error_rate_vs_streams: null,
        total_all_errors: 3, total_post2113_errors: 3, total_degraded_errors: 0, total_groups: 1,
      },
    ],
    imageResult: [],
    sumiDisplay: [],
    sumiFailed: [],
  };
  const baseEval = {
    stream: ModelRollout.evaluateStreamCutover(rawErrorOnly.streamResult),
    firstRender: ModelRollout.evaluateFirstRenderCutover(rawErrorOnly.firstRender),
    chatError: ModelRollout.evaluateChatErrors(rawErrorOnly.chatError),
  };
  const viewData = ModelRolloutView.applyEvaluatedFilters(baseEval, rawErrorOnly, {
    appVersion: "", pluginId: "", routeKind: "", hidePre2113: false,
  });
  const html = ModelRolloutView.renderDashboardHtml(
    viewData,
    { start: "2026-12-10", end: "2026-12-16", options: ModelRollout.collectFilterOptions(rawErrorOnly) },
    { filters: { appVersion: "", pluginId: "", routeKind: "", hidePre2113: false }, recentPage: 0, recentQuery: "", recentSeverity: "" },
  );
  assert.ok(!html.includes("当前区间尚未检测到 PR #2113"));

  // Re-review I3: image population numerators from SQL match population denominators, and missing numerators
  // under truncation suppress incomplete counts/rates instead of mixing truncated rows with population totals.
  const imgPop = ModelRollout.summarizeImageMonitoring(
    [
      {
        app_version: "2.40.0", model_name: "Aoi (is_comic_img)", status: "success", event_count: 50, users: 20, status_ratio: 1,
        total_all_events: 1000, total_aoi_events: 400, total_sumi_result_events: 15, total_groups: 350,
      },
    ],
    [
      {
        app_version: "2.40.0", is_success: "true", event_count: 50, users: 25, status_ratio: 1,
        total_all_events: 200, total_success_events: 180, total_groups: 250,
      },
    ],
    [],
  );
  assert.equal(imgPop.totals.totalResultEvents, 1000);
  assert.equal(imgPop.totals.aoiEvents, 400);
  assert.equal(imgPop.totals.sumiResultEvents, 15);
  assert.equal(imgPop.totals.sumiClientResultSuppressed, false);
  assert.equal(imgPop.totals.sumiDisplaySuccessRate, 0.9);

  const imgTruncNoNumerators = ModelRollout.summarizeImageMonitoring(
    [
      {
        app_version: "2.40.0", model_name: "Aoi (is_comic_img)", status: "success", event_count: 50, users: 20, status_ratio: 1,
        total_all_events: 1000, total_groups: 350,
      },
    ],
    [
      {
        app_version: "2.40.0", is_success: "true", event_count: 50, users: 25, status_ratio: 1,
        total_all_events: 200, total_groups: 250,
      },
    ],
    [],
  );
  assert.equal(imgTruncNoNumerators.totals.aoiEvents, null);
  assert.equal(imgTruncNoNumerators.totals.sumiClientResultSuppressed, null);
  assert.equal(imgTruncNoNumerators.totals.sumiDisplaySuccessRate, null);

  // Version-filtered truncated image datasets must never present visible counts (incl. 0) as definitive totals
  const rawImgTrunc = {
    anomalySummary: [],
    anomalyRecent: [],
    streamResult: [],
    firstRender: [],
    chatError: [],
    imageResult: [
      {
        app_version: "2.40.0", model_name: "Aoi (is_comic_img)", status: "success", event_count: 50, users: 20, status_ratio: 1,
        total_all_events: 1000, total_aoi_events: 400, total_sumi_result_events: 0, total_groups: 350,
      },
    ],
    sumiDisplay: [
      {
        app_version: "2.40.0", is_success: "true", event_count: 50, users: 25, status_ratio: 1,
        total_all_events: 200, total_success_events: 180, total_groups: 250,
      },
    ],
    sumiFailed: [
      {
        app_version: "2.40.0", error_type: "timeout", event_count: 10, users: 8, share_within_version: 1,
        total_all_events: 80, total_groups: 220,
      },
    ],
  };
  const filteredImgTrunc = ModelRolloutView.applyEvaluatedFilters(
    {
      stream: ModelRollout.evaluateStreamCutover([]),
      firstRender: ModelRollout.evaluateFirstRenderCutover([]),
      chatError: ModelRollout.evaluateChatErrors([]),
    },
    rawImgTrunc,
    { appVersion: "2.39.0", pluginId: "", routeKind: "", hidePre2113: false },
  );
  assert.equal(filteredImgTrunc.image.totals.totalResultEvents, null);
  assert.equal(filteredImgTrunc.image.totals.sumiDisplayEvents, null);
  assert.equal(filteredImgTrunc.image.totals.sumiFailedEvents, null);
  assert.equal(filteredImgTrunc.image.totals.resultFilteredTruncated, true);
  assert.equal(filteredImgTrunc.image.totals.resultTotalGroups, 350);
  const imgTruncHtml = ModelRolloutView.renderDashboardHtml(
    filteredImgTrunc,
    { start: "2026-12-10", end: "2026-12-16", options: ModelRollout.collectFilterOptions(rawImgTrunc) },
    { filters: { appVersion: "2.39.0", pluginId: "", routeKind: "", hidePre2113: false }, recentPage: 0, recentQuery: "", recentSeverity: "" },
  );
  assert.ok(imgTruncHtml.includes("版本筛选计数不完备"));
  assert.ok(imgTruncHtml.includes("不代表真实为 0"));
  assert.ok(imgTruncHtml.includes("0 / 350"));
});

test("I4: refreshing or changing quick range on model_rollout does not bypass prefetch or invalidate other tabs", async () => {
  const listeners = new Map();
  function makeEl(id, extra = {}) {
    const el = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      className: "",
      dataset: extra.dataset || {},
      style: {},
      classList: {
        classes: new Set(),
        add(c) { this.classes.add(c); },
        remove(c) { this.classes.delete(c); },
        toggle(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); },
        contains(c) { return this.classes.has(c); },
      },
      addEventListener(type, fn) {
        if (!listeners.has(id)) listeners.set(id, {});
        listeners.get(id)[type] = fn;
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      replaceChildren() {},
      append() {},
      ...extra,
    };
    return el;
  }

  const elements = {
    startDate: makeEl("startDate", { value: "2026-12-09" }),
    endDate: makeEl("endDate", { value: "2026-12-15" }),
    refreshBtn: makeEl("refreshBtn"),
    applyJank: makeEl("applyJank"),
    applyCold: makeEl("applyCold"),
    jankThreshold: makeEl("jankThreshold", { value: "10" }),
    coldThreshold: makeEl("coldThreshold", { value: "2000" }),
    globalStatus: makeEl("globalStatus"),
    statusDot: makeEl("statusDot"),
    statusFootText: makeEl("statusFootText"),
    pageTitle: makeEl("pageTitle"),
    pageDesc: makeEl("pageDesc"),
    anrFrame: makeEl("anrFrame"),
    "sec-model_rollout": makeEl("sec-model_rollout"),
    "sec-stability": makeEl("sec-stability"),
  };
  const chip2 = makeEl("chip2", { dataset: { days: "2" } });
  const chip7 = makeEl("chip7", { dataset: { days: "7" } });
  const navRollout = makeEl("navRollout", { dataset: { section: "model_rollout" } });
  const navStability = makeEl("navStability", { dataset: { section: "stability" } });

  let fetchCalls = 0;
  let prefetchLookups = 0;
  const window = {
    location: { hash: "#model-rollout", origin: "https://datasage.flow.chat" },
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    ModelRolloutView: { render() {} },
    ApmPrefetch: {
      async load() { return true; },
      covers() { return false; },
      lookup() { prefetchLookups += 1; return null; },
      info() { return { complete: true }; },
    },
  };
  const document = {
    body: { appendChild() {} },
    createElement: () => makeEl("created"),
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => (sel === "#quickRange .active" ? chip7 : null),
    querySelectorAll: (sel) => {
      if (sel === ".nav-item") return [navRollout, navStability];
      if (sel === "#quickRange .quick-chip") return [chip2, chip7];
      if (sel === ".view") return [elements["sec-model_rollout"], elements["sec-stability"]];
      return [];
    },
    addEventListener() {},
  };
  const fetch = async (_url, opts) => {
    fetchCalls += 1;
    const body = JSON.parse(opts.body);
    return {
      ok: true,
      async json() {
        return { datasets: Object.fromEntries(body.datasets.map((n) => [n, { columns: [], rows: [] }])) };
      },
    };
  };

  const context = {
    window,
    document,
    location: window.location,
    fetch,
    URL,
    URLSearchParams,
    Intl,
    Date,
    Promise,
    Set,
    Map,
    Symbol,
    Number,
    Object,
    Array,
    String,
    Error,
    setTimeout,
    clearTimeout,
  };
  // This non-ANR shell intentionally omits the optional evidence control.
  assert.equal(document.getElementById("anrEvidence"), null);
  assert.equal(document.getElementById("anrEvidenceControl"), null);
  const appSrc = readFileSync(new URL("../app.js", import.meta.url), "utf8")
    + "\nwindow.__testState = () => ({ enhancedAnr: state.enhancedAnr, bypassSnapshot: state.bypassSnapshot, loadedSections: { ...state.loadedSections }, currentSection });";
  runInNewContext(appSrc, context);
  await new Promise((r) => setTimeout(r, 20));

  // Simulate another tab (stability) already loaded from daily prefetch
  runInNewContext("state.loadedSections.stability = true;", context);
  const before = window.__testState();
  assert.equal(before.currentSection, "model_rollout");
  assert.equal(before.enhancedAnr, false);
  assert.equal(before.loadedSections.model_rollout, true);
  assert.equal(before.bypassSnapshot, false);
  assert.equal(before.loadedSections.stability, true);

  // Trigger refreshBtn and quick-range 2-day chip while on model_rollout
  listeners.get("refreshBtn").click();
  await new Promise((r) => setTimeout(r, 20));
  const afterRefresh = window.__testState();
  assert.equal(afterRefresh.bypassSnapshot, false);
  assert.equal(afterRefresh.loadedSections.stability, true);

  listeners.get("chip2").click();
  await new Promise((r) => setTimeout(r, 20));
  const afterChip = window.__testState();
  assert.equal(afterChip.enhancedAnr, false);
  assert.equal(afterChip.bypassSnapshot, false);
  assert.equal(afterChip.loadedSections.stability, true);
  assert.ok(fetchCalls >= 9);
  assert.equal(prefetchLookups, 0);
});
