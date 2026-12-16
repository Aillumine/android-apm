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
