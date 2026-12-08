'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  adbPath: '',
  confirmDestructive: true,
  keepDataOnUninstall: false,
  lastSerial: '',
  rescue: {
    user: 0,
    autoEnable: true,
    baselineOnly: false,
    pollMs: 800,
    windowMs: 9000,
    packageTimeoutMs: 4000,
  },
};

class Settings {
  constructor() {
    this.file = null;
    this.data = structuredClone(DEFAULTS);
  }

  init(userDataDir) {
    this.file = path.join(userDataDir, 'settings.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = {
        ...structuredClone(DEFAULTS),
        ...parsed,
        rescue: { ...DEFAULTS.rescue, ...(parsed.rescue || {}) },
      };
    } catch {
      this.data = structuredClone(DEFAULTS);
    }
    return this.data;
  }

  get() {
    return this.data;
  }

  set(patch) {
    const next = { ...this.data, ...(patch || {}) };
    if (patch && patch.rescue) next.rescue = { ...this.data.rescue, ...patch.rescue };
    this.data = next;
    this.save();
    return this.data;
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // A settings write must never take the app down; the in-memory value stays.
    }
  }
}

module.exports = new Settings();
