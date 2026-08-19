import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createHubHttpServer } from "./hubHttpServer.mjs";
import { currentNetworkAccess } from "./networkAccess.mjs";
import { createModbusTcpServer } from "./protocols/modbusServer.mjs";
import { createStationSimulator } from "./simulatorFactory.mjs";

export const SERVICE_VERSION = "1.1.0";

export async function startVirtualPlcHub({
  registry,
  registryPath = process.env.VPLC_PROJECTS_PATH || "./projects.json",
  host,
  port,
  networkAccess = currentNetworkAccess,
} = {}) {
  const loaded = registry || JSON.parse(await readFile(resolvePath(registryPath), "utf8"));
  validateRegistry(loaded);
  const registryDirectory = registry ? process.cwd() : dirname(resolvePath(registryPath));
  const projects = [];
  let actualRestPort = numericOption(port, process.env.VPLC_REST_PORT, loaded.service?.port ?? 18880);
  const restHost = host || process.env.VPLC_HOST || loaded.service?.host || "127.0.0.1";
  const network = networkAccess();
  const currentAddresses = new Set((network.addresses || []).map((entry) => entry.address));
  const configuredPublicHost = process.env.VPLC_MODBUS_PUBLIC_HOST || loaded.service?.modbusPublicHost;
  const modbusPublicHost = configuredPublicHost && currentAddresses.has(configuredPublicHost)
    ? configuredPublicHost
    : network.preferredAddress;
  const tickIntervalMs = numericOption(undefined, process.env.VPLC_AUTO_TICK_INTERVAL_MS, loaded.service?.tickIntervalMs ?? 1000);
  let timer = null;
  let closed = false;

  try {
    for (const definition of loaded.projects) {
      projects.push(await createProjectRuntime(definition, registryDirectory, () => actualRestPort, restHost, modbusPublicHost));
    }
  } catch (error) {
    await Promise.allSettled(projects.map((project) => project.close()));
    throw error;
  }

  const hub = {
    schemaVersion: loaded.schemaVersion,
    serviceVersion: SERVICE_VERSION,
    projects,
    defaultProjectId: projects[0].id,
    listProjects: () => projects.map(projectSummary),
  };
  const httpServer = createHubHttpServer(hub);
  try {
    actualRestPort = await listenHttp(httpServer, actualRestPort, restHost);
  } catch (error) {
    await Promise.allSettled(projects.map((project) => project.close()));
    throw error;
  }

  timer = setInterval(() => {
    for (const project of projects) {
      if (!project.tickRunning) continue;
      try {
        project.simulator.tick(project.autoTickSeconds);
        project.lastTickAt = new Date().toISOString();
        project.lastError = null;
      } catch (error) {
        project.lastError = error instanceof Error ? error.message : String(error);
      }
    }
  }, tickIntervalMs);
  timer.unref?.();

  return Object.freeze({
    ...hub,
    rest: {
      host: restHost,
      port: actualRestPort,
      url: `http://${displayHost(restHost)}:${actualRestPort}`,
    },
    async close() {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      await Promise.allSettled([
        new Promise((resolveClose) => httpServer.close(resolveClose)),
        ...projects.map((project) => project.close()),
      ]);
    },
  });
}

