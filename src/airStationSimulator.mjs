import { TagRegistry } from "./tagRegistry.mjs";
import { clamp, hashNumber, round, stableWave } from "./utils.mjs";

const COMPRESSOR_TYPES = new Set(["ScrewAirCompressor", "PistonAirCompressor", "CentrifugalAirCompressor"]);
const REFERENCE_PRESSURE_BAR = 1.01325;
const MIN_HEADER_BAR = 4.2;
const MAX_HEADER_BAR = 10.8;
const SCREW_MAX_HZ = 50;
const SWITCHABLE_TYPES = new Set(["ScrewAirCompressor", "PistonAirCompressor", "CentrifugalAirCompressor", "ColdDryer", "BlotterDryer", "CoolingPump", "CoolingTower"]);

export function createAirStationSimulator(config) {
  return new AirStationSimulator(config);
}

export class AirStationSimulator {
  constructor(config) {
    this.config = config;
    // Legacy factors expressed seconds of 1 m³/min free air per bar.
    this.effectiveAirVolumeM3 = config.runtime?.effectiveAirVolumeM3
      ?? (config.runtime?.airVesselFactor ?? 920) * REFERENCE_PRESSURE_BAR / 60;
    if (!Number.isFinite(this.effectiveAirVolumeM3) || this.effectiveAirVolumeM3 <= 0) {
      throw new RangeError("effectiveAirVolumeM3 must be a positive finite number");
    }
    this.station = config.station || { id: "virtual-air-station", name: "Virtual Air Station" };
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
    this.scenarioId = "normal";
    this.processQuality = "GOOD";
    this.capabilityAvailability = "AVAILABLE";
    this.process = {
      pressureBar: clamp(Number(config.runtime?.initialPressureBar ?? 7.15), MIN_HEADER_BAR, MAX_HEADER_BAR),
      targetPressureBar: Number(config.runtime?.targetPressureBar || 7.3),
      demandFlowM3Min: Number(config.demandProfile?.baseFlowM3Min || 180),
      airHeaderFlowM3Min: 0,
      supplyFlowM3Min: 0,
      preFlowM3Min: Number(config.demandProfile?.baseFlowM3Min || 180),
      airTotalAirActualCumulantM3: Number(config.runtime?.initialAirTotalAirActualFlow || 100000),
      dewPointC: -28,
      ambientTemperatureC: Number(config.runtime?.ambientTemperatureC || 31),
      coolingWaterFlowM3H: 0,
      coolingWaterSupplyPressureBar: 0.8,
      coolingWaterReturnPressureBar: 0.7,
      coolingWaterDifferentialPressureBar: 0.1,
      coolingWaterSupplyTemperatureC: 30,
      coolingWaterReturnTemperatureC: 34,
      totalPowerKw: 0,
      totalCurrentA: 0,
      voltageV: 380,
      electricityKwh: 0,
    };
    this.devices = new Map();
    this.lastActions = [];

    this.createDevices(config.devices || []);
    this.tick(1);
  }

  createDevices(devices) {
    for (const device of devices) {
      const runtime = createRuntimeDevice(device);
      this.devices.set(runtime.id, runtime);
      this.registerDeviceTags(runtime);
    }
  }

