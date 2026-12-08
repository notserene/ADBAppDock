'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const config = require('./config');
const settings = require('./settings');
const { run } = require('./exec');

let cached = null;
let cachedAt = 0;

function firstExisting(paths) {
  for (const candidate of paths) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

function bundledAdbDirs() {
  return [
    app.isPackaged ? path.join(process.resourcesPath, 'platform-tools') : path.join(app.getAppPath(), 'resources', 'platform-tools'),
  ];
}

function sdkAdbDirs() {
  const dirs = [];
  for (const envName of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    const value = process.env[envName];
    if (value) dirs.push(path.join(value, 'platform-tools'));
  }
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools'));
  }
  if (process.env.USERPROFILE) {
    dirs.push(path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools'));
  }
  return dirs;
}

async function adbOnPath() {
  if (process.platform !== 'win32') {
    const found = await run('which', ['adb'], { timeout: 5000 });
    const line = found.ok ? found.stdout.split(/\r?\n/).find(Boolean) : '';
    return line ? line.trim() : null;
  }
  const found = await run('where', ['adb.exe'], { timeout: 5000 });
  const line = found.ok ? found.stdout.split(/\r?\n/).map((entry) => entry.trim()).find(Boolean) : '';
  return line || null;
}

/**
 * Resolve the adb client: explicit setting, bundled copy, Android SDK install,
 * then PATH. The resolved facts tell the user which client is in use.
 */
async function resolveAdb(force = false) {
  const now = Date.now();
  if (!force && cached && now - cachedAt < 5000) return cached;

  const explicit = settings.get().adbPath;
  const direct = firstExisting([explicit]);
  if (direct) {
    cached = { path: direct, source: 'settings', available: true };
    cachedAt = now;
    return cached;
  }

  const bundled = firstExisting(bundledAdbDirs().map((dir) => path.join(dir, config.adb.binary)));
  if (bundled) {
    cached = { path: bundled, source: 'bundled', available: true };
    cachedAt = now;
    return cached;
  }

  const sdk = firstExisting(sdkAdbDirs().map((dir) => path.join(dir, config.adb.binary)));
  if (sdk) {
    cached = { path: sdk, source: 'android-sdk', available: true };
    cachedAt = now;
    return cached;
  }

  const onPath = await adbOnPath();
  if (onPath) {
    cached = { path: onPath, source: 'path', available: true };
    cachedAt = now;
    return cached;
  }

  cached = { path: config.adb.binary, source: 'none', available: false };
  cachedAt = now;
  return cached;
}

/** Run the adb client, optionally pinned to one transport serial. */
async function adb(args, options = {}) {
  const { path: adbPath, available, source } = await resolveAdb();
  if (!available && source === 'none') {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: 'ADB was not found on this computer.',
      timedOut: false,
      elapsedMs: 0,
      errorMessage: 'ADB not found',
      adbMissing: true,
    };
  }
  const fullArgs = options.serial ? ['-s', options.serial, ...args] : args;
  const result = await run(adbPath, fullArgs, options);
  if (result.spawnFailed) {
    cached = null;
    return { ...result, adbMissing: true };
  }
  return result;
}

/** Run one shell command string on the device. */
function shell(serial, command, options = {}) {
  return adb(['shell', command], { serial, ...options });
}

function version() {
  return adb(['version'], { timeout: 8000 });
}

function killServer() {
  return adb(['kill-server'], { timeout: 8000 });
}

function resetCache() {
  cached = null;
  cachedAt = 0;
}

module.exports = { adb, shell, resolveAdb, version, killServer, resetCache };
