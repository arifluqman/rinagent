// Builds the server and the UI, then copies them into desktop/app/ so electron-builder can package them.
//   app/server/   compiled server (server/dist)
//   app/web/      built Angular UI
//   app/docs/     user guide for the Help panel
import { execSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(desktop, "..");
const run = (cmd, cwd) => {
  console.log(`> ${cmd}   (${path.relative(root, cwd) || "."})`);
  execSync(cmd, { cwd, stdio: "inherit" });
};

if (!existsSync(path.join(root, "server", "node_modules"))) run("npm install", path.join(root, "server"));
if (!existsSync(path.join(root, "web", "node_modules"))) run("npm install", path.join(root, "web"));
run("npm run build", path.join(root, "server"));
run("npm run build", path.join(root, "web"));

const app = path.join(desktop, "app");
rmSync(app, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
cpSync(path.join(root, "server", "dist"), path.join(app, "server"), { recursive: true });
cpSync(path.join(root, "web", "dist", "rinagent-web", "browser"), path.join(app, "web"), { recursive: true });
cpSync(path.join(root, "docs"), path.join(app, "docs"), { recursive: true });

// The packaged app uses desktop/node_modules, so its dependencies must match the server's.
const serverDeps = JSON.parse(readFileSync(path.join(root, "server", "package.json"), "utf8")).dependencies;
const desktopDeps = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8")).dependencies;
const mismatch = Object.entries(serverDeps).filter(([k, v]) => desktopDeps[k] !== v);
if (mismatch.length) {
  console.error("\ndesktop/package.json dependencies must match server/package.json:");
  for (const [k, v] of mismatch) console.error(`  ${k}: server ${v}, desktop ${desktopDeps[k] ?? "(missing)"}`);
  process.exit(1);
}
console.log("\nApp files ready in desktop/app/");
