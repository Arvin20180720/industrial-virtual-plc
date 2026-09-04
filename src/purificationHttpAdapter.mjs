import { readFile } from "node:fs/promises";

const CUSTOMER_PATH = "/platform-data/api/wh_shengchankj/HuoQuShiXuBiaoShuJu";
const BUSINESS_TIME_FORMATTER = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const BUSINESS_MONTH_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  month: "numeric",
});
const COUNTER_ANCHOR = Date.parse("2025-12-31T16:00:00.000Z"); // 2026-01-01 00:00 Asia/Shanghai

export async function loadPurificationHttpContract(contractPath) {
  if (!contractPath) return null;
  const contract = JSON.parse(await readFile(contractPath, "utf8"));
  if (contract?.schemaVersion !== "purification-single-line-http-simulator/v2") {
    throw simulatorError("HTTP_SIM_CONTRACT_INVALID", `Unsupported purification HTTP contract: ${contract?.schemaVersion || "missing"}`);
  }
  if (!Array.isArray(contract.points) || contract.points.length === 0) {
    throw simulatorError("HTTP_SIM_CONTRACT_INVALID", "Purification HTTP contract contains no points");
  }
  return contract;
}

export function createPurificationHttpAdapter({
  simulator,
  contract,
  appKey = process.env.VPLC_HTTP_APP_KEY || "",
  appSecret = process.env.VPLC_HTTP_APP_SECRET || "",
  sampleIntervalSeconds = Number(process.env.VPLC_HTTP_SAMPLE_INTERVAL_SECONDS || 30),
  now = () => new Date(),
} = {}) {
  if (!simulator || !contract) return null;
  const intervalMs = Math.max(1, Number(sampleIntervalSeconds) || 30) * 1000;
  const points = contract.points.map(normalizePoint);
  const byPair = new Map(points.map((point) => [`${point.equipmentCode}|${point.dynamicProperty}`, point]));
  const byAlias = new Map();
  for (const point of points) {
    for (const alias of point.aliases) byAlias.set(alias, point);
  }
  let scenario = { id: "S00", mode: "", phase: "normal", activatedAt: now().getTime() };

  return {
    path: CUSTOMER_PATH,
    summary() {
      return {
        enabled: true,
        schemaVersion: contract.schemaVersion,
        organizationId: contract.organizationId,
        sourceLineId: contract.sourceLineId,
        lineName: contract.lineName,
        pointCount: points.length,
        scenario,
        authenticationRequired: Boolean(appKey || appSecret),
        sampleIntervalSeconds: intervalMs / 1000,
      };
    },
    listPoints() {
      return points.map(({ aliases, ...point }) => ({ ...point, aliases }));
    },
    authorize(headers = {}) {
      if (!appKey && !appSecret) return true;
      return String(headers.appkey || headers["x-app-key"] || "") === appKey
        && String(headers.appsecret || headers["x-app-secret"] || "") === appSecret;
    },
    setScenario(input = {}) {
      const scenarioId = String(input.scenarioId || "S00").trim().toUpperCase();
      const allowed = new Set((contract.scenarios || []).map((item) => String(item.id).toUpperCase()));
      if (!allowed.has(scenarioId)) throw simulatorError("HTTP_SIM_SCENARIO_UNKNOWN", `Unknown HTTP simulation scenario: ${scenarioId}`);
      const phase = ["normal", "ramp", "hold", "recovery"].includes(String(input.phase || ""))
        ? String(input.phase)
        : "ramp";
      scenario = {
        id: scenarioId,
        mode: String(input.mode || ""),
        phase,
        activatedAt: now().getTime(),
      };
      return { ...scenario };
    },
    query(body = {}) {
      const requestedEquipment = String(body.BIANHAO || body.bianhao || "").trim();
      const requestedProperty = String(body.DONGTAISHX || body.dongtaishx || "").trim();
      const point = byPair.get(`${requestedEquipment}|${requestedProperty}`)
        || byAlias.get(`${requestedEquipment}|${requestedProperty}`)
        || byAlias.get(requestedEquipment)
        || byAlias.get(requestedProperty);
      if (!point) {
        return envelope([], body, { code: "0", message: "successful" });
      }

      const end = parseBusinessTime(body.endtime) || now();
      const start = parseBusinessTime(body.starttime) || new Date(end.getTime() - intervalMs * 4);
      if (start.getTime() > end.getTime()) throw simulatorError("HTTP_SIM_TIME_RANGE_INVALID", "starttime must not be later than endtime");

      const values = [];
      const firstTimestamp = Math.ceil(start.getTime() / intervalMs) * intervalMs;
      const safeEnd = Math.min(end.getTime(), firstTimestamp + intervalMs * 20_000);
      for (let timestamp = firstTimestamp; timestamp <= safeEnd; timestamp += intervalMs) {
        const sampleAt = new Date(timestamp);
        const sample = samplePurificationPointValue(simulator, point, sampleAt, scenario);
        values.push({
          BIANHAO: point.equipmentCode,
          DONGTAISHX: point.dynamicProperty,
          YEWUSHJ: formatBusinessTime(sampleAt),
          ZHI: String(sample.value),
          QUALITY: sample.quality,
          SOURCE: "HTTP_SIM",
          SCENARIO_ID: scenario.id,
        });
      }
      if (values.length === 0) {
        const sample = samplePurificationPointValue(simulator, point, end, scenario);
        values.push({
          BIANHAO: point.equipmentCode,
          DONGTAISHX: point.dynamicProperty,
          YEWUSHJ: formatBusinessTime(end),
          ZHI: String(sample.value),
          QUALITY: sample.quality,
          SOURCE: "HTTP_SIM",
          SCENARIO_ID: scenario.id,
        });
      }
      return envelope(values, body, { code: "0", message: "successful" });
    },
  };
}

