# Industrial Virtual PLC

面向工业过程控制系统的独立虚拟 PLC 仿真服务。一个服务进程同时承载多个隔离项目，通过统一维护入口管理，并为每个项目提供独立 Modbus TCP 端点。

## 当前项目

| 项目 | 领域 | Modbus TCP |
| --- | --- | --- |
| 空压边缘智控 - 第一空压站 | 空压 | `<当前局域网 IP>:15020` |
| 空压边缘智控 - 第二空压站 | 空压 | `<当前局域网 IP>:15021` |
| 中铝包头 - 多净化线净化系统 | 净化 | `<当前局域网 IP>:15022` |
| 通用过程平台 - 轻量空压站 | 空压 | `<当前局域网 IP>:15023` |
| 通用过程平台 - 五机制冷站 | 制冷 | `<当前局域网 IP>:15024` |
| 通用过程平台 - 工业厂房通风 | 通风 | `<当前局域网 IP>:15025` |
| 通用过程平台 - PCW工艺冷却水 | 循环水 | `<当前局域网 IP>:15026` |
| 通用过程平台 - 水源热泵 | 热泵 | `<当前局域网 IP>:15027` |

统一维护入口：

```text
http://127.0.0.1:18880
```

## 启动

```bash
npm start
```

自定义项目清单：

```bash
VPLC_PROJECTS_PATH=/absolute/path/projects.json npm start
```

保留单配置兼容入口，仅用于独立模型测试：

```bash
npm run start:single
```

## API

- `GET /health`：Hub 与全部项目摘要。
- `GET /api/projects`：项目清单。
- `GET /api/state?projectId=...`：指定项目状态。
- `GET /api/projects/:projectId/state`：项目路径形式。
- `GET /api/runtime?projectId=...`
- `GET /api/point-table?projectId=...`
- `GET /api/point-table.pc.csv?projectId=...`
- `POST /api/scenario?projectId=...`
- `POST /api/device/:deviceId/command?projectId=...`
- `POST /api/runtime/pause?projectId=...`
- `POST /api/runtime/resume?projectId=...`
- `POST /api/modbus/stop?projectId=...`
- `POST /api/modbus/start?projectId=...`

项目端点由 `projects.json` 管理，不允许通过维护页面临时改端口。
其他机器连接 Modbus TCP 时，使用维护台或 `/api/projects` 当前公布的局域网 IP 和上表端口；服务会在启动时自动识别当前可达地址。`0.0.0.0` 只是本机服务的监听地址，不是客户端填写的目标 IP。

### 空压站储气与母管压力

用 `runtime.effectiveAirVolumeM3` 设置储气罐和管网的等效容积（m³，正数）。双站示范工程均为 35.46375 m³。旧配置缺少该字段时，按原系数 × 1.01325 ÷ 60 换算。原压力变化限速不再生效。

按等温近似，压力变化量（bar）等于净存入的自由空气量（m³）乘 1.01325 bar 再除以有效容积。模拟压力范围仍为 4.2 至 10.8 bar。每步先扣实际泄漏，再按可用气量供气。累计用气量只计实际交付量。

状态接口的 `process` 中，`supplyFlowM3Min` 为产气，`airHeaderFlowM3Min` 为实际交付，`actualLeakFlowM3Min` 为实际泄漏，`unmetDemandFlowM3Min` 为未满足需求，`overflowFlowM3Min` 为超过上限容纳能力的余气。单位均为 m³/min。余气只用于模拟核算，不代表离心机放空阀动作。未增加 Modbus 点位。

### 空压站 PLC 点位边界

- `edge-air-primary` 对外 300 点，`edge-air-secondary` 对外 382 点，`platform-compressed-air` 对外 300 点。
- 对外点只表示设备控制器、变频器、独立传感器/仪表或真实控制通道可提供的数据。
- 每台空压机内部计算的负载率和产气量、每台水泵推算流量、辅机推算功率、无保养通道的保养状态不映射为 Modbus 点。
- 数据质量与能力可用性由上层系统判断，不伪装为 PLC 设备或原始点。
- 删除点位留下原寄存器空洞，其余点位地址保持稳定；多寄存器可写值统一使用 Modbus 功能码 16。

### 中铝包头净化数据契约

`baotou-purification` 当前统一提供三条净化线、39 台设备和 824 个 Modbus 点。除原有过程量、风机、投配、反应器、布袋、CEMS 与仪用气外，每条线均包含：

- 槽群集气采集：四支路负压、温度、实际风量、阀位设定/反馈、有效捕集量、生产事件与心跳。
- 工艺计量：工况烟气量/温压湿、各段入口出口压力、喷水及尾灰累计量、脱氟/脱硫低压电量。
- 粉体输送：仓位、管压、物料与气量瞬时/累计、灰泵电流功率、阀门、堵塞、批次及联锁。
- 空压与循环水：空压机、储气罐、气总管、循环泵、水量、温压、累计电量、维护与能力状态。
- 生产与能源外部量：MES 合格铝瞬时/累计产量，脱氟除尘、脱硫除尘和半干法脱硫塔分项气耗瞬时/累计量。
- 仓体几何：新鲜/载氟氧化铝仓有效高度，以及由百分比料位和受控有效高度计算的米制料位。
- 设备增强点：风机转速/风门/三相电流/累计电量，投料累计量，喷吹事件及前后压力，排灰累计，CEMS 温压湿/校准/故障。

点表通过 `semanticSource` 明确区分 `plc`、`cems`、`meter`、`mes`、`lims`、`config` 与 `edge_derived`；派生点同时提供 `formulaVersion` 和 `sourceRoles`。MES、LIMS、配置及派生量不会伪装成 PLC 原始测点。

## 边界

- 本仓库是虚拟 PLC 产品和仿真配置的唯一源码。
- 业务项目只通过 Modbus TCP、REST 和稳定 `projectId` 使用本服务。
- 不依赖空压边缘智控、通用过程平台或中铝包头仓库的运行代码。
- 运行状态默认只保存在内存，不按仿真周期写盘。
- 大型空压压力配置保留为测试夹具，不注册为常驻项目。
- 虚拟 PLC 不代替现场 PLC、DCS、SIS、HIL 或现场安全验收。

## 验证

```bash
npm test
```

测试覆盖单项目兼容、六类领域模型、八项目注册、项目状态隔离、重复身份与端点拦截，以及 Modbus TCP 分包处理。

## macOS 常驻安装

先停止占用 `18880`、`15020-15027` 的旧服务，再执行：

```bash
npm run install:macos
```

常驻服务标签为 `com.industrial.virtual-plc`，安装目录为：

```text
~/Library/Application Support/IndustrialVirtualPLC
```
