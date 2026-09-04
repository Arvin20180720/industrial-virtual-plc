# 多协议虚拟设备实验室

现有虚拟 PLC 主服务继续负责设备模型、场景、点值和 Modbus TCP。新增协议作为测试侧车运行，避免把原生协议依赖加入稳定主进程。

## 协议侧车

- S7：`native-protocol-lab/s7-server.cpp`，提供 DB1，适用于 S7-200 SMART、S7-300、S7-400、S7-1200、S7-1500 和 WinAC 的驱动联调。
- OPC-UA：`native-protocol-lab/opcua-server.c`，提供可读写节点 `ns=2;s=Acceptance.Value`；支持匿名访问以及测试账号 `operator` / `vplc-secret`。账号仅用于本机隔离实验室；当前实验室使用 `SecurityPolicy None`，不得放入生产网或替换成真实凭据。
- Modbus RTU：`scripts/run-serial-protocol-lab.mjs`。
- DLT645-2007：`scripts/run-serial-protocol-lab.mjs`。
- DLT645-1997：`scripts/run-serial-protocol-lab.mjs`。

原生侧车复用边缘网关仓库中已经验证过的 Snap7 和 open62541 SDK。构建时指定：

```bash
AIR_EDGE_GATEWAY_SOURCE=/workspace/air-compressor-control-system/edge-gateway/source \
  bash scripts/build-native-protocol-lab.sh
```

## Linux虚拟串口

每个串口协议使用独立PTY对。示例：

```bash
socat pty,raw,echo=0,link=/tmp/vplc-modbus-rtu pty,raw,echo=0,link=/tmp/edge-modbus-rtu
socat pty,raw,echo=0,link=/tmp/vplc-dlt2007 pty,raw,echo=0,link=/tmp/edge-dlt2007
socat pty,raw,echo=0,link=/tmp/vplc-dlt1997 pty,raw,echo=0,link=/tmp/edge-dlt1997
```

启动串口侧车：

```bash
VPLC_MODBUS_RTU_DEVICE=/tmp/vplc-modbus-rtu \
VPLC_DLT2007_DEVICE=/tmp/vplc-dlt2007 \
VPLC_DLT1997_DEVICE=/tmp/vplc-dlt1997 \
node scripts/run-serial-protocol-lab.mjs
```

PC工程中的三个串口连接分别指向 `/tmp/edge-*`。Windows联调时在WSL内部运行；未来Linux工程机可以原样复用。

## 边界

该实验室用于协议连接、采集、写入、断线重连和错误反馈测试，不替代现场PLC、电表、DCS、SIS或安全验收。S7 与 OPC-UA 已提供真实协议栈冒烟；三个串口协议在 macOS 上完成帧级测试，PTY 端到端测试应在 Windows 的 WSL 或未来 Linux 工程机上执行。
