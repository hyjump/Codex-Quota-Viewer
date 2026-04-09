import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const vendorDir = path.join(repoRoot, "Vendor", "CodexMM");
const windowsAppDir = path.join(repoRoot, "WindowsApp");
const bundleRoot = path.join(windowsAppDir, "bundle", "SessionManager");
const bundleAppDir = path.join(bundleRoot, "App");
const bundleRuntimeDir = path.join(bundleRoot, "Runtime");
const npmCommand = process.platform === "win32" ? "npm" : "npm";

rmSync(bundleRoot, { recursive: true, force: true });
mkdirSync(bundleAppDir, { recursive: true });
mkdirSync(bundleRuntimeDir, { recursive: true });

if (!existsSync(path.join(vendorDir, "node_modules"))) {
  runCommand(npmCommand, ["install"], vendorDir);
}

runCommand(npmCommand, ["run", "build"], vendorDir);

for (const entry of ["dist", "package.json", "package-lock.json"]) {
  cpSync(path.join(vendorDir, entry), path.join(bundleAppDir, entry), {
    recursive: true,
  });
}

runCommand(npmCommand, ["ci", "--omit=dev"], bundleAppDir);
cpSync(process.execPath, path.join(bundleRuntimeDir, "node.exe"));

function runCommand(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
