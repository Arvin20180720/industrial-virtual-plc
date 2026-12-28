import assert from "node:assert/strict";
import test from "node:test";
import { createAirStationSimulator } from "../src/airStationSimulator.mjs";

function station(pressureBar, supplyFlowM3Min, demandFlowM3Min, leak = 0, volume = 35.46375) {
  const sim = createAirStationSimulator({ runtime: {
    effectiveAirVolumeM3: volume, leakFlowM3Min: leak, pressureMaxDeltaBarPerSecond: 0.003,
  } });
  Object.assign(sim.process, { pressureBar, supplyFlowM3Min, demandFlowM3Min });
  return sim;
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
}

test("pressure responds to net flow, elapsed time and volume without the legacy cap", () => {
  for (const [volume, rise] of [[35.46375, 0.1], [70.9275, 0.05]]) {
    const sim = station(6, 310, 100, 0, volume);
    sim.updateAirHeader(1);
    close(sim.process.pressureBar, 6 + rise);
    sim.process.supplyFlowM3Min = 0;
    sim.process.demandFlowM3Min = 210;
    sim.updateAirHeader(2);
    close(sim.process.pressureBar, 6 - rise);
  }
});

test("small changes accumulate even below display resolution", () => {
  const sim = station(6, 10.021, 10);
  const before = sim.getState().process.airTotalAirActualCumulantM3;
  for (let i = 0; i < 600; i++) {
    sim.updateAirHeader(1);
    sim.updateAuxiliaryDevices(1);
  }
  close(sim.process.pressureBar, 6.006);
  assert.equal(sim.getState().process.airTotalAirActualCumulantM3, before + 100);
});

test("at minimum pressure leakage and delivery cannot exceed available air", () => {
  const sim = station(4.21, 2, 20, 8);
  sim.updateAirHeader(3);
  const p = sim.process;
  close(p.pressureBar, 4.2);
  close(p.actualLeakFlowM3Min, 8);
  close(p.airHeaderFlowM3Min, 1);
  close(p.unmetDemandFlowM3Min, 19);
  for (const supply of [2, 0]) {
    p.supplyFlowM3Min = supply;
    sim.updateAirHeader(1);
    close(p.actualLeakFlowM3Min, supply);
    close(p.airHeaderFlowM3Min, 0);
    close(p.unmetDemandFlowM3Min, 20);
  }
});

test("only excess above maximum storage is counted as overflow", () => {
  const sim = station(10.7, 200, 50, 10);
  sim.updateAirHeader(2);
  close(sim.process.pressureBar, 10.8);
  close(sim.process.overflowFlowM3Min, 35);
  sim.process.supplyFlowM3Min = 0;
  sim.updateAirHeader(1);
  close(sim.process.overflowFlowM3Min, 0);
  close(sim.process.pressureBar, 10.8 - 60 / 2100);
});

test("legacy volume is read only when no explicit volume exists", () => {
  const runtime = { airVesselFactor: 4200 };
  close(createAirStationSimulator({ runtime }).effectiveAirVolumeM3, 70.9275);
  runtime.effectiveAirVolumeM3 = 30;
  close(createAirStationSimulator({ runtime }).effectiveAirVolumeM3, 30);
  for (const invalid of [0, -1, NaN, Infinity]) {
    runtime.effectiveAirVolumeM3 = invalid;
    assert.throws(() => createAirStationSimulator({ runtime }), /effectiveAirVolumeM3/);
  }
});