export function isPurificationCustomerPath(pathname) {
  return pathname === CUSTOMER_PATH;
}

function normalizePoint(point) {
  const sourceTag = String(point.sourceTag || point.pointCode || point.pointId);
  const separator = sourceTag.indexOf(".");
  const equipmentCode = separator > 0 ? sourceTag.slice(0, separator) : String(point.pointId);
  const dynamicProperty = separator > 0 ? sourceTag.slice(separator + 1) : String(point.pointRole || point.pointId);
  return {
    ...point,
    sourceTag,
    equipmentCode,
    dynamicProperty,
    aliases: [
      String(point.pointId || ""),
      String(point.pointCode || ""),
      sourceTag,
      `${equipmentCode}|${dynamicProperty}`,
      ...(point.legacyCodes || []).map((code) => String(code)),
    ].filter(Boolean),
  };
}

export function samplePurificationPointValue(simulator, point, sampleAt, scenario = { id: "S00", phase: "normal", activatedAt: 0 }) {
  let liveTag;
  try { liveTag = simulator.getTag(point.sourceTag); } catch { liveTag = undefined; }
  const customerCalibrated = String(point.origin || "").includes("customer-calibration-");
  // The physical simulator still carries an older generic three-line fixture.
  // Once a runtime-contract point has an explicit customer calibration, that
  // governed baseline owns the HTTP value; otherwise the old live tag would
  // pin line 03 to stale values and merely hit the new safety cap.
  const governedBase = customerCalibrated ? point.baseline : liveTag?.value ?? point.baseline;
  const rawBase = linkedNormalValue(point, sampleAt.getTime(), governedBase ?? 0);
  const numericBase = Number(rawBase);
  const dataType = String(point.dataType || "").toLowerCase();
  const isState = ["boolean", "bool", "state"].some((value) => dataType.includes(value))
    || ["boolean", "state", "1"].includes(String(point.unit || "").toLowerCase());
  const wave = isState ? 0 : deterministicWave(point.pointId, sampleAt.getTime()) * Number(point.noise || 0);
  const overlaid = applyScenario(Number.isFinite(numericBase) ? numericBase + wave : rawBase, point.pointRole, scenario, sampleAt.getTime());
  const contractBounded = typeof overlaid === "number"
    ? Math.min(Number(point.max ?? overlaid), Math.max(Number(point.min ?? overlaid), overlaid))
    : overlaid;
  // 客户要求任何级别、任何故障演示都不得把环保数值推到超标。
  // 因此安全限幅必须是场景叠加和合同边界之后的最后一道处理。
  const bounded = typeof contractBounded === "number"
    ? applyEnvironmentalSafetyCap(contractBounded, point.pointRole)
    : contractBounded;
  return {
    value: typeof bounded === "number" ? round(bounded, isState ? 0 : displayDigits(point.pointRole)) : bounded,
    quality: String(liveTag?.quality || "Good").toUpperCase() === "BAD" ? "BAD" : "GOOD",
  };
}

