import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { startVirtualPlc } from "../server.mjs";
import { createStationSimulator } from "../src/simulatorFactory.mjs";
import { createAirStationSimulator } from "@industrial-virtual-plc/core/air";
import { createHttpServer } from "@industrial-virtual-plc/core/http-server";
import { handleModbusRequest } from "@industrial-virtual-plc/core/modbus-codec";
import { pointTableToPcImportRows } from "@industrial-virtual-plc/core/tag-registry";
import { readHoldingRegisters } from "./modbusClient.mjs";

test("VPLC-CONV-AT-EXPORTS exposes the supported consumer regression surface", () => {
  assert.equal(typeof createAirStationSimulator, "function");
  assert.equal(typeof createHttpServer, "function");
  assert.equal(typeof handleModbusRequest, "function");
  assert.equal(typeof pointTableToPcImportRows, "function");
});

test("VPLC-CONV-AT-001 records the standalone repository as the source owner without touching the installed deployment", async () => {
  const manifest = JSON.parse(await readFile(new URL("../migration-source-manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.sourceOwnershipAfterMigration, "industrial-virtual-plc");
  assert.equal(manifest.source, "process-control-automation-platform/packages/virtual-plc");
  assert.equal(manifest.installedDeploymentRemainsUntouched, true);
  assert.equal(manifest.sealedCompressedAirRepositoryUsed, false);
  assert.equal(Object.keys(manifest.files).length, 11);
  assert.equal(manifest.files["src/airStationSimulator.mjs"], "a769522071127ac5dc0047ffd13878ef31e4152b9888c67fcf1aba59d4199dff");
});

test("VPLC-CONV-AT-002 preserves the realistic compressed-air model and installed REST contract", async (context) => {
  const application = await startVirtualPlc({ restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
  context.after(() => application.close());

  const [health, runtime, state, pointTable] = await Promise.all([
    json(application.rest.url, "/health"),
    json(application.rest.url, "/api/runtime"),
    json(application.rest.url, "/api/state"),
    json(application.rest.url, "/api/point-table"),
  ]);
  assert.equal(health.ok, true);
  assert.equal(state.domain, "compressed-air");
  assert.equal(state.station.id, "virtual-air-station-demo-001");
  assert.equal(state.summary.deviceCount, 48);
  assert.equal(state.summary.tagCount, 389);
  assert.equal(runtime.service.restPort, application.rest.port);
  assert.equal(runtime.service.modbus.port, application.modbus.port);
  assert.equal(pointTable.rows.length, 389);
  assert.ok(pointTable.rows.every((row) => row.port === application.modbus.port));
});

test("VPLC-CONV-AT-003 serves compressed-air values through the preserved Modbus TCP path", async (context) => {
  const application = await startVirtualPlc({ restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
  context.after(() => application.close());
  const table = (await json(application.rest.url, "/api/point-table")).rows;
  const pressure = table.find((row) => row.parameterCode === "airPressure");
  assert.ok(pressure);
  const result = await pollPoint(application, pressure);
  assert.equal(result.functionCode, 3);
  assert.equal(result.unitId, pressure.unitId);
  assert.equal(result.registers.length, pressure.length);
});

test("VPLC-CONV-AT-003A exposes compressed-air quality and capability evidence through real Modbus TCP", async (context) => {
  const application = await startVirtualPlc({
    configPath: "./fixtures/air-station-pc-demo.sim.json",
    restPort: 0,
    modbusPort: 0,
    autoTickSeconds: 0,
  });
  context.after(() => application.close());

  const table = (await json(application.rest.url, "/api/point-table")).rows;
  assert.equal(table.length, 391);
  const quality = table.find((row) => row.parameterCode === "dataQuality");
  const availability = table.find((row) => row.parameterCode === "capabilityAvailability");
  assert.deepEqual(
    [quality, availability].map((row) => ({
      address: row?.address,
      dataType: row?.dataType,
      readWrite: row?.readWrite,
      length: row?.length,
    })),
    [
      { address: 4801, dataType: "u16", readWrite: "r", length: 1 },
      { address: 4901, dataType: "u16", readWrite: "r", length: 1 },
    ],
  );
  assertPointRangesDoNotOverlap(table);
  assert.deepEqual((await pollPoint(application, quality)).registers, [1]);
  assert.deepEqual((await pollPoint(application, availability)).registers, [1]);

  const scenarioEvidence = [
    ["BAD", 0, 1],
    ["UNAVAILABLE", 1, 0],
    ["INCREASE", 1, 1],
    ["DECREASE", 1, 1],
    ["HOLD", 1, 1],
  ];
  for (const [scenarioId, expectedQuality, expectedAvailability] of scenarioEvidence) {
    await post(application.rest.url, "/api/scenario", { scenarioId });
    await post(application.rest.url, "/api/tick", { seconds: 1 });
    assert.deepEqual((await pollPoint(application, quality)).registers, [expectedQuality]);
    assert.deepEqual((await pollPoint(application, availability)).registers, [expectedAvailability]);
  }
});

test("VPLC-CONV-AT-004 loads refrigeration as a configuration identity on the same service and protocol implementation", async (context) => {
  const application = await startVirtualPlc({
    configPath: "./fixtures/refrigeration-station.sim.json",
    restPort: 0,
    modbusPort: 0,
    autoTickSeconds: 0,
  });
  context.after(() => application.close());
  const before = await json(application.rest.url, "/api/state");
  assert.equal(before.domain, "refrigeration");
  assert.equal(before.station.id, "virtual-refrigeration-station-demo-001");
  assert.equal(before.summary.chillerCount, 5);
  await post(application.rest.url, "/api/scenario", { scenarioId: "INCREASE" });
  for (let index = 1; index <= 5; index += 1) {
    await post(application.rest.url, `/api/device/chiller-${String(index).padStart(2, "0")}/command`, { command: "load" });
  }
  const after = (await post(application.rest.url, "/api/tick", { seconds: 120 })).state;
  assert.equal(after.summary.loadedChillers, 5);
  assert.ok(after.process.supplyKw > after.process.demandKw);
  assert.ok(after.process.supplyTemperatureC < 8);
  const table = (await json(application.rest.url, "/api/point-table")).rows;
  assert.ok(table.some((row) => row.parameterCode === "chilledWaterSupplyTemperature"));
  assert.ok(table.some((row) => row.parameterCode === "coolingDemand"));
  assert.ok(table.some((row) => row.parameterCode === "coolingSupply"));
});

test("VPLC-CONV-AT-005 exposes BAD and unavailable evidence without creating another product path", async (context) => {
  const application = await startVirtualPlc({
    configPath: "./fixtures/refrigeration-station.sim.json",
    restPort: 0,
    modbusPort: 0,
    autoTickSeconds: 0,
  });
  context.after(() => application.close());
  const bad = (await post(application.rest.url, "/api/scenario", { scenarioId: "BAD" })).state;
  assert.equal(bad.process.quality, "BAD");
  const unavailable = (await post(application.rest.url, "/api/scenario", { scenarioId: "UNAVAILABLE" })).state;
  assert.equal(unavailable.process.capabilityAvailability, "UNAVAILABLE");
  assert.equal(application.config.protocols.modbusTcp.interfaceCode, "VPLC-MODBUS-TCP-15024");
});

test("VPLC-CONV-AT-006 keeps all five domain identities on the same five product-level scenario classes", async () => {
  const configurations = [
    { domain: "compressed-air", configPath: "./fixtures/air-station-demo.sim.json", processKey: "pressureBar" },
    { domain: "refrigeration", configPath: "./fixtures/refrigeration-station.sim.json", processKey: "supplyTemperatureC" },
    { domain: "ventilation", configPath: "./fixtures/ventilation-station.sim.json", processKey: "demand" },
    { domain: "circulating-water", configPath: "./fixtures/pcw-station.sim.json", processKey: "demand" },
    { domain: "heat-pump", configPath: "./fixtures/heat-pump-station.sim.json", processKey: "demand" },
  ];
  for (const configuration of configurations) {
    const application = await startVirtualPlc({ configPath: configuration.configPath, restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
    try {
      const results = new Map();
      for (const scenarioId of ["INCREASE", "DECREASE", "HOLD", "BAD", "UNAVAILABLE"]) {
        results.set(scenarioId, (await post(application.rest.url, "/api/scenario", { scenarioId })).state);
      }
      assert.equal(results.get("INCREASE").domain, configuration.domain);
      assert.ok(results.get("INCREASE").process[configuration.processKey] !== results.get("DECREASE").process[configuration.processKey]);
      assert.equal(results.get("HOLD").process.quality, "GOOD");
      assert.equal(results.get("BAD").process.quality, "BAD");
      assert.equal(results.get("UNAVAILABLE").process.capabilityAvailability, "UNAVAILABLE");
    } finally {
      await application.close();
    }
  }
});

test("VPLC-CONV-AT-007 rejects unsupported domain branches in the shared product core", () => {
  assert.throws(
    () => createStationSimulator({ domain: "steam" }),
    (error) => error.code === "VPLC_DOMAIN_UNSUPPORTED",
  );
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

function assertPointRangesDoNotOverlap(rows) {
  const ordered = [...rows].sort((left, right) => left.unitId - right.unitId || left.address - right.address);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous.unitId !== current.unitId) continue;
    assert.ok(
      previous.address + previous.length <= current.address,
      `${previous.deviceId}.${previous.parameterCode} overlaps ${current.deviceId}.${current.parameterCode}`,
    );
  }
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
