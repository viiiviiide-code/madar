const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("madar", {
  invoke: (ch, arg) => ipcRenderer.invoke(ch, arg),
  onProgress: (fn) => ipcRenderer.on("progress", (e, p) => fn(p)),
  // نوار عنوان و منوی اپ
  on: (ch, fn) => { if (ch === "chrome" || ch === "menu" || ch === "splash") ipcRenderer.on(ch, (e, d) => fn(d)); },
});