function linkedNormalValue(point, timestamp, fallback) {
  const role = String(point.pointRole || "").toLowerCase();
  const base = Number(fallback);
  if (!Number.isFinite(base)) return fallback;

  // Revenue/resource meters are lifetime-style monotonic counters. Integrate a
  // smooth 24-hour load curve whose daily mean is exactly one; daily deltas
  // therefore return to the customer calibration centre without a midnight
  // reset or a random per-request jump.
  const counterRatePerHour = Number(point.counterRatePerHour);
  if (Number.isFinite(counterRatePerHour) && counterRatePerHour > 0) {
    if (point.counterFlatRate === true) {
      const hours = Math.max(0, (timestamp - COUNTER_ANCHOR) / 3_600_000);
      return base + counterRatePerHour * hours;
    }
    return integratedCounterValue(point, timestamp, base, counterRatePerHour);
  }

  const load = smoothLoad(point, timestamp, 0.03);
  const branchMatch = role.match(/^pot_branch_(\d+)_(.+)$/);
  if (branchMatch) {
    const index = Number(branchMatch[1]);
    const property = branchMatch[2];
    const branchBias = (index - 2.5) * 0.008;
    const branchWave = 0.012 * Math.sin(timestamp / 180_000 + index * 0.9);
    if (property === "flow") return 15_000 * load * (1 + branchBias + branchWave);
    if (property === "dynamic_pressure") return 1_200 * load ** 2 * (1 + branchBias * 1.5 + branchWave);
    // The customer presents pot negative pressure as a positive magnitude.
    // Keep it independent from the collection-main-duct pressure.
    if (property === "static_pressure" || property === "negative_pressure") return base * (1 + branchBias + branchWave * 0.5);
    if (property === "temperature" && point.seasonalProfile === "e1-pot-flue-temperature") {
      return seasonalPotBranchTemperature(timestamp, index);
    }
    if (property === "temperature") return base + 2.5 * Math.sin(timestamp / 900_000 + index * 0.55);
    if (property === "valve_opening" || property === "valve_feedback") return base + (index - 2.5) * 0.4 + 1.8 * Math.sin(timestamp / 420_000 + index * 0.4);
  }

  const reactorMatch = role.match(/^reactor_(\d+)_(.+)$/);
  if (reactorMatch) {
    const index = Number(reactorMatch[1]);
    const property = reactorMatch[2];
    const distribution = [-0.018, 0.012, -0.008, 0.014][(index - 1) % 4] || 0;
    if (property === "feed") return 2 * load * (1 + distribution + 0.006 * Math.sin(timestamp / 210_000 + index));
    if (property === "static_pressure") return -620 * load * (1 + distribution + 0.01 * Math.sin(timestamp / 240_000 + index));
    if (property === "flue_temperature") return 86 + index * 0.45 + 2 * Math.sin(timestamp / 960_000 + index * 0.35);
    if (property === "outlet_valve") return 69 + index * 0.8 + 1.8 * Math.sin(timestamp / 480_000 + index * 0.5);
  }

  if (role === "fresh_alumina_total_setpoint") return 8 * load;
  if (role === "fresh_alumina_total_actual") return 8 * load * (1 + 0.008 * Math.sin(timestamp / 180_000));
  if (role === "circulating_ash_feed_frequency") return 32 * load + 0.4 * Math.sin(timestamp / 240_000);
  if (role === "circulating_ash_feed_cycle") return 58 / Math.max(0.7, load) + 1.2 * Math.sin(timestamp / 300_000);
  if (role === "circulating_ash_control_setpoint") return 64 * load;
  if (role === "purification_system_run_status") return 1;
  if (role === "bag_filter_pressure_drop_change_percent") return 1.8 * Math.sin(timestamp / 150_000);
  if (role === "dust_outlet_change_percent") return 1.2 * Math.sin(timestamp / 180_000 + 0.8);
  if (role === "air_header_pressure_recovery_rate") return 78 + 3 * Math.sin(timestamp / 210_000);
  if (role === "filter_pressure_recovery_rate") return 13.5 + 1.5 * Math.sin(timestamp / 240_000 + 0.4);

  if (role === "feeding_fan_frequency") return 39 + 2 * Math.sin(timestamp / 300_000);
  if (role === "feeding_fan_outlet_pressure") return 5.5 + 0.25 * Math.sin(timestamp / 300_000 + 0.3);
  if (role === "feeding_duration" || role === "feeding_baseline_duration") return 60 + 3 * Math.sin(timestamp / 420_000);
  if (role === "feeding_fan_active_power") return 45 * load ** 3;
  if (role === "feeding_fan_current") return 92 * load ** 2;
  if (role === "feeding_cycle_energy" || role === "feeding_baseline_energy") return 1.15 * load ** 3;
  if (role === "feeding_terminal_full") return 1;

  if (role === "fan_frequency_feedback") return base * smoothLoad(point, timestamp, 0.025);
  if (role === "fan_damper_feedback" || role === "fan_damper_setpoint") return base + 2 * Math.sin(timestamp / 480_000);
  if (role === "system_total_flow") return base * smoothLoad(point, timestamp, 0.03);
  if (role === "fan_motor_power" || role === "purification_line_power") return base * smoothLoad(point, timestamp, 0.04);
  if (role === "fan_motor_current") return base * smoothLoad(point, timestamp, 0.04);
  if (role === "motor_load_rate") return base * smoothLoad(point, timestamp, 0.025);
  if (role === "collection_main_duct_pressure") return base * smoothLoad(point, timestamp, 0.025);

  if (role === "alumina_feed_rate") return base * smoothLoad(point, timestamp, 0.03);

  if (role === "desulfurization_inlet_so2" || role === "so2_inlet_concentration") return base * smoothLoad(point, timestamp, 0.035);
  if (role === "desulfurization_outlet_so2" || role === "so2_outlet_concentration") return base + 0.45 * Math.sin(timestamp / 420_000 + 0.5);
  if (role === "spray_water_flow" || role === "humidification_flow") return base * smoothLoad(point, timestamp, 0.04);
  if (role === "circulating_ash_flow") return 8.2 * load;
  if (role === "tower_inlet_temperature") return 96 + 3 * Math.sin(timestamp / 900_000);
  if (role === "tower_outlet_temperature") return 72 + 2 * Math.sin(timestamp / 900_000 + 0.7);
  if (role === "tower_pressure_drop" || role === "desulfurization_tower_resistance") return base * load ** 2;

  return fallback;
}

