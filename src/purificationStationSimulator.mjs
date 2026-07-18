import { TagRegistry } from "./tagRegistry.mjs";
import { clamp, round, stableWave } from "./utils.mjs";

const DEVICE_OFFSETS = Object.freeze({
  process: 0,
  fan: 100,
  alumina: 200,
  bagFilter: 300,
  reactor: 400,
  lime: 500,
  recycleAsh: 600,
  cems: 700,
  instrumentAir: 800,
});

const BAOTOU_CUSTOMER_SIGNAL_TAGS = Object.freeze({
  process: [
    ["pot_series_current", "系列电流", "kA"],
    ["pot_cell_voltage", "槽电压", "V"],
    ["pot_electrolyte_temperature", "电解质温度", "degC"],
    ["pot_superheat", "过热度", "degC"],
    ["pot_operation_event", "出铝/换极/阳极效应事件", "event", "u16"],
    ["pot_3_pressure", "3#槽支烟管静压", "Pa"],
    ["pot_7_pressure", "7#槽支烟管静压", "Pa"],
    ["pot_3_flow_deviation", "3#槽风量偏差", "%"],
    ["pot_7_flow_deviation", "7#槽风量偏差", "%"],
    ["pot_3_valve", "3#槽烟阀开度", "%", "f32", "rw"],
    ["pot_7_valve", "7#槽烟阀开度", "%", "f32", "rw"],
    ["pot_capture_rate", "槽群烟气捕集率", "%"],
    ["system_duct_pressure_drop", "系统管网压差", "Pa"],
    ["system_total_flow", "系统总风量", "m3/h"],
    ["system_valve_state", "系统阀门与旁路状态", "state", "u16"],
    ["system_equipment_state", "设备启停与清灰排灰状态", "state", "u16"],
  ],
  reactor: [
    ...[1, 2, 3, 4].map((index) => [`reactor_${index}_gas_load`, `${index}#反应器烟气负荷`, "m3/h"]),
    ...[1, 2, 3, 4].map((index) => [`reactor_${index}_feed`, `${index}#反应器投料量`, "t/h"]),
    ["alumina_inlet_hf", "反应器入口HF", "mg/m3"],
    ["alumina_inlet_temperature", "反应器入口温度", "degC"],
    ["reactor_2_static_pressure", "2#反应器静压", "Pa"],
    ["reactor_2_valve", "2#反应器出口阀位", "%", "f32", "rw"],
    ["reactor_4_valve", "4#反应器出口阀位", "%", "f32", "rw"],
    ["laboratory_fluoride_rate", "化验载氟率", "%"],
    ["laboratory_sample_age_hours", "载氟率化验样本时长", "h"],
    ["desulfurization_inlet_so2", "脱硫塔入口SO2", "mg/m3"],
    ["desulfurization_outlet_so2", "脱硫塔出口SO2", "mg/m3"],
    ["desulfurization_inlet_dry_flow", "入口标态干烟气量", "Nm3/h"],
    ["desulfurization_outlet_dry_flow", "出口标态干烟气量", "Nm3/h"],
    ["spray_water_flow", "喷水量", "t/h", "f32", "rw"],
    ["circulating_ash_flow", "循环灰量", "t/h"],
    ["desulfurization_ca_s_ratio", "Ca/S", "ratio"],
    ["desulfurization_reagent_activity", "脱硫剂活性", "%"],
    ["tower_inlet_temperature", "脱硫塔入口温度", "degC"],
    ["tower_outlet_temperature", "脱硫塔出口温度", "degC"],
    ["desulfurization_dewpoint_margin", "脱硫露点裕度", "degC"],
    ["tower_pressure_drop", "脱硫塔压差", "Pa"],
    ["desulfurization_tower_resistance", "脱硫塔阻力", "Pa"],
  ],
  fan: [
    ["main_fan_load", "主排烟机负载率", "%"],
    ["fan_frequency", "主排烟机频率", "Hz", "f32", "rw"],
    ["fan_damper_opening", "主排烟机风门开度", "%", "f32", "rw"],
    ["fan_total_pressure", "主排烟机全压", "Pa"],
    ["motor_power", "主排烟机实测功率", "kW"],
    ["motor_load_rate", "主排烟机电机负载率", "%"],
    ["fan_efficiency", "主排烟机效率", "%"],
    ["fan_surge_margin", "主排烟机喘振裕度", "%"],
    ["fan_vibration", "主排烟机振动", "mm/s"],
    ["fan_bearing_temperature", "主排烟机轴承温度", "degC"],
    ["fan_curve_status", "风机性能曲线状态", "state", "u16"],
  ],
  bagFilter: [
    ["hf_filter_average_pressure_drop", "脱氟除尘器压差", "Pa"],
    ["so2_filter_average_pressure_drop", "脱硫除尘器压差", "Pa"],
    ["filter_pressure_drop", "除尘器压差", "Pa"],
    ["hf_outlet_particulate", "脱氟出口颗粒物", "mg/m3"],
    ["bag_chamber_flow", "分室烟气量", "m3/h"],
    ["air_header_pressure", "气包压力", "MPa"],
    ["air_pressure_after_pulse", "喷吹后气包压力", "MPa"],
    ["pulse_interval", "喷吹间隔", "s", "f32", "rw"],
    ["pulse_width", "脉冲宽度", "ms", "f32", "rw"],
    ["pulse_valve_state", "脉冲阀状态", "state", "u16"],
    ["ash_hopper_state", "灰斗排灰状态", "state", "u16"],
    ["bag_dewpoint_margin", "除尘器露点裕度", "degC"],
    ["pulse_pressure_recovery_rate", "喷吹压差恢复率", "%"],
  ],
});

