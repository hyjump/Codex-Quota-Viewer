import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export function buildWindowsResumeLaunchScript(command: string) {
  const argumentList = [
    "-NoExit",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    command,
  ]
    .map(powerShellSingleQuote)
    .join(", ");

  return `Start-Process powershell.exe -ArgumentList @(${argumentList})`;
}

export async function launchResumeCommand(command: string) {
  if (process.platform === "darwin") {
    await execFileAsync("osascript", [
      "-e",
      `tell application "Terminal" to do script ${JSON.stringify(command)}`,
      "-e",
      'tell application "Terminal" to activate',
    ]);

    return true;
  }

  if (process.platform === "win32") {
    await execFileAsync("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      buildWindowsResumeLaunchScript(command),
    ]);

    return true;
  }

  return false;
}

function powerShellSingleQuote(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}
