'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { shell, adb } = require('./adb');
const { friendlyName, parseDiskStats } = require('./format');

const MAX_CAPTURE = 48 * 1024 * 1024;

// Fallback when a build does not report per-package sizes in dumpsys diskstats.
const APK_SIZE_SCRIPT = [
  'for p in $(pm list packages | sed "s/^package://"); do',
  't=0;',
  'for f in $(pm path --user 0 $p | sed "s/^package://"); do',
  's=$(stat -c %s "$f" 2>/dev/null); [ -n "$s" ] || s=0; t=$((t+s));',
  'done;',
  'echo "$p $t";',
  'done',
].join(' ');
const OK_TEXT = /success|installed for user|new state: enabled|new state: disabled/i;
const ERROR_TEXT = /error|failure|failed|exception|not installed|unknown package|does not exist/i;
const OFFLINE_TEXT = /offline|no devices|device not found|device '.*' not found/i;

/** Extract `package:` names from pm/cmd listing output. */
function packageNames(stdout) {
  const names = new Set();
  const re = /^package:(\S+)/gm;
  let match;
  while ((match = re.exec(String(stdout || '')))) names.add(match[1].trim());
  return names;
}

/** `pm list packages -f` prints `package:/data/app/.../base.apk=com.example`. */
function packagePaths(stdout) {
  const map = new Map();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.startsWith('package:')) continue;
    const entry = line.slice('package:'.length);
    const separator = entry.lastIndexOf('=');
    if (separator <= 0) continue;
    map.set(entry.slice(separator + 1).trim(), entry.slice(0, separator).trim());
  }
  return map;
}

/** `pm list packages -U` prints `package:com.example uid:10123`. */
function packageUids(stdout) {
  const map = new Map();
  const re = /^package:(\S+)\s+uid:(\d+)/gm;
  let match;
  while ((match = re.exec(String(stdout || '')))) map.set(match[1], Number(match[2]));
  return map;
}

/**
 * `cmd list packages -u` is the listing that still shows uninstalled packages;
 * `pm list packages -u` is the fallback on builds without the cmd wrapper.
 */
async function retainedNames(serial, timeout, cmdResult = null) {
  const primary = cmdResult || (await shell(serial, 'cmd list packages -u', { timeout }));
  if (primary.ok && primary.stdout.trim()) return { ok: true, names: packageNames(primary.stdout) };
  const fallback = await shell(serial, 'pm list packages -u', { timeout });
  if (fallback.ok && fallback.stdout.trim()) return { ok: true, names: packageNames(fallback.stdout) };
  return { ok: false, error: fallback.stderr?.trim() || primary.stderr?.trim() || 'Could not list retained packages' };
}

/** Two calls are enough for the rescue loop: installed and retained. */
async function listPackageSets(serial, { timeout = 12000 } = {}) {
  const [installedResult, retainedResult] = await Promise.all([
    shell(serial, 'pm list packages', { timeout }),
    shell(serial, 'cmd list packages -u', { timeout }),
  ]);

  if (!installedResult.ok) {
    return { ok: false, error: installedResult.stderr?.trim() || installedResult.errorMessage || 'Could not list packages' };
  }

  const installed = packageNames(installedResult.stdout);
  const retained = await retainedNames(serial, timeout, retainedResult);
  if (!retained.ok) return { ok: false, error: retained.error };
  return {
    ok: true,
    installed: [...installed].sort(),
    retained: [...retained.names].sort(),
    retainedNotInstalled: [...retained.names].filter((name) => !installed.has(name)).sort(),
  };
}

const RESTORE_CHECK_CHUNK = 25;
const RESTORE_CHECK_ITEM_MS = 1000;
const RESTORE_CHECK_MAX_MS = 60000;

/**
 * `install-existing` only works while the package's code directory still
 * exists. Android keeps it for system/product packages removed for a user, but
 * deletes it for a user app uninstalled from /data. The package flag cannot be
 * trusted here: some product apps are not flagged system yet still restore.
 *
 * Runs in chunks so one slow package cannot consume the whole command budget,
 * and reports packages it could not judge as `unknown` rather than "cannot
 * restore": a timeout says nothing about the package itself.
 */
