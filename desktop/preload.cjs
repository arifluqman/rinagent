// Runs in the window before the page loads. Exposes a small, fixed API to the page;
// the page itself has no Node or Electron access (contextIsolation + sandbox).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rinagentDesktop", {
  isDesktop: true,
  /** Opens Windows' "choose folder" dialog. Resolves to the folder path, or null if cancelled. */
  pickFolder: (defaultPath) => ipcRenderer.invoke("rinagent:pick-folder", typeof defaultPath === "string" ? defaultPath : undefined),
  /** Tells the app what Claude is doing, for the taskbar icon and notifications. */
  setStatus: (status) => ipcRenderer.send("rinagent:status", status),
  /** A Windows notification for one workspace tab (only shown when RinAgent isn't focused). */
  notify: (n) => ipcRenderer.send("rinagent:notify", n),
  /** Called with a workspace id when its notification is clicked, so the page can open that tab. */
  onActivate: (cb) => { if (typeof cb === "function") ipcRenderer.on("rinagent:activate", (_e, id) => cb(String(id))); },
});
