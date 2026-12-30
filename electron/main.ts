// The Windows app. Three ways to work:
// - Stockwell Cloud (recommended): the app shows the firm's books on Stockwell Cloud, keeps a fresh copy of them on
//   this PC, and when the internet goes, opens that copy so work goes on; what is made then goes up to the cloud
//   when the internet is back (src/server/offline.ts).
// - Main PC: the books live on this PC and it runs a small server; another PC on the office network opens them,
//   like TallyPrime Gold's multi-user mode.
// - Second PC: opens the main PC's books over the office network.
// Stockwell Lite (built by scripts/dist-lite.mjs) is the same app on its own: main PC and one second PC, no Stockwell
// Cloud, and the basic Ask Stockwell that works on the PC. It keeps its books apart from the full app's.
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupAll, backupDue, backupFolderName, buildApp, checkBackupFile, logError, type PcServer } from '../src/server/app';
import type { CompanyStore } from '../src/server/companies';
import { CloudCopy } from '../src/server/cloudCopy';
import { contentHeight, rollPdfOptions, rollWidth, type Cdp } from '../src/server/rollPdf';
import type { OfflineSync } from '../src/server/offline';
import pkg from '../package.json';

const PORT = 7400;
type Config = {
  mode: 'main' | 'client' | 'cloud';
  /** Second PC: the main PC's address. */
  address?: string;
  /** Stockwell Cloud: its web address. */
  url?: string;
  /** Show the setup page again, with the current choice ready to keep. */
  reconfigure?: boolean;
};
/** The firm's Stockwell Cloud address, filled in on the setup page (package.json "stockwellCloud"). */
const DEFAULT_CLOUD = String((pkg as { stockwellCloud?: string }).stockwellCloud ?? '');

/** Set when the Lite installer is built (scripts/dist-lite.mjs); STOCKWELL_EDITION=lite also works when run from the code. */
declare const __STOCKWELL_EDITION__: string | undefined;
const LITE = (typeof __STOCKWELL_EDITION__ !== 'undefined' ? __STOCKWELL_EDITION__ : process.env.STOCKWELL_EDITION) === 'lite';
const PRODUCT = LITE ? 'Stockwell Lite' : 'Stockwell';
if (LITE) {
  // Its own folder (%APPDATA%\Stockwell Lite), so Lite and the full app never share or mix up books on one PC.
  app.setName(PRODUCT);
  app.setPath('userData', path.join(app.getPath('appData'), PRODUCT));
}

const userData = app.getPath('userData');
const configFile = path.join(userData, 'config.json');
const docs = path.join(app.getPath('documents'), PRODUCT);
const defaultBackupDir = path.join(docs, 'Backups');
const exportDir = path.join(docs, 'Exports');
const setupPage = path.join(__dirname, 'setup.html');
/** Stockwell Cloud mode: the working copy of the books, the outbox and the hourly backup copies. */
const cloudDir = path.join(userData, 'Cloud');

const readConfig = (): Config | null => {
  try {
    const c = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Config;
    // Stockwell Lite has no Stockwell Cloud: such a setting is asked again.
    return LITE && c?.mode === 'cloud' ? null : c;
  } catch { return null; }
};
const writeConfig = (c: Config) => {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(`${configFile}.tmp`, JSON.stringify(c, null, 2));
  fs.renameSync(`${configFile}.tmp`, configFile); // never leave a half-written config behind
};

const lanAddresses = () =>
  Object.values(os.networkInterfaces()).flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);

/** An office PC's address: an IPv4 address or a plain PC name. Nothing that could smuggle in a path or a port. */
const ADDRESS_RE = /^(\d{1,3}(\.\d{1,3}){3}|[A-Za-z0-9][A-Za-z0-9-]{0,62}(\.[A-Za-z0-9-]{1,63})*)$/;

const errorLog = path.join(userData, 'logs', 'errors.log');

