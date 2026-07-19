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
      nativeFetch("/api/projects")
        .then((response) => response.json())
        .then((payload) => {
          const picker = document.getElementById("projectPicker");
          for (const project of payload.projects || []) {
            const option = document.createElement("option");
            option.value = project.id;
            option.textContent = project.name + " · " + project.modbus.host + ":" + project.modbus.port;
            option.selected = project.id === projectId;
            picker.appendChild(option);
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
    button:disabled { cursor: not-allowed; opacity: 0.62; }
    @media (max-width: 720px) { .project-picker { min-width: 100%; } }
  </style>`)
    .replace('<div id="servicePill"', `${selector}<div id="servicePill"`)
    .replace("<script>", `${bootstrap}<script>`);
}