export function createPurificationStationSimulator(config) {
  return new PurificationStationSimulator(config);
}

export class PurificationStationSimulator {
  constructor(config) {
    if (config?.domain !== "purification") {
      throw vplcError("VPLC_DOMAIN_UNSUPPORTED", `Unsupported purification domain: ${config?.domain}`);
    }
    if (!Array.isArray(config.lines) || config.lines.length < 1) {
      throw vplcError("VPLC_CONFIGURATION_INVALID", "Purification virtual PLC requires at least one line");
    }
    this.config = config;
    this.domain = config.domain;
    this.station = config.station;
    this.protocol = {
      ...(config.protocols?.modbusTcp || {}),
      host: process.env.VPLC_HOST || config.protocols?.modbusTcp?.host || "127.0.0.1",
      port: Number(process.env.VPLC_MODBUS_PORT || config.protocols?.modbusTcp?.port || 15020),
    };
    this.registry = new TagRegistry({
      protocol: this.protocol,
      onWrite: (tag, value) => this.handleExternalWrite(tag, value),
    });
    this.seconds = 0;
    this.scenarioId = "HOLD";
    this.processQuality = "GOOD";
    this.capabilityAvailability = "AVAILABLE";
    this.devices = new Map();
    this.lines = config.lines.map((definition, index) => this.createLine(definition, index));
    this.tick(1);
  }

  createLine(definition, index) {
    const registerBase = Number(definition.registerBase || index * 1000 + 1);
    const line = {
      ...definition,
      registerBase,
      loadFactor: 1,
      bagLeak: false,
      cemsQuality: "GOOD",
      process: initialLineProcess(definition),
      deviceIds: {},
    };
    for (const [kind, offset] of Object.entries(DEVICE_OFFSETS)) {
      const device = createDevice(line, kind, registerBase + offset);
      line.deviceIds[kind] = device.id;
      this.devices.set(device.id, device);
      this.registerDeviceTags(device);
    }
    return line;
  }

  registerDeviceTags(device) {
    const common = {
      deviceId: device.id,
      deviceName: device.name,
      deviceTypeCode: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      unitId: device.unitId,
    };
    const add = (offset, parameterCode, parameterName, options = {}) => this.registry.addTag({
      ...common,
      parameterCode,
      parameterName,
      unit: options.unit || "",
      dataType: options.dataType || "u16",
      readWrite: options.readWrite || "r",
      address: device.registerBase + offset,
      isExtension: options.isExtension,
      value: options.value,
      remark: options.remark || `${device.lineName}；研发虚拟PLC点位`,
    });
    const float = (offset, code, name, unit, options = {}) =>
      add(offset, code, name, { dataType: "f32", unit, ...options });

    if (device.kind === "process") {
      float(0, "potlineLoad", "电解系列负荷", "%");
      float(2, "gasDemand", "烟气需求量", "m3/h");
      float(4, "gasFlow", "净化处理烟气量", "m3/h");
      float(6, "collectionEfficiency", "集气效率", "%");
      float(8, "inletHf", "入口HF浓度", "mg/Nm3");
      float(10, "inletSo2", "入口SO2浓度", "mg/Nm3");
      float(12, "inletDust", "入口颗粒物浓度", "mg/Nm3");
      float(14, "outletHf", "出口HF浓度", "mg/Nm3");
      float(16, "outletSo2", "出口SO2浓度", "mg/Nm3");
      float(18, "outletDust", "出口颗粒物浓度", "mg/Nm3");
      float(20, "totalPower", "净化线总功率", "kW");
      float(22, "electricity", "净化线累计电量", "kWh");
      add(24, "dataQuality", "净化线数据质量", { isExtension: true });
      add(25, "capabilityAvailability", "净化线能力可用性", { isExtension: true });
      add(26, "lineRunStatus", "净化线运行状态");
      this.registerBaotouCustomerSignals(device, add, float);
      return;
    }

    if (device.kind === "fan") {
      add(0, "runStatus", "主排风机运行状态");
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "主排风机故障状态");
      float(3, "motorPower", "主排风机有功功率", "kW");
      float(5, "motorOutputFrequency", "主排风机频率设定/反馈", "Hz", { readWrite: "rw" });
      float(7, "gasFlow", "主排风机烟气流量", "m3/h");
      float(9, "ductNegativePressure", "烟道负压", "Pa");
      float(11, "vibration", "主排风机振动", "mm/s");
      float(13, "bearingTemperature", "主排风机轴承温度", "C");
      add(31, "startStopCommand", "主排风机启停命令", { readWrite: "w", isExtension: true });
      this.registerBaotouCustomerSignals(device, add, float);
      return;
    }

    if (["alumina", "lime", "recycleAsh"].includes(device.kind)) {
      const materialName = device.kind === "alumina" ? "新鲜氧化铝"
        : device.kind === "lime" ? "消石灰" : "循环灰";
      add(0, "runStatus", `${materialName}系统运行状态`);
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", `${materialName}系统故障状态`);
      float(3, "motorPower", `${materialName}系统功率`, "kW");
      float(5, "feedRate", `${materialName}实际投加量`, "kg/h");
      float(7, "feedRateSetpoint", `${materialName}投加设定`, "kg/h", { readWrite: "rw" });
      float(9, "siloLevel", `${materialName}料仓料位`, "%");
      add(31, "startStopCommand", `${materialName}系统启停命令`, { readWrite: "w", isExtension: true });
      return;
    }