// Never die silently: write the problem down and keep going where that is safe.
process.on('uncaughtException', (err) => logError(errorLog, 'main', err));
process.on('unhandledRejection', (err) => logError(errorLog, 'main (promise)', err));

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} took too long`)), ms))]);

let win: BrowserWindow | null = null;
let config = readConfig();
let appOrigin = ''; // where the books screens are served from; only that page may use the desktop functions
let server: PcServer | null = null;
let store: CompanyStore | null = null;
let sync: OfflineSync | null = null;
let closing = false;
/** Stockwell Cloud mode: which books the window shows now. */
let showing: 'cloud' | 'local' = 'cloud';
let localUrl = '';

// ----- who may call what -----
const originOf = (url: string | undefined) => { try { return new URL(url ?? '').origin; } catch { return ''; } };
const isSetupPage = (url: string | undefined) => { try { const u = new URL(url ?? ''); return u.protocol === 'file:' && path.normalize(decodeURIComponent(u.pathname)).endsWith(path.normalize('/setup.html')); } catch { return false; } };
function fromBooks(e: IpcMainInvokeEvent) {
  if (!appOrigin || originOf(e.senderFrame?.url) !== appOrigin) throw new Error('Not allowed');
}
function fromSetup(e: IpcMainInvokeEvent) {
  if (!isSetupPage(e.senderFrame?.url)) throw new Error('Not allowed');
}

function createWindow(preload: 'preload.cjs' | 'preload-setup.cjs') {
  win = new BrowserWindow({
    width: 1366, height: 800, minWidth: 1100, minHeight: 640,
    title: PRODUCT, backgroundColor: '#fbf8f1', show: false,
    webPreferences: { preload: path.join(__dirname, preload), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false },
  });
  win.setMenuBarVisibility(false); // no menu, so F5 and Ctrl+R stay free for vouchers
  win.removeMenu();
  win.once('ready-to-show', () => { win?.maximize(); win?.show(); });

  // If the screen process crashes, reload it; the books are on the server and are not affected.
  // A screen that keeps crashing is not reloaded forever.
  const crashes: number[] = [];
  win.webContents.on('render-process-gone', (_e, details) => {
    logError(errorLog, 'screen crashed', new Error(details.reason));
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0] > 5 * 60_000) crashes.shift();
    if (crashes.length > 3) {
      dialog.showMessageBox({ type: 'error', title: 'Stockwell', message: 'The Stockwell window keeps closing.', detail: `Your saved entries are safe. Please restart the PC and open Stockwell again. Details are in ${errorLog}.` });
      return;
    }
    setTimeout(() => win?.webContents.reload(), 500);
  });
  win.webContents.on('unresponsive', () => logError(errorLog, 'screen', new Error('Window stopped responding')));

  // Only the GST portal, WhatsApp and similar links leave the app, and only in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https:|mailto:|whatsapp:)/i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  // The window itself never wanders off to another page.
  win.webContents.on('will-navigate', (e, url) => {
    const ok = (appOrigin && originOf(url) === appOrigin) || (config?.mode === 'cloud' && originOf(url) === originOf(config.url)) || isSetupPage(url);
    if (!ok) {
      e.preventDefault();
      // Stockwell Cloud sends the Owner to Google to connect Drive: that page opens in the real browser.
      if (config?.mode === 'cloud' && /^https:\/\/accounts\.google\.com\//.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  return win;
}

/** The automatic backup of every company: to its backup folder and cloud folder (each company in a folder of its own),
 *  every few hours as set in its Company settings (F3), and on closing. */
async function autoBackup(force = false) {
  // On Stockwell Cloud the books are backed up there (and copied here every hour), not from the copy here.
  if (!store || closing || config?.mode === 'cloud') return;
  for (const c of store.all()) {
    try {
      if (!force && !backupDue(c.books)) continue;
      const r = await backupAll(c.books, defaultBackupDir, backupFolderName(c));
      if (r.errors.length) logError(errorLog, `backup ${c.id}`, new Error(r.errors.join(' ')));
    } catch (e) {
      logError(errorLog, `backup ${c.id}`, e);
    }
  }
}

async function startMain() {
  // Each company is a folder: <userData>\Companies\100000\stockwell.db (older single books move there by themselves).
  const built = await buildApp({ dataDir: userData, uiDir: path.join(__dirname, '../ui'), errorLog, defaultBackupDir, exportDir, cloudCopyTimer: !LITE, edition: LITE ? 'lite' : 'full' });
  server = built.app;
  store = built.store;
  await server.listen({ port: PORT, host: '0.0.0.0' });

  // Automatic backup: checked every 15 minutes, done as often as Company settings say, and again when Stockwell closes.
  autoBackup();
  setInterval(() => autoBackup(), 15 * 60 * 1000);
  return `http://127.0.0.1:${PORT}`;
}

