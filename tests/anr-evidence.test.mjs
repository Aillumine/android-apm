import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {gzipSync} from "node:zlib";
import test from "node:test";

function setup(enhanced = true, createElement) {
  const window = {};
  const context = {
    window, document: {getElementById: () => null, createElement}, location: {search: enhanced ? "?enhanced=1" : ""},
    Blob, DecompressionStream, TextDecoder, TextEncoder, Uint8Array, URLSearchParams, atob,
  };
  for (const file of ["anr-evidence.js", "anr-alerts.js", "anr-loader.js"]) {
    runInNewContext(readFileSync(new URL("../" + file, import.meta.url), "utf8"), context);
  }
  return window;
}

const main = "com.flow.mobile.fixture.Counter.update";
const top = " at " + main + "(Counter.kt:1)";
const poll = " at android.os.MessageQueue.nativePollOnce(Native method)";
const log = "ANR in com.flow.mobile\nReason: Input dispatching timed out (MotionEvent)";
const encode = value => gzipSync(JSON.stringify(value)).toString("base64");
const samples = [1010,2020,3510].map(ms => ({ms,cost:2,frames:[main]}));
const early = {recovered:true,samples,version:"2.2.21"};
const wait = {
  status:"resolved", threads:[
    {role:"main",frames:[main]}, {role:"worker",frames:["com.flow.mobile.fixture.Writer.run"]},
    {role:"binder",frames:[]},
  ], edges:[[0,1],[1,2]],
};

function params(detail = {v:1, early, wait}) {
  const encoded = encode(detail);
  const meta = {v:1,early:detail.early ? "matched":"missing",wait:detail.wait?.status ?? "off",parts:2};
  return {anr_stall_v1:JSON.stringify(meta), anr_stall_v1_001:encoded.slice(32), anr_stall_v1_000:encoded.slice(0,32)};
}

test("the first Java frame and native callback take priority over substring matching", () => {
  const {stackLabel} = setup().AnrEvidence;
  assert.equal(stackLabel(null), "无退出主栈");
  assert.equal(stackLabel(poll), "poll 状态未知");
  assert.equal(stackLabel(top + "\n" + poll), "poll 上层有 Java 调用");
  assert.equal(stackLabel("native: #00 pc (__epoll_pwait+32)\n" + poll), "poll 采样时等待");
  assert.equal(stackLabel("native: #00 pc (android::NativeInputEventReceiver::handleEvent)\n"+poll), "poll 原生回调");
  assert.equal(stackLabel("native: #00 pc (art::ConditionVariable::WaitHoldingLocks)\n"+poll), "poll 运行时等待");
  assert.equal(stackLabel("native: #00 pc (nativePollOnce)"), "poll 仅原生栈");
  assert.equal(stackLabel("native: #00 pc unknown"), "无 Java 栈帧");
});

test("decode limits, chain direction and evidence levels do not promote a timestamp to proof", async () => {
  const {read,diagnosis} = setup().AnrEvidence;
  const result = await read(params());
  assert.equal(result.early.samples[2].ms,3510);
  assert.equal(result.early.version,"2.2.21");
  assert.equal(result.wait.threads[result.wait.edges[1][1]].role,"binder");
  assert.equal(diagnosis(top,result,"input_dispatch","input").level,"等待机制有支持");
  assert.equal(diagnosis(top,result,"input_dispatch","job").level,"证据冲突");
  assert.equal(diagnosis(top,result,"service","job").level,"等待机制有支持");
  assert.equal(diagnosis(top,result,"input_dispatch",null,"same_process_unmatched").level,"证据冲突");
  assert.equal(diagnosis(poll,result).level,"证据冲突");
  const onlyEarly = await read(params({v:1, early}));
  assert.equal(diagnosis(poll,onlyEarly).level,"有线索");
  assert.match(diagnosis(poll,onlyEarly).note,/早期采样出现其他调用/);
  const cycle = {...wait,status:"cycle",threads:wait.threads.slice(0,2),edges:[[0,1],[1,0]]};
  const graph = await read(params({v:1,wait:cycle}));
  assert.equal(graph.wait.edges[1][1],0);
  assert.equal(diagnosis(top,graph).level,"有线索");
  const partial = {...wait,status:"owner_missing",threads:wait.threads.slice(0,2),edges:[[0,1]]};
  assert.equal(diagnosis(top,await read(params({v:1,early,wait:partial}))).level,"有线索");
  const meta = await read({anr_stall_v1:JSON.stringify({v:1,early:"matched",wait:"resolved",parts:0})});
  assert.equal(diagnosis(top,meta).level,"未定");
  assert.equal(await read({}),null);
});

