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
  assert.equal(state.summary.deviceCount, 39);
  assert.equal(state.summary.tagCount, 824);
  assert.deepEqual(state.lines.map((line) => line.processType), ["semi_dry", "dry", "dry"]);
});

test("PURIFICATION-VPLC-R1-AT-002 exports one stable non-overlapping Modbus point source", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const table = simulator.getPointTable();
  assert.equal(table.length, 824);
  assert.equal(table.filter((row) => row.remark.includes("六算法工程案例信号")).length, 68);
  assert.equal(table.filter((row) => !row.remark.includes("六算法工程案例信号")).length, 756);
  assert.deepEqual([...new Set(table.map((row) => row.unitId))], [1]);
  assert.ok(table.every((row) => row.protocol === "ModbusTCP" && row.host === "127.0.0.1" && row.port === 15022));
  assert.ok(table.some((row) => row.parameterCode === "outletHf" && row.unit === "mg/Nm3"));
  assert.ok(table.some((row) => row.parameterCode === "outletSo2" && row.unit === "mg/Nm3"));
  assert.ok(table.some((row) => row.parameterCode === "differentialPressure" && row.unit === "Pa"));
  assert.ok(table.some((row) => row.parameterCode === "feedRateSetpoint" && row.readWrite === "rw"));
  assert.ok(table.some((row) => row.parameterCode === "qualifiedAluminumOutputTotal" && row.semanticSource === "mes" && row.unit === "t"));
  assert.ok(table.some((row) => row.parameterCode === "freshAluminaSiloEffectiveHeight" && row.semanticSource === "config" && row.unit === "m"));
  assert.ok(table.some((row) => row.parameterCode === "freshAluminaLevelMeters"
    && row.semanticSource === "edge_derived"
    && row.formulaVersion === "baotou-silo-level-v1"));
  assert.ok(table.some((row) => row.parameterCode === "desulTowerAirTotal" && row.semanticSource === "meter" && row.unit === "Nm3"));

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
  assert.equal(pointTable.length, 824);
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

test("PURIFICATION-VPLC-R3-AT-001 exposes the functional raw-data contract on every purification line", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const table = simulator.getPointTable();
  const requiredDeviceTypes = [
    "PotlineCollectionTelemetry",
    "PurificationMeteringPanel",
    "PneumaticTransportSystem",
    "PurificationUtilitySystem",
  ];
  for (const deviceTypeCode of requiredDeviceTypes) {
    assert.equal(
      new Set(table.filter((row) => row.deviceTypeCode === deviceTypeCode).map((row) => row.deviceId)).size,
      3,
      `${deviceTypeCode} must exist once per purification line`,
    );
  }
  const requiredCodes = [
    "fanSpeed",
    "fanRunStatus",
    "fanControlModeStatus",
    "fanDamperFeedback",
    "fanMotorCurrentA",
    "fanMotorEnergy",
    "fanInterlockReason",
    "fanFrequencyFeedback",
    "fanFrequencySetpoint",
    "feedTotal",
    "filterInletStaticPressure",
    "filterOutletStaticPressure",
    "pulseEventSequence",
    "airPressureBeforePulse",
    "airPressureAfterPulseRaw",
    "pulseEventTimestamp",
    "pulseAirFlow",
    "ashDischargeTotal",
    "cemsTemperature",
    "cemsPressure",
    "cemsMoisture",
    "potBranch01ActualFlow",
    "potBranch01ValveFeedback",
    "capturedFlueGasFlow",
    "collectionMainDuctPressure",
    "collectionActualFlow",
    "flueGasActualFlow",
    "flueGasMoisture",
    "reactorInletStaticPressure",
    "reactorOutletStaticPressure",
    "towerInletPressure",
    "towerOutletPressure",
    "sprayWaterTotal",
    "tailAshTotal",
    "transportMaterialTotal",
    "transportAirTotal",
    "airCompressorEnergy",
    "utilityAirTotal",
    "circulationWaterTotal",
    "qualifiedAluminumOutputRate",
    "qualifiedAluminumOutputTotal",
    "freshAluminaSiloEffectiveHeight",
    "loadedAluminaSiloEffectiveHeight",
    "freshAluminaLevelMeters",
    "loadedAluminaLevelMeters",
    "hfFilterAirTotal",
    "desulFilterAirTotal",
    "desulTowerAirTotal",
  ];
  for (const lineNumber of ["01", "02", "03"]) {
    const rows = table.filter((row) => row.deviceId.startsWith(`purification-line-${lineNumber}-`));
    const codes = new Set(rows.map((row) => row.parameterCode));
    for (const code of requiredCodes) assert.ok(codes.has(code), `${lineNumber} missing ${code}`);
  }
  assert.ok(table.every((row) => row.transportSource === "modbus"));
});