/** Stockwell Cloud mode: the copy of the books on this PC, served only to this PC, for working without internet. */
async function startCloudCopy() {
  const built = await buildApp({ dataDir: cloudDir, uiDir: path.join(__dirname, '../ui'), errorLog, defaultBackupDir, exportDir, offline: true });
  server = built.app;
  store = built.store;
  sync = built.sync;
  await server.listen({ port: PORT, host: '127.0.0.1' });
  sync?.installFromFiles();
  sync?.start();
  return `http://127.0.0.1:${PORT}`;
}

const reachable = async (url: string) => {
  try { return (await fetch(`${url}/api/meta`, { signal: AbortSignal.timeout(6000), cache: 'no-store' })).ok; } catch { return false; }
};

async function showCloud() {
  if (!win || win.isDestroyed() || !config?.url) return;
  showing = 'cloud';
  if (sync) sync.viewing = false;
  await win.loadURL(config.url).catch((e) => logError(errorLog, 'open cloud', e));
}
async function showLocal(why: string) {
  if (!win || win.isDestroyed()) return;
  showing = 'local';
  if (sync) sync.viewing = true;
  await win.loadURL(localUrl).catch((e) => logError(errorLog, 'open copy', e));
  if (why) dialog.showMessageBox(win, { type: 'info', title: 'Stockwell', message: 'Working without internet', detail: why }).catch(() => {});
}

/** Every 20 seconds: can Stockwell Cloud be reached? Two misses in a row and the window opens the books on this PC. */
function watchInternet() {
  let misses = 0;
  const tick = async () => {
    if (closing || !config?.url) return;
    const ok = await reachable(config.url);
    if (sync) sync.online = ok;
    const wasDown = misses > 0;
    misses = ok ? 0 : misses + 1;
    if (!ok && misses === 2 && showing === 'cloud') {
      await showLocal('Stockwell Cloud cannot be reached, so Stockwell has opened the copy of the books kept on this PC. Log in with your usual name and password. New bills, receipts and parties made here go up to Stockwell Cloud by themselves when the internet is back.');
    }
    // Back from a miss: send what waits and refresh the copy now. Otherwise the copy is refreshed every 10 minutes
    // and the bill numbers every minute (OfflineSync.start): a whole copy every 20 seconds would cost the cloud far
    // too much of its free daily allowance.
    if (ok && sync && wasDown) sync.sync().catch(() => {});
  };
  setInterval(tick, 20_000);
}

app.on('before-quit', async (e) => {
  if (closing || !server) return;
  e.preventDefault();
  try {
    await withTimeout(autoBackup(true), 30_000, 'Closing backup');
  } catch (err) { logError(errorLog, 'closing backup', err); }
  closing = true;
  try { await withTimeout(server.close(), 10_000, 'Closing the books'); } // closes the database cleanly
  catch (err) { logError(errorLog, 'closing', err); }
  app.quit();
});