    if (device.kind === "bagFilter") {
      add(0, "runStatus", "布袋除尘器运行状态");
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "布袋除尘器故障状态");
      float(3, "differentialPressure", "布袋除尘器压差", "Pa");
      float(5, "dustOutlet", "布袋出口颗粒物浓度", "mg/Nm3");
      float(7, "cleaningInterval", "反吹周期", "s");
      float(9, "pulsePressure", "反吹气压力", "MPa");
      add(11, "bagLeakStatus", "破袋状态");
      add(12, "cleaningEnabled", "反吹允许", { readWrite: "rw", value: 1 });
      add(31, "cleaningCommand", "立即反吹命令", { readWrite: "w", isExtension: true });
      this.registerBaotouCustomerSignals(device, add, float);
      return;
    }

    if (device.kind === "reactor") {
      add(0, "runStatus", "半干法反应器运行状态");
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "半干法反应器故障状态");
      float(3, "reactorTemperature", "反应器出口温度", "C");
      float(5, "dewPointMargin", "酸露点裕度", "C");
      float(7, "humidificationFlow", "增湿水流量", "t/h");
      float(9, "inletSo2", "反应器入口SO2", "mg/Nm3");
      float(11, "outletSo2", "反应器出口SO2", "mg/Nm3");
      float(13, "caSRatio", "钙硫摩尔比", "");
      float(15, "humidificationSetpoint", "增湿水设定", "t/h", { readWrite: "rw" });
      add(31, "startStopCommand", "反应器启停命令", { readWrite: "w", isExtension: true });
      this.registerBaotouCustomerSignals(device, add, float);
      return;
    }

    if (device.kind === "cems") {
      float(0, "outletHf", "CEMS出口HF", "mg/Nm3");
      float(2, "outletSo2", "CEMS出口SO2", "mg/Nm3");
      float(4, "outletDust", "CEMS出口颗粒物", "mg/Nm3");
      float(6, "oxygen", "CEMS氧含量", "%");
      float(8, "stackFlow", "烟囱标况流量", "Nm3/h");
      add(10, "dataQuality", "CEMS数据质量", { isExtension: true });
      add(11, "maintenanceStatus", "CEMS维护状态");
      return;
    }

    float(0, "headerPressure", "仪用气母管压力", "MPa");
    float(2, "dewPoint", "仪用气露点", "C");
    float(4, "airConsumption", "反吹耗气量", "Nm3/min");
    add(6, "dataQuality", "仪用气数据质量", { isExtension: true });
  }

  registerBaotouCustomerSignals(device, add, float) {
    if (device.algorithmContractProfile !== "baotou-customer-v1") return;
    const definitions = BAOTOU_CUSTOMER_SIGNAL_TAGS[device.kind] || [];
    let offset = 40;
    for (const [code, name, unit, dataType = "f32", readWrite = "r"] of definitions) {
      const remark = `${device.lineName}；中铝包头六算法工程案例信号，不代表客户现场标定`;
      if (dataType === "u16") add(offset, code, name, { unit, dataType, readWrite, remark });
      else float(offset, code, name, unit, { readWrite, remark });
      offset += dataType === "u16" ? 1 : 2;
    }
    if (offset > 100) {
      throw vplcError("VPLC_REGISTER_RANGE_EXHAUSTED", `${device.id} algorithm signal span exceeds its reserved register block`);
    }
  }

  handleExternalWrite(tag, value) {
    const device = this.devices.get(tag.deviceId);
    if (!device) return;
    if (tag.parameterCode === "startStopCommand") {
      this.applyCommand(device.id, Number(value) === 2 ? "stop" : "start");
    } else if (tag.parameterCode === "motorOutputFrequency" && device.kind === "fan") {
      device.frequencyHz = clamp(value, 0, 50);
      device.state = device.frequencyHz > 1 ? "running" : "stopped";
    } else if (tag.parameterCode === "feedRateSetpoint") {
      device.setpoint = clamp(value, 0, device.maximumFeedRate);
      if (device.setpoint > 0) device.state = "running";
    } else if (tag.parameterCode === "humidificationSetpoint" && device.kind === "reactor") {
      device.humidificationSetpoint = clamp(value, 0, 20);
    } else if (tag.parameterCode === "cleaningCommand" && Number(value) === 1) {
      this.applyCommand(device.id, "clean");
    } else if (tag.parameterCode === "controlMode") {
      device.controlMode = Number(value) === 0 ? 0 : 1;
    }
  }

  applyCommand(deviceId, command) {
    const device = this.devices.get(deviceId);
    if (!device) throw vplcError("VPLC_DEVICE_NOT_FOUND", `Unknown device: ${deviceId}`);
    if (command === "start") {
      device.state = "running";
      if (device.kind === "fan" && device.frequencyHz < 20) device.frequencyHz = 35;
    } else if (command === "stop") {
      device.state = "stopped";
      if (device.kind === "fan") device.frequencyHz = 0;
    } else if (command === "fault") {
      device.state = "fault";
    } else if (command === "reset") {
      device.state = device.kind === "cems" || device.kind === "process" || device.kind === "instrumentAir"
        ? "monitoring" : "running";
    } else if (command === "clean" && device.kind === "bagFilter") {
      device.cleaningPulse = true;
    } else {
      throw vplcError("VPLC_COMMAND_UNSUPPORTED", `Unsupported command ${command} for ${deviceId}`);
    }
    device.lastCommand = command;
    this.registry.recordEvent("device-command", { deviceId, command, state: device.state });
    this.tick(1);
    return device;
  }

  setScenario(scenarioId) {
    const allowed = new Set([
      "normal", "INCREASE", "DECREASE", "HOLD", "STARTUP", "SHUTDOWN",
      "FAN_FAULT", "BAG_LEAK", "CEMS_BAD", "BAD", "UNAVAILABLE",
    ]);
    if (!allowed.has(scenarioId)) throw vplcError("VPLC_SCENARIO_UNKNOWN", `Unknown scenario: ${scenarioId}`);
    this.scenarioId = scenarioId;
    this.processQuality = ["BAD", "CEMS_BAD"].includes(scenarioId) ? "BAD" : "GOOD";
    this.capabilityAvailability = scenarioId === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
    for (const [index, line] of this.lines.entries()) {
      line.bagLeak = scenarioId === "BAG_LEAK" && index === 1;
      if (line.bagLeak) line.process.bagDifferentialPressurePa = 520;
      line.cemsQuality = ["BAD", "CEMS_BAD"].includes(scenarioId) ? "BAD" : "GOOD";
      for (const deviceId of Object.values(line.deviceIds)) {
        const device = this.devices.get(deviceId);
        if (device.state === "fault") device.state = defaultDeviceState(device.kind);
      }
      const fan = this.devices.get(line.deviceIds.fan);
      if (scenarioId === "FAN_FAULT" && index === 0) fan.state = "fault";
      else if (scenarioId === "SHUTDOWN") {
        for (const deviceId of Object.values(line.deviceIds)) {
          const device = this.devices.get(deviceId);
          if (!["process", "cems", "instrumentAir"].includes(device.kind)) device.state = "stopped";
        }
        fan.frequencyHz = 0;
      } else {
        for (const deviceId of Object.values(line.deviceIds)) {
          const device = this.devices.get(deviceId);
          if (!["process", "cems", "instrumentAir"].includes(device.kind)) device.state = "running";
        }
        fan.frequencyHz = scenarioId === "STARTUP" ? 30 : Number(line.initialFanFrequencyHz || 42);
      }
    }
    this.tick(1);
    return this.getState();
  }

  tick(seconds = 1) {
    const elapsed = Math.max(1, Number(seconds) || 1);
    this.seconds += elapsed;
    for (const [index, line] of this.lines.entries()) this.updateLine(line, index, elapsed);
    return this.getState();
  }

  updateLine(line, index, elapsed) {
    const loadDelta = this.scenarioId === "INCREASE" ? 0.22 : this.scenarioId === "DECREASE" ? -0.25 : 0;
    const wave = Number(line.loadWave || 0.05) * stableWave(this.seconds, Number(line.loadPeriodSeconds || 900), index * 0.7);
    line.loadFactor = round(clamp(1 + loadDelta + wave, 0.55, 1.35), 4);
    const fan = this.devices.get(line.deviceIds.fan);
    const alumina = this.devices.get(line.deviceIds.alumina);
    const bag = this.devices.get(line.deviceIds.bagFilter);
    const reactor = this.devices.get(line.deviceIds.reactor);
    const lime = this.devices.get(line.deviceIds.lime);
    const ash = this.devices.get(line.deviceIds.recycleAsh);

    const targetFrequency = this.scenarioId === "STARTUP" ? 32
      : clamp(Number(line.initialFanFrequencyHz || 42) + (line.loadFactor - 1) * 20, 25, 50);
    if (fan.state === "running") fan.frequencyHz = approach(fan.frequencyHz, targetFrequency, 0.12, elapsed);
    const fanRatio = fan.state === "running" ? clamp(fan.frequencyHz / 50, 0, 1) : 0;
    fan.flow = round(Number(line.ratedFanFlowM3H) * fanRatio, 2);
    fan.motorPowerKw = fan.state === "running"
      ? round(Number(line.ratedFanPowerKw) * Math.max(0.12, fanRatio ** 3), 2) : 0;
    fan.negativePressurePa = round(-clamp(600 + 2200 * fanRatio ** 2, 0, 3200), 2);
    fan.vibration = fan.state === "fault" ? 12.5 : round(1.8 + fanRatio * 1.2, 2);
    fan.bearingTemperatureC = fan.state === "fault" ? 92 : round(42 + fanRatio * 25, 2);

    const demand = Number(line.baseGasFlowM3H) * line.loadFactor;
    const flowAdequacy = clamp(fan.flow / Math.max(1, demand), 0, 1.08);
    const collectionEfficiency = clamp(0.92 + flowAdequacy * 0.065, 0.82, 0.995);
    const inletHf = Number(line.inletHfMgNm3) * line.loadFactor;
    const inletSo2 = Number(line.inletSo2MgNm3) * line.loadFactor;
    const inletDust = Number(line.inletDustMgNm3) * line.loadFactor;

    alumina.actualFeedRate = alumina.state === "running"
      ? approach(alumina.actualFeedRate, alumina.setpoint * line.loadFactor, alumina.maximumFeedRate / 300, elapsed) : 0;
    lime.actualFeedRate = lime.state === "running"
      ? approach(lime.actualFeedRate, lime.setpoint * line.loadFactor, lime.maximumFeedRate / 300, elapsed) : 0;
    ash.actualFeedRate = ash.state === "running"
      ? approach(ash.actualFeedRate, ash.setpoint * line.loadFactor, ash.maximumFeedRate / 300, elapsed) : 0;
    for (const material of [alumina, lime, ash]) {
      material.motorPowerKw = material.state === "running"
        ? round(Number(material.ratedPowerKw) * clamp(material.actualFeedRate / Math.max(1, material.maximumFeedRate), 0.2, 1), 2) : 0;
      material.siloLevel = round(clamp(material.siloLevel - material.actualFeedRate * elapsed / 3_600_000, 5, 95), 3);
    }

    if (bag.cleaningPulse) {
      line.process.bagDifferentialPressurePa = Math.max(520, line.process.bagDifferentialPressurePa - 260);
      bag.cleaningPulse = false;
      this.registry.recordEvent("bag-cleaning", { lineId: line.id, deviceId: bag.id });
    }
    const bagTarget = line.bagLeak ? 360 : 650 + line.loadFactor * 430;
    line.process.bagDifferentialPressurePa = approach(
      line.process.bagDifferentialPressurePa,
      bagTarget,
      line.bagLeak ? 4 : 0.5,
      elapsed,
    );
    const aluminaRatio = clamp(alumina.actualFeedRate / Math.max(1, Number(line.nominalAluminaFeedKgH)), 0, 1.5);
    const limeRatio = clamp(lime.actualFeedRate / Math.max(1, Number(line.nominalLimeFeedKgH)), 0, 1.5);
    const adsorptionEfficiency = clamp(0.72 + aluminaRatio * 0.2, 0.3, 0.98);
    const desulfurizationEfficiency = clamp(
      Number(line.baseSo2RemovalEfficiency || 0.45) + limeRatio * 0.35,
      0.2,
      0.97,
    );
    const bagEfficiency = line.bagLeak ? 0.48 : 0.985;
    const outletHf = inletHf * (1 - adsorptionEfficiency * collectionEfficiency);
    const outletSo2 = inletSo2 * (1 - desulfurizationEfficiency * collectionEfficiency);
    const outletDust = inletDust * (1 - bagEfficiency * collectionEfficiency);
    reactor.humidificationFlow = reactor.state === "running"
      ? approach(reactor.humidificationFlow, reactor.humidificationSetpoint * line.loadFactor, 0.05, elapsed) : 0;
    reactor.temperatureC = round(clamp(118 - reactor.humidificationFlow * 1.8, 72, 135), 2);
    reactor.dewPointMarginC = round(reactor.temperatureC - 68 - inletSo2 / 250, 2);

    const process = line.process;
    process.potlineLoadPercent = round(line.loadFactor * 100, 2);
    process.gasDemandM3H = round(demand, 2);
    process.gasFlowM3H = fan.flow;
    process.collectionEfficiencyPercent = round(collectionEfficiency * 100, 3);
    process.inletHfMgNm3 = round(inletHf, 3);
    process.inletSo2MgNm3 = round(inletSo2, 3);
    process.inletDustMgNm3 = round(inletDust, 3);
    process.outletHfMgNm3 = round(outletHf, 3);
    process.outletSo2MgNm3 = round(outletSo2, 3);
    process.outletDustMgNm3 = round(outletDust, 3);
    process.totalPowerKw = round(
      fan.motorPowerKw + alumina.motorPowerKw + lime.motorPowerKw + ash.motorPowerKw
        + (bag.state === "running" ? Number(bag.ratedPowerKw) : 0)
        + (reactor.state === "running" ? Number(reactor.ratedPowerKw) : 0),
      2,
    );
    process.electricityKwh = round(process.electricityKwh + process.totalPowerKw * elapsed / 3600, 4);
    process.instrumentAirPressureMpa = round(clamp(0.72 - process.bagDifferentialPressurePa / 20_000, 0.42, 0.75), 3);
    process.instrumentAirConsumptionNm3Min = round(18 + line.loadFactor * 10, 2);
    this.syncLine(line);
  }

  syncLine(line) {
    const process = line.process;
    const quality = this.processQuality === "GOOD" ? "Good" : "Bad";
    const valuesByKind = {
      process: {
        potlineLoad: process.potlineLoadPercent,
        gasDemand: process.gasDemandM3H,
        gasFlow: process.gasFlowM3H,
        collectionEfficiency: process.collectionEfficiencyPercent,
        inletHf: process.inletHfMgNm3,
        inletSo2: process.inletSo2MgNm3,
        inletDust: process.inletDustMgNm3,
        outletHf: process.outletHfMgNm3,
        outletSo2: process.outletSo2MgNm3,
        outletDust: process.outletDustMgNm3,
        totalPower: process.totalPowerKw,
        electricity: process.electricityKwh,
        dataQuality: quality === "Good" ? 1 : 0,
        capabilityAvailability: this.capabilityAvailability === "AVAILABLE" ? 1 : 0,
        lineRunStatus: process.gasFlowM3H > 1 ? 1 : 2,
      },
      fan: {
        runStatus: statusCode(this.devices.get(line.deviceIds.fan)),
        controlMode: this.devices.get(line.deviceIds.fan).controlMode,
        errorStatus: this.devices.get(line.deviceIds.fan).state === "fault" ? 1 : 0,
        motorPower: this.devices.get(line.deviceIds.fan).motorPowerKw,
        motorOutputFrequency: this.devices.get(line.deviceIds.fan).frequencyHz,
        gasFlow: process.gasFlowM3H,
        ductNegativePressure: this.devices.get(line.deviceIds.fan).negativePressurePa,
        vibration: this.devices.get(line.deviceIds.fan).vibration,
        bearingTemperature: this.devices.get(line.deviceIds.fan).bearingTemperatureC,
      },
      bagFilter: {
        runStatus: statusCode(this.devices.get(line.deviceIds.bagFilter)),
        controlMode: this.devices.get(line.deviceIds.bagFilter).controlMode,
        errorStatus: this.devices.get(line.deviceIds.bagFilter).state === "fault" ? 1 : 0,
        differentialPressure: process.bagDifferentialPressurePa,
        dustOutlet: process.outletDustMgNm3,
        cleaningInterval: Number(line.cleaningIntervalSeconds || 180),
        pulsePressure: process.instrumentAirPressureMpa,
        bagLeakStatus: line.bagLeak ? 1 : 0,
        cleaningEnabled: 1,
      },
      reactor: {
        runStatus: statusCode(this.devices.get(line.deviceIds.reactor)),
        controlMode: this.devices.get(line.deviceIds.reactor).controlMode,
        errorStatus: this.devices.get(line.deviceIds.reactor).state === "fault" ? 1 : 0,
        reactorTemperature: this.devices.get(line.deviceIds.reactor).temperatureC,
        dewPointMargin: this.devices.get(line.deviceIds.reactor).dewPointMarginC,
        humidificationFlow: this.devices.get(line.deviceIds.reactor).humidificationFlow,
        inletSo2: process.inletSo2MgNm3,
        outletSo2: process.outletSo2MgNm3,
        caSRatio: clamp(this.devices.get(line.deviceIds.lime).actualFeedRate / Math.max(1, Number(line.nominalLimeFeedKgH)), 0, 2),
        humidificationSetpoint: this.devices.get(line.deviceIds.reactor).humidificationSetpoint,
      },
      cems: {
        outletHf: process.outletHfMgNm3,
        outletSo2: process.outletSo2MgNm3,
        outletDust: process.outletDustMgNm3,
        oxygen: 8 + 0.4 * stableWave(this.seconds, 700, 0.3),
        stackFlow: process.gasFlowM3H,
        dataQuality: line.cemsQuality === "GOOD" ? 1 : 0,
        maintenanceStatus: line.cemsQuality === "GOOD" ? 0 : 1,
      },
      instrumentAir: {
        headerPressure: process.instrumentAirPressureMpa,
        dewPoint: -42 + 2 * stableWave(this.seconds, 1200, 0.2),
        airConsumption: process.instrumentAirConsumptionNm3Min,
        dataQuality: quality === "Good" ? 1 : 0,
      },
    };
    for (const materialKind of ["alumina", "lime", "recycleAsh"]) {
      const device = this.devices.get(line.deviceIds[materialKind]);
      valuesByKind[materialKind] = {
        runStatus: statusCode(device),
        controlMode: device.controlMode,
        errorStatus: device.state === "fault" ? 1 : 0,
        motorPower: device.motorPowerKw,
        feedRate: device.actualFeedRate,
        feedRateSetpoint: device.setpoint,
        siloLevel: device.siloLevel,
      };
    }
    for (const [kind, values] of Object.entries(valuesByKind)) {
      const deviceId = line.deviceIds[kind];
      for (const [code, value] of Object.entries(values)) {
        this.registry.setCodeValue(deviceId, code, value, {
          quality: kind === "cems" && line.cemsQuality !== "GOOD" ? "Bad" : quality,
        });
      }
    }
    this.syncBaotouCustomerSignals(line);
  }

  syncBaotouCustomerSignals(line) {
    if (line.algorithmContractProfile !== "baotou-customer-v1") return;
    const process = line.process;
    const fan = this.devices.get(line.deviceIds.fan);
    const alumina = this.devices.get(line.deviceIds.alumina);
    const lime = this.devices.get(line.deviceIds.lime);
    const ash = this.devices.get(line.deviceIds.recycleAsh);
    const reactor = this.devices.get(line.deviceIds.reactor);
    const bag = this.devices.get(line.deviceIds.bagFilter);
    const flowQuarter = process.gasFlowM3H / 4;
    const feedQuarterTh = alumina.actualFeedRate / 4_000;
    const fanLoad = clamp(fan.motorPowerKw / Math.max(1, Number(fan.ratedPowerKw)) * 100, 0, 120);
    const pulseRecovery = line.bagLeak ? 3 : 14 + 2 * stableWave(this.seconds, 300, 0.4);
    const valuesByKind = {
      process: {
        pot_series_current: 330 + 3 * stableWave(this.seconds, 900, 0.2),
        pot_cell_voltage: 4.18 + 0.04 * stableWave(this.seconds, 720, 0.6),
        pot_electrolyte_temperature: 960 + 3 * stableWave(this.seconds, 1_200, 0.5),
        pot_superheat: 12 + 1.5 * stableWave(this.seconds, 1_000, 0.8),
        pot_operation_event: 0,
        pot_3_pressure: fan.negativePressurePa * 0.92,
        pot_7_pressure: fan.negativePressurePa * 1.04,
        pot_3_flow_deviation: -2.2 + stableWave(this.seconds, 480, 0.1),
        pot_7_flow_deviation: 2.4 + stableWave(this.seconds, 520, 0.9),
        pot_3_valve: 64,
        pot_7_valve: 67,
        pot_capture_rate: process.collectionEfficiencyPercent,
        system_duct_pressure_drop: Math.abs(fan.negativePressurePa) + process.bagDifferentialPressurePa,
        system_total_flow: process.gasFlowM3H,
        system_valve_state: 1,
        system_equipment_state: process.gasFlowM3H > 1 ? 1 : 0,
      },
      reactor: {
        reactor_1_gas_load: flowQuarter * 0.98,
        reactor_2_gas_load: flowQuarter * 1.02,
        reactor_3_gas_load: flowQuarter * 1.01,
        reactor_4_gas_load: flowQuarter * 0.99,
        reactor_1_feed: feedQuarterTh * 0.98,
        reactor_2_feed: feedQuarterTh * 1.02,
        reactor_3_feed: feedQuarterTh * 1.01,
        reactor_4_feed: feedQuarterTh * 0.99,
        alumina_inlet_hf: process.inletHfMgNm3,
        alumina_inlet_temperature: 118 + 2 * stableWave(this.seconds, 800, 0.3),
        reactor_2_static_pressure: fan.negativePressurePa * 0.72,
        reactor_2_valve: 62,
        reactor_4_valve: 65,
        laboratory_fluoride_rate: 0.82 + 0.02 * stableWave(this.seconds, 1_800, 0.1),
        laboratory_sample_age_hours: 24,
        desulfurization_inlet_so2: process.inletSo2MgNm3,
        desulfurization_outlet_so2: process.outletSo2MgNm3,
        desulfurization_inlet_dry_flow: process.gasFlowM3H * 0.96,
        desulfurization_outlet_dry_flow: process.gasFlowM3H * 0.94,
        spray_water_flow: reactor.humidificationFlow,
        circulating_ash_flow: ash.actualFeedRate / 1_000,
        desulfurization_ca_s_ratio: lime.actualFeedRate / Math.max(1, Number(line.nominalLimeFeedKgH)),
        desulfurization_reagent_activity: 92,
        tower_inlet_temperature: 135 + 2 * stableWave(this.seconds, 900, 0.4),
        tower_outlet_temperature: reactor.temperatureC,
        desulfurization_dewpoint_margin: reactor.dewPointMarginC,
        tower_pressure_drop: 620 + line.loadFactor * 120,
        desulfurization_tower_resistance: 620 + line.loadFactor * 120,
      },
      fan: {
        main_fan_load: fanLoad,
        fan_frequency: fan.frequencyHz,
        fan_damper_opening: 78,
        fan_total_pressure: Math.abs(fan.negativePressurePa) + 1_200,
        motor_power: fan.motorPowerKw,
        motor_load_rate: fanLoad,
        fan_efficiency: 81 - Math.abs(fan.frequencyHz - 43) * 0.35,
        fan_surge_margin: 24 - Math.max(0, 35 - fan.frequencyHz) * 0.4,
        fan_vibration: fan.vibration,
        fan_bearing_temperature: fan.bearingTemperatureC,
        fan_curve_status: 1,
      },
      bagFilter: {
        hf_filter_average_pressure_drop: process.bagDifferentialPressurePa * 0.96,
        so2_filter_average_pressure_drop: process.bagDifferentialPressurePa * 1.04,
        filter_pressure_drop: process.bagDifferentialPressurePa,
        hf_outlet_particulate: process.outletDustMgNm3,
        bag_chamber_flow: flowQuarter,
        air_header_pressure: process.instrumentAirPressureMpa,
        air_pressure_after_pulse: Math.max(0, process.instrumentAirPressureMpa - 0.06),
        pulse_interval: Number(line.cleaningIntervalSeconds || 180),
        pulse_width: 110,
        pulse_valve_state: bag.state === "running" ? 1 : 0,
        ash_hopper_state: ash.state === "running" ? 1 : 0,
        bag_dewpoint_margin: reactor.dewPointMarginC,
        pulse_pressure_recovery_rate: pulseRecovery,
      },
    };
    for (const [kind, values] of Object.entries(valuesByKind)) {
      const deviceId = line.deviceIds[kind];
      for (const [code, value] of Object.entries(values)) {
        this.registry.setCodeValue(deviceId, code, value, { quality: this.processQuality === "GOOD" ? "Good" : "Bad" });
      }
    }
  }

  readRegisters(unitId, address, quantity) { return this.registry.readRegisters(unitId, address, quantity); }
  writeRegisters(unitId, address, values) { return this.registry.writeRegisters(unitId, address, values); }
  getTags(filters) { return this.registry.listTags(filters); }
  getTag(id) {
    const tag = this.registry.getTag(id);
    if (!tag) throw vplcError("VPLC_TAG_NOT_FOUND", `Unknown tag: ${id}`);
    return tag;
  }
  writeTag(id, value) { return this.registry.setValue(id, value, { source: "external" }); }
  getPointTable() { return this.registry.exportPointTable(); }
  getDeviceNameplates() {
    return [...this.devices.values()].map((device) => ({
      deviceName: device.name,
      deviceType: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      ratedPowerKw: device.ratedPowerKw || "",
      nominalFlowM3Min: device.kind === "fan" ? round(Number(device.ratedFlowM3H) / 60, 2) : "",
      ratedWaterFlowM3H: "",
      pairedCompressorId: "",
      remark: `${device.lineName}净化虚拟PLC设备设计参数`,
    }));
  }
  updateProtocol(patch = {}) {
    this.protocol = { ...this.protocol, ...patch };
    this.registry.updateProtocol(this.protocol);
    return this.protocol;
  }
  getState() {
    const lines = this.lines.map((line) => ({
      id: line.id,
      name: line.name,
      processType: line.processType,
      loadFactor: line.loadFactor,
      quality: line.cemsQuality,
      capabilityAvailability: this.capabilityAvailability,
      process: { ...line.process },
      devices: Object.fromEntries(Object.entries(line.deviceIds).map(([kind, id]) => {
        const device = this.devices.get(id);
        return [kind, {
          id,
          state: device.state,
          fault: device.state === "fault",
          lastCommand: device.lastCommand,
        }];
      })),
    }));
    return {
      domain: this.domain,
      station: this.station,
      scenarioId: this.scenarioId,
      seconds: this.seconds,
      process: {
        lineCount: lines.length,
        totalGasFlowM3H: round(lines.reduce((sum, line) => sum + line.process.gasFlowM3H, 0), 2),
        totalPowerKw: round(lines.reduce((sum, line) => sum + line.process.totalPowerKw, 0), 2),
        quality: this.processQuality,
        capabilityAvailability: this.capabilityAvailability,
      },
      summary: {
        lineCount: lines.length,
        deviceCount: this.devices.size,
        tagCount: this.registry.listTags().length,
        runningEquipment: [...this.devices.values()].filter((device) => device.state === "running").length,
        faultedEquipment: [...this.devices.values()].filter((device) => device.state === "fault").length,
      },
      lines,
      events: this.registry.events.slice(-80),
    };
  }
}

