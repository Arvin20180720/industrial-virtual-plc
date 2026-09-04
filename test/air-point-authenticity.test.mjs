import assert from "node:assert/strict";
import test from "node:test";

import { startVirtualPlc } from "../server.mjs";
import { encodeRegisters } from "../src/utils.mjs";
import { exchange, readHoldingRegisters } from "./modbusClient.mjs";

const STATIONS = [
  { configPath: "./fixtures/air-station-demo.sim.json", count: 300, multiWritable: 34, pressure: [36, 1], waterFlow: [47, 1] },
  { configPath: "./fixtures/air-station-secondary.sim.json", count: 382, multiWritable: 44, pressure: [46, 1], waterFlow: [57, 1] },
  { configPath: "./fixtures/air-station-pc-demo.sim.json", count: 300, multiWritable: 34, pressure: [1, 3501], waterFlow: [1, 4601] },
];

const FORBIDDEN_CODES = new Set([
  "currentLoadRate",
  "outletAirFlow",
  "dataQuality",
  "capabilityAvailability",
  "maintainStatus",
]);

test("AIR-PLC-AT-001 exposes only sourced compressor-station points without moving surviving addresses", async () => {
  for (const station of STATIONS) {
    const application = await startVirtualPlc({ ...station, restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
    try {
      const rows = (await json(application.rest.url, "/api/point-table")).rows;
      const state = await json(application.rest.url, "/api/state");
      assert.equal(rows.length, station.count, station.configPath);
      assert.equal(rows.some((row) => FORBIDDEN_CODES.has(row.parameterCode)), false, station.configPath);
      assert.equal(rows.some((row) => row.parameterCode === "motorPower" && !isCompressor(row)), false, station.configPath);
      assert.equal(rows.some((row) => row.parameterCode === "coolingWaterFlow" && row.modelVariant !== "cooling-water-flow"), false, station.configPath);
      assert.equal(rows.some((row) => row.parameterCode === "motorOutputFrequency" && isCompressor(row) && row.modelVariant !== "screw-vfd"), false, station.configPath);
      const pressure = rows.find((row) => row.modelVariant === "air-pressure-main" && row.parameterCode === "airPressure");
      const waterFlow = rows.find((row) => row.modelVariant === "cooling-water-flow" && row.parameterCode === "coolingWaterFlow");
      assert.deepEqual([pressure?.unitId, pressure?.address], station.pressure);
      assert.deepEqual([waterFlow?.unitId, waterFlow?.address], station.waterFlow);
      assert.equal(state.devices.some((device) => ["QualityIndicator", "AvailabilityIndicator"].includes(device.deviceTypeCode)), false);
      assertNoOverlaps(rows);
    } finally {
      await application.close();
    }
  }
});

test("AIR-PLC-AT-002 uses FC16 for every writable multi-register point in full and PC tables", async () => {
  for (const station of STATIONS) {
    const application = await startVirtualPlc({ ...station, restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
    try {
      const full = (await json(application.rest.url, "/api/point-table")).rows;
      const pc = (await json(application.rest.url, "/api/point-table.pc")).rows;
      const pcCsv = await text(application.rest.url, "/api/point-table.pc.csv");
      const writable = full.filter((row) => row.readWrite.includes("w") && row.length > 1);
      assert.equal(writable.length, station.multiWritable, station.configPath);
      assert.ok(writable.every((row) => row.functionCodeWrite === "16"), station.configPath);
      assert.ok(pc.filter((row) => row.读写.includes("写") && row.长度 > 1).every((row) => row.功能码 === "16"), station.configPath);
      assert.doesNotMatch(pcCsv, /仿真/, station.configPath);

      const target = writable.find((row) => row.parameterCode === "targetPressure") || writable[0];
      const value = 6.25;
      const response = await exchange({
        port: application.modbus.port,
        chunks: [writeMultipleRequest(target.unitId, target.address, encodeRegisters(value, target.dataType, target.length))],
      });
      assert.equal(response.readUInt8(7), 16);
      const read = await readHoldingRegisters({
        port: application.modbus.port,
        unitId: target.unitId,
        address: target.address,
        quantity: target.length,
      });
      assert.deepEqual(read.registers, encodeRegisters(value, target.dataType, target.length));
    } finally {
      await application.close();
    }
  }
});

test("AIR-PLC-AT-003 keeps REST tags, full table, PC table and Modbus ranges aligned", async () => {
  for (const station of STATIONS) {
    const application = await startVirtualPlc({ ...station, restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
    try {
      const [tagPayload, tablePayload, pcPayload] = await Promise.all([
        json(application.rest.url, "/api/tags"),
        json(application.rest.url, "/api/point-table"),
        json(application.rest.url, "/api/point-table.pc"),
      ]);
      const tags = tagPayload.tags;
      const rows = tablePayload.rows;
      const pc = pcPayload.rows;
      assert.equal(tags.length, rows.length);
      assert.equal(pc.length, rows.length);
      assert.deepEqual(tags.map(tagKey).sort(), rows.map(rowKey).sort());
      assert.deepEqual(pc.map(pcKey).sort(), rows.map(rowKey).sort());

      for (const row of rows) {
        const result = await readHoldingRegisters({
          port: application.modbus.port,
          unitId: row.unitId,
          address: row.address,
          quantity: row.length,
        });
        assert.equal(result.registers.length, row.length, rowKey(row));
      }
    } finally {
      await application.close();
    }
  }
});

test("AIR-PLC-AT-004 documents every exported equipment status value domain", async () => {
  const requiredStatusCodes = new Set(["runStatus", "controlMode", "errorStatus", "warningStatus"]);
  for (const station of STATIONS) {
    const application = await startVirtualPlc({ ...station, restPort: 0, modbusPort: 0, autoTickSeconds: 0 });
    try {
      const rows = (await json(application.rest.url, "/api/point-table")).rows;
      const statusRows = rows.filter((row) => requiredStatusCodes.has(row.parameterCode));
      assert.ok(statusRows.length > 0);
      assert.ok(statusRows.every((row) => row.remark && /0=/.test(row.remark) && /1=/.test(row.remark)), station.configPath);
      const pcRows = (await json(application.rest.url, "/api/point-table.pc")).rows;
      assert.ok(pcRows.filter((row) => statusRows.some((status) => status.unitId === row.从站 && status.address === row.地址)).every((row) => /0=/.test(row.备注) && /1=/.test(row.备注)));
    } finally {
      await application.close();
    }
  }
});

function isCompressor(row) {
  return ["ScrewAirCompressor", "PistonAirCompressor", "CentrifugalAirCompressor"].includes(row.deviceTypeCode);
}

function assertNoOverlaps(rows) {
  const ordered = [...rows].sort((left, right) => left.unitId - right.unitId || left.address - right.address);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous.unitId === current.unitId) {
      assert.ok(previous.address + previous.length <= current.address, `${rowKey(previous)} overlaps ${rowKey(current)}`);
    }
  }
}

function tagKey(tag) {
  return `${tag.modbus.unitId}:${tag.modbus.address}:${tag.modbus.length}`;
}

function rowKey(row) {
  return `${row.unitId}:${row.address}:${row.length}`;
}

function pcKey(row) {
  return `${row.从站}:${row.地址}:${row.长度}`;
}

function writeMultipleRequest(unitId, address, registers) {
  const request = Buffer.alloc(13 + registers.length * 2);
  request.writeUInt16BE(1, 0);
  request.writeUInt16BE(0, 2);
  request.writeUInt16BE(7 + registers.length * 2, 4);
  request.writeUInt8(unitId, 6);
  request.writeUInt8(16, 7);
  request.writeUInt16BE(address, 8);
  request.writeUInt16BE(registers.length, 10);
  request.writeUInt8(registers.length * 2, 12);
  registers.forEach((value, index) => request.writeUInt16BE(value, 13 + index * 2));
  return request;
}

async function json(baseUrl, path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.status, 200);
  return response.json();
}

async function text(baseUrl, path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.status, 200);
  return response.text();
}