async function open() {
  if (!config) {
    const w = createWindow('preload-setup.cjs');
    await w.loadFile(setupPage, { query: { cloud: DEFAULT_CLOUD, ...(LITE ? { lite: '1' } : {}) } });
    return;
  }
  if (config.reconfigure) {
    const w = createWindow('preload-setup.cjs');
    await w.loadFile(setupPage, { query: { current: config.mode, address: config.address ?? '', cloud: config.url ?? DEFAULT_CLOUD, ...(LITE ? { lite: '1' } : {}) } });
    return;
  }
  if (config.mode === 'cloud') {
    try {
      localUrl = await startCloudCopy();
      appOrigin = originOf(localUrl);
      const w = createWindow('preload.cjs');
      // A page that cannot load (the internet went) opens the copy here instead.
      w.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
        if (isMain && showing === 'cloud' && originOf(url) === originOf(config?.url) && code !== -3) {
          showLocal('Stockwell Cloud cannot be reached, so Stockwell has opened the copy of the books kept on this PC. New entries made here go up by themselves when the internet is back.');
        }
      });
      const online = await reachable(config.url ?? '');
      if (sync) sync.online = online;
      if (online) { sync?.sync().catch(() => {}); await showCloud(); }
      else await showLocal('');
      watchInternet();
    } catch (e: any) {
      logError(errorLog, 'open', e);
      if (win && !win.isDestroyed()) win.destroy();
      const w = createWindow('preload-setup.cjs');
      await w.loadFile(setupPage, { query: { error: `Stockwell could not start on this PC: ${e.message}. Is Stockwell already open?`, cloud: config.url ?? DEFAULT_CLOUD } });
    }
    return;
  }
  try {
    if (config.mode === 'client' && !ADDRESS_RE.test(config.address ?? '')) throw new Error('bad address');
    const url = config.mode === 'main' ? await startMain() : `http://${config.address}:${PORT}`;
    appOrigin = originOf(url);
    const w = createWindow('preload.cjs');
    await w.loadURL(url);
  } catch (e: any) {
    logError(errorLog, 'open', e);
    const msg = config.mode === 'main'
      ? `Stockwell could not start on this PC: ${e.message}. Is Stockwell already open?`
      : `Could not reach the main PC at ${config.address}. Check that the main PC is on and Stockwell is open there, and that both PCs are on the same network.`;
    appOrigin = '';
    // The setup page needs the setup functions, so it always opens in a fresh setup window.
    if (win && !win.isDestroyed()) win.destroy();
    const w = createWindow('preload-setup.cjs');
    await w.loadFile(setupPage, { query: { error: msg, address: config.address ?? '', ...(LITE ? { lite: '1' } : {}) } });
  }
}

// ----- functions the books screens call (see src/ui/api.ts) -----
const PRINT_PATH = /^\/api\/vouchers\/\d+\/print$/;
ipcMain.handle('savePdf', async (e, url: string, fileName: string) => {
  fromBooks(e);
  let u: URL;
  try { u = new URL(String(url)); } catch { throw new Error('Not a bill'); }
  if (u.origin !== appOrigin || !PRINT_PATH.test(u.pathname)) throw new Error('Only bills can be saved as PDF');
  const dir = path.join(docs, 'Bills');
  fs.mkdirSync(dir, { recursive: true });
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await withTimeout(pdfWin.loadURL(u.toString()), 30_000, 'Opening the bill');
    // A counter-roll bill becomes one page as wide as the roll and as long as the bill; a sheet bill keeps its A4/A5 page.
    let options: Electron.PrintToPDFOptions = { pageSize: 'A4', printBackground: true, preferCSSPageSize: true };
    try {
      const dbg = pdfWin.webContents.debugger;
      dbg.attach('1.3');
      const cdp: Cdp = (method, params) => dbg.sendCommand(method, params);
      const roll = await rollWidth(cdp);
      if (roll) options = rollPdfOptions(roll, await contentHeight(cdp));
      dbg.detach();
    } catch (err) { logError(errorLog, 'roll bill size', err); }
    const pdf = await withTimeout(pdfWin.webContents.printToPDF(options), 30_000, 'Making the PDF');
    const safe = String(fileName ?? 'bill').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+/, '').slice(0, 120) || 'bill';
    const file = path.join(dir, safe.toLowerCase().endsWith('.pdf') ? safe : `${safe}.pdf`);
    fs.writeFileSync(file, pdf);
    return file;
  } finally {
    pdfWin.destroy();
  }
});