function integratedCounterValue(point, timestamp, base, ratePerHour) {
  const anchor = COUNTER_ANCHOR;
  const hours = Math.max(0, (timestamp - anchor) / 3_600_000);
  const completedDays = Math.floor(hours / 24);
  const hourInDay = hours - completedDays * 24;
  const phase = deterministicPhase(point.pointId || point.sourceTag || point.pointRole);
  const omega = Math.PI * 2 / 24;
  const firstAmplitude = counterAmplitude(point.pointRole);
  const secondAmplitude = firstAmplitude * 0.35;
  const dailyAmplitude = Math.max(0, Number(point.counterDailyVariationPercent || 0)) / 100;
  const referenceDate = String(point.counterDailyVariationReferenceDate || "");
  const referenceTimestamp = /^\d{4}-\d{2}-\d{2}$/.test(referenceDate)
    ? Date.parse(`${referenceDate}T00:00:00+08:00`)
    : anchor;
  const referenceDayIndex = Math.round((referenceTimestamp - anchor) / 86_400_000);
  const dailyOmega = Math.PI * 2 / counterDailyPeriodDays(point.pointRole);
  const completedDailyHours = 24 * (completedDays + dailyAmplitude * sineSeriesSum(completedDays, dailyOmega, referenceDayIndex));
  const currentDailyMultiplier = 1 + dailyAmplitude * Math.sin(dailyOmega * (completedDays - referenceDayIndex));
  const integratedIntraDayHours = hourInDay
    + firstAmplitude / omega * (Math.cos(phase) - Math.cos(omega * hourInDay + phase))
    + secondAmplitude / (2 * omega) * (Math.cos(phase * 0.7) - Math.cos(2 * omega * hourInDay + phase * 0.7));
  const integratedHours = completedDailyHours + currentDailyMultiplier * integratedIntraDayHours;
  return base + ratePerHour * integratedHours;
}

