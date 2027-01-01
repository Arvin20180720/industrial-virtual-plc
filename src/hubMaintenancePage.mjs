import { maintenancePage } from "./maintenancePage.mjs";

export function hubMaintenancePage(defaultProjectId) {
  const selector = `
      <label class="project-picker">
        <span>当前项目</span>
        <select id="projectPicker" aria-label="当前虚拟 PLC 项目"></select>
      </label>`;
  const bootstrap = `
  <script>
    (() => {
      const defaultProjectId = ${JSON.stringify(defaultProjectId)};
      const params = new URLSearchParams(window.location.search);
      const projectId = params.get("projectId") || defaultProjectId;
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const raw = typeof input === "string" ? input : input.url;
        const url = new URL(raw, window.location.href);
        if (url.origin === window.location.origin && url.pathname.startsWith("/api/") && url.pathname !== "/api/projects") {
          if (!url.searchParams.has("projectId")) url.searchParams.set("projectId", projectId);
          input = typeof input === "string" ? url.pathname + url.search + url.hash : new Request(url, input);
        }
        return nativeFetch(input, init);
      };
      for (const anchor of document.querySelectorAll("a[href]")) {
        const url = new URL(anchor.getAttribute("href"), window.location.href);
        if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/") || url.pathname === "/api/projects") continue;
        url.searchParams.set("projectId", projectId);
        anchor.setAttribute("href", url.pathname + url.search + url.hash);
      }
      Promise.all([
        nativeFetch("/api/projects").then((response) => response.json()),
        nativeFetch("/api/network-addresses").then((response) => response.json()).catch(() => ({})),
      ]).then(([payload, network]) => {
          const picker = document.getElementById("projectPicker");
          const currentProject = (payload.projects || []).find((project) => project.id === projectId);
          function endpoint({ bindHost, host, port }) {
            const wildcard = ["0.0.0.0", "::"].includes(bindHost);
            const configured = network.addresses?.some(item => item.address === host);
            const address = wildcard ? (configured ? host : network.preferredAddress) : (bindHost || host);
            if (!address) return "未识别";
            return (address.includes(":") ? "[" + address + "]" : address) + ":" + port;
          }
          for (const project of payload.projects || []) {
            const option = document.createElement("option");
            option.value = project.id;
            option.textContent = project.name + " · " + endpoint(project.modbus);
            option.selected = project.id === projectId;
            picker.appendChild(option);
          }
          const accessAddress = document.getElementById("modbusAccessAddress");
          const addressNote = document.getElementById("modbusAddressNote");
          accessAddress.textContent = currentProject ? endpoint(currentProject.modbus) : "未识别";
          if (accessAddress.textContent !== "未识别") {
            addressNote.hidden = true;
          } else {
            addressNote.hidden = false;
            addressNote.className = "address-note warning";
            addressNote.textContent = "未识别到可用物理网卡地址，请检查本机网络连接。";
          }
          picker.addEventListener("change", () => {
            const next = new URL(window.location.href);
            next.searchParams.set("projectId", picker.value);
            window.location.assign(next);
          });
        });
      const saveButton = document.getElementById("saveModbusButton");
      if (saveButton) {
        saveButton.disabled = true;
        saveButton.textContent = "端点由项目清单管理";
      }
      for (const input of [document.getElementById("modbusHost"), document.getElementById("modbusPort")]) {
        if (input) input.readOnly = true;
      }
    })();
  </script>`;
  return maintenancePage()
    .replace("</style>", `
    .project-picker { min-width: 340px; }
    .project-picker select {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 9px 34px 9px 11px;
      background: #fff;
      color: var(--text);
      font: inherit;
    }
    .access-address {
      display: grid;
      gap: 5px;
      margin: 0 0 12px;
      padding: 12px 14px;
      border: 1px solid rgba(18, 132, 255, 0.28);
      border-radius: 12px;
      background: rgba(18, 132, 255, 0.07);
    }
    .access-address span { color: var(--muted); font-size: 12px; }
    .access-address strong { font-size: 20px; letter-spacing: 0.01em; }
    .address-note { color: var(--muted); font-size: 12px; line-height: 1.5; }
    .address-note.warning { color: #b45309; }
    button:disabled { cursor: not-allowed; opacity: 0.62; }
    @media (max-width: 720px) { .project-picker { min-width: 100%; } }
  </style>`)
    .replace('<div id="servicePill"', `${selector}<div id="servicePill"`)
    .replace("<h2>通讯输出</h2>", `<h2>通讯输出</h2>
          <div class="access-address" aria-live="polite">
            <span>当前可用地址</span>
            <strong id="modbusAccessAddress">识别中…</strong>
            <small id="modbusAddressNote" class="address-note">正在读取本机网卡地址。</small>
          </div>`)
    .replace(`<div class="form">
            <label><span>对外 IP</span><input id="modbusHost" value="127.0.0.1" /></label>
            <label><span>端口</span><input id="modbusPort" type="number" value="15020" /></label>
          </div>`, `<input id="modbusHost" type="hidden" value="127.0.0.1" />
          <div class="form">
            <label><span>端口</span><input id="modbusPort" type="number" value="15020" /></label>
          </div>`)
    .replace("<script>", `${bootstrap}<script>`);
}
