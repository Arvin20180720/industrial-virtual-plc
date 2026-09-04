import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createHttpServer } from "./src/httpServer.mjs";
import { createPurificationHttpAdapter, loadPurificationHttpContract } from "./src/purificationHttpAdapter.mjs";
import { createModbusTcpServer } from "./src/protocols/modbusServer.mjs";
import { createStationSimulator } from "./src/simulatorFactory.mjs";

const DEFAULT_CONFIG_PATH = "./fixtures/air-station-demo.sim.json";

export async function startVirtualPlc({
  config,
  configPath = process.env.VPLC_CONFIG_PATH || DEFAULT_CONFIG_PATH,
  host,
  restPort,
  modbusBindHost,
  modbusPublicHost,
  modbusPort,
  autoTickSeconds,
  autoTickIntervalMs,
  httpContractPath = process.env.VPLC_HTTP_CONTRACT_PATH,
} = {}) {
  const resolvedConfig = config || JSON.parse(await readFile(resolveConfigPath(configPath), "utf8"));
  const simulator = createStationSimulator(resolvedConfig);
  const configuredHost = host || process.env.VPLC_HOST || resolvedConfig.protocols?.modbusTcp?.host || "127.0.0.1";
  const configuredRestPort = numericOption(restPort, process.env.VPLC_REST_PORT, 18880);
  const modbusConfig = resolvedConfig.protocols?.modbusTcp || {};
  let currentBindHost = modbusBindHost || process.env.VPLC_MODBUS_BIND_HOST || process.env.VPLC_BIND_HOST || configuredHost;
  let currentPublicHost = modbusPublicHost || process.env.VPLC_MODBUS_PUBLIC_HOST || process.env.VPLC_PUBLIC_HOST || modbusConfig.publicHost || (isWildcardHost(currentBindHost) ? "" : currentBindHost);
  let currentModbusPort = numericOption(modbusPort, process.env.VPLC_MODBUS_PORT, modbusConfig.port || 15020);
  let currentAutoTickSeconds = numericOption(autoTickSeconds, process.env.VPLC_AUTO_TICK_SECONDS, resolvedConfig.runtime?.tickSeconds || 1);
  const tickIntervalMs = numericOption(autoTickIntervalMs, process.env.VPLC_AUTO_TICK_INTERVAL_MS, 1000);
  let modbusServer = null;
  let modbusRunning = false;
  let tickTimer = null;
  let closed = false;
  let actualRestPort = configuredRestPort;
  const purificationHttpContract = await loadPurificationHttpContract(httpContractPath);
  const purificationHttp = createPurificationHttpAdapter({ simulator, contract: purificationHttpContract });

  const controls = {
    getRestHost: () => configuredHost,
    getRestPort: () => actualRestPort,
    getTickStatus: () => ({ running: Boolean(tickTimer), seconds: currentAutoTickSeconds, intervalMs: tickIntervalMs }),
    getModbusStatus: () => ({
      host: currentPublicHost || currentBindHost,
      bindHost: currentBindHost,
      port: currentModbusPort,
      running: modbusRunning,
    }),
    pauseTick,
    resumeTick,
    startModbus,
    stopModbus,
    configureModbus,
    purificationHttp,
  };
  const httpServer = createHttpServer(simulator, controls);

  resumeTick(currentAutoTickSeconds);
  try {
    await startModbus();
    actualRestPort = await listenHttp(httpServer, configuredRestPort, configuredHost);
  } catch (error) {
    pauseTick();
    await stopModbus().catch(() => {});
    throw error;
  }

  return Object.freeze({
    simulator,
    config: resolvedConfig,
    configPath,
    rest: { host: configuredHost, port: actualRestPort, url: `http://${displayHost(configuredHost)}:${actualRestPort}` },
    modbus: { host: currentPublicHost || currentBindHost, bindHost: currentBindHost, port: currentModbusPort, endpoint: `${currentPublicHost || currentBindHost}:${currentModbusPort}` },
    async close() {
      if (closed) return;
      closed = true;
      pauseTick();
      await Promise.allSettled([
        new Promise((resolveClose) => httpServer.close(resolveClose)),
        stopModbus(),
      ]);
    },
  });

  function pauseTick() {
    if (!tickTimer) return;
    clearInterval(tickTimer);
    tickTimer = null;
  }

  function resumeTick(seconds = currentAutoTickSeconds) {
    pauseTick();
    currentAutoTickSeconds = Number(seconds ?? currentAutoTickSeconds ?? 1);
    if (currentAutoTickSeconds <= 0) return;
    tickTimer = setInterval(() => simulator.tick(currentAutoTickSeconds), tickIntervalMs);
    tickTimer.unref?.();
  }

  async function startModbus() {
    if (modbusRunning) return;
    simulator.updateProtocol({ host: currentPublicHost || currentBindHost, bindHost: currentBindHost, port: currentModbusPort });
    modbusServer = createModbusTcpServer({ simulator, host: currentBindHost, port: currentModbusPort });
    await modbusServer.start();
    currentModbusPort = Number(modbusServer.address()?.port || currentModbusPort);
    simulator.updateProtocol({ host: currentPublicHost || currentBindHost, bindHost: currentBindHost, port: currentModbusPort });
    modbusRunning = true;
  }

  async function stopModbus() {
    if (!modbusServer) {
      modbusRunning = false;
      return;
    }
    await modbusServer.stop();
    modbusServer = null;
    modbusRunning = false;
  }

  async function configureModbus(next = {}) {
    const wasRunning = modbusRunning;
    if (next.host) currentPublicHost = next.host;
    if (next.bindHost) currentBindHost = next.bindHost;
    if (next.port !== undefined) currentModbusPort = Number(next.port);
    await stopModbus();
    simulator.updateProtocol({ host: currentPublicHost || currentBindHost, bindHost: currentBindHost, port: currentModbusPort });
    if (wasRunning) await startModbus();
  }
}

function resolveConfigPath(path) {
  if (isAbsolute(path)) return pathToFileURL(path);
  return new URL(path, import.meta.url);
}

function numericOption(explicit, environment, fallback) {
  const value = explicit ?? environment ?? fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 65535) throw Object.assign(new Error(`Invalid numeric virtual PLC option: ${value}`), { code: "VPLC_CONFIGURATION_INVALID" });
  return number;
}

function listenHttp(server, port, host) {
  return new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolveListen(Number(server.address()?.port || port));
    });
  });
}

function isWildcardHost(value) {
  return ["0.0.0.0", "::", "[::]", ""].includes(String(value || "").trim());
}

function displayHost(host) {
  return isWildcardHost(host) ? "127.0.0.1" : host;
}

async function main() {
  const application = await startVirtualPlc();
  console.log(`Virtual PLC REST listening on ${application.rest.url}`);
  console.log(`Virtual PLC Modbus TCP listening on ${application.modbus.bindHost}:${application.modbus.port}`);
  if (application.modbus.host) console.log(`Virtual PLC Modbus TCP advertised as ${application.modbus.host}:${application.modbus.port}`);
  console.log(`Virtual PLC config: ${application.configPath}`);
  console.log(`Virtual PLC station: ${application.config.station?.id}`);
  console.log(`Virtual PLC domain: ${application.config.domain || "compressed-air"}`);
  console.log(`Virtual PLC devices: ${application.simulator.getState().summary.deviceCount}`);
  console.log(`Virtual PLC tags: ${application.simulator.getState().summary.tagCount}`);
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await application.close();
  };
  process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
