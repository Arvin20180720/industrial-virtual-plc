#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { createStationSimulator } from "../src/simulatorFactory.mjs";
import { createDlt645SerialServer, createModbusRtuSerialServer } from "../src/protocols/serialProtocolServer.mjs";

const configPath = resolve(process.env.VPLC_CONFIG_PATH || "fixtures/air-station-demo.sim.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const simulator = createStationSimulator(config);
const definitions = [
  process.env.VPLC_MODBUS_RTU_DEVICE
    ? createModbusRtuSerialServer({ path: process.env.VPLC_MODBUS_RTU_DEVICE, simulator })
    : null,
  process.env.VPLC_DLT2007_DEVICE
    ? createDlt645SerialServer({ path: process.env.VPLC_DLT2007_DEVICE, protocol: "DLT" })
    : null,
  process.env.VPLC_DLT1997_DEVICE
    ? createDlt645SerialServer({ path: process.env.VPLC_DLT1997_DEVICE, protocol: "DLT97" })
    : null,
].filter(Boolean);

if (definitions.length === 0) {
  throw new Error("Set at least one of VPLC_MODBUS_RTU_DEVICE, VPLC_DLT2007_DEVICE or VPLC_DLT1997_DEVICE.");
}

await Promise.all(definitions.map((server) => server.start()));
for (const server of definitions) console.log(`Serial protocol simulator listening on ${server.path}`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await Promise.allSettled(definitions.map((server) => server.stop()));
}
process.once("SIGINT", () => void stop().then(() => process.exit(0)));
process.once("SIGTERM", () => void stop().then(() => process.exit(0)));
