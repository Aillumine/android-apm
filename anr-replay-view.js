(() => {
  "use strict";
  const api = window.AnrReplay;
  const {label, anchors, contexts, phases, outcomes, scene, rank} = api;
  const esc = v => String(v ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
  const pct = (n,d) => d ? (100*n/d).toFixed(1) + "%" : "—";
  const ago = ms => Number.isFinite(ms) ? (ms / 1000).toFixed(2) + " 秒前" : "未知";
  const time = value => Number(value) > 0 ? new Date(Number(value)).toLocaleString("sv-SE",{timeZone:"Asia/Shanghai"}).slice(5) : "时间未知";
  const missingNames = {no_snapshot:"无快照",no_chat:"无聊天上下文",unmatched:"未匹配",expired:"已过期",budget_dropped:"超出体积限制"};
  const empty = "未记录操作";
  const filters = {
    version: ["全部版本", v => v.row.app_version || "未知版本"],
    context: ["全部场景", v => contexts[v.context] || "未知场景"],
    anchor: ["全部时间基准", v => anchors[v.anchor] || "未知基准"],
    integrity: ["全部完整度", v => v.row.tl_status === "partial" ? "部分记录" : "完整记录"],
    evidence: ["全部诊断证据", v => v.evidence],
  };
  const groups = {
    actions: ["高频操作",v => v.actions.map(e=>label(e.code))],
    last: ["最后操作",v => [v.last ? label(v.last.code) : empty]],
    path: ["共同路径",v => [v.path || empty]],
    stack: ["主线程栈",v => [v.hint]],
    work: ["同时段任务", (v,s) => v.events.filter(e => e.ms <= s*1000 && e.code >= 300).map(e=>label(e.code))],
  };
  function tabs(keys, mode) {
    return '<div class="rp-tabs">' + keys.map(k=>`<button data-mode="${k}" aria-pressed="${mode===k}">${groups[k][0]}</button>`).join("") + '</div>';
  }
  function panel(mode,items,seconds,selected) {
    const left = ["actions","last"].includes(mode);
    const stats = rank(items, v => groups[mode][1](v,seconds));
    const note = {
      actions:"每起同类操作只计一次，右侧另列操作记录条数",
      last:"窗口内最后一项可识别操作",
      path:"同一会话末尾最多 3 步，连续相同操作合并",
      stack:"按主线程顶部栈帧归类，需结合系统原因核实",
      work:"按涉及的 ANR 去重，包含后台任务",
    }[mode];
    return `<article class="rp-card ${left ? "" : "rp-teal"}">
      <div class="rp-line">${tabs(left ? ["actions","last"] : ["path","stack","work"],mode)}<small>ANR 起数 / 占比</small></div>
      <p>${note}</p>
      <div class="rp-bars">${stats.map(({key,count,hits}) => `
        <button data-group="${mode}" data-key="${esc(key)}" aria-pressed="${selected?.mode===mode && selected.key===key}">
          <svg class="rp-fill" width="100%" height="100%" aria-hidden="true"><rect rx="6" width="${pct(count,items.length)}" height="100%"/></svg>
          <span>${esc(key)}</span><b>${count}</b><span>${pct(count,items.length)}</span>${mode==="actions" ? `<small>${hits} 条</small>` : ""}
        </button>`).join("") || '<p class="rp-none">当前窗口未记录相关行为</p>'}</div>
    </article>`;
  }

  function suggestion(v) {
    const hints = {
      "消息循环等待":"抓栈时主线程正等待消息，可能已错过阻塞时段。请查更早的调度记录。",
      "Binder 调用":"检查栈中的跨进程接口、服务端响应与调度耗时。",
      "存储与收尾":"核对主线程读写、生命周期收尾和磁盘等待时长。",
      "界面绘制":"优先核对渲染线程、帧耗时与 GPU 等待，确认主线程是否持续卡在绘制。",
      "网页组件":"检查网页组件的生命周期回调和渲染进程。",
      "线程等待":"查找等待对象、持锁线程与唤醒时间。",
      "无主线程栈":"缺少主线程栈，无法确定阻塞位置。",
    };
    return hints[v.hint] || "需还原混淆栈并结合线程耗时，单次采样无法证明持续阻塞。";
  }
  function diagnosis(v) {
    const {body, info, hint} = v;
    const top = body.main_stack?.split("\n").find(s=>/^\s*at /.test(s))?.trim();
    const reason = info.reason || (body.longmsg ? "日志未给出 Reason" : "缺少已关联的 longMsg，系统原因待核实");
    return `<section class="rp-proof">
      <h3>诊断线索 <span class="rp-tag">${hint}</span></h3>
      <p>${esc(info.activity || "")} ${esc(info.inputSubtype || "")}</p>
      <div>${esc(reason)}</div>
      ${top ? `<code>${esc(top)}</code>` : ""}
      ${v.assessment ? "" : `<p>${suggestion(v)} 行为先后不能证明因果。</p>`}
      ${v.issue ? `<p class="rp-warn">${esc(v.issue)}</p>` : ""}
      ${[["主线程栈",body.main_stack],["关联 longMsg",body.longmsg],["候选 longMsg · 不参与归因",body.unmatched_longmsg]]
        .filter(([,s])=>s).map(([title,s])=>`<details><summary>${title}</summary><pre>${esc(s)}</pre></details>`).join("")}
      ${body.unmatched_longmsg ? '<p class="rp-warn">候选日志仅匹配进程，可能来自其他 ANR。</p>' : ""}
    </section>`;
  }

  function detail(dialog,v,seconds) {
    const {row,events,anchor,context,gap,drop} = v;
    dialog.innerHTML = `<div class="rp-line rp-head">
      <h2>${esc(time(row.crashed_at))} · ${esc(row.model)} · ${esc(row.app_version)}</h2>
      <button data-close aria-label="关闭详情">关闭 ×</button></div>
      <div class="rp-content">
        <p>事件 ID　${esc(row.event_id)}　·　${esc(contexts[context])}　·　${esc(anchors[anchor])}　·　最近快照记录在基准${ago(gap)}</p>
        <strong>${esc(v.path || empty)}</strong>　${v.last ? "最后操作在基准"+ago(v.last.ms) : ""}
        ${drop || row.tl_status==="partial" ? `<p class="rp-warn">部分记录 · 客户端丢弃 ${drop} 条，路径可能缺步。</p>` : ""}
        ${anchor==="exit_time_fallback" ? '<p class="rp-warn">按进程退出时间回推，部分行为可能发生在卡顿开始之后。</p>' : ""}
        <div class="rp-detail">
          <section><div class="rp-line"><h3>回溯时间线 · ${events.length} 条</h3>
            <select aria-label="时间线类型"><option value="all">全部记录</option><option value="user">只看操作</option><option value="work">只看任务</option></select>
          </div>
          <p>距估算基准由近到远，浅色行在所选窗口外</p>
          <div class="rp-timeline"></div></section>
          ${diagnosis(v)}
        </div>
      </div>`;
    if (v.assessment) dialog.querySelector(".rp-proof > div").after(window.AnrEvidence.panel(v.assessment, v.stall));
    const select = dialog.querySelector("select");
    function timeline() {
      dialog.querySelector(".rp-timeline").innerHTML = events.slice().reverse().filter(e =>
        select.value === "all" || (select.value === "user" ? e.user : e.code >= 300)).map(e => {
        const meta = [phases[e.phase],outcomes[e.outcome],e.duration ? e.duration+" ms" : "", "会话 "+e.chat,
          e.action && "动作 "+e.action,e.op && "任务 "+e.op].filter(Boolean).join(" · ");
        return `<div class="${e.user ? "rp-action " : ""}${e.ms>seconds*1000 ? "rp-past" : ""}">
          <time>−${(e.ms/1000).toFixed(3)}s</time>
          <div><b>${esc(label(e.code))}</b> ${e.user ? "· 操作" : ""}<small>${esc(meta)}</small></div>
        </div>`;
      }).join("") || '<p class="rp-none">没有此类记录</p>';
    }
    select.onchange = timeline;
    timeline();
    dialog.querySelector("[data-close]").onclick = ()=>dialog.close();
    dialog.showModal();
    dialog.querySelector(".rp-content").scrollTop=0;
  }

  // Count each action at most once per ANR. Keep missing stacks visible.
  function drawMatrix(root, items, choose) {
    const container = root.querySelector(".rp-matrix");
    const actionKeys = v => v.actions.length ? groups.actions[1](v) : [empty];
    const actions = rank(items, actionKeys).slice(0,8).map(r=>r.key);
    const stacks = rank(items, groups.stack[1]).map(r=>r.key);
    const counts = [];
    actions.forEach((action,y) => {
      const rows = items.filter(v=>actionKeys(v).includes(action));
      stacks.forEach((hint,x) => {
        const count = rows.filter(v=>v.hint===hint).length;
        counts.push([x,y,count]);
      });
    });
    const height = 46 + 34*actions.length;
    container.style.height = height+"px";
    container.style.minWidth = (130+stacks.length*(items[0]?.assessment ? 165 : 100))+"px";
    const chart = window.echarts.init(container);
    chart.setOption({
      animation:false, grid:{top:34,bottom:4,left:118,right:4},
      xAxis:{type:"category",data:stacks,position:"top",axisLabel:{interval:0},axisTick:{show:false},axisLine:{show:false}},
      yAxis:{type:"category",data:actions,inverse:true,axisLabel:{interval:0},axisTick:{show:false},axisLine:{show:false}},
      visualMap:{show:false,min:0,max:Math.max(1,...counts.map(r=>r[2])),inRange:{color:["#f4f7fb","#bcd7ff","#6eacff"]}},
      tooltip:{confine:true,renderMode:"richText",formatter:({value:[x,y,n]})=>actions[y]+" · "+stacks[x]+"　"+n+" 起"},
      series:[{type:"heatmap",data:counts,itemStyle:{borderWidth:3,borderColor:"#fff",borderRadius:6},
        label:{show:true,color:"#1b365b",formatter:({value})=>value[2]||"—"}}],
    });
    chart.on("click",({value:[x,y,n]})=>{ if (n) choose(actions[y],stacks[x]); });
    const resize = new ResizeObserver(()=>{ if(container.clientWidth) chart.resize(); });
    resize.observe(container);
    return ()=>{ resize.disconnect(); chart.dispose(); };
  }

  api.render = function(root,data,start,end) {
    const {valid,missing,errors,total} = data;
    const tagged = total + [...missing.values()].reduce((a,b)=>a+b,0);
    const scope = `<details class="rp-method"><summary>${esc(start)} 至 ${esc(end)} · UTC 入库日　｜　有回溯状态 ${tagged} 起，附带时间线 ${total} 起　·　统计说明</summary>
      <p>${[...missing].map(([k,n])=>esc(missingNames[k]||k)+" "+n).join("　")}　校验失败 ${errors.length} 起 ${esc([...new Set(errors)].join("、"))}</p>
      <p>仅统计 Android 主包 app_crash 中带 chat_tl_status 的 ANR，按事件 ID 去重。最多分析最近上报的 300 条附件。当前日仍在入库，页面缓存 5 分钟。实验放量与回溯覆盖率不同。</p>
      <p>时间基准依次采用心跳、抓栈或退出时间，均非精确卡顿起点。输入按批次记录，滑动只计拖动开始，自动滚动、页面切换状态和后台任务不计入操作。完整记录仍可能缺少最后未写盘的动作。</p>
      <p>占比分母为筛选后的有效回溯，同一起可包含多种操作。无正常会话对照，无法据此计算风险或认定根因。设备按匿名标识去重。</p></details>`;
    root.innerHTML = `${scope}
      ${total>300 ? `<p class="rp-warn">共有 ${total} 条附件，仅分析最近 300 条。可缩短日期范围查看更早样本。</p>` : ""}
      ${errors.length ? `<p class="rp-warn">${errors.length} 条时间线未通过校验，已排除。</p>` : ""}
      <div class="rp-line rp-tools"><div class="rp-tabs">${[[300,"全部记录"],[30,"前 30 秒"],[10,"前 10 秒"]].map(([s,t])=>
        `<button data-seconds="${s}" aria-pressed="${s===300}">${t}</button>`).join("")}</div>
      <div class="rp-filters">${Object.entries(filters).map(([id,[title,get]])=>`
        <select data-filter="${id}" aria-label="${title}"><option value="">${title}</option>
        ${[...new Set(valid.map(get))].sort().map(key=>`<option>${esc(key)}</option>`).join("")}</select>`).join("")}
        <button data-reset>重置</button></div></div>
      <div class="rp-results"></div><dialog aria-label="ANR 事件详情"></dialog>`;
    const results = root.querySelector(".rp-results");
    const selects = [...root.querySelectorAll("[data-filter]")];
    let seconds=300, left="actions", right="path", selected=null, page=0, current=[];
    const perPage=10;
    function render() {
      root.disposeMatrix?.();
      root.disposeMatrix=null;
      const items = valid.filter(v=>selects.every(el=>!el.value || filters[el.dataset.filter][1](v)===el.value))
        .map(v=>scene(v,seconds));
      const n = items.length;
      if (!n) {
        results.innerHTML = `<div class="rp-card rp-none">${valid.length ? "没有匹配样本，请调整筛选或重置。" : "此范围暂无有效回溯，请调整查询日期。"}</div>`;
        return;
      }
      const has = test=>items.filter(test).length;
      const top = rank(items,groups.actions[1])[0];
      const both = has(v=>v.body.main_stack && v.body.longmsg);
      const metrics = [
        ["有效回溯",n,`${new Set(items.map(v=>v.row.device_key).filter(Boolean)).size} 台设备 · ${has(v=>v.row.tl_status==="partial")} 起部分记录`],
        ["记录到操作",has(v=>v.last),`${has(v=>!v.last)} 起窗口内无操作记录`],
        ["有主线程栈",has(v=>v.body.main_stack),`${has(v=>v.body.main_stack && !v.body.longmsg)} 起缺少关联日志`],
        ["有关联 longMsg",has(v=>v.body.longmsg),`${both} 起同时有栈 · ${has(v=>v.body.unmatched_longmsg)} 起候选另计`],
      ];
      const ordered = ["栈与关联日志","仅关联日志","仅主线程栈","候选日志","仅时间线"];
      current = items.filter(v=>{
        if (!selected) return true;
        if (selected.mode==="matrix") {
          return v.hint===selected.stack && (selected.action===empty ? !v.last : groups.actions[1](v).includes(selected.action));
        }
        return groups[selected.mode][1](v,seconds).includes(selected.key);
      })
        .sort((a,b)=>ordered.indexOf(a.evidence)-ordered.indexOf(b.evidence) || Number(b.row.crashed_at)-Number(a.row.crashed_at));
      const match = current.filter(v=>v.body.longmsg && v.body.main_stack);
      const sample = match[0];
      const devices = new Set(current.map(v=>v.row.device_key).filter(Boolean)).size;
      const stack = rank(current, v => v.body.main_stack && v.hint !== "其他主线程栈" ? [v.hint] : []);
      const clues = stack.slice(0,3).map(({key,count}) => key + " " + count + " 起").join("、");
      results.innerHTML = `<div class="rp-card rp-kpis">${metrics.map(([k,value,note])=>`
        <div><span>${k}</span><b>${value}<small>起</small></b><small>${note}</small></div>`).join("")}</div>
        <div class="rp-insight">${top ? `<b>${esc(top.key)}</b> 最常见，涉及 ${top.count} / ${n} 起（${pct(top.count,n)}），其中 ${has(v=>v.last && label(v.last.code)===top.key)} 起为最后记录的操作。` : "当前窗口没有可识别的用户操作。"}<span>点击榜单筛选下方事件${window.echarts ? '<button data-jump>操作 × 主线程栈 ↓</button>' : ""}</span></div>
        <div class="rp-grid">${panel(left,items,seconds,selected)}${panel(right,items,seconds,selected)}</div>
        <article class="rp-card rp-list">
          <div class="rp-line"><h3>事件明细 · ${current.length} 起　${selected ? `<button class="rp-tag" data-clear>${esc(selected.key)} ×</button>` : ""}</h3><small>按证据完整度、发生时间排序 · 北京时间</small></div>
          ${selected ? `<p>涉及 ${devices} 台设备，${current.filter(v=>v.body.main_stack).length} 起有栈，${current.filter(v=>v.body.longmsg).length} 起有关联日志，${match.length} 起两者兼有。${clues ? "可识别的主线程线索包括" + clues + "。" : ""}</p>` : ""}
          ${sample ? `<button class="rp-case" data-show="0">查看联合证据　${esc(sample.path || empty)}　/　${esc(sample.info.inputSubtype || sample.info.trigger)}　/　${sample.hint}　›</button>` : ""}
          <div class="rp-scroll"><table><thead><tr><th>发生时间 / 版本</th><th>窗口末尾路径</th><th>最后操作距基准</th><th>主线程线索</th><th>诊断证据</th><th></th></tr></thead><tbody>
          ${current.slice(page*perPage,(page+1)*perPage).map((v,i)=>`<tr data-show="${page*perPage+i}">
            <td>${esc(time(v.row.crashed_at))}<small>${esc(v.row.app_version)} · ${esc(v.row.model)}</small></td>
            <td>${esc(v.path || empty)}<small>${esc(contexts[v.context])} · ${v.row.tl_status==="partial" ? "部分记录" : "完整记录"}</small></td>
            <td>${v.last ? ago(v.last.ms) : "—"}<small>${esc(anchors[v.anchor])}</small></td>
            <td>${esc(v.hint)}${v.assessment ? `<small>${esc(v.assessment.level)}</small>` : ""}</td><td><span class="rp-tag ${v.body.longmsg ? "rp-good" : ""}">${v.evidence}</span></td>
            <td><button data-show="${page*perPage+i}">展开 ›</button></td></tr>`).join("")}
          </tbody></table></div>
          ${current.length>perPage ? `<div class="rp-pager"><button data-page="-1" ${!page?"disabled":""}>上一页</button> ${page+1} / ${Math.ceil(current.length/perPage)} <button data-page="1" ${(page+1)*perPage>=current.length?"disabled":""}>下一页</button></div>`:""}
        </article>
        ${window.echarts ? `<article class="rp-card rp-list rp-comparison">
          <h3>操作 × 主线程栈</h3>
          <p>按涉及起数列出前 8 项，包含未记录操作的样本。数字为 ANR 起数，点击数字查看交集。同一起可能出现在多行。</p>
          <div class="rp-scroll"><div class="rp-matrix"></div></div>
        </article>` : ""}`;
      if (window.echarts) {
        root.disposeMatrix=drawMatrix(root,items,(action,stack)=>{
          selected={mode:"matrix",action,stack,key:action+" × "+stack};
          page=0;
          render();
          root.querySelector(".rp-list").scrollIntoView({block:"start"});
        });
      }
    }
    root.onchange = e=>{
      if (e.target.matches("[data-filter]")) { selected=null; page=0; render(); }
    };
    root.onclick = e=>{
      const el=e.target.closest("button,[data-show]");
      if (!el || el.closest("dialog")) return;
      const d=el.dataset;
      if (d.jump!=null) return root.querySelector(".rp-comparison").scrollIntoView({block:"center"});
      if (d.show!=null) return detail(root.querySelector("dialog"),current[Number(d.show)],seconds);
      if (d.page) page+=Number(d.page);
      else {
        page=0;
        const previous=selected;
        selected=null;
        if (d.reset!=null) {
          selects.forEach(s=>s.value="");
          seconds=300; left="actions"; right="path";
        }
        if (d.seconds) seconds=Number(d.seconds);
        if (d.mode) {
          if (["actions","last"].includes(d.mode)) left=d.mode;
          else right=d.mode;
        }
        if (d.group && (previous?.mode!==d.group || previous.key!==d.key)) selected={mode:d.group,key:d.key};
      }
      root.querySelectorAll("[data-seconds]").forEach(b=>b.setAttribute("aria-pressed", Number(b.dataset.seconds)===seconds));
      render();
      const list = root.querySelector(".rp-list");
      if (d.page || (d.group && list.getBoundingClientRect().top > innerHeight - 220)) {
        list.scrollIntoView({block:"start"});
      }
    };
    render();
  };
})();
