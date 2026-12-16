/* Chat multi-model plugin rollout (Phase 2 / Phase 3) analysis & alerting rules. */
(function (global) {
  "use strict";

  const PRE_2113 = "(pre-2113)";
  const KNOWN_PLUGINS = ["vanilla-v2", "default-text-route", "sumi", "aoi", "mur"];
  const ROUTE_KIND_ORDER = ["degraded", "plugin", "shadow", "exclusive", "legacy", PRE_2113];

  const P0_ANOMALY_TYPES = new Set([
    "degraded_or_quarantined",
    "soundstage_tts_quarantined",
    "exclusive_degraded",
    "captured_dispatch_failed",
    "shadow_mismatch",
    "remote_rollback",
  ]);

  const P1_ANOMALY_TYPES = new Set([
    "exclusive_malformed",
    "soundstage_tts_rejected",
  ]);

  const ANOMALY_TYPE_LABELS = {
    degraded_or_quarantined: "降级 / 隔离 (P0)",
    remote_rollback: "远程回滚 (P0)",
    shadow_mismatch: "Shadow 不一致 (P0)",
    exclusive_degraded: "独占事件降级 (P0)",
    captured_dispatch_failed: "Captured 分发失败 (P0)",
    soundstage_tts_quarantined: "SoundStage TTS 隔离 (P0)",
    exclusive_malformed: "独占载荷畸形 (P1)",
    soundstage_tts_rejected: "SoundStage TTS 拒收 (P1)",
  };

  const THRESHOLDS = {
    completionDropPp: 0.005, // 0.5pp
    latencyRegressionRatio: 0.15, // +15%
    latencyRegressionMinMs: 300, // +300ms
    smallSampleStreams: 30,
    lowConfidenceStreams: 100,
    epsilon: 1e-9,
  };

  function num(v) {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function numOrZero(v) {
    const n = num(v);
    return n == null ? 0 : n;
  }

  function str(v, fallback = "") {
    if (v == null) return fallback;
    const s = String(v).trim();
    return s || fallback;
  }

  function normalizeRows(dataset) {
    if (!dataset) return [];
    const rows = Array.isArray(dataset) ? dataset : dataset.rows;
    if (!Array.isArray(rows)) return [];
    const columns = Array.isArray(dataset.columns) ? dataset.columns : [];
    return rows.map((row) => {
      if (Array.isArray(row) && columns.length) {
        return Object.fromEntries(columns.map((col, idx) => [col, row[idx]]));
      }
      return row && typeof row === "object" ? row : {};
    });
  }

  function classifyAnomalySeverity(anomalyType) {
    const type = str(anomalyType);
    if (P0_ANOMALY_TYPES.has(type)) return "p0";
    if (P1_ANOMALY_TYPES.has(type)) return "p1";
    return type ? "p1" : "ok";
  }

  function severityRank(level) {
    if (level === "p0" || level === "danger") return 0;
    if (level === "p1" || level === "warn") return 1;
    return 2;
  }

  function routeOrder(kind) {
    const idx = ROUTE_KIND_ORDER.indexOf(kind);
    return idx >= 0 ? idx : ROUTE_KIND_ORDER.length;
  }

  function compareVersionsDesc(a, b) {
    const sa = str(a);
    const sb = str(b);
    if (sa === sb) return 0;
    const pa = sa.split(/[^0-9]+/).filter(Boolean).map(Number);
    const pb = sb.split(/[^0-9]+/).filter(Boolean).map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const va = pa[i] ?? -1;
      const vb = pb[i] ?? -1;
      if (va !== vb) return vb - va;
    }
    return sb.localeCompare(sa);
  }

  function evaluateAnomalies(summaryInput, recentInput) {
    const summaryRows = normalizeRows(summaryInput).map((row) => {
      const anomalyType = str(row.anomaly_type, "unknown");
      const severity = classifyAnomalySeverity(anomalyType);
      return {
        event_date: str(row.event_date, "-"),
        app_version: str(row.app_version, "unknown"),
        plugin_id: str(row.plugin_id, "unknown"),
        route_kind: str(row.route_kind, "unknown"),
        anomaly_type: anomalyType,
        stage: str(row.stage, "-"),
        event_name: str(row.event_name, "-"),
        reason: str(row.reason, "-"),
        error_class: str(row.error_class, "-"),
        anomaly_events: numOrZero(row.anomaly_events),
        affected_users: numOrZero(row.affected_users),
        max_active_leases: numOrZero(row.max_active_leases),
        sum_stale_drops: numOrZero(row.sum_stale_drops),
        sum_degraded_delta: numOrZero(row.sum_degraded_delta),
        max_degraded_count: numOrZero(row.max_degraded_count),
        sum_mismatch_count: numOrZero(row.sum_mismatch_count),
        sum_isolated_failures: numOrZero(row.sum_isolated_failures),
        severity,
      };
    });

    summaryRows.sort((a, b) =>
      severityRank(a.severity) - severityRank(b.severity)
      || b.event_date.localeCompare(a.event_date)
      || b.anomaly_events - a.anomaly_events,
    );

    const recentRows = normalizeRows(recentInput).map((row) => {
      const anomalyType = str(row.anomaly_type, "unknown");
      return {
        event_date: str(row.event_date, "-"),
        event_timestamp: numOrZero(row.event_timestamp),
        event_id: str(row.event_id, "-"),
        app_version: str(row.app_version, "unknown"),
        device_model: str(row.device_model, "-"),
        os_version: str(row.os_version, "-"),
        device_key: str(row.device_key, ""),
        plugin_id: str(row.plugin_id, "unknown"),
        route_kind: str(row.route_kind, "unknown"),
        anomaly_type: anomalyType,
        stage: str(row.stage, "-"),
        event_name: str(row.event_name, "-"),
        reason: str(row.reason, "-"),
        error_class: str(row.error_class, "-"),
        active_leases: num(row.active_leases),
        stale_drops: num(row.stale_drops),
        degraded_delta: num(row.degraded_delta),
        degraded_count: num(row.degraded_count),
        mismatch_count: num(row.mismatch_count),
        isolated_failure_count: num(row.isolated_failure_count),
        severity: classifyAnomalySeverity(anomalyType),
      };
    });

    recentRows.sort((a, b) => b.event_timestamp - a.event_timestamp || b.event_id.localeCompare(a.event_id));

    let totalEvents = 0;
    let p0Events = 0;
    let p1Events = 0;
    let sumDimUsers = 0;
    let maxSingleDimUsers = 0;
    const byTypeMap = new Map();
    const byPluginMap = new Map();

    for (const row of summaryRows) {
      totalEvents += row.anomaly_events;
      sumDimUsers += row.affected_users;
      if (row.affected_users > maxSingleDimUsers) maxSingleDimUsers = row.affected_users;
      if (row.severity === "p0") p0Events += row.anomaly_events;
      else if (row.severity === "p1") p1Events += row.anomaly_events;

      const tEntry = byTypeMap.get(row.anomaly_type) || {
        anomaly_type: row.anomaly_type,
        severity: row.severity,
        events: 0,
        maxUsers: 0,
      };
      tEntry.events += row.anomaly_events;
      tEntry.maxUsers = Math.max(tEntry.maxUsers, row.affected_users);
      byTypeMap.set(row.anomaly_type, tEntry);

      const pEntry = byPluginMap.get(row.plugin_id) || {
        plugin_id: row.plugin_id,
        p0: 0,
        p1: 0,
        total: 0,
      };
      pEntry.total += row.anomaly_events;
      if (row.severity === "p0") pEntry.p0 += row.anomaly_events;
      else if (row.severity === "p1") pEntry.p1 += row.anomaly_events;
      byPluginMap.set(row.plugin_id, pEntry);
    }

    if (totalEvents === 0 && recentRows.length > 0) {
      for (const row of recentRows) {
        totalEvents += 1;
        if (row.severity === "p0") p0Events += 1;
        else if (row.severity === "p1") p1Events += 1;
      }
    }

    const recentDistinctDevices = new Set(recentRows.map((r) => r.device_key).filter(Boolean)).size;
    const status = p0Events > 0 ? "p0" : p1Events > 0 ? "p1" : "ok";

    const byType = [...byTypeMap.values()].sort((a, b) =>
      severityRank(a.severity) - severityRank(b.severity) || b.events - a.events,
    );
    const byPlugin = [...byPluginMap.values()].sort((a, b) => b.p0 - a.p0 || b.total - a.total);

    return {
      status,
      totalEvents,
      p0Events,
      p1Events,
      sumDimUsers,
      maxSingleDimUsers,
      recentDistinctDevices,
      byType,
      byPlugin,
      summary: summaryRows,
      recent: recentRows,
    };
  }

  function isLatencyRegression(pluginMs, legacyMs) {
    const p = num(pluginMs);
    const l = num(legacyMs);
    if (p == null || l == null || l <= 0) return null;
    const diffMs = p - l;
    const ratio = diffMs / l;
    const regressed = diffMs >= THRESHOLDS.latencyRegressionMinMs - THRESHOLDS.epsilon
      && ratio >= THRESHOLDS.latencyRegressionRatio - THRESHOLDS.epsilon;
    return { diffMs, ratio, regressed };
  }

  function weightedAverage(rows, valueKey, weightKey) {
    let weightedSum = 0;
    let totalWeight = 0;
    for (const row of rows) {
      const val = num(row[valueKey]);
      const w = numOrZero(row[weightKey]);
      if (val != null && w > 0) {
        weightedSum += val * w;
        totalWeight += w;
      }
    }
    return totalWeight > 0 ? weightedSum / totalWeight : null;
  }

  function buildBaseline(legacyRows, weightKey, metricKeys) {
    if (!legacyRows.length) return null;
    if (legacyRows.length === 1) {
      const single = legacyRows[0];
      const out = { [weightKey]: numOrZero(single[weightKey]) };
      for (const k of metricKeys) out[k] = num(single[k]);
      return out;
    }
    const out = { [weightKey]: legacyRows.reduce((s, r) => s + numOrZero(r[weightKey]), 0) };
    for (const k of metricKeys) out[k] = weightedAverage(legacyRows, k, weightKey);
    return out;
  }

  function evaluateStreamCutover(inputRows) {
    const metricKeys = [
      "completed_rate",
      "p50_first_content_ms",
      "p90_first_content_ms",
      "p50_total_ms",
      "p90_total_ms",
    ];
    const latencySpecs = [
      ["p50_first_content_ms", "首字 P50"],
      ["p90_first_content_ms", "首字 P90"],
      ["p50_total_ms", "总耗时 P50"],
      ["p90_total_ms", "总耗时 P90"],
    ];

    const normalized = normalizeRows(inputRows).map((row) => ({
      app_version: str(row.app_version, "unknown"),
      chat_service: str(row.chat_service, "(unknown)"),
      model_plugin_id: str(row.model_plugin_id, PRE_2113),
      model_route_kind: str(row.model_route_kind, PRE_2113),
      streams: numOrZero(row.streams),
      users: numOrZero(row.users),
      completed_rate: num(row.completed_rate),
      timeout_ratio: num(row.timeout_ratio),
      network_ratio: num(row.network_ratio),
      server_ratio: num(row.server_ratio),
      other_failed_ratio: num(row.other_failed_ratio),
      p50_first_content_ms: num(row.p50_first_content_ms),
      p90_first_content_ms: num(row.p90_first_content_ms),
      p50_total_ms: num(row.p50_total_ms),
      p90_total_ms: num(row.p90_total_ms),
      exit_during_stream_ratio: num(row.exit_during_stream_ratio),
    }));

    const groups = new Map();
    for (const row of normalized) {
      const key = `${row.app_version}\0${row.chat_service}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }

    const evaluatedGroups = [];
    const comparisons = [];
    let totalStreams = 0;
    let post2113Streams = 0;
    let pre2113Streams = 0;
    let degradedStreams = 0;
    let pluginStreams = 0;
    let legacyStreams = 0;
    let shadowStreams = 0;
    let dangerCount = 0;
    let warnCount = 0;

    for (const groupRows of groups.values()) {
      const groupTotalStreams = groupRows.reduce((s, r) => s + r.streams, 0);
      const legacyAll = groupRows.filter((r) => r.model_route_kind === "legacy");
      const groupLegacyBaseline = buildBaseline(legacyAll, "streams", metricKeys);
      const hasPost2113 = groupRows.some((r) => r.model_route_kind !== PRE_2113);

      let groupWorstSeverity = "ok";
      const annotatedGroup = groupRows.map((row) => {
        totalStreams += row.streams;
        if (row.model_route_kind === PRE_2113) pre2113Streams += row.streams;
        else post2113Streams += row.streams;
        if (row.model_route_kind === "degraded") degradedStreams += row.streams;
        else if (row.model_route_kind === "plugin") pluginStreams += row.streams;
        else if (row.model_route_kind === "legacy") legacyStreams += row.streams;
        else if (row.model_route_kind === "shadow") shadowStreams += row.streams;

        const shareInGroup = groupTotalStreams > 0 ? row.streams / groupTotalStreams : 0;
        const smallSample = row.streams < THRESHOLDS.smallSampleStreams;
        const lowConfidence = row.streams < THRESHOLDS.lowConfidenceStreams;
        const alerts = [];
        let baseline = null;
        let completedDelta = null;
        const latencyDeltas = {};

        if (row.model_route_kind === "degraded" && row.streams > 0) {
          alerts.push({
            level: "danger",
            code: "degraded_traffic",
            text: `degraded 降级 ${(shareInGroup * 100).toFixed(2)}%`,
          });
        }

        if (row.model_route_kind === "plugin") {
          const exactLegacy = legacyAll.filter((l) => l.model_plugin_id === row.model_plugin_id);
          baseline = exactLegacy.length
            ? buildBaseline(exactLegacy, "streams", metricKeys)
            : groupLegacyBaseline;

          if (baseline) {
            if (row.completed_rate != null && baseline.completed_rate != null) {
              completedDelta = row.completed_rate - baseline.completed_rate;
              if (-completedDelta >= THRESHOLDS.completionDropPp - THRESHOLDS.epsilon) {
                alerts.push({
                  level: "warn",
                  code: "completed_rate_drop",
                  text: `完成率 ${(completedDelta * 100).toFixed(2)}pp`,
                });
              }
            }
            for (const [key, label] of latencySpecs) {
              const reg = isLatencyRegression(row[key], baseline[key]);
              if (reg) {
                latencyDeltas[key] = reg;
                if (reg.regressed) {
                  alerts.push({
                    level: "warn",
                    code: `latency_${key}`,
                    text: `${label} +${Math.round(reg.diffMs)}ms (+${(reg.ratio * 100).toFixed(1)}%)`,
                  });
                }
              }
            }
          }
        }

        const severity = alerts.some((a) => a.level === "danger")
          ? "danger"
          : alerts.some((a) => a.level === "warn")
            ? "warn"
            : "ok";

        if (severity === "danger") dangerCount += 1;
        else if (severity === "warn") warnCount += 1;

        if (severityRank(severity) < severityRank(groupWorstSeverity)) {
          groupWorstSeverity = severity;
        }

        const enriched = {
          ...row,
          groupTotalStreams,
          shareInGroup,
          smallSample,
          lowConfidence,
          baseline,
          completedDelta,
          latencyDeltas,
          alerts,
          severity,
        };

        if (row.model_route_kind === "plugin" && baseline) {
          comparisons.push({
            app_version: row.app_version,
            chat_service: row.chat_service,
            model_plugin_id: row.model_plugin_id,
            plugin: enriched,
            legacy: baseline,
            completedDelta,
            latencyDeltas,
            alerts,
            severity,
          });
        }
        return enriched;
      });

      annotatedGroup.sort((a, b) =>
        routeOrder(a.model_route_kind) - routeOrder(b.model_route_kind)
        || b.streams - a.streams
        || a.model_plugin_id.localeCompare(b.model_plugin_id),
      );

      evaluatedGroups.push({
        app_version: groupRows[0].app_version,
        chat_service: groupRows[0].chat_service,
        hasPost2113,
        severity: groupWorstSeverity,
        totalStreams: groupTotalStreams,
        rows: annotatedGroup,
      });
    }

    evaluatedGroups.sort((a, b) =>
      Number(b.hasPost2113) - Number(a.hasPost2113)
      || severityRank(a.severity) - severityRank(b.severity)
      || b.totalStreams - a.totalStreams
      || compareVersionsDesc(a.app_version, b.app_version)
      || a.chat_service.localeCompare(b.chat_service),
    );

    comparisons.sort((a, b) =>
      severityRank(a.severity) - severityRank(b.severity)
      || b.plugin.streams - a.plugin.streams,
    );

    const rows = evaluatedGroups.flatMap((g) => g.rows);
    const degradedShare = post2113Streams > 0 ? degradedStreams / post2113Streams : 0;

    return {
      rows,
      comparisons,
      totals: {
        totalStreams,
        post2113Streams,
        pre2113Streams,
        degradedStreams,
        degradedShare,
        pluginStreams,
        legacyStreams,
        shadowStreams,
        dangerCount,
        warnCount,
        regressionPairs: comparisons.filter((c) => c.severity !== "ok"),
      },
    };
  }

  function evaluateFirstRenderCutover(inputRows) {
    const metricKeys = [
      "p50_first_chunk_ms",
      "p90_first_chunk_ms",
      "p50_first_content_ms",
      "p90_first_content_ms",
    ];
    const latencySpecs = [
      ["p50_first_chunk_ms", "首包 P50"],
      ["p90_first_chunk_ms", "首包 P90"],
      ["p50_first_content_ms", "首字 P50"],
      ["p90_first_content_ms", "首字 P90"],
    ];

    const normalized = normalizeRows(inputRows).map((row) => ({
      app_version: str(row.app_version, "unknown"),
      chat_service: str(row.chat_service, "(unknown)"),
      model_plugin_id: str(row.model_plugin_id, PRE_2113),
      model_route_kind: str(row.model_route_kind, PRE_2113),
      renders: numOrZero(row.renders),
      users: numOrZero(row.users),
      streaming_ratio: num(row.streaming_ratio),
      p50_first_chunk_ms: num(row.p50_first_chunk_ms),
      p90_first_chunk_ms: num(row.p90_first_chunk_ms),
      p50_first_content_ms: num(row.p50_first_content_ms),
      p90_first_content_ms: num(row.p90_first_content_ms),
    }));

    const groups = new Map();
    for (const row of normalized) {
      const key = `${row.app_version}\0${row.chat_service}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }

    const evaluatedGroups = [];
    const comparisons = [];
    let totalRenders = 0;
    let warnCount = 0;
    let dangerCount = 0;

    for (const groupRows of groups.values()) {
      const groupTotalRenders = groupRows.reduce((s, r) => s + r.renders, 0);
      const legacyAll = groupRows.filter((r) => r.model_route_kind === "legacy");
      const groupLegacyBaseline = buildBaseline(legacyAll, "renders", metricKeys);
      const hasPost2113 = groupRows.some((r) => r.model_route_kind !== PRE_2113);
      let groupWorstSeverity = "ok";

      const annotated = groupRows.map((row) => {
        totalRenders += row.renders;
        const smallSample = row.renders < THRESHOLDS.smallSampleStreams;
        const alerts = [];
        const latencyDeltas = {};
        let baseline = null;

        if (row.model_route_kind === "degraded" && row.renders > 0) {
          alerts.push({
            level: "danger",
            code: "degraded_traffic",
            text: "degraded 降级流量",
          });
        }

        if (row.model_route_kind === "plugin") {
          const exactLegacy = legacyAll.filter((l) => l.model_plugin_id === row.model_plugin_id);
          baseline = exactLegacy.length
            ? buildBaseline(exactLegacy, "renders", metricKeys)
            : groupLegacyBaseline;
          if (baseline) {
            for (const [key, label] of latencySpecs) {
              const reg = isLatencyRegression(row[key], baseline[key]);
              if (reg) {
                latencyDeltas[key] = reg;
                if (reg.regressed) {
                  alerts.push({
                    level: "warn",
                    code: `latency_${key}`,
                    text: `${label} +${Math.round(reg.diffMs)}ms (+${(reg.ratio * 100).toFixed(1)}%)`,
                  });
                }
              }
            }
          }
        }

        const severity = alerts.some((a) => a.level === "danger")
          ? "danger"
          : alerts.some((a) => a.level === "warn")
            ? "warn"
            : "ok";
        if (severity === "danger") dangerCount += 1;
        else if (severity === "warn") warnCount += 1;
        if (severityRank(severity) < severityRank(groupWorstSeverity)) {
          groupWorstSeverity = severity;
        }

        const enriched = {
          ...row,
          groupTotalRenders,
          smallSample,
          baseline,
          latencyDeltas,
          alerts,
          severity,
        };
        if (row.model_route_kind === "plugin" && baseline) {
          comparisons.push({
            app_version: row.app_version,
            chat_service: row.chat_service,
            model_plugin_id: row.model_plugin_id,
            plugin: enriched,
            legacy: baseline,
            latencyDeltas,
            alerts,
            severity,
          });
        }
        return enriched;
      });

      annotated.sort((a, b) =>
        routeOrder(a.model_route_kind) - routeOrder(b.model_route_kind)
        || b.renders - a.renders,
      );

      evaluatedGroups.push({
        app_version: groupRows[0].app_version,
        chat_service: groupRows[0].chat_service,
        hasPost2113,
        severity: groupWorstSeverity,
        totalRenders: groupTotalRenders,
        rows: annotated,
      });
    }

    evaluatedGroups.sort((a, b) =>
      Number(b.hasPost2113) - Number(a.hasPost2113)
      || severityRank(a.severity) - severityRank(b.severity)
      || b.totalRenders - a.totalRenders
      || compareVersionsDesc(a.app_version, b.app_version),
    );

    comparisons.sort((a, b) =>
      severityRank(a.severity) - severityRank(b.severity)
      || b.plugin.renders - a.plugin.renders,
    );

    return {
      rows: evaluatedGroups.flatMap((g) => g.rows),
      comparisons,
      totals: { totalRenders, warnCount, dangerCount },
    };
  }

  function evaluateChatErrors(inputRows) {
    const normalized = normalizeRows(inputRows).map((row) => ({
      app_version: str(row.app_version, "unknown"),
      model: str(row.model, "(unknown)"),
      model_plugin_id: str(row.model_plugin_id, PRE_2113),
      model_route_kind: str(row.model_route_kind, PRE_2113),
      failure_kind: str(row.failure_kind, "(unknown)"),
      type: str(row.type ?? row.err_type, "unknown"),
      statusCode: str(row.statusCode ?? row.status_code, "-"),
      error_count: numOrZero(row.error_count),
      affected_users: numOrZero(row.affected_users),
      stream_count: numOrZero(row.stream_count),
      error_rate_vs_streams: num(row.error_rate_vs_streams),
      ws_disconnected_cnt: numOrZero(row.ws_disconnected_cnt),
      vpn_cnt: numOrZero(row.vpn_cnt),
    }));

    const legacyMap = new Map();
    for (const row of normalized) {
      if (row.model_route_kind !== "legacy") continue;
      const key = `${row.app_version}\0${row.model}\0${row.failure_kind}\0${row.type}`;
      const existing = legacyMap.get(key);
      if (!existing || row.error_count > existing.error_count) legacyMap.set(key, row);
    }

    let totalErrors = 0;
    let post2113Errors = 0;
    let degradedErrors = 0;
    let wsDisconnectedCnt = 0;
    let vpnCnt = 0;

    const rows = normalized.map((row) => {
      totalErrors += row.error_count;
      if (row.model_route_kind !== PRE_2113) post2113Errors += row.error_count;
      if (row.model_route_kind === "degraded") degradedErrors += row.error_count;
      wsDisconnectedCnt += row.ws_disconnected_cnt;
      vpnCnt += row.vpn_cnt;

      const alerts = [];
      let rateDelta = null;
      if (row.model_route_kind === "degraded" && row.error_count > 0) {
        alerts.push({ level: "danger", code: "degraded_error", text: "degraded 降级路径错误" });
      }
      if (row.model_route_kind === "plugin" && row.error_rate_vs_streams != null) {
        const key = `${row.app_version}\0${row.model}\0${row.failure_kind}\0${row.type}`;
        const legacy = legacyMap.get(key);
        if (legacy && legacy.error_rate_vs_streams != null) {
          rateDelta = row.error_rate_vs_streams - legacy.error_rate_vs_streams;
          if (rateDelta >= THRESHOLDS.completionDropPp - THRESHOLDS.epsilon) {
            alerts.push({
              level: "warn",
              code: "error_rate_spike",
              text: `错误率 +${(rateDelta * 100).toFixed(2)}pp vs legacy`,
            });
          }
        }
      }

      const severity = alerts.some((a) => a.level === "danger")
        ? "danger"
        : alerts.some((a) => a.level === "warn")
          ? "warn"
          : "ok";
      return { ...row, rateDelta, alerts, severity };
    });

    rows.sort((a, b) =>
      Number(b.model_route_kind !== PRE_2113) - Number(a.model_route_kind !== PRE_2113)
      || severityRank(a.severity) - severityRank(b.severity)
      || b.error_count - a.error_count,
    );

    return {
      rows,
      totals: { totalErrors, post2113Errors, degradedErrors, wsDisconnectedCnt, vpnCnt },
    };
  }

  function summarizeImageMonitoring(resultInput, sumiDisplayInput, sumiFailedInput) {
    const resultRows = normalizeRows(resultInput).map((row) => {
      const modelName = str(row.model_name, "(unspecified)");
      const status = str(row.status, "unknown");
      const eventCount = numOrZero(row.event_count);
      const statusRatio = num(row.status_ratio);
      const isAoi = modelName === "Aoi (is_comic_img)" || modelName.toLowerCase() === "aoi";
      const isFail = status.toLowerCase() !== "success";
      let severity = "ok";
      if (isFail && eventCount >= 5 && statusRatio != null) {
        if (statusRatio >= 0.15) severity = "danger";
        else if (statusRatio >= 0.05) severity = "warn";
      }
      return {
        app_version: str(row.app_version, "unknown"),
        model_name: modelName,
        status,
        event_count: eventCount,
        users: numOrZero(row.users),
        status_ratio: statusRatio,
        p50_duration_ms: num(row.p50_duration_ms),
        p90_duration_ms: num(row.p90_duration_ms),
        isAoi,
        severity,
      };
    });

    const sumiDisplayRows = normalizeRows(sumiDisplayInput).map((row) => {
      const isSuccess = str(row.is_success, "unknown");
      const eventCount = numOrZero(row.event_count);
      const statusRatio = num(row.status_ratio);
      let severity = "ok";
      if (isSuccess === "false" && eventCount >= 5 && statusRatio != null) {
        if (statusRatio >= 0.15) severity = "danger";
        else if (statusRatio >= 0.05) severity = "warn";
      }
      return {
        app_version: str(row.app_version, "unknown"),
        is_success: isSuccess,
        event_count: eventCount,
        users: numOrZero(row.users),
        status_ratio: statusRatio,
        p50_duration_ms: num(row.p50_duration_ms),
        p90_duration_ms: num(row.p90_duration_ms),
        severity,
      };
    });

    const sumiFailedRows = normalizeRows(sumiFailedInput).map((row) => ({
      app_version: str(row.app_version, "unknown"),
      error_type: str(row.error_type, "unknown"),
      event_count: numOrZero(row.event_count),
      users: numOrZero(row.users),
      share_within_version: num(row.share_within_version),
    }));

    const totalResultEvents = resultRows.reduce((s, r) => s + r.event_count, 0);
    const aoiEvents = resultRows.filter((r) => r.isAoi).reduce((s, r) => s + r.event_count, 0);
    const sumiResultEvents = resultRows
      .filter((r) => r.model_name.toLowerCase() === "sumi")
      .reduce((s, r) => s + r.event_count, 0);
    const sumiDisplayEvents = sumiDisplayRows.reduce((s, r) => s + r.event_count, 0);
    const sumiDisplaySuccessEvents = sumiDisplayRows
      .filter((r) => r.is_success === "true")
      .reduce((s, r) => s + r.event_count, 0);
    const sumiFailedEvents = sumiFailedRows.reduce((s, r) => s + r.event_count, 0);

    return {
      resultRows,
      sumiDisplayRows,
      sumiFailedRows,
      totals: {
        totalResultEvents,
        aoiEvents,
        sumiResultEvents,
        sumiDisplayEvents,
        sumiDisplaySuccessRate: sumiDisplayEvents > 0 ? sumiDisplaySuccessEvents / sumiDisplayEvents : null,
        sumiFailedEvents,
        sumiClientResultSuppressed: sumiResultEvents === 0,
      },
    };
  }

  function collectFilterOptions(raw) {
    const versions = new Set();
    const plugins = new Set(KNOWN_PLUGINS);
    const routes = new Set();

    const add = (rows, pluginField, routeField) => {
      for (const row of normalizeRows(rows)) {
        const v = str(row.app_version);
        if (v) versions.add(v);
        if (pluginField) {
          const p = str(row[pluginField]);
          if (p) plugins.add(p);
        }
        if (routeField) {
          const r = str(row[routeField]);
          if (r) routes.add(r);
        }
      }
    };

    add(raw.anomalySummary, "plugin_id", "route_kind");
    add(raw.anomalyRecent, "plugin_id", "route_kind");
    add(raw.streamResult, "model_plugin_id", "model_route_kind");
    add(raw.firstRender, "model_plugin_id", "model_route_kind");
    add(raw.chatError, "model_plugin_id", "model_route_kind");
    add(raw.imageResult, null, null);
    add(raw.sumiDisplay, null, null);
    add(raw.sumiFailed, null, null);

    return {
      versions: [...versions].sort(compareVersionsDesc),
      plugins: [...plugins].sort((a, b) => {
        const ia = KNOWN_PLUGINS.indexOf(a);
        const ib = KNOWN_PLUGINS.indexOf(b);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        if (a === PRE_2113) return 1;
        if (b === PRE_2113) return -1;
        return a.localeCompare(b);
      }),
      routes: [...routes].sort((a, b) => routeOrder(a) - routeOrder(b) || a.localeCompare(b)),
    };
  }

  function filterDatasets(raw, filters = {}) {
    const appVersion = str(filters.appVersion);
    const pluginId = str(filters.pluginId);
    const routeKind = str(filters.routeKind);
    const hidePre2113 = Boolean(filters.hidePre2113);

    const matchDim = (row, pluginField, routeField) => {
      if (appVersion && str(row.app_version) !== appVersion) return false;
      if (pluginField) {
        const p = str(row[pluginField], PRE_2113);
        if (pluginId && p !== pluginId) return false;
        if (hidePre2113 && p === PRE_2113) return false;
      }
      if (routeField) {
        const r = str(row[routeField], PRE_2113);
        if (routeKind && r !== routeKind) return false;
        if (hidePre2113 && r === PRE_2113) return false;
      }
      return true;
    };

    return {
      anomalySummary: normalizeRows(raw.anomalySummary).filter((r) => matchDim(r, "plugin_id", "route_kind")),
      anomalyRecent: normalizeRows(raw.anomalyRecent).filter((r) => matchDim(r, "plugin_id", "route_kind")),
      streamResult: normalizeRows(raw.streamResult).filter((r) => matchDim(r, "model_plugin_id", "model_route_kind")),
      firstRender: normalizeRows(raw.firstRender).filter((r) => matchDim(r, "model_plugin_id", "model_route_kind")),
      chatError: normalizeRows(raw.chatError).filter((r) => matchDim(r, "model_plugin_id", "model_route_kind")),
      imageResult: normalizeRows(raw.imageResult).filter((r) => matchDim(r, null, null)),
      sumiDisplay: normalizeRows(raw.sumiDisplay).filter((r) => matchDim(r, null, null)),
      sumiFailed: normalizeRows(raw.sumiFailed).filter((r) => matchDim(r, null, null)),
    };
  }

  global.ModelRollout = {
    PRE_2113,
    KNOWN_PLUGINS,
    ROUTE_KIND_ORDER,
    P0_ANOMALY_TYPES,
    P1_ANOMALY_TYPES,
    ANOMALY_TYPE_LABELS,
    THRESHOLDS,
    normalizeRows,
    classifyAnomalySeverity,
    evaluateAnomalies,
    isLatencyRegression,
    evaluateStreamCutover,
    evaluateFirstRenderCutover,
    evaluateChatErrors,
    summarizeImageMonitoring,
    collectFilterOptions,
    filterDatasets,
  };
})(typeof window !== "undefined" ? window : globalThis);
