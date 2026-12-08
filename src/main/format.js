'use strict';

/**
 * Pure parsing/formatting helpers for device output. Keeping them here means
 * they can be checked against real command samples without a running device.
 */

const APP_NAMES = {
  'com.whatsapp': 'WhatsApp',
  'com.whatsapp.w4b': 'WhatsApp Business',
  'com.google.android.youtube': 'YouTube',
  'com.google.android.apps.youtube.music': 'YouTube Music',
  'com.google.android.gm': 'Gmail',
  'com.google.android.apps.maps': 'Google Maps',
  'com.google.android.apps.photos': 'Google Photos',
  'com.google.android.apps.docs': 'Google Drive',
  'com.google.android.googlequicksearchbox': 'Google',
  'com.google.android.calendar': 'Calendar',
  'com.google.android.deskclock': 'Clock',
  'com.google.android.apps.messaging': 'Messages',
  'com.google.android.dialer': 'Phone',
  'com.google.android.contacts': 'Contacts',
  'com.google.android.inputmethod.latin': 'Gboard',
  'com.google.android.apps.wellbeing': 'Digital Wellbeing',
  'com.android.chrome': 'Chrome',
  'com.android.vending': 'Play Store',
  'com.android.settings': 'Settings',
  'com.android.camera': 'Camera',
  'com.android.camera2': 'Camera',
  'com.android.gallery3d': 'Gallery',
  'com.android.documentsui': 'Files',
  'com.android.deskclock': 'Clock',
  'com.android.calculator2': 'Calculator',
  'com.android.contacts': 'Contacts',
  'com.android.mms': 'Messages',
  'com.android.dialer': 'Phone',
  'com.android.launcher3': 'Launcher',
  'com.android.systemui': 'System UI',
  'com.android.bluetooth': 'Bluetooth',
  'com.android.nfc': 'NFC',
  'com.android.shell': 'Shell',
  'com.android.packageinstaller': 'Package Installer',
  'com.android.permissioncontroller': 'Permissions',
  'com.instagram.android': 'Instagram',
  'com.facebook.katana': 'Facebook',
  'com.facebook.orca': 'Messenger',
  'com.twitter.android': 'X',
  'com.zhiliaoapp.musically': 'TikTok',
  'com.snapchat.android': 'Snapchat',
  'org.telegram.messenger': 'Telegram',
  'com.spotify.music': 'Spotify',
  'com.netflix.mediaclient': 'Netflix',
  'com.reddit.frontpage': 'Reddit',
  'com.discord': 'Discord',
  'us.zoom.videomeetings': 'Zoom',
  'com.ubercab': 'Uber',
  'com.amazon.mShop.android.shopping': 'Amazon',
  'com.linkedin.android': 'LinkedIn',
  'com.paypal.android.p2pmobile': 'PayPal',
  'com.microsoft.office.outlook': 'Outlook',
  'com.microsoft.teams': 'Teams',
  'com.termux': 'Termux',
  'com.miui.securitycenter': 'Security',
  'com.miui.gallery': 'Gallery',
  'com.miui.calculator': 'Calculator',
  'com.miui.notes': 'Notes',
  'com.miui.videoplayer': 'Video',
  'com.miui.player': 'Music',
  'com.xiaomi.mipicks': 'GetApps',
  'com.huawei.appmarket': 'AppGallery',
  'com.samsung.android.messaging': 'Messages',
  'com.samsung.android.dialer': 'Phone',
  'com.samsung.android.gallery3d': 'Gallery',
  'com.sec.android.app.camera': 'Camera',
  'com.oneplus.camera': 'Camera',
};

const GENERIC = new Set([
  'com', 'org', 'net', 'io', 'me', 'co', 'app', 'apps', 'android', 'google', 'gms',
  'huawei', 'xiaomi', 'miui', 'samsung', 'sec', 'oneplus', 'oppo', 'vivo', 'realme',
  'motorola', 'lenovo', 'sony', 'sonymobile', 'lg', 'lge', 'htc', 'asus', 'nokia', 'tcl', 'zte', 'nubia',
  'coloros', 'oxygenos', 'funtouch', 'flyme', 'emui', 'magicui', 'hyperos', 'oplus', 'transsion',
  'tecno', 'infinix', 'itel', 'meizu', 'gionee',
  'amazon', 'microsoft', 'facebook', 'meta', 'tencent', 'alibaba', 'baidu', 'service',
  'services', 'provider', 'providers', 'internal', 'system', 'framework', 'core',
  'common', 'base', 'main', 'client', 'mobile', 'apk', 'pro', 'free', 'lite', 'hd',
  'global', 'inc', 'ltd', 'corp', 'group', 'the', 'and', 'for', 'example', 'sample', 'demo', 'test',
]);

