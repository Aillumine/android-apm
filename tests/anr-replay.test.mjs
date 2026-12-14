import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {crc32, gzipSync} from "node:zlib";

const window = {};
const context = {window, location:{search:""}, document:{getElementById:()=>null},
  URLSearchParams, Blob, DecompressionStream, TextDecoder, atob};
for (const file of ["anr-loader.js","anr-replay.js"]) {
  runInNewContext(readFileSync(new URL("../"+file,import.meta.url),"utf8"),context);
}
const {decodeTimeline,scene,prepare,rank,stackHint} = window.AnrReplay;

function fixture(body={}, status="missing") {
  const bytes=[];
  function write(value) {
    while (value>=128) { bytes.push(128|(value&127)); value>>>=7; }
    bytes.push(value);
  }
  const rows=[
    [35000,113], [29000,114], [26000,308,1], [24900,308,2],
    [19000,116,1], [18500,116,2], [14000,116,1], [12500,116,2],
    [9000,101], [6000,152], [5100,851,1], [500,113,0,2],
  ];
  write(1); write(rows.length);
  rows.forEach(([ms,code,phase=0,chat=1],i)=>{
    [ms,i+1,chat,0,0,code+(phase<<10)+(phase===2?4096:0)+(17<<16),0].forEach(write);
  });
  const data=Buffer.from(bytes);
  const s=data.toString("base64");
  return {event_id:"a",anr_status:status,tl_status:"partial",group_total:1,
    evidence:JSON.stringify({chat_tl_v:"1",chat_tl_codec:"varint_base64",chat_tl_crc:String(crc32(data)),
      chat_tl_count:String(rows.length),chat_tl_status:"partial",chat_tl_parts:"2",
      chat_tl_v1_001:s.slice(80),chat_tl_v1_000:s.slice(0,80),
      anr_data_v1_000:gzipSync(JSON.stringify(body)).toString("base64")})};
}

test("v1 round trip, drag starts, input batches, session and window boundaries",()=>{
  const events=decodeTimeline(JSON.parse(fixture().evidence));
  assert.equal(events[3].outcome,1);
  assert.equal(events[2].detail,17);
  assert.equal(scene({events},300).path,"编辑输入框");
  assert.equal(scene({events},30).actions.length,4);
  assert.equal(scene({events},10).actions.length,1);
  assert.equal(scene({events:events.slice(0,-1)},30).path,"发送消息 → 滑动消息列表");
  const items=[scene({events},300),scene({events},30)];
  const drag=rank(items,v=>v.actions.map(e=>e.code)).find(s=>s.key===116);
  assert.equal(drag.count,2);
  assert.equal(drag.hits,4);
});

test("bad chunks, counts, CRC and unsupported payloads are excluded, never treated as inactivity",async()=>{
  const row=fixture();
  const p=JSON.parse(row.evidence);
  for (const change of [{chat_tl_parts:"3"},{chat_tl_v1_001:""},{chat_tl_crc:"1"},{chat_tl_count:"11"},{chat_tl_v:"2"}]) {
    assert.throws(()=>decodeTimeline({...p,...change}));
  }
  const data=await prepare([row,{tl_status:"expired",status_total:8}]);
  assert.equal(data.valid.length,1);
  assert.equal(data.missing.get("expired"),8);
  const failed=await prepare([{...row,evidence:"{}"}]);
  assert.equal(failed.valid.length,0);
  assert.equal(failed.errors.length,1);
  await assert.rejects(prepare([{...row,group_total:2}]),/不完整/);
  await assert.rejects(prepare([{...row,group_total:2},row]),/重复/);
});

test("only correlated logs contribute the system reason and candidate logs stay separate",async()=>{
  const log="ANR in com.flow.mobile\nReason: Input dispatching timed out (MotionEvent)";
  const stack=" at android.graphics.HardwareRenderer.nSyncAndDrawFrame(Native method)";
  const both=fixture({longmsg:log,main_stack:stack,association:"process_time_correlated"},"captured");
  const match=(await prepare([both])).valid[0];
  assert.equal(match.info.trigger,"input");
  assert.equal(match.hint,"界面绘制");
  assert.equal(match.evidence,"栈与关联日志");
  const candidate=fixture({unmatched_longmsg:log,association:"same_process_unmatched"},"same_process_unmatched");
  const other=(await prepare([candidate])).valid[0];
  assert.equal(other.evidence,"候选日志");
  assert.equal(other.info.reason,"");
  const conflict=(await prepare([{...both,anr_status:"same_process_unmatched"}])).valid[0];
  assert.ok(conflict.issue);
  assert.equal(conflict.body.longmsg,undefined);
  assert.equal(conflict.events.length,12);
  assert.equal(stackHint(" at android.os.MessageQueue.nativePollOnce"),"消息循环等待");
});
