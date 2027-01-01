import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createIntegratedAir} from "../src/integratedAir.mjs";
const create=()=>createIntegratedAir(JSON.parse(fs.readFileSync(new URL("../fixtures/integrated/station.json",import.meta.url))));
test("十机点位、命令与动态气量平衡",()=>{
 const s=create();
 assert.equal(s.getTags().length,153);
 assert.equal(new Set(s.getTags().map(t=>t.modbus.unitId+":"+t.modbus.address)).size,153);
 const cmd=(u,v)=>s.writeTag("U"+u+".startStopCommand",v);
 assert.throws(()=>cmd(2,2));
 assert.throws(()=>s.writeTag("U6.runStatus",2));
 cmd(1,1);cmd(2,3);cmd(3,1);
 const before=s.tick(5).summary;
 assert.equal(before.supply,0);
 const after=s.tick(1).summary;
 assert(after.supply>0);
 assert(Math.abs((after.pressure-before.pressure)*4200-after.supply+after.consumed)<1e-9);
 assert(s.tick(60).summary.pressure>after.pressure);
 cmd(1,2);cmd(2,1);cmd(3,2);
 assert.equal(s.getState().summary.supply,0);
 assert.equal(s.tick(900).summary.pressure,0);
 assert.deepEqual(s.getState().devices.map(d=>d.state),[2,2,2,2,2,1,1,1,1,1]);
});
test("两台离心机独立脉冲及放空",async()=>{
 const s=create();
 assert.throws(()=>s.writeTag("U4.doPulse2",1));
 for(const u of [4,5]){
  s.writeTag("U"+u+".doPulse0",1);s.writeTag("U"+u+".doPulse2",1);
 }
 s.writeTag("U4.targetPressure",5);
 assert.equal(s.getState().devices[3].targetCurrent,12);
 const {devices}=s.tick(1);
 assert.equal(devices[3].bov,100);assert.equal(devices[3].flowNow,0);
 assert(devices[4].flowNow>0);
 assert.throws(()=>s.writeTag("U4.targetPressure",11));
 await new Promise(resolve=>setTimeout(resolve,680));
 assert(devices.every(x=>x.outputs.every(v=>v===0)));
});

test("冻结时钟逐点核对 Modbus 工程值、权限与汇总",()=>{
 const s=create();
 s.writeTag("U1.startStopCommand",1);
 s.writeTag("U4.doPulse0",1);
 s.writeTag("U4.doPulse2",1);
 s.tick(112);
 const rows=s.getPcPointTable();
 assert.deepEqual(Array.from({length:11},(_,i)=>rows.filter(r=>r.unitId===i+1).length),
   [20,22,22,18,26,9,9,9,2,12,4]);
 assert.deepEqual(["r","w","rw"].map(mode=>rows.filter(r=>r.readWrite===mode).length),[140,3,10]);
 for(const t of s.getTags()){
  const {unitId:u,address:a,length:n,functionCode:fc}=t.modbus;
  assert(Number.isFinite(t.value),t.id);
  if(t.readWrite==="r") assert.throws(()=>s.writeTag(t.id,1));
  const r=s.handleFrame(Buffer.from([0,1,0,0,0,6,u,+fc,a>>8,a&255,0,n]));
  if(t.readWrite==="w"){assert.equal(r[7],131);continue;}
  assert.equal(r[7],+fc,t.id);
  if(+fc===1) assert.equal(r[9],t.value);
  else if(n===2) assert.equal(r.readFloatBE(9),Math.fround(t.value),t.id);
  else assert.equal(r.readUInt16BE(9),t.value,t.id);
 }
 const {devices,summary}=s.getState();
 assert.equal(summary.supply,devices[0].flowNow+devices[3].flowNow);
 assert(Math.abs(s.getTag("U11.power").value-devices[0].kw-devices[3].kw)<.001);
 assert(Math.abs(devices[3].targetCurrent-15.2)<1e-9);
 assert(Math.abs(s.getTag("U4.IGVOpening").value-devices[3].igv)<.001);
});

