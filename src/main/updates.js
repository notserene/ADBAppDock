'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, net, shell } = require('electron');
const config = require('./config');

const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const RELEASES_URL = `https://api.github.com/repos/${config.releaseOwner}/${config.releaseRepo}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${config.releaseOwner}/${config.releaseRepo}/releases`;

let lastResult = null;

function cachePath() {
  return path.join(app.getPath('userData'), 'update-cache.json');
}

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(cachePath(), 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(fetched) {
  try {
    fs.writeFileSync(cachePath(), JSON.stringify({ ...fetched, checkedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch {
    // The cache only rescues rate-limited checks; enforcement does not depend on it.
  }
}

function versionParts(version) {
  return String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => Number.parseInt(part, 10))
    .map((value) => (Number.isFinite(value) ? value : 0));
}

function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] || 0) - (right[index] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

/** Turn a raw release result into the decision the app enforces. */
function evaluate(fetched, error = null) {
  const currentVersion = app.getVersion();
  const latestVersion = fetched.latestVersion || null;
  const status =
    fetched.status === 'release' && latestVersion
      ? compareVersions(latestVersion, currentVersion) > 0
        ? 'update-required'
        : 'current'
      : fetched.status;
  return {
    status,
    currentVersion,
    latestVersion,
    releaseUrl: fetched.releaseUrl || null,
    downloadUrl: fetched.downloadUrl || null,
    error,
    blocked: status === 'update-required' || status === 'offline',
  };
}

async function fetchLatest() {
  const response = await net.fetch(RELEASES_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `${config.appName}/${app.getVersion()}`,
    },
    signal: AbortSignal.timeout(12000),
  });

  if (response.status === 404) return { status: 'no-release' };
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);

  const release = await response.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const installer = assets.find((asset) => /\.(exe|msi)$/i.test(asset.name));
  return {
    status: 'release',
    latestVersion: String(release.tag_name || release.name || '').replace(/^v/i, '') || null,
    releaseUrl: release.html_url || null,
    downloadUrl: installer ? installer.browser_download_url : release.html_url || null,
  };
}

async function check() {
  try {
    const fetched = await fetchLatest();
    writeCache(fetched);
    lastResult = evaluate(fetched);
  } catch (error) {
    const cache = readCache();
    const fresh = cache && cache.checkedAt && Date.now() - Date.parse(cache.checkedAt) < CACHE_MAX_AGE_MS;
    if (fresh) {
      lastResult = evaluate(
        {
          status: cache.latestVersion ? 'release' : 'no-release',
          latestVersion: cache.latestVersion,
          releaseUrl: cache.releaseUrl,
          downloadUrl: cache.downloadUrl,
        },
        `GitHub could not be reached (${error.message}); using the last check.`,
      );
    } else {
      lastResult = evaluate({ status: 'offline' }, error.message);
    }
  }
  return lastResult;
}

function openRelease() {
  const target = lastResult?.downloadUrl || lastResult?.releaseUrl || RELEASES_PAGE;
  return shell.openExternal(target);
}

module.exports = { check, openRelease };
