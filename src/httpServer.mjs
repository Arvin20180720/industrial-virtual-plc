import { createServer } from "node:http";
import { maintenancePage as maintenancePageHtml } from "./maintenancePage.mjs";
import { pointTableToCsv, pointTableToPcImportCsv, pointTableToPcImportRows } from "./tagRegistry.mjs";
import { isPurificationCustomerPath } from "./purificationHttpAdapter.mjs";

export function createHttpServer(simulator, controls = {}) {
  return createServer(createHttpRequestHandler(simulator, controls));
}

export function createHttpRequestHandler(simulator, controls = {}) {
  return async (request, response) => {
    try {
      setCorsHeaders(response);
      if (request.method === "OPTIONS") return send(response, 204, "");

      const url = new URL(request.url || "/", "http://127.0.0.1");

      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/ui")) {
        return sendHtml(response, 200, maintenancePageHtml());
      }

      if (request.method === "GET" && url.pathname === "/health") {
        return sendJson(response, 200, {
          ok: true,
          service: "virtual-plc-simulator",
          summary: simulator.getState().summary,
          purificationHttp: controls.purificationHttp?.summary?.() || { enabled: false },
        });
      }

      if (request.method === "GET" && url.pathname === "/api/http-simulator") {
        return sendJson(response, 200, controls.purificationHttp?.summary?.() || { enabled: false });
      }

      if (request.method === "GET" && url.pathname === "/api/http-simulator/points") {
        if (!controls.purificationHttp) return sendJson(response, 404, { error: "Purification HTTP simulator is disabled" });
        return sendJson(response, 200, { points: controls.purificationHttp.listPoints() });
      }

      if (request.method === "POST" && url.pathname === "/api/http-simulator/scenario") {
        if (!controls.purificationHttp) return sendJson(response, 404, { error: "Purification HTTP simulator is disabled" });
        const body = await readJson(request);
        return sendJson(response, 200, { scenario: controls.purificationHttp.setScenario(body) });
      }

      if (request.method === "POST" && isPurificationCustomerPath(url.pathname)) {
        if (!controls.purificationHttp) return sendJson(response, 404, { code: "404", message: "Purification HTTP simulator is disabled" });
        if (!controls.purificationHttp.authorize(request.headers)) {
          return sendJson(response, 401, { code: "401", message: "unauthorized" });
        }
        const body = await readJson(request);
        return sendJson(response, 200, controls.purificationHttp.query(body));
      }

      if (request.method === "GET" && url.pathname === "/api/runtime") {
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      if (request.method === "GET" && url.pathname === "/api/state") {
        return sendJson(response, 200, simulator.getState());
      }

      if (request.method === "GET" && url.pathname === "/api/tags") {
        return sendJson(response, 200, {
          tags: simulator.getTags({
            deviceId: url.searchParams.get("deviceId") || undefined,
            parameterCode: url.searchParams.get("parameterCode") || undefined,
            writable: parseOptionalBoolean(url.searchParams.get("writable")),
          }),
        });
      }

      if (request.method === "GET" && url.pathname === "/api/point-table") {
        return sendJson(response, 200, { rows: pointTableForRequest(simulator, controls, request) });
      }

      if (request.method === "GET" && url.pathname === "/api/point-table.pc") {
        return sendJson(response, 200, { rows: pointTableToPcImportRows(pcRows(simulator, url)) });
      }

      if (request.method === "GET" && url.pathname === "/api/device-nameplates") {
        return sendJson(response, 200, { rows: simulator.getDeviceNameplates() });
      }

      if (request.method === "GET" && url.pathname === "/api/point-table.csv") {
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": "attachment; filename=virtual-plc-air-station-point-table.csv",
        });
        response.end(pointTableToCsv(pointTableForRequest(simulator, controls, request)));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/point-table.pc.csv") {
        const rows = pcRows(simulator, url);
        const slave = url.searchParams.get("slave");
        const names = new Set(rows.map(row => row.deviceName));
        const name = names.size === 1 ? rows[0].deviceName : "公用仪表";
        const file = slave && rows.length ? `U${slave.padStart(2,"0")}-${name.replace(/[\\/:*?"<>|]/g, "_")}.csv` : "全部从站.csv";
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename=virtual-plc-pc-import-point-table.csv; filename*=UTF-8''${encodeURIComponent(file)}`,
        });
        response.end(pointTableToPcImportCsv(rows));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/device-nameplates.csv") {
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": "attachment; filename=virtual-plc-device-nameplates.csv",
        });
        response.end(deviceNameplatesToCsv(simulator.getDeviceNameplates()));
        return;
      }

      if (url.pathname.startsWith("/api/tags/")) {
        const tagId = decodeURIComponent(url.pathname.slice("/api/tags/".length));
        if (request.method === "GET") return sendJson(response, 200, { tag: simulator.getTag(tagId) });
        if (request.method === "POST") {
          const body = await readJson(request);
          return sendJson(response, 200, { tag: simulator.writeTag(tagId, body.value), state: simulator.getState() });
        }
      }

      if (request.method === "POST" && url.pathname.startsWith("/api/device/") && url.pathname.endsWith("/command")) {
        const deviceId = decodeURIComponent(url.pathname.slice("/api/device/".length, -"/command".length));
        const body = await readJson(request);
        return sendJson(response, 200, { device: simulator.applyCommand(deviceId, body.command), state: simulator.getState() });
      }

      if (request.method === "POST" && url.pathname === "/api/scenario") {
        const body = await readJson(request);
        return sendJson(response, 200, { state: simulator.setScenario(body.scenarioId) });
      }

      if (request.method === "POST" && url.pathname === "/api/tick") {
        const body = await readJson(request);
        return sendJson(response, 200, { state: simulator.tick(body.seconds) });
      }

      if (request.method === "POST" && url.pathname === "/api/runtime/pause") {
        controls.pauseTick?.();
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      if (request.method === "POST" && url.pathname === "/api/runtime/resume") {
        const body = await readJson(request);
        controls.resumeTick?.(body.seconds);
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      if (request.method === "POST" && url.pathname === "/api/modbus/start") {
        await controls.startModbus?.();
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      if (request.method === "POST" && url.pathname === "/api/modbus/stop") {
        await controls.stopModbus?.();
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      if (request.method === "POST" && url.pathname === "/api/modbus/config") {
        const body = await readJson(request);
        const host = String(body.host || "").trim() || undefined;
        const port = Number(body.port || 0);
        await controls.configureModbus?.({ host, port: Number.isFinite(port) && port > 0 ? port : undefined });
        return sendJson(response, 200, runtimePayload(simulator, controls, request));
      }

      return sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      return sendJson(response, error?.code ? 400 : 500, {
        error: error instanceof Error ? error.message : String(error),
        code: error?.code || "VPLC_ERROR",
      });
    }
  };
}

function deviceNameplatesToCsv(rows) {
  const headers = [
    "设备名称",
    "设备类型",
    "型号/变体",
    "额定功率kW",
    "公称容积流量m3/min",
    "额定水流量m3/h",
    "配对空压机ID",
    "备注",
  ];
  return [
    headers.join(","),
    ...rows.map((row) => [
      row.deviceName,
      row.deviceType,
      row.modelVariant,
      row.ratedPowerKw,
      row.nominalFlowM3Min,
      row.ratedWaterFlowM3H,
      row.pairedCompressorId,
      row.remark,
    ].map(csvCell).join(",")),
    "",
  ].join("\n");
}

function csvCell(value) {
  const text = String(value ?? "");
  if (!/[",\n]/.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

function setCorsHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "content-type");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body, null, 2));
}

function send(response, statusCode, body) {
  response.writeHead(statusCode);
  response.end(body);
}

function sendHtml(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
}

function runtimePayload(simulator, controls, request) {
  const modbus = displayedModbusStatus(simulator, controls, request);
  return {
    service: {
      restHost: controls.getRestHost?.() || "127.0.0.1",
      restPort: controls.getRestPort?.() || 18880,
      autoTick: controls.getTickStatus?.() || { running: false, seconds: 0 },
      modbus,
    },
    summary: simulator.getState().summary,
  };
}

function pcRows(simulator, url) {
  const rows = simulator.getPcPointTable?.() ?? simulator.getPointTable();
  const slave = url.searchParams.get("slave");
  return slave === null ? rows : rows.filter(row => String(row.unitId) === slave);
}

function pointTableForRequest(simulator, controls, request) {
  const modbus = displayedModbusStatus(simulator, controls, request);
  return simulator.getPointTable().map((row) => ({
    ...row,
    host: normalizeOutboundHost(row.host, modbus.host),
    port: row.port || modbus.port,
  }));
}

function displayedModbusStatus(simulator, controls, request) {
  const status = controls.getModbusStatus?.() || simulator.protocol || {};
  const fallbackHost = publicHostFromRequest(request);
  return {
    ...status,
    bindHost: status.bindHost || status.host,
    host: normalizeOutboundHost(status.host, fallbackHost),
  };
}

function normalizeOutboundHost(value, fallback) {
  const host = String(value || "").trim();
  if (!host || host === "0.0.0.0" || host === "::" || host === "[::]") return fallback || "127.0.0.1";
  return host;
}

function publicHostFromRequest(request) {
  const raw = request?.headers?.["x-forwarded-host"] || request?.headers?.host || "";
  const first = String(raw).split(",")[0].trim();
  if (!first) return "";
  if (first.startsWith("[")) return first.slice(1, first.indexOf("]"));
  return first.split(":")[0];
}

function maintenancePage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>虚拟 PLC 维护台</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #eef3f6;
      --panel: rgba(255, 255, 255, 0.9);
      --line: #d7e0e6;
      --text: #16222b;
      --muted: #667784;
      --blue: #1284ff;
      --green: #18a676;
      --red: #df4d5f;
      --shadow: 0 18px 50px rgba(25, 45, 62, 0.12);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Segoe UI", sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 20% 0%, rgba(18, 132, 255, 0.14), transparent 32%),
        linear-gradient(180deg, #f7fafc 0%, var(--bg) 100%);
      min-height: 100vh;
    }
    main { max-width: 1180px; margin: 0 auto; padding: 30px 24px 42px; }
    header {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 20px;
      margin-bottom: 18px;
    }
    h1 { margin: 0; font-size: 28px; letter-spacing: 0; }
    .sub { color: var(--muted); margin-top: 6px; font-size: 14px; }
    .grid { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 16px; }
    .card {
      background: var(--panel);
      border: 1px solid rgba(215, 224, 230, 0.86);
      border-radius: 16px;
      box-shadow: var(--shadow);
      padding: 18px;
      backdrop-filter: blur(18px);
    }
    .card h2 { margin: 0 0 14px; font-size: 17px; }
    .status-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .metric {
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px;
      background: rgba(255, 255, 255, 0.72);
      min-height: 78px;
    }
    .metric span { display: block; color: var(--muted); font-size: 12px; margin-bottom: 7px; }
    .metric strong { font-size: 20px; font-weight: 760; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      border-radius: 999px;
      padding: 7px 10px;
      border: 1px solid var(--line);
      background: rgba(255, 255, 255, 0.76);
      color: var(--muted);
      font-size: 13px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red); }
    .ok .dot { background: var(--green); }
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 14px; }
    button, a.button {
      appearance: none;
      border: 1px solid var(--line);
      background: #ffffff;
      color: var(--text);
      border-radius: 11px;
      padding: 10px 13px;
      font: inherit;
      font-weight: 650;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 40px;
    }
    button.primary, a.primary { background: var(--blue); color: #fff; border-color: var(--blue); }
    button.danger { color: var(--red); }
    input {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 11px;
      font: inherit;
      background: #fff;
    }
    label { display: grid; gap: 6px; color: var(--muted); font-size: 12px; }
    label span { color: var(--muted); }
    .form { display: grid; grid-template-columns: 1fr 120px; gap: 10px; }
    .hint { color: var(--muted); font-size: 13px; line-height: 1.7; margin: 12px 0 0; }
    .table-wrap {
      margin-top: 14px;
      border: 1px solid var(--line);
      border-radius: 12px;
      overflow: auto;
      max-height: 410px;
      background: #fff;
    }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 10px 11px; border-bottom: 1px solid #edf2f5; text-align: left; white-space: nowrap; }
    th { background: #f8fafb; color: var(--muted); font-weight: 650; position: sticky; top: 0; }
    tbody tr:last-child td { border-bottom: 0; }
    .events { max-height: 260px; overflow: auto; display: grid; gap: 8px; }
    .event {
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 9px 10px;
      background: rgba(255, 255, 255, 0.74);
      font-size: 13px;
    }
    .event small { display: block; color: var(--muted); margin-top: 3px; }
    .full { grid-column: 1 / -1; }
    @media (max-width: 860px) {
      main { padding: 18px 14px 30px; }
      header { align-items: flex-start; flex-direction: column; }
      .grid, .status-row, .form { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>虚拟 PLC 维护台</h1>
        <div class="sub">用于仿真服务维护、点表导出和协议联调，不属于边端 HMI。</div>
      </div>
      <div id="servicePill" class="pill"><span class="dot"></span><span>读取中</span></div>
    </header>

    <section class="grid">
      <div class="card">
        <h2>服务状态</h2>
        <div class="status-row">
          <div class="metric"><span>设备</span><strong id="deviceCount">-</strong></div>
          <div class="metric"><span>点位</span><strong id="tagCount">-</strong></div>
          <div class="metric"><span>运行空压机</span><strong id="runningCompressors">-</strong></div>
          <div class="metric"><span>加载空压机</span><strong id="loadedCompressors">-</strong></div>
        </div>
        <div class="toolbar">
          <button id="tickButton" class="primary" type="button">暂停仿真</button>
          <button id="refreshButton" type="button">刷新</button>
          <a class="button" href="/api/state" target="_blank">查看实时 JSON</a>
        </div>
        <p class="hint">暂停仿真只停止模型自动刷新，不会关闭 REST 页面。完全停止服务需要通过终端或系统服务管理。</p>
      </div>

      <div class="card">
        <h2>Modbus 输出</h2>
        <div class="form">
          <label><span>对外 IP</span><input id="modbusHost" value="127.0.0.1" /></label>
          <label><span>端口</span><input id="modbusPort" type="number" value="15020" /></label>
        </div>
        <div class="toolbar">
          <button id="saveModbusButton" class="primary" type="button">保存并重启输出</button>
          <button id="toggleModbusButton" type="button">停用 Modbus</button>
        </div>
        <p class="hint">REST 维护台当前地址：<span id="restAddress">-</span>。修改 REST 端口需要重启服务进程。</p>
      </div>

      <div class="card full">
        <h2>点表导出</h2>
        <div class="toolbar">
          <a class="button primary" href="/api/point-table.pc.csv">下载 PC 导入版 CSV</a>
          <a class="button" href="/api/point-table.csv">下载完整调试 CSV</a>
          <a class="button" href="/api/device-nameplates.csv">下载设备铭牌 CSV</a>
          <a class="button" href="/api/point-table" target="_blank">查看完整 JSON</a>
        </div>
        <p class="hint">PC 导入版只包含 PLC/网关实时点位。额定功率、公称容积流量等铭牌资料请用“设备铭牌 CSV”单独维护，不混入驱动点表。</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>点位名称</th><th>设备名称</th><th>设备类型</th><th>读写</th><th>从站</th><th>地址</th><th>数据类型</th><th>单位</th></tr>
            </thead>
            <tbody id="pointRows"></tbody>
          </table>
        </div>
      </div>

      <div class="card full">
        <h2>最近报文与写入事件</h2>
        <div id="events" class="events"></div>
      </div>
    </section>
  </main>

  <script>
    const servicePill = document.getElementById("servicePill");
    const tickButton = document.getElementById("tickButton");
    const toggleModbusButton = document.getElementById("toggleModbusButton");
    const saveModbusButton = document.getElementById("saveModbusButton");
    const refreshButton = document.getElementById("refreshButton");
    const modbusHost = document.getElementById("modbusHost");
    const modbusPort = document.getElementById("modbusPort");
    let runtime = null;

    refreshButton.addEventListener("click", refresh);
    tickButton.addEventListener("click", async () => {
      if (!runtime) return;
      await post(runtime.service.autoTick.running ? "/api/runtime/pause" : "/api/runtime/resume", { seconds: 1 });
      await refresh();
    });
    toggleModbusButton.addEventListener("click", async () => {
      if (!runtime) return;
      await post(runtime.service.modbus.running ? "/api/modbus/stop" : "/api/modbus/start", {});
      await refresh();
    });
    saveModbusButton.addEventListener("click", async () => {
      await post("/api/modbus/config", { host: modbusHost.value, port: Number(modbusPort.value) });
      await refresh();
    });

    async function refresh() {
      const [runtimePayload, pcRowsPayload, statePayload] = await Promise.all([
        fetchJson("/api/runtime"),
        fetchJson("/api/point-table.pc"),
        fetchJson("/api/state"),
      ]);
      runtime = runtimePayload;
      renderRuntime(runtimePayload);
      renderPointRows(pcRowsPayload.rows || []);
      renderEvents(statePayload.events || []);
    }

    function renderRuntime(payload) {
      const summary = payload.summary || {};
      const service = payload.service || {};
      const modbus = service.modbus || {};
      document.getElementById("deviceCount").textContent = summary.deviceCount ?? "-";
      document.getElementById("tagCount").textContent = summary.tagCount ?? "-";
      document.getElementById("runningCompressors").textContent = summary.runningCompressors ?? "-";
      document.getElementById("loadedCompressors").textContent = summary.loadedCompressors ?? "-";
      document.getElementById("restAddress").textContent = "http://" + service.restHost + ":" + service.restPort;
      if (document.activeElement !== modbusHost) modbusHost.value = displayHost(modbus.host);
      if (document.activeElement !== modbusPort) modbusPort.value = modbus.port || 15020;
      tickButton.textContent = service.autoTick && service.autoTick.running ? "暂停仿真" : "恢复仿真";
      toggleModbusButton.textContent = modbus.running ? "停用 Modbus" : "启用 Modbus";
      servicePill.className = "pill " + (modbus.running ? "ok" : "");
      servicePill.querySelector("span:last-child").textContent = modbus.running ? "Modbus 输出中" : "Modbus 已停用";
    }

    function renderPointRows(rows) {
      document.getElementById("pointRows").innerHTML = rows.slice(0, 180).map((row) => (
        "<tr>" +
        "<td>" + esc(row["点位名称"]) + "</td>" +
        "<td>" + esc(row["设备名称"]) + "</td>" +
        "<td>" + esc(row["设备类型"]) + "</td>" +
        "<td>" + esc(row["读写"]) + "</td>" +
        "<td>" + esc(row["从站"]) + "</td>" +
        "<td>" + esc(row["地址"]) + "</td>" +
        "<td>" + esc(row["数据类型"]) + "</td>" +
        "<td>" + esc(row["单位"]) + "</td>" +
        "</tr>"
      )).join("");
    }

    function renderEvents(events) {
      const recent = events.slice(-20).reverse();
      document.getElementById("events").innerHTML = recent.length ? recent.map((event) => (
        "<div class='event'><strong>" + esc(event.type) + "</strong>" +
        "<small>" + esc(event.at || "") + " " + esc(event.unitId ? "从站 " + event.unitId : "") + " " + esc(event.address != null ? "地址 " + event.address : "") + "</small></div>"
      )).join("") : "<div class='event'>暂无读写事件</div>";
    }

    async function fetchJson(url) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    }

    async function post(url, body) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    }

    function esc(value) {
      return String(value ?? "").replace(/[&<>"']/g, (char) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char]);
    }

    function displayHost(host) {
      const value = String(host || "").trim();
      if (!value || value === "0.0.0.0" || value === "::" || value === "[::]") return window.location.hostname || "127.0.0.1";
      return value;
    }

    refresh().catch((error) => {
      servicePill.querySelector("span:last-child").textContent = error.message;
    });
  </script>
</body>
</html>`;
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim() ? JSON.parse(text) : {};
}

function parseOptionalBoolean(value) {
  if (value == null || value === "") return undefined;
  if (["1", "true", "yes"].includes(value.toLowerCase())) return true;
  if (["0", "false", "no"].includes(value.toLowerCase())) return false;
  return undefined;
}
