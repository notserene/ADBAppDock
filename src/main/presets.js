'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_PRESETS = 100;
const MAX_NAME = 60;
const PACKAGE_ID = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

function cleanPackages(packages) {
  if (!Array.isArray(packages)) return [];
  const ids = new Set();
  for (const entry of packages) {
    const id = String(entry || '').trim();
    if (id && id.length <= 200 && PACKAGE_ID.test(id)) ids.add(id);
  }
  return [...ids].sort();
}

/** Named package selections, stored next to settings so they survive restarts. */
class Presets {
  constructor() {
    this.file = null;
  }

  init(userDataDir) {
    this.file = path.join(userDataDir, 'presets.json');
  }

  read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : parsed.presets;
      if (!Array.isArray(list)) return [];
      return list
        .map((entry) => ({
          name: cleanName(entry?.name),
          packages: cleanPackages(entry?.packages),
          serial: typeof entry?.serial === 'string' ? entry.serial : null,
          savedAt: typeof entry?.savedAt === 'string' ? entry.savedAt : null,
        }))
        .filter((entry) => entry.name && entry.packages.length);
    } catch {
      return [];
    }
  }

  write(presets) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ version: 1, presets }, null, 2), 'utf8');
  }

  list() {
    return this.read().sort((a, b) => a.name.localeCompare(b.name));
  }

  save({ name, packages, serial } = {}) {
    const clean = cleanName(name);
    if (!clean) return { ok: false, error: 'Give the preset a name.' };
    const ids = cleanPackages(packages);
    if (!ids.length) return { ok: false, error: 'Select packages before saving a preset.' };

    const presets = this.list();
    const index = presets.findIndex((entry) => entry.name.toLowerCase() === clean.toLowerCase());
    if (index === -1 && presets.length >= MAX_PRESETS) {
      return { ok: false, error: `Preset limit reached (${MAX_PRESETS}).` };
    }

    const preset = {
      name: index === -1 ? clean : presets[index].name,
      packages: ids,
      serial: serial || null,
      savedAt: new Date().toISOString(),
    };
    const replaced = index !== -1;
    if (replaced) presets[index] = preset;
    else presets.push(preset);
    presets.sort((a, b) => a.name.localeCompare(b.name));
    this.write(presets);
    return { ok: true, preset, replaced, presets };
  }

  remove(name) {
    const clean = cleanName(name);
    if (!clean) return { ok: false, error: 'Pick a preset first.' };
    const presets = this.list();
    const next = presets.filter((entry) => entry.name.toLowerCase() !== clean.toLowerCase());
    if (next.length === presets.length) return { ok: false, error: 'That preset no longer exists.' };
    this.write(next);
    return { ok: true, presets: next };
  }
}

module.exports = new Presets();
