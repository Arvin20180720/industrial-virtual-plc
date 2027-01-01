import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStationSimulator } from "../src/simulatorFactory.mjs";
import { handleModbusRequest } from "../src/protocols/modbusCodec.mjs";

function create(name) {
  return createStationSimulator(JSON.parse(readFileSync(new URL("../fixtures/" + name + "-station.sim.json", import.meta.url))));
}
const near = (a, b, eps = 0.001) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const devices = s => [...s.devices.values()];
const value = (s, id) => s.getTag(id).value;
const sum = (s, prefix, code) => s.getTags().filter(t => t.id.startsWith(prefix) && t.parameterCode === code)
  .reduce((n, t) => n + t.value, 0);

function run(name, opening = 100, single = false) {
  const s = create(name);
  for (const d of devices(s)) {
    const active = !single || d.id.endsWith("-01");
    if (d.deviceTypeCode.endsWith("Valve")) s.writeTag(d.id + ".positionCommand", active ? opening : 0);
    else if (/Chiller|HeatPump/.test(d.deviceTypeCode) && active) s.applyCommand(d.id, "load");
    else if (d.deviceTypeCode.endsWith("Pump") && active) s.applyCommand(d.id, "start");
  }
  s.tick(10);
  return s;
}

const k = 4.186 / 3.6;
for (const name of ["refrigeration", "heat-pump"]) {
  const cold = name === "refrigeration";
  const id = cold ? "chiller-01" : "heat-pump-01";
  const output = cold ? "coolingCapacity" : "thermalOutput";
  const total = cold ? "supplyKw" : "thermalSupplyKw";
  const sides = cold ? [["chw", "chilledWaterFlowM3H"], ["cw", "coolingWaterFlowM3H"]]
    : [["source-water", "sourceFlowM3H"], ["load-water", "loadFlowM3H"]];
  const rated = cold ? 1200 : 1000;
  test(name + " 低流量限产、正常流量不重复降载、功率与负载回读", () => {
    const normal = run(name);
    for (const opening of [0, 1, 25, 50, 100]) {
      const s = run(name, opening);
      for (const [prefix, key] of sides) near(sum(s, prefix + "-pump", "flowFeedback"), s.process[key]);
      const limit = cold ? Math.min(k * 260 * 5.5, k * 320 * 5 / (1 + 1 / 5.38))
        : Math.min(k * 220 * 7, k * 240 * 4 / 0.75);
      const q = value(s, id + "." + output);
      near(q, Math.min(value(normal, id + "." + output), limit * opening / 100));
      near(value(s, id + ".currentLoadRate"), q / rated * 100);
      near(value(s, id + ".motorPower"), Math.max(q, rated * (cold ? 0.12 : 0.15)) / (cold ? 5.38 : 4));
      near(sum(s, "", output), s.process[total]);
      near(sum(s, "", "motorPower"), s.process.totalPowerKw, 0.01);
      if (cold) {
        near(sum(s, "chiller-", "chilledWaterFlow"), s.process.chilledWaterFlowM3H);
        near(sum(s, "chiller-", "coolingWaterFlow"), s.process.coolingWaterFlowM3H);
      }
    }
  });
  test(name + " 单组水泵、单条支路额定产出，断流恢复及停机通水", () => {
    const s = run(name, 100, true);
    if (cold) s.process.supplyTemperatureC = 10;
    else s.process.loadSupplyTemperatureC = 40;
    s.tick(5);
    near(s.process[total], rated);
    for (const [prefix] of sides) {
      s.applyCommand(prefix + "-valve-01", "close");
      s.tick();
      near(s.process[total], 0);
      assert.equal(s.devices.get(id).loaded, true);
      s.applyCommand(prefix + "-valve-01", "open");
      s.tick();
      assert.ok(s.process[total] > 0 && s.process[total] < rated);
    }
    s.applyCommand(id, "stop");
    s.tick();
    near(s.process[total], 0);
    assert.ok(s.process[sides[0][1]] > 0);
  });
  test(name + " 单支路关阀只限制对应机组，不依赖设备排列", () => {
    const s = run(name);
    s.devices = new Map([...s.devices].reverse());
    for (const [prefix] of sides) {
      s.applyCommand(prefix + "-valve-01", "close");
      s.tick();
      near(value(s, id + "." + output), 0);
      assert.ok(value(s, id.replace("01", "02") + "." + output) > 0);
      s.applyCommand(prefix + "-valve-01", "open");
    }
  });
  test(name + " FC06、FC16 非法命令、重复启动、卸载与停机", () => {
    const s = run(name);
    const {unitId, address} = s.getTag(id + ".startStopCommand").modbus;
    function send(offset, ...words) {
      const frame = Buffer.from(words.length === 1 ? "000100000006000600000000" : "00010000000b0010000000020400000000", "hex");
      frame[6] = unitId;
      frame.writeUInt16BE(address + offset, 8);
      words.forEach((word, i) => frame.writeUInt16BE(word, frame.length - 2 * (words.length - i)));
      return handleModbusRequest(frame, s.readRegisters.bind(s), s.writeRegisters.bind(s))[7];
    }
    assert.equal(send(0, 1), 6);
    assert.equal(s.devices.get(id).state, "running-loaded");
    assert.equal(send(1, 2), 6);
    near(value(s, id + "." + output), 0);
    near(value(s, id + ".currentLoadRate"), 0);
    assert.ok(value(s, id + ".motorPower") > 0);
    send(0, 2);
    send(1, 2);
    for (const v of [0, 3, 65535]) {
      assert.equal(send(0, v), 0x86);
      assert.equal(send(1, v), 0x86);
      assert.equal(send(0, 1, v), 0x90);
      assert.throws(() => s.writeTag(id + ".loadUnloadCommand", v));
      assert.equal(value(s, id + ".runStatus"), 2);
      near(value(s, id + ".motorPower"), 0);
    }
    assert.equal(send(0, 1, 1), 16);
    s.tick();
    assert.ok(value(s, id + "." + output) > 0);
  });
}

