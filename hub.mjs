import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startVirtualPlcHub } from "./src/projectHub.mjs";

export { SERVICE_VERSION, startVirtualPlcHub } from "./src/projectHub.mjs";

async function main() {
  const hub = await startVirtualPlcHub();
  console.log(`Industrial Virtual PLC listening on ${hub.rest.url}`);
  for (const project of hub.listProjects()) {
    console.log(`${project.id}: ${project.name} -> ${project.modbus.host}:${project.modbus.port} (listen ${project.modbus.bindHost}:${project.modbus.port})`);
  }
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await hub.close();
  };
  process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