  registerDeviceTags(device) {
    const common = {
      deviceId: device.id,
      deviceName: device.name,
      deviceTypeCode: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      unitId: device.unitId,
    };
    const base = Number(device.registerBase || 1);

    const add = (offset, parameterCode, parameterName, options = {}) => {
      this.registry.addTag({
        ...common,
        parameterCode,
        parameterName,
        unit: options.unit || "",
        dataType: options.dataType || "u16",
        readWrite: options.readWrite || "r",
        address: base + offset,
        length: options.length,
        isExtension: options.isExtension,
        value: options.value,
        remark: options.remark,
      });
    };

    if (COMPRESSOR_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: 0, remark: "空压机控制器状态：0=故障，1=运行，2=停止，3=运行已加载，4=运行已卸载" });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1, remark: "空压机控制器模式通道：0=本地，1=远程" });
      add(2, "errorStatus", "故障状态", { remark: "空压机控制器故障汇总：0=正常，1=故障" });
      add(3, "warningStatus", "预警状态", { remark: "空压机控制器预警汇总：0=无预警，1=有预警" });
      add(5, "unitDischargePressure", "排气压力", { unit: "bar", dataType: "f32", remark: "空压机本体排气压力传感器" });
      if (supportsCompressorTargetPressure(device)) {
        add(7, "targetPressure", "目标压力", { unit: "bar", dataType: "f32", readWrite: "rw", value: device.targetPressureBar, remark: "空压机控制器压力设定通道" });
      }
      add(9, "loadPressure", "加载压力", { unit: "bar", dataType: "f32", readWrite: "rw", value: device.loadPressureBar, remark: "空压机控制器加载压力设定通道" });
      add(11, "unloadPressure", "卸载压力", { unit: "bar", dataType: "f32", readWrite: "rw", value: device.unloadPressureBar, remark: "空压机控制器卸载压力设定通道" });
      add(13, "motorCurrent", "电机电流", { unit: "A", dataType: "f32", remark: "空压机控制器电气采集值" });
      add(15, "motorPower", "电机功率", { unit: "kW", dataType: "f32", remark: "空压机控制器电气采集值" });
      if (supportsCompressorFrequency(device)) {
        add(17, "motorOutputFrequency", "输出频率", { unit: "Hz", dataType: "f32", remark: "变频器输出频率反馈" });
      }
      add(21, "accumulatedRunTime", "累计运行时间", { unit: "h", dataType: "f32", remark: "空压机控制器累计运行时间" });
      if (device.deviceTypeCode === "CentrifugalAirCompressor") {
        add(25, "IGVOpening", "IGV 开度", { unit: "%", dataType: "f32" });
        add(27, "BOVOpening", "BOV 开度", { unit: "%", dataType: "f32" });
      }
      add(31, "startStopCommand", "启停命令", { readWrite: "w", remark: "1 启动，2 停机", isExtension: true });
      add(32, "loadUnloadCommand", "加卸载命令", { readWrite: "w", remark: "1 加载，2 卸载", isExtension: true });
      return;
    }

    if (SWITCHABLE_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: switchableRunStatus(device), remark: "设备控制器状态：0=故障，1=运行，2=停止" });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1, remark: "设备控制器模式通道：0=本地，1=远程" });
      add(2, "errorStatus", "故障状态", { remark: "设备控制器故障汇总：0=正常，1=故障" });
      add(3, "warningStatus", "预警状态", { remark: "设备控制器预警汇总：0=无预警，1=有预警" });
      add(7, "accumulatedRunTime", "累计运行时间", { unit: "h", dataType: "f32", remark: "设备控制器累计运行时间" });
      if (device.deviceTypeCode === "CoolingPump") {
        add(11, "motorOutputFrequency", "输出频率", { unit: "Hz", dataType: "f32", readWrite: "rw", value: device.motorOutputFrequencyHz, isExtension: true, remark: "水泵变频器频率设定/反馈通道" });
      }
      if (device.deviceTypeCode === "CoolingTower") {
        add(9, "motorOutputFrequency", "输出频率", { unit: "Hz", dataType: "f32", readWrite: "rw", value: device.motorOutputFrequencyHz, isExtension: true, remark: "冷却塔变频器频率设定/反馈通道" });
      }
      add(31, "startStopCommand", "启停命令", { readWrite: "w", remark: "1 启动，2 停机", isExtension: true });
      return;
    }

    this.registerInstrumentTags(device, add);
  }

  registerInstrumentTags(device, add) {
    const variant = device.modelVariant;
    if (variant === "air-pressure-main") {
      add(0, "airPressure", "母管压力", { unit: "bar", dataType: "f32" });
    } else if (variant === "air-pressure-backup") {
      add(0, "airPressureBackup", "备用母管压力", { unit: "bar", dataType: "f32" });
    } else if (variant === "air-flow-main") {
      add(0, "airTotalAirActualFlow", "实际总流量", { unit: "m3/min", dataType: "f32" });
      add(2, "flowActualCumulant", "总累计流量", { unit: "m3", dataType: "f32" });
    } else if (variant === "air-flow-demand") {
      add(0, "demandAirFlow", "末端用气流量", { unit: "m3/min", dataType: "f32", isExtension: true });
    } else if (variant === "dewpoint") {
      add(0, "dewPoint", "露点", { unit: "C", dataType: "f32" });
    } else if (variant === "ambient-temperature") {
      add(0, "temperature", "温度", { unit: "C", dataType: "f32" });
    } else if (variant === "cooling-supply-pressure") {
      add(0, "coolingWaterSupplyPressure", "冷却水进水压力", { unit: "bar", dataType: "f32", isExtension: true });
    } else if (variant === "cooling-return-pressure") {
      add(0, "coolingWaterReturnPressure", "冷却水回水压力", { unit: "bar", dataType: "f32", isExtension: true });
    } else if (variant === "cooling-differential-pressure") {
      add(0, "coolingWaterDifferentialPressure", "冷却水压差", { unit: "bar", dataType: "f32", isExtension: true });
    } else if (variant === "cooling-supply-temperature") {
      add(0, "coolingWaterSupplyTemperature", "冷却水进水温度", { unit: "C", dataType: "f32", isExtension: true });
    } else if (variant === "cooling-return-temperature") {
      add(0, "coolingWaterReturnTemperature", "冷却水回水温度", { unit: "C", dataType: "f32", isExtension: true });
    } else if (variant === "cooling-water-flow") {
      add(0, "coolingWaterFlow", "循环水流量", { unit: "m3/h", dataType: "f32", isExtension: true });
    } else if (variant === "electric-meter") {
      add(0, "power", "功率", { unit: "kW", dataType: "f32" });
      add(2, "current", "电流", { unit: "A", dataType: "f32" });
      add(4, "voltage", "电压", { unit: "V", dataType: "f32" });
      add(6, "electricity", "电量", { unit: "kWh", dataType: "f32" });
    } else if (variant === "data-quality" || variant === "capability-availability") {
      // 上层系统判断，不映射为 PLC Modbus 原始点。
    } else {
      add(0, "runStatus", "运行状态");
    }
  }

  handleExternalWrite(tag, value) {
    const device = this.devices.get(tag.deviceId);
    if (!device) return;
    if (tag.parameterCode === "startStopCommand") this.applyCommand(device.id, Number(value) === 2 ? "stop" : "start");
    if (tag.parameterCode === "loadUnloadCommand") this.applyCommand(device.id, Number(value) === 2 ? "unload" : "load");
    if (tag.parameterCode === "targetPressure" && supportsCompressorTargetPressure(device)) device.targetPressureBar = clamp(value, 4.5, 9.5);
    if (tag.parameterCode === "loadPressure") device.loadPressureBar = clamp(value, 2, 9.5);
    if (tag.parameterCode === "unloadPressure") device.unloadPressureBar = clamp(value, 5.5, 10.5);
    if (tag.parameterCode === "controlMode") device.controlMode = Number(value) === 0 ? 0 : 1;
    if (tag.parameterCode === "motorOutputFrequency" && ["CoolingPump", "CoolingTower"].includes(device.deviceTypeCode)) {
      device.motorOutputFrequencyHz = clamp(value, 0, 50);
      device.state = device.motorOutputFrequencyHz > 1 ? "running" : "stopped";
    }
  }

  applyCommand(deviceId, command) {
    const device = this.devices.get(deviceId);
    if (!device) throw Object.assign(new Error(`Unknown device: ${deviceId}`), { code: "VPLC_DEVICE_NOT_FOUND" });

    if (command === "start") {
      device.online = true;
      device.fault = false;
      device.state = COMPRESSOR_TYPES.has(device.deviceTypeCode) ? "running-unloaded" : "running";
      if (["CoolingPump", "CoolingTower"].includes(device.deviceTypeCode) && Number(device.motorOutputFrequencyHz || 0) <= 1) {
        device.motorOutputFrequencyHz = 50;
      }
      device.lastCommand = "start";
    } else if (command === "stop") {
      device.state = "stopped";
      device.loaded = false;
      device.loadRate = 0;
      if (["CoolingPump", "CoolingTower"].includes(device.deviceTypeCode)) device.motorOutputFrequencyHz = 0;
      device.lastCommand = "stop";
    } else if (command === "load" && COMPRESSOR_TYPES.has(device.deviceTypeCode)) {
      if (device.state === "stopped") device.state = "running-unloaded";
      device.state = "running-loaded";
      device.loaded = true;
      device.lastCommand = "load";
    } else if (command === "unload" && COMPRESSOR_TYPES.has(device.deviceTypeCode)) {
      if (device.state !== "stopped") device.state = "running-unloaded";
      device.loaded = false;
      device.lastCommand = "unload";
    }

    // Commands can arrive between ticks. Drop the old contribution immediately.
    if (COMPRESSOR_TYPES.has(device.deviceTypeCode) && device.state !== "running-loaded") {
      device.loaded = false;
      this.process.supplyFlowM3Min = round(Math.max(0, this.process.supplyFlowM3Min - device.outletAirFlowM3Min), 2);
      device.outletAirFlowM3Min = 0;
    }
    this.registry.recordEvent("device-command", { deviceId, command, state: device.state });
    this.syncDeviceTags(device);
    return device;
  }

  setScenario(scenarioId) {
    this.scenarioId = scenarioId || "normal";
    this.processQuality = this.scenarioId === "BAD" ? "BAD" : "GOOD";
    this.capabilityAvailability = this.scenarioId === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
    if (this.scenarioId === "INCREASE" || this.scenarioId === "BAD" || this.scenarioId === "UNAVAILABLE") {
      this.process.pressureBar = 5.8;
      this.process.demandFlowM3Min = 500;
      this.process.airHeaderFlowM3Min = 400;
      this.process.supplyFlowM3Min = 400;
    } else if (this.scenarioId === "DECREASE") {
      this.process.pressureBar = 7.2;
      this.process.demandFlowM3Min = 300;
      this.process.airHeaderFlowM3Min = 450;
      this.process.supplyFlowM3Min = 450;
    } else if (this.scenarioId === "HOLD") {
      this.process.pressureBar = 6.5;
      this.process.demandFlowM3Min = 400;
      this.process.airHeaderFlowM3Min = 400;
      this.process.supplyFlowM3Min = 400;
    }
    this.updateInstruments();
    this.registry.recordEvent("scenario", { scenarioId: this.scenarioId });
    return this.getState();
  }

  tick(seconds = 1) {
    const elapsed = Math.max(1, Number(seconds) || 1);
    this.seconds += elapsed;

    this.updateDemand(elapsed);
    this.updateCompressors(elapsed);
    this.updateAirHeader(elapsed);
    this.updateCoolingWater(elapsed);
    this.updateAuxiliaryDevices(elapsed);
    this.updateInstruments();

    return this.getState();
  }

  updateDemand(elapsed = 1) {
    const profile = this.config.demandProfile || {};
    const base = Number(profile.baseFlowM3Min || 180);
    const wave = Number(profile.waveFlowM3Min || 70) * stableWave(this.seconds, Number(profile.periodSeconds || 900), 0.2);
    const fastWave = Number(profile.noiseFlowM3Min || 8) * stableWave(this.seconds, 87, 1.7);
    const scenarioDelta = this.scenarioId === "peak-demand" ? 120 : this.scenarioId === "low-demand" ? -90 : this.scenarioId === "leakage" ? 55 : 0;
    const minFlow = Number(profile.minFlowM3Min || 35);
    const maxFlow = Number(profile.maxFlowM3Min || 520);
    const targetDemand = clamp(base + wave + fastWave + scenarioDelta, minFlow, maxFlow);
    const targetPreFlow = clamp(targetDemand + 15 * stableWave(this.seconds + 120, 600, 0), Math.max(0, minFlow - 15), maxFlow + 40);
    const demandRate = Number(profile.maxDemandChangeM3MinPerSecond || 0);
    const preFlowRate = Number(profile.maxPreFlowChangeM3MinPerSecond || demandRate || 0);
    this.process.demandFlowM3Min = demandRate > 0
      ? approach(this.process.demandFlowM3Min, targetDemand, demandRate, elapsed)
      : targetDemand;
    this.process.preFlowM3Min = preFlowRate > 0
      ? approach(this.process.preFlowM3Min, targetPreFlow, preFlowRate, elapsed)
      : targetPreFlow;
  }

  updateCompressors(elapsed) {
    let supply = 0;
    let power = 0;
    let current = 0;

    for (const device of this.devices.values()) {
      if (!COMPRESSOR_TYPES.has(device.deviceTypeCode)) continue;
      this.applyCompressorAutoProtection(device);
      this.updateCompressorPhysicals(device, elapsed);
      supply += device.outletAirFlowM3Min;
      power += device.motorPowerKw;
      current += device.motorCurrentA;
      this.syncDeviceTags(device);
    }

    this.process.supplyFlowM3Min = round(supply, 2);
    this.process.totalPowerKw = round(power, 2);
    this.process.totalCurrentA = round(current, 2);
  }

  applyCompressorAutoProtection(device) {
    if (device.state === "running-loaded" && this.process.pressureBar >= device.unloadPressureBar) this.applyCommand(device.id, "unload");
    if (device.state === "running-unloaded" && this.process.pressureBar <= device.loadPressureBar && this.scenarioId === "auto-balance") this.applyCommand(device.id, "load");
    if (this.scenarioId === "compressor-fault" && device.id === "ac-centrifugal-04") {
      device.fault = true;
      device.state = "fault";
      device.loaded = false;
    }
  }

  updateCompressorPhysicals(device, elapsed) {
    const running = device.state !== "stopped" && device.state !== "fault";
    const loaded = device.state === "running-loaded";
    const pressureError = device.targetPressureBar - this.process.pressureBar;

    if (!running) {
      device.loaded = false;
      device.loadRate = approach(device.loadRate, 0, 35, elapsed);
      device.igvOpening = approach(device.igvOpening, 0, 45, elapsed);
      device.bovOpening = approach(device.bovOpening, 0, 45, elapsed);
    } else if (device.deviceTypeCode === "CentrifugalAirCompressor") {
      device.loaded = loaded;
      const desiredIgv = loaded ? clamp(42 + pressureError * 28 + this.process.demandFlowM3Min / 8, 18, 100) : 10;
      const desiredBov = loaded ? clamp((this.process.pressureBar - device.targetPressureBar) * 55, 0, 70) : 65;
      device.igvOpening = approach(device.igvOpening, desiredIgv, 22, elapsed);
      device.bovOpening = approach(device.bovOpening, desiredBov, 30, elapsed);
      device.loadRate = clamp(device.igvOpening - device.bovOpening * 0.35, loaded ? 25 : 8, loaded ? 100 : 20);
    } else if (device.modelVariant === "screw-vfd") {
      device.loaded = loaded;
      const desired = loaded ? clamp(52 + pressureError * 35 + this.process.demandFlowM3Min / 12, 35, 100) : 22;
      device.loadRate = approach(device.loadRate, desired, 30, elapsed);
    } else {
      device.loaded = loaded;
      device.loadRate = approach(device.loadRate, loaded ? 92 : running ? 24 : 0, 40, elapsed);
    }

    const vfd = supportsCompressorFrequency(device);
    device.motorOutputFrequencyHz = running && vfd ? round(clamp(22 + device.loadRate * 0.32, 20, SCREW_MAX_HZ), 2) : 0;
    // Unloaded machines still draw power but deliver no air to the header.
    const ratedFlow = Number(device.ratedFlowM3Min || 0);
    let delivered = 0;
    if (loaded) {
      if (vfd) delivered = ratedFlow * device.motorOutputFrequencyHz / SCREW_MAX_HZ;
      else if (device.modelVariant === "screw-fixed") delivered = ratedFlow;
      else delivered = ratedFlow * (device.loadRate / 100) * (0.98 + stableWave(this.seconds, 73, hashNumber(device.id) % 7) * 0.025);
    }
    device.outletAirFlowM3Min = round(delivered, 2);
    device.motorPowerKw = running ? round(Number(device.ratedPowerKw || 0) * (0.16 + device.loadRate * 0.0088), 2) : 0;
    device.motorCurrentA = running ? round(device.motorPowerKw * 1.92, 2) : 0;
    device.unitDischargePressureBar = round(this.process.pressureBar + (running ? 0.05 + device.loadRate / 900 : 0), 3);
    device.accumulatedRunTimeH += running ? elapsed / 3600 : 0;
  }

  updateAirHeader(elapsed) {
    const p = this.process;
    // Isothermal free-air balance. Convert available storage to a rate for this step.
    const flowPerBar = 60 * this.effectiveAirVolumeM3 / (REFERENCE_PRESSURE_BAR * elapsed);
    const available = p.supplyFlowM3Min + (p.pressureBar - MIN_HEADER_BAR) * flowPerBar;
    const leak = Math.max(0, Number(this.config.runtime?.leakFlowM3Min ?? 8)) + (this.scenarioId === "leakage" ? 45 : 0);
    p.actualLeakFlowM3Min = Math.min(leak, available);
    p.airHeaderFlowM3Min = Math.min(p.demandFlowM3Min, available - p.actualLeakFlowM3Min);
    p.unmetDemandFlowM3Min = p.demandFlowM3Min - p.airHeaderFlowM3Min;

    const netFlow = p.supplyFlowM3Min - p.actualLeakFlowM3Min - p.airHeaderFlowM3Min;
    p.overflowFlowM3Min = Math.max(0, netFlow - (MAX_HEADER_BAR - p.pressureBar) * flowPerBar);
    p.pressureBar = clamp(p.pressureBar + netFlow / flowPerBar, MIN_HEADER_BAR, MAX_HEADER_BAR);

    const dryersRunning = [...this.devices.values()].filter((device) => ["ColdDryer", "BlotterDryer"].includes(device.deviceTypeCode) && device.state === "running").length;
    const targetDewPoint = dryersRunning >= 2 ? -38 : dryersRunning === 1 ? -24 : 8;
    this.process.dewPointC = round(approach(this.process.dewPointC, targetDewPoint + this.process.demandFlowM3Min / 120, 1.2, elapsed), 2);
  }

  updateCoolingWater(elapsed) {
    const pumps = [...this.devices.values()].filter((device) => device.deviceTypeCode === "CoolingPump" && device.state === "running");
    const towers = [...this.devices.values()].filter((device) => device.deviceTypeCode === "CoolingTower" && device.state === "running");
    const pumpFlow = pumps.reduce((sum, device) => {
      const frequencyRatio = clamp(Number(device.motorOutputFrequencyHz || 50) / 50, 0.08, 1);
      return sum + Number(device.ratedFlowM3H || 0) * frequencyRatio;
    }, 0);
    const heatLoad = [...this.devices.values()].filter((device) => COMPRESSOR_TYPES.has(device.deviceTypeCode)).reduce((sum, device) => sum + device.motorPowerKw * 0.45, 0);
    const towerCapacity = towers.reduce((sum, device) => sum + clamp(Number(device.motorOutputFrequencyHz || 50) / 50, 0.08, 1), 0);
    const towerEffectiveness = towers.length ? clamp(towerCapacity / Math.max(1, towers.length), 0.08, 1) : 0;

    this.process.coolingWaterFlowM3H = round(approach(this.process.coolingWaterFlowM3H, pumpFlow, 80, elapsed), 2);
    this.process.coolingWaterSupplyPressureBar = round(clamp(0.55 + this.process.coolingWaterFlowM3H / 135, 0.4, 4.2), 3);
    this.process.coolingWaterReturnPressureBar = round(clamp(this.process.coolingWaterSupplyPressureBar - 0.22 - heatLoad / 1200, 0.2, 4), 3);
    this.process.coolingWaterDifferentialPressureBar = round(Math.max(0, this.process.coolingWaterSupplyPressureBar - this.process.coolingWaterReturnPressureBar), 3);
    const heatRise = clamp(heatLoad / Math.max(120, this.process.coolingWaterFlowM3H) * 5.6, 1.2, 7.5);
    const returnTarget = clamp(this.process.coolingWaterSupplyTemperatureC + heatRise, 26, 44);
    this.process.coolingWaterReturnTemperatureC = round(approach(this.process.coolingWaterReturnTemperatureC, returnTarget, 0.9, elapsed), 2);
    const heatBias = clamp(heatLoad / 900, 0, 6);
    const coolingDrop = towerEffectiveness * clamp(4 + heatLoad / 1200, 3, 9);
    const supplyTarget = clamp(this.process.ambientTemperatureC + 4 + heatBias - coolingDrop, 24, 36);
    this.process.coolingWaterSupplyTemperatureC = round(approach(this.process.coolingWaterSupplyTemperatureC, supplyTarget, 0.7, elapsed), 2);

    for (const device of this.devices.values()) {
      if (device.deviceTypeCode !== "CoolingPump") continue;
      const frequencyRatio = clamp(Number(device.motorOutputFrequencyHz || 50) / 50, 0.08, 1);
      device.coolingWaterFlowM3H = device.state === "running" ? round(Number(device.ratedFlowM3H || 0) * frequencyRatio, 2) : 0;
      this.syncDeviceTags(device);
    }
  }

  updateAuxiliaryDevices(elapsed) {
    let auxPower = 0;
    for (const device of this.devices.values()) {
      if (COMPRESSOR_TYPES.has(device.deviceTypeCode)) continue;
      if (!SWITCHABLE_TYPES.has(device.deviceTypeCode)) continue;
      const running = device.state === "running";
      const frequencyRatio = ["CoolingPump", "CoolingTower"].includes(device.deviceTypeCode)
        ? clamp(Number(device.motorOutputFrequencyHz || 50) / 50, 0.08, 1)
        : 1;
      device.motorPowerKw = running ? round(Number(device.ratedPowerKw || 0) * frequencyRatio, 2) : 0;
      device.accumulatedRunTimeH += running ? elapsed / 3600 : 0;
      auxPower += device.motorPowerKw;
      this.syncDeviceTags(device);
    }
    this.process.totalPowerKw = round(this.process.totalPowerKw + auxPower, 2);
    this.process.totalCurrentA = round(this.process.totalPowerKw * 1.92, 2);
    this.process.electricityKwh = round(this.process.electricityKwh + this.process.totalPowerKw * elapsed / 3600, 4);
    this.process.airTotalAirActualCumulantM3 += this.process.airHeaderFlowM3Min * elapsed / 60;
  }

  updateInstruments() {
    for (const device of this.devices.values()) {
      switch (device.modelVariant) {
        case "air-pressure-main":
          this.registry.setCodeValue(device.id, "airPressure", this.process.pressureBar);
          break;
        case "air-pressure-backup":
          this.registry.setCodeValue(device.id, "airPressureBackup", this.process.pressureBar + stableWave(this.seconds, 41, 0.4) * 0.025);
          break;
        case "air-flow-main":
          this.registry.setCodeValue(device.id, "airTotalAirActualFlow", this.process.airHeaderFlowM3Min);
          this.registry.setCodeValue(device.id, "flowActualCumulant", this.process.airTotalAirActualCumulantM3);
          break;
        case "air-flow-demand":
          this.registry.setCodeValue(device.id, "demandAirFlow", this.process.demandFlowM3Min);
          break;
        case "dewpoint":
          this.registry.setCodeValue(device.id, "dewPoint", this.process.dewPointC);
          break;
        case "ambient-temperature":
          this.registry.setCodeValue(device.id, "temperature", this.process.ambientTemperatureC + stableWave(this.seconds, 600, 1.2));
          break;
        case "cooling-supply-pressure":
          this.registry.setCodeValue(device.id, "coolingWaterSupplyPressure", this.process.coolingWaterSupplyPressureBar);
          break;
        case "cooling-return-pressure":
          this.registry.setCodeValue(device.id, "coolingWaterReturnPressure", this.process.coolingWaterReturnPressureBar);
          break;
        case "cooling-differential-pressure":
          this.registry.setCodeValue(device.id, "coolingWaterDifferentialPressure", this.process.coolingWaterDifferentialPressureBar);
          break;
        case "cooling-supply-temperature":
          this.registry.setCodeValue(device.id, "coolingWaterSupplyTemperature", this.process.coolingWaterSupplyTemperatureC);
          break;
        case "cooling-return-temperature":
          this.registry.setCodeValue(device.id, "coolingWaterReturnTemperature", this.process.coolingWaterReturnTemperatureC);
          break;
        case "cooling-water-flow":
          this.registry.setCodeValue(device.id, "coolingWaterFlow", this.process.coolingWaterFlowM3H);
          break;
        case "electric-meter":
          this.registry.setCodeValue(device.id, "power", this.process.totalPowerKw);
          this.registry.setCodeValue(device.id, "current", this.process.totalCurrentA);
          this.registry.setCodeValue(device.id, "voltage", this.process.voltageV + stableWave(this.seconds, 53, 0.2) * 2);
          this.registry.setCodeValue(device.id, "electricity", this.process.electricityKwh);
          break;
        case "data-quality":
          this.registry.setCodeValue(device.id, "dataQuality", this.processQuality === "GOOD" ? 1 : 0);
          break;
        case "capability-availability":
          this.registry.setCodeValue(device.id, "capabilityAvailability", this.capabilityAvailability === "AVAILABLE" ? 1 : 0);
          break;
        default:
          break;
      }
    }
  }

  syncDeviceTags(device) {
    if (COMPRESSOR_TYPES.has(device.deviceTypeCode)) {
      this.registry.setCodeValue(device.id, "runStatus", compressorRunStatus(device));
      this.registry.setCodeValue(device.id, "controlMode", device.controlMode);
      this.registry.setCodeValue(device.id, "errorStatus", device.fault ? 1 : 0);
      this.registry.setCodeValue(device.id, "warningStatus", this.process.pressureBar > device.unloadPressureBar - 0.15 ? 1 : 0);
      this.registry.setCodeValue(device.id, "unitDischargePressure", device.unitDischargePressureBar);
      this.registry.setCodeValue(device.id, "targetPressure", device.targetPressureBar);
      this.registry.setCodeValue(device.id, "loadPressure", device.loadPressureBar);
      this.registry.setCodeValue(device.id, "unloadPressure", device.unloadPressureBar);
      this.registry.setCodeValue(device.id, "motorCurrent", device.motorCurrentA);
      this.registry.setCodeValue(device.id, "motorPower", device.motorPowerKw);
      this.registry.setCodeValue(device.id, "motorOutputFrequency", device.motorOutputFrequencyHz);
      this.registry.setCodeValue(device.id, "accumulatedRunTime", device.accumulatedRunTimeH);
      this.registry.setCodeValue(device.id, "IGVOpening", device.igvOpening);
      this.registry.setCodeValue(device.id, "BOVOpening", device.bovOpening);
      this.registry.setCodeValue(device.id, "startStopCommand", device.state === "stopped" || device.state === "fault" ? 2 : 1);
      this.registry.setCodeValue(device.id, "loadUnloadCommand", device.state === "running-loaded" ? 1 : 2);
      return;
    }

    if (SWITCHABLE_TYPES.has(device.deviceTypeCode)) {
      this.registry.setCodeValue(device.id, "runStatus", switchableRunStatus(device));
      this.registry.setCodeValue(device.id, "controlMode", device.controlMode);
      this.registry.setCodeValue(device.id, "errorStatus", device.fault ? 1 : 0);
      this.registry.setCodeValue(device.id, "warningStatus", 0);
      this.registry.setCodeValue(device.id, "accumulatedRunTime", device.accumulatedRunTimeH);
      this.registry.setCodeValue(device.id, "motorOutputFrequency", device.motorOutputFrequencyHz);
      this.registry.setCodeValue(device.id, "startStopCommand", device.state === "running" ? 1 : 2);
    }
  }

  readRegisters(unitId, address, quantity) {
    return this.registry.readRegisters(unitId, address, quantity);
  }

  writeRegisters(unitId, address, values) {
    return this.registry.writeRegisters(unitId, address, values);
  }

  getTags(filters) {
    return this.registry.listTags(filters);
  }

  getTag(id) {
    const tag = this.registry.getTag(id);
    if (!tag) throw Object.assign(new Error(`Unknown tag: ${id}`), { code: "VPLC_TAG_NOT_FOUND" });
    return tag;
  }

  writeTag(id, value) {
    return this.registry.setValue(id, value, { source: "external" });
  }

  getPointTable() {
    return this.registry.exportPointTable();
  }

  getDeviceNameplates() {
    return (this.config.devices || []).map((device) => ({
      deviceName: device.name,
      deviceType: device.deviceTypeCode,
      modelVariant: device.modelVariant || "",
      ratedPowerKw: device.ratedPowerKw ?? "",
      nominalFlowM3Min: device.ratedFlowM3Min ?? "",
      ratedWaterFlowM3H: device.ratedFlowM3H ?? "",
      pairedCompressorId: device.pairedCompressorId || "",
      remark: "设备铭牌/设计参数，独立于 PLC 实时点表维护。",
    }));
  }

  updateProtocol(patch = {}) {
    this.protocol = { ...this.protocol, ...patch };
    this.registry.updateProtocol(this.protocol);
    return this.protocol;
  }

  getState() {
    const devices = [...this.devices.values()].map((device) => ({
      id: device.id,
      name: device.name,
      deviceTypeCode: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      state: device.state,
      loaded: device.loaded,
      fault: device.fault,
      loadRate: round(device.loadRate, 2),
      outletAirFlowM3Min: round(device.outletAirFlowM3Min, 2),
      motorPowerKw: round(device.motorPowerKw, 2),
      targetPressureBar: round(device.targetPressureBar, 2),
    }));

    return {
      domain: "compressed-air",
      station: this.station,
      scenarioId: this.scenarioId,
      seconds: this.seconds,
      process: {
        ...this.process,
        pressureBar: round(this.process.pressureBar, 4),
        airHeaderFlowM3Min: round(this.process.airHeaderFlowM3Min, 2),
        airTotalAirActualCumulantM3: round(this.process.airTotalAirActualCumulantM3, 4),
        quality: this.processQuality,
        capabilityAvailability: this.capabilityAvailability,
      },
      summary: {
        deviceCount: this.devices.size,
        tagCount: this.registry.listTags().length,
        compressorCount: devices.filter((device) => COMPRESSOR_TYPES.has(device.deviceTypeCode)).length,
        runningCompressors: devices.filter((device) => COMPRESSOR_TYPES.has(device.deviceTypeCode) && device.state !== "stopped" && device.state !== "fault").length,
        loadedCompressors: devices.filter((device) => COMPRESSOR_TYPES.has(device.deviceTypeCode) && device.loaded).length,
      },
      devices,
      events: this.registry.events.slice(-80),
    };
  }
}