async function createProjectRuntime(definition, registryDirectory, getRestPort, restHost, defaultModbusPublicHost) {
  const configPath = resolveFrom(registryDirectory, definition.configPath);
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const simulator = createStationSimulator(config);
  const bindHost = definition.modbus.bindHost || "127.0.0.1";
  const publicHost = definition.modbus.publicHost || defaultModbusPublicHost || (isWildcardHost(bindHost) ? "127.0.0.1" : bindHost);
  const requestedPort = Number(definition.modbus.port);
  simulator.updateProtocol({ host: publicHost, bindHost, port: requestedPort });
  let modbusServer = createModbusTcpServer({ simulator, host: bindHost, port: requestedPort });
  await modbusServer.start();
  const actualPort = Number(modbusServer.address()?.port || requestedPort);
  simulator.updateProtocol({ host: publicHost, bindHost, port: actualPort });

  const project = {
    id: definition.id,
    name: definition.name,
    owner: definition.owner,
    configPath,
    config,
    simulator,
    bindHost,
    publicHost,
    modbusPort: actualPort,
    modbusRunning: true,
    autoTickSeconds: Number(definition.autoTickSeconds ?? config.runtime?.tickSeconds ?? 1),
    tickRunning: Number(definition.autoTickSeconds ?? config.runtime?.tickSeconds ?? 1) > 0,
    lastTickAt: null,
    lastError: null,
    controls: null,
    async close() {
      if (!modbusServer) return;
      await modbusServer.stop();
      modbusServer = null;
      project.modbusRunning = false;
    },
  };
  project.controls = {
    getRestHost: () => restHost,
    getRestPort,
    getTickStatus: () => ({
      running: project.tickRunning,
      seconds: project.autoTickSeconds,
    }),
    getModbusStatus: () => ({
      host: project.publicHost,
      bindHost: project.bindHost,
      port: project.modbusPort,
      running: project.modbusRunning,
    }),
    pauseTick: () => {
      project.tickRunning = false;
    },
    resumeTick: (seconds) => {
      project.autoTickSeconds = Number(seconds ?? project.autoTickSeconds ?? 1);
      project.tickRunning = project.autoTickSeconds > 0;
    },
    startModbus: async () => {
      if (project.modbusRunning) return;
      modbusServer = createModbusTcpServer({
        simulator,
        host: project.bindHost,
        port: project.modbusPort,
      });
      await modbusServer.start();
      project.modbusRunning = true;
    },
    stopModbus: async () => {
      if (!modbusServer) return;
      await modbusServer.stop();
      modbusServer = null;
      project.modbusRunning = false;
    },
    configureModbus: async () => {
      const error = new Error("Modbus endpoint is managed by projects.json.");
      error.code = "VPLC_ENDPOINT_MANAGED";
      throw error;
    },
  };
  return project;
}

function projectSummary(project) {
  return {
    id: project.id,
    name: project.name,
    owner: project.owner,
    stationId: project.config.station?.id,
    stationName: project.config.station?.name,
    domain: project.config.domain || "compressed-air",
    status: project.lastError ? "degraded" : "running",
    summary: project.simulator.getState().summary,
    autoTick: {
      running: project.tickRunning,
      seconds: project.autoTickSeconds,
      lastTickAt: project.lastTickAt,
    },
    modbus: {
      host: project.publicHost,
      bindHost: project.bindHost,
      port: project.modbusPort,
      running: project.modbusRunning,
    },
    error: project.lastError,
  };
}

function validateRegistry(registry) {
  if (registry?.schemaVersion !== "1.0.0") throw configError("VPLC_PROJECT_SCHEMA_UNSUPPORTED", "projects.json schemaVersion must be 1.0.0.");
  if (!Array.isArray(registry.projects) || registry.projects.length === 0) throw configError("VPLC_PROJECTS_EMPTY", "projects.json must contain projects.");
  const ids = new Set();
  const endpoints = new Set();
  for (const project of registry.projects) {
    if (!project?.id || !project?.name || !project?.configPath) throw configError("VPLC_PROJECT_INVALID", "Every project requires id, name and configPath.");
    if (ids.has(project.id)) throw configError("VPLC_PROJECT_DUPLICATE", `Duplicate project id: ${project.id}`);
    ids.add(project.id);
    const bindHost = project.modbus?.bindHost || "127.0.0.1";
    const port = Number(project.modbus?.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw configError("VPLC_ENDPOINT_INVALID", `Invalid Modbus port for ${project.id}.`);
    if (port === 0) continue;
    const endpoint = `${bindHost}:${port}`;
    if (endpoints.has(endpoint)) throw configError("VPLC_ENDPOINT_DUPLICATE", `Duplicate Modbus endpoint: ${endpoint}`);
    endpoints.add(endpoint);
  }
}

function resolvePath(path) {
  if (isAbsolute(path)) return path;
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", path);
}

function resolveFrom(directory, path) {
  return isAbsolute(path) ? path : resolve(directory, path);
}

function numericOption(explicit, environment, fallback) {
  const value = explicit ?? environment ?? fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 65535) throw configError("VPLC_CONFIGURATION_INVALID", `Invalid numeric virtual PLC option: ${value}`);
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

function configError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isWildcardHost(value) {
  return ["0.0.0.0", "::", "[::]", ""].includes(String(value || "").trim());
}

function displayHost(host) {
  return isWildcardHost(host) ? "127.0.0.1" : host;
}
