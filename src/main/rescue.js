'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const settings = require('./settings');
const { listDevices } = require('./devices');
const pkgTools = require('./packages');
const { shell } = require('./adb');
const { sleep } = require('./exec');

const MAX_LOGS = 400;

const nowIso = () => new Date().toISOString();
const safeName = (serial) => String(serial || 'device').replace(/[^A-Za-z0-9._-]/g, '_');

function bounded(value, minimum, maximum, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, number));
}

/**
 * Waits for a bootlooping phone to expose a live ADB transport, then restores
 * retained packages before the transport drops. Confirmed restores are
 * journaled, so each new boot window continues where the last one stopped.
 */
class RescueEngine {
  constructor() {
    this.userDataDir = null;
    this.emit = null;
    this.stopRequested = false;
    this.running = false;
    this.requestedBaselineOnly = false;
    this.baseline = null;
    this.warnedUnauthorized = false;
    this.state = this.emptyState();
  }

  init(userDataDir, emit) {
    this.userDataDir = userDataDir;
    this.emit = emit;
    fs.mkdirSync(this.journalDir(), { recursive: true });
    this.state = { ...(this.loadJournal() || this.emptyState()), running: false, phase: 'idle' };
  }

  journalDir() {
    return path.join(this.userDataDir || app.getPath('userData'), 'rescue');
  }

  journalPath() {
    return path.join(this.journalDir(), 'last-session.json');
  }

  baselineDir() {
    return path.join(this.journalDir(), 'baselines');
  }

  emptyState() {
    return {
      running: false,
      phase: 'idle',
      serial: null,
      startedAt: null,
      finishedAt: null,
      connects: 0,
      drops: 0,
      bootCompleted: false,
      lastError: null,
      installedCount: null,
      retainedCount: null,
      pendingCount: null,
      restored: [],
      failed: [],
      logs: [],
      baselineUsed: false,
      baselineOnly: false,
      autoEnable: true,
    };
  }

  log(level, message) {
    this.state.logs.push({ at: nowIso(), level, message });
    if (this.state.logs.length > MAX_LOGS) this.state.logs.splice(0, this.state.logs.length - MAX_LOGS);
    this.publish(false);
  }

  publish(save = true) {
    if (save) this.saveJournal();
    if (!this.emit) return;
    try {
      this.emit(this.status());
    } catch {
      // The window can be gone; the next status read still returns the state.
    }
  }

  status() {
    return { ...this.state, logs: this.state.logs.slice(-MAX_LOGS) };
  }