test("initializer names match the raw exit stack and render as plain text without changing ordinary methods", async () => {
  const elements = [];
  const api = setup(true, tag => {
    const element = {tag, dataset:{}, append(){}, set innerHTML(_) { assert.fail("stack frames must be text"); }};
    elements.push(element);
    return element;
  }).AnrEvidence;
  const owner = "com.flow.mobile.Outer$Inner";
  for (const name of ["init", "clinit"]) {
    const symbol = owner + ".." + name;
    const restored = owner + ".<" + name + ">";
    const ordinary = owner + "." + name;
    const raw = "  at " + restored + "(Example.kt:1)";
    const detail = await api.read(params({
      v:1, early:{...early, samples:samples.map(s => ({...s, frames:[symbol, ordinary, symbol+"Helper"]}))},
      wait:{...wait, threads:[{role:"main",frames:[symbol]}, ...wait.threads.slice(1)]},
    }));
    assert.equal(detail.early.samples[0].frames.join("\n"), [restored, ordinary, symbol+"Helper"].join("\n"));
    assert.equal(detail.wait.threads[0].frames[0], restored);
    const result = api.diagnosis(raw,detail);
    assert.equal(result.level, "等待机制有支持");
    assert.equal(api.diagnosis(raw.replace(restored,ordinary),detail).level, "证据冲突");
    elements.length = 0;
    api.panel(result, detail);
    assert.ok(elements.some(n => n.tag === "summary" && n.textContent.endsWith(restored)));
    assert.ok(elements.some(n => n.tag === "pre" && n.textContent === "#0  " + restored));
  }
});

test("initializer frames obey encoded limits and reject raw angle brackets before decoding", async () => {
  const {read} = setup().AnrEvidence;
  for (const limit of [96, 128]) {
    const encodeFrame = frame => limit === 96
      ? params({v:1,wait:{...wait,threads:[{role:"main",frames:[frame]}, ...wait.threads.slice(1)]}})
      : params({v:1,early:{...early,samples:[{...samples[0],frames:[frame]}]}});
    const wire = "com.flow.mobile.".padEnd(limit - 8, "A") + "..clinit";
    const result = await read(encodeFrame(wire));
    const decoded = limit === 96 ? result.wait.threads[0] : result.early.samples[0];
    assert.equal(decoded.frames[0], wire.replace("..clinit", ".<clinit>"));
    for (const bad of [wire.replace("..", "A.."), "X.<init>", "X.<clinit>", "X..<img>", "X..init\n"]) {
      assert.equal((await read(encodeFrame(bad))).invalid, true);
    }
  }
});

