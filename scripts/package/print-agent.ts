/**
 * Builds "ITopMed-Printer.exe" (print-agent/Agent.cs), the small tray program that prints receipts
 * and papers straight to the clinic's printers for people who use the website. It is compiled with
 * the C# compiler and the .NET Framework that are part of every Windows 10 / 11, so the file is tiny
 * and needs nothing installed. `npm run package:printer` -> dist/ITopMed-Printer.exe. Windows only.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const PRINT_AGENT_FILE = "ITopMed-Printer.exe";

export function buildPrintAgent(outDir: string): string {
  if (process.platform !== "win32") throw new Error("The printer program is built on Windows.");
  const windows = process.env.SystemRoot ?? "C:\\Windows";
  const net = path.join(windows, "Microsoft.NET", "Framework64", "v4.0.30319");
  const meta = path.join(windows, "System32", "WinMetadata");
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, PRINT_AGENT_FILE);
  const refs = [
    ...[
      "System.dll",
      "System.Core.dll",
      "System.Drawing.dll",
      "System.Windows.Forms.dll",
      "System.Management.dll",
      "System.Web.Extensions.dll",
      "System.Runtime.dll",
      "System.Threading.Tasks.dll",
      "System.Runtime.InteropServices.WindowsRuntime.dll",
      "System.Runtime.WindowsRuntime.dll",
    ].map((f) => path.join(net, f)),
    ...["Windows.Foundation.winmd", "Windows.Data.winmd", "Windows.Storage.winmd"].map((f) => path.join(meta, f)),
  ];
  execFileSync(
    path.join(net, "csc.exe"),
    [
      "/nologo",
      "/noconfig",
      "/target:winexe",
      "/platform:x64",
      "/optimize+",
      "/codepage:65001",
      `/out:${out}`,
      `/win32icon:${path.resolve("public", "icons", "itopmed.ico")}`,
      ...refs.map((r) => `/reference:${r}`),
      path.resolve("print-agent", "Agent.cs"),
    ],
    { stdio: "inherit" },
  );
  return out;
}

if (process.argv[1] && path.basename(process.argv[1]).startsWith("print-agent")) {
  const out = buildPrintAgent(path.resolve("dist"));
  console.log(`Ready: ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
}