test("冷冻水制冷量与冷凝器排热量，进出塔温度方向", () => {
  const s = run("refrigeration");
  const p = s.process;
  near(k * p.chilledWaterFlowM3H * (p.returnTemperatureC - p.supplyTemperatureC), p.supplyKw);
  const inlet = value(s, "cooling-tower-01.coolingWaterInletTemperature");
  const outlet = value(s, "cooling-tower-01.coolingWaterOutletTemperature");
  assert.ok(inlet > outlet);
  near(outlet, value(s, "chiller-01.coolingWaterInletTemperature"));
  near(k * p.coolingWaterFlowM3H * (inlet - outlet), p.supplyKw + sum(s, "chiller-", "motorPower"), 0.1);
  assert.ok(value(s, "chiller-01.coolingWaterOutletTemperature") > outlet);
});

test("热泵两侧热平衡及快照恢复", () => {
  const s = run("heat-pump");
  const p = s.process;
  near(k * p.loadFlowM3H * (p.loadSupplyTemperatureC - p.loadReturnTemperatureC), p.thermalSupplyKw);
  near(k * p.sourceFlowM3H * (p.sourceInletTemperatureC - p.sourceOutletTemperatureC), p.thermalSupplyKw - sum(s, "heat-pump-", "motorPower"));
  const copy = create("heat-pump");
  copy.restoreSnapshot(s.exportSnapshot());
  for (const tag of s.getTags().filter(t => t.readWrite === "r")) near(value(copy, tag.id), tag.value);
});

test("PCW 总量、支路、低流量及换热器额定上限", () => {
  for (const opening of [0, 1, 25, 50, 100]) {
    const s = run("pcw", opening);
    const p = s.process;
    near(sum(s, "pcw-pump", "flowFeedback"), p.waterFlowM3H);
    near(sum(s, "heat-exchanger", "waterFlow"), p.waterFlowM3H);
    near(sum(s, "heat-exchanger", "thermalSupply"), p.thermalSupplyKw);
    near(k * p.waterFlowM3H * (p.returnTemperatureC - p.supplyTemperatureC), p.thermalSupplyKw);
    assert.ok(p.thermalSupplyKw <= k * p.waterFlowM3H * 5);
    p.demand = 8000;
    s.updateProcess(1);
    near(p.thermalSupplyKw, Math.min(5200, k * p.waterFlowM3H * 5));
  }
});

