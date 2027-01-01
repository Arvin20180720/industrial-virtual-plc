import { monitorRows, stateMaps, updateCompressor, updateDryer } from "./integratedAirMonitoring.mjs";
import { TagRegistry } from "./tagRegistry.mjs";
import { handleModbusRequest } from "./protocols/modbusCodec.mjs";
import { clamp } from "./utils.mjs";

// Engineering values exposed by the simulated translating gateway.
export function createIntegratedAir(config) {
  const registry = new TagRegistry();
  const { storage, cycleSeconds, demand } = config.simulation;
  const devices = config.devices.map(d => ({
    ...d, conditions:[], online:true, remote:true, manual:false, maintenance:false,
    sleep:false, loads:0, postOil:0, state: d.unit <= 5 ? 2 : 1, fault: 0, target: 7, outputs: [0,0,0,0],
    flowNow: 0, kw: 0, starts: 0, hours: 0, loadedHours: 0, volume: 0, age: 0,
  }));
  const station = { unit: 11, name: "母管及用气负荷" };
  let pressure = 6.9, time = 0, requested = demand[0], consumed = 0;
  const writes = new Map(), readings = [];
  function point(d, code, name, address, read, unit = "", type = "f32", mode = "r", write, remark = "", valid) {
    const u = d.unit, coil = code.startsWith("doPulse");
    const tag = registry.addTag({
      deviceId: "U"+u, deviceName:d.name, unitId:u, address, parameterCode:code, parameterName:name,
      deviceTypeCode:u<4?"螺杆空压机":u<6?"离心空压机":u<11?"吸干机":"站房仪表",
      modelVariant:config.models[d.model]?.name, dataType:type, unit, readWrite:mode, remark,
      functionCode:coil?"01":"03", functionCodeWrite:coil?"05":type==="f32"?"16":"06",
    });
    if (!write) tag.modbus.functionCodeWrite="";
    if (write) writes.set(u+":"+address,{tag,write});
    readings.push([tag,read,valid]);
  }
  // PC aliases describe only the import view. Keep the live tags and wire format intact.
  const pcAliases = new Map();
  const commandValues = new Map();
  const pulseMs = 600;
  const mappings = new Map();
  const standardCodes = new Set(["maintainStatus","currentLoadRate","unitDischargePressure", "accumulatedRunTime", "motorCurrent",
    "motorOutputFrequency", "loadPressure", "unloadPressure", "targetPressure", "IGVOpening", "BOVOpening"]);
  function refresh() {
    for (const [tag,read,valid] of readings) {
      const value=read();
      if(!Number.isFinite(value)) throw Error("无效模拟值 "+tag.id);
      const good=devices[tag.modbus.unitId-1]?.online!==false && (!valid || valid());
      registry.setValue(tag.id,value,{quality:good?"Good":"Bad"});
    }
  }
  function action(d,op) {
    if (!d.remote || (op!==1 && (d.fault===2 || d.sleep))) throw Error("设备不可控");
    if (op===0 && d.state===2) { d.state=4; d.starts++; d.age=0; }
    if (op===1) stop(d);
    if (op>=2) {
      if (d.state===2) throw Error("设备已停止");
      if(op===2 && d.state!==3) d.loads++;
      d.state=op===2?3:4;
    }
    if (d.state!==3) d.flowNow=0;
    compute(d);
  }
  function bounded(v,lo,hi) {
    if (!Number.isFinite(v)||v<lo||v>hi) throw Error("超出仿真范围");
    return v;
  }
  for (const d of devices) {
    const u=d.unit, model=config.models[d.model];
    // Model scratch values include signals that do not exist on every device.
    Object.defineProperty(d,"values",{value:{}});
    if(u===4 || u===5) Object.defineProperty(d,"targetCurrent",{enumerable:true,get:()=>4+1.6*d.target});
    point(d,"runStatus","运行状态",9000,()=>d.state,"","u16","r",null,u<=5?"1运行 2停机 3加载 4卸载":"模拟状态 1运行 2停机");
    point(d,"errorStatus","故障状态",9001,()=>d.fault,"","u16","r",null,"模拟状态 0正常 1轻故障 2重故障");
    if(u<=8) point(d,"controlMode","控制模式",9002,()=>+d.remote,"","u16","r",null,"模拟许可 0本地 1远程");
    for (const row of monitorRows[d.model]) {
      const p=model.params.find(x=>x.row===row);
      const key=p.参数编码, id=u+":v"+row;
      const code=({motorOutputCurrent:"motorCurrent",capacitypercentage:"currentLoadRate"})[key] || key;
      if(standardCodes.has(code)) pcAliases.set(id,code);
      if(stateMaps[key]) mappings.set(id,stateMaps[key]);
      point(d,"v"+row,p.参数名称,p.address,()=>d.values[key],p.单位==="℃td"?"℃":p.单位,stateMaps[key]?"u16":"f32","r",null,
        key+" · 原表第"+row+"行 · 模拟工程量",key==="pressureDewPoint"?()=>d.dewPointValid:undefined);
    }
    if (u<=3) {
      const cmd=model.params.find(p=>p["参数编码"]==="controlCommand");
      const codes=["开机","关机"].map(label=>Number(cmd.decode.find(x=>x["状态详情"]===label)["数据下发"]));
      commandValues.set(u, codes);
      point(d,"startStopCommand","启停命令",Number(cmd["寄存器地址"]),()=>d.command||0,"","u16","w",v=>{
        if (!codes.includes(v)) throw Error("无效指令");
        action(d,codes.indexOf(v)); d.command=v;
      },codes[0]+"开机 "+codes[1]+"关机");
    }
    if (u===4||u===5) {
      ["启动","停止","加载","卸载"].forEach((label,i)=>{
        point(d,"doPulse"+i,label+"脉冲",i,()=>d.outputs[i],"","u16","rw",v=>{
          if (![0,1].includes(v)) throw Error("线圈值无效");
          if (!v) { clearTimeout(timers.get(d)?.[i]); d.outputs[i]=0; return; }
          if (d.outputs[i]) return;
          action(d,i);
          d.outputs[i]=1;
          if (!timers.has(d)) timers.set(d,[]);
          timers.get(d)[i]=setTimeout(()=>{d.outputs[i]=0;refresh();},pulseMs).unref();
        },`写1触发，${pulseMs} ms自复位`);
      });
      point(d,"targetPressure","AO 目标压力",20,()=>d.target,"bar","f32","rw",v=>{
        if(!d.remote || d.fault===2) throw Error("设备不可控");
        d.target=bounded(v,0,10);
      },"0～10 bar 对应4～20 mA");
      if(u===4){
        point(d,"IGVOpening","模拟 IGV 开度",9014,()=>d.igv,"%");
        point(d,"BOVOpening","模拟 BOV 开度",9016,()=>d.bov,"%");
      }
    }
    if (u<=5) {
      point(d,"delivery","有效供气量",9010,()=>d.flowNow,"m³/min");
      point(d,"inputPower","模拟机组输入功率",9012,()=>d.kw,"kW");
      compute(d,true);
    } else updateDryer(d,pressure,consumed,false);
  }
  const timers=new WeakMap();
  const total=k=>devices.reduce((sum,d)=>sum+d[k],0);
  point(station,"airPressure","母管压力",100,()=>pressure,"bar");
  point(station,"airTotalAirActualFlow","总供气流量",102,()=>total("flowNow"),"m³/min");
  point(station,"consumedFlow","实际用气",106,()=>consumed,"m³/min");
  point(station,"power","空压机总功率",108,()=>total("kw"),"kW");

  function compute(d,advance=false) {
    const screw=d.unit<=3, running=d.state!==2, loaded=d.state===3;
    const ratio=loaded?clamp(0.73+(d.target-pressure)*1.6,0,1):0;
    d.flowNow=d.flow*(screw&&loaded?Math.max(.3,ratio):ratio);
    d.kw=d.power*(!running?0:!loaded ? .22 : screw ? .18+.82*d.flowNow/d.flow : .52+.48*ratio);
    d.hz=screw&&running?(loaded?50*d.flowNow/d.flow:15):0;
    d.igv=loaded?Math.max(60,ratio*100):0;
    d.bov=loaded?Math.max(0,100-ratio*100/.6):running?100:0;
    d.samplePressure=pressure;
    updateCompressor(d,pressure,advance);
  }
  function step(){
    time++;
    const phase=(time%cycleSeconds)/cycleSeconds*(demand.length-1),i=Math.floor(phase);
    requested=demand[i]+(phase-i)*(demand[i+1]-demand[i]);
    for(const d of devices.slice(0,5)){
      if(d.state!==2){
        d.age++; d.hours+=1/3600;
        if(d.unit<=3&&d.age>=6){
          if(pressure<d.values.loadPressure) d.state=3;
          if(pressure>d.values.unloadPressure) d.state=4;
        }
      }
      if(d.postOil>0) d.postOil--;
      if(d.state===3)d.loadedHours+=1/3600;
      compute(d,true);
      d.volume+=d.flowNow/60;
    }
    consumed=Math.min(requested,total("flowNow")+pressure*storage);
    pressure=Math.max(0,pressure+(total("flowNow")-consumed)/storage);
    for(const d of devices.slice(5)) updateDryer(d,pressure,consumed,true);
  }
  function stop(d){
    if(d.unit===5 && d.state!==2) d.postOil=30;
    d.state=2;
  }
  // Simulator only. No scenario is exposed as a Modbus command.
  function setScenario(id){
    const [,unit,mode]=/^U(10|[1-9]):([a-zA-Z]+)$/.exec(id) || [];
    const u=Number(unit), d=devices[u-1];
    if(!d) throw Error("无效设备");
    const previous=d.state;
    if(mode==="offline" || mode==="online") d.online=mode==="online";
    else if(mode==="fault"){ d.fault=2; stop(d); }
    else if(mode==="warning") d.fault=Math.max(1,d.fault);
    else if(mode==="clearFault"){ d.fault=0; if(u>5) d.state=1; }
    else if(u<=8 && ["remote","local"].includes(mode)) d.remote=mode==="remote";
    else if([3,4].includes(u) && ["manual","auto"].includes(mode)) d.manual=mode==="manual";
    else if(u===2 && ["sleep","wake"].includes(mode)){
      d.sleep=mode==="sleep";
      if(d.sleep) stop(d);
    }
    else if(mode==="maintenance" && [1,3,4,5,6,7,8].includes(u)) d.maintenance=true;
    else if(mode==="normal"){ d.conditions=[]; d.maintenance=false; }
    else if(({clogged:[1,2,3],hotBearing:[1,5],vibration:[5],pumpOff:[5],heaterOff:[10],blowerOff:[10]})[mode]?.includes(u)) {
      if(!d.conditions.includes(mode)) d.conditions.push(mode);
    }
    else throw Error("不支持该模拟工况");
    if(u>5) updateDryer(d,pressure,consumed,false);
    else if(previous!==d.state) compute(d);
    else updateCompressor(d,d.samplePressure,false);
    refresh();
    return this.getState();
  }
  function set(item,value){
    if(!item||!Number.isFinite(value))throw Error("无效写入");
    if(!devices[item.tag.modbus.unitId-1].online) throw Error("设备离线");
    item.write(value);
    registry.recordEvent(item.tag.parameterName+" "+value,item.tag.modbus);
    refresh();
    return item.tag;
  }
  function handleFrame(m){
    const u=m[6],fc=m[7],a=m.length>=12?m.readUInt16BE(8):-1,n=m.length>=12?m.readUInt16BE(10):0;
    const reply=(...pdu)=>Buffer.from([...m.subarray(0,5),pdu.length+1,u,...pdu]);
    const bad=()=>reply(fc|128,2);
    if(a<0||u<1||u>11)return bad();
    if(devices[u-1]?.online===false) return reply(fc|128,11);
    if(fc===1||fc===5){
      if(m.length!==12||u<4||u>5||a>=4)return bad();
      if(fc===1)return n&&a+n<=4?reply(1,1,devices[u-1].outputs.slice(a,a+n).reduce((v,b,i)=>v+(b<<i),0)):bad();
      if(![0,65280].includes(n))return bad();
      try{set(writes.get(u+":"+a),+!!n);return m;}catch{return bad();}
    }
    if(fc===3){
      if(m.length!==12||!n||n>125||a<4||a+n>65536)return bad();
      const readable=registry.listTags().some(t=>t.modbus.unitId===u && t.readWrite!=="w"
        && t.modbus.address<a+n && t.modbus.address+t.modbus.length>a);
      if(!readable)return bad();
    }else if(fc===6){
      if(m.length!==12||u>3||!writes.has(u+":"+a))return bad();
    }else if(fc===16){
      if(m.length!==17||m[12]!==4||n!==2||a!==20||![4,5].includes(u))return bad();
    }else return bad();
    return handleModbusRequest(m,(...args)=>registry.readRegisters(...args),
      (id,address,words)=>set(writes.get(id+":"+address),fc===16?m.readFloatBE(13):words[0]));
  }
  refresh();
  return {
    setScenario,handleFrame,updateProtocol:p=>registry.updateProtocol(p),
    getState:()=>({summary:{deviceCount:devices.length,tagCount:registry.tags.size,pressure,requested,consumed,supply:total("flowNow"),time},devices,events:registry.events}),
    getPcPointTable: () => registry.exportPointTable().map(row => {
      const { parameterCode: key, unitId } = row;
      const pc = pcAliases.get(unitId + ":" + key);
      const mapping=mappings.get(unitId+":"+key);
      const instrument = {
        airPressure: ["母管压力变送器", "压力传感器"],
        airTotalAirActualFlow: ["母管流量及用气计量", "流量计"],
        consumedFlow: ["母管流量及用气计量", "流量计", "demandAirFlow", "末端用气流量"],
        power: ["空压机总功率电表", "电表"],
      }[key];
      return {
        ...row,
        pcFields: {
          runStatus: { 状态映射: unitId>5?"2=停机;1=运行":"2=停机;1=运行;3=加载;4=卸载", 额定功率: devices.find(d => d.unit === unitId)?.power, 公称容积流量: devices.find(d => d.unit === unitId)?.flow },
          errorStatus: { 状态映射: "0=正常;1=轻故障;2=重故障" },
          controlMode: { 状态映射: "0=本地;1=远程" },
          startStopCommand: { 启动值: commandValues.get(unitId)?.[0], 停机值: commandValues.get(unitId)?.[1] },
          targetPressure: { 允许下限: 0, 允许上限: 10 },
        }[key] ?? (/^doPulse[0-3]$/.test(key) ? {
          [["启动值","停机值","加载值","卸载值"][Number(key.at(-1))]]: 1,
          自复位毫秒: pulseMs, 允许下限: 0, 允许上限: 1, 读取未命中: 1,
        } : mapping ? {状态映射:mapping} : {}),
        unit: row.unit === "m³/min" ? "m3/min" : row.unit,
        pcCode: pc || instrument?.[2] || ({ delivery: "outletAirFlow" })[key] || key,
        parameterName: instrument?.[3] || row.parameterName,
        deviceTypeCode: unitId <= 3 ? "变频螺杆空压机" : instrument?.[1] || (row.deviceTypeCode === "吸干机" ? "吸附式干燥机" : row.deviceTypeCode),
        deviceName: instrument?.[0] || row.deviceName,
      };
    }),
    getTags:f=>registry.listTags(f),getPointTable:()=>registry.exportPointTable(),getTag:id=>registry.getTag(id),
    writeTag(id,v){const t=registry.getTag(id);if(!t?.readWrite.includes("w")||String(v).trim()==="")throw Error("不可写");return set(writes.get(t.modbus.unitId+":"+t.modbus.address),Number(v));},
    tick(seconds=1){for(let i=0;i<bounded(Number(seconds),1,3600);i++)step();refresh();return this.getState();},
    getDeviceNameplates:()=>devices.map(d=>({deviceName:d.name,deviceType:d.unit<4?"螺杆空压机":d.unit<6?"离心空压机":"吸干机",modelVariant:config.models[d.model].name,ratedPowerKw:d.power,nominalFlowM3Min:d.flow,remark:"仿真假设，待现场核实"})),
  };
}
