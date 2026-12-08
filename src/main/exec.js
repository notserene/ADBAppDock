'use strict';

const { execFile } = require('node:child_process');

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_MAX_BUFFER = 48 * 1024 * 1024;

/**
 * Run a program and always resolve: callers decide how to treat a failure.
 * A timeout is surfaced separately because a bootlooping phone answers ADB
 * for a moment and then drops the connection mid-command.
 */
function run(file, args, options = {}) {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    execFile(
      file,
      args,
      {
        timeout,
        maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
        env: options.env ? { ...process.env, ...options.env } : process.env,
      },
      (error, stdout, stderr) => {
        const signal = error && error.signal ? String(error.signal) : null;
        const timedOut = Boolean(error) && (signal === 'SIGTERM' || signal === 'SIGKILL' || error.killed === true);
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({
          ok: !error,
          code,
          stdout: stdout || '',
          stderr: stderr || '',
          timedOut,
          elapsedMs: Date.now() - startedAt,
          errorMessage: error ? error.message : null,
          spawnFailed: Boolean(error && (error.code === 'ENOENT' || error.code === 'EACCES')),
        });
      },
    );
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { run, sleep };