ipcMain.handle('saveFile', async (e, fileName: string, content: string) => {
  fromBooks(e);
  const dir = path.join(docs, 'GST');
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(fileName ?? 'file.json').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 120);
  const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(dir, safe), filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, String(content ?? ''));
  return r.filePath;
});

ipcMain.handle('openExternal', async (e, url: string) => {
  fromBooks(e);
  url = String(url ?? '');
  if (!/^(https:|whatsapp:|upi:|mailto:)/i.test(url)) throw new Error('Blocked link');
  if (url.startsWith('whatsapp:') && !app.getApplicationNameForProtocol(url)) throw new Error('WhatsApp Desktop is not installed');
  await shell.openExternal(url);
});

ipcMain.handle('showInFolder', async (e, file: string) => {
  fromBooks(e);
  // Only files Stockwell itself saved (bills and GST files).
  const p = path.resolve(String(file ?? ''));
  if (!p.startsWith(path.resolve(docs) + path.sep)) throw new Error('Not allowed');
  shell.showItemInFolder(p);
});

ipcMain.handle('chooseFolder', async (e) => {
  fromBooks(e);
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('connection', async (e) => {
  fromBooks(e);
  return {
    mode: config?.mode ?? 'main',
    address: config?.mode === 'cloud' ? config.url ?? '' : config?.address ?? '127.0.0.1',
    lanAddresses: lanAddresses(),
    dataDir: config?.mode === 'main' ? userData : undefined,
  };
});

ipcMain.handle('resetConnection', async (e, token: string | null) => {
  fromBooks(e);
  // On the main PC, with logins on, only an Owner may move the books' home (the other PCs depend on it).
  if (config?.mode === 'main' && server) {
    const s = await server.inject({ method: 'GET', url: '/api/session', headers: token ? { 'x-stockwell-token': String(token) } : {} });
    const session = JSON.parse(s.body);
    if (session.usersEnabled && session.user?.role !== 'owner') throw new Error('Only an Owner can change the main PC.');
  }
  // The books on this PC stay where they are; choosing "main PC" again later opens them as before.
  writeConfig({ ...(config ?? { mode: 'main' }), reconfigure: true });
  app.relaunch();
  app.quit(); // runs the closing backup first
});

/** Puts a backup back in place of one company's books. Owner of that company only, main PC only. The other companies stay open. */
ipcMain.handle('restore', async (e, token: string | null, company: string | null) => {
  fromBooks(e);
  if (config?.mode !== 'main' || !server || !store) throw new Error('Restoring is done on the main PC.');
  const id = String(company ?? store.defaultId());
  // A company whose books file is damaged cannot be opened or logged in to; it can still be restored, from this (main) PC.
  const info0 = store.list().find((x) => x.id === id);
  if (!info0) throw new Error('That company was not found on the main PC.');
  const damaged = !!info0.error;
  const c = damaged
    ? { dbPath: path.join(info0.folder, 'stockwell.db'), books: { company: () => ({ name: info0.name, backup_dir: '' }) } }
    : store.get(id);
  if (!damaged) {
    const s = await server.inject({ method: 'GET', url: '/api/session', headers: { 'x-stockwell-company': id, ...(token ? { 'x-stockwell-token': String(token) } : {}) } });
    const session = JSON.parse(s.body);
    if (session.usersEnabled && session.user?.role !== 'owner') throw new Error('Only an Owner can restore a backup.');
  }

  const pick = await dialog.showOpenDialog(win!, {
    title: `Choose the backup to restore into ${c.books.company().name || `company ${id}`}`,
    defaultPath: damaged ? defaultBackupDir : path.join(c.books.company().backup_dir || defaultBackupDir, backupFolderName(c as never)),
    filters: [{ name: 'Stockwell backup', extensions: ['db'] }], properties: ['openFile'],
  });
  if (pick.canceled || !pick.filePaths[0]) return false;
  const file = pick.filePaths[0];
  if (path.resolve(file) === path.resolve(c.dbPath)) throw new Error('That is the books file in use now. Choose a backup copy.');
  const info = checkBackupFile(file);
  const answer = await dialog.showMessageBox(win!, {
    type: 'warning', buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Restore backup',
    message: `Replace the books of ${c.books.company().name || `company ${id}`} with this backup?`,
    detail: `${path.basename(file)}\nCompany in the backup: ${info.company || '(not set)'}\nVouchers: ${info.vouchers}${info.lastDate ? `, last entry on ${info.lastDate}` : ''}\n\nEntries made after this backup will not be in the restored books. The current books are kept as a safety copy. Other companies are not touched.`,
  });
  if (answer.response !== 0) return false;
  try {
    await store.replace(id, file, path.join(userData, 'safety-copies'));
  } catch (err) {
    logError(errorLog, 'restore', err);
    dialog.showErrorBox('Restore failed', `The backup could not be put in place, so the books were left as they were. Details are in ${errorLog}.`);
    return false;
  }
  return true;
});

// ----- Stockwell Cloud mode -----
/** "Continue on Stockwell Cloud" on the copy here: what was made offline goes up first, then the cloud opens. */
ipcMain.handle('backToCloud', async (e) => {
  fromBooks(e);
  if (config?.mode !== 'cloud' || !config.url) throw new Error('This PC does not use Stockwell Cloud.');
  if (!(await reachable(config.url))) throw new Error('Stockwell Cloud still cannot be reached. Check the internet on this PC.');
  if (sync) { sync.online = true; await sync.push(); }
  await showCloud();
  sync?.sync().catch(() => {});
});

// ----- first-run setup page -----
ipcMain.handle('setup:lan', async (e) => { fromSetup(e); return lanAddresses(); });
ipcMain.handle('setup:test', async (e, address: string) => {
  fromSetup(e);
  if (!ADDRESS_RE.test(String(address ?? ''))) return false;
  try {
    const r = await fetch(`http://${address}:${PORT}/api/meta`, { signal: AbortSignal.timeout(4000) });
    return r.ok;
  } catch { return false; }
});
ipcMain.handle('setup:choose', async (e, mode: 'main' | 'client' | 'cloud', address?: string) => {
  fromSetup(e);
  // "Keep as it is" for a PC already on Stockwell Cloud.
  if (!LITE && mode === 'cloud' && config?.mode === 'cloud' && config.url) { writeConfig({ mode: 'cloud', url: config.url }); app.relaunch(); app.exit(0); return; }
  if (mode !== 'main' && mode !== 'client') throw new Error('Choose main PC or second PC');
  if (mode === 'client' && !ADDRESS_RE.test(String(address ?? ''))) throw new Error('Type the main PC address, like 192.168.1.10');
  writeConfig({ mode, address: mode === 'client' ? address : undefined });
  app.relaunch();
  app.exit(0);
});

/** The setup page links this PC to Stockwell Cloud with the Owner's name and password (or an 8-digit code). */
ipcMain.handle('setup:cloud', async (e, o: { url?: string; name?: string; password?: string; twoStep?: string; code?: string }) => {
  fromSetup(e);
  if (LITE) return { error: 'Stockwell Lite does not use Stockwell Cloud.' };
  fs.mkdirSync(cloudDir, { recursive: true });
  const copy = new CloudCopy(cloudDir);
  try {
    const label = `${os.hostname()} (Windows app)`;
    const view = o.code
      ? await copy.link({ url: o.url, code: o.code, label })
      : await copy.linkWithLogin({ url: o.url, name: o.name, password: o.password, code: o.twoStep, label });
    copy.stop();
    writeConfig({ mode: 'cloud', url: view.url });
    setTimeout(() => { app.relaunch(); app.exit(0); }, 50);
    return { ok: true };
  } catch (err) {
    copy.stop();
    const msg = (err as Error).message;
    return msg === 'two-step' ? { twoStep: true } : { error: msg };
  }
});

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(open);
  app.on('window-all-closed', () => app.quit());
}
