// Functions for the first-run setup page only (choose main PC or second PC).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('stockwellSetup', {
  lan: () => ipcRenderer.invoke('setup:lan'),
  test: (address: string) => ipcRenderer.invoke('setup:test', address),
  choose: (mode: 'main' | 'client' | 'cloud', address?: string) => ipcRenderer.invoke('setup:choose', mode, address),
  cloud: (o: { url: string; name?: string; password?: string; twoStep?: string; code?: string }) => ipcRenderer.invoke('setup:cloud', o),
});
