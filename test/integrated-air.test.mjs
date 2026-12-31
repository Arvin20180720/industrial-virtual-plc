import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createIntegratedAir} from "../src/integratedAir.mjs";
const create=()=>createIntegratedAir(JSON.parse(fs.readFileSync(new URL("../fixtures/integrated/station.json",import.meta.url))));
test("十机点位、命令与动态气量平衡",()=>{
 const s=create();
 assert.equal(s.getTags().length,475);
 assert.equal(new Set(s.getTags().map(t=>t.modbus.unitId+":"+t.modbus.address)).size,475);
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
 const {devices}=s.tick(1);
 assert.equal(devices[3].bov,100);assert.equal(devices[3].flowNow,0);
 assert(devices[4].flowNow>0);
 assert.throws(()=>s.writeTag("U4.targetPressure",11));
 await new Promise(resolve=>setTimeout(resolve,680));
 assert(devices.every(x=>x.outputs.every(v=>v===0)));
});