function createDevice(line, kind, registerBase) {
  const definitions = {
    process: ["净化线过程量", "PurificationProcess", "process-instrument"],
    fan: ["主排风机", "InducedDraftFan", "vfd-induced-draft-fan"],
    alumina: ["氧化铝投配系统", "AluminaDosingUnit", "variable-rate-dosing"],
    bagFilter: ["布袋除尘器", "BagFilter", "pulse-jet-bag-filter"],
    reactor: ["半干法反应器", "SemiDryReactor", "hydrated-lime-reactor"],
    lime: ["消石灰投配系统", "LimeDosingUnit", "variable-rate-dosing"],
    recycleAsh: ["循环灰系统", "RecycleAshSystem", "variable-rate-transport"],
    cems: ["烟气排放连续监测", "CemsAnalyzer", "multi-component-cems"],
    instrumentAir: ["反吹仪用气", "InstrumentAirHeader", "pressure-dewpoint"],
  };
  const [label, deviceTypeCode, modelVariant] = definitions[kind];
  const feedDefaults = {
    alumina: [line.nominalAluminaFeedKgH, line.maximumAluminaFeedKgH, 18],
    lime: [line.nominalLimeFeedKgH, line.maximumLimeFeedKgH, 12],
    recycleAsh: [line.nominalRecycleAshKgH, line.maximumRecycleAshKgH, 22],
  };
  const [setpoint = 0, maximumFeedRate = 0, ratedPowerKw = 0] = feedDefaults[kind] || [];
  return {
    id: `${line.id}-${kind}`,
    name: `${line.name}${label}`,
    lineId: line.id,
    lineName: line.name,
    kind,
    deviceTypeCode,
    modelVariant,
    algorithmContractProfile: line.algorithmContractProfile,
    unitId: Number(line.unitId || 1),
    registerBase,
    state: defaultDeviceState(kind),
    controlMode: 1,
    frequencyHz: kind === "fan" ? Number(line.initialFanFrequencyHz || 42) : 0,
    ratedFlowM3H: kind === "fan" ? Number(line.ratedFanFlowM3H) : 0,
    ratedPowerKw: kind === "fan" ? Number(line.ratedFanPowerKw)
      : kind === "bagFilter" ? Number(line.bagFilterPowerKw || 45)
        : kind === "reactor" ? Number(line.reactorPowerKw || 35) : ratedPowerKw,
    setpoint: Number(setpoint || 0),
    maximumFeedRate: Number(maximumFeedRate || setpoint || 1),
    actualFeedRate: Number(setpoint || 0),
    siloLevel: 82,
    motorPowerKw: 0,
    flow: 0,
    negativePressurePa: 0,
    vibration: 0,
    bearingTemperatureC: 25,
    cleaningPulse: false,
    humidificationSetpoint: Number(line.humidificationSetpointTh || 4.5),
    humidificationFlow: Number(line.humidificationSetpointTh || 4.5),
    temperatureC: 110,
    dewPointMarginC: 30,
    lastCommand: "",
  };
}

