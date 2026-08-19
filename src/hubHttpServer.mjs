import { createServer } from "node:http";

import { createHttpRequestHandler } from "./httpServer.mjs";
import { hubMaintenancePage } from "./hubMaintenancePage.mjs";
import { currentNetworkAccess } from "./networkAccess.mjs";

export function createHubHttpServer(hub, { networkAccess = currentNetworkAccess } = {}) {
  const handlers = new Map(
    hub.projects.map((project) => [project.id, createHttpRequestHandler(project.simulator, project.controls)]),
  );

  return createServer(async (request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/ui")) {
      return sendHtml(response, 200, hubMaintenancePage(hub.defaultProjectId));
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return sendJson(response, 200, {
        ok: true,
        service: "industrial-virtual-plc",
        serviceVersion: hub.serviceVersion,
        projectCount: hub.projects.length,
        projects: hub.listProjects(),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/projects") {
      return sendJson(response, 200, {
        schemaVersion: hub.schemaVersion,
        serviceVersion: hub.serviceVersion,
        projects: hub.listProjects(),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/network-addresses") {
      return sendJson(response, 200, {
        schemaVersion: "virtual-plc-network-addresses.v1",
        ...networkAccess(),
      });
    }

    const prefixed = projectRoute(url.pathname);
    const projectId = prefixed?.projectId || url.searchParams.get("projectId") || hub.defaultProjectId;
    const handler = handlers.get(projectId);
    if (!handler) {
      return sendJson(response, 404, {
        error: `Unknown virtual PLC project: ${projectId}`,
        code: "VPLC_PROJECT_NOT_FOUND",
      });
    }
    if (prefixed) {
      url.pathname = prefixed.pathname;
      request.url = `${url.pathname}${url.search}`;
    }
    return handler(request, response);
  });
}

function projectRoute(pathname) {
  const match = pathname.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
  if (!match) return null;
  const suffix = match[2] || "/runtime";
  return {
    projectId: decodeURIComponent(match[1]),
    pathname: `/api${suffix}`,
  };
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
  });
  response.end(JSON.stringify(body, null, 2));
}

function sendHtml(response, statusCode, body) {
  response.writeHead(statusCode, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
}
