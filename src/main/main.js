'use strict';

const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');

const config = require('./config');
const settings = require('./settings');
const presets = require('./presets');
const adbClient = require('./adb');
const devices = require('./devices');
const pkgTools = require('./packages');
const processTools = require('./processes');
const rescue = require('./rescue');
const updates = require('./updates');

let mainWindow = null;
let updateState = { status: 'checking', blocked: true, currentVersion: app.getVersion() };
const skipGate = process.env.ADBAPPDOCK_SKIP_UPDATE_CHECK === '1';

const GATE_EXEMPT = new Set(['app:state', 'updates:check', 'updates:open', 'external:open']);

function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function register(channel, handler) {
  ipcMain.handle(channel, async (_event, payload) => {
    if (updateState.blocked && !GATE_EXEMPT.has(channel)) {
      return { ok: false, blocked: true, error: 'ADBAppDock must be updated before it can be used.' };
    }
    try {
      return await handler(payload || {});
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
  });
}

function applyUpdateState(next) {
  const state = { ...next };
  if (skipGate && state.blocked) {
    state.blocked = false;
    state.gateBypassed = true;
  }
  updateState = state;
  broadcast('updates:state', state);
  return state;
}

async function runUpdateCheck() {
  const result = await updates.check();
  return applyUpdateState(result);
}

function registerIpc() {
  register('app:state', async () => {
    const adb = await adbClient.resolveAdb(true);
    const version = adb.available ? await adbClient.version() : null;
    return {
      ok: true,
      version: app.getVersion(),
      appName: config.appName,
      website: config.website,
      settings: settings.get(),
      adb: { ...adb, version: version && version.ok ? version.stdout.split(/\r?\n/)[0] : null },
      update: updateState,
    };
  });

  register('presets:list', async () => ({ ok: true, presets: presets.list() }));
  register('presets:save', async (payload) => presets.save(payload));
  register('presets:delete', async ({ name }) => presets.remove(name));

  register('settings:update', async (patch) => {
    const next = settings.set(patch);
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'adbPath')) adbClient.resetCache();
    return { ok: true, settings: next };
  });

  register('adb:redetect', async () => {
    const adb = await adbClient.resolveAdb(true);
    const version = adb.available ? await adbClient.version() : null;
    return { ok: true, adb: { ...adb, version: version && version.ok ? version.stdout.split(/\r?\n/)[0] : null } };
  });

  register('adb:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select adb.exe',
      properties: ['openFile'],
      filters: [{ name: 'adb', extensions: ['exe'] }],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    settings.set({ adbPath: result.filePaths[0] });
    adbClient.resetCache();
    const adb = await adbClient.resolveAdb(true);
    const version = await adbClient.version();
    return {
      ok: adb.available,
      adb: { ...adb, version: version.ok ? version.stdout.split(/\r?\n/)[0] : null },
      error: adb.available ? null : 'That file is not a working adb client.',
    };
  });

  register('adb:killServer', async () => {
    const result = await adbClient.killServer();
    return { ok: result.ok, message: `${result.stdout}${result.stderr}`.trim() };
  });

  register('devices:list', async (payload) => {
    const listing = await devices.listDevices({ timeout: payload.timeout ?? 12000 });
    return { ...listing, selected: settings.get().lastSerial || null };
  });

  register('devices:select', async ({ serial }) => {
    settings.set({ lastSerial: serial || '' });
    return { ok: true, selected: serial || null };
  });

  register('devices:info', async ({ serial }) => {
    const info = await devices.deviceInfo(serial);
    return info.ok ? { ok: true, device: info } : { ok: false, error: info.error };
  });

  register('devices:connect', async ({ host, port }) => devices.connect(host, port));
  register('devices:reboot', async ({ serial, mode }) => devices.reboot(serial, mode));

  register('packages:list', async ({ serial }) => pkgTools.listInventory(serial));
  register('packages:sizes', async ({ serial }) => pkgTools.listSizes(serial));

  register('processes:list', async ({ serial }) => processTools.list(serial));
  register('processes:end', async ({ serial, pid, pkg }) => processTools.end(serial, { pid, pkg }));
  register('packages:details', async ({ serial, pkg }) => pkgTools.packageDetails(serial, pkg));

  register('packages:action', async ({ serial, action, packages = [], options = {} }) => {
    const user = settings.get().rescue.user ?? 0;
    const run = {
      uninstall: (pkg) => pkgTools.uninstall(serial, pkg, { keepData: options.keepData ?? settings.get().keepDataOnUninstall, user }),
      disable: (pkg) => pkgTools.disable(serial, pkg, { user }),
      enable: (pkg) => pkgTools.enable(serial, pkg, { user }),
      restore: (pkg) => pkgTools.restore(serial, pkg, { user }),
      forceStop: (pkg) => pkgTools.forceStop(serial, pkg),
      clearData: (pkg) => pkgTools.clearData(serial, pkg, { user }),
    }[action];
    if (!run) return { ok: false, error: `Unknown action ${action}` };

    const results = [];
    for (const pkg of packages) {
      const { command, ...outcome } = await run(pkg);
      results.push({ pkg, ...outcome });
    }
    const failed = results.filter((item) => item.success === false);
    return { ok: failed.length === 0, results, failed: failed.length };
  });

  register('packages:install', async ({ serial, files }) => {
    let targets = Array.isArray(files) ? files : [];
    if (!targets.length) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: 'Select APK files',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Android package', extensions: ['apk', 'apks', 'xapk'] }],
      });
      if (picked.canceled || !picked.filePaths.length) return { ok: false, canceled: true };
      targets = picked.filePaths;
    }
    return pkgTools.installApks(serial, targets, { user: settings.get().rescue.user ?? 0 });
  });

  register('packages:extract', async ({ serial, packages = [] }) => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose where to save the APK files',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    const destination = picked.filePaths[0];
    const saved = [];
    const errors = [];
    for (const pkg of packages) {
      const result = await pkgTools.extractApk(serial, pkg, destination);
      if (result.ok) saved.push(...result.saved);
      else errors.push(`${pkg}: ${result.error}`);
    }
    return { ok: errors.length === 0, saved, errors, destination };
  });

  register('shell:run', async ({ serial, command, timeout }) => {
    const result = await adbClient.adb(['shell', command], { serial, timeout: timeout ?? 60000, maxBuffer: 32 * 1024 * 1024 });
    return {
      ok: result.ok,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
      command,
    };
  });

  register('rescue:start', async (options) => rescue.start(options));
  register('rescue:stop', async () => rescue.stop());
  register('rescue:status', async () => ({ ok: true, status: rescue.status() }));
  register('rescue:reset', async () => ({ ok: true, status: rescue.reset() }));
  register('rescue:baseline:save', async ({ serial, packages }) => {
    if (Array.isArray(packages) && packages.length) {
      return { ok: true, ...rescue.saveBaseline(serial, packages) };
    }
    return rescue.captureBaseline(serial);
  });
  register('rescue:baseline:list', async () => ({ ok: true, baselines: rescue.listBaselines() }));
  register('rescue:baseline:delete', async ({ serial }) => rescue.deleteBaseline(serial));
  register('rescue:export', async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose where to save the rescue log',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    return rescue.exportLog(picked.filePaths[0]);
  });

  register('updates:check', async () => runUpdateCheck());
  register('updates:open', async () => {
    await updates.openRelease();
    return { ok: true };
  });

  register('external:open', async ({ url }) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, error: 'Invalid link' };
    }
    const allowedHosts = new Set(['serene-trackrecord.vercel.app', 'github.com']);
    if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) {
      return { ok: false, error: 'That link is not allowed.' };
    }
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });

}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1020,
    minHeight: 680,
    show: false,
    backgroundColor: '#080b14',
    title: config.appName,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('app.adbappdock.desktop');
    settings.init(app.getPath('userData'));
    presets.init(app.getPath('userData'));
    rescue.init(app.getPath('userData'), (status) => broadcast('rescue:status', status));
    registerIpc();
    createWindow();
    runUpdateCheck().catch(() => {});

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