for (const [name, pump, flow, temperature, output] of [
  ["refrigeration", "chw", "chilledWaterFlowM3H", "supplyTemperatureC", "supplyKw"],
  ["heat-pump", "source-water", "sourceFlowM3H", "loadSupplyTemperatureC", "thermalSupplyKw"],
  ["pcw", "pcw", "waterFlowM3H", "supplyTemperatureC", "thermalSupplyKw"],
]) {
  test(name + " 频率及阀位写入后立即回读，不额外推进时间", () => {
    const s = run(name);
    const before = s.process[flow];
    const energy = s.process.electricityKwh;
    for (const d of devices(s).filter(d => d.id.startsWith(pump + "-pump-"))) s.writeTag(d.id + ".motorOutputFrequency", 25);
    near(s.process[flow], before / 2);
    for (const d of devices(s).filter(d => d.id.startsWith(pump + "-valve-"))) s.writeTag(d.id + ".positionCommand", 0);
    near(s.process[flow], 0);
    near(s.process[output], 0);
    near(s.process.electricityKwh, energy);
  });
  test(name + " 600 秒累计热量、电量与时间步长", () => {
    const results = [1, 10].map(step => {
      const s = run(name);
      const p = s.process;
      const initial = p.electricityKwh;
      let energy = 0;
      for (let elapsed = 0; elapsed < 600; elapsed += step) {
        const previous = p[temperature];
        s.tick(step);
        energy += p.totalPowerKw * step / 3600;
        const capacity = name === "refrigeration" ? 720 * 3600 : name === "pcw" ? 4_000_000 : -2_500_000;
        near((p[temperature] - previous) * capacity, ((p.demandKw ?? p.thermalDemandKw) - p[output]) * step);
      }
      near(p.electricityKwh - initial, energy, 1e-8);
      return p;
    });
    near(results[0][temperature], results[1][temperature], 0.01);
    near(results[0][output], results[1][output], 3);
    near(results[0].electricityKwh, results[1].electricityKwh, 0.2);
  });
}

for (const openings of [[5, 100, 100, 100, 100], [1, 20, 100, 70, 100]]) {
  test("低温混水时限制支路制冷量并保持能量平衡 " + openings.join("/"), () => {
    const s = run("refrigeration");
    const units = devices(s).filter(d => d.deviceTypeCode === "WaterCooledChiller");
    for (const [i, d] of units.entries()) {
      if (i >= (openings[0] === 5 ? 1 : 3)) s.applyCommand(d.id, "stop");
      s.writeTag("chw-valve-0" + (i + 1) + ".positionCommand", openings[i]);
    }
    s.setScenario("DECREASE");
    const p = s.process;
    function check() {
      let mixed = 0;
      for (const d of units) {
        const outlet = value(s, d.id + ".chilledWaterSupplyTemperature");
        assert.ok(outlet >= 3.5, String(outlet));
        near(k * d.chilledFlow * (p.returnTemperatureC - outlet), d.coolingCapacityKw, 0.02);
        near(d.loadRate * d.ratedCoolingCapacityKw / 100, d.coolingCapacityKw);
        near(d.motorPowerKw, d.loaded ? Math.max(d.coolingCapacityKw, 144) / d.nominalCop : 0);
        mixed += d.chilledFlow * outlet;
      }
      near(mixed / p.chilledWaterFlowM3H, p.supplyTemperatureC);
      near(sum(s, "chiller-", "coolingCapacity"), p.supplyKw);
      near(value(s, "chiller-01.chilledWaterSupplyTemperature"), 3.5);
      assert.ok(units[0].coolingCapacityKw > 0);
    }
    check();
    const initial = p.supplyTemperatureC;
    s.tick(5);
    check();
    near((p.supplyTemperatureC - initial) * 720 * 3600, (p.demandKw - p.supplyKw) * 5);
    s.applyCommand("chw-valve-01", "open");
    s.tick(10);
    assert.ok(units[0].coolingCapacityKw > 100);
  });
}

for (const name of ["heat-pump", "pcw"]) {
  test(name + " 旧快照恢复首帧重算派生量，保留时间、电量及控制状态", () => {
    const original = run(name, 1);
    const saved = original.exportSnapshot();
    // Prior model stored unrestricted flows, rated-load output and stale aggregate meters.
    for (const d of saved.devices) {
      if (d.id.includes("-pump-")) d.flow = 300;
      if (d.loaded) {
        d.loadRate = 55;
        d.thermalOutputKw = 550;
      }
    }
    saved.process.thermalSupplyKw = 2200;
    saved.process.totalPowerKw = 999;
    const s = create(name);
    const restored = s.restoreSnapshot(saved);
    assert.equal(s.seconds, saved.seconds);
    assert.equal(s.process.electricityKwh, saved.process.electricityKwh);
    for (const d of saved.devices) {
      for (const key of ["state", "loaded", "lastCommand", "position", "frequencyHz"]) assert.equal(s.devices.get(d.id)[key], d[key]);
    }
    near(restored.process.totalPowerKw, sum(s, "", "motorPower"));
    near(restored.process.thermalSupplyKw, original.process.thermalSupplyKw);
    if (name === "heat-pump") {
      near(value(s, "heat-meter.thermalSupply"), sum(s, "heat-pump-", "thermalOutput"));
      near(k * s.process.loadFlowM3H * (s.process.loadSupplyTemperatureC - s.process.loadReturnTemperatureC), s.process.thermalSupplyKw);
    } else {
      near(sum(s, "pcw-pump-", "flowFeedback"), 12);
      near(value(s, "thermal-supply-meter.thermalSupply"), sum(s, "heat-exchanger-", "thermalSupply"));
    }
  });
}
