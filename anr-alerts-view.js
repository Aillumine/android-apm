/* The warning panel is independent of the CPU threshold and attribution filters. */
(function () {
  "use strict";
  const A = window.AnrAlerts, $ = id => document.getElementById(id);
  const fmt = n => Number(n).toLocaleString("zh-CN");
  const signed = (n, digits = 0) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;
  let result, dimension = "all", direction = "all", visibleCount = 12, retryLoad;
  let enhanced = false;
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function growth(row) { return row.new ? "新增" : row.resolved ? "本期未见" : `${signed(row.percent, 1)}%`; }
  function versions(parent, row) {
    const table = el("table", "alert-versions");
    const head = el("tr");
    for (const text of ["应用版本", "前 7 日", "近 7 日", "增减"]) head.append(el("th", "", text));
    const thead = el("thead"); thead.append(head); table.append(thead);
    const body = el("tbody");
    for (const v of row.versions.slice(0, 8)) {
      const tr = el("tr");
      for (const text of [v.version, fmt(v.previous), fmt(v.current), signed(v.current - v.previous)]) tr.append(el("td", "", text));
      body.append(tr);
    }
    table.append(body); parent.append(table);
    parent.append(el("p", "alert-small", "版本为日志中的应用版本；升级、放量与采集覆盖均可能影响数量，不能单凭此表认定 SDK 是根因。"));
    if (row.name.includes("Mintegral") || row.name.includes("MBRewardVideoActivity")) {
      const link = el("a", "alert-case-link", "查看 Mintegral SDK 升级关联案例 ↗");
      link.href = "https://kaonai.feishu.cn/wiki/GKSfwJ7zpicHQzkdPkJcFnIxnAh";
      link.target = "_blank"; link.rel = "noopener noreferrer"; parent.append(link);
    }
  }
  function rowCard(row) {
    const details = el("details", "alert-row " + row.direction);
    const summary = el("summary");
    const label = el("div", "alert-row-label");
    label.append(el("span", "alert-dimension", A.DIMENSIONS[row.dimension]));
    const short = row.dimension === "activity" ? row.name.split(".").at(-1) : row.name;
    const name = el("strong", "alert-row-name", short); name.title = row.name;
    label.append(name);
    const numbers = el("div", "alert-row-numbers");
    numbers.append(el("span", "alert-counts", `${fmt(row.previous)} → ${fmt(row.current)}`), el("strong", "alert-change", `${row.direction === "up" ? "↗" : row.direction === "down" ? "↘" : "→"} ${growth(row)}`));
    const caption = el("div", "alert-row-caption");
    caption.append(el("span", "", `${signed(row.delta)} 起`), el("span", "", row.shareDelta == null ? "样本占比不可比较" : `日志内占比 ${signed(row.shareDelta, 2)} 个百分点`));
    const bars = el("div", "alert-comparison-bars"), max = Math.max(row.previous, row.current, 1);
    for (const [name, count, className] of [["前 7 日", row.previous, "before"], ["近 7 日", row.current, "after"]]) {
      const track = el("div", "alert-bar-track"), fill = el("span", className);
      fill.style.width = `${count * 100 / max}%`; track.title = `${name}：${fmt(count)} 起`; track.append(fill); bars.append(track);
    }
    summary.append(label, numbers, caption, bars, el("span", "alert-expand-hint", "展开版本对比"));
    const content = el("div", "alert-row-detail");
    content.append(el("code", "alert-full-name", row.name)); versions(content, row);
    details.append(summary, content); return details;
  }
  function list(target, rows, empty) {
    target.replaceChildren();
    if (!rows.length) { target.append(el("p", "alert-empty", empty)); return; }
    for (const row of rows) target.append(rowCard(row));
  }
  function render() {
    if (!result) return;
    const rows = result.rows.filter(row => dimension === "all" || row.dimension === dimension);
    const up = rows.filter(row => row.material && row.direction === "up"), down = rows.filter(row => row.material && row.direction === "down");
    $("alertUpCount").textContent = fmt(up.length); $("alertDownCount").textContent = fmt(down.length);
    $("alertUpTitle").textContent = `↗ 明显增长 · ${up.length} 项`;
    $("alertDownTitle").textContent = `↘ 明显下降 · ${down.length} 项`;
    list($("alertUpRows"), up.slice(0, 4), "没有达到阈值的增长项");
    list($("alertDownRows"), down.slice(0, 4), "没有达到阈值的下降项");
    const all = rows.filter(row => (direction === "all" || row.direction === direction) && (!$("alertSearch").value.trim() || row.name.toLowerCase().includes($("alertSearch").value.trim().toLowerCase())));
    list($("alertAllRows"), all.slice(0, visibleCount), "当前筛选没有变化项");
    $("alertAllCount").textContent = `${all.length} 项 · 灰条为前 7 日，彩条为近 7 日`;
    $("alertShowMore").hidden = all.length <= visibleCount;
    $("alertShowMore").textContent = `再显示 ${Math.min(100, Math.max(0, all.length - visibleCount))} 项`;
    for (const button of $("alertDimensionTabs").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.dimension === dimension));
  }
  function show(comparison, source) {
    result = comparison;
    const { current, previous } = result;
    $("alertRanges").textContent = `${current.start} — ${current.end}  对比  ${previous.start} — ${previous.end}`;
    const today = new Date().toISOString().slice(0, 10);
    const age = Math.max(0, Math.round((Date.parse(today) - Date.parse(current.end)) / 86400000) - 1);
    $("alertFreshness").textContent = age ? `数据滞后 ${age} 天` : "已覆盖最近完整 7 日";
    $("alertFreshness").className = "alert-freshness" + (age ? " stale" : "");
    $("alertScope").textContent = `${source} · UTC 摄入日期 · 每期按事件去重 · 高 CPU 线程固定 >50% · 独立于下方归因筛选`;
    const totals = current.allAnr != null && previous.allAnr != null;
    const now = totals ? current.allAnr : current.total, was = totals ? previous.allAnr : previous.total;
    $("alertTotalLabel").textContent = totals ? "上报 ANR 总数" : "有日志的 ANR";
    $("alertTotal").textContent = fmt(now);
    $("alertTotalBefore").textContent = `前期 ${fmt(was)} · ${was ? signed((now - was) * 100 / was, 1) + "%" : "无可比基数"}`;
    $("alertLogTotal").textContent = `${fmt(previous.total)} → ${fmt(current.total)}`;
    const coverage = totals ? [previous.total * 100 / previous.allAnr, current.total * 100 / current.allAnr] : null;
    $("alertCoverage").textContent = coverage ? `日志覆盖 ${coverage[0].toFixed(2)}% → ${coverage[1].toFixed(2)}%` : "全量 ANR 分母未提供";
    $("alertUpCount").textContent = fmt(result.rows.filter(row => row.material && row.direction === "up").length);
    $("alertDownCount").textContent = fmt(result.rows.filter(row => row.material && row.direction === "down").length);
    const notes = ["以下变化来自有日志的样本，不是全量 ANR 发生率；同一事件可出现在多个维度，各项不能相加。线程、Activity 和堆栈是调查线索。统计为刷新时已入库的数据，后续回补可能改变数量。"];
    if (coverage && Math.abs(coverage[1] - coverage[0]) >= 0.5) notes.push("两期日志覆盖率相差较大，下降项可能受采集变化影响，需复核。");
    if (enhanced) notes.push(current.stackAvailable && previous.stackAvailable
      ? "两期均按增强版主线程栈规则分组。poll 表示取栈时的位置，不代表根因。"
      : "至少一期缺少完整增强分类，已暂停堆栈维度比较，其他维度仍可查看。");
    else if (!current.stackAvailable || !previous.stackAvailable) notes.push("历史快照缺少主线程特征，未将缺失当作零参与比较。");
    if (current.invalid || previous.invalid) notes.push(`正文校验失败的记录已排除。前期 ${fmt(previous.invalid || 0)}，本期 ${fmt(current.invalid || 0)}。`);
    if (current.conflicts || previous.conflicts) notes.push(`跨输入冲突的记录已排除。前期 ${fmt(previous.conflicts || 0)}，本期 ${fmt(current.conflicts || 0)}，可能与校验失败重叠。`);
    if (current.duplicates || previous.duplicates) notes.push(`重复上报已去重：前期 ${fmt(previous.duplicates || 0)}，本期 ${fmt(current.duplicates || 0)}。`);
    if (current.sourceConflicts || previous.sourceConflicts) notes.push(`同一事件有不同指纹，按入库顺序只取首条。前期 ${fmt(previous.sourceConflicts || 0)}，本期 ${fmt(current.sourceConflicts || 0)}。`);
    if (current.missingChunks || previous.missingChunks) notes.push(`校验失败中缺首片或分片不连续的记录，前期 ${fmt(previous.missingChunks || 0)}，本期 ${fmt(current.missingChunks || 0)}。`);
    $("alertCaveat").textContent = notes.join(" ");
    const t = result.thresholds;
    $("alertRule").textContent = `明显变化：数量变动 ≥${t.minDelta} 起、两期较大值 ≥${t.minCount} 起、涨跌幅 ≥${t.minPercent}%。优先展示日志内占比同向变化更明显的项；基数为 0 时标记“新增”。`;
    $("alertLoading").hidden = true;
    $("alertContent").hidden = !result.comparable;
    if (!result.comparable) {
      $("alertLoading").hidden = false;
      $("alertLoading").textContent = "至少一期没有可解析日志，无法判断增长或下降。";
    }
    render();
  }
  async function json(path) {
    const response = await fetch(path, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(45000) });
    if (!response.ok) { const error = new Error(`预警数据读取失败 (${response.status})`); error.status = response.status; throw error; }
    return response.json();
  }
  function showPayload(payload, end) {
    if (payload.schema !== 1 || !payload.generatedAt || payload.clock !== "UTC ingestion date" || (end && payload.current?.end !== end)) throw new Error("预警数据版本或日期无效");
    show(A.compare(payload.current, payload.previous, {enhanced}), `预警更新于 ${payload.generatedAt.replace("T", " ").slice(0, 19)} UTC`);
  }
  async function start({ dateEnd, readSnapshot, enhanced: enabled = false }) {
    if (!$("anrAlerts")) return;
    enhanced = enabled;
    let revision = 0;
    const load = async () => {
      const ownRevision = ++revision;
      const active = () => ownRevision === revision;
      $("alertContent").hidden = true; $("alertLoading").hidden = false;
      $("alertLoading").textContent = "正在对比两个完整的 7 日窗口…";
      $("alertFreshness").textContent = "读取中";
      try {
        if ($("alertWindow").value === "latest") {
          const payload = await json("prefetch/anr-alerts/latest.json");
          if (!active()) return;
          showPayload(payload);
        } else {
          try {
            const payload = await json(`prefetch/anr-alerts/${dateEnd}.json`);
            if (active()) showPayload(payload, dateEnd);
            return;
          } catch (error) { if (!active()) return; if (error.status !== 404) throw error; }
          const range = A.ranges(dateEnd);
          const snapshots = await Promise.all([range.current, range.previous].map(async r => {
            const snapshot = await readSnapshot(`prefetch/anr/${r.start}_${r.end}.json.gz`);
            if (snapshot.dateStart !== r.start || snapshot.dateEnd !== r.end) throw new Error("对照快照日期不匹配");
            return A.summarize(snapshot);
          }));
          if (!active()) return;
          show(A.compare(...snapshots, {enhanced}), "按归因所选结束日期计算 7 日窗口");
        }
      } catch (error) {
        if (!active()) return;
        result = null;
        $("alertFreshness").textContent = "无法比较";
        $("alertFreshness").className = "alert-freshness stale";
        $("alertLoading").replaceChildren(el("span", "", `${error.message}。保留原有归因查询；缺失数据不会被视为下降。 `));
        const retry = el("button", "alert-retry", "重试预警"); retry.onclick = load;
        $("alertLoading").append(retry);
      }
    };
    retryLoad = load;
    $("alertWindow").onchange = load;
    $("alertDirection").onchange = () => { direction = $("alertDirection").value; visibleCount = 12; render(); };
    $("alertSearch").oninput = render;
    $("alertShowMore").onclick = () => { visibleCount += 100; render(); };
    for (const button of $("alertDimensionTabs").querySelectorAll("button")) button.onclick = () => { dimension = button.dataset.dimension; visibleCount = 12; render(); };
    await load();
  }
  window.AnrAlertsView = { start, retry: () => retryLoad?.() };
})();
