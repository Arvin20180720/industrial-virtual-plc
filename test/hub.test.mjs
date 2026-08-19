import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { hubMaintenancePage } from "../src/hubMaintenancePage.mjs";
import { startVirtualPlcHub } from "../src/projectHub.mjs";
import { exchange, modbusReadRequest } from "./modbusClient.mjs";

const fixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));

test("HUB-AT-001 loads the eight declared projects with unique Modbus endpoints", async () => {
  const registry = JSON.parse(await readFile(new URL("../projects.json", import.meta.url), "utf8"));
  assert.equal(registry.projects.length, 8);
  assert.equal(new Set(registry.projects.map((project) => project.id)).size, 8);
  assert.equal(new Set(registry.projects.map((project) => project.modbus.port)).size, 8);
  assert.deepEqual(registry.projects.map((project) => project.modbus.port), [15020, 15021, 15022, 15023, 15024, 15025, 15026, 15027]);
  assert.equal(registry.service.modbusPublicHost, undefined);
  assert.ok(registry.projects.every((project) => project.modbus.bindHost === "0.0.0.0"));
});

test("HUB-AT-002 serves two isolated projects through one HTTP endpoint", async (context) => {
  const hub = await startVirtualPlcHub({
    port: 0,
    registry: registryForTests(),
  });
  context.after(() => hub.close());

  const projects = await json(hub.rest.url, "/api/projects");
  assert.equal(projects.projects.length, 2);
  assert.deepEqual(projects.projects.map((project) => project.id), ["test-air", "test-refrigeration"]);

  const airBefore = await json(hub.rest.url, "/api/state?projectId=test-air");
  const refrigerationBefore = await json(hub.rest.url, "/api/state?projectId=test-refrigeration");
  assert.equal(airBefore.domain, "compressed-air");
  assert.equal(refrigerationBefore.domain, "refrigeration");

  await post(hub.rest.url, "/api/scenario?projectId=test-refrigeration", { scenarioId: "BAD" });
  const airAfter = await json(hub.rest.url, "/api/projects/test-air/state");
  const refrigerationAfter = await json(hub.rest.url, "/api/projects/test-refrigeration/state");
  assert.notEqual(airAfter.process.quality, "BAD");
  assert.equal(refrigerationAfter.process.quality, "BAD");
});

test("HUB-AT-002A ignores a stale service address and publishes the current LAN address", async (context) => {
  const registry = registryForTests();
  registry.service.modbusPublicHost = "192.0.2.10";
  for (const project of registry.projects) delete project.modbus.publicHost;
  const hub = await startVirtualPlcHub({
    port: 0,
    registry,
    networkAccess: () => ({
      preferredAddress: "192.0.2.20",
      addresses: [{ interface: "en0", address: "192.0.2.20" }],
    }),
  });
  context.after(() => hub.close());

  assert.deepEqual(hub.listProjects().map((project) => project.modbus.host), ["192.0.2.20", "192.0.2.20"]);
});

test("HUB-AT-003 rejects duplicate project identities and fixed endpoints", async () => {
  const duplicateId = registryForTests();
  duplicateId.projects[1].id = duplicateId.projects[0].id;
  await assert.rejects(
    startVirtualPlcHub({ port: 0, registry: duplicateId }),
    (error) => error.code === "VPLC_PROJECT_DUPLICATE",
  );

  const duplicateEndpoint = registryForTests();
  duplicateEndpoint.projects[0].modbus.port = 16020;
  duplicateEndpoint.projects[1].modbus.port = 16020;
  await assert.rejects(
    startVirtualPlcHub({ port: 0, registry: duplicateEndpoint }),
    (error) => error.code === "VPLC_ENDPOINT_DUPLICATE",
  );
});

test("HUB-AT-004 accepts fragmented Modbus TCP requests", async (context) => {
  const hub = await startVirtualPlcHub({
    port: 0,
    registry: registryForTests({ projectCount: 1 }),
  });
  context.after(() => hub.close());
  const project = hub.listProjects()[0];
  const table = await json(hub.rest.url, "/api/point-table?projectId=test-air");
  const point = table.rows.find((row) => row.parameterCode === "airPressure");
  const request = modbusReadRequest({
    unitId: point.unitId,
    address: point.address,
    quantity: point.length,
  });
  const response = await exchange({
    port: project.modbus.port,
    chunks: [request.subarray(0, 5), request.subarray(5, 9), request.subarray(9)],
  });
  assert.equal(response.readUInt8(7), 3);
});

test("HUB-AT-005 scopes relative maintenance API requests and links to the selected project", () => {
  const page = hubMaintenancePage("test-air");

  assert.match(page, /new URL\(raw, window\.location\.href\)/);
  assert.match(page, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(page, /document\.querySelectorAll\("a\[href\]"\)/);
  assert.match(page, /url\.searchParams\.set\("projectId", projectId\)/);
});

test("HUB-AT-006 shows project-neutral maintenance metrics", () => {
  const page = hubMaintenancePage("test-air");

  assert.match(page, /当前项目设备/);
  assert.match(page, /当前项目点位/);
  assert.match(page, /id="simulationStatus"/);
  assert.match(page, /id="simulationStep"/);
  assert.match(page, /id="modbusPortMetric"/);
  assert.match(page, /id="modbusStatus"/);
  assert.doesNotMatch(page, /母管压力|总流量|运行空压机|加载空压机/);
});

function registryForTests({ projectCount = 2 } = {}) {
  return {
    schemaVersion: "1.0.0",
    service: { host: "127.0.0.1", port: 0, tickIntervalMs: 10 },
    projects: [
      {
        id: "test-air",
        name: "Test Air",
        owner: "test",
        configPath: fixture("air-station-demo.sim.json"),
        autoTickSeconds: 0,
        modbus: { bindHost: "127.0.0.1", publicHost: "127.0.0.1", port: 0 },
      },
      {
        id: "test-refrigeration",
        name: "Test Refrigeration",
        owner: "test",
        configPath: fixture("refrigeration-station.sim.json"),
        autoTickSeconds: 0,
        modbus: { bindHost: "127.0.0.1", publicHost: "127.0.0.1", port: 0 },
      },
    ].slice(0, projectCount),
  };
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
