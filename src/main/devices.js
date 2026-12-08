'use strict';

const { adb, shell } = require('./adb');

const STATE_LABEL = {
  device: 'Connected',
  unauthorized: 'Unauthorized (allow USB debugging on the phone)',
  offline: 'Offline',
  recovery: 'Recovery',
  bootloader: 'Bootloader',
  sideload: 'Sideload',
  'no permissions': 'No permissions',
  unknown: 'Unknown',
};

/**
 * Parse `adb devices -l`. Long form lines look like:
 *   SERIAL   device product:foo model:Bar device:baz transport_id:1
 */
function parseDevices(stdout) {
  const devices = [];
  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('List of devices') || trimmed.startsWith('*')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) continue;
    const [serial, state] = parts;
    const details = {};
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(':');
      if (idx > 0) details[token.slice(0, idx)] = token.slice(idx + 1);
    }
    devices.push({
      serial,
      state,
      stateLabel: STATE_LABEL[state] || state,
      usb: !serial.includes(':') && !serial.startsWith('emulator-'),
      model: details.model || null,
      product: details.product || null,
      device: details.device || null,
      transportId: details.transport_id || null,
    });
  }
  return devices;
}

async function listDevices(options = {}) {
  const result = await adb(['devices', '-l'], { timeout: options.timeout ?? 12000 });
  if (!result.ok) {
    return { ok: false, devices: [], error: result.adbMissing ? 'ADB is not available.' : result.stderr || result.errorMessage };
  }
  return { ok: true, devices: parseDevices(result.stdout) };
}

function parseGetprop(stdout) {
  const props = {};
  const re = /^\[([^\]]+)\]:\s*\[([^\]]*)\]$/gm;
  let match;
  while ((match = re.exec(String(stdout || '')))) {
    props[match[1]] = match[2];
  }
  return props;
}

function firstProp(props, keys, fallback = null) {
  for (const key of keys) {
    const value = props[key];
    if (value && value.trim() && value !== 'unknown') return value.trim();
  }
  return fallback;
}

/** One `getprop` call gives the whole identity of the device. */
async function deviceInfo(serial, options = {}) {
  const result = await shell(serial, 'getprop', { timeout: options.timeout ?? 12000 });
  if (!result.ok) {
    return { ok: false, error: result.stderr || result.errorMessage || 'getprop failed' };
  }
  const props = parseGetprop(result.stdout);
  const model = firstProp(props, ['ro.product.model', 'ro.product.vendor.model', 'ro.product.system.model', 'ro.product.name']);
  return {
    ok: true,
    serial,
    manufacturer: firstProp(props, ['ro.product.manufacturer', 'ro.product.vendor.manufacturer', 'ro.product.system.manufacturer']),
    brand: firstProp(props, ['ro.product.brand', 'ro.product.vendor.brand']),
    model,
    name: [firstProp(props, ['ro.product.manufacturer']), model].filter(Boolean).join(' ') || model,
    androidVersion: firstProp(props, ['ro.build.version.release', 'ro.vendor.build.version.release', 'ro.system.build.version.release']),
    sdk: firstProp(props, ['ro.build.version.sdk']),
    fingerprint: firstProp(props, ['ro.build.fingerprint']),
    characteristics: firstProp(props, ['ro.build.characteristics']),
    bootCompleted: props['sys.boot_completed'] === '1',
    bootAnimation: props['init.svc.bootanim'],
    props,
  };
}

async function connect(host, port = 5555) {
  const target = host.includes(':') ? host : `${host}:${port}`;
  const result = await adb(['connect', target], { timeout: 15000 });
  const text = `${result.stdout}${result.stderr}`.trim();
  return {
    ok: result.ok && !/unable to connect|cannot connect|failed to connect/i.test(text),
    target,
    message: text || result.errorMessage || 'No response from adb.',
  };
}

async function reboot(serial, mode = '') {
  const modes = { system: '', normal: '', recovery: 'recovery', bootloader: 'bootloader', fastboot: 'bootloader', poweroff: '-p' };
  const argument = modes[mode] ?? mode;
  const result = await adb(['reboot', ...(argument ? [argument] : [])], { serial, timeout: 20000 });
  return { ok: result.ok, message: `${result.stdout}${result.stderr}`.trim() || 'Reboot requested.' };
}

module.exports = { listDevices, deviceInfo, connect, reboot };
