// What: bridge between the connect window and the main process.
// Why:  the window runs sandboxed without Node; it may only ask for the initial values and submit the form.
// How:  contextBridge exposes exactly three calls backed by ipcMain.handle in main.js.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("samvadaApp", {
  initial: () => ipcRenderer.invoke("connect:initial"),
  connect: (form) => ipcRenderer.invoke("connect:submit", form),
  startLocal: () => ipcRenderer.invoke("connect:local"),
});