test("PURIFICATION-VPLC-R3-AT-002 labels PLC, CEMS, meter, LIMS, config and derived semantics without fake fallback", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const table = simulator.getPointTable();
  const byCode = (code) => table.find((row) => row.parameterCode === code);
  assert.equal(byCode("potBranch01ActualFlow").semanticSource, "plc");
  assert.equal(byCode("outletHf").semanticSource, "plc");
  assert.ok(table.some((row) => row.parameterCode === "outletHf" && row.semanticSource === "cems"));
  assert.equal(byCode("hfLowVoltageEnergy").semanticSource, "meter");
  assert.equal(byCode("laboratory_fluoride_rate").semanticSource, "lims");
  assert.equal(byCode("fan_curve_status").semanticSource, "config");
  assert.equal(byCode("fan_efficiency").semanticSource, "edge_derived");
  assert.equal(byCode("fan_efficiency").formulaVersion, "baotou-functional-derived-v1");
  assert.deepEqual(byCode("fan_efficiency").sourceRoles, ["system_total_flow", "fan_total_pressure", "motor_power"]);
  assert.equal(byCode("qualifiedAluminumOutputTotal").semanticSource, "mes");
  assert.equal(byCode("freshAluminaSiloEffectiveHeight").semanticSource, "config");
  assert.equal(byCode("freshAluminaLevelMeters").semanticSource, "edge_derived");
  assert.equal(byCode("freshAluminaLevelMeters").formulaVersion, "baotou-silo-level-v1");
});

test("PURIFICATION-VPLC-R3-AT-003 advances cumulative meters and preserves writable actuator feedback", async () => {
  const simulator = createStationSimulator(await loadConfig());
  const cumulativeCodes = [
    "fanMotorEnergy",
    "feedTotal",
    "sprayWaterTotal",
    "tailAshTotal",
    "transportMaterialTotal",
    "utilityAirTotal",
    "airCompressorEnergy",
    "circulationWaterTotal",
    "qualifiedAluminumOutputTotal",
    "hfFilterAirTotal",
    "desulFilterAirTotal",
  ];
  const before = new Map(cumulativeCodes.map((code) => {
    const tag = simulator.getTags({ parameterCode: code })[0];
    return [tag.id, Number(tag.value)];
  }));
  simulator.tick(600);
  for (const [id, value] of before) assert.ok(Number(simulator.getTag(id).value) > value, `${id} must increase`);
  const towerAir = simulator.getTags({
    deviceId: "purification-line-01-processMetering",
    parameterCode: "desulTowerAirTotal",
  })[0];
  assert.ok(Number(towerAir.value) > 0, "semi-dry line tower air total must increase");
  const dryTowerAir = simulator.getTags({
    deviceId: "purification-line-02-processMetering",
    parameterCode: "desulTowerAirTotal",
  })[0];
  assert.equal(Number(dryTowerAir.value), 0, "dry line must not invent tower air consumption");

  const damperSetpoint = simulator.getTags({
    deviceId: "purification-line-01-fan",
    parameterCode: "fanDamperSetpoint",
  })[0];
  simulator.writeTag(damperSetpoint.id, 71);
  simulator.tick(30);
  assert.equal(Number(simulator.getTag(damperSetpoint.id).value), 71);
  const damperFeedback = simulator.getTags({
    deviceId: "purification-line-01-fan",
    parameterCode: "fanDamperFeedback",
  })[0];
  assert.ok(Math.abs(Number(damperFeedback.value) - 71) < 0.1);
});

test("PURIFICATION-VPLC-R3-AT-004 drives raw evidence for bag leak and data-quality scenarios", async () => {
  const simulator = createStationSimulator(await loadConfig());
  simulator.setScenario("BAG_LEAK");
  simulator.tick(120);
  const inlet = simulator.getTags({
    deviceId: "purification-line-02-bagFilter",
    parameterCode: "filterInletStaticPressure",
  })[0];
  const outlet = simulator.getTags({
    deviceId: "purification-line-02-bagFilter",
    parameterCode: "filterOutletStaticPressure",
  })[0];
  assert.ok(Math.abs(Number(outlet.value) - Number(inlet.value)) < 900);
  assert.equal(simulator.getTags({
    deviceId: "purification-line-02-bagFilter",
    parameterCode: "bagLeakStatus",
  })[0].value, 1);

  simulator.setScenario("CEMS_BAD");
  const cemsQuality = simulator.getTags({ parameterCode: "cemsMoisture" })
    .filter((tag) => tag.deviceTypeCode === "CemsAnalyzer");
  assert.ok(cemsQuality.every((tag) => tag.quality === "Bad"));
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