test("保养、手自动、休眠、故障、离线互不替代",()=>{
 const s=create(), val=id=>s.getTag(id).value;
 s.setScenario("U3:manual"); s.setScenario("U3:maintenance");
 assert.deepEqual(["v10","controlMode","v7","errorStatus"].map(k=>val("U3."+k)),[1,1,1,0]);
 s.setScenario("U3:local");
 assert.throws(()=>s.writeTag("U3.startStopCommand",1));
 s.setScenario("U2:sleep");
 assert.equal(val("U2.v3"),1);
 assert.throws(()=>s.writeTag("U2.startStopCommand",3));
 s.setScenario("U2:wake"); s.writeTag("U2.startStopCommand",3);
 s.setScenario("U2:warning");
 assert.equal(val("U2.runStatus"),4);
 s.setScenario("U2:fault"); s.setScenario("U2:warning"); s.setScenario("U2:offline");
 assert.equal(s.getTag("U2.errorStatus").quality,"Bad");
 assert.equal(s.handleFrame(Buffer.from([0,1,0,0,0,6,2,3,35,41,0,1]))[8],11);
 s.setScenario("U2:online");
 assert.equal(val("U2.errorStatus"),2);
 assert.throws(()=>s.writeTag("U2.startStopCommand",3));
 s.setScenario("U2:clearFault");
 assert.equal(val("U2.runStatus"),2);
 assert.equal(val("U3.v7"),1);
 assert.throws(()=>s.setScenario("U9:remote"));
 for(let u=6;u<=10;u++){
  s.setScenario("U"+u+":fault");
  assert.equal(val("U"+u+".runStatus"),2);
  s.setScenario("U"+u+":clearFault");
  assert.equal(val("U"+u+".runStatus"),1);
 }
});

test("分级压力、堵塞、轴承、振动和停机后油泵",()=>{
 const s=create(),val=id=>s.getTag(id).value;
 s.writeTag("U1.startStopCommand",1);
 s.writeTag("U2.startStopCommand",3);
 s.writeTag("U3.startStopCommand",1);
 for(const u of [4,5]) for(const i of [0,2])s.writeTag("U"+u+".doPulse"+i,1);
 s.tick(8);
 const dp=val("U1.v39"), low=val("U5.v25"), high=val("U5.v26");
 assert(dp>0 && val("U1.v19")>val("U1.v2"));
 assert(val("U2.v13")<val("U2.v15") && val("U2.v13")>0);
 assert(val("U5.v31")<val("U5.v32") && val("U5.v32")<val("U5.v22"));
 assert(val("U3.v20")<val("U3.v22"));
 assert.equal(val("U4.v33"),1);
 s.setScenario("U1:clogged"); s.setScenario("U5:vibration");
 assert(val("U1.v39")>dp);
 assert(val("U5.v26")>high && val("U5.v25")===low);
 s.setScenario("U5:hotBearing"); s.tick(60);
 assert(val("U5.v34")>val("U5.v35")+10);
 assert.equal(val("U4.v33"),1);
 s.writeTag("U5.doPulse1",1); s.tick(29);
 assert.equal(val("U5.v3"),1);
 assert.equal(val("U5.v26"),0);
 s.tick(1);
 assert.equal(val("U5.v3"),0); assert.equal(val("U5.v23"),0);
});

test("双塔交替、再生阶段、风机及加热器独立反馈",()=>{
 const s=create(),v=(u,r)=>s.getTag("U"+u+".v"+r).value;
 for(const u of [1,2,3])s.writeTag("U"+u+".startStopCommand",u===2?3:1);
 const phases=new Set();
 for(let i=0;i<600;i++){
  phases.add(v(10,10));
  if(i===55)assert(v(10,6)<v(10,7));
  if(i===180){
   assert(v(6,13)>v(6,15) && v(6,15)>v(6,14));
   assert.equal(v(10,27),1);assert.equal(v(10,28),1);
   s.setScenario("U10:heaterOff");
   assert.equal(v(10,27),1);assert.equal(v(10,28),0);
   s.setScenario("U10:normal");s.setScenario("U10:blowerOff");
   assert.equal(v(10,27),0);assert.equal(v(10,28),0);
  }
  s.tick();
 }
 assert.equal(phases.size,11);
 assert(Number.isFinite(v(10,5)) && v(10,5)>-20);
 s.tick(180);
 assert(v(6,14)>v(6,16) && v(6,16)>v(6,13));
 assert(v(10,17)>0);
});

function readBlock(s,u,address,length){
 return s.handleFrame(Buffer.from([0,1,0,0,0,6,u,3,address>>8,address&255,0,length])).subarray(7);
}

