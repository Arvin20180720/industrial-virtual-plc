#!/usr/bin/env node
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const home = homedir();
const uid = process.getuid?.();
const label = "com.industrial.virtual-plc";
const applicationRoot = join(home, "Library", "Application Support", "IndustrialVirtualPLC");
const stagingRoot = `${applicationRoot}.staging`;
const launchAgentPath = join(home, "Library", "LaunchAgents", `${label}.plist`);
const logDirectory = join(home, "Library", "Logs", "IndustrialVirtualPLC");
const registry = JSON.parse(await readFile(join(root, "projects.json"), "utf8"));

if (process.platform !== "darwin") throw new Error("This installer only supports macOS.");
if (!Number.isInteger(uid)) throw new Error("Unable to determine the current macOS user id.");

await rm(stagingRoot, { recursive: true, force: true });
await mkdir(stagingRoot, { recursive: true });
for (const entry of ["hub.mjs", "server.mjs", "projects.json", "package.json", "src", "fixtures"]) {
  await cp(join(root, entry), join(stagingRoot, entry), { recursive: true });
}
await rm(applicationRoot, { recursive: true, force: true });
await cp(stagingRoot, applicationRoot, { recursive: true });
await rm(stagingRoot, { recursive: true, force: true });
await mkdir(dirname(launchAgentPath), { recursive: true });
await mkdir(logDirectory, { recursive: true });
await writeFile(launchAgentPath, launchAgentPlist(), "utf8");

await execFileAsync("launchctl", ["bootout", `gui/${uid}/${label}`]).catch(() => {});
await bootstrapLaunchAgent();
await execFileAsync("launchctl", ["enable", `gui/${uid}/${label}`]);
await execFileAsync("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`]);

console.log(`Installed ${label}`);
console.log("Management: http://127.0.0.1:18880");
console.log("Projects: 8");
console.log(`Modbus TCP: ${registry.service?.modbusPublicHost || "see projects.json"}:15020-15027`);

async function bootstrapLaunchAgent() {
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await execFileAsync("launchctl", ["bootstrap", `gui/${uid}`, launchAgentPath]);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, attempt * 250));
    }
  }
  throw lastError;
}

function launchAgentPlist() {
  const node = join(home, ".local", "bin", "node");
  const hub = join(applicationRoot, "hub.mjs");
  const projects = join(applicationRoot, "projects.json");
  const stdout = join(logDirectory, "service.log");
  const stderr = join(logDirectory, "service-error.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(hub)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(applicationRoot)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>VPLC_PROJECTS_PATH</key>
    <string>${xml(projects)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${xml(stdout)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(stderr)}</string>
</dict>
</plist>
`;
}

function xml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