test("malformed optional data fails closed independently of the original stack and event identity", async () => {
  const {AnrEvidence: api, AnrAttribution: loader} = setup();
  const fields = params();
  for (const invalid of [
    {...fields,anr_stall_v1:"{bad"},
    {...fields,anr_stall_v1:" ".repeat(901)},
    {...fields,anr_stall_v1:JSON.stringify({v:2,early:"matched",wait:"resolved",parts:2})},
    {...fields,anr_stall_v1_000:"A".repeat(901)},
    {...fields,anr_stall_v1_002:"A"},
    {anr_stall_v1:fields.anr_stall_v1,anr_stall_v1_001:fields.anr_stall_v1_001},
    params({v:1,early,pad:"X".repeat(24576)}),
    params({v:1,early:{...early,samples:[samples[0],samples[0]]}}),
    params({v:1,early:{...early,samples:[{ms:1500,cost:2,frames:[main]}]}}),
    params({v:1,early:{...early,samples:[{ms:1000,cost:2,frames:["<raw>"]}]}}),
    params({v:1,wait:{...wait,edges:[[0,2],[1,2]]}}),
    params({v:1,wait:{...wait,edges:[[0,1],[1,3]]}}),
    params({v:1,wait:{...wait,status:"cycle"}}),
  ]) {
    const outcome = await api.read(invalid);
    assert.equal(outcome.invalid,true);
    assert.equal(outcome.early,undefined);
    assert.equal(outcome.wait,undefined);
  }

  const event = {event_id:"x",event_date:"2026-12-22",event_hour:1,event_timestamp:123,
    record_fingerprint:"good",record_kind:"canonical",anr_status:"captured",chunk_count:1};
  const payload = {anr_stall_v1:"{bad",anr_data_v1_000:encode({main_stack:poll,longmsg:log,association:"process_time_correlated"})};
  const row = {...event,event_params_json:JSON.stringify(payload)};
  const result = await loader.decodeEvent([row],event);
  assert.equal(result.main_stack,poll);
  assert.equal(result.stall.invalid,true);
  const noBody = {...event,record_kind:"other",anr_status:"missing",chunk_count:0};
  const enhanced = {...noBody,event_params_json:JSON.stringify(fields)};
  assert.equal((await loader.decodeEvent([enhanced],noBody)).stall.early.samples.length,3);
  await assert.rejects(loader.decodeEvent([enhanced],{...noBody,record_fingerprint:"changed"}),/指纹/);
  const off = setup(false).AnrAttribution;
  assert.equal((await off.decodeEvent([row],event)).stall,undefined);
  await assert.rejects(off.decodeEvent([enhanced],noBody),/分片缺失/);
});

test("alert comparisons never mix a six-line legacy bucket with enhanced rules", () => {
  const {AnrAlerts,AnrEvidence} = setup();
  function period(start,end,stack) {
    const input = AnrAlerts.accumulator(start,end);
    input.add({date:start},{trigger:"input",stackFamily:AnrAlerts.stackFamily(stack),
      stackFamilyV2:AnrEvidence.stackLabel(stack)},[]);
    return input.finish();
  }
  const current = period("2026-12-15","2026-12-21",top+"\n"+poll);
  const previous = period("2026-12-08","2026-12-14",poll);
  const rows = args => AnrAlerts.compare(current,previous,args).rows.filter(r=>r.dimension==="stack");
  assert.equal(rows({}).length,1);
  assert.equal(rows({enhanced:true}).length,2);
  delete previous.stackGroupsV2;
  assert.equal(rows({enhanced:true}).length,0);
  assert.equal(rows({}).length,1);
});

test("missing legacy fragments never promote an independent stall into a matched log", async () => {
  const {AnrAttribution: loader, AnrEvidence: api} = setup();
  for (const kind of ["candidate","canonical"]) {
    for (const chunks of [{}, {anr_data_v1_001:"orphan"}, {anr_data_v1_000:"broken"}]) {
      const expected = {event_id:"x",event_date:"2026-12-22",event_hour:1,event_timestamp:123,
        record_fingerprint:"good", record_kind:kind, chunk_count:Object.keys(chunks).length,
        anr_status:kind === "canonical" ? "captured" : "same_process_unmatched"};
      const row = {...expected,event_params_json:JSON.stringify({...chunks,...params()})};
      const body = await loader.decodeEvent([row], expected);
      assert.match(body.legacyError,/原诊断正文/);
      assert.equal(body.longmsg,undefined);
      assert.equal(body.unmatched_longmsg,undefined);
      assert.equal(body.association,undefined);
      assert.equal(body.stall.early.samples.length,3);
      assert.equal(api.diagnosis(null,body.stall,null,null,null,body.legacyError).level,"未定");
      await assert.rejects(loader.decodeEvent([row], {...expected,record_fingerprint:"stale"}),/指纹/);
    }
  }
});

