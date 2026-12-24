import base64
import gzip
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from scripts.assemble_prefetch import normalize, validate_ws_totals
from scripts.prepare_prefetch import ON_DEMAND_DATASETS, datasets_from_manifest, render


ROOT = Path(__file__).resolve().parents[1]


class PrefetchTest(unittest.TestCase):
    def test_inventory_and_parameter_rendering(self):
        datasets = datasets_from_manifest((ROOT / "manifest.yaml").read_text())
        self.assertEqual(len(datasets), 58)
        self.assertIn("anr_cpu_range", datasets)
        self.assertIn("anr_replay", datasets)
        self.assertIn("anr_payload", datasets)
        for name in ON_DEMAND_DATASETS:
            self.assertIn(name, datasets)
        sql, names = render(datasets["anr_payload"], {
            "date_start": "2026-11-03", "date_end": "2026-11-04",
            "use_date_end": 1, "jank_threshold": 10, "cold_threshold_ms": 2000,
        })
        self.assertIn("p.event_date >= '2026-11-03'", sql)
        self.assertIn("p.event_date <= '2026-11-04'", sql)
        self.assertEqual(names, ["date_end", "date_start", "use_date_end"])

    def test_model_rollout_datasets_contract_and_prefetch_isolation(self):
        datasets = datasets_from_manifest((ROOT / "manifest.yaml").read_text())
        rollout_names = sorted(name for name in datasets if name.startswith("model_rollout_"))
        self.assertEqual(rollout_names, [
            "model_rollout_anomaly_recent",
            "model_rollout_anomaly_summary",
            "model_rollout_chat_error",
            "model_rollout_first_render",
            "model_rollout_image_result",
            "model_rollout_stream_result",
            "model_rollout_sumi_display",
            "model_rollout_sumi_failed",
        ])
        for name in rollout_names:
            sql, used = render(datasets[name], {"date_start": "2026-12-10", "date_end": "2026-12-16"})
            self.assertEqual(used, ["date_end", "date_start"], name)
            self.assertIn("v.platform = 'Android'", sql, name)
            self.assertIn("GET_JSON_STRING(v.app_info, '$.id') = 'com.flow.mobile'", sql, name)
            self.assertIn("GET_JSON_STRING(v.app_info, '$.app_id') = 'flowgpt_app'", sql, name)
            self.assertNotIn("crc32(", sql.lower(), f"{name} must not apply 1% sampling")

        self.assertIn("Aoi (is_comic_img)", datasets["model_rollout_image_result"])
        self.assertIn("$.result", datasets["model_rollout_image_result"])
        self.assertIn("$.status", datasets["model_rollout_image_result"])
        self.assertIn("$.model_name') = 'Sumi'", datasets["model_rollout_sumi_display"])
        self.assertIn("$.model_name') = 'Sumi'", datasets["model_rollout_sumi_failed"])
        for name in ("model_rollout_stream_result", "model_rollout_first_render", "model_rollout_chat_error"):
            self.assertIn("(pre-2113)", datasets[name], name)
            self.assertIn("WHEN g.model_route_kind = 'degraded' THEN 0" if name != "model_rollout_chat_error"
                          else "WHEN e.model_route_kind = 'degraded' THEN 0", datasets[name], name)
            self.assertIn("COUNT(*) OVER () AS total_groups", datasets[name], name)

        # Completed-only latency predicates & observation-level pooled legacy baselines
        stream_sql = datasets["model_rollout_stream_result"]
        self.assertIn("CASE WHEN result = 'completed' AND first_content_ms >= 0 THEN first_content_ms END", stream_sql)
        self.assertIn("CASE WHEN result = 'completed' AND total_ms >= 0 THEN total_ms END", stream_sql)
        self.assertIn("legacy_pool AS (", stream_sql)
        self.assertIn("legacy_pool_p90_first_content_ms", stream_sql)
        self.assertIn("total_degraded_streams", stream_sql)

        render_sql = datasets["model_rollout_first_render"]
        self.assertIn("legacy_pool AS (", render_sql)
        self.assertIn("legacy_pool_p90_first_chunk_ms", render_sql)

        # Error join aligns all 4 cutover dimensions
        err_sql = datasets["model_rollout_chat_error"]
        for col in ("s.app_version = e.app_version", "s.model = e.model",
                    "s.model_plugin_id = e.model_plugin_id", "s.model_route_kind = e.model_route_kind"):
            self.assertIn(col, err_sql)

        # Anomaly summary orders P0 first and carries full population totals
        anom_sql = datasets["model_rollout_anomaly_summary"]
        self.assertIn("total_p0_events", anom_sql)
        self.assertIn("total_anomaly_events", anom_sql)
        self.assertIn("total_groups", anom_sql)
        self.assertIn("'remote_rollback'", anom_sql)

        # Image datasets carry population totals and numerators alongside bounded rows
        for name in ("model_rollout_image_result", "model_rollout_sumi_display", "model_rollout_sumi_failed"):
            self.assertIn("total_all_events", datasets[name], name)
            self.assertIn("total_groups", datasets[name], name)
        self.assertIn("total_aoi_events", datasets["model_rollout_image_result"])
        self.assertIn("total_sumi_result_events", datasets["model_rollout_image_result"])
        self.assertIn("total_success_events", datasets["model_rollout_sumi_display"])

        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "queries.json"
            subprocess.run(
                ["python3", str(ROOT / "scripts/prepare_prefetch.py"), "--as-of", "2026-12-17", "--output", str(out)],
                check=True,
                capture_output=True,
                text=True,
            )
            payload = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(len(payload["datasets"]), 48)
            for name in ON_DEMAND_DATASETS:
                self.assertNotIn(name, payload["datasets"])

    def test_source_cutover_is_disjoint_and_bounded(self):
        datasets = datasets_from_manifest((ROOT / "manifest.yaml").read_text())
        for name, sql in datasets.items():
            if "ods_original.ods_clickstream_app_event_" not in sql:
                continue
            self.assertIn("ods_clickstream_app_event_v2_hi", sql, name)
            self.assertRegex(sql, r"event_date >= (?:DATE )?'2026-11-10'", name)
            if "ods_clickstream_app_event_di" in sql or "ods_clickstream_app_event_parameter_hi" in sql:
                self.assertRegex(sql, r"event_date (?:< (?:DATE )?'2026-11-10'|<= (?:DATE )?'2026-11-09')", name)
            self.assertNotIn("{{", sql, name)

    def test_anr_stall_fields_stay_optional_and_bounded(self):
        datasets = datasets_from_manifest((ROOT / "manifest.yaml").read_text())
        dates = {"date_start": "2026-12-10", "date_end": "2026-12-16", "use_date_end": 1}
        for name in ("anr_cpu_range", "anr_replay"):
            off, _ = render(datasets[name], {**dates, "include_stall": 0})
            on, _ = render(datasets[name], {**dates, "include_stall": 1})
            self.assertIn("0 = 1 AND", off)
            self.assertIn("1 = 1 AND", on)
            self.assertIn("^anr_stall_v1(_[0-9]{3})?$", on)
            self.assertIn("300", on)
        self.assertIn("AS stall_count", datasets["anr_summary"])
        self.assertIn("AS stall_json", datasets["anr_page"])
        self.assertIn(":record_kind = 'stall'", datasets["anr_page"])
        self.assertIn("LIMIT 101", datasets["anr_page"])
        self.assertIn("LIMIT 1", datasets["anr_event_body"])
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            queries = root / "queries.json"
            cmd = ["python3", str(ROOT / "scripts/prepare_prefetch.py"), "--as-of", "2026-12-17", "--output", str(queries)]
            subprocess.run(cmd, check=True, capture_output=True)
            normal = json.loads(queries.read_text())["datasets"]
            self.assertNotIn("anr_stack_payload", normal)
            subprocess.run(cmd + ["--stack-labels", "--snapshot-etl", "2026-12-17 01:30:00"], check=True, capture_output=True)
            enabled = json.loads(queries.read_text())["datasets"]
            self.assertEqual(list(enabled), ["anr_stack_payload"])
            sql = " ".join(enabled["anr_stack_payload"]["sql"].split())
            self.assertIn("2026-12-17 01:30:00", sql)
            self.assertIn("PARTITION BY s.event_id ORDER BY s.ingest_timestamp DESC, s.etl_time DESC, "
                          "s.event_timestamp DESC, s.event_date DESC, s.hr DESC, s.record_fingerprint DESC", sql)
            self.assertLess(sql.index("r.event_rank = 1"), sql.index("FROM selected v, LATERAL JSON_EACH(v.event_params)"))
            self.assertIn("AS source_conflict", sql)
            self.assertNotIn("anr_stall_v1", sql)

    def test_ranked_stack_payload_never_recombines_events_and_keeps_failure_counts(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            queries = root / "queries.json"
            subprocess.run(["python3", str(ROOT / "scripts/prepare_prefetch.py"), "--as-of", "2026-12-17",
                            "--stack-labels", "--output", str(queries)], check=True, capture_output=True)
            sql = json.loads(queries.read_text())["datasets"]["anr_stack_payload"]["sql"]
            encoded = base64.b64encode(gzip.compress(json.dumps({
                "longmsg": "ANR in com.flow.mobile\nReason: Input dispatching timed out",
                "main_stack": " at android.os.MessageQueue.nativePollOnce(Native method)",
                "association": "process_time_correlated",
            }).encode())).decode()

            def row(identifier, fingerprint, chunks, copies=1):
                return {"event_id": identifier, "record_fingerprint": fingerprint,
                        "event_timestamp": 42000, "event_date": "2026-12-16",
                        "app_version": "2.2.21", "os_version": "14", "copies": copies,
                        "source_conflict": int(copies > 1),
                        "evidence": json.dumps({"anr_status": "captured", **chunks})}

            rows = [
                row("valid", "selected", {"anr_data_v1_000": encoded}, copies=2),
                row("incomplete", "new", {"anr_data_v1_001": encoded[32:]}),
                row("incomplete", "old", {"anr_data_v1_000": encoded[:32]}),
            ]
            output = root / "cache"
            (root / "results").mkdir()
            (root / "results" / "anr_stack_payload.json").write_text(json.dumps({
                "rows": rows, "row_count": len(rows), "truncated": False,
                "query_sha256": hashlib.sha256(sql.encode()).hexdigest(),
            }))
            subprocess.run(["node", str(ROOT / "scripts/assemble_anr.mjs"), "2026-12-10", "2026-12-16",
                            str(output), str(root)], check=True, capture_output=True)
            data = json.loads(gzip.decompress((output / "2026-12-10_2026-12-16.json.gz").read_bytes()))["data"]
            self.assertEqual(list(data["events"]), ["valid"])
            self.assertEqual(data["anrEvents"]["valid"]["stackFamilyV2"], "poll 状态未知")
            for key, n in {"inputEvents": 2, "invalidEvents": 1, "missingChunkEvents": 1,
                           "duplicates": 1, "sourceConflicts": 1, "conflicts": 1}.items():
                self.assertEqual(data["meta"][key], n, key)

    def test_incomplete_result_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "incomplete result"):
            normalize({"columns": ["n"], "rows": [[1]], "row_count": 2}, "x")
        with self.assertRaisesRegex(ValueError, "truncated"):
            normalize({"columns": [], "rows": [], "truncated": True}, "x")
        self.assertEqual(normalize({"columns": ["n"], "rows": [[1]], "row_count": 1}, "x")["rows"], [{"n": 1}])

    def test_ws_daily_merge_must_reconcile_with_overview(self):
        data = {
            "ws_overview": {"rows": [{"attempts": 4, "successes": 2, "errors": 1, "stalled": 1, "disconnects": 3}]},
            "ws_reason": {"rows": [{"event_name": "ws_connect_error", "cnt": 1},
                                   {"event_name": "ws_disconnect", "cnt": 3}]},
            "ws_vpn_split": {"rows": [{"attempts": 4, "successes": 2, "errors": 1, "stalled": 1}]},
        }
        validate_ws_totals(data)
        data["ws_reason"]["rows"][0]["cnt"] = 2
        with self.assertRaisesRegex(ValueError, "reason total mismatch"):
            validate_ws_totals(data)

    def test_zero_launch_snapshot_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            run = Path(temp) / "20261119"
            results = run / "results"
            results.mkdir(parents=True)
            sql = "SELECT 0 AS launches"
            queries = run / "queries.json"
            queries.write_text(json.dumps({
                "date_end": "2026-11-18", "datasets": {"crash_overview": {"sql": sql}},
            }))
            (results / "crash_overview.json").write_text(json.dumps({
                "rows": [{"launches": 0}], "query_sha256": hashlib.sha256(sql.encode()).hexdigest(),
            }))
            output = run / "latest.json"
            result = subprocess.run(["python3", str(ROOT / "scripts/assemble_prefetch.py"),
                "--queries", str(queries), "--results", str(results), "--output", str(output),
                "--allow-partial"], capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("refusing to publish an empty snapshot", result.stderr)
            self.assertFalse(output.exists())

    def test_partial_snapshot_is_labeled_and_bound_to_run_sql(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            queries = root / "runs/20261106/queries.json"
            results = queries.parent / "results"
            results.mkdir(parents=True)
            query = {"date_start": "2026-11-04", "date_end": "2026-11-05",
                     "jank_threshold": 10, "cold_threshold_ms": 2000,
                     "datasets": {"a": {"sql": "SELECT 1 AS n"}, "b": {"sql": "SELECT 2 AS n"}}}
            queries.write_text(json.dumps(query))
            (results / "a.json").write_text(json.dumps({"columns": ["n"], "rows": [[1]], "row_count": 1,
                "query_sha256": hashlib.sha256(b"SELECT 1 AS n").hexdigest()}))
            output = root / "latest.json"
            cmd = ["python3", str(ROOT / "scripts/assemble_prefetch.py"), "--queries", str(queries),
                   "--results", str(results), "--output", str(output)]
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            subprocess.run(cmd + ["--allow-partial"], check=True, capture_output=True)
            snapshot = json.loads(output.read_text())
            self.assertFalse(snapshot["complete"])
            self.assertEqual(snapshot["missing_datasets"], ["b"])
            self.assertEqual(snapshot["datasets"]["a"]["rows"], [{"n": 1}])
            query["datasets"]["a"]["sql"] = "SELECT 3 AS n"
            queries.write_text(json.dumps(query))
            self.assertNotEqual(subprocess.run(cmd + ["--allow-partial"], capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()