  saveJournal() {
    if (!this.userDataDir) return;
    try {
      fs.mkdirSync(this.journalDir(), { recursive: true });
      const payload = { ...this.state, running: false, logs: this.state.logs.slice(-120) };
      fs.writeFileSync(this.journalPath(), JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Journaling is best effort; in-memory progress is still authoritative.
    }
  }

  loadJournal() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.journalPath(), 'utf8'));
      const state = this.emptyState();
      for (const key of Object.keys(state)) {
        if (parsed[key] !== undefined) state[key] = parsed[key];
      }
      return state;
    } catch {
      return null;
    }
  }

  reset() {
    this.state = this.emptyState();
    this.saveJournal();
    this.publish(false);
    return this.status();
  }

  // --- baselines -----------------------------------------------------------

  saveBaseline(serial, packages) {
    const payload = { serial, savedAt: nowIso(), packages: [...packages].sort() };
    fs.mkdirSync(this.baselineDir(), { recursive: true });
    const file = path.join(this.baselineDir(), `${safeName(serial)}.json`);
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    return { file, count: payload.packages.length, savedAt: payload.savedAt };
  }

  readBaseline(serial) {
    if (!serial) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.baselineDir(), `${safeName(serial)}.json`), 'utf8'));
      return Array.isArray(parsed.packages) ? parsed : null;
    } catch {
      return null;
    }
  }

  listBaselines() {
    try {
      return fs
        .readdirSync(this.baselineDir())
        .filter((file) => file.endsWith('.json'))
        .map((file) => {
          try {
            const parsed = JSON.parse(fs.readFileSync(path.join(this.baselineDir(), file), 'utf8'));
            return {
              serial: parsed.serial || file.replace(/\.json$/, ''),
              savedAt: parsed.savedAt,
              count: Array.isArray(parsed.packages) ? parsed.packages.length : 0,
            };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  deleteBaseline(serial) {
    try {
      fs.rmSync(path.join(this.baselineDir(), `${safeName(serial)}.json`));
      if (this.baseline && this.baseline.serial === serial) this.baseline = null;
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** Record a healthy device's packages so a later rescue knows the target. */
  async captureBaseline(serial, timeout = 20000) {
    const result = await shell(serial, 'pm list packages', { timeout });
    if (!result.ok) {
      return { ok: false, error: result.stderr?.trim() || result.errorMessage || 'Could not read the package list.' };
    }
    const packages = [...pkgTools.packageNames(result.stdout)];
    if (!packages.length) return { ok: false, error: 'The device returned an empty package list.' };
    return { ok: true, ...this.saveBaseline(serial, packages) };
  }

  /** Load (or confirm the absence of) the baseline for the device in hand. */
  loadBaselineFor(serial) {
    if (this.baseline && this.baseline.serial === serial) return;
    const found = this.readBaseline(serial);
    this.baseline = { serial, packages: found ? new Set(found.packages) : null };
    this.state.baselineUsed = Boolean(found);
    this.state.baselineOnly = this.requestedBaselineOnly && Boolean(found);
    if (found) {
      this.log('info', `Baseline for ${serial} loaded: ${found.packages.length} packages.`);
    } else if (!this.requestedBaselineOnly) {
      this.log('warn', 'No baseline for this device; every retained package is offered for restore.');
    }
  }

  // --- session -------------------------------------------------------------

  async start(options = {}) {
    if (this.running) return { ok: false, error: 'A rescue session is already running.' };
    const cfg = { ...settings.get().rescue, ...options };

    this.state = {
      ...this.emptyState(),
      running: true,
      phase: 'waiting',
      serial: cfg.serial || null,
      startedAt: nowIso(),
      autoEnable: cfg.autoEnable !== false,
    };
    this.stopRequested = false;
    this.running = true;
    this.requestedBaselineOnly = cfg.baselineOnly === true;
    this.baseline = null;
    this.warnedUnauthorized = false;

    if (cfg.serial) this.loadBaselineFor(cfg.serial);
    this.log('info', 'Waiting for the phone to expose ADB. Keep it connected and let it bootloop.');

    this.loop(cfg).catch((error) => {
      this.state.lastError = error.message;
      this.log('error', `Rescue stopped: ${error.message}`);
      this.finish('error');
    });

    return { ok: true, status: this.status() };
  }

  stop(reason = 'Stopped by the user.') {
    if (!this.running) return { ok: true, status: this.status() };
    this.stopRequested = true;
    this.log('warn', reason);
    return { ok: true, status: this.status() };
  }

  finish(phase, message = null) {
    this.running = false;
    this.state.running = false;
    this.state.phase = phase;
    this.state.finishedAt = nowIso();
    if (message) this.log('success', message);
    this.publish();
  }

  async loop(cfg) {
    const pollMs = bounded(cfg.pollMs, 250, 10000, 800);
    while (!this.stopRequested) {
      const listing = await listDevices({ timeout: 4000 });
      const available = (listing.devices || []).filter((device) => device.state === 'device');
      const device = cfg.serial
        ? available.find((entry) => entry.serial === cfg.serial)
        : available[0];

      if (!device) {
        this.noteWaiting(listing);
        await sleep(pollMs);
        continue;
      }

      this.loadBaselineFor(device.serial);
      this.state.serial = device.serial;
      if (this.state.phase !== 'connected' && this.state.phase !== 'restoring') {
        this.state.connects += 1;
        this.state.phase = 'connected';
        this.log('success', `ADB transport is up (${device.serial}). Working before the phone restarts.`);
      }

      const lost = await this.runWindow(device.serial, cfg);
      if (this.stopRequested) break;

      if (this.state.bootCompleted) {
        this.finish('booted', 'The phone reports sys.boot_completed=1. The system booted.');
        return;
      }
      if (lost) {
        this.state.drops += 1;
        this.state.phase = 'waiting';
        this.log('warn', `Connection lost during work (drop ${this.state.drops}). Progress saved.`);
      }
      await sleep(pollMs);
    }
    this.finish('stopped');
  }

  noteWaiting(listing) {
    if (this.state.phase !== 'waiting') {
      this.state.phase = 'waiting';
      this.log('info', 'Device is not on ADB. Waiting for the next boot window.');
    }
    if (!this.warnedUnauthorized && (listing.devices || []).some((device) => device.state === 'unauthorized')) {
      this.warnedUnauthorized = true;
      this.log('warn', 'ADB sees the device but it is not authorized yet. Accept the USB debugging prompt on the phone when it appears.');
    }
  }

  async isBooted(serial) {
    const result = await shell(serial, 'getprop sys.boot_completed', { timeout: 2500 });
    return result.ok && result.stdout.trim() === '1';
  }

  /** One chance to work while the transport is alive. Returns true when lost. */
  async runWindow(serial, cfg) {
    const windowMs = bounded(cfg.windowMs, 3000, 60000, 9000);
    const packageTimeout = bounded(cfg.packageTimeoutMs, 1200, 20000, 4000);
    const user = cfg.user ?? 0;
    const deadline = Date.now() + windowMs;

    if (await this.isBooted(serial)) {
      this.state.bootCompleted = true;
      return false;
    }

    this.state.phase = 'scanning';
    const sets = await pkgTools.listPackageSets(serial, { timeout: Math.min(5000, windowMs) });
    if (!sets.ok) {
      this.state.lastError = sets.error;
      return true;
    }
    this.state.installedCount = sets.installed.length;
    this.state.retainedCount = sets.retained.length;

    const queue = this.buildQueue(sets.retainedNotInstalled);
    this.state.pendingCount = queue.length;
    if (!queue.length) {
      this.log('info', `Nothing left to restore (installed ${sets.installed.length}, retained ${sets.retained.length}). Waiting for the system to boot.`);
      this.state.phase = 'waiting';
      return false;
    }

    this.log('info', `Window open: restoring ${queue.length} package(s).`);
    this.state.phase = 'restoring';
    const lost = await this.restoreQueue(serial, queue, deadline, packageTimeout, user);

    if (!lost && this.state.autoEnable && Date.now() < deadline) {
      await this.enableDisabled(serial, deadline, packageTimeout, user);
    }
    if (!lost) {
      this.state.bootCompleted = await this.isBooted(serial);
      this.state.phase = this.state.bootCompleted ? 'booted' : 'waiting';
    }
    this.publish();
    return lost;
  }

  /** Baseline members first; with baseline-only, nothing else at all. */
  buildQueue(retainedNotInstalled) {
    const restored = new Set(this.state.restored.map((entry) => entry.pkg));
    const candidates = retainedNotInstalled.filter((pkg) => !restored.has(pkg));
    const baseline = this.baseline?.packages;
    if (!baseline) return candidates;
    const fromBaseline = candidates.filter((pkg) => baseline.has(pkg));
    if (this.state.baselineOnly) return fromBaseline;
    return [...fromBaseline, ...candidates.filter((pkg) => !baseline.has(pkg))];
  }

  async restoreQueue(serial, queue, deadline, timeout, user) {
    let remaining = queue.length;
    for (const pkg of queue) {
      if (this.stopRequested || Date.now() > deadline) return false;
      const attempt = await pkgTools.restore(serial, pkg, { timeout, user });
      remaining -= 1;
      this.state.pendingCount = remaining;
      if (attempt.success) {
        this.state.restored.push({ pkg, at: nowIso() });
        this.log('success', `Restored ${pkg}`);
        this.saveJournal();
        continue;
      }
      if (attempt.transportLost) {
        this.log('warn', `Lost the transport while restoring ${pkg}. Retrying next window.`);
        return true;
      }
      this.state.failed = this.state.failed.filter((entry) => entry.pkg !== pkg).concat({ pkg, at: nowIso(), message: attempt.message });
      this.log('error', `Could not restore ${pkg}: ${attempt.message}`);
    }
    return false;
  }

  async enableDisabled(serial, deadline, timeout, user) {
    const listed = await shell(serial, 'pm list packages -d', { timeout: Math.min(4000, timeout) });
    if (!listed.ok) return;
    const baseline = this.baseline?.packages;
    for (const pkg of pkgTools.packageNames(listed.stdout)) {
      if (this.stopRequested || Date.now() > deadline) return;
      if (baseline && !baseline.has(pkg)) continue;
      const result = await pkgTools.enable(serial, pkg, { timeout, user });
      if (result.success) this.log('success', `Enabled ${pkg}`);
    }
  }

  exportLog(targetDir) {
    const file = path.join(targetDir, `adbappdock-rescue-${nowIso().replace(/[:.]/g, '-')}.txt`);
    const lines = [
      'ADBAppDock rescue session',
      `Device: ${this.state.serial || 'unknown'}`,
      `Started: ${this.state.startedAt || '-'}`,
      `Finished: ${this.state.finishedAt || '-'}`,
      `Connection windows: ${this.state.connects}`,
      `Drops: ${this.state.drops}`,
      `Restored: ${this.state.restored.length}`,
      `Failed: ${this.state.failed.length}`,
      '',
      ...this.state.logs.map((entry) => `${entry.at} [${entry.level}] ${entry.message}`),
    ];
    fs.writeFileSync(file, lines.join('\r\n'), 'utf8');
    return { ok: true, file };
  }
}

module.exports = new RescueEngine();