test("empty optional values keep the CPU population unchanged and independently flag bad evidence", async () => {
  const {AnrAttribution: loader,AnrEvidence: api} = setup();
  const fields = {anr_status:"captured",anr_data_v1_000:encode({
    main_stack:poll,longmsg:log,association:"process_time_correlated",
  })};
  const input = {event_id:"one",event_date:"2026-12-21",event_timestamp:1234,app_version:"2.2.21",os_version:"14"};
  const baseline = await loader.buildCpuRow({...input,evidence:JSON.stringify(fields)});
  assert.equal(baseline.meta.events,1);
  for (const extra of [{anr_stall_v1:null},{anr_stall_v1:""},{...params(),anr_stall_v1_000:null},
                       {...params(),anr_stall_v1_001:""},{anr_type:null},{anr_type:""}]) {
    const data = await loader.buildCpuRow({...input,evidence:JSON.stringify({...fields,...extra})},{includeEvidence:true});
    assert.equal(data.meta.events,baseline.meta.events);
    assert.equal(data.events.one.longmsg,log);
    assert.equal(data.anrEvents.one.trigger,"input");
    const attachment = await api.read(data.events.one.stallParams);
    if ("anr_stall_v1" in extra) assert.equal(attachment.invalid,true);
    else assert.equal(attachment,null);
  }
});

test("an unavailable CPU result preserves the requested event browser only for enhanced mode", async () => {
  for (const enhanced of [true,false]) {
    const listeners = new Set();
    const current = {dataset:{},cloneNode:()=>next,after(){},remove(){this.removed=true;}};
    const next = {contentWindow:{},dataset:{},style:{},removeAttribute(){},remove(){this.removed=true;}};
    const controls = {anrFrame:current};
    const origin = "https://example.com";
    const document = {
      getElementById: id => controls[id] ??= {addEventListener(){}},
      createElement:()=>({}),querySelectorAll:()=>[],addEventListener(){},body:{appendChild(){}},
    };
    const window = {
      ApmPrefetch:{load:()=>new Promise(()=>{})},
      addEventListener:(type,fn)=>{ if (type==="message") listeners.add(fn); },
      removeEventListener:(_,fn)=>listeners.delete(fn),
    };
    const code = readFileSync(new URL("../app.js",import.meta.url),"utf8");
    runInNewContext(code+'\nwindow.loadAnr = loadAnr; window.state = state;', {
      window,document,location:{origin,hash:""},URLSearchParams,setTimeout,clearTimeout,
    });
    assert.equal(controls.anrEvidence.checked,false);
    assert.equal(typeof controls.anrEvidence.onchange,"function");
    window.state.enhancedAnr = enhanced;
    window.state.anrViewStatus = {phase:"ready",dateStart:"2026-12-08",dateEnd:"2026-12-14"};
    controls.startDate.value = "2026-12-15";
    controls.endDate.value = "2026-12-21";
    const result = window.loadAnr(()=>true);
    for (const handler of listeners) handler({origin,source:next.contentWindow,data:{
      source:"android-apm-anr",view:"cpu",requestId:next.dataset.anrRequestId,
      phase:"unavailable",error:"timeout",message:"CPU unavailable",
      dateStart:controls.startDate.value,dateEnd:controls.endDate.value,
    }});
    if (enhanced) {
      await result;
      assert.equal(current.removed,true);
      assert.equal(next.hidden,false);
      assert.match(controls.pageDesc.textContent,/2026-12-15/);
    } else {
      await assert.rejects(result,/仍显示上次结果/);
      assert.equal(next.removed,true);
      assert.equal(current.removed,undefined);
    }
  }
});