async function restorableNames(serial, ids, { timeout = 15000 } = {}) {
  const restorable = new Set();
  const unknown = new Set();

  for (let start = 0; start < ids.length; start += RESTORE_CHECK_CHUNK) {
    const chunk = ids.slice(start, start + RESTORE_CHECK_CHUNK);
    const script = `for p in ${chunk.join(' ')}; do cp=$(dumpsys package $p 2>/dev/null | sed -n 's/^ *codePath=//p' | head -1); if [ -n "$cp" ] && [ -e "$cp" ]; then echo "$p 1"; else echo "$p 0"; fi; done`;
    const chunkTimeout = Math.min(
      RESTORE_CHECK_MAX_MS,
      Math.max(timeout, chunk.length * RESTORE_CHECK_ITEM_MS * 4),
    );
    const result = await shell(serial, script, { timeout: chunkTimeout });

    const seen = new Set();
    for (const line of String(result.stdout || '').split(/\r?\n/)) {
      const match = line.trim().match(/^(\S+)\s+([01])$/);
      if (!match) continue;
      seen.add(match[1]);
      if (match[2] === '1') restorable.add(match[1]);
    }
    for (const id of chunk) {
      if (!seen.has(id)) unknown.add(id);
    }

    if (!result.ok) {
      // The device stopped answering (timeout or transport loss). Mark the rest
      // unknown and stop paying the timeout for every remaining chunk. Restore
      // is still offered for unknown packages and reports the truth itself.
      for (const remaining of ids.slice(start + chunk.length)) unknown.add(remaining);
      break;
    }
  }

  return { restorable, unknown };
}

/** Full inventory for the Apps tab: installed, disabled, retained, paths, UIDs. */
async function listInventory(serial, { timeout = 15000 } = {}) {
  const [installedResult, disabledResult, retainedResult, systemResult, pathResult, uidResult] = await Promise.all([
    shell(serial, 'pm list packages', { timeout }),
    shell(serial, 'pm list packages -d', { timeout }),
    shell(serial, 'cmd list packages -u', { timeout }),
    // -u keeps system packages that were uninstalled for this user. Their code is
    // still on the system partition, which is exactly what install-existing needs.
    shell(serial, 'pm list packages -s -u', { timeout }),
    shell(serial, 'pm list packages -f', { timeout }),
    shell(serial, 'pm list packages -U', { timeout }),
  ]);

  if (!installedResult.ok) {
    return { ok: false, error: installedResult.stderr?.trim() || installedResult.errorMessage || 'Could not list packages' };
  }

  const installed = packageNames(installedResult.stdout);
  const disabled = packageNames(disabledResult.stdout);
  const retained = await retainedNames(serial, timeout, retainedResult);
  if (!retained.ok) return { ok: false, error: retained.error };
  const systemPackages = packageNames(systemResult.stdout);
  const { restorable, unknown: restoreUnknown } = await restorableNames(
    serial,
    [...retained.names].filter((id) => !installed.has(id)),
    { timeout },
  );
  const paths = packagePaths(pathResult.stdout);
  const uids = packageUids(uidResult.stdout);

  const packages = [...new Set([...installed, ...retained.names, ...disabled])].sort().map((id) => ({
    id,
    label: friendlyName(id),
    installed: installed.has(id),
    uninstalled: !installed.has(id),
    disabled: disabled.has(id),
    retained: retained.names.has(id),
    system: systemPackages.has(id),
    restorable: restorable.has(id),
    restoreUnknown: restoreUnknown.has(id),
    path: paths.get(id) || null,
    uid: uids.get(id) ?? null,
  }));

  const count = (predicate) => packages.filter(predicate).length;
  return {
    ok: true,
    packages,
    counts: {
      total: packages.length,
      installed: count((pkg) => pkg.installed),
      uninstalled: count((pkg) => pkg.uninstalled),
      disabled: count((pkg) => pkg.disabled),
      restorable: count((pkg) => pkg.restorable),
      restoreUnknown: count((pkg) => pkg.restoreUnknown),
      system: count((pkg) => pkg.installed && pkg.system),
      user: count((pkg) => pkg.installed && !pkg.system),
    },
  };
}