const ACRONYMS = {
  ui: 'UI', gms: 'GMS', nfc: 'NFC', vpn: 'VPN', tv: 'TV', hd: 'HD', gps: 'GPS',
  sms: 'SMS', mms: 'MMS', api: 'API',
};

const SUFFIXES = [
  'center', 'centre', 'manager', 'settings', 'service', 'services', 'store', 'camera',
  'gallery', 'launcher', 'browser', 'calendar', 'contacts', 'messages', 'phone', 'clock',
  'weather', 'files', 'music', 'video', 'photos', 'security', 'cleaner', 'guard',
  'assistant', 'keyboard', 'inputmethod', 'wallpaper', 'themes', 'updater', 'installer',
  'controller', 'provider', 'widget', 'plugin', 'overlay', 'framework', 'engine',
  'server', 'client', 'ui',
];

function splitSuffix(segment) {
  const lower = segment.toLowerCase();
  if (lower !== segment) return segment;
  for (const suffix of SUFFIXES) {
    if (lower.length > suffix.length + 2 && lower.endsWith(suffix)) {
      return `${lower.slice(0, -suffix.length)} ${suffix}`;
    }
  }
  return segment;
}

function words(segment) {
  return String(segment)
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * ADB cannot read a localized app label without a bridge app or APK parsing,
 * so this derives a readable name from the package id. Known apps are mapped
 * explicitly; everything else falls back to the most specific id segment.
 */
function friendlyName(id) {
  const key = String(id || '').trim();
  if (APP_NAMES[key]) return APP_NAMES[key];
  const segments = key.toLowerCase().split('.').filter(Boolean);
  if (!segments.length) return key;
  const meaningful = segments.filter((segment) => !GENERIC.has(segment));
  // The longest segment is usually the product name (spotify, aurora, files).
  const source = meaningful.sort((a, b) => b.length - a.length)[0] || segments[segments.length - 1];
  const parts = words(splitSuffix(source)).map((word) => ACRONYMS[word] || word[0].toUpperCase() + word.slice(1));
  return parts.join(' ') || key;
}

const DISK_SECTIONS = ['Package Names', 'App Sizes', 'App Data Sizes', 'Cache Sizes'];

function readSection(text, label) {
  const marker = `${label}:`;
  const start = text.indexOf(marker);
  if (start === -1) return [];
  let end = text.length;
  for (const other of DISK_SECTIONS) {
    if (other === label) continue;
    const index = text.indexOf(`${other}:`, start + marker.length);
    if (index !== -1 && index < end) end = index;
  }
  return text
    .slice(start + marker.length, end)
    .replace(/[[\]"']/g, ' ')
    .split(/[\s,]+/)
    .filter(Boolean);
}

/**
 * `dumpsys diskstats` prints four parallel JSON arrays (Android 8+) with sizes
 * in bytes. Some builds print the same values space-separated; both work here.
 */
function parseDiskStats(text) {
  const names = readSection(text, 'Package Names');
  if (!names.length) return {};
  const apk = readSection(text, 'App Sizes').map(Number);
  const data = readSection(text, 'App Data Sizes').map(Number);
  const cache = readSection(text, 'Cache Sizes').map(Number);
  const sizes = {};
  names.forEach((id, index) => {
    if (!/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/.test(id)) return;
    sizes[id] = {
      apk: Number.isFinite(apk[index]) ? apk[index] : 0,
      data: Number.isFinite(data[index]) ? data[index] : 0,
      cache: Number.isFinite(cache[index]) ? cache[index] : 0,
    };
  });
  return sizes;
}

function parseProcessList(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  // Android's toybox ps prints a header row; column order is not guaranteed.
  const header = lines[0].split(/\s+/);
  if (!header.includes('PID')) return [];

  const index = (name) => header.indexOf(name);
  const processes = [];
  for (const line of lines.slice(1)) {
    const fields = line.split(/\s+/);
    const pid = Number(fields[index('PID')]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const nameIndex = index('NAME');
    processes.push({
      user: fields[index('USER')] || '',
      pid,
      ppid: Number(fields[index('PPID')]) || 0,
      vszKb: Number(fields[index('VSZ')]) || 0,
      rssKb: Number(fields[index('RSS')]) || 0,
      name: nameIndex === -1 ? fields[fields.length - 1] : fields.slice(nameIndex).join(' '),
    });
  }
  return processes;
}

function parseMeminfo(stdout) {
  const text = String(stdout || '');
  const read = (key) => {
    const match = text.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'));
    return match ? Number(match[1]) : null;
  };
  const totalKb = read('MemTotal');
  const availableKb = read('MemAvailable') ?? read('MemFree');
  return { totalKb, availableKb };
}

module.exports = { friendlyName, parseDiskStats, parseProcessList, parseMeminfo };
