# Industrial Virtual PLC

面向工业过程控制系统的独立虚拟 PLC 仿真服务。一个服务进程同时承载多个隔离项目，通过统一维护入口管理，并为每个项目提供独立 Modbus TCP 端点。

## 当前项目

| 项目 | 领域 | Modbus TCP |
| --- | --- | --- |
| 空压边缘智控 - 第一空压站 | 空压 | `15020` |
| 空压边缘智控 - 第二空压站 | 空压 | `15021` |
| 中铝包头 - 多净化线净化系统 | 净化 | `15022` |
| 通用过程平台 - 轻量空压站 | 空压 | `15023` |
| 通用过程平台 - 五机制冷站 | 制冷 | `15024` |
| 通用过程平台 - 工业厂房通风 | 通风 | `15025` |
| 通用过程平台 - PCW工艺冷却水 | 循环水 | `15026` |
| 通用过程平台 - 水源热泵 | 热泵 | `15027` |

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

### 中铝包头净化数据契约

`baotou-purification` 当前统一提供三条净化线、39 台设备和 788 个 Modbus 点。除原有过程量、风机、投配、反应器、布袋、CEMS 与仪用气外，每条线均包含：

- 槽群集气采集：四支路负压、温度、实际风量、阀位设定/反馈、有效捕集量、生产事件与心跳。
- 工艺计量：工况烟气量/温压湿、各段入口出口压力、喷水及尾灰累计量、脱氟/脱硫低压电量。
- 粉体输送：仓位、管压、物料与气量瞬时/累计、灰泵电流功率、阀门、堵塞、批次及联锁。
- 空压与循环水：空压机、储气罐、气总管、循环泵、水量、温压、累计电量、维护与能力状态。
- 设备增强点：风机转速/风门/三相电流/累计电量，投料累计量，喷吹事件及前后压力，排灰累计，CEMS 温压湿/校准/故障。

点表通过 `semanticSource` 明确区分 `plc`、`cems`、`meter`、`lims`、`config` 与 `edge_derived`；派生点同时提供 `formulaVersion` 和 `sourceRoles`。LIMS、配置及派生量不会伪装成 PLC 原始测点。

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
