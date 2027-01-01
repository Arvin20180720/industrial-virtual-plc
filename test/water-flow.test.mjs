import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStationSimulator } from "../src/simulatorFactory.mjs";

function create(name) {
  return createStationSimulator(JSON.parse(readFileSync(new URL("../fixtures/"+name+"-station.sim.json", import.meta.url))));
}

function command(s, type, action) {
  const devices = [...s.devices.values()].filter(d => d.deviceTypeCode === type);
  assert.ok(devices.length);
  for (const d of devices) s.applyCommand(d.id, action);
}

for (const [name, machine, loops, capacity, total, meter] of [
  ["refrigeration", "WaterCooledChiller", ["ChilledWater","CoolingWater"], "coolingCapacity", "supplyKw", "cooling-supply-meter.coolingSupply"],
  ["heat-pump", "WaterSourceHeatPump", ["SourceWater","LoadWater"], "thermalOutput", "thermalSupplyKw", "heat-meter.thermalSupply"],
]) {
  const flow = name==="heat-pump" ? ["sourceFlowM3H","loadFlowM3H"] : ["chilledWaterFlowM3H","coolingWaterFlowM3H"];
  function check(s, valid) {
    const p=s.process;
    const units = s.getTags().filter(t=>t.parameterCode===capacity);
    assert.ok(units.length && units.every(t=>valid ? t.value>0 : t.value===0));
    assert.ok(Math.abs(units.reduce((sum,t)=>sum+t.value,0)-p[total])<0.001);
    assert.equal(s.getTag(meter).value,p[total]);
    assert.ok(p.totalPowerKw>0);
  }

  test(name+" 零流量无有效产出，两侧恢复后原加载命令仍生效",()=>{
    const s=create(name);
    command(s,machine,"start");
    command(s,machine,"load");
    s.tick(120);
    check(s,false);
    for(const scenario of ["INCREASE","DECREASE","HOLD"]){
      s.setScenario(scenario);
      check(s,false);
    }
    command(s,loops[0]+"Pump","start");
    s.tick(); check(s,false);
    command(s,loops[1]+"Pump","start");
    s.tick(); check(s,true);
    for (const loop of loops) {
      command(s,loop+"Pump","stop");
      s.tick(); check(s,false);
      s.tick(60); check(s,false);
      command(s,loop+"Pump","start");
      s.tick(); check(s,true);
    }
  });

  test(name+" 单侧全关、半开及复位相互独立，设备排列不影响结果",()=>{
    const s=create(name);
    s.devices=new Map([...s.devices].reverse());
    command(s,machine,"load");
    for (const loop of loops) command(s,loop+"Pump","start");
    s.tick(10);check(s,true);
    const full = flow.map(key=>s.process[key]);
    for(const [i,loop] of loops.entries()){
      command(s,loop+"Valve","close");
      s.tick();check(s,false);
      assert.equal(s.process[flow[i]],0);
      assert.equal(s.process[flow[1-i]],full[1-i]);
      for(const d of s.devices.values()){
        if(d.deviceTypeCode===loop+"Valve") s.writeTag(d.id+".positionCommand",50);
      }
      s.tick();check(s,true);
      assert.equal(s.process[flow[i]],full[i]/2);
      assert.equal(s.process[flow[1-i]],full[1-i]);
      command(s,loop+"Valve","open");
      s.tick();check(s,true);
      assert.equal(s.process[flow[i]],full[i]);
    }
  });
}