function seasonalPotBranchTemperature(timestamp, branchIndex) {
  const month = Number(BUSINESS_MONTH_FORMATTER.format(new Date(timestamp)));
  const wave = Math.sin(timestamp / 1_200_000 + branchIndex * 0.63);
  if ([6, 7, 8, 9].includes(month)) return Math.min(140, Math.max(138, 139 + wave));
  if ([12, 1, 2].includes(month)) return Math.min(122, Math.max(118, 120 + wave * 2));
  return Math.min(136, Math.max(126, 131 + wave * 3));
}

function sineSeriesSum(count, omega, referenceIndex) {
  if (count <= 0 || Math.abs(Math.sin(omega / 2)) < 1e-12) return 0;
  return Math.sin(count * omega / 2)
    * Math.sin((count - 1) * omega / 2 - omega * referenceIndex)
    / Math.sin(omega / 2);
}

function counterDailyPeriodDays(roleValue) {
  const role = String(roleValue || "").toLowerCase();
  if (role.includes("air")) return 9;
  if (role.includes("water")) return 8;
  if (role.includes("reagent") || role.includes("ash")) return 11;
  if (role.includes("energy") || role.includes("electric")) return 10;
  if (role.includes("alumina")) return 12;
  return 7;
}

function counterAmplitude(roleValue) {
  const role = String(roleValue || "").toLowerCase();
  if (role.includes("air")) return 0.055;
  if (role.includes("water")) return 0.038;
  if (role.includes("reagent") || role.includes("ash")) return 0.045;
  if (role.includes("energy") || role.includes("electric")) return 0.038;
  return 0.028;
}

function smoothLoad(point, timestamp, amplitude) {
  const localHours = (timestamp - Date.parse("2025-12-31T16:00:00.000Z")) / 3_600_000;
  const omega = Math.PI * 2 / 24;
  const phase = deterministicPhase(point.pointId || point.sourceTag || point.pointRole);
  return 1
    + amplitude * 0.72 * Math.sin(omega * localHours + phase)
    + amplitude * 0.28 * Math.sin(2 * omega * localHours + phase * 0.7);
}

function deterministicPhase(seed) {
  let hash = 2166136261;
  for (const character of String(seed)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0) / 0xffffffff * Math.PI * 2;
}

function applyEnvironmentalSafetyCap(value, roleValue) {
  const role = String(roleValue || "").toLowerCase();
  if (role === "so2_outlet_concentration" || role === "desulfurization_outlet_so2") return Math.min(31.8, Math.max(0, value));
  if (role === "hf_outlet_concentration") return Math.min(0.098, Math.max(0, value));
  if (role === "dust_outlet_concentration" || role === "hf_outlet_particulate") return Math.min(4.8, Math.max(0, value));
  return value;
}

function displayDigits(roleValue) {
  const role = String(roleValue || "").toLowerCase();
  if (/^pot_branch_\d+_(negative_pressure|static_pressure|temperature)$/.test(role)
    || role === "system_duct_pressure_drop"
    || role === "hf_filter_average_pressure_drop"
    || role === "tower_pressure_drop"
    || role === "desulfurization_tower_resistance") return 0;
  if (role === "hf_outlet_concentration") return 3;
  if (role === "so2_outlet_concentration" || role === "desulfurization_outlet_so2"
    || role === "dust_outlet_concentration" || role === "hf_outlet_particulate") return 1;
  return 3;
}

