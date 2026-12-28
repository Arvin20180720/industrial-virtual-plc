import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createAirStationSimulator } from "../src/airStationSimulator.mjs";

for (const fixture of ["air-station-demo", "air-station-pc-demo"]) {
  const config = JSON.parse(readFileSync(new URL("../fixtures/" + fixture + ".sim.json", import.meta.url)));
  test(fixture + " commands between ticks remove only the affected air contribution once", () => {
    const sim = createAirStationSimulator(config);
    const a = sim.devices.get("ac-centrifugal-01");
    const b = sim.devices.get("ac-screw-fixed-06");
    for (const d of [a, b]) sim.applyCommand(d.id, "load");
    sim.tick();
    for (const command of ["unload", "unload", "stop"]) {
      sim.applyCommand(a.id, command);
      assert.equal(a.outletAirFlowM3Min, 0);
      assert.equal(sim.getState().process.supplyFlowM3Min, b.ratedFlowM3Min);
    }
    sim.applyCommand(b.id, "stop");
    assert.equal(sim.process.supplyFlowM3Min, 0);
  });

  test(fixture + " unloaded compressors use power but contribute no header flow", () => {
    const sim = createAirStationSimulator(config);
    const devices = config.devices.slice(0, 7).map(d => sim.devices.get(d.id));
    for (const d of devices) sim.applyCommand(d.id, "start");
    sim.updateCompressors(1);
    assert.equal(sim.process.supplyFlowM3Min, 0);
    for (const d of devices) {
      assert(d.motorPowerKw > 0);
      sim.applyCommand(d.id, "load");
    }
    sim.updateCompressors(1);
    assert(devices.every(d => d.outletAirFlowM3Min > 0));
    sim.process.pressureBar = 11;
    sim.updateCompressors(1);
    assert(devices.every(d => d.state === "running-unloaded" && d.motorPowerKw > 0 && d.outletAirFlowM3Min === 0));
    assert.equal(sim.process.supplyFlowM3Min, 0);
  });

  test(fixture + " fixed screw delivers rated flow only when loaded", () => {
    const sim = createAirStationSimulator(config);
    const d = sim.devices.get("ac-screw-fixed-06");
    for (const command of ["start", "load", "unload", "load", "stop"]) {
      sim.applyCommand(d.id, command);
      sim.updateCompressors(1);
      assert.equal(sim.process.supplyFlowM3Min, command === "load" ? d.ratedFlowM3Min : 0);
    }
  });

  test(fixture + " VFD uses reported frequency including saturation", () => {
    const sim = createAirStationSimulator(config);
    const d = sim.devices.get("ac-screw-vfd-07");
    sim.applyCommand(d.id, "load");
    sim.process.demandFlowM3Min = 0;
    for (const [load, hz, flow] of [[35, 33.2, 45.15], [50, 38, 51.68], [75, 46, 62.56], [87.5, 50, 68], [100, 50, 68]]) {
      sim.process.pressureBar = d.targetPressureBar - (load - 52) / 35;
      sim.updateCompressors(5);
      assert.equal(d.motorOutputFrequencyHz, hz);
      assert.equal(sim.process.supplyFlowM3Min, flow);
    }
    sim.applyCommand(d.id, "unload");
    sim.updateCompressors(1);
    assert(d.motorOutputFrequencyHz > 0);
    assert.equal(sim.process.supplyFlowM3Min, 0);
  });
}
