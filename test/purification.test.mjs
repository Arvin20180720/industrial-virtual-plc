import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { startVirtualPlc } from "../server.mjs";
import { createStationSimulator } from "../src/simulatorFactory.mjs";
import { readHoldingRegisters } from "./modbusClient.mjs";

const loadConfig = async () =>
  JSON.parse(await readFile(new URL("../fixtures/purification-station.sim.json", import.meta.url), "utf8"));

test("PURIFICATION-VPLC-R1-AT-001 loads three purification lines through the canonical factory", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const state = simulator.getState();
  assert.equal(state.domain, "purification");
  assert.equal(state.station.id, "virtual-purification-station-baotou-001");
  assert.equal(state.summary.lineCount, 3);
  assert.equal(state.summary.deviceCount, 27);
  assert.equal(state.summary.tagCount, 311);
  assert.deepEqual(state.lines.map((line) => line.processType), ["dry", "semi_dry", "combined"]);
});

test("PURIFICATION-VPLC-R1-AT-002 exports one stable non-overlapping Modbus point source", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const table = simulator.getPointTable();
  assert.equal(table.length, 311);
  assert.equal(table.filter((row) => row.remark.includes("六算法工程案例信号")).length, 68);
  assert.equal(table.filter((row) => !row.remark.includes("六算法工程案例信号")).length, 243);
  assert.deepEqual([...new Set(table.map((row) => row.unitId))], [1]);
  assert.ok(table.every((row) => row.protocol === "ModbusTCP" && row.host === "127.0.0.1" && row.port === 15022));
  assert.ok(table.some((row) => row.parameterCode === "outletHf" && row.unit === "mg/Nm3"));
  assert.ok(table.some((row) => row.parameterCode === "outletSo2" && row.unit === "mg/Nm3"));
  assert.ok(table.some((row) => row.parameterCode === "differentialPressure" && row.unit === "Pa"));
  assert.ok(table.some((row) => row.parameterCode === "feedRateSetpoint" && row.readWrite === "rw"));

  const occupied = new Set();
  for (const row of table) {
    for (let address = row.address; address < row.address + row.length; address += 1) {
      const key = `${row.unitId}:${address}`;
      assert.equal(occupied.has(key), false, `register overlap at ${key}`);
      occupied.add(key);
    }
  }
});

test("PURIFICATION-VPLC-R1-AT-003 produces deterministic load, start-stop and bounded process responses", async () => {
  const simulator = createStationSimulator(await loadConfig());
  simulator.setScenario("HOLD");
  const baseline = simulator.tick(120);
  simulator.setScenario("INCREASE");
  const increased = simulator.tick(120);
  assert.ok(increased.lines.every((line, index) =>
    line.process.gasDemandM3H > baseline.lines[index].process.gasDemandM3H));
  assert.ok(increased.lines.every((line) => line.process.outletHfMgNm3 >= 0 && line.process.outletHfMgNm3 < line.process.inletHfMgNm3));
  assert.ok(increased.lines.every((line) => line.process.outletSo2MgNm3 >= 0 && line.process.outletSo2MgNm3 < line.process.inletSo2MgNm3));
  assert.ok(increased.lines.every((line) => line.process.totalPowerKw > 0));

  const stopped = simulator.setScenario("SHUTDOWN");
  assert.ok(stopped.lines.every((line) => line.process.gasFlowM3H === 0));
  const started = simulator.setScenario("STARTUP");
  assert.ok(started.lines.every((line) => line.process.gasFlowM3H > 0));
});

test("PURIFICATION-VPLC-R1-AT-004 exposes resettable fan, bag, quality and capability failures", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const fanFault = simulator.setScenario("FAN_FAULT");
  assert.equal(fanFault.lines[0].devices.fan.fault, true);
  assert.equal(fanFault.lines[0].process.gasFlowM3H, 0);
  assert.ok(fanFault.lines[0].process.outletHfMgNm3 > fanFault.lines[1].process.outletHfMgNm3);

  const bagLeak = simulator.setScenario("BAG_LEAK");
  assert.equal(bagLeak.lines[1].devices.bagFilter.fault, false);
  assert.ok(bagLeak.lines[1].process.outletDustMgNm3 > 20);
  assert.ok(bagLeak.lines[1].process.bagDifferentialPressurePa < 900);

  simulator.setScenario("CEMS_BAD");
  const cemsTags = simulator.getTags({ parameterCode: "outletHf" })
    .filter((tag) => tag.deviceTypeCode === "CemsAnalyzer");
  assert.equal(cemsTags.length, 3);
  assert.ok(cemsTags.every((tag) => tag.quality === "Bad"));

  const unavailable = simulator.setScenario("UNAVAILABLE");
  assert.equal(unavailable.process.capabilityAvailability, "UNAVAILABLE");
  assert.ok(unavailable.lines.every((line) => line.capabilityAvailability === "UNAVAILABLE"));

  const reset = simulator.setScenario("normal");
  assert.equal(reset.summary.faultedEquipment, 0);
  assert.ok(reset.lines.every((line) => line.quality === "GOOD"));
});

