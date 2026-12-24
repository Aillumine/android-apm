/* Comparable ANR populations and deterministic change detection. */
(function (global) {
  "use strict";
  const DAY = 86400000;
  const TRIGGERS = { input: "输入分发超时", input_dispatch: "输入分发超时", broadcast: "广播处理超时", service: "Service 超时", job: "JobService 回调超时", window: "窗口切换超时", startup: "进程启动超时", other: "其他系统报告原因" };
  const DIMENSIONS = { stack: "堆栈特征", trigger: "ANR 类型", thread: "高 CPU 线程", activity: "Activity", component: "触发细分", category: "CPU 来源" };
  function shift(day, offset) {
    const ms = Date.parse(day + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "") || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) throw new Error("日期无效");
    return new Date(ms + offset * DAY).toISOString().slice(0, 10);
  }
  function ranges(end) {
    return { current: { start: shift(end, -6), end }, previous: { start: shift(end, -13), end: shift(end, -7) } };
  }
  function stackFamily(stack) {
    if (!stack?.trim()) return "未提供主线程栈";
    if (/com\.mbridge\.msdk\.[\s\S]*?\.express\.a\./.test(stack)) return "Mintegral · 表达式解析";
    if (/android\.os\.MessageQueue\.nativePollOnce/.test(stack.split("\n").slice(0, 6).join("\n"))) return "主线程空闲采样 nativePollOnce";
    if (/com\.mbridge\.msdk/.test(stack)) return "Mintegral · 其他调用";
    if (/com\.applovin/.test(stack)) return "AppLovin 广告调用";
    if (/chromium|webview|libmonochrome/i.test(stack)) return "WebView / Chromium";
    if (/sqlite|room\.|sharedpreferences|fdatasync|\bfsync/i.test(stack)) return "数据库 / 磁盘读写";
    if (/BinderProxy\.transact|IPCThreadState|BpBinder/.test(stack)) return "Binder / 系统服务调用";
    if (/hwui|DrawFrame|egl|RenderThread|ViewRootImpl\.performTraversals/i.test(stack)) return "界面绘制 / 图形等待";
    if (/ironsource|anythink|bytedance|fyber|vungle|facebook\.ads|inmobi|google\.android\.gms\.ads|com\.unity3d/i.test(stack)) return "其他广告 SDK 调用";
    if (/Unsafe\.park|Object\.wait|LockSupport|futex|pthread_cond/.test(stack)) return "锁 / 条件等待";
    return "其他可见主线程栈";
  }
  function summarize(snapshot) {
    if (snapshot?.schema !== 1 || !snapshot.data?.events || !snapshot.data?.anrEvents || !Array.isArray(snapshot.data?.samples)) throw new Error("归因快照结构无效");
    const { dateStart: start, dateEnd: end, data } = snapshot;
    if (shift(start, 6) !== end) throw new Error("预警需要完整的 7 日窗口");
    const ids = Object.keys(data.events);
    if (Number(data.meta?.events) !== ids.length) throw new Error("归因快照事件计数不一致");
    const groups = new Map();
    const add = (dimension, name, id) => {
      if (!name) return;
      const key = dimension + "\u0000" + name;
      if (!groups.has(key)) groups.set(key, { key, dimension, name, ids: new Set() });
      groups.get(key).ids.add(id);
    };
    for (const id of ids) {
      const event = data.events[id], info = data.anrEvents[id];
      if (!info || !event.date || event.date < start || event.date > end) throw new Error("快照包含缺失或超出日期范围的事件");
      add("trigger", TRIGGERS[info.trigger] || info.trigger || "未提供类型", id);
      add("activity", info.activity || "未提供 Activity", id);
      if (info.trigger === "input" && info.inputSubtype) add("component", "输入 · " + info.inputSubtype, id);
      if (info.trigger === "broadcast") {
        if (info.broadcastAction) add("component", "广播 action · " + info.broadcastAction, id);
        if (info.broadcastReceiver) add("component", "广播 receiver · " + info.broadcastReceiver, id);
      }
      if (["job", "service"].includes(info.trigger)) add("component", info.serviceName, id);
      // Older CPU snapshots did not retain stacks. Never turn their absence into zero.
      if (Object.hasOwn(info, "stackFamily")) add("stack", info.stackFamily, id);
      add("stackV2", info.stackFamilyV2, id);
    }
    for (const row of data.samples) {
      if (!data.events[row.eventId]) throw new Error("CPU 采样引用了未知事件");
      if (!(row.cpu > 50)) continue;
      if (row.kind === "thread") add("thread", `${row.parent || "归属未知"} / ${row.name}`, row.eventId);
      const categories = global.AnrCategories?.categoriesFor(row);
      for (const key of categories?.labels || []) add("category", global.AnrCategories.CATEGORY[key].name, row.eventId);
    }
    const list = [...groups.values()].map(group => {
      const versions = {}, daily = Array(7).fill(0);
      for (const id of group.ids) {
        const event = data.events[id], version = event.appVersion || "版本未知";
        versions[version] = (versions[version] || 0) + 1;
        daily[Math.round((Date.parse(event.date) - Date.parse(start)) / DAY)]++;
      }
      return { key: group.key, dimension: group.dimension, name: group.name, count: group.ids.size, versions, daily };
    });
    return splitStackRules({
      start, end, total: ids.length, groups: list, allAnr: data.meta.allAnr ?? null,
      invalid: data.meta.invalidEvents || 0, conflicts: data.meta.conflicts || 0,
      duplicates: data.meta.duplicates || 0, sourceConflicts: data.meta.sourceConflicts || 0,
      missingChunks: data.meta.missingChunkEvents || 0,
      generatedAt: data.meta.generated_at || snapshot.generated_at || null,
      stackAvailable: data.meta.stackAvailable === true || ids.every(id => Object.hasOwn(data.anrEvents[id], "stackFamily")),
    });
  }
  // Keep v2 groups outside schema-1 groups so old clients still get their original breakdown.
  function splitStackRules(population) {
    const next = population.groups.filter(g => g.dimension === "stackV2");
    const groups = population.groups.filter(g => g.dimension !== "stackV2");
    if (next.reduce((n,g) => n + g.count, 0) !== population.total) return {...population, groups};
    const stackGroupsV2 = next.map(g => ({...g, dimension: "stack", key: "stack\u0000" + g.name}));
    return {...population, groups, stackGroupsV2};
  }
  function enhancedPopulation(population) {
    const next = population.stackGroupsV2;
    const complete = Array.isArray(next) && next.every(row => row.dimension === "stack") &&
      next.reduce((n,g) => n + g.count, 0) === population.total;
    const groups = population.groups.filter(g => g.dimension !== "stack");
    return {...population, groups: complete ? groups.concat(next) : groups, stackAvailable: complete};
  }
  function validatePopulation(population) {
    if (!population || shift(population.start, 6) !== population.end || !Number.isSafeInteger(population.total) || population.total < 0 || !Array.isArray(population.groups)) throw new Error("预警汇总无效");
    const seen = new Set();
    for (const row of population.groups) {
      if (!DIMENSIONS[row.dimension] || row.key !== row.dimension + "\u0000" + row.name || seen.has(row.key) || !Number.isSafeInteger(row.count) || row.count < 0 || row.count > population.total) throw new Error("预警分组计数无效");
      if (!row.versions || Array.isArray(row.versions) || !Object.values(row.versions).every(n => Number.isSafeInteger(n) && n >= 0) || Object.values(row.versions).reduce((a, b) => a + b, 0) !== row.count || !Array.isArray(row.daily) || row.daily.length !== 7 || !row.daily.every(n => Number.isSafeInteger(n) && n >= 0) || row.daily.reduce((a, b) => a + b, 0) !== row.count) throw new Error("预警版本或每日计数不一致");
      seen.add(row.key);
    }
    if (population.allAnr != null && (!Number.isSafeInteger(population.allAnr) || population.allAnr < population.total)) throw new Error("ANR 总量小于已解析日志量");
    return population;
  }
  function accumulator(start, end, metadata = {}) {
    if (shift(start, 6) !== end) throw new Error("预警需要完整的 7 日窗口");
    const groups = new Map();
    const population = { start, end, total: 0, stackAvailable: true, ...metadata };
    return {
      metadata: population,
      add(event, info, samples) {
        if (event.date < start || event.date > end) throw new Error("事件超出预警日期范围");
        const memberships = new Map();
        const add = (dimension, name) => { if (name) memberships.set(dimension + "\u0000" + name, { dimension, name }); };
        add("trigger", TRIGGERS[info.trigger] || info.trigger || "未提供类型");
        add("activity", info.activity || "未提供 Activity");
        if (info.trigger === "input" && info.inputSubtype) add("component", "输入 · " + info.inputSubtype);
        if (info.trigger === "broadcast") {
          if (info.broadcastAction) add("component", "广播 action · " + info.broadcastAction);
          if (info.broadcastReceiver) add("component", "广播 receiver · " + info.broadcastReceiver);
        }
        if (["job", "service"].includes(info.trigger)) add("component", info.serviceName);
        if (Object.hasOwn(info, "stackFamily")) add("stack", info.stackFamily);
        else population.stackAvailable = false;
        add("stackV2", info.stackFamilyV2);
        for (const row of samples) {
          if (!(row.cpu > 50)) continue;
          if (row.kind === "thread") add("thread", `${row.parent || "归属未知"} / ${row.name}`);
          for (const key of global.AnrCategories?.categoriesFor(row)?.labels || []) add("category", global.AnrCategories.CATEGORY[key].name);
        }
        for (const [key, membership] of memberships) {
          if (!groups.has(key)) groups.set(key, { key, ...membership, count: 0, versions: Object.create(null), daily: Array(7).fill(0) });
          const row = groups.get(key), version = event.appVersion || "版本未知";
          row.count++; row.versions[version] = (row.versions[version] || 0) + 1;
          row.daily[Math.round((Date.parse(event.date) - Date.parse(start)) / DAY)]++;
        }
        population.total++;
      },
      finish() { return validatePopulation(splitStackRules({ ...population, groups: [...groups.values()] })); },
    };
  }
  function compare(current, previous, options = {}) {
    validatePopulation(current); validatePopulation(previous);
    if (options.enhanced) {
      current = validatePopulation(enhancedPopulation(current));
      previous = validatePopulation(enhancedPopulation(previous));
    }
    if (shift(previous.end, 1) !== current.start) throw new Error("对比窗口必须是连续且不重叠的两周");
    const minDelta = options.minDelta ?? 30, minCount = options.minCount ?? 50, minPercent = options.minPercent ?? 30;
    const before = new Map(previous.groups.map(row => [row.key, row]));
    const after = new Map(current.groups.map(row => [row.key, row]));
    const rows = [];
    for (const key of new Set([...after.keys(), ...before.keys()])) {
      const a = after.get(key), b = before.get(key), source = a || b;
      if (source.dimension === "stack" && !(current.stackAvailable && previous.stackAvailable)) continue;
      const now = a?.count || 0, was = b?.count || 0, delta = now - was;
      const percent = was ? delta * 100 / was : null;
      const shareNow = current.total ? now * 100 / current.total : null;
      const shareBefore = previous.total ? was * 100 / previous.total : null;
      const shareDelta = shareNow == null || shareBefore == null ? null : shareNow - shareBefore;
      const material = Math.abs(delta) >= minDelta && Math.max(now, was) >= minCount && (percent == null || Math.abs(percent) >= minPercent);
      const versions = [...new Set([...Object.keys(a?.versions || {}), ...Object.keys(b?.versions || {})])].map(version => ({ version, current: a?.versions?.[version] || 0, previous: b?.versions?.[version] || 0 }));
      versions.sort((x, y) => Math.abs(y.current - y.previous) - Math.abs(x.current - x.previous) || x.version.localeCompare(y.version));
      rows.push({ key, dimension: source.dimension, name: source.name, current: now, previous: was, delta, percent, shareNow, shareBefore, shareDelta, material, direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat", new: was === 0 && now > 0, resolved: now === 0 && was > 0, versions, dailyCurrent: a?.daily || Array(7).fill(0), dailyPrevious: b?.daily || Array(7).fill(0) });
    }
    // Prioritize composition shifts so a change in log volume does not bury a
    // localized regression below broad categories that grew at the overall rate.
    const priority = row => Math.max(0, (row.shareDelta || 0) * (row.direction === "down" ? -1 : 1));
    rows.sort((a, b) => Number(b.material) - Number(a.material) || priority(b) - priority(a) || Math.abs(b.delta) - Math.abs(a.delta) || a.key.localeCompare(b.key));
    return { rows, current, previous, thresholds: { minDelta, minCount, minPercent }, comparable: current.total > 0 && previous.total > 0 };
  }
  global.AnrAlerts = { DIMENSIONS, shift, ranges, stackFamily, summarize, compare, validatePopulation, accumulator };
})(typeof window !== "undefined" ? window : globalThis);
