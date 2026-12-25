/* Shared by the event browser, CPU details, chat replay and offline stack grouping. */
(function (global) {
  "use strict";
  const earlyNames = {
    matched: "时间候选", missing: "未取得", ambiguous: "多个候选",
    off: "关闭", rejected: "关联被拒", failed: "采集失败",
  };
  const waitNames = {
    resolved: "已找到持锁线程", cycle: "等待成环", depth_limit: "达到深度上限",
    no_wait: "未见显式锁等待", owner_missing: "缺少持有者", ambiguous: "关系有歧义",
    truncated: "线程块被截断", invalid: "格式无效", missing: "未取得",
    limit: "达到解析上限", off: "关闭", failed: "解析失败",
  };
  const roles = { main: "主线程", worker: "工作线程", binder: "Binder", render: "渲染线程", gc: "GC" };

  function stackLabel(stack) {
    if (!stack?.trim()) return "无退出主栈";
    const java = Array.from(stack.matchAll(/^[ \t]*at[ \t]+([^\s(]+)/gm), match => match[1]);
    const native = stack.split("\n").filter(line => /^\s*(?:native:\s*)?#\d+\b/.test(line)).join("\n");
    const poll = java.findIndex(frame => frame.endsWith(".nativePollOnce"));
    // A dispatch callback above poll is active work. A poll frame alone is not evidence of idleness.
    if (poll > 0) return "poll 上层有 Java 调用";
    if (poll === 0 || /nativePollOnce/.test(native)) {
      if (/handleEvent|dispatchVsync|consumeEvents|dispatchInputEvent|onMessageReceived|Call(?:Static)?(?:Void|Object|Boolean)Method/.test(native)) return "poll 原生回调";
      if (/epoll_(?:p?wait|pwait2)\b/.test(native.split("\n")[0])) return "poll 采样时等待";
      if (/WaitHoldingLocks|art::ConditionVariable/.test(native)) return "poll 运行时等待";
      return java.length ? "poll 状态未知" : "poll 仅原生栈";
    }
    if (!java.length) return "无 Java 栈帧";
    const top = java.slice(0, 5).join(" ");
    if (/BinderProxy\.transact|IPCThreadState/.test(top)) return "Binder 调用";
    if (/HardwareRenderer|ThreadedRenderer|ViewRootImpl\.performDraw/.test(top)) return "界面绘制";
    if (/QueuedWork\.|MMKV\.|SQLite|FileOutputStream/.test(top)) return "存储与收尾";
    if (/waiting to lock/.test(stack) || /Object\.wait|LockSupport\.park|Unsafe\.park/.test(top)) return "线程等待";
    if (/chromium|WebView|AwContents/i.test(top)) return "网页组件";
    if (/com\.mbridge\.msdk.*\.express\.a\./.test(top)) return "Mintegral · 表达式解析";
    if (/com\.mbridge\.msdk|applovin|ironsource|anythink|bytedance|fyber|vungle|facebook\.ads|inmobi|google\.android\.gms\.ads|com\.unity3d/i.test(top)) return "广告 SDK 调用";
    return "其他主线程栈";
  }

  function check(condition) {
    if (!condition) throw Error("增强证据无效");
  }
  function summary(raw) {
    check(typeof raw === "string" && raw.length <= 900);
    const value = JSON.parse(raw);
    check(value?.v === 1 && typeof value.early === "string" && Object.hasOwn(earlyNames, value.early));
    check(typeof value.wait === "string" && Object.hasOwn(waitNames, value.wait));
    check(Number.isInteger(value.parts) && value.parts >= 0 && value.parts <= 6);
    return {early: value.early, wait: value.wait, parts: value.parts};
  }
  function statusText(info) {
    return "早期栈 · " + earlyNames[info.early] + "　锁等待 · " + waitNames[info.wait];
  }
  function frames(values, max, maxLength) {
    check(Array.isArray(values) && values.length <= max);
    check(values.every(v => typeof v === "string" && v.length <= maxLength && /^[A-Za-z0-9_.$-]+$/.test(v)));
    // Enforce the wire budget before restoring JVM names for both comparison and text display.
    return values.map(v => v.replace(/^([^.]+(?:\.[^.]+)*)\.\.(init|clinit)$/, "$1.<$2>"));
  }
  function sampleWindow(value) {
    check(typeof value.recovered === "boolean");
    check(Array.isArray(value.samples) && value.samples.length > 0 && value.samples.length <= 3);
    let previous = -1;
    const samples = value.samples.map(s => {
      const slot = [1000, 2000, 3500].findIndex(start => s.ms >= start && s.ms <= start + 250);
      check(Number.isSafeInteger(s.ms) && slot > previous && Number.isSafeInteger(s.cost) && s.cost >= 0 && s.cost <= 10000 - s.ms);
      check(s.frames.length > 0);
      previous = slot;
      return {ms: s.ms, cost: s.cost, frames: frames(s.frames, 24, 128)};
    });
    check(value.version == null || (typeof value.version === "string" && value.version.length <= 64));
    return {recovered: value.recovered, samples, version: value.version};
  }
  function waitChain(value, status) {
    check(value.status === status);
    const threads = value.threads ?? [], edges = value.edges ?? [];
    check(Array.isArray(threads) && threads.length <= 3 && Array.isArray(edges) && edges.length <= 2);
    check(!threads.length || (threads[0].role === "main" && threads.slice(1).every(t => t.role !== "main")));
    const nodes = threads.map(t => {
      check(typeof t.role === "string" && Object.hasOwn(roles, t.role));
      return {role: t.role, frames: frames(t.frames, 8, 96)};
    });
    const visited = new Set([0]);
    let current = 0, cycle = false;
    for (const edge of edges) {
      check(Array.isArray(edge) && edge.length === 2 && edge[0] === current && !cycle);
      check(edge.every(i => Number.isInteger(i) && i >= 0 && i < nodes.length));
      current = edge[1];
      cycle = visited.has(current);
      visited.add(current);
    }
    check(cycle === (status === "cycle"));
    check(edges.length ? visited.size === nodes.length : nodes.length === 0);
    if (status === "resolved") check(edges.length > 0);
    if (status === "depth_limit") check(edges.length === 2);
    if (["missing","limit","no_wait"].includes(status)) check(!edges.length);
    return {threads: nodes, edges};
  }

  // Corrupt optional data must never invalidate an existing event, main stack or timeline.
  async function read(params) {
    const keys = Object.keys(params).filter(k => k.startsWith("anr_stall_v1_")).sort();
    if (!Object.hasOwn(params, "anr_stall_v1") && !keys.length) return null;
    let info;
    try {
      info = summary(params.anr_stall_v1);
      check(keys.length === info.parts);
      if (!keys.length) return {info};
      const chunks = new Map();
      keys.forEach((key, index) => {
        const part = params[key];
        check(key === "anr_stall_v1_00" + index && typeof part === "string" && part.length > 0 &&
          part.length <= 900 && /^[A-Za-z0-9+/]+={0,2}$/.test(part));
        chunks.set(index, part);
      });
      const base64 = Array.from(chunks.values()).join("");
      check(base64.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64));
      const doc = await global.AnrAttribution.decode(chunks, {requireLongmsg: false, maxBytes: 24 * 1024});
      check(doc.v === 1 && (doc.early || doc.wait));
      check((doc.early != null) === (info.early === "matched"));
      check((doc.wait == null) === ["off", "failed"].includes(info.wait));
      return {info, early: doc.early && sampleWindow(doc.early), wait: doc.wait && waitChain(doc.wait, info.wait)};
    } catch {
      return {info, invalid: true};
    }
  }

  function diagnosis(stack, stall, exitType, trigger, association, legacyError) {
    const label = stackLabel(stack);
    const mapped = {input: "input_dispatch", broadcast: "broadcast", service: "service", job: "service"}[trigger];
    const conflict = mapped && exitType && exitType !== "other" && mapped !== exitType;
    const samples = stall?.early?.samples || [];
    const wait = stall?.wait;
    const hasLock = wait?.edges.length > 0;
    const root = wait?.threads[0]?.frames.find(f => f.includes("."));
    if (legacyError) return {label, level: "未定", note: legacyError};
    if (conflict) return {label, level: "证据冲突", note: "退出类型与系统长报告不同，分开排查。"};
    if (association === "same_process_unmatched" && stall?.info?.early === "matched") {
      return {label, level: "证据冲突", note: "同进程候选未通过关联，不能与早期采样合并判断。"};
    }
    if (stall?.invalid) return {label, level: "未定", note: "增强证据未通过校验，原有诊断仍可查看。"};
    if (root && stack && !stack.split("\n").some(line => line.trim().split("(")[0] === "at " + root)) {
      return {label, level: "证据冲突", note: "锁等待中的主线程方法与退出栈不一致，请分开核对。"};
    }
    const agrees = hasLock && ["resolved", "cycle"].includes(stall.info.wait) &&
      root && !root.endsWith(".nativePollOnce") && samples.filter(s => s.frames[0] === root).length >= 2;
    if (agrees) return {label, level: "等待机制有支持", note: "至少两次早期栈与锁等待线程的方法一致。仅为时间候选，仍需验证时长和操作归属。"};
    if (label.startsWith("poll ") && label !== "poll 上层有 Java 调用" && samples.some(s => !s.frames[0].endsWith(".nativePollOnce"))) {
      return {label, level: "有线索", note: "早期采样出现其他调用。请核对采样时间与恢复时刻，不能仅凭栈变化认定阻塞原因。"};
    }
    if (hasLock || samples.some(s => s.frames.length)) {
      return {label, level: "有线索", note: "按投递时间匹配的片段仅为候选。请核对实际等待区间，不能据此确认同一次 ANR。"};
    }
    return {label, level: "未定", note: "缺少可复核的执行过程。请检查输入、窗口或实际超时组件。"};
  }

  function panel(diagnosis, stall) {
    const box = document.createElement("section");
    box.className = "anr-proof";
    box.dataset.level = diagnosis.level;
    function add(tag, text) {
      const item = document.createElement(tag);
      item.textContent = text;
      box.append(item);
      return item;
    }
    add("strong", diagnosis.level + " · " + diagnosis.label);
    add("p", diagnosis.note);
    if (stall?.info) add("p", statusText(stall.info) + (stall.info.parts === 0 ? "　仅有摘要" : ""));
    else if (!stall) add("p", "该记录没有增强字段，无法判断采集是否开启。");
    if (stall?.early) {
      add("b", "主线程早期栈 · " + (stall.early.recovered ? "收到回执" : "尚未观测到回执"));
      add("p", "事发版本 " + (stall.early.version || "未知") + "。时间相对探针投递，不能当作系统超时起点。");
      for (const sample of stall.early.samples) {
        const details = add("details", "");
        const title = document.createElement("summary");
        title.textContent = "+" + sample.ms + " ms · 取栈 " + sample.cost + " ms · " + (sample.frames[0] || "空栈");
        const pre = document.createElement("pre");
        pre.textContent = sample.frames.join("\n");
        details.append(title, pre);
      }
    }
    if (stall?.wait?.edges.length) {
      const {edges, threads} = stall.wait;
      const ids = [0, ...edges.map(edge => edge[1])];
      add("b", "等待方向　" + ids.map(i => roles[threads[i].role] + " #" + i).join(" → "));
      for (const i of new Set(ids)) add("pre", "#" + i + "  " + (threads[i].frames.join("\n") || "缺少栈帧"));
    }
    return box;
  }
  global.AnrEvidence = {stackLabel, summary, statusText, read, diagnosis, panel};
})(typeof window !== "undefined" ? window : globalThis);
