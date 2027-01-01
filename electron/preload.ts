// Gives the screens a few safe desktop functions (save PDF, save file, open WhatsApp…).
import { contextBridge, ipcRenderer } from 'electron';

// Only for the books served by Stockwell on a PC (http://…:7400). Stockwell Cloud, shown in the same window when this
// PC works with the cloud, is an ordinary web page and gets none of them.
if (location.protocol === 'http:') contextBridge.exposeInMainWorld('stockwell', {
  savePdf: (url: string, fileName: string) => ipcRenderer.invoke('savePdf', url, fileName),
  saveFile: (fileName: string, content: string) => ipcRenderer.invoke('saveFile', fileName, content),
  openExternal: (url: string) => ipcRenderer.invoke('openExternal', url),
  showInFolder: (file: string) => ipcRenderer.invoke('showInFolder', file),
  chooseFolder: () => ipcRenderer.invoke('chooseFolder'),
  connection: () => ipcRenderer.invoke('connection'),
  resetConnection: (token: string | null) => ipcRenderer.invoke('resetConnection', token),
  restore: (token: string | null, company: string | null) => ipcRenderer.invoke('restore', token, company),
  backToCloud: () => ipcRenderer.invoke('backToCloud'),
});
