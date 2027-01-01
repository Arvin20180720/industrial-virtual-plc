// Rows in the eight original protocol sheets, in station.json model order.
// Keep the wire offsets of selected readings. The model supplies engineering units.
export const monitorRows = [
  [2,3,4,5,19,20,29,30,38,39,42,43,46,65],
  [3,5,6,8,9,10,12,13,15,16,17,18,19,20,24,28],
  [7,10,12,13,14,15,16,17,19,20,22,23,24,25,29,30],
  [25,28,29,30,31,33],
  [3,20,22,23,24,25,26,27,29,31,32,33,34,35,37,38],
  [13,14,15,16,19,23],
  [],
  [2,3,5,6,7,9,10,17,27,28],
];

const phases = ["平行干燥","阀门切换","泄压","压力检测","鼓风机启动","加热启动","冷却","干空气吹扫","升压","压力检测","待机"];
export const stateMaps = {
  maintainStatus: "0=正常;1=保养到期",
  manualAutoStatus: "0=自动;1=手动",
  automaticControlMode: "0=自动;1=手动",
  sleepStatus: "0=非休眠;1=休眠",
  oilPumpRunStatus: "0=停机;1=运行",
  heaterRunStatus: "0=停机;1=运行",
  fanRunStatus: "0=停机;1=运行",
  runPhase: phases.map((name,i)=>i+"="+name).join(";"),
};

// One second per step. Time constants and operating points are simulation
// assumptions, not vendor trip limits or calibrations.
function heat(d, code, target, seconds) {
  const previous = d.values[code] ?? 26;
  d.values[code] = previous + (target-previous)/seconds;
}

export function updateCompressor(d, pressure, advance) {
  const v=d.values, running=d.state!==2, loaded=d.state===3;
  const load=d.flowNow/d.flow, power=d.kw/d.power;
  const outlet=loaded ? pressure+.08 : 0;
  const stages=d.unit===5 ? 3 : 2;
  // Equal stage pressure ratios in absolute pressure, converted back to gauge.
  const first=(1+outlet)**(1/stages)-1;
  const second=(1+outlet)**(2/stages)-1;
  const clogged=d.conditions.includes("clogged");
  const pump=(running || d.postOil>0) && !d.conditions.includes("pumpOff");
  const vibration=running ? 1+Math.sin(d.age/9)*.025 : 0;
  Object.assign(v,{
    accumulatedRunTime:d.hours, accumulatedLoadTime:d.loadedHours,
    startTimes:d.starts, compressorLoadTimes:d.loads,
    manualAutoStatus:+d.manual, automaticControlMode:+d.manual,
    sleepStatus:+d.sleep, maintainStatus:+d.maintenance,
    motorOutputFrequency:d.hz, motorSpeed:d.hz*30,
    motorCurrent:d.kw*.11, motorOutputCurrent:d.kw*1.7,
    capacitypercentage:100*load, IGVOpening:d.igv, BOVOpening:d.bov,
    targetPressure:d.target, loadPressure:d.target+.1, unloadPressure:d.target+.4,
    unitDischargePressure:outlet,
    "1stCompressorDischargePressure":first, "2ndCompressorDischargePressure":second,
    oilSeparatorDifferentialPressure:load*load*(clogged ? .85:.12),
    airFilterDifferentialPressure:load*load*(clogged ? .13:.025),
    oilFilterDifferentialPressure:power*(clogged?1.6:.32),
    oilPumpRunStatus:+pump, oilPressure:pump?1.6+power*.8:0,
    compressorInjectOilPressure:running?1.2+power*2:0,
    lowSpeedShaftVibrate:vibration*(8+8*power),
    highSpeedShaftVibrate:vibration*(12+12*power+(d.conditions.includes("vibration")?35:0)),
  });
  v.sumpPressure=running ? (loaded?outlet+v.oilSeparatorDifferentialPressure:1.5) : 0;
  if (!advance) return;
  heat(d,"oilTemperature",26+48*power,110);
  heat(d,"motorTemperature",26+54*power,150);
  heat(d,"motorFrontBearingTemperature",26+32*power+(running && d.conditions.includes("hotBearing")?35:0),95);
  heat(d,"motorRearBearingTemperature",26+28*power,125);
  heat(d,"1stCompressorDischargeTemperature",26+76*power,30);
  heat(d,"2ndCompressorDischargeTemperature",26+88*power,35);
  heat(d,"unitDischargeTemperature",26+29*power,45);
  heat(d,"compressorDischargeTemperature",26+(d.unit===5?34:60)*power,55);
  heat(d,"coolingWaterInletTemperature",26+Math.sin(d.age/240),90);
  heat(d,"coolingWaterOutletTemperature",v.coolingWaterInletTemperature+6*power,55);
}

const phaseEnds=[30,40,70,80,90,300,460,510,560,580,600];
export function updateDryer(d, pressure, consumed, advance) {
  const v=d.values, run=d.state===1;
  if (run && advance) {
    d.age++;
    d.hours+=1/3600;
  }
  const t=d.age%600, even=Math.floor(d.age/600)%2===0;
  const phase=run ? phaseEnds.findIndex(end=>t<end) : 10;
  const blower=phase>=4 && phase<=6 && !d.conditions.includes("blowerOff");
  Object.assign(v,{
    accumulatedRunTime:d.hours, maintainStatus:+d.maintenance, runPhase:phase,
    fanRunStatus:+blower, heaterRunStatus:+(phase===5 && blower && !d.conditions.includes("heaterOff")),
  });
  const regenPressure=phase===2 ? pressure*(70-t)/30 : phase===8 ? pressure*(t-510)/50 : phase>=3 && phase<=7 ? 0 : pressure;
  v.tankAPressure=even ? regenPressure : pressure;
  v.tankBPressure=even ? pressure : regenPressure;
  // Storage can supply the header even with every compressor stopped.
  // Freeze the last display value inside the one-second loop, even for multi-second ticks.
  if (!run || pressure<=0 || consumed<=0) {
    d.dewPointValid=false;
    v.pressureDewPoint ??= -36; // nominal display until the first valid sample
  } else if (advance) {
    const degraded=d.conditions.includes("blowerOff") || d.conditions.includes("heaterOff");
    const target=degraded ? -10 : -36+2*Math.sin(d.age*Math.PI/300+d.unit);
    if (!d.dewPointValid) v.pressureDewPoint=target;
    d.dewPointValid=true;
    heat(d,"pressureDewPoint",target,90);
  }
  if (!advance && v.heaterOutletTemperature!==undefined) return;
  heat(d,"heaterOutletTemperature",v.heaterRunStatus?165:26,28);
  heat(d,"regenerationOutletTemperature",26+.68*(v.heaterOutletTemperature-26),55);
  heat(d,"unitOutletTemperature",run?34:26,40);
  for(const tower of ["A","B"]) {
    const key="tank"+tower+"Regeneration";
    const heating=run && (tower==="A")===even && phase===5;
    heat(d,key+"InletTemperature",heating?150:26,32);
    heat(d,key+"OutletTemperature",26+.7*(v[key+"InletTemperature"]-26),70);
  }
}
