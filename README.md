# Emochi Android APM

DataSage dashboard for Android quality metrics. ANR opens directly on the CPU attribution dashboard with a default threshold of 50%. Filter by version, memory, Android version, or process and thread name. Each event body is queried and decoded on demand.

Every App-owned CPU row has `本 App 进程与线程` as its primary category. A specialized purpose such as media loading, GC, rendering, or diagnostics is retained as a second label and can appear in both category filters. Pie slices count only the primary category once per CPU row; category bars allow overlap and their percentages must not be added together. Generic thread names in another process are never treated as App-owned solely because of their name.

## Default dates and daily prefetch

The default range is the previous seven completed Beijing calendar dates. At 08:00 Asia/Shanghai, the scheduled task first prepares the five stability datasets and `anr_summary`. Re-run `scripts/prepare_prefetch.py` with the summary's `--snapshot-etl` to render the three first-page queries against that same watermark. Save validated results and their SQL hashes under `prefetch/runs/YYYYMMDD/results/`. Publish the light snapshot first. Publish the CPU snapshot and its overview independently once all referenced shards are verified.

The browser loads `prefetch/latest.json.gz` with a timeout. The ANR home page keeps the selected dates. CPU attribution uses an exact snapshot when available. For missing snapshots starting on or after 2026-11-10, anr_cpu_range samples up to 300 eligible events by stable event ID hash across the selected range. The panel reports sample size and eligible count. The warning panel has its own comparison window. The previous result remains visible during refresh and on failure.

The scheduled executor needs approved DataSage query and publish access. If an unattended run denies a required approval, retain the last confirmed snapshot and record the run as failed. Confirm scheduled recovery from a run that generates and publishes a new date range and serves it on the production page.

Resource bounds for the existing tabs are explicit: FPS/memory and WS duration percentiles use a deterministic 1% `event_id` sample while availability and WS counts remain full counts. The payment `pay_step` duration query excludes the very large `catalog_load` event; the catalog success, failure, and skipped counts come from `pay_daily`. For multi-day WS snapshots, `scripts/merge_daily_ws.py` can combine complete one-day exports, and `assemble_prefetch.py` requires their counts to match the independent `ws_overview` totals.

```bash
python3 scripts/prepare_prefetch.py --output prefetch/runs/YYYYMMDD/queries.json
# Execute the stability and summary queries and validate the result rows.
# Re-render first-page queries with --snapshot-etl before executing them.
# Save verified results with query_sha256 in the run results directory.
python3 scripts/assemble_prefetch.py \
  --queries prefetch/runs/YYYYMMDD/queries.json \
  --results prefetch/runs/YYYYMMDD/results \
  --allow-partial --output prefetch/latest.json
```

The raw snapshot contains ANR traces. `.gitignore` excludes it and all query/export outputs; do not commit them to this public repository. Upload it only as an authenticated DataSage report asset.

## Development and checks

The separate development report is [android-apm-anr-dev](https://datasage.flow.chat/r/u369/android-apm-anr-dev). Its manifest ID and `app.js` slug are rewritten in the upload bundle; the repository keeps the production `android-apm` slug. Deployment must include **all** static files because DataSage upload replaces the whole artifact. Verify the upload with `verify_upload(depth="medium")` and check the actual report page; SQL syntax validation alone does not prove runtime queries will finish.

```bash
node --check app.js
node --check anr-loader.js
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -p 'test_*.py'
```

## ANR 行为回溯

从「ANR 行为回溯」进入，直接打开页面时也支持 `#replay`。回溯默认查询含当天的 7 个 UTC 入库日，事件列表按北京时间展示系统退出时间。切回其他页面会恢复之前的日期。数据集 `anr_replay` 仅按需查询，不进入每日预取或 Git。部署时需包含 anr-loader.js、anr-replay.js、anr-replay-view.js 和 anr-replay.css。

口径来自 [聊天页回溯方案](https://kaonai.feishu.cn/wiki/XQC0wIDwhiEgEykHWvdc8H8MnSh) 和 [Android PR 1866](https://github.com/FlowGPT/emochi-android/pull/1866)。统计 Android 主包 app_crash 中带 chat_tl_status 的 ANR，事件 ID 去重。保留窗口内状态总量，最多取最近 300 起 attached 和 partial 事件的诊断字段。先校验分片、CRC32、协议和行数，再按估算基准回推。诊断正文失败只影响该起的堆栈和日志，不丢弃有效行为。

操作涉及率分母是筛选后的可解码时间线数。滑动计开始，编辑计输入批次。路径取最后一次操作所在会话末尾至多三步，合并连续同类操作。部分时间线和未写盘尾部可能缺步。主线程提示只匹配栈顶附近的特征。仅 process_time_correlated 的 longMsg 可用于联合排查，同进程未匹配日志单独呈现。操作频率不代表卡顿风险或因果。

## Chat 多模型放量监控

从左侧「多模型放量」进入，直接打开页面时支持 `#model-rollout`。面向 `FlowGPT/emochi-android` PR #2113（merge commit `22a7c871`）新增的多模型插件（`vanilla-v2`、`default-text-route`、`sumi`、`aoi`、`mur`）放量验证。

- 全部 8 个 `model_rollout_*` 数据集仅按需全量查询（缓存 5 分钟，默认含当天 UTC 分区），不进入每日 08:00 预取，不影响稳定性、ANR、收发消息、WS 与支付面板。
- `chat_model_plugin_anomaly` 严禁采样（健康基线 = 0）：P0 异常标红阻断，P1 异常标黄告警，并保留最近 100 条明细。
- `chat_stream_result`、`chat_stream_first_render`、`chat_error` 保留全量无采样切流对比（支持 Staging / 小流量灰度），自动标注小样本（`n < 30`）、`degraded` 红线以及同 `app_version × chat_service` 下 `plugin` 相对 `legacy` 的完成率（≥ 0.5pp）与耗时（≥ 15% 且 ≥ 300ms）劣化。
- 生图结果监控兼容客户端 `result` / `status` 字段与 Aoi `is_comic_img = true` 归因，并附 Sumi 客户端辅表（`chat_image_display_result` 与 `chat_image_generate_failed`）。
- 部署时需包含 `model-rollout.js`、`model-rollout-view.js` 与 `model-rollout.css`，先上传至开发看板 `android-apm-anr-dev` 并执行 `verify_upload(depth="medium")` 验证后再发布生产。