test("PURIFICATION-VPLC-R1-AT-005 keeps simulation commands on the existing device and tag contract", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const fanId = "purification-line-01-fan";
  simulator.applyCommand(fanId, "stop");
  assert.equal(simulator.getState().lines[0].devices.fan.state, "stopped");
  simulator.applyCommand(fanId, "start");
  assert.equal(simulator.getState().lines[0].devices.fan.state, "running");

  const setpoint = simulator.getTags({ deviceId: "purification-line-01-alumina", parameterCode: "feedRateSetpoint" })[0];
  assert.equal(setpoint.readWrite, "rw");
  simulator.writeTag(setpoint.id, 19000);
  simulator.tick(120);
  assert.equal(simulator.getTag(setpoint.id).value, 19000);
});

test("PURIFICATION-VPLC-R1-AT-006 serves the exported purification value through real Modbus TCP", async (context) => {
  const application = await startVirtualPlc({
    configPath: "./fixtures/purification-station.sim.json",
    restPort: 0,
    modbusPort: 0,
    autoTickSeconds: 0,
  });
  context.after(() => application.close());
  const state = await json(application.rest.url, "/api/state");
  const pointTable = (await json(application.rest.url, "/api/point-table")).rows;
  assert.equal(state.summary.lineCount, 3);
  assert.equal(pointTable.length, 311);
  const outletHf = pointTable.find((row) =>
    row.deviceId === "purification-line-01-process" && row.parameterCode === "outletHf");
  assert.ok(outletHf);
  const result = await pollPoint(application, outletHf);
  assert.equal(result.functionCode, 3);
  assert.equal(result.unitId, outletHf.unitId);
  assert.equal(result.registers.length, outletHf.length);

  const stopped = await post(application.rest.url, "/api/modbus/stop", {});
  assert.equal(stopped.service.modbus.running, false);
  const restarted = await post(application.rest.url, "/api/modbus/start", {});
  assert.equal(restarted.service.modbus.running, true);
});

test("PURIFICATION-VPLC-R2-AT-001 exports all six-algorithm contract roles with exact units", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const table = simulator.getPointTable();
  const algorithmRows = table.filter((row) => row.remark.includes("六算法工程案例信号"));
  const roleUnits = new Map(algorithmRows.map((row) => [row.parameterCode, row.unit]));
  assert.equal(roleUnits.size, 68);
  assert.deepEqual(
    [...new Set(algorithmRows.map((row) => row.deviceId.split("-").slice(0, 3).join("-")))],
    ["purification-line-03"],
  );
  for (const [role, unit] of Object.entries({
    pot_series_current: "kA",
    laboratory_fluoride_rate: "%",
    desulfurization_outlet_so2: "mg/m3",
    system_total_flow: "m3/h",
    fan_curve_status: "state",
    pulse_pressure_recovery_rate: "%",
  })) {
    assert.equal(roleUnits.get(role), unit, `${role} must use ${unit}`);
  }
  const state = simulator.tick(120);
  assert.ok(state.lines[2].process.gasFlowM3H > 0);
  for (const role of roleUnits.keys()) {
    const tag = simulator.getTags({ parameterCode: role })[0];
    assert.ok(tag, `${role} must be registered`);
    assert.ok(Number.isFinite(Number(tag.value)), `${role} must have a deterministic numeric value`);
  }
});

async function pollPoint(application, row) {
  return readHoldingRegisters({
    host: "127.0.0.1",
    port: application.modbus.port,
    unitId: row.unitId,
    address: row.address,
    quantity: row.length,
  });
}

async function json(baseUrl, path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.status, 200);
  return response.json();
}

async function post(baseUrl, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}
