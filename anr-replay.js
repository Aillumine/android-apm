// Wire values follow ChatTimelineEvent and ChatTimelinePayload in Android PR 1866.
(() => {
  "use strict";
  const labels = new Map();
  function names(first, text) {
    text.split(" ").forEach((name, i) => labels.set(first + i, name));
  }
  names(100, "进入聊天 回到前台 页面暂停 离开聊天 切换会话 返回 角色主页 创作者主页 展开介绍 介绍视频");
  names(110, "开场网页 关注 输入焦点 编辑输入框 发送消息 提交编辑 滑动消息列表 回到最新 重试回复 刷新历史");
  names(120, "反馈 举报 翻译 播放音频 暂停音频 停止音频 预览图片 生成图片 重试图片 重新生图");
  names(130, "图片广告 图片升级 分享图片 图片点赞 图片点踩 删除图片 举报图片 代币解锁 订阅解锁 选择图片");
  names(140, "跳过选图 重新选图 选择模型 继续回复 重新生成回复 删除消息 回退消息 修复回复 切换版本 切换自动回复");
  names(150, "故事分支 设置 键盘可见 清除图片反馈 选择文本 模型设置 奖励卡 记忆 会员 复制消息");
  names(160, "分享消息 聊天别名 重开聊天 聊天历史 图片设置 消息菜单 提交图片反馈 提交图片举报 输入菜单 取消图片举报");
  names(300, "角色详情 角色关系 最新消息 增量历史 重连补拉 建聊恢复检查 创建会话 修改开场白 发送请求 继续请求");
  names(310, "重新生成请求 编辑请求 编辑后重生成 修复请求 删除请求 回退请求 消息确认 版本索引 版本分页 切换版本请求");
  names(320, "翻译请求 自动回复请求 开场自动回复 故事分支请求 反馈请求 举报请求 关注请求 取关请求 别名请求 模型配置");
  names(330, "模型降级 模型试用 读取模型设置 保存模型设置 钱包 试用额度 领取试用 图片额度 生图请求 图片解锁请求");
  names(340, "删除图片请求 图片反馈请求 选图反馈 升级后重生成 问卷状态 问卷展示 文本选择反馈 读取自动生图 保存自动生图 分享会话请求");
  names(350, "会话详情 历史会话 存档列表 存档详情 加载存档 删除存档 切换历史 删除历史 读取记忆 保存记忆");
  names(360, "记忆用量 记忆日记 记忆信件 语音下载 奖励结算 广告频控 广告卡解析");
  names(500, "本地历史 更早消息 旧版历史 全量历史 发送落库 回复落库 合并历史 消息更新 投递日志 待处理任务");
  names(510, "输入草稿 翻译缓存 语音缓存 图片缓存 分享海报");
  names(650, "广告预热 广告就绪 广告加载 广告展示 广告奖励 广告关闭");
  names(750, "回复首段 回复结束 回复异常");
  names(850, "内存历史 媒体加载 消息列表更新");
  const label = code => labels.get(code) || `未知事件 #${code}`;
  const anchors = { heartbeat_post_estimate: "心跳估算", trace_snapshot_estimate: "抓栈估算", exit_time_fallback: "退出时间兜底" };
  const contexts = { active_chat: "聊天页可见", recent_inflight: "离页后仍有任务" };
  const phases = ["记录", "开始", "结束", "汇总"];
  const outcomes = ["", "成功", "失败", "取消", "被拦截", "缓存命中", "超时"];

  function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ -1) >>> 0;
  }
  function decodeTimeline(p) {
    if (p.chat_tl_v !== "1" || p.chat_tl_codec !== "varint_base64") throw Error("未知协议");
    const parts = Object.keys(p).filter(k => /^chat_tl_v1_/.test(k)).sort();
    if (!parts.length || parts.length > 9 || parts.length !== Number(p.chat_tl_parts) ||
        parts.some((key,i) => key !== "chat_tl_v1_00" + i || typeof p[key] !== "string" ||
          !p[key].length || p[key].length > 900)) throw Error("分片错误");
    const bytes = Uint8Array.from(atob(parts.map(k => p[k]).join("")), c => c.charCodeAt(0));
    if (String(crc32(bytes)) !== p.chat_tl_crc) throw Error("校验和错误");
    let pos = 0;
    function read() {
      let value = 0;
      for (let shift = 0; shift <= 28 && pos < bytes.length; shift += 7) {
        const b = bytes[pos++];
        value += (b & 127) * 2 ** shift;
        if (b < 128 && value < 2 ** 31) return value;
      }
      throw Error("变长整数错误");
    }
    if (read() !== 1) throw Error("版本不符");
    const n = read();
    if (!n || n > 160 || n !== Number(p.chat_tl_count)) throw Error("记录数不符");
    const events = [];
    for (let i = 0; i < n; i++) {
      const ms = read(), seq = read(), chat = read(), action = read(), op = read(), bits = read(), duration = read();
      if (ms > 300000) throw Error("时间越界");
      const code = bits & 1023, phase = (bits >>> 10) & 3, outcome = (bits >>> 12) & 15;
      // Page lifecycle and focus are states. A drag end isn't a second gesture.
      const user = code >= 105 && code <= 169 && ![112,152].includes(code) && (code === 116 ? phase === 1 : phase === 0);
      events.push({ms,seq,chat,action,op,code,phase,outcome,duration,detail:bits >>> 16,user});
    }
    if (pos !== bytes.length) throw Error("多余数据");
    return events.sort((a,b) => b.ms - a.ms || a.seq - b.seq);
  }

  function stackHint(stack) {
    if (!stack) return "无主线程栈";
    const top = stack.split("\n").map(s => s.trim()).filter(s => /^at /.test(s)).slice(0,5).join("\n") || stack.slice(0,1200);
    if (/nativePollOnce/.test(top)) return "消息循环等待";
    if (/BinderProxy\.transact/.test(top)) return "Binder 调用";
    if (/HardwareRenderer|ThreadedRenderer|ViewRootImpl\.performDraw/.test(top)) return "界面绘制";
    if (/QueuedWork\.|MMKV\.|SQLite|FileOutputStream/.test(top)) return "存储与收尾";
    if (/Object\.wait|LockSupport\.park|waiting to lock/.test(top)) return "线程等待";
    if (/chromium|WebView|AwContents/.test(top)) return "网页组件";
    return "其他主线程栈";
  }

  async function parse(row, enhanced) {
    const p = JSON.parse(row.evidence);
    if (row.tl_status !== p.chat_tl_status) throw Error("回溯状态不符");
    const events = decodeTimeline(p);
    let body = {}, issue = "";
    const chunks = new Map();
    for (const [key, value] of Object.entries(p)) {
      if (/^anr_data_v1_\d{3}$/.test(key)) chunks.set(Number(key.slice(-3)),value);
    }
    if (chunks.size) {
      try {
        const canonical = ["captured","missing_main_stack"].includes(row.anr_status);
        const candidate = row.anr_status === "same_process_unmatched";
        const result = await window.AnrAttribution.decode(chunks,{ requireLongmsg: canonical });
        if ((canonical && result.association !== "process_time_correlated") ||
            (candidate && result.association !== "same_process_unmatched") ||
            (Boolean(result.longmsg) !== canonical) || (Boolean(result.unmatched_longmsg) !== candidate) ||
            (result.main_stack != null && typeof result.main_stack !== "string") ||
            (candidate && typeof result.unmatched_longmsg !== "string") ||
            (row.anr_status === "captured" && !result.main_stack?.trim()) ||
            (row.anr_status === "missing_main_stack" && result.main_stack?.trim())) throw Error("日志关联标记不符");
        body = result;
      } catch (e) { issue = e.message; }
    } else issue = "未返回诊断分片";
    const info = window.AnrAttribution.anrInfo(body.longmsg || "");
    const stall = enhanced ? await window.AnrEvidence.read(p) : null;
    const legacyError = issue && (chunks.size || ["captured","missing_main_stack","same_process_unmatched"].includes(row.anr_status))
      ? "原诊断正文缺失或未通过校验，增强证据单独展示。" : null;
    const assessment = enhanced ? window.AnrEvidence.diagnosis(body.main_stack, stall, row.anr_type, info.trigger, body.association, legacyError) : null;
    const hint = assessment?.label || stackHint(body.main_stack);
    const evidence = body.longmsg ? (body.main_stack ? "栈与关联日志" : "仅关联日志")
      : body.unmatched_longmsg ? "候选日志" : body.main_stack ? "仅主线程栈" : "仅时间线";
    return {row,events,body,issue,info,hint,evidence,assessment,stall,anchor:p.chat_tl_anchor,context:p.chat_tl_context,
      gap:Number(p.chat_tl_gap_ms), drop:Number(p.chat_tl_drop_count), window:Number(p.chat_tl_window_s)};
  }

  async function prepare(rows, enhanced = false) {
    const missing = new Map(), errors = [], valid = [];
    const samples = rows.filter(r => {
      if (["partial","attached"].includes(r.tl_status)) return true;
      missing.set(r.tl_status, Number(r.status_total));
      return false;
    });
    const total = Number(samples[0]?.group_total || 0);
    if (samples.length !== Math.min(total,300) || new Set(samples.map(r => r.event_id)).size !== samples.length)
      throw Error("回溯数据不完整或重复，请缩短日期范围重查");
    for (let i = 0; i < samples.length; i += 8) {
      const batch = await Promise.allSettled(samples.slice(i,i+8).map(row => parse(row, enhanced)));
      for (const result of batch) {
        if (result.status === "fulfilled") valid.push(result.value);
        else errors.push(result.reason.message);
      }
    }
    return {valid, errors, missing, total};
  }

  function scene(item, seconds) {
    const actions = item.events.filter(e => e.user && e.ms <= seconds * 1000);
    const path = [];
    let previous;
    for (const e of actions) {
      if (previous && previous.chat !== e.chat) path.length = 0;
      if (e.code !== previous?.code || previous.chat !== e.chat) path.push(e.code);
      previous = e;
    }
    return {...item, actions, last:actions.at(-1), path:path.slice(-3).map(label).join(" → ")};
  }
  function rank(items, keys) {
    const map = new Map();
    for (const item of items) {
      const seen = new Set();
      for (const key of keys(item)) {
        if (!key) continue;
        if (!map.has(key)) map.set(key,{key,count:0,hits:0});
        const stat = map.get(key);
        stat.hits++;
        if (!seen.has(key)) stat.count++;
        seen.add(key);
      }
    }
    return [...map.values()].sort((a,b) => b.count - a.count || b.hits - a.hits);
  }
  window.AnrReplay = {label, anchors, contexts, phases, outcomes, decodeTimeline, prepare, scene, rank, stackHint};
})();
