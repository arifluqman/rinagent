// Runs in the window before the page loads. Exposes a small, fixed API to the page;
// the page itself has no Node or Electron access (contextIsolation + sandbox).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("rinagentDesktop", {
  isDesktop: true,
  /** Opens Windows' "choose folder" dialog. Resolves to the folder path, or null if cancelled. */
  pickFolder: (defaultPath) => ipcRenderer.invoke("rinagent:pick-folder", typeof defaultPath === "string" ? defaultPath : undefined),
  /** Tells the app what Claude is doing, for the taskbar icon and notifications. */
  setStatus: (status) => ipcRenderer.send("rinagent:status", status),
});