function initialLineProcess(line) {
  return {
    potlineLoadPercent: 100,
    gasDemandM3H: Number(line.baseGasFlowM3H),
    gasFlowM3H: 0,
    collectionEfficiencyPercent: 0,
    inletHfMgNm3: Number(line.inletHfMgNm3),
    inletSo2MgNm3: Number(line.inletSo2MgNm3),
    inletDustMgNm3: Number(line.inletDustMgNm3),
    outletHfMgNm3: Number(line.inletHfMgNm3),
    outletSo2MgNm3: Number(line.inletSo2MgNm3),
    outletDustMgNm3: Number(line.inletDustMgNm3),
    bagDifferentialPressurePa: Number(line.initialBagDifferentialPressurePa || 980),
    totalPowerKw: 0,
    electricityKwh: 0,
    instrumentAirPressureMpa: 0.65,
    instrumentAirConsumptionNm3Min: 0,
  };
}

function defaultDeviceState(kind) {
  return ["process", "cems", "instrumentAir"].includes(kind) ? "monitoring" : "running";
}

function statusCode(device) {
  if (device.state === "fault") return 0;
  if (device.state === "stopped") return 2;
  return 1;
}

function approach(current, target, ratePerSecond, elapsed) {
  const step = Math.max(0.001, ratePerSecond) * Math.max(1, elapsed);
  if (Number(current) < Number(target)) return round(Math.min(Number(target), Number(current) + step), 4);
  return round(Math.max(Number(target), Number(current) - step), 4);
}

function vplcError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
