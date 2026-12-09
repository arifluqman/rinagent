/**
 * `npm start` / `start.ps1` entry point: runs the server on the port from workspaces.json.
 * The desktop app calls startServer() from app.ts directly instead.
 */
import { CONFIG_PATH, loadConfig } from "./config.js";
import { startServer } from "./app.js";
import { API_VERSION } from "./version.js";

const port = loadConfig().port ?? 4317;

// Window / terminal tab title. npm sets it to "npm" or the folder; this puts "RinAgent" back (start.ps1 passes
// "RinAgent (dev)" in dev mode). On Windows, Node's process.title is the console title.
process.title = process.env.RINAGENT_TITLE || "RinAgent";

try {
  const { url } = await startServer({ port });
  console.log(`RinAgent server (API v${API_VERSION}) on ${url.replace("127.0.0.1", "localhost")}`);
  for (const w of loadConfig().workspaces) console.log(`  workspace ${w.id}: ${w.roots.map((r) => `${r.alias}=${r.path}`).join(", ")}`);
  console.log(`  config: ${CONFIG_PATH}`);
} catch (err) {
  const e = err as NodeJS.ErrnoException;
  if (e.code === "EADDRINUSE") {
    console.error(
      `\nPort ${port} is already in use, probably by an older RinAgent that is still running.\n` +
        `Close the other RinAgent window, or run this in PowerShell to stop it, then start again:\n` +
        `  Get-NetTCPConnection -LocalPort ${port} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess }\n`,
    );
    process.exit(1);
  }
  throw err;
}