function createRuntimeDevice(device) {
  return {
    ...device,
    state: "stopped",
    online: true,
    fault: false,
    loaded: false,
    controlMode: 1,
    loadRate: 0,
    igvOpening: 0,
    bovOpening: 0,
    outletAirFlowM3Min: 0,
    motorCurrentA: 0,
    motorPowerKw: 0,
    motorOutputFrequencyHz: 0,
    unitDischargePressureBar: 0,
    accumulatedRunTimeH: 0,
    coolingWaterFlowM3H: 0,
    targetPressureBar: Number(device.targetPressureBar || 7.3),
    loadPressureBar: Number(device.loadPressureBar || 6.9),
    unloadPressureBar: Number(device.unloadPressureBar || 7.7),
    lastCommand: "",
  };
}

function compressorRunStatus(device) {
  if (device.state === "fault") return 0;
  if (device.state === "stopped") return 2;
  if (device.state === "running-loaded") return 3;
  if (device.state === "running-unloaded") return 4;
  return 1;
}

function switchableRunStatus(device) {
  if (device.state === "fault") return 0;
  return device.state === "running" ? 1 : 2;
}

function supportsCompressorTargetPressure(device) {
  return device.deviceTypeCode === "CentrifugalAirCompressor" || device.modelVariant === "screw-vfd";
}

function supportsCompressorFrequency(device) {
  return device.modelVariant === "screw-vfd";
}

function approach(current, target, ratePerSecond, elapsed) {
  const step = Math.max(0.001, ratePerSecond) * Math.max(1, elapsed);
  if (current < target) return round(Math.min(target, current + step), 4);
  return round(Math.max(target, current - step), 4);
}