/** `dumpsys package <pkg>` describes one package; only the used fields are parsed. */
function parsePackageDetails(stdout, pkg) {
  const text = String(stdout || '');
  const field = (label) => {
    const match = text.match(new RegExp(`^\\s*${label}=(.+)$`, 'm'));
    if (!match) return null;
    const value = match[1].trim();
    return value === 'null' || value === '' ? null : value;
  };

  const flagsMatch = text.match(/^\s*pkgFlags=\[([^\]]*)\]/m) || text.match(/^\s*flags=\[([^\]]*)\]/m);
  const flags = flagsMatch ? flagsMatch[1].split(/\s+/).filter(Boolean) : [];

  const userLine = text.match(/^\s*User (\d+):(.*)$/m);

  // Android 13+ marks each grant as `perm: granted=true` (install permissions
  // at package level, runtime ones under User N); older releases print a bare
  // `grantedPermissions:` list. Read both, and dedupe across users.
  const granted = new Set();
  for (const match of text.matchAll(/^\s+(\S+\.\S+):\s+granted=true/gm)) granted.add(match[1]);
  const legacy = text.match(/^\s*grantedPermissions:((?:\r?\n\s+\S+\.\S+)+)/m);
  if (legacy) {
    for (const line of legacy[1].split(/\r?\n/)) {
      const name = line.trim();
      if (/^\S+\.\S+$/.test(name)) granted.add(name);
    }
  }

  const userFields = userLine ? userLine[2] : '';
  const enabledState = userFields.match(/enabled=(\d+)/);
  const enabledValue = enabledState ? Number(enabledState[1]) : null;
  const installedState = userFields.match(/installed=(true|false)/);
  const versionCode = text.match(/^\s*versionCode=(\d+)/m);

  return {
    id: pkg,
    versionName: field('versionName'),
    versionCode: versionCode ? versionCode[1] : null,
    codePath: field('codePath'),
    installer: field('installerPackageName'),
    uid: field('userId'),
    lastUpdateTime: field('lastUpdateTime'),
    flags,
    isSystem: flags.includes('SYSTEM') || flags.includes('SYSTEM_EXT'),
    grantedPermissions: [...granted],
    user: userLine
      ? {
          id: Number(userLine[1]),
          installed: installedState ? installedState[1] === 'true' : null,
          enabledLabel:
            enabledValue === 1
              ? 'enabled'
              : enabledValue !== null && enabledValue >= 2
                ? 'disabled'
                : 'default',
        }
      : null,
  };
}

/**
 * Per-package APK, data and cache sizes. `dumpsys diskstats` reports all three
 * on Android 8+; older builds fall back to summing the installed APK files.
 */
