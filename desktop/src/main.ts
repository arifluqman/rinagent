/**
 * RinAgent desktop app (Electron main process).
 *
 * Starts the RinAgent server inside the app on a free local port and opens a window on it.
 * Adds desktop features on top of the web UI: native folder picker, Windows notifications,
 * taskbar status (overlay dot, progress, flashing), remembered window position, one instance at a time.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, shell, screen } from "electron";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, ".."); // desktop/ when developing, …/resources/app.asar when installed
const APP_ID = "com.rinagent.desktop";

type TabState = "idle" | "working" | "needs-you" | "done" | "error" | "disconnected";
interface StatusMsg {
  state: TabState;
  label: string;
  colors?: { accent?: string; yellow?: string; green?: string; red?: string; muted?: string; bg?: string };
  /** Notification titles in the member's manner, when Claude's voice is on. */
  voice?: { emoji?: string; done?: string; needsYou?: string; error?: string };
  /** The page sends per-tab notifications itself (rinagent:notify), so don't notify on status changes here. */
  notifies?: boolean;
}

/** Shape of server/src/app.ts's startServer (the server is loaded at runtime from app/server). */
type StartServer = (opts: {
  port?: number; host?: string; configPath?: string; webDist?: string; guidePath?: string; claudeExecutable?: string;
}) => Promise<{ port: number; url: string; close(): Promise<void> }>;

let win: BrowserWindow | null = null;
let server: { url: string; close(): Promise<void> } | null = null;
let quitting = false;

// ---------- one instance only ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.setAppUserModelId(APP_ID); // needed for Windows notifications
  app.whenReady().then(boot).catch((err) => fail("RinAgent couldn't start", err));
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", (e) => {
  if (quitting || !server) return;
  e.preventDefault();
  quitting = true;
  server.close().finally(() => app.quit());
});

async function boot() {
  const userData = app.getPath("userData");
  const configPath = path.join(userData, "workspaces.json");
  await offerImport(configPath);

  // The server ships inside the app (copied to app/ by scripts/prepare.mjs).
  const serverEntry = path.join(appRoot, "app", "server", "app.js");
  const { startServer } = (await import(pathToFileURL(serverEntry).href)) as { startServer: StartServer };
  server = await startServer({
    port: 0, // any free port, so it never clashes with another program
    host: "127.0.0.1",
    configPath,
    webDist: path.join(appRoot, "app", "web"),
    guidePath: path.join(appRoot, "app", "docs", "GUIDE.md"),
    claudeExecutable: claudeExecutable(),
  });

  setupMenu();
  createWindow(server.url);
}

/**
 * The Agent SDK runs Claude Code as a separate program from a platform package
 * (e.g. @anthropic-ai/claude-agent-sdk-win32-x64). Inside an installed app that file is unpacked
 * next to app.asar (see "asarUnpack"), because programs can't be started from inside the archive.
 */
