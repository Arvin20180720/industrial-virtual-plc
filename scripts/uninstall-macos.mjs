#!/usr/bin/env node
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const home = homedir();
const uid = process.getuid?.();
const label = "com.industrial.virtual-plc";
const launchAgentPath = join(home, "Library", "LaunchAgents", `${label}.plist`);
const applicationRoot = join(home, "Library", "Application Support", "IndustrialVirtualPLC");

if (process.platform !== "darwin") throw new Error("This uninstaller only supports macOS.");
if (!Number.isInteger(uid)) throw new Error("Unable to determine the current macOS user id.");

await execFileAsync("launchctl", ["bootout", `gui/${uid}/${label}`]).catch(() => {});
await rm(launchAgentPath, { force: true });
await rm(applicationRoot, { recursive: true, force: true });
console.log(`Uninstalled ${label}`);
