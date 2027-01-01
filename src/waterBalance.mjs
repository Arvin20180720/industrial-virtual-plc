// Water heat capacity in kW per (m³/h · K). Flow and heat are nonnegative magnitudes.
export const WATER = 4.186 / 3.6;
export const deltaT = (kw, flow) => flow > 0 ? kw / (WATER * flow) : 0;

export function validateWaterCommand(tag, value) {
  if (["startStopCommand", "loadUnloadCommand", "openCloseCommand"].includes(tag.parameterCode)
    && ![1, 2].includes(Number(value))) {
    throw Object.assign(new Error(`Invalid command for ${tag.id}`), { code: "VPLC_INVALID_COMMAND" });
  }
}

// Common header. Limit pump delivery by open paths without applying valve losses twice.
// Only the demo's complete, uniquely numbered valve sets identify individual branches.
export function waterLoop(devices, circuit, units = []) {
  const pumps = devices.filter(d => d.deviceTypeCode === circuit + "Pump");
  const valves = devices.filter(d => d.deviceTypeCode === circuit + "Valve");
  const rated = d => Number(d.ratedFlowM3H ?? d.ratedFlow ?? 0);
  const opening = valves.map(d => d.position / 100);
  const sum = opening.reduce((a, b) => a + b, 0);
  const available = pumps.reduce((n, d) => n + rated(d), 0);
  const pathLimit = valves.length ? available * sum / valves.length : available;
  let requested = 0;
  for (const pump of pumps) {
    pump.flow = pump.state === "running" ? rated(pump) * pump.frequencyHz / 50 : 0;
    requested += pump.flow;
  }
  const factor = requested ? Math.min(pathLimit / requested, opening.length ? Math.max(...opening) : 1) : 0;
  let flow = 0;
  for (const pump of pumps) {
    pump.flow *= factor;
    flow += pump.flow;
  }
  const number = d => d.id.match(/\d+$/)?.[0];
  const byNumber = new Map(valves.map((d, i) => [number(d), opening[i]]));
  const paired = units.length === valves.length && byNumber.size === units.length
    && new Set(units.map(number)).size === units.length && units.every(d => number(d) && byNumber.has(number(d)));
  return {
    flow,
    branch: d => !flow ? 0 : paired ? flow * byNumber.get(number(d)) / sum : flow / units.length,
  };
}

// Loading is a latched request. The ramp follows delivered load, never the idle power floor.
export function machineOutput(d, rated, cop, target, limit, ramp, idle, seconds) {
  const running = d.state !== "stopped" && d.state !== "fault";
  const step = ramp * seconds;
  const request = Math.max(d.loadRate - step, Math.min(target, d.loadRate + step));
  const output = running && d.loaded ? Math.min(limit, rated * request / 100) : 0;
  d.loadRate = rated ? 100 * output / rated : 0;
  d.motorPowerKw = running ? Math.max(output, rated * idle) / cop : 0;
  return output;
}
