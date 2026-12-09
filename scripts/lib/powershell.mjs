/**
 * Run Windows PowerShell 5.1 with a module path that only contains the
 * Windows PowerShell module directories. The executable is located through
 * `%SystemRoot%`, never PATH, so a shadowing directory entry cannot replace it.
 *
 * When `PSModulePath` also lists PowerShell 7 modules (a side effect of some
 * shells and CI setups), 5.1 tries to load their extended type data and
 * `Microsoft.PowerShell.Security` fails with "the member ... is already
 * present", which breaks `Get-AuthenticodeSignature` for no useful reason.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

function windowsSystemRoot() {
  return process.env.SystemRoot || String.raw`C:\Windows`;
}

function windowsPowerShellModulePath() {
  const home = process.env.USERPROFILE;
  return [
    home && join(home, "Documents", "WindowsPowerShell", "Modules"),
    join(windowsSystemRoot(), "System32", "WindowsPowerShell", "v1.0", "Modules"),
  ]
    .filter((path) => path && existsSync(path))
    .join(";");
}

export function runPowerShell(script) {
  const powershell = join(windowsSystemRoot(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return execFileSync(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, PSModulePath: windowsPowerShellModulePath() },
    },
  );
}
