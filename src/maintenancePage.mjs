export function maintenancePage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>虚拟 PLC 调试台</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #edf3f7;
      --panel: rgba(255, 255, 255, 0.9);
      --line: #d7e0e6;
      --text: #16222b;
      --muted: #667784;
      --blue: #1284ff;
      --green: #18a676;
      --red: #df4d5f;
      --amber: #b7791f;
      --shadow: 0 18px 50px rgba(25, 45, 62, 0.12);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Segoe UI", sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 18% 0%, rgba(18, 132, 255, 0.14), transparent 30%),
        linear-gradient(180deg, #f8fbfd 0%, var(--bg) 100%);
      min-height: 100vh;
    }
    main { max-width: 1360px; margin: 0 auto; padding: 22px 22px 36px; }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      margin-bottom: 16px;
    }
    h1 { margin: 0; font-size: 26px; letter-spacing: 0; }
    h2 { margin: 0; font-size: 17px; }
    .sub { color: var(--muted); margin-top: 6px; font-size: 14px; }
    .topbar { display: flex; align-items: center; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
    .status-row {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 16px;
    }
    .layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 16px; align-items: start; }
    .tools { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 16px; margin-top: 16px; }
    .card {
      background: var(--panel);
      border: 1px solid rgba(215, 224, 230, 0.88);
      border-radius: 16px;
      box-shadow: var(--shadow);
      padding: 16px;
      backdrop-filter: blur(18px);
    }
    .metric {
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px;
      background: rgba(255, 255, 255, 0.72);
      min-height: 74px;
    }
    .metric span { display: block; color: var(--muted); font-size: 12px; margin-bottom: 7px; }
    .metric strong { font-size: 20px; font-weight: 760; font-variant-numeric: tabular-nums; }
    .metric em { font-style: normal; color: var(--muted); font-size: 12px; margin-left: 3px; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      border-radius: 999px;
      padding: 8px 11px;
      border: 1px solid var(--line);
      background: rgba(255, 255, 255, 0.76);
      color: var(--muted);
      font-size: 13px;
      white-space: nowrap;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--red); }
    .ok .dot { background: var(--green); }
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
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    input, select {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 10px 11px;
      font: inherit;
      background: #fff;
    }
    label { display: grid; gap: 6px; color: var(--muted); font-size: 12px; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 12px; }
    .hint { color: var(--muted); font-size: 13px; line-height: 1.7; margin: 10px 0 0; }
    .section-title { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    .small { color: var(--muted); font-size: 12px; }
    .sidebar-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
    .device-list { display: grid; gap: 8px; max-height: calc(100vh - 290px); overflow: auto; padding-right: 2px; margin-top: 10px; }
    .device-btn {
      width: 100%;
      justify-content: space-between;
      min-height: 48px;
      padding: 10px 11px;
      text-align: left;
      background: rgba(255, 255, 255, 0.74);
    }
    .device-btn.active { border-color: rgba(18, 132, 255, 0.56); background: rgba(18, 132, 255, 0.08); }
    .device-main { min-width: 0; }
    .device-name { display: block; font-weight: 730; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .device-type { display: block; color: var(--muted); font-size: 12px; margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count { color: var(--muted); font-size: 12px; white-space: nowrap; }
    .filters { display: grid; grid-template-columns: minmax(190px, 1fr) 132px 110px; gap: 10px; align-items: end; margin-bottom: 12px; }
    .checkline { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; min-height: 40px; }
    .checkline input { width: 16px; height: 16px; }
    .table-wrap {
      border: 1px solid var(--line);
      border-radius: 12px;
      overflow: auto;
      max-height: calc(100vh - 345px);
      background: #fff;
    }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid #edf2f5; text-align: left; white-space: nowrap; }
    th { background: #f8fafb; color: var(--muted); font-weight: 650; position: sticky; top: 0; z-index: 1; }
    tbody tr:last-child td { border-bottom: 0; }
    .value-cell { font-variant-numeric: tabular-nums; font-weight: 760; }
    tr.changed .value-cell {
      color: var(--blue);
      background: rgba(18, 132, 255, 0.13);
      border-radius: 8px;
      padding: 3px 7px;
    }
    .tag-rw { color: var(--amber); font-weight: 680; }
    .tag-w { color: var(--red); font-weight: 680; }
    .write-cell { display: grid; grid-template-columns: 82px 54px; gap: 6px; align-items: center; }
    .write-cell input { padding: 7px 8px; border-radius: 8px; }
    .write-cell button { min-height: 34px; padding: 7px 9px; border-radius: 8px; font-size: 12px; }
    .events { max-height: 292px; overflow: auto; display: grid; gap: 8px; }
    .event {
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 9px 10px;
      background: rgba(255, 255, 255, 0.74);
      font-size: 13px;
    }
    .event small { display: block; color: var(--muted); margin-top: 3px; }
    .compact-tools { display: grid; gap: 16px; }
    .form { display: grid; grid-template-columns: 1fr 120px; gap: 10px; }
    @media (max-width: 980px) {
      main { padding: 18px 14px 30px; }
      header { align-items: flex-start; flex-direction: column; }
      .layout, .tools, .status-row, .form, .filters { grid-template-columns: 1fr; }
      .device-list { max-height: 260px; }
      .table-wrap { max-height: 520px; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>虚拟 PLC 调试台</h1>
        <div class="sub">看实时点值、写入测试点、导出 PC 点表、检查协议报文。</div>
      </div>
      <div class="topbar">
        <div id="servicePill" class="pill"><span class="dot"></span><span>读取中</span></div>
        <button id="tickButton" class="primary" type="button">暂停仿真</button>
        <button id="refreshButton" type="button">刷新</button>
      </div>
    </header>

    <section class="status-row">
      <div class="metric"><span>当前项目设备</span><strong id="deviceCount">-</strong><em>台/套</em></div>
      <div class="metric"><span>当前项目点位</span><strong id="tagCount">-</strong><em>点</em></div>
      <div class="metric"><span>仿真状态</span><strong id="simulationStatus">-</strong></div>
      <div class="metric"><span>仿真步长</span><strong id="simulationStep">-</strong><em>秒</em></div>
      <div class="metric"><span>Modbus 端口</span><strong id="modbusPortMetric">-</strong></div>
      <div class="metric"><span>通讯状态</span><strong id="modbusStatus">-</strong></div>
    </section>

    <section class="layout">
      <div class="card">
        <div class="sidebar-head">
          <h2>设备与点位</h2>
          <span id="selectedCount" class="small">-</span>
        </div>
        <input id="deviceSearch" placeholder="搜索设备或类型" />
        <div id="deviceList" class="device-list"></div>
      </div>

      <div class="card">
        <div class="section-title">
          <div>
            <h2 id="pointTitle">实时点值</h2>
            <div id="pointSubtitle" class="small">每 2 秒刷新，变化值会短暂高亮</div>
          </div>
          <a class="button" href="api/state" target="_blank">实时 JSON</a>
        </div>
        <div class="filters">
          <label><span>搜索点位</span><input id="pointSearch" placeholder="点位名称 / code / 地址" /></label>
          <label><span>读写过滤</span>
            <select id="rwFilter">
              <option value="">全部</option>
              <option value="writable">可写</option>
              <option value="readonly">只读</option>
            </select>
          </label>
          <label class="checkline"><input id="changedOnly" type="checkbox" />只看变化</label>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>点位</th>
                <th>code</th>
                <th>实时值</th>
                <th>单位</th>
                <th>读写</th>
                <th>从站/地址</th>
                <th>类型</th>
                <th>写入</th>
              </tr>
            </thead>
            <tbody id="pointRows"></tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="tools">
      <div class="card">
        <h2>最近报文</h2>
        <div id="events" class="events"></div>
      </div>

      <div class="card compact-tools">
        <div>
          <h2>点表导出</h2>
          <div class="toolbar">
            <select id="pcSlave" aria-label="PC 导出从站"></select>
            <a class="button primary" id="pcCsv" href="api/point-table.pc.csv">PC 导入版 CSV</a>
            <a class="button" href="api/point-table.csv">完整调试 CSV</a>
            <a class="button" href="api/device-nameplates.csv">设备铭牌 CSV</a>
            <a class="button" href="api/point-table" target="_blank">完整 JSON</a>
          </div>
          <p class="hint">PC 导入版只包含 PLC/网关实时点位。额定功率、公称容积流量等铭牌资料请用“设备铭牌 CSV”单独维护，不混入驱动点表。</p>
        </div>

        <div>
          <h2>通讯输出</h2>
          <div class="form">
            <label><span>对外 IP</span><input id="modbusHost" value="127.0.0.1" /></label>
            <label><span>端口</span><input id="modbusPort" type="number" value="15020" /></label>
          </div>
          <div class="toolbar">
            <button id="saveModbusButton" class="primary" type="button">保存并重启</button>
            <button id="toggleModbusButton" type="button">停用 Modbus</button>
          </div>
          <p class="hint">REST 维护台：<span id="restAddress">-</span>。Modbus 监听：<span id="modbusBindAddress">-</span>。</p>
        </div>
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
    const deviceSearch = document.getElementById("deviceSearch");
    const pointSearch = document.getElementById("pointSearch");
    const rwFilter = document.getElementById("rwFilter");
    const changedOnly = document.getElementById("changedOnly");
    let runtime = null;
    let state = null;
    let tags = [];
    let selectedDevice = "__all__";
    let previousValues = new Map();
    let changedTags = new Set();

    refreshButton.addEventListener("click", refresh);
    deviceSearch.addEventListener("input", renderDeviceList);
    pointSearch.addEventListener("input", renderPointRows);
    rwFilter.addEventListener("change", renderPointRows);
    changedOnly.addEventListener("change", renderPointRows);
    tickButton.addEventListener("click", async () => {
      if (!runtime) return;
      await post(runtime.service.autoTick.running ? "api/runtime/pause" : "api/runtime/resume", { seconds: 1 });
      await refresh();
    });
    toggleModbusButton.addEventListener("click", async () => {
      if (!runtime) return;
      await post(runtime.service.modbus.running ? "api/modbus/stop" : "api/modbus/start", {});
      await refresh();
    });
    saveModbusButton.addEventListener("click", async () => {
      await post("api/modbus/config", { host: modbusHost.value.trim(), port: Number(modbusPort.value) });
      await refresh();
    });

    async function refresh() {
      const payloads = await Promise.all([
        fetchJson("api/runtime"),
        fetchJson("api/tags"),
        fetchJson("api/state"),
      ]);
      runtime = payloads[0];
      const nextTags = payloads[1].tags || [];
      state = payloads[2];
      updateChangedTags(nextTags);
      tags = nextTags;
      renderRuntime(runtime);
      renderDeviceList();
      renderPointRows();
      renderEvents(state.events || []);
    }

    function renderRuntime(payload) {
      const summary = payload.summary || {};
      const service = payload.service || {};
      const modbus = service.modbus || {};
      document.getElementById("deviceCount").textContent = summary.deviceCount ?? "-";
      document.getElementById("tagCount").textContent = summary.tagCount ?? "-";
      document.getElementById("simulationStatus").textContent = service.autoTick && service.autoTick.running ? "运行中" : "已暂停";
      document.getElementById("simulationStep").textContent = formatNumber(service.autoTick && service.autoTick.seconds);
      document.getElementById("modbusPortMetric").textContent = modbus.port || "-";
      document.getElementById("modbusStatus").textContent = modbus.running ? "输出中" : "已停用";
      document.getElementById("restAddress").textContent = "http://" + service.restHost + ":" + service.restPort;
      document.getElementById("modbusBindAddress").textContent = (modbus.bindHost || modbus.host || "-") + ":" + (modbus.port || 15020);
      if (document.activeElement !== modbusHost) modbusHost.value = displayHost(modbus.host);
      if (document.activeElement !== modbusPort) modbusPort.value = modbus.port || 15020;
      tickButton.textContent = service.autoTick && service.autoTick.running ? "暂停仿真" : "恢复仿真";
      toggleModbusButton.textContent = modbus.running ? "停用 Modbus" : "启用 Modbus";
      servicePill.className = "pill " + (modbus.running ? "ok" : "");
      servicePill.querySelector("span:last-child").textContent = modbus.running ? "Modbus 输出中" : "Modbus 已停用";
    }

    function renderDeviceList() {
      const search = deviceSearch.value.trim().toLowerCase();
      const groups = groupedDevices();
      const visible = groups.filter((group) => {
        if (!search) return true;
        return group.name.toLowerCase().includes(search) || group.type.toLowerCase().includes(search);
      });
      document.getElementById("deviceList").innerHTML = visible.map((group) => (
        "<button class='device-btn " + (selectedDevice === group.id ? "active" : "") + "' type='button' data-device='" + escAttr(group.id) + "'>" +
        "<span class='device-main'><span class='device-name'>" + esc(group.name) + "</span><span class='device-type'>" + esc(group.type) + "</span></span>" +
        "<span class='count'>" + group.count + " 点</span>" +
        "</button>"
      )).join("");
      document.querySelectorAll("[data-device]").forEach((button) => {
        button.addEventListener("click", () => {
          selectedDevice = button.getAttribute("data-device") || "__all__";
          renderDeviceList();
          renderPointRows();
        });
      });
      document.getElementById("selectedCount").textContent = filteredTags().length + " 点";
    }

    function groupedDevices() {
      const map = new Map();
      for (const tag of tags) {
        const id = tag.deviceId || "__unknown__";
        if (!map.has(id)) {
          map.set(id, { id, name: tag.deviceName || "未命名设备", type: tag.deviceTypeCode || "-", count: 0 });
        }
        map.get(id).count += 1;
      }
      return [
        { id: "__all__", name: "全部点位", type: "站房与所有设备", count: tags.length },
        ...Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN")),
      ];
    }

    function renderPointRows() {
      const picker = document.getElementById("pcSlave");
      const units = [...new Set(tags.map(tag => tag.modbus?.unitId).filter(Number.isInteger))].sort((a,b) => a-b);
      if (picker.dataset.units !== units.join(",")) {
        picker.dataset.units = units.join(",");
        picker.replaceChildren(...units.map(u => new Option("从站 " + u, String(u))), new Option("全部从站", ""));
        picker.onchange = () => {
          document.getElementById("pcCsv").href = "api/point-table.pc.csv" + (picker.value ? "?slave=" + picker.value : "");
        };
        picker.onchange();
      }
      const rows = filteredTags();
      const selected = groupedDevices().find((group) => group.id === selectedDevice);
      document.getElementById("pointTitle").textContent = selected ? selected.name : "实时点值";
      document.getElementById("pointSubtitle").textContent = rows.length + " 个点，每 2 秒刷新，变化值会短暂高亮";
      document.getElementById("selectedCount").textContent = rows.length + " 点";
      document.getElementById("pointRows").innerHTML = rows.map((tag) => (
        "<tr class='" + (changedTags.has(tag.id) ? "changed" : "") + "'>" +
        "<td>" + esc(tag.parameterName) + "</td>" +
        "<td>" + esc(tag.parameterCode) + "</td>" +
        "<td><span class='value-cell'>" + esc(formatNumber(tag.value)) + "</span></td>" +
        "<td>" + esc(tag.unit) + "</td>" +
        "<td class='" + rwClass(tag.readWrite) + "'>" + esc(readWriteLabel(tag.readWrite)) + "</td>" +
        "<td>U" + esc(tag.modbus.unitId) + " / " + esc(tag.modbus.address) + "</td>" +
        "<td>" + esc(tag.dataType) + "</td>" +
        "<td>" + writeControl(tag) + "</td>" +
        "</tr>"
      )).join("");
      document.querySelectorAll("[data-write-tag]").forEach((button) => {
        button.addEventListener("click", async () => {
          const tagId = button.getAttribute("data-write-tag");
          const input = document.querySelector("[data-write-input='" + cssEscape(tagId) + "']");
          await post("api/tags/" + encodeURIComponent(tagId), { value: input ? input.value : "" });
          await refresh();
        });
      });
    }

    function filteredTags() {
      const text = pointSearch.value.trim().toLowerCase();
      const rw = rwFilter.value;
      return tags.filter((tag) => {
        if (selectedDevice !== "__all__" && tag.deviceId !== selectedDevice) return false;
        if (rw === "writable" && !String(tag.readWrite || "").includes("w")) return false;
        if (rw === "readonly" && String(tag.readWrite || "").includes("w")) return false;
        if (changedOnly.checked && !changedTags.has(tag.id)) return false;
        if (!text) return true;
        return [
          tag.parameterName,
          tag.parameterCode,
          tag.deviceName,
          tag.deviceTypeCode,
          tag.modbus && tag.modbus.address,
        ].some((value) => String(value || "").toLowerCase().includes(text));
      });
    }

    function updateChangedTags(nextTags) {
      const nextChanged = new Set();
      for (const tag of nextTags) {
        const oldValue = previousValues.get(tag.id);
        if (oldValue !== undefined && String(oldValue) !== String(tag.value)) nextChanged.add(tag.id);
        previousValues.set(tag.id, tag.value);
      }
      changedTags = nextChanged;
    }

    function renderEvents(events) {
      const recent = events.slice(-24).reverse();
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

    function writeControl(tag) {
      if (!String(tag.readWrite || "").includes("w")) return "<span class='small'>-</span>";
      return "<span class='write-cell'><input data-write-input='" + escAttr(tag.id) + "' value='" + escAttr(tag.value) + "' /><button type='button' data-write-tag='" + escAttr(tag.id) + "'>写入</button></span>";
    }

    function formatNumber(value) {
      const number = Number(value);
      if (!Number.isFinite(number)) return value == null ? "-" : String(value);
      return String(Math.round(number * 100) / 100);
    }

    function displayHost(host) {
      const value = String(host || "").trim();
      if (!value || value === "0.0.0.0" || value === "::" || value === "[::]") return window.location.hostname || "127.0.0.1";
      return value;
    }

    function readWriteLabel(value) {
      const normalized = String(value || "r").toLowerCase();
      if (normalized === "rw") return "读写";
      if (normalized === "w") return "写";
      return "读";
    }

    function rwClass(value) {
      const normalized = String(value || "r").toLowerCase();
      if (normalized === "rw") return "tag-rw";
      if (normalized === "w") return "tag-w";
      return "";
    }

    function cssEscape(value) {
      return String(value || "").replace(/'/g, "\\\\'");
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

    function escAttr(value) {
      return esc(value).replaceAll(String.fromCharCode(96), "&#96;");
    }

    refresh().catch((error) => {
      servicePill.querySelector("span:last-child").textContent = error.message;
    });

    setInterval(() => {
      refresh().catch((error) => {
        servicePill.querySelector("span:last-child").textContent = error.message;
      });
    }, 2000);
  </script>
</body>
</html>`;
}
