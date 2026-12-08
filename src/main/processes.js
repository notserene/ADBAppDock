'use strict';

const { shell } = require('./adb');
const { parseProcessList, parseMeminfo } = require('./format');

const PS_FIELDS = 'ps -A -o USER,PID,PPID,VSZ,RSS,NAME';

async function list(serial) {
  const [detailed, memoryInfo] = await Promise.all([
    shell(serial, PS_FIELDS, { timeout: 12000 }),
    shell(serial, 'cat /proc/meminfo', { timeout: 6000 }),
  ]);

  let processes = detailed.ok ? parseProcessList(detailed.stdout) : [];
  if (!processes.length) {
    const plain = await shell(serial, 'ps -A', { timeout: 12000 });
    processes = plain.ok ? parseProcessList(plain.stdout) : [];
  }
  if (!processes.length) {
    return { ok: false, error: detailed.stderr?.trim() || detailed.errorMessage || 'Could not read the process list.' };
  }

  processes.sort((left, right) => right.rssKb - left.rssKb);
  return {
    ok: true,
    processes,
    memory: parseMeminfo(memoryInfo.ok ? memoryInfo.stdout : ''),
    at: Date.now(),
  };
}

/**
 * ADB may only stop another app through the package manager, so a process is
 * ended by force-stopping the package that owns it.
 */
async function end(serial, { pid, pkg } = {}) {
  if (pkg) {
    const result = await shell(serial, `am force-stop ${pkg}`, { timeout: 15000 });
    const text = `${result.stdout}${result.stderr}`.trim();
    return {
      ok: result.ok && !/error|exception/i.test(text),
      message: text || `Stopped ${pkg}.`,
    };
  }

  const target = Number(pid);
  if (!Number.isInteger(target) || target <= 1) return { ok: false, error: 'Pick a process to end.' };
  const result = await shell(serial, `kill -9 ${target}`, { timeout: 10000 });
  const text = `${result.stdout}${result.stderr}`.trim();
  return {
    ok: result.ok && !text,
    message: text || `Signal sent to PID ${target}.`,
  };
}

module.exports = { list, end };