function claudeExecutable(): string | undefined {
  if (!app.isPackaged) return undefined; // the SDK finds its own when running from source
  const require = createRequire(path.join(appRoot, "app", "server", "agent.js"));
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  try {
    const p = require.resolve(`${pkg}/${exe}`).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** First run: offer to bring in workspaces from an existing RinAgent folder (its workspaces.json). */
async function offerImport(configPath: string) {
  if (existsSync(configPath)) return;
  mkdirSync(path.dirname(configPath), { recursive: true });
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "RinAgent",
    message: "Bring in your existing workspaces?",
    detail:
      "If you've used RinAgent from its folder before (with start.ps1), you can import the workspaces you set up there. " +
      "Choose its workspaces.json file, e.g. D:\\RinAgent\\workspaces.json.",
    buttons: ["Choose workspaces.json…", "Start fresh"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  const pick = await dialog.showOpenDialog({
    title: "Choose workspaces.json",
    filters: [{ name: "RinAgent workspaces", extensions: ["json"] }],
    properties: ["openFile"],
  });
  const file = pick.filePaths[0];
  if (pick.canceled || !file) return;
  try {
    const cfg = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(cfg?.workspaces)) throw new Error("That file has no workspaces in it.");
    copyFileSync(file, configPath);
  } catch (err) {
    dialog.showErrorBox("Couldn't import that file", String(err instanceof Error ? err.message : err));
  }
}

// ---------- window ----------
interface WindowState { x?: number; y?: number; width: number; height: number; maximized?: boolean }
const statePath = () => path.join(app.getPath("userData"), "window-state.json");

function loadWindowState(): WindowState {
  try {
    const s = JSON.parse(readFileSync(statePath(), "utf8")) as WindowState;
    // Ignore a saved position that's no longer on any screen (e.g. a monitor was unplugged).
    const visible = s.x === undefined || screen.getAllDisplays().some(({ workArea: a }) =>
      s.x! < a.x + a.width && s.x! + s.width > a.x && s.y! < a.y + a.height && s.y! + s.height > a.y);
    return visible ? s : { width: s.width, height: s.height, maximized: s.maximized };
  } catch {
    return { width: 1400, height: 900 };
  }
}

function saveWindowState() {
  if (!win) return;
  const b = win.getNormalBounds();
  try {
    writeFileSync(statePath(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch { /* not critical */ }
}

function createWindow(url: string) {
  const s = loadWindowState();
  const origin = new URL(url).origin;
  win = new BrowserWindow({
    x: s.x, y: s.y, width: s.width, height: s.height, minWidth: 820, minHeight: 520,
    title: "RinAgent",
    icon: path.join(appRoot, "build", "icon.png"),
    backgroundColor: "#12131c", // Kanade theme background, so there's no white flash
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appRoot, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  if (s.maximized) win.maximize();
  win.once("ready-to-show", () => win?.show());

  // Links to other sites open in the normal browser; the window only ever shows RinAgent.
  // "Open in editor" links (vscode://file/…) are handed to Windows, which starts the editor.
  // Code map views are pages of their own (served by RinAgent's server): they open in your browser too.
  const mapView = (target: string) => target.startsWith(origin) && /\/api\/workspaces\/[^/]+\/codemap\/view\//.test(target);
  const external = (target: string) =>
    (/^https?:\/\//.test(target) && !target.startsWith(origin)) || EDITOR_LINK.test(target) || mapView(target);
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (external(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, target) => {
    if (!target.startsWith(origin)) {
      e.preventDefault();
      if (external(target)) void shell.openExternal(target);
    }
  });

  win.on("focus", () => win?.flashFrame(false));
  win.on("close", saveWindowState);
  win.on("closed", () => (win = null));
  void win.loadURL(url);
}

function setupMenu() {
  // Hidden menu (Alt shows it): keeps the usual shortcuts working: copy/paste, zoom, reload, DevTools.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: "&File", submenu: [{ role: "quit", label: "Exit" }] },
      { label: "&Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      {
        label: "&View",
        submenu: [
          { role: "reload" }, { role: "toggleDevTools", accelerator: "F12" }, { type: "separator" },
          { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
        ],
      },
      {
        label: "&Help",
        submenu: [{ label: "Open settings folder", click: () => void shell.openPath(app.getPath("userData")) }],
      },
    ]),
  );
}

// ---------- desktop features the page asks for ----------
/** Editor links the page may open: only "open this file" links of the editors in the Open files in menu. */
const EDITOR_LINK = /^(vscode|vscode-insiders|cursor|windsurf):\/\/file\//;

ipcMain.handle("rinagent:pick-folder", async (_e, defaultPath?: string) => {
  const r = await dialog.showOpenDialog(win!, {
    title: "Choose a folder",
    defaultPath: defaultPath && existsSync(defaultPath) ? defaultPath : undefined,
    properties: ["openDirectory"],
  });
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

let lastState: TabState = "idle";
ipcMain.on("rinagent:status", (_e, msg: StatusMsg) => {
  if (!win || !msg || typeof msg.state !== "string") return;
  const prev = lastState;
  lastState = msg.state;
  const c = { accent: "#d07a9c", yellow: "#e0b47a", green: "#86c5a0", red: "#e47f92", muted: "#8a90a6", ...msg.colors };
  const away = !win.isFocused();
  const label = String(msg.label || "RinAgent").slice(0, 120);

  // Taskbar: coloured dot on the icon, a moving progress bar while Claude works, flashing when it needs you.
  const dot: Partial<Record<TabState, string>> = { working: c.accent, "needs-you": c.yellow, done: c.green, error: c.red, disconnected: c.muted };
  const color = dot[msg.state];
  win.setOverlayIcon(color ? dotIcon(color) : null, color ? describe(msg.state) : "");
  win.setProgressBar(msg.state === "working" ? 2 : -1, { mode: msg.state === "working" ? "indeterminate" : "none" });
  if (msg.state === "needs-you" && away) win.flashFrame(true);

  // Notifications, only when you're not looking at RinAgent (pages with workspace tabs send their own, per tab).
  if (msg.notifies || !away || !Notification.isSupported()) return;
  // With Claude's voice on, the page sends titles in the member's manner; the message underneath stays factual.
  const v = msg.voice && typeof msg.voice === "object" ? msg.voice : undefined;
  const title = (line: unknown, plain: string) =>
    typeof line === "string" && line ? `${String(v?.emoji ?? "").slice(0, 8)} ${line}`.trim().slice(0, 120) : plain;
  if (msg.state === "needs-you" && prev !== "needs-you") notify(title(v?.needsYou, "Claude needs you"), `${label}: approve a change or answer a question.`);
  else if (prev === "working" && (msg.state === "idle" || msg.state === "done")) notify(title(v?.done, "Claude is done"), label);
  else if (prev === "working" && msg.state === "error") notify(title(v?.error, "Claude stopped with an error"), label);
});

// A notification for one workspace tab; clicking it brings RinAgent forward on that tab.
ipcMain.on("rinagent:notify", (_e, n: { title?: unknown; body?: unknown; workspaceId?: unknown; silent?: unknown }) => {
  if (!win || win.isFocused() || !Notification.isSupported() || !n) return;
  const id = typeof n.workspaceId === "string" ? n.workspaceId.slice(0, 200) : undefined;
  notify(String(n.title ?? "RinAgent").slice(0, 120), String(n.body ?? "").slice(0, 240), id, n.silent === true);
});

function describe(s: TabState) {
  return { idle: "", working: "Working", "needs-you": "Needs you", done: "Done", error: "Error", disconnected: "Disconnected" }[s];
}

function notify(title: string, body: string, workspaceId?: string, silent = false) {
  const n = new Notification({ title, body, icon: path.join(appRoot, "build", "icon.png"), silent });
  n.on("click", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (workspaceId) win.webContents.send("rinagent:activate", workspaceId);
  });
  n.show();
}

const dotCache = new Map<string, Electron.NativeImage>();
/** 16×16 filled circle for the taskbar overlay, drawn pixel by pixel (BGRA) with a soft edge. */
function dotIcon(hex: string) {
  const cached = dotCache.get(hex);
  if (cached) return cached;
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) ?? ["", "d0", "7a", "9c"];
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16));
  const size = 16, buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
      const ring = d > 6.2 && d <= 7.6; // dark outline so the dot reads on any taskbar colour
      const fill = d <= 6.2;
      const edge = Math.max(0, Math.min(1, 8 - d)); // anti-aliased rim
      const i = (y * size + x) * 4;
      if (fill) { buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255; }
      else if (ring) { buf[i] = 0x1c; buf[i + 1] = 0x13; buf[i + 2] = 0x12; buf[i + 3] = Math.round(255 * edge); }
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size });
  dotCache.set(hex, img);
  return img;
}

function fail(title: string, err: unknown) {
  console.error(title, err);
  dialog.showErrorBox(title, String(err instanceof Error ? err.stack ?? err.message : err));
  app.exit(1);
}
