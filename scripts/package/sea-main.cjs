/*
 * "ITop Med.exe" - the entry of the packaged Windows app (Node single executable).
 * Built-in modules only. It sets where the program and its data live, makes the
 * Desktop / Start menu shortcuts on first use, and hands over to the bundled
 * controller (app-control.mjs) running on the bundled Node runtime.
 *
 *   ITop Med.exe            open ITop Med (starts the server if needed)
 *   ITop Med.exe --admin    open the control panel (ITop Med Boshqaruv)
 *   ITop Med.exe --stop     stop the server
 *   ITop Med.exe --no-window --after-update=<pid>   (automatic update) start once <pid> has stopped
 */
/* eslint-disable @typescript-eslint/no-require-imports -- a Node single executable's main script must be CommonJS */
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const exe = process.execPath;
const root = path.dirname(exe);
const home = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "ITopMed");
const args = process.argv.slice(1).filter((a) => a.startsWith("--"));
const cmd = args.includes("--stop") ? "stop" : "start";

fs.mkdirSync(home, { recursive: true });

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// An automatic update (scripts/lib/auto-update.ts) starts this exe while the old version is still
// stopping: wait until it has stopped (ports and database released), at most 2 minutes.
const after = args.find((a) => a.startsWith("--after-update="));
if (after) {
  const pid = Number(after.slice("--after-update=".length));
  for (let i = 0; i < 240 && Number.isInteger(pid) && pid > 0 && alive(pid); i++) sleepSync(500);
}

/** version.json of a program folder (written by build-win.ts), or null for builds made before it existed. */
function buildOf(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, "version.json"), "utf8"));
    return typeof v.commitTime === "number" ? v : null;
  } catch {
    return null;
  }
}

// Every entry point (an old folder's exe, the desktop shortcut, autostart) opens the NEWEST good
// version: one downloaded automatically into %LOCALAPPDATA%\ITopMed\versions, if newer than this one.
const mine = buildOf(root);
if (cmd === "start") {
  let best = null;
  try {
    for (const name of fs.readdirSync(path.join(home, "versions"))) {
      const dir = path.join(home, "versions", name);
      const info = buildOf(dir);
      if (!info || info.build !== name || fs.existsSync(path.join(dir, ".bad")) || !fs.existsSync(path.join(dir, "ITop Med.exe"))) continue;
      if (info.commitTime > (best ? best.info.commitTime : mine ? mine.commitTime : 0)) best = { dir, info };
    }
  } catch {
    /* no versions folder yet */
  }
  if (best && path.resolve(best.dir) !== path.resolve(root)) {
    spawn(path.join(best.dir, "ITop Med.exe"), args.filter((a) => !a.startsWith("--after-update=")), {
      cwd: best.dir,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      // If the newer version cannot start, it comes back to this one (scripts/local.ts).
      env: { ...process.env, ITM_PREVIOUS_EXE: exe },
    }).unref();
    process.exit(0);
  }
}

/**
 * The runtime used from one fixed place, %LOCALAPPDATA%\ITopMed\runtime\node.exe, whichever
 * version runs: Windows Firewall allows the clinic network for that exact program path, so
 * phones keep reaching the server after every update. Copied from this folder when missing or
 * of another Node version; if it is in use, this folder's own runtime is used for now.
 */
function runtime() {
  const own = path.join(root, "runtime", "node.exe");
  const stable = path.join(home, "runtime", "node.exe");
  const stamp = path.join(home, "runtime", "node.version");
  const want = mine ? mine.node : String(fs.statSync(own).size);
  try {
    if (fs.existsSync(stable) && fs.readFileSync(stamp, "utf8") === want) return stable;
  } catch {
    /* not copied yet */
  }
  try {
    fs.mkdirSync(path.dirname(stable), { recursive: true });
    fs.copyFileSync(own, `${stable}.new`);
    fs.renameSync(`${stable}.new`, stable);
    fs.writeFileSync(stamp, want);
    return stable;
  } catch {
    fs.rmSync(`${stable}.new`, { force: true });
    return own;
  }
}
const node = cmd === "start" ? runtime() : fs.existsSync(path.join(home, "runtime", "node.exe")) ? path.join(home, "runtime", "node.exe") : path.join(root, "runtime", "node.exe");

/** Desktop + Start menu shortcuts that point at THIS exe (re-made when the program folder moves). */
function ensureShortcuts() {
  const marker = path.join(home, "shortcuts.path");
  try {
    if (fs.readFileSync(marker, "utf8") === exe) return;
  } catch {
    /* first use */
  }
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const items = [
    ["ITop Med", ""],
    ["ITop Med Boshqaruv", "--admin"],
    ["ITop Med - to'xtatish", "--stop"],
  ];
  const lines = ["$w = New-Object -ComObject WScript.Shell", "$d = [Environment]::GetFolderPath('Desktop')", "$m = Join-Path ([Environment]::GetFolderPath('Programs')) 'ITop Med'", "New-Item -ItemType Directory -Force -Path $m | Out-Null"];
  for (const [name, arg] of items) {
    for (const dir of ["$d", "$m"]) {
      lines.push(`$s = $w.CreateShortcut((Join-Path ${dir} ${q(name + ".lnk")})); $s.TargetPath = ${q(exe)}; $s.Arguments = ${q(arg)}; $s.WorkingDirectory = ${q(root)}; $s.IconLocation = ${q(exe + ",0")}; $s.Save()`);
    }
  }
  try {
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", lines.join("; ")], { stdio: "ignore", windowsHide: true });
    fs.writeFileSync(marker, exe);
  } catch {
    /* shortcuts are a convenience; the exe still works */
  }
}

if (cmd === "start") ensureShortcuts();

const child = spawn(node, [path.join(root, "app-control.mjs"), cmd, ...args.filter((a) => a === "--admin" || a === "--no-window")], {
  cwd: root,
  // A detached console process on Windows shows a terminal window (windowsHide is ignored);
  // without detaching it is hidden and still outlives this exe.
  detached: process.platform !== "win32",
  windowsHide: true,
  stdio: "ignore",
  env: { ...process.env, ITM_PACKAGED: "1", ITM_ROOT: root, ITM_HOME: home },
});
child.unref();
