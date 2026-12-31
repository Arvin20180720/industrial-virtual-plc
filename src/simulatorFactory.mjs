import { createIntegratedAir } from "./integratedAir.mjs";
import { createAirStationSimulator } from "./airStationSimulator.mjs";
import { createPurificationStationSimulator } from "./purificationStationSimulator.mjs";
import { createRefrigerationStationSimulator } from "./refrigerationStationSimulator.mjs";
import { createUtilityStationSimulator } from "./utilityStationSimulator.mjs";

export function createStationSimulator(config) {
  const domain = config?.domain || "compressed-air";
  if (domain === "integrated-air") return createIntegratedAir(config);
  if (domain === "compressed-air") return createAirStationSimulator(config);
  if (domain === "refrigeration") return createRefrigerationStationSimulator(config);
  if (domain === "purification") return createPurificationStationSimulator(config);
  if (["ventilation", "circulating-water", "heat-pump"].includes(domain)) return createUtilityStationSimulator(config);
  throw simulatorError("VPLC_DOMAIN_UNSUPPORTED", `Unsupported virtual PLC domain: ${domain}`);
}

function simulatorError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
