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

const FUNCTIONAL_DEVICE_OFFSETS = Object.freeze({
  collectionTelemetry: 0,
  processMetering: 200,
  transport: 400,
  utility: 600,
});

const EXTERNAL_SEMANTIC_SOURCES = Object.freeze({
  laboratory_fluoride_rate: "lims",
  desulfurization_reagent_activity: "lims",
  fan_curve_status: "config",
});

const DERIVED_SIGNAL_ROLES = new Set([
  "pot_3_flow_deviation",
  "pot_7_flow_deviation",
  "pot_capture_rate",
  "system_duct_pressure_drop",
  "laboratory_sample_age_hours",
  "desulfurization_inlet_dry_flow",
  "desulfurization_outlet_dry_flow",
  "desulfurization_ca_s_ratio",
  "desulfurization_dewpoint_margin",
  "tower_pressure_drop",
  "desulfurization_tower_resistance",
  "main_fan_load",
  "fan_total_pressure",
  "motor_load_rate",
  "fan_efficiency",
  "fan_surge_margin",
  "hf_filter_average_pressure_drop",
  "so2_filter_average_pressure_drop",
  "filter_pressure_drop",
  "bag_dewpoint_margin",
  "pulse_pressure_recovery_rate",
]);

const DERIVED_SOURCE_ROLES = Object.freeze({
  pot_3_flow_deviation: ["pot_branch_actual_flow", "system_total_flow"],
  pot_7_flow_deviation: ["pot_branch_actual_flow", "system_total_flow"],
  pot_capture_rate: ["captured_flue_gas_flow", "system_total_flow"],
  system_duct_pressure_drop: ["fan_inlet_static_pressure", "fan_outlet_static_pressure"],
  laboratory_sample_age_hours: ["laboratory_sample_time"],
  desulfurization_inlet_dry_flow: ["flue_gas_actual_flow", "flue_gas_temperature", "flue_gas_absolute_pressure", "flue_gas_moisture"],
  desulfurization_outlet_dry_flow: ["stack_flow", "cems_temperature", "cems_pressure", "cems_moisture"],
  desulfurization_ca_s_ratio: ["lime_feed_rate", "desulfurization_inlet_so2", "desulfurization_inlet_dry_flow"],
  desulfurization_dewpoint_margin: ["tower_outlet_temperature", "desulfurization_inlet_so2", "flue_gas_moisture"],
  tower_pressure_drop: ["tower_inlet_pressure", "tower_outlet_pressure"],
  desulfurization_tower_resistance: ["tower_inlet_pressure", "tower_outlet_pressure"],
  main_fan_load: ["motor_power", "rated_fan_power"],
  fan_total_pressure: ["fan_inlet_static_pressure", "fan_outlet_static_pressure"],
  motor_load_rate: ["motor_power", "rated_fan_power"],
  fan_efficiency: ["system_total_flow", "fan_total_pressure", "motor_power"],
  fan_surge_margin: ["fan_frequency", "system_total_flow", "fan_curve_status"],
  hf_filter_average_pressure_drop: ["hf_filter_inlet_pressure", "hf_filter_outlet_pressure"],
  so2_filter_average_pressure_drop: ["so2_filter_inlet_pressure", "so2_filter_outlet_pressure"],
  filter_pressure_drop: ["filter_inlet_static_pressure", "filter_outlet_static_pressure"],
  bag_dewpoint_margin: ["collection_outlet_temperature", "flue_gas_moisture", "desulfurization_inlet_so2"],
  pulse_pressure_recovery_rate: ["air_pressure_before_pulse", "air_pressure_after_pulse_raw", "pulse_event_sequence"],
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
      functionalRegisterBase: Number(definition.functionalRegisterBase || 3001 + index * 1000),
      loadFactor: 1,
      bagLeak: false,
      cemsQuality: "GOOD",
      process: initialLineProcess(definition),
      totals: initialLineTotals(),
      deviceIds: {},
    };
    for (const [kind, offset] of Object.entries(DEVICE_OFFSETS)) {
      const device = createDevice(line, kind, registerBase + offset);
      line.deviceIds[kind] = device.id;
      this.devices.set(device.id, device);
      this.registerDeviceTags(device);
    }
    for (const [kind, offset] of Object.entries(FUNCTIONAL_DEVICE_OFFSETS)) {
      const device = createDevice(line, kind, line.functionalRegisterBase + offset);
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
      transportSource: "modbus",
      semanticSource: options.semanticSource || "plc",
      formulaVersion: options.formulaVersion,
      sourceRoles: options.sourceRoles,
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
      add(61, "fanRunStatus", "主排烟机运行状态", { isExtension: true });
      add(62, "fanControlModeStatus", "主排烟机控制模式状态", { isExtension: true });
      float(70, "fanSpeed", "主排烟机转速", "rpm", { isExtension: true });
      float(72, "fanDamperFeedback", "主排烟机风门反馈", "%", { isExtension: true });
      float(74, "fanDamperSetpoint", "主排烟机风门设定", "%", { readWrite: "rw", isExtension: true });
      float(76, "fanInletStaticPressure", "主排烟机入口静压", "Pa", { isExtension: true });
      float(78, "fanOutletStaticPressure", "主排烟机出口静压", "Pa", { isExtension: true });
      float(80, "fanMotorCurrentA", "主排烟机A相电流", "A", { isExtension: true });
      float(82, "fanMotorCurrentB", "主排烟机B相电流", "A", { isExtension: true });
      float(84, "fanMotorCurrentC", "主排烟机C相电流", "A", { isExtension: true });
      float(86, "fanMotorEnergy", "主排烟机累计电量", "kWh", { isExtension: true });
      float(88, "fanWindingTemperature", "主排烟机电机绕组温度", "degC", { isExtension: true });
      add(90, "permissiveStatus", "主排烟机控制允许", { isExtension: true });
      add(91, "interlockStatus", "主排烟机联锁状态", { isExtension: true });
      add(92, "commandRejectReason", "主排烟机命令拒绝原因", { isExtension: true });
      add(93, "commandStatus", "主排烟机命令执行状态", { isExtension: true });
      add(94, "heartbeatSequence", "主排烟机心跳序号", { isExtension: true });
      add(95, "fanInterlockReason", "主排烟机联锁原因", { isExtension: true });
      float(96, "fanFrequencyFeedback", "主排烟机频率反馈", "Hz", { isExtension: true });
      float(98, "fanFrequencySetpoint", "主排烟机频率设定", "Hz", { readWrite: "rw", isExtension: true });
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
      float(40, "feedTotal", `${materialName}累计投加量`, "kg", { isExtension: true });
      add(42, "scaleCalibrationStatus", `${materialName}计量秤校准状态`, { isExtension: true });
      add(43, "permissiveStatus", `${materialName}系统控制允许`, { isExtension: true });
      add(44, "interlockStatus", `${materialName}系统联锁状态`, { isExtension: true });
      add(45, "commandStatus", `${materialName}系统命令执行状态`, { isExtension: true });
      add(46, "heartbeatSequence", `${materialName}系统心跳序号`, { isExtension: true });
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
      float(70, "filterInletStaticPressure", "除尘器入口静压", "Pa", { isExtension: true });
      float(72, "filterOutletStaticPressure", "除尘器出口静压", "Pa", { isExtension: true });
      add(74, "pulseEventSequence", "喷吹事件序号", { isExtension: true });
      add(75, "pulseEventState", "喷吹事件状态", { isExtension: true });
      float(76, "airPressureBeforePulse", "喷吹前气包压力", "MPa", { isExtension: true });
      float(78, "airPressureAfterPulseRaw", "喷吹后气包压力原始值", "MPa", { isExtension: true });
      float(80, "pulseAirTotal", "喷吹累计气量", "Nm3", { isExtension: true });
      float(82, "ashHopperLevel", "灰斗料位", "%", { isExtension: true });
      float(84, "ashDischargeRate", "排灰瞬时量", "kg/h", { isExtension: true });
      float(86, "ashDischargeTotal", "排灰累计量", "kg", { isExtension: true });
      add(88, "commandStatus", "除尘器命令执行状态", { isExtension: true });
      add(89, "permissiveStatus", "除尘器控制允许", { isExtension: true });
      add(90, "interlockStatus", "除尘器联锁状态", { isExtension: true });
      add(91, "heartbeatSequence", "除尘器心跳序号", { isExtension: true });
      add(92, "pulseEventTimestamp", "喷吹事件时间戳", { dataType: "i32", unit: "s", isExtension: true });
      float(94, "pulseAirFlow", "喷吹瞬时气量", "Nm3/h", { isExtension: true });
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
      float(96, "reactorInletStaticPressure", "反应器入口静压", "Pa", { isExtension: true });
      float(98, "reactorOutletStaticPressure", "反应器出口静压", "Pa", { isExtension: true });
      return;
    }

    if (device.kind === "cems") {
      const cems = { semanticSource: "cems" };
      float(0, "outletHf", "CEMS出口HF", "mg/Nm3", cems);
      float(2, "outletSo2", "CEMS出口SO2", "mg/Nm3", cems);
      float(4, "outletDust", "CEMS出口颗粒物", "mg/Nm3", cems);
      float(6, "oxygen", "CEMS氧含量", "%", cems);
      float(8, "stackFlow", "烟囱标况流量", "Nm3/h", cems);
      add(10, "dataQuality", "CEMS数据质量", { ...cems, isExtension: true });
      add(11, "maintenanceStatus", "CEMS维护状态", cems);
      float(12, "cemsTemperature", "CEMS烟气温度", "degC", { ...cems, isExtension: true });
      float(14, "cemsPressure", "CEMS烟气绝对压力", "kPa", { ...cems, isExtension: true });
      float(16, "cemsMoisture", "CEMS烟气含湿量", "%", { ...cems, isExtension: true });
      add(18, "calibrationStatus", "CEMS校准状态", { ...cems, isExtension: true });
      add(19, "faultStatus", "CEMS故障状态", { ...cems, isExtension: true });
      add(20, "heartbeatSequence", "CEMS心跳序号", { ...cems, isExtension: true });
      return;
    }

    if (device.kind === "instrumentAir") {
      float(0, "headerPressure", "仪用气母管压力", "MPa");
      float(2, "dewPoint", "仪用气露点", "C");
      float(4, "airConsumption", "反吹耗气量", "Nm3/min");
      add(6, "dataQuality", "仪用气数据质量", { isExtension: true });
      add(7, "heartbeatSequence", "仪用气心跳序号", { isExtension: true });
      return;
    }

    if (device.kind === "collectionTelemetry") {
      let offset = 0;
      for (let branch = 1; branch <= 4; branch += 1) {
        const prefix = `potBranch${String(branch).padStart(2, "0")}`;
        float(offset, `${prefix}NegativePressure`, `${branch}#支烟管负压`, "Pa", { isExtension: true }); offset += 2;
        float(offset, `${prefix}Temperature`, `${branch}#支烟管烟温`, "degC", { isExtension: true }); offset += 2;
        float(offset, `${prefix}ActualFlow`, `${branch}#支烟管实际流量`, "m3/h", { isExtension: true }); offset += 2;
        float(offset, `${prefix}ValveFeedback`, `${branch}#烟阀开度反馈`, "%", { isExtension: true }); offset += 2;
        float(offset, `${prefix}ValveSetpoint`, `${branch}#烟阀开度设定`, "%", { readWrite: "rw", isExtension: true }); offset += 2;
      }
      float(40, "capturedFlueGasFlow", "有效捕集烟气量", "m3/h", { isExtension: true });
      float(42, "collectionInletTemperature", "集气入口烟温", "degC", { isExtension: true });
      float(44, "collectionOutletTemperature", "冷却段出口烟温", "degC", { isExtension: true });
      add(46, "potOperationEventCode", "槽群生产事件代码", { isExtension: true });
      add(47, "potOperationEventSequence", "槽群生产事件序号", { isExtension: true });
      add(48, "dataQuality", "槽群采集质量", { isExtension: true });
      add(49, "heartbeatSequence", "槽群采集心跳序号", { isExtension: true });
      float(50, "collectionMainDuctPressure", "集气总管负压", "Pa", { isExtension: true });
      float(52, "collectionActualFlow", "集气总风量", "m3/h", { isExtension: true });
      return;
    }

    if (device.kind === "processMetering") {
      float(0, "flueGasActualFlow", "烟气工况流量", "m3/h", { isExtension: true });
      float(2, "flueGasTemperature", "烟气温度", "degC", { isExtension: true });
      float(4, "flueGasAbsolutePressure", "烟气绝对压力", "kPa", { isExtension: true });
      float(6, "flueGasMoisture", "烟气含湿量", "%", { isExtension: true });
      float(8, "loadedAluminaSiloLevel", "载氟氧化铝仓料位", "%", { isExtension: true });
      float(10, "hfFilterInletPressure", "脱氟除尘器入口静压", "Pa", { isExtension: true });
      float(12, "hfFilterOutletPressure", "脱氟除尘器出口静压", "Pa", { isExtension: true });
      float(14, "towerInletPressure", "脱硫塔入口静压", "Pa", { isExtension: true });
      float(16, "towerOutletPressure", "脱硫塔出口静压", "Pa", { isExtension: true });
      float(18, "so2FilterInletPressure", "脱硫除尘器入口静压", "Pa", { isExtension: true });
      float(20, "so2FilterOutletPressure", "脱硫除尘器出口静压", "Pa", { isExtension: true });
      float(22, "sprayWaterPressure", "喷水母管压力", "MPa", { isExtension: true });
      float(24, "sprayWaterTotal", "喷水累计量", "t", { isExtension: true });
      float(26, "tailAshRate", "脱硫尾灰瞬时量", "kg/h", { isExtension: true });
      float(28, "tailAshTotal", "脱硫尾灰累计量", "kg", { isExtension: true });
      float(30, "hfLowVoltageEnergy", "脱氟低压累计电量", "kWh", { semanticSource: "meter", isExtension: true });
      float(32, "desulLowVoltageEnergy", "脱硫低压累计电量", "kWh", { semanticSource: "meter", isExtension: true });
      add(34, "dataQuality", "工艺计量数据质量", { isExtension: true });
      add(35, "heartbeatSequence", "工艺计量心跳序号", { isExtension: true });
      float(36, "qualifiedAluminumOutputRate", "MES合格铝产量", "t/h", { semanticSource: "mes", isExtension: true });
      float(38, "qualifiedAluminumOutputTotal", "MES合格铝累计产量", "t", { semanticSource: "mes", isExtension: true });
      float(40, "freshAluminaSiloEffectiveHeight", "新鲜氧化铝仓有效高度", "m", { semanticSource: "config", isExtension: true });
      float(42, "loadedAluminaSiloEffectiveHeight", "载氟氧化铝仓有效高度", "m", { semanticSource: "config", isExtension: true });
      float(44, "freshAluminaLevelMeters", "新鲜氧化铝仓实际料位", "m", {
        semanticSource: "edge_derived",
        formulaVersion: "baotou-silo-level-v1",
        sourceRoles: ["fresh_alumina_silo_level", "fresh_alumina_silo_effective_height"],
        isExtension: true,
      });
      float(46, "loadedAluminaLevelMeters", "载氟氧化铝仓实际料位", "m", {
        semanticSource: "edge_derived",
        formulaVersion: "baotou-silo-level-v1",
        sourceRoles: ["loaded_alumina_silo_level", "loaded_alumina_silo_effective_height"],
        isExtension: true,
      });
      float(48, "hfFilterAirFlow", "脱氟除尘器瞬时气耗", "Nm3/h", { semanticSource: "meter", isExtension: true });
      float(50, "hfFilterAirTotal", "脱氟除尘器累计气耗", "Nm3", { semanticSource: "meter", isExtension: true });
      float(52, "desulFilterAirFlow", "脱硫除尘器瞬时气耗", "Nm3/h", { semanticSource: "meter", isExtension: true });
      float(54, "desulFilterAirTotal", "脱硫除尘器累计气耗", "Nm3", { semanticSource: "meter", isExtension: true });
      float(56, "desulTowerAirFlow", "半干法脱硫塔瞬时气耗", "Nm3/h", { semanticSource: "meter", isExtension: true });
      float(58, "desulTowerAirTotal", "半干法脱硫塔累计气耗", "Nm3", { semanticSource: "meter", isExtension: true });
      return;
    }

    if (device.kind === "transport") {
      add(0, "runStatus", "粉体输送系统运行状态", { isExtension: true });
      add(1, "controlMode", "粉体输送控制模式", { readWrite: "rw", value: 1, isExtension: true });
      add(2, "errorStatus", "粉体输送故障状态", { isExtension: true });
      float(4, "transportSourceSiloLevel", "输送发送仓料位", "%", { isExtension: true });
      float(6, "transportTargetSiloLevel", "输送接收仓料位", "%", { isExtension: true });
      float(8, "transportInletPressure", "输送管线入口压力", "MPa", { isExtension: true });
      float(10, "transportOutletPressure", "输送管线出口压力", "MPa", { isExtension: true });
      float(12, "transportMaterialFlow", "输送物料瞬时量", "kg/h", { isExtension: true });
      float(14, "transportMaterialTotal", "输送物料累计量", "kg", { isExtension: true });
      float(16, "transportAirFlow", "输送空气流量", "Nm3/h", { isExtension: true });
      float(18, "transportAirTotal", "输送累计气量", "Nm3", { isExtension: true });
      float(20, "transportPumpCurrent", "输送灰泵电流", "A", { isExtension: true });
      float(22, "transportPumpPower", "输送灰泵功率", "kW", { isExtension: true });
      add(24, "transportValveState", "输送阀门状态", { isExtension: true });
      add(25, "transportBlockageSwitch", "输送堵塞开关", { isExtension: true });
      add(26, "transportBatchSequence", "输送批次序号", { isExtension: true });
      add(27, "permissiveStatus", "粉体输送控制允许", { isExtension: true });
      add(28, "interlockStatus", "粉体输送联锁状态", { isExtension: true });
      add(29, "commandStatus", "粉体输送命令执行状态", { isExtension: true });
      add(30, "dataQuality", "粉体输送数据质量", { isExtension: true });
      add(31, "heartbeatSequence", "粉体输送心跳序号", { isExtension: true });
      return;
    }

    if (device.kind === "utility") {
      add(0, "airCompressorRunStatus", "空压机运行状态", { isExtension: true });
      add(1, "airCompressorControlMode", "空压机控制模式", { isExtension: true });
      add(2, "airCompressorErrorStatus", "空压机故障状态", { isExtension: true });
      float(4, "airCompressorPower", "空压机功率", "kW", { isExtension: true });
      float(6, "airCompressorEnergy", "空压机累计电量", "kWh", { isExtension: true });
      float(8, "airCompressorOutletPressure", "空压机出口压力", "MPa", { isExtension: true });
      float(10, "airCompressorOutletFlow", "空压机出口流量", "Nm3/h", { isExtension: true });
      float(12, "airTankPressure", "储气罐压力", "MPa", { isExtension: true });
      float(14, "utilityAirHeaderPressure", "公辅气总管压力", "MPa", { isExtension: true });
      float(16, "utilityAirDewPoint", "公辅气露点", "degC", { isExtension: true });
      float(18, "utilityAirFlow", "公辅瞬时供气量", "Nm3/h", { isExtension: true });
      float(20, "utilityAirTotal", "公辅累计供气量", "Nm3", { isExtension: true });
      add(22, "circulationPumpRunStatus", "循环水泵运行状态", { isExtension: true });
      add(23, "circulationPumpControlMode", "循环水泵控制模式", { isExtension: true });
      add(24, "circulationPumpErrorStatus", "循环水泵故障状态", { isExtension: true });
      float(26, "circulationPumpPower", "循环水泵功率", "kW", { isExtension: true });
      float(28, "circulationPumpEnergy", "循环水泵累计电量", "kWh", { isExtension: true });
      float(30, "circulationWaterFlow", "循环水瞬时流量", "m3/h", { isExtension: true });
      float(32, "circulationWaterTotal", "循环水累计量", "m3", { isExtension: true });
      float(34, "circulationSupplyPressure", "循环水供水压力", "MPa", { isExtension: true });
      float(36, "circulationReturnPressure", "循环水回水压力", "MPa", { isExtension: true });
      float(38, "circulationSupplyTemperature", "循环水供水温度", "degC", { isExtension: true });
      float(40, "circulationReturnTemperature", "循环水回水温度", "degC", { isExtension: true });
      add(42, "dataQuality", "公辅数据质量", { isExtension: true });
      add(43, "maintenanceStatus", "公辅维护状态", { isExtension: true });
      add(44, "capabilityAvailability", "公辅能力可用性", { isExtension: true });
      add(45, "heartbeatSequence", "公辅心跳序号", { isExtension: true });
    }
  }

  registerBaotouCustomerSignals(device, add, float) {
    if (device.algorithmContractProfile !== "baotou-customer-v1") return;
    const definitions = BAOTOU_CUSTOMER_SIGNAL_TAGS[device.kind] || [];
    let offset = 40;
    for (const [code, name, unit, dataType = "f32", readWrite = "r"] of definitions) {
      const semanticSource = EXTERNAL_SEMANTIC_SOURCES[code]
        || (DERIVED_SIGNAL_ROLES.has(code) ? "edge_derived" : device.kind === "cems" ? "cems" : "plc");
      const formulaVersion = DERIVED_SIGNAL_ROLES.has(code) ? "baotou-functional-derived-v1" : undefined;
      const sourceRoles = DERIVED_SOURCE_ROLES[code] || [];
      const remark = `${device.lineName}；中铝包头六算法工程案例信号；语义来源=${semanticSource}；非客户标定`;
      if (dataType === "u16") {
        add(offset, code, name, { unit, dataType, readWrite, semanticSource, formulaVersion, sourceRoles, remark });
      } else {
        float(offset, code, name, unit, { readWrite, semanticSource, formulaVersion, sourceRoles, remark });
      }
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
    } else if (tag.parameterCode === "fanDamperSetpoint" && device.kind === "fan") {
      device.damperSetpoint = clamp(value, 0, 100);
      device.commandStatus = 1;
    } else if (tag.parameterCode === "fanFrequencySetpoint" && device.kind === "fan") {
      device.frequencySetpointHz = clamp(value, 0, 50);
      device.manualFrequencySetpoint = true;
      device.state = device.frequencySetpointHz > 1 ? "running" : "stopped";
      device.commandStatus = 1;
    } else if (/^potBranch\d{2}ValveSetpoint$/.test(tag.parameterCode)
      && device.kind === "collectionTelemetry") {
      const branchIndex = Number(tag.parameterCode.slice(9, 11)) - 1;
      if (branchIndex >= 0 && branchIndex < device.branchValveSetpoints.length) {
        device.branchValveSetpoints[branchIndex] = clamp(value, 0, 100);
        device.commandStatus = 1;
      }
    } else if (tag.parameterCode === "cleaningCommand" && Number(value) === 1) {
      this.applyCommand(device.id, "clean");
    } else if (tag.parameterCode === "controlMode") {
      device.controlMode = Number(value) === 0 ? 0 : 1;
      device.commandStatus = 1;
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
      device.state = isMonitoringDevice(device.kind) ? "monitoring" : "running";
    } else if (command === "clean" && device.kind === "bagFilter") {
      device.cleaningPulse = true;
    } else {
      throw vplcError("VPLC_COMMAND_UNSUPPORTED", `Unsupported command ${command} for ${deviceId}`);
    }
    device.lastCommand = command;
    device.commandStatus = 1;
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
      fan.manualFrequencySetpoint = false;
      if (scenarioId === "FAN_FAULT" && index === 0) fan.state = "fault";
      else if (scenarioId === "SHUTDOWN") {
        for (const deviceId of Object.values(line.deviceIds)) {
          const device = this.devices.get(deviceId);
          if (!isMonitoringDevice(device.kind)) device.state = "stopped";
        }
        fan.frequencyHz = 0;
      } else {
        for (const deviceId of Object.values(line.deviceIds)) {
          const device = this.devices.get(deviceId);
          if (!isMonitoringDevice(device.kind)) device.state = "running";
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
    const collection = this.devices.get(line.deviceIds.collectionTelemetry);
    const metering = this.devices.get(line.deviceIds.processMetering);
    const transport = this.devices.get(line.deviceIds.transport);
    const utility = this.devices.get(line.deviceIds.utility);

    const automaticTargetFrequency = this.scenarioId === "STARTUP" ? 32
      : clamp(Number(line.initialFanFrequencyHz || 42) + (line.loadFactor - 1) * 20, 25, 50);
    const targetFrequency = fan.manualFrequencySetpoint
      ? fan.frequencySetpointHz
      : automaticTargetFrequency;
    fan.frequencySetpointHz = targetFrequency;
    if (fan.state === "running") fan.frequencyHz = approach(fan.frequencyHz, targetFrequency, 0.12, elapsed);
    const fanRatio = fan.state === "running" ? clamp(fan.frequencyHz / 50, 0, 1) : 0;
    fan.flow = round(Number(line.ratedFanFlowM3H) * fanRatio, 2);
    fan.motorPowerKw = fan.state === "running"
      ? round(Number(line.ratedFanPowerKw) * Math.max(0.12, fanRatio ** 3), 2) : 0;
    fan.negativePressurePa = round(-clamp(600 + 2200 * fanRatio ** 2, 0, 3200), 2);
    fan.vibration = fan.state === "fault" ? 12.5 : round(1.8 + fanRatio * 1.2, 2);
    fan.bearingTemperatureC = fan.state === "fault" ? 92 : round(42 + fanRatio * 25, 2);
    fan.speedRpm = round(Number(line.ratedFanSpeedRpm || 1_480) * fanRatio, 2);
    fan.damperFeedback = approach(fan.damperFeedback, fan.damperSetpoint, 0.3, elapsed);
    fan.inletStaticPressurePa = round(fan.negativePressurePa * 0.86, 2);
    fan.outletStaticPressurePa = round(Math.abs(fan.negativePressurePa) * 0.42, 2);
    fan.motorCurrentA = fan.state === "running"
      ? round(fan.motorPowerKw * 1_000 / (Math.sqrt(3) * Number(line.lineVoltageV || 10_000) * 0.91) * 1.01, 2) : 0;
    fan.motorCurrentB = round(fan.motorCurrentA * 0.992, 2);
    fan.motorCurrentC = round(fan.motorCurrentA * 1.006, 2);
    fan.windingTemperatureC = fan.state === "fault"
      ? 118 : round(55 + fanRatio * 34, 2);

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
    line.totals.fanEnergyKwh += fan.motorPowerKw * elapsed / 3_600;
    line.totals.aluminaFeedKg += alumina.actualFeedRate * elapsed / 3_600;
    line.totals.limeFeedKg += lime.actualFeedRate * elapsed / 3_600;
    line.totals.recycleAshFeedKg += ash.actualFeedRate * elapsed / 3_600;

    const pulseWasCommanded = bag.cleaningPulse;
    if (pulseWasCommanded) {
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
    const pulseActive = pulseWasCommanded
      || (Math.floor(this.seconds) % Number(line.cleaningIntervalSeconds || 180) < elapsed);
    bag.pulseEventState = pulseActive ? 1 : 0;
    if (pulseActive) {
      bag.pulseEventSequence = (bag.pulseEventSequence + 1) % 65_536;
      bag.lastPulseTimestamp = Math.floor(Date.now() / 1_000);
      line.totals.pulseAirNm3 += process.instrumentAirConsumptionNm3Min * elapsed / 60;
    }
    const ashDischargeRate = ash.state === "running"
      ? round(ash.actualFeedRate * 0.72 + inletDust * process.gasFlowM3H / 1_000_000 * 0.18, 2) : 0;
    line.totals.ashDischargeKg += ashDischargeRate * elapsed / 3_600;
    line.totals.sprayWaterT += reactor.humidificationFlow * elapsed / 3_600;
    const tailAshRate = round(lime.actualFeedRate * 0.86 + ash.actualFeedRate * 0.08, 2);
    line.totals.tailAshKg += tailAshRate * elapsed / 3_600;
    line.totals.hfLowVoltageKwh += (
      alumina.motorPowerKw + (bag.state === "running" ? Number(bag.ratedPowerKw) * 0.55 : 0)
    ) * elapsed / 3_600;
    line.totals.desulLowVoltageKwh += (
      lime.motorPowerKw + ash.motorPowerKw + (reactor.state === "running" ? Number(reactor.ratedPowerKw) : 0)
    ) * elapsed / 3_600;

    const transportMaterialFlow = transport.state === "running" ? ashDischargeRate : 0;
    const transportAirFlow = transport.state === "running" ? round(transportMaterialFlow * 0.085 + 420, 2) : 0;
    const transportPumpPower = transport.state === "running"
      ? round(28 + transportMaterialFlow / 1_500, 2) : 0;
    line.totals.transportMaterialKg += transportMaterialFlow * elapsed / 3_600;
    line.totals.transportAirNm3 += transportAirFlow * elapsed / 3_600;
    if (transport.state === "running" && Math.floor(this.seconds / 600) > line.totals.transportBatchSequence) {
      line.totals.transportBatchSequence = Math.floor(this.seconds / 600);
    }

    const utilityAirFlow = round(process.instrumentAirConsumptionNm3Min * 60 * 1.18, 2);
    const hfFilterAirFlow = round(utilityAirFlow * 0.42, 2);
    const desulFilterAirFlow = round(utilityAirFlow * 0.35, 2);
    const desulTowerAirFlow = ["semi_dry", "combined"].includes(line.processType)
      ? round(utilityAirFlow * 0.23, 2)
      : 0;
    const qualifiedAluminumOutputRate = round(
      Number(line.qualifiedAluminumOutputRateTh || 30) * line.loadFactor,
      3,
    );
    const compressorPower = utility.state === "fault" ? 0 : round(82 + utilityAirFlow * 0.035, 2);
    const circulationWaterFlow = utility.state === "fault" ? 0 : round(680 + line.loadFactor * 120, 2);
    const circulationPumpPower = utility.state === "fault" ? 0 : round(74 + circulationWaterFlow * 0.045, 2);
    line.totals.utilityAirNm3 += utilityAirFlow * elapsed / 3_600;
    line.totals.qualifiedAluminumOutputT += qualifiedAluminumOutputRate * elapsed / 3_600;
    line.totals.hfFilterAirNm3 += hfFilterAirFlow * elapsed / 3_600;
    line.totals.desulFilterAirNm3 += desulFilterAirFlow * elapsed / 3_600;
    line.totals.desulTowerAirNm3 += desulTowerAirFlow * elapsed / 3_600;
    line.totals.utilityCompressorEnergyKwh += compressorPower * elapsed / 3_600;
    line.totals.circulationWaterM3 += circulationWaterFlow * elapsed / 3_600;
    line.totals.circulationPumpEnergyKwh += circulationPumpPower * elapsed / 3_600;

    collection.branchValveFeedbacks = collection.branchValveFeedbacks.map((feedback, branchIndex) =>
      approach(feedback, collection.branchValveSetpoints[branchIndex], 0.25, elapsed));
    metering.commandStatus = 1;
    transport.commandStatus = transport.state === "fault" ? 2 : 1;
    utility.commandStatus = utility.state === "fault" ? 2 : 1;
    line.runtime = {
      ashDischargeRate,
      tailAshRate,
      transportMaterialFlow,
      transportAirFlow,
      transportPumpPower,
      utilityAirFlow,
      qualifiedAluminumOutputRate,
      hfFilterAirFlow,
      desulFilterAirFlow,
      desulTowerAirFlow,
      compressorPower,
      circulationWaterFlow,
      circulationPumpPower,
    };
    this.syncLine(line);
  }

  syncLine(line) {
    const process = line.process;
    const quality = this.processQuality === "GOOD" ? "Good" : "Bad";
    const heartbeat = Math.floor(this.seconds) % 65_536;
    const fan = this.devices.get(line.deviceIds.fan);
    const bag = this.devices.get(line.deviceIds.bagFilter);
    const reactor = this.devices.get(line.deviceIds.reactor);
    const alumina = this.devices.get(line.deviceIds.alumina);
    const lime = this.devices.get(line.deviceIds.lime);
    const ash = this.devices.get(line.deviceIds.recycleAsh);
    const collection = this.devices.get(line.deviceIds.collectionTelemetry);
    const transport = this.devices.get(line.deviceIds.transport);
    const utility = this.devices.get(line.deviceIds.utility);
    const runtime = line.runtime || {};
    const branchWeights = [0.97, 1.01, 1.03, 0.99];
    const collectionValues = {
      capturedFlueGasFlow: process.gasFlowM3H * process.collectionEfficiencyPercent / 100,
      collectionInletTemperature: 116 + 3 * stableWave(this.seconds, 780, 0.2),
      collectionOutletTemperature: 102 + 2 * stableWave(this.seconds, 920, 0.5),
      potOperationEventCode: Math.floor(this.seconds / 1_800) % 4,
      potOperationEventSequence: Math.floor(this.seconds / 1_800),
      dataQuality: quality === "Good" ? 1 : 0,
      heartbeatSequence: heartbeat,
      collectionMainDuctPressure: fan.negativePressurePa,
      collectionActualFlow: process.gasFlowM3H,
    };
    for (let branchIndex = 0; branchIndex < 4; branchIndex += 1) {
      const prefix = `potBranch${String(branchIndex + 1).padStart(2, "0")}`;
      collectionValues[`${prefix}NegativePressure`] = fan.negativePressurePa * (0.88 + branchIndex * 0.035);
      collectionValues[`${prefix}Temperature`] = 108 + branchIndex * 0.8
        + 2 * stableWave(this.seconds, 700 + branchIndex * 40, branchIndex * 0.2);
      collectionValues[`${prefix}ActualFlow`] = process.gasFlowM3H / 4 * branchWeights[branchIndex];
      collectionValues[`${prefix}ValveFeedback`] = collection.branchValveFeedbacks[branchIndex];
      collectionValues[`${prefix}ValveSetpoint`] = collection.branchValveSetpoints[branchIndex];
    }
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
        runStatus: statusCode(fan),
        controlMode: fan.controlMode,
        errorStatus: fan.state === "fault" ? 1 : 0,
        motorPower: fan.motorPowerKw,
        motorOutputFrequency: fan.frequencyHz,
        gasFlow: process.gasFlowM3H,
        ductNegativePressure: fan.negativePressurePa,
        vibration: fan.vibration,
        bearingTemperature: fan.bearingTemperatureC,
        fanSpeed: fan.speedRpm,
        fanDamperFeedback: fan.damperFeedback,
        fanDamperSetpoint: fan.damperSetpoint,
        fanInletStaticPressure: fan.inletStaticPressurePa,
        fanOutletStaticPressure: fan.outletStaticPressurePa,
        fanMotorCurrentA: fan.motorCurrentA,
        fanMotorCurrentB: fan.motorCurrentB,
        fanMotorCurrentC: fan.motorCurrentC,
        fanMotorEnergy: round(line.totals.fanEnergyKwh, 4),
        fanWindingTemperature: fan.windingTemperatureC,
        permissiveStatus: fan.state === "fault" ? 0 : 1,
        interlockStatus: fan.state === "fault" ? 1 : 0,
        commandRejectReason: fan.state === "fault" ? 1 : 0,
        commandStatus: fan.commandStatus,
        heartbeatSequence: heartbeat,
        fanRunStatus: statusCode(fan),
        fanControlModeStatus: fan.controlMode,
        fanInterlockReason: fan.state === "fault" ? 1 : 0,
        fanFrequencyFeedback: fan.frequencyHz,
        fanFrequencySetpoint: fan.frequencySetpointHz,
      },
      bagFilter: {
        runStatus: statusCode(bag),
        controlMode: bag.controlMode,
        errorStatus: bag.state === "fault" ? 1 : 0,
        differentialPressure: process.bagDifferentialPressurePa,
        dustOutlet: process.outletDustMgNm3,
        cleaningInterval: Number(line.cleaningIntervalSeconds || 180),
        pulsePressure: process.instrumentAirPressureMpa,
        bagLeakStatus: line.bagLeak ? 1 : 0,
        cleaningEnabled: 1,
        filterInletStaticPressure: fan.negativePressurePa * 0.62,
        filterOutletStaticPressure: fan.negativePressurePa * 0.62 + process.bagDifferentialPressurePa,
        pulseEventSequence: bag.pulseEventSequence,
        pulseEventState: bag.pulseEventState,
        airPressureBeforePulse: process.instrumentAirPressureMpa,
        airPressureAfterPulseRaw: Math.max(0, process.instrumentAirPressureMpa - (bag.pulseEventState ? 0.08 : 0.015)),
        pulseAirTotal: round(line.totals.pulseAirNm3, 4),
        ashHopperLevel: clamp(46 + 8 * stableWave(this.seconds, 1_100, 0.7), 10, 90),
        ashDischargeRate: runtime.ashDischargeRate || 0,
        ashDischargeTotal: round(line.totals.ashDischargeKg, 4),
        commandStatus: bag.commandStatus,
        permissiveStatus: bag.state === "fault" ? 0 : 1,
        interlockStatus: bag.state === "fault" ? 1 : 0,
        heartbeatSequence: heartbeat,
        pulseEventTimestamp: bag.lastPulseTimestamp,
        pulseAirFlow: bag.pulseEventState ? process.instrumentAirConsumptionNm3Min * 60 : 0,
      },
      reactor: {
        runStatus: statusCode(reactor),
        controlMode: reactor.controlMode,
        errorStatus: reactor.state === "fault" ? 1 : 0,
        reactorTemperature: reactor.temperatureC,
        dewPointMargin: reactor.dewPointMarginC,
        humidificationFlow: reactor.humidificationFlow,
        inletSo2: process.inletSo2MgNm3,
        outletSo2: process.outletSo2MgNm3,
        caSRatio: clamp(lime.actualFeedRate / Math.max(1, Number(line.nominalLimeFeedKgH)), 0, 2),
        humidificationSetpoint: reactor.humidificationSetpoint,
        reactorInletStaticPressure: fan.negativePressurePa * 0.48,
        reactorOutletStaticPressure: fan.negativePressurePa * 0.48 + 340 + line.loadFactor * 75,
      },
      cems: {
        outletHf: process.outletHfMgNm3,
        outletSo2: process.outletSo2MgNm3,
        outletDust: process.outletDustMgNm3,
        oxygen: 8 + 0.4 * stableWave(this.seconds, 700, 0.3),
        stackFlow: process.gasFlowM3H,
        dataQuality: line.cemsQuality === "GOOD" ? 1 : 0,
        maintenanceStatus: line.cemsQuality === "GOOD" ? 0 : 1,
        cemsTemperature: reactor.temperatureC + 8,
        cemsPressure: 99.2 + 0.5 * stableWave(this.seconds, 1_000, 0.2),
        cemsMoisture: 6.8 + 0.4 * stableWave(this.seconds, 860, 0.6),
        calibrationStatus: line.cemsQuality === "GOOD" ? 1 : 0,
        faultStatus: line.cemsQuality === "GOOD" ? 0 : 1,
        heartbeatSequence: heartbeat,
      },
      instrumentAir: {
        headerPressure: process.instrumentAirPressureMpa,
        dewPoint: -42 + 2 * stableWave(this.seconds, 1200, 0.2),
        airConsumption: process.instrumentAirConsumptionNm3Min,
        dataQuality: quality === "Good" ? 1 : 0,
        heartbeatSequence: heartbeat,
      },
      collectionTelemetry: collectionValues,
      processMetering: {
        flueGasActualFlow: process.gasFlowM3H,
        flueGasTemperature: reactor.temperatureC + 6,
        flueGasAbsolutePressure: 99.6 + fan.negativePressurePa / 1_000,
        flueGasMoisture: 7.2 + reactor.humidificationFlow * 0.18,
        loadedAluminaSiloLevel: clamp(alumina.siloLevel - 4, 0, 100),
        hfFilterInletPressure: fan.negativePressurePa * 0.54,
        hfFilterOutletPressure: fan.negativePressurePa * 0.54 + process.bagDifferentialPressurePa * 0.96,
        towerInletPressure: fan.negativePressurePa * 0.4,
        towerOutletPressure: fan.negativePressurePa * 0.4 + 620 + line.loadFactor * 120,
        so2FilterInletPressure: fan.negativePressurePa * 0.3,
        so2FilterOutletPressure: fan.negativePressurePa * 0.3 + process.bagDifferentialPressurePa * 1.04,
        sprayWaterPressure: clamp(0.46 + reactor.humidificationFlow * 0.012, 0.4, 0.78),
        sprayWaterTotal: round(line.totals.sprayWaterT, 4),
        tailAshRate: runtime.tailAshRate || 0,
        tailAshTotal: round(line.totals.tailAshKg, 4),
        hfLowVoltageEnergy: round(line.totals.hfLowVoltageKwh, 4),
        desulLowVoltageEnergy: round(line.totals.desulLowVoltageKwh, 4),
        dataQuality: quality === "Good" ? 1 : 0,
        heartbeatSequence: heartbeat,
        qualifiedAluminumOutputRate: runtime.qualifiedAluminumOutputRate || 0,
        qualifiedAluminumOutputTotal: round(line.totals.qualifiedAluminumOutputT, 4),
        freshAluminaSiloEffectiveHeight: Number(line.freshAluminaSiloEffectiveHeightM || 10),
        loadedAluminaSiloEffectiveHeight: Number(line.loadedAluminaSiloEffectiveHeightM || 9),
        freshAluminaLevelMeters: alumina.siloLevel * Number(line.freshAluminaSiloEffectiveHeightM || 10) / 100,
        loadedAluminaLevelMeters: clamp(alumina.siloLevel - 4, 0, 100)
          * Number(line.loadedAluminaSiloEffectiveHeightM || 9) / 100,
        hfFilterAirFlow: runtime.hfFilterAirFlow || 0,
        hfFilterAirTotal: round(line.totals.hfFilterAirNm3, 4),
        desulFilterAirFlow: runtime.desulFilterAirFlow || 0,
        desulFilterAirTotal: round(line.totals.desulFilterAirNm3, 4),
        desulTowerAirFlow: runtime.desulTowerAirFlow || 0,
        desulTowerAirTotal: round(line.totals.desulTowerAirNm3, 4),
      },
      transport: {
        runStatus: statusCode(transport),
        controlMode: transport.controlMode,
        errorStatus: transport.state === "fault" ? 1 : 0,
        transportSourceSiloLevel: clamp(54 + 7 * stableWave(this.seconds, 1_300, 0.2), 10, 90),
        transportTargetSiloLevel: ash.siloLevel,
        transportInletPressure: transport.state === "running" ? 0.52 : 0,
        transportOutletPressure: transport.state === "running" ? 0.18 : 0,
        transportMaterialFlow: runtime.transportMaterialFlow || 0,
        transportMaterialTotal: round(line.totals.transportMaterialKg, 4),
        transportAirFlow: runtime.transportAirFlow || 0,
        transportAirTotal: round(line.totals.transportAirNm3, 4),
        transportPumpCurrent: (runtime.transportPumpPower || 0) * 1.68,
        transportPumpPower: runtime.transportPumpPower || 0,
        transportValveState: transport.state === "running" ? 1 : 0,
        transportBlockageSwitch: transport.state === "fault" ? 1 : 0,
        transportBatchSequence: line.totals.transportBatchSequence % 65_536,
        permissiveStatus: transport.state === "fault" ? 0 : 1,
        interlockStatus: transport.state === "fault" ? 1 : 0,
        commandStatus: transport.commandStatus,
        dataQuality: quality === "Good" ? 1 : 0,
        heartbeatSequence: heartbeat,
      },
      utility: {
        airCompressorRunStatus: utility.state === "fault" ? 0 : 1,
        airCompressorControlMode: utility.controlMode,
        airCompressorErrorStatus: utility.state === "fault" ? 1 : 0,
        airCompressorPower: runtime.compressorPower || 0,
        airCompressorEnergy: round(line.totals.utilityCompressorEnergyKwh, 4),
        airCompressorOutletPressure: utility.state === "fault" ? 0 : 0.78,
        airCompressorOutletFlow: runtime.utilityAirFlow || 0,
        airTankPressure: utility.state === "fault" ? 0 : 0.74,
        utilityAirHeaderPressure: process.instrumentAirPressureMpa,
        utilityAirDewPoint: -41 + 1.5 * stableWave(this.seconds, 1_200, 0.4),
        utilityAirFlow: runtime.utilityAirFlow || 0,
        utilityAirTotal: round(line.totals.utilityAirNm3, 4),
        circulationPumpRunStatus: utility.state === "fault" ? 0 : 1,
        circulationPumpControlMode: utility.controlMode,
        circulationPumpErrorStatus: utility.state === "fault" ? 1 : 0,
        circulationPumpPower: runtime.circulationPumpPower || 0,
        circulationPumpEnergy: round(line.totals.circulationPumpEnergyKwh, 4),
        circulationWaterFlow: runtime.circulationWaterFlow || 0,
        circulationWaterTotal: round(line.totals.circulationWaterM3, 4),
        circulationSupplyPressure: utility.state === "fault" ? 0 : 0.46,
        circulationReturnPressure: utility.state === "fault" ? 0 : 0.31,
        circulationSupplyTemperature: 28 + line.loadFactor * 1.5,
        circulationReturnTemperature: 35 + line.loadFactor * 2,
        dataQuality: quality === "Good" ? 1 : 0,
        maintenanceStatus: utility.state === "fault" ? 1 : 0,
        capabilityAvailability: this.capabilityAvailability === "AVAILABLE" ? 1 : 0,
        heartbeatSequence: heartbeat,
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
        feedTotal: round(line.totals[`${materialKind}FeedKg`], 4),
        scaleCalibrationStatus: quality === "Good" ? 1 : 0,
        permissiveStatus: device.state === "fault" ? 0 : 1,
        interlockStatus: device.state === "fault" ? 1 : 0,
        commandStatus: device.commandStatus,
        heartbeatSequence: heartbeat,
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
    collectionTelemetry: ["槽群集气采集", "PotlineCollectionTelemetry", "multi-branch-collection"],
    processMetering: ["净化工艺计量", "PurificationMeteringPanel", "process-metering-panel"],
    transport: ["粉体物料输送", "PneumaticTransportSystem", "dense-phase-conveying"],
    utility: ["空压与循环水公辅", "PurificationUtilitySystem", "air-water-utility"],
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
    frequencySetpointHz: kind === "fan" ? Number(line.initialFanFrequencyHz || 42) : 0,
    manualFrequencySetpoint: false,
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
    speedRpm: 0,
    damperSetpoint: 78,
    damperFeedback: 78,
    inletStaticPressurePa: 0,
    outletStaticPressurePa: 0,
    motorCurrentA: 0,
    motorCurrentB: 0,
    motorCurrentC: 0,
    windingTemperatureC: 25,
    cleaningPulse: false,
    pulseEventSequence: 0,
    pulseEventState: 0,
    lastPulseTimestamp: Math.floor(Date.now() / 1_000),
    commandStatus: 0,
    branchValveSetpoints: [62, 64, 66, 68],
    branchValveFeedbacks: [62, 64, 66, 68],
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

function initialLineTotals() {
  return {
    fanEnergyKwh: 0,
    aluminaFeedKg: 0,
    limeFeedKg: 0,
    recycleAshFeedKg: 0,
    pulseAirNm3: 0,
    ashDischargeKg: 0,
    sprayWaterT: 0,
    tailAshKg: 0,
    hfLowVoltageKwh: 0,
    desulLowVoltageKwh: 0,
    transportMaterialKg: 0,
    transportAirNm3: 0,
    utilityAirNm3: 0,
    qualifiedAluminumOutputT: 0,
    hfFilterAirNm3: 0,
    desulFilterAirNm3: 0,
    desulTowerAirNm3: 0,
    utilityCompressorEnergyKwh: 0,
    circulationWaterM3: 0,
    circulationPumpEnergyKwh: 0,
    transportBatchSequence: 1,
  };
}

function defaultDeviceState(kind) {
  return isMonitoringDevice(kind) ? "monitoring" : "running";
}

function isMonitoringDevice(kind) {
  return ["process", "cems", "instrumentAir", "collectionTelemetry", "processMetering", "utility"].includes(kind);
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