async function listSizes(serial, { timeout = 45000 } = {}) {
  const dumped = await shell(serial, 'dumpsys diskstats', { timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  if (dumped.ok) {
    const sizes = parseDiskStats(dumped.stdout);
    if (Object.keys(sizes).length) return { ok: true, source: 'diskstats', sizes };
  }

  const listed = await shell(serial, APK_SIZE_SCRIPT, { timeout, maxBuffer: 4 * 1024 * 1024 });
  if (listed.ok) {
    const sizes = {};
    for (const line of listed.stdout.split(/\r?\n/)) {
      const [id, value] = line.trim().split(/\s+/);
      if (!id || !/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/.test(id)) continue;
      const bytes = Number(value);
      if (Number.isFinite(bytes)) sizes[id] = { apk: bytes, data: 0, cache: 0 };
    }
    if (Object.keys(sizes).length) return { ok: true, source: 'apk', sizes };
  }

  return { ok: false, error: dumped.stderr?.trim() || listed.stderr?.trim() || 'Could not read package sizes.' };
}

async function packageDetails(serial, pkg) {
  const result = await shell(serial, `dumpsys package ${pkg}`, { timeout: 15000, maxBuffer: MAX_CAPTURE });
  if (!result.ok) return { ok: false, error: result.stderr?.trim() || result.errorMessage };
  return { ok: true, details: parsePackageDetails(result.stdout, pkg) };
}

function actionOutcome(result) {
  const text = `${result.stdout}\n${result.stderr}`.trim();
  const success = result.ok && !ERROR_TEXT.test(text) && (OK_TEXT.test(text) || text.length === 0);
  return {
    success,
    transportLost: result.timedOut || OFFLINE_TEXT.test(text),
    message: text.split(/\r?\n/).filter(Boolean).slice(-3).join(' ') || (result.timedOut ? 'Timed out' : 'No output'),
  };
}

/** Run the fallback variants of one pm command until one reports success. */
async function firstSuccess(serial, commands, timeout, interpret = actionOutcome) {
  let outcome = null;
  for (const command of commands) {
    outcome = interpret(await shell(serial, command, { timeout }));
    if (outcome.success) return { ...outcome, command };
  }
  return outcome;
}

async function uninstall(serial, pkg, { keepData = false, user = 0, timeout = 25000 } = {}) {
  const flag = keepData ? ' -k' : '';
  return firstSuccess(serial, [`pm uninstall${flag} --user ${user} ${pkg}`, `pm uninstall${flag} ${pkg}`], timeout);
}

async function disable(serial, pkg, { user = 0, timeout = 20000 } = {}) {
  return firstSuccess(serial, [`pm disable-user --user ${user} ${pkg}`, `pm disable-user ${pkg}`], timeout);
}

async function enable(serial, pkg, { user = 0, timeout = 20000 } = {}) {
  return firstSuccess(serial, [`pm enable --user ${user} ${pkg}`, `pm enable ${pkg}`], timeout);
}

/**
 * Bring back a package that was uninstalled while its data stayed on the
 * device. This is the command a bootloop rescue repeats until the phone boots.
 */
async function restore(serial, pkg, { user = 0, timeout = 20000 } = {}) {
  return firstSuccess(serial, [`cmd package install-existing --user ${user} ${pkg}`, `cmd package install-existing ${pkg}`], timeout, (result) => {
    const text = `${result.stdout}${result.stderr}`.trim();
    if (/NameNotFoundException|doesn't exist|does not exist|Unknown package|not installed for/i.test(text)) {
      return {
        success: false,
        transportLost: false,
        message:
          "Android removed this app's code when it was uninstalled, so there is nothing left to restore. Reinstall its APK to bring it back.",
      };
    }
    const success =
      result.ok &&
      !ERROR_TEXT.test(text) &&
      (/installed for user/i.test(text) || text.length === 0);
    return {
      success,
      transportLost: result.timedOut || OFFLINE_TEXT.test(text),
      message: text || (result.timedOut ? 'Timed out' : 'Restore failed'),
    };
  });
}

async function forceStop(serial, pkg) {
  return actionOutcome(await shell(serial, `am force-stop ${pkg}`, { timeout: 15000 }));
}

async function clearData(serial, pkg, { user = 0, timeout = 20000 } = {}) {
  return actionOutcome(await shell(serial, `pm clear --user ${user} ${pkg}`, { timeout }));
}

async function extractApk(serial, pkg, destinationDir) {
  const listed = await shell(serial, `pm path ${pkg}`, { timeout: 12000 });
  if (!listed.ok) return { ok: false, error: listed.stderr?.trim() || listed.errorMessage, saved: [] };

  const remotePaths = String(listed.stdout)
    .split(/\r?\n/)
    .map((line) => line.replace(/^package:/, '').trim())
    .filter(Boolean);
  if (!remotePaths.length) return { ok: false, error: 'No APK path reported', saved: [] };

  const targetDir = path.join(destinationDir, pkg);
  fs.mkdirSync(targetDir, { recursive: true });
  const saved = [];
  for (const remotePath of remotePaths) {
    const result = await adb(['pull', remotePath, targetDir], { serial, timeout: 120000 });
    if (!result.ok) return { ok: false, error: result.stderr?.trim() || result.errorMessage, saved };
    saved.push(path.join(targetDir, path.basename(remotePath)));
  }
  return { ok: true, saved };
}

async function installApks(serial, files, { user = 0, timeout = 300000 } = {}) {
  const paths = files.filter((file) => fs.existsSync(file));
  if (!paths.length) return { ok: false, error: 'No APK files were found.' };

  const flags = ['-r', '-d', '--user', String(user)];
  const args = paths.length > 1 ? ['install-multiple', ...flags, ...paths] : ['install', ...flags, paths[0]];
  const result = await adb(args, { serial, timeout, maxBuffer: MAX_CAPTURE });
  const text = `${result.stdout}${result.stderr}`.trim();
  return {
    ok: result.ok && !/Failure|Error|failed/i.test(text),
    message: text.split(/\r?\n/).filter(Boolean).slice(-4).join(' ') || result.errorMessage || 'Install finished.',
  };
}

module.exports = {
  packageNames,
  listPackageSets,
  listInventory,
  listSizes,
  packageDetails,
  uninstall,
  disable,
  enable,
  restore,
  forceStop,
  clearData,
  extractApk,
  installApks,
};
