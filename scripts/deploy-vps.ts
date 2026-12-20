/**
 * One-command manual deploy to the VPS (fallback when the GitHub Actions
 * "Deploy" workflow is not available). Usage: `npm run deploy:vps`
 *   --skip-pull   deploy the current working tree's HEAD without `git pull`
 *
 * Builds on THIS machine (never on the server: its memory is shared with other
 * sites), uploads the release, and runs the installer shipped inside it. The
 * installer takes an encrypted backup before any migration and refuses to update
 * without one. Finally checks that the server runs this commit and is healthy.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HOST = process.env.ITM_VPS_HOST ?? "ubuntu@54.37.75.27";
const DOMAIN = process.env.ITM_VPS_DOMAIN ?? "itopmed.itoppos.uz";
const ROOT = process.cwd();
const TGZ = path.join(ROOT, "dist", "itopmed-linux.tar.gz");
const REMOTE_TGZ = "itopmed-linux.tar.gz"; // in the sign-in user's home; installed with sudo
const skipPull = process.argv.includes("--skip-pull");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function step(title: string) {
  process.stdout.write(`\n=== ${title}\n`);
}
function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell: cmd === npm && process.platform === "win32" });
}
function out(cmd: string, args: string[]) {
  return execFileSync(cmd, args, { cwd: ROOT }).toString().trim();
}

async function main() {
  if (out("git", ["status", "--porcelain"])) {
    throw new Error("Working tree has uncommitted changes. Commit or stash them first.");
  }
  if (!skipPull) {
    step("1/4 Getting the latest code");
    run("git", ["pull", "--ff-only", "origin", "main"]);
    run(npm, ["install"]);
  }
  const commit = out("git", ["rev-parse", "--short", "HEAD"]);

  step(`2/4 Building the Linux release (${commit})`);
  run(npm, ["run", "package:linux"]);
  if (!fs.existsSync(TGZ)) throw new Error(`Build did not produce ${TGZ}`);

  step("3/4 Uploading and installing (the installer backs up first)");
  run("scp", ["-o", "ConnectTimeout=15", TGZ, `${HOST}:${REMOTE_TGZ}`]);
  run("ssh", [
    "-o", "ServerAliveInterval=15", HOST,
    `set -e; d=$(mktemp -d); tar -xzf ${REMOTE_TGZ} -C "$d" ./server-install.sh; ` +
      `sudo bash "$d/server-install.sh" ${REMOTE_TGZ} ${DOMAIN}; rm -rf "$d" ${REMOTE_TGZ}`,
  ]);

  step("4/4 Checking the server");
  const release = out("ssh", [HOST, "sudo cat /opt/itopmed/current/RELEASE"]);
  const res = await fetch(`https://${DOMAIN}/api/health`);
  const health = await res.text();
  process.stdout.write(`RELEASE: ${release}\nhealth:  ${health}\n`);
  if (!release.endsWith(commit)) throw new Error(`Server runs "${release}", expected ${commit}`);
  if (!res.ok || !health.includes('"status":"ok"')) throw new Error("Health check failed");
  process.stdout.write(`\nDone: ${DOMAIN} runs ${commit}.\n`);
}

main().catch((err) => {
  process.stderr.write(`\nDeploy FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