test("未采样时显示初值，断供或故障保持末次露点；储气及恢复供气可采样",()=>{
 const s=create();
 const dew=["U6.v19","U7.v19","U8.v19","U10.v5"];
 const samples=()=>dew.map(id=>s.getTag(id).value);
 const check=quality=>{
  for(const id of dew){
   const t=s.getTag(id);
   assert.equal(t.quality,quality);
   assert(Number.isFinite(t.value));
   const r=readBlock(s,t.modbus.unitId,t.modbus.address,2);
   assert.equal(r.readFloatBE(2),Math.fround(t.value));
  }
 };
 check("Bad");
 assert.deepEqual(samples(),[-36,-36,-36,-36]);
 const {summary}=s.tick();
 assert(summary.supply===0 && summary.consumed>0 && summary.pressure>0);
 check("Good");
 const last=samples()[0];
 s.setScenario("U6:fault");s.tick(15);
 assert.equal(s.getTag("U6.v19").quality,"Bad");
 assert.equal(samples()[0],last);
 assert.equal(s.getTag("U7.v19").quality,"Good");
 s.setScenario("U6:clearFault");
 assert.equal(samples()[0],last);
 s.tick();check("Good");
 let held;
 do {held=samples();s.tick()} while(s.getState().summary.pressure>0 && s.getState().summary.time<900);
 assert.equal(s.getState().summary.pressure,0);
 s.tick(50);check("Bad");
 assert.deepEqual(samples(),held);
 s.writeTag("U1.startStopCommand",1);
 s.tick(5);check("Bad");
 const shortage=s.tick(6).summary;
 assert(shortage.supply>0 && shortage.supply<shortage.requested && shortage.pressure===0);
 check("Bad");
 s.writeTag("U2.startStopCommand",3);
 s.writeTag("U3.startStopCommand",1);
 s.writeTag("U4.doPulse0",1);
 s.writeTag("U4.doPulse2",1);
 assert(s.tick(10).summary.pressure>0);
 check("Good");
 assert.notDeepEqual(samples(),held);
});

test("无效露点不影响整段 FC03，保留真实离线异常和地址空洞",()=>{
 const s=create();
 s.tick();
 const block=readBlock(s,11,100,10);
 assert.equal(block[1],20);
 assert.equal(block.readFloatBE(10),0);
 assert.equal(block.readFloatBE(14),Math.fround(s.getTag("U11.consumedFlow").value));
 assert.deepEqual([...readBlock(s,11,104,2)],[131,2]);
 assert.deepEqual([...readBlock(s,9,9002,1)],[131,2]);
 assert.deepEqual([...readBlock(s,9,9000,3)],[3,6,0,1,0,0,0,0]);
 const last=readBlock(s,10,10010,2);
 s.setScenario("U10:fault");s.tick();
 assert.deepEqual(readBlock(s,10,10004,53).subarray(14,18),last.subarray(2));
 assert.equal(readBlock(s,10,10011,1).readUInt16BE(2),last.readUInt16BE(4));
 assert.equal(readBlock(s,10,9000,2).readUInt16BE(4),2);
 s.setScenario("U10:offline");
 assert.deepEqual([...readBlock(s,10,10004,53)],[131,11]);
 s.setScenario("U10:online");
 assert.deepEqual(readBlock(s,10,10010,2),last);
 s.setScenario("U10:clearFault");s.tick(900);
 for(const u of [6,7,8,10]){
  const [start,n]=u===10?[10004,53]:[10026,21];
  const r=readBlock(s,u,start,n);
  assert.deepEqual([...r.subarray(0,2)],[3,2*n]);
  for(const t of s.getTags().filter(t=>t.modbus.unitId===u && t.modbus.address>=start)){
   const offset=2+2*(t.modbus.address-start);
   if(t.modbus.length===2)assert.equal(r.readFloatBE(offset),Math.fround(t.value),t.id);
   else assert.equal(r.readUInt16BE(offset),t.value,t.id);
  }
 }
});

test("一次推进跨越断供时刻，四台露点均保持相同的末次有效样本",()=>{
 const stepped=create(), fast=create();
 for(let i=0;i<900;i++)stepped.tick();
 fast.tick(900);
 for(const id of ["U6.v19","U7.v19","U8.v19","U10.v5"]){
  assert.equal(fast.getTag(id).quality,"Bad");
  assert.equal(fast.getTag(id).value,stepped.getTag(id).value);
  assert.notEqual(fast.getTag(id).value,-36);
 }
});