function applyScenario(value, roleValue, scenario, sampleTime) {
  if (typeof value !== "number" || scenario.id === "S00") return value;
  const role = String(roleValue || "").toLowerCase();
  const factor = scenarioFactor(scenario, sampleTime);
  if (factor <= 0) return value;
  const scale = (ratio) => value * (1 + ratio * factor);
  const add = (delta) => value + delta * factor;

  switch (scenario.id) {
    case "S01":
      if (role.includes("pot_branch_1") && (role.includes("flow") || role.includes("dynamic_pressure"))) return scale(-0.18);
      if (role.includes("pot_branch_1") && role.includes("static_pressure")) return add(300);
      if (role.includes("pot_branch_") && role.includes("flow")) return scale(0.06);
      return value;
    case "S02":
      if (role.includes("reactor_1") && role.includes("feed")) return scale(0.12);
      if (role.includes("reactor_2") && role.includes("feed")) return scale(-0.12);
      return value;
    case "S03":
      if (role.includes("water") || role.includes("humidification")) return scale(0.15);
      if (role.includes("tower") && role.includes("pressure")) return scale(0.05);
      if (role.includes("fan") && role.includes("power")) return scale(0.04);
      return value;
    case "S04":
      if (role.includes("hf_filter") && role.includes("pressure")) return scale(0.25);
      if (role.includes("so2_filter") && role.includes("pressure")) return scale(0.20);
      if (role.includes("system") && (role.includes("resistance") || role.includes("pressure_drop"))) return scale(0.18);
      if (role.includes("fan") && role.includes("power")) return scale(0.12);
      return value;
    case "S05":
      if (role.includes("fan") && role.includes("frequency")) return scale(0.08);
      if (role.includes("damper") && (role.includes("opening") || role.includes("feedback"))) return scale(-0.12);
      if (role.includes("fan") && role.includes("power")) return scale(0.10);
      return value;
    case "S06":
      if (role.includes("air") && role.includes("pressure")) return scale(-0.20);
      if (role.includes("pressure_recovery")) return scale(-0.35);
      if (role.includes("filter") && role.includes("pressure")) return scale(0.15);
      return value;
    case "S07":
      if (role.includes("transport") && role.includes("outlet_pressure")) return scale(0.25);
      if (role.includes("transport") && (role.includes("duration") || role.includes("cycle"))) return scale(0.40);
      return value;
    case "D01":
      if (role.includes("vibration")) return scale(0.80);
      if (role.includes("bearing") && role.includes("temperature")) return add(15);
      if (role.includes("fan") && role.includes("current")) return scale(0.08);
      return value;
    case "D02":
      if (scenario.mode === "blinding" && role.includes("filter") && role.includes("pressure")) return scale(0.35);
      if (role.includes("particulate") || role.includes("dust_outlet")) return scale(1.00);
      if (role.includes("filter") && role.includes("pressure")) return scale(-0.10);
      return value;
    case "D03":
      if (role.includes("transport") && role.includes("inlet_pressure")) return scale(0.25);
      if (role.includes("transport") && role.includes("outlet_pressure")) return scale(-0.15);
      if (role.includes("transport") && role.includes("flow")) return scale(-0.20);
      if (role.includes("transport") && role.includes("current")) return scale(0.12);
      if (role.includes("transport") && (role.includes("duration") || role.includes("cycle"))) return scale(0.35);
      return value;
    case "D04":
      if (role.includes("pulse") && (role.includes("feedback") || role.includes("response"))) return 0;
      if (role.includes("pressure_recovery")) return 0;
      return value;
    default:
      return value;
  }
}

function scenarioFactor(scenario, sampleTime) {
  if (scenario.phase === "hold") return 1;
  if (scenario.phase === "normal") return 0;
  const elapsed = Math.max(0, (sampleTime - scenario.activatedAt) / 1000);
  if (scenario.phase === "recovery") return Math.max(0, 1 - elapsed / 180);
  return Math.min(1, elapsed / 120);
}

function envelope(rows, body, status) {
  const pageSize = Math.min(1000, Math.max(1, Number(body.pageSize || body.limit || 1000)));
  const currPage = Math.max(1, Number(body.currPage || 1));
  const offset = (currPage - 1) * pageSize;
  const list = rows.slice(offset, offset + pageSize);
  return {
    ...status,
    data: {
      totalCount: rows.length,
      pageSize,
      currPage,
      totalPage: Math.max(1, Math.ceil(rows.length / pageSize)),
      list,
    },
  };
}

function parseBusinessTime(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
    ? `${text.replace(" ", "T")}+08:00`
    : text;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatBusinessTime(date) {
  return BUSINESS_TIME_FORMATTER.format(date).replace("T", " ");
}

function deterministicWave(seed, timestamp) {
  let hash = 2166136261;
  for (const character of String(seed)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return Math.sin(timestamp / 45_000 + (hash >>> 0) / 0xffffffff * Math.PI * 2);
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function simulatorError(code, message) {
  return Object.assign(new Error(message), { code });
}
