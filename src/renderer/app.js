'use strict';

/* global window, document */

const api = window.dock;

const state = {
  app: null,
  adb: null,
  update: null,
  devices: [],
  selectedSerial: null,
  device: null,
  inventory: null,
  filter: 'all',
  query: '',
  sort: 'name',
  selection: new Set(),
  details: null,
  detailsError: null,
  view: 'overview',
  rescue: null,
  rescueOptions: { baselineOnly: false, autoEnable: true },
  baselines: [],
  presets: [],
  presetSelected: '',
  sizes: {},
  sizesSource: null,
  sizesLoading: false,
  processes: null,
  processesError: null,
  procQuery: '',
  busy: false,
  confirm: null,
  console: [],
  wifiHost: '',
  wifiPort: '5555',
  settings: {},
};

const $ = (selector, root = document) => root.querySelector(selector);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);

function time(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toast(message, kind = 'info', ttl = 4200) {
  const host = $('#toasts');
  if (!host) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity .2s';
    setTimeout(() => node.remove(), 220);
  }, ttl);
}

async function guard(task) {
  try {
    await task();
  } catch (error) {
    toast(error.message || String(error), 'bad');
  }
}

const PHASES = {
  idle: 'Idle',
  waiting: 'Waiting for an ADB window',
  connected: 'Device answered',
  scanning: 'Reading package lists',
  restoring: 'Restoring packages',
  booted: 'System booted',
  stopped: 'Stopped',
  error: 'Error',
};

/* ------------------------------------------------------------------ shell */

function render() {
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.classList.toggle('is-active', item.dataset.view === state.view);
  });
  $('#brand-version').textContent = state.app ? `v${state.app.version}` : 'v—';
  renderAdbPill();
  const view = $('#view');
  switch (state.view) {
    case 'apps':
      view.innerHTML = appsView();
      renderAppsTable();
      renderAppsBulk();
      renderDetails();
      break;
    case 'processes':
      view.innerHTML = processesView();
      renderProcessTable();
      break;
    case 'rescue':
      view.innerHTML = rescueView();
      renderRescueSession();
      loadBaselines();
      break;
    case 'console':
      view.innerHTML = consoleView();
      renderConsoleOutput();
      break;
    case 'settings':
      view.innerHTML = settingsView();
      break;
    case 'about':
      view.innerHTML = aboutView();
      break;
    default:
      view.innerHTML = overviewView();
  }
}

function renderAdbPill() {
  const adb = state.adb || {};
  const dot = $('#adb-dot');
  const label = $('#adb-label');
  if (!dot || !label) return;
  dot.className = 'dot';
  if (!adb.available) {
    dot.classList.add('is-bad');
    label.textContent = 'ADB not found';
    return;
  }
  const connected = state.devices.filter((device) => device.state === 'device');
  if (connected.length) {
    dot.classList.add('is-ok');
    label.textContent = `ADB ready · ${connected.length} device${connected.length > 1 ? 's' : ''}`;
  } else {
    dot.classList.add('is-warn');
    label.textContent = 'ADB ready · no device';
  }
}

/* --------------------------------------------------------------- overview */

function adbSetupCard() {
  return `
    <div class="card" style="border-color: rgba(255,96,114,.35)">
      <h2>ADB is missing</h2>
      <p>ADBAppDock drives your phone through Google's ADB client. Point it at an existing
      <span class="mono">adb.exe</span> (from Android platform-tools) or place a
      <span class="mono">platform-tools</span> folder next to the app.</p>
      <div class="row">
        <button class="btn primary" data-action="adb-choose">Select adb.exe</button>
        <button class="btn ghost" data-action="adb-redetect">Detect again</button>
      </div>
    </div>`;
}

function noDeviceCard() {
  return `
    <div class="card">
      <div class="empty" style="padding: 26px 10px 18px">
        <strong>No device detected</strong>
        Connect the phone with a data-capable USB cable and enable USB debugging.
      </div>
      <div class="grid cols-3">
        <div class="fact"><span>Step 1</span><b>Settings → About phone → tap Build number 7×</b></div>
        <div class="fact"><span>Step 2</span><b>Developer options → USB debugging on</b></div>
        <div class="fact"><span>Step 3</span><b>Accept the RSA prompt on the phone</b></div>
      </div>
      <div class="row" style="margin-top:16px">
        <button class="btn primary" data-action="refresh">Scan for device</button>
        <button class="btn ghost" data-action="adb-kill">Restart ADB server</button>
      </div>
    </div>`;
}

function deviceCard() {
  const device = state.device;
  const serial = state.selectedSerial;
  const connected = state.devices.find((entry) => entry.serial === serial);
  const isDevice = connected && connected.state === 'device';
  const pill = !connected
    ? '<span class="pill bad">Not connected</span>'
    : isDevice
      ? '<span class="pill ok">● Connected</span>'
      : `<span class="pill warn">${esc(connected.stateLabel)}</span>`;

  const stats = state.inventory
    ? `
    <div class="grid cols-3" style="margin-top:18px">
      <div class="stat"><b>${state.inventory.counts.installed}</b><span>Installed packages</span></div>
      <div class="stat"><b>${state.inventory.counts.uninstalled}</b><span>Uninstalled packages</span></div>
      <div class="stat"><b>${state.inventory.counts.disabled}</b><span>Disabled packages</span></div>
    </div>`
    : '';

  const facts = device
    ? `
    <div class="facts" style="margin-top:18px">
      <div class="fact"><span>Model</span><b>${esc(device.model || 'Unknown')}</b></div>
      <div class="fact"><span>Manufacturer</span><b>${esc(device.manufacturer || 'Unknown')}</b></div>
      <div class="fact"><span>Android</span><b>${esc(device.androidVersion || '—')} (API ${esc(device.sdk || '—')})</b></div>
      <div class="fact"><span>Serial</span><b>${esc(serial || '—')}</b></div>
      <div class="fact"><span>Boot state</span><b>${device.bootCompleted ? 'Boot completed' : 'Booting'}</b></div>
      <div class="fact"><span>Transport</span><b>${connected && connected.usb ? 'USB' : 'Network'}</b></div>
    </div>`
    : '';

  return `
    <div class="card">
      <div class="device-hero">
        <div class="device-name">
          <div class="device-avatar">▣</div>
          <div>
            <h2>${esc(device?.name || connected?.model || 'Android device')}</h2>
            <small>${esc(serial || 'no transport selected')}</small>
          </div>
        </div>
        <div class="row">
          ${pill}
          <button class="btn" data-action="refresh">Refresh</button>
          <button class="btn ghost" data-action="adb-kill">Restart ADB</button>
        </div>
      </div>
      ${facts}
      ${stats}
    </div>`;
}

function wifiCard() {
  return `
    <div class="card">
      <h3>Connect over Wi-Fi</h3>
      <p>Run <span class="mono">adb tcpip 5555</span> once while the phone is on USB, then use the phone's IP.</p>
      <div class="row">
        <input type="text" id="wifi-host" placeholder="192.168.1.42" value="${esc(state.wifiHost)}" style="flex:1 1 150px" />
        <input type="text" id="wifi-port" placeholder="5555" value="${esc(state.wifiPort)}" style="width:82px" />
        <button class="btn" data-action="wifi-connect">Connect</button>
      </div>
    </div>`;
}

function rebootCard() {
  return `
    <div class="card">
      <h3>Reboot</h3>
      <p>Request a restart without touching the recovery or bootloader unless you need them.</p>
      <div class="row">
        <button class="btn" data-action="reboot" data-mode="system">System</button>
        <button class="btn" data-action="reboot" data-mode="recovery">Recovery</button>
        <button class="btn" data-action="reboot" data-mode="bootloader">Bootloader</button>
        <button class="btn ghost" data-action="reboot" data-mode="poweroff">Power off</button>
      </div>
    </div>`;
}

function overviewView() {
  const adbMissing = state.adb && !state.adb.available;
  const restorable = state.inventory?.counts?.restorable || 0;
  const rescueHint = restorable > 0
    ? `<div class="card" style="border-color: rgba(255,181,71,.32); background: rgba(255,181,71,.06)">
        <h2>${restorable} restorable package(s) found</h2>
        <p>Android still has code for these uninstalled packages. If the phone is bootlooping, the rescue loop can
        bring them back on the next boot window.</p>
        <button class="btn primary" data-action="nav" data-view="rescue">Open bootloop rescue</button>
      </div>`
    : '';

  return `
    <div class="page-head">
      <div>
        <h1>Overview</h1>
        <p>Manage the applications on a connected Android device, and recover a soft bricked phone
        before it needs a factory reset.</p>
      </div>
      <button class="btn primary" data-action="refresh">${state.busy ? 'Scanning…' : 'Scan device'}</button>
    </div>
    <div class="stack">
      ${adbMissing ? adbSetupCard() : ''}
      ${state.devices.length ? deviceCard() : noDeviceCard()}
      ${!adbMissing && state.devices.length > 1 ? deviceListCard() : ''}
      ${rescueHint}
      ${adbMissing ? '' : `<div class="grid cols-2">${wifiCard()}${rebootCard()}</div>`}
    </div>`;
}

function deviceListCard() {
  const rows = state.devices
    .map(
      (device) => `
      <tr>
        <td class="mono">${esc(device.serial)}</td>
        <td>${esc(device.stateLabel)}</td>
        <td>${esc(device.model || '—')}</td>
        <td style="text-align:right">
          <button class="btn sm ${device.serial === state.selectedSerial ? 'primary' : ''}" data-action="select-device" data-serial="${esc(device.serial)}">Use</button>
        </td>
      </tr>`,
    )
    .join('');
  return `
    <div class="card">
      <h3>Detected transports</h3>
      <table class="table">
        <thead><tr><th>Serial</th><th>State</th><th>Model</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

/* ------------------------------------------------------------------- apps */

function packageSize(id) {
  const entry = state.sizes[id];
  if (!entry) return null;
  return { ...entry, total: entry.apk + entry.data + entry.cache };
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function filteredPackages() {
  const all = state.inventory?.packages || [];
  const query = state.query.trim().toLowerCase();
  let list = all;
  if (query) {
    list = list.filter((pkg) => pkg.id.toLowerCase().includes(query) || String(pkg.label || '').toLowerCase().includes(query));
  }
  switch (state.filter) {
    case 'user':
      list = list.filter((pkg) => pkg.installed && pkg.system === false);
      break;
    case 'system':
      list = list.filter((pkg) => pkg.system === true);
      break;
    case 'disabled':
      list = list.filter((pkg) => pkg.disabled);
      break;
    case 'uninstalled':
      list = list.filter((pkg) => pkg.uninstalled);
      break;
    default:
      break;
  }
  const sorted = [...list];
  const byId = (a, b) => a.id.localeCompare(b.id);
  const nameOf = (pkg) => String(pkg.label || pkg.id).toLowerCase();
  const sizeOf = (pkg) => packageSize(pkg.id)?.total ?? -1;
  if (state.sort === 'name-desc') sorted.sort((a, b) => nameOf(b).localeCompare(nameOf(a)) || byId(a, b));
  else if (state.sort === 'state') sorted.sort((a, b) => Number(a.installed) - Number(b.installed) || byId(a, b));
  else if (state.sort === 'size-desc') sorted.sort((a, b) => sizeOf(b) - sizeOf(a) || byId(a, b));
  else if (state.sort === 'size-asc') {
    sorted.sort((a, b) => {
      const left = sizeOf(a);
      const right = sizeOf(b);
      if (left < 0 && right < 0) return byId(a, b);
      if (left < 0) return 1;
      if (right < 0) return -1;
      return left - right || byId(a, b);
    });
  } else sorted.sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || byId(a, b));
  return sorted;
}

function appsView() {
  const counts = state.inventory?.counts;
  const filterChip = (key, label) =>
    `<button class="chip ${state.filter === key ? 'is-active' : ''}" data-action="filter" data-filter="${key}">${label}</button>`;
  return `
    <div class="page-head">
      <div>
        <h1>Apps</h1>
        <p>${counts ? `${counts.installed} installed · ${counts.uninstalled} uninstalled · ${counts.disabled} disabled` : 'Connect a device to list its applications.'}</p>
      </div>
      <div class="row">
        <button class="btn" data-action="refresh">Refresh</button>
        <button class="btn primary" data-action="install-apk" ${state.selectedSerial ? '' : 'disabled'}>Install APK</button>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="app-search" placeholder="Search app name or package…" value="${esc(state.query)}" />
      <div class="chips" id="app-filters">
        ${filterChip('all', 'All')}
        ${filterChip('user', 'User')}
        ${filterChip('system', 'System')}
        ${filterChip('disabled', 'Disabled')}
        ${filterChip('uninstalled', 'Uninstalled')}
      </div>
      <select id="app-sort">
        <option value="name" ${state.sort === 'name' ? 'selected' : ''}>Name A→Z</option>
        <option value="name-desc" ${state.sort === 'name-desc' ? 'selected' : ''}>Name Z→A</option>
        <option value="state" ${state.sort === 'state' ? 'selected' : ''}>Uninstalled first</option>
        <option value="size-desc" ${state.sort === 'size-desc' ? 'selected' : ''}>Size: largest first</option>
        <option value="size-asc" ${state.sort === 'size-asc' ? 'selected' : ''}>Size: smallest first</option>
      </select>
    </div>
    <div class="toolbar preset-bar">
      <select id="preset-select" aria-label="Saved package selections">${presetOptions()}</select>
      <button class="btn sm" data-action="preset-load" ${state.presets.length ? '' : 'disabled'}>Load</button>
      <input type="text" id="preset-name" placeholder="Preset name" maxlength="60" />
      <button class="btn sm primary" data-action="preset-save" ${state.inventory ? '' : 'disabled'}>Save selection</button>
      <button class="btn sm ghost" data-action="preset-delete" ${state.presets.length ? '' : 'disabled'}>Delete</button>
      <span class="hint">Saves the current selection so you can select it again for a bulk disable or uninstall.</span>
    </div>
    <div class="split">
      <div>
        <div class="table-wrap"><div id="app-table"></div></div>
        <div id="bulk-bar"></div>
      </div>
      <aside class="details"><div id="app-details"></div></aside>
    </div>`;
}

function restoreAvailabilityNote(pkg) {
  if (!pkg || !pkg.uninstalled) return null;
  if (pkg.restorable) {
    return 'Android still has this package on the device, so Restore can bring it back for this user.';
  }
  if (pkg.restoreUnknown) {
    return "Could not verify whether Android still has this app's code (the check timed out). Restore may fail; if it does, reinstall the APK.";
  }
  return "Android removed this app's code when it was uninstalled. Restore cannot work; reinstall its APK instead.";
}

function stateTag(pkg) {
  if (pkg.uninstalled) {
    if (pkg.restorable) {
      return '<span class="tag bad" title="Code is still on the device, so Android can restore it">uninstalled</span>';
    }
    if (pkg.restoreUnknown) {
      return '<span class="tag bad" title="Restore availability could not be checked; Restore may fail">unverified</span>';
    }
    return '<span class="tag bad" title="Android removed the app\'s code; reinstall its APK to bring it back">removed</span>';
  }
  if (pkg.disabled) return '<span class="tag warn">disabled</span>';
  return '<span class="tag ok">installed</span>';
}

function renderAppsTable() {
  const host = $('#app-table');
  if (!host) return;
  if (!state.selectedSerial) {
    host.innerHTML = '<div class="empty"><strong>No device selected</strong>Connect a phone and scan it first.</div>';
    return;
  }
  if (!state.inventory) {
    host.innerHTML = '<div class="empty"><strong>Reading packages…</strong>This can take a few seconds.</div>';
    return;
  }
  const list = filteredPackages();
  const allVisibleSelected = list.length > 0 && list.every((pkg) => state.selection.has(pkg.id));
  const rows = list.slice(0, 1200)
    .map(
      (pkg) => `
      <tr class="${state.selection.has(pkg.id) ? 'is-selected' : ''}" data-action="app-details" data-pkg="${esc(pkg.id)}">
        <td class="w-cell"><input type="checkbox" data-action="toggle-one" data-pkg="${esc(pkg.id)}" ${state.selection.has(pkg.id) ? 'checked' : ''} /></td>
        <td>${pkg.label && pkg.label !== pkg.id ? `<span class="app-name">${esc(pkg.label)}</span><span class="pkg-id">${esc(pkg.id)}</span>` : `<span class="mono">${esc(pkg.id)}</span>`}</td>
        <td><span class="tag ${pkg.system ? 'system' : 'user'}">${pkg.system ? 'system' : 'user'}</span></td>
        <td>${stateTag(pkg)}</td>
        <td class="size-cell">${sizeCell(pkg)}</td>
        <td class="mono" style="color:#66748c">${esc(pkg.path ? pkg.path.split('/').slice(-1)[0] : '—')}</td>
      </tr>`,
    )
    .join('');

  host.innerHTML = `
    <table class="table">
      <thead>
        <tr>
          <th class="w-cell"><input type="checkbox" data-action="toggle-all" ${allVisibleSelected ? 'checked' : ''} /></th>
          <th>App / package</th>
          <th style="width:96px">Scope</th>
          <th style="width:112px">State</th>
          <th style="width:86px">Size</th>
          <th style="width:150px">APK</th>
        </tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="6"><div class="empty"><strong>Nothing matches</strong>Try another filter or search.</div></td></tr>'}
      </tbody>
    </table>
    <div class="empty" style="padding:10px; font-size:11.5px">${list.length} package(s) shown${list.length > 1200 ? ' · first 1200 rendered' : ''}</div>`;
}

function selectionSummary() {
  const packages = state.inventory?.packages?.filter((pkg) => state.selection.has(pkg.id)) || [];
  return {
    packages,
    installed: packages.filter((pkg) => pkg.installed),
    uninstalled: packages.filter((pkg) => pkg.uninstalled),
    restorable: packages.filter((pkg) => pkg.restorable),
    restoreUnknown: packages.filter((pkg) => pkg.restoreUnknown),
    disabled: packages.filter((pkg) => pkg.disabled),
  };
}

function renderAppsBulk() {
  const host = $('#bulk-bar');
  if (!host) return;
  const summary = selectionSummary();
  if (!summary.packages.length) {
    host.innerHTML = '';
    host.className = 'bulk-bar hidden';
    return;
  }
  host.className = 'bulk-bar';

  if (state.confirm && state.confirm.action) {
    host.innerHTML = `
      <span><b>${esc(state.confirm.label)}</b> — ${state.confirm.packages.length} package(s)?</span>
      <div class="row" style="margin-left:auto">
        <button class="btn danger" data-action="confirm-yes">Yes, continue</button>
        <button class="btn ghost" data-action="confirm-no">Cancel</button>
      </div>`;
    return;
  }

  host.innerHTML = `
    <span><b>${summary.packages.length}</b> selected</span>
    <div class="row" style="margin-left:auto">
      ${summary.installed.length ? '<button class="btn sm" data-action="bulk" data-bulk="uninstall">Uninstall</button>' : ''}
      ${summary.installed.length ? '<button class="btn sm" data-action="bulk" data-bulk="disable">Disable</button>' : ''}
      ${summary.disabled.length ? '<button class="btn sm ok" data-action="bulk" data-bulk="enable">Enable</button>' : ''}
      ${summary.restorable.length || summary.restoreUnknown.length ? '<button class="btn sm ok" data-action="bulk" data-bulk="restore" title="Reinstall packages Android still has code for">Restore</button>' : ''}
      ${summary.uninstalled.length && !summary.restorable.length && !summary.restoreUnknown.length ? '<span class="hint" style="max-width:300px">Code for these apps was removed; reinstall their APK to bring them back.</span>' : ''}
      ${summary.restoreUnknown.length ? '<span class="hint" style="max-width:300px">Restore availability could not be checked for some apps; Restore will report if their code is gone.</span>' : ''}
      ${summary.installed.length ? '<button class="btn sm" data-action="bulk" data-bulk="forceStop">Force stop</button>' : ''}
      ${summary.installed.length ? '<button class="btn sm" data-action="bulk" data-bulk="clearData">Clear data</button>' : ''}
      ${summary.installed.length ? '<button class="btn sm" data-action="bulk" data-bulk="extract">Extract APK</button>' : ''}
      <button class="btn sm ghost" data-action="clear-selection">Clear</button>
    </div>`;
}

function presetOptions() {
  const options = ['<option value="">Saved selections…</option>'];
  for (const preset of state.presets) {
    options.push(
      `<option value="${esc(preset.name)}" ${preset.name === state.presetSelected ? 'selected' : ''}>${esc(preset.name)} · ${preset.packages.length}</option>`,
    );
  }
  return options.join('');
}

function renderPresetOptions() {
  const select = $('#preset-select');
  if (select) select.innerHTML = presetOptions();
  const hasPresets = state.presets.length > 0;
  const load = $('[data-action="preset-load"]');
  const remove = $('[data-action="preset-delete"]');
  if (load) load.disabled = !hasPresets;
  if (remove) remove.disabled = !hasPresets;
}

async function loadPresets() {
  const res = await api.presets.list();
  if (!res.ok) return;
  state.presets = res.presets || [];
  renderPresetOptions();
}

function loadPreset() {
  const select = $('#preset-select');
  const name = select ? select.value : state.presetSelected;
  const preset = state.presets.find((entry) => entry.name === name);
  if (!preset) {
    toast('Pick a saved selection first.', 'warn');
    return;
  }
  if (!state.inventory) {
    toast('Scan a device before loading a preset.', 'warn');
    return;
  }
  const known = new Set(state.inventory.packages.map((pkg) => pkg.id));
  const selected = preset.packages.filter((id) => known.has(id));
  const missing = preset.packages.length - selected.length;
  state.presetSelected = preset.name;
  state.selection = new Set(selected);
  state.confirm = null;
  renderAppsTable();
  renderAppsBulk();
  toast(
    `Loaded "${preset.name}": ${selected.length} package(s) selected${missing ? `, ${missing} not on this device` : ''}.`,
    selected.length ? 'ok' : 'warn',
  );
}

async function savePreset() {
  const input = $('#preset-name');
  const name = input ? input.value : '';
  const ids = selectionSummary().packages.map((pkg) => pkg.id);
  if (!ids.length) {
    toast('Select the packages to save first.', 'warn');
    return;
  }
  if (!name.trim()) {
    toast('Name the preset, then save it.', 'warn');
    input?.focus();
    return;
  }
  const res = await api.presets.save({ name, packages: ids, serial: state.selectedSerial });
  if (!res.ok) {
    toast(res.error || 'Could not save the preset.', 'bad');
    return;
  }
  state.presets = res.presets || [];
  state.presetSelected = res.preset.name;
  if (input) input.value = '';
  renderPresetOptions();
  toast(`${res.replaced ? 'Updated' : 'Saved'} "${res.preset.name}" with ${ids.length} package(s).`, 'ok');
}

async function deletePreset() {
  const select = $('#preset-select');
  const name = (select ? select.value : state.presetSelected) || state.presetSelected;
  if (!name) {
    toast('Pick a preset to delete.', 'warn');
    return;
  }
  const res = await api.presets.delete(name);
  if (!res.ok) {
    toast(res.error || 'Could not delete the preset.', 'bad');
    return;
  }
  state.presets = res.presets || [];
  if (state.presetSelected === name) state.presetSelected = '';
  renderPresetOptions();
  toast(`Deleted preset "${name}".`, 'ok');
}

function sizeCell(pkg) {
  const size = packageSize(pkg.id);
  if (!size) return state.sizesLoading ? '…' : '—';
  const title = `APK ${formatBytes(size.apk)} · Data ${formatBytes(size.data)} · Cache ${formatBytes(size.cache)}`;
  return `<span title="${esc(title)}">${esc(formatBytes(size.total))}</span>`;
}

/* -------------------------------------------------------------- processes */

function processSummary() {
  const memory = state.processes?.memory || null;
  const usedKb =
    memory && Number.isFinite(memory.totalKb) && Number.isFinite(memory.availableKb)
      ? memory.totalKb - memory.availableKb
      : null;
  if (!state.selectedSerial) return 'Connect a device to inspect its processes.';
  if (usedKb !== null) {
    const count = state.processes?.processes?.length || 0;
    return `${formatBytes(usedKb * 1024)} of ${formatBytes(memory.totalKb * 1024)} RAM in use · ${count} processes`;
  }
  return state.processesError || 'Read the device process list to see memory use.';
}

function processesView() {
  return `
    <div class="page-head">
      <div>
        <h1>Processes</h1>
        <p id="proc-summary">${esc(processSummary())}</p>
      </div>
      <div class="row">
        <button class="btn" data-action="proc-refresh" ${state.selectedSerial ? '' : 'disabled'}>Refresh</button>
      </div>
    </div>
    <div class="toolbar">
      <input type="search" id="proc-search" placeholder="Search process or package…" value="${esc(state.procQuery)}" />
    </div>
    <div class="table-wrap"><div id="proc-table"></div></div>
    <p class="fineprint" style="margin-top:10px">Ending a process force-stops its application, exactly like Android's own Force stop.</p>`;
}

function processPackage(name) {
  const base = String(name || '').split(':')[0];
  return state.inventory?.packages?.find((pkg) => pkg.installed && pkg.id === base) || null;
}

function renderProcessTable() {
  const host = $('#proc-table');
  if (!host) return;
  if (!state.selectedSerial) {
    host.innerHTML = '<div class="empty"><strong>No device selected</strong>Connect a phone and scan it first.</div>';
    return;
  }
  if (!state.processes) {
    host.innerHTML = `<div class="empty"><strong>${state.processesError ? 'Could not read processes' : 'Reading processes…'}</strong>${esc(state.processesError || '')}</div>`;
    return;
  }
  const query = state.procQuery.trim().toLowerCase();
  const rows = state.processes.processes
    .map((proc) => ({ ...proc, pkg: processPackage(proc.name) }))
    .filter(
      (proc) =>
        !query ||
        proc.name.toLowerCase().includes(query) ||
        (proc.pkg && proc.pkg.id.toLowerCase().includes(query)),
    )
    .slice(0, 400)
    .map(
      (proc) => `
      <tr>
        <td class="mono">${proc.pid}</td>
        <td>${proc.pkg ? `<span class="app-name">${esc(proc.pkg.label || proc.pkg.id)}</span><span class="pkg-id">${esc(proc.name)}</span>` : `<span class="mono">${esc(proc.name)}</span>`}</td>
        <td class="size-cell">${formatBytes(proc.rssKb * 1024)}</td>
        <td>${proc.pkg ? `<button class="btn sm ghost" data-action="proc-end" data-pid="${proc.pid}" data-pkg="${esc(proc.pkg.id)}">End</button>` : ''}</td>
      </tr>`,
    )
    .join('');
  host.innerHTML = `
    <table class="table">
      <thead>
        <tr><th style="width:84px">PID</th><th>Process</th><th style="width:110px">Memory</th><th style="width:84px"></th></tr>
      </thead>
      <tbody>
        ${rows || '<tr><td colspan="4"><div class="empty"><strong>Nothing matches</strong>Try another search.</div></td></tr>'}
      </tbody>
    </table>`;
  const summary = $('#proc-summary');
  if (summary) summary.textContent = processSummary();
}

async function loadProcesses() {
  if (!state.selectedSerial) {
    state.processes = null;
    state.processesError = null;
    renderProcessTable();
    return;
  }
  state.processes = null;
  state.processesError = null;
  renderProcessTable();
  const res = await api.processes.list(state.selectedSerial);
  state.processes = res.ok ? res : null;
  state.processesError = res.ok ? null : res.error || 'Could not read the process list.';
  renderProcessTable();
}

async function loadSizes(serial) {
  state.sizes = {};
  state.sizesLoading = true;
  const res = await api.packages.sizes(serial);
  if (serial !== state.selectedSerial) return;
  state.sizesLoading = false;
  if (res.ok) {
    state.sizes = res.sizes || {};
    state.sizesSource = res.source || null;
  }
  if (state.view === 'apps') {
    renderAppsTable();
    renderDetails();
  }
}

function renderDetails() {
  const host = $('#app-details');
  if (!host) return;
  if (!state.details && !state.detailsError) {
    host.innerHTML = `
      <div class="card">
        <h3>Details</h3>
        <p>Select a package to see its version, install path, UID and granted permissions.</p>
      </div>`;
    return;
  }
  if (state.detailsError) {
    const pkg = state.inventory?.packages?.find((entry) => entry.id === state.detailsPackage);
    const note = restoreAvailabilityNote(pkg);
    host.innerHTML = `<div class="card"><h3>Details</h3><p>${esc(state.detailsError)}</p>${note ? `<p class="fineprint" style="margin-top:10px">${esc(note)}</p>` : ''}</div>`;
    return;
  }
  const details = state.details;
  const size = packageSize(details.id);
  const inventoryPkg = state.inventory?.packages?.find((pkg) => pkg.id === details.id);
  const inventoryUid = inventoryPkg?.uid;
  const restoreNote = restoreAvailabilityNote(inventoryPkg);
  host.innerHTML = `
    <div class="card">
      <div class="spread">
        <h3 style="margin:0">Details</h3>
        <button class="btn sm ghost" data-action="close-details">Close</button>
      </div>
      <h2 class="mono" style="font-size:13px; margin-top:12px; word-break:break-all">${esc(details.id)}</h2>
      <div class="details-list">
        <div><span>Version</span><b>${esc(details.versionName || '—')}${details.versionCode ? ` (${esc(details.versionCode)})` : ''}</b></div>
        <div><span>Scope</span><b>${details.isSystem ? 'system' : 'user'}</b></div>
        <div><span>User state</span><b>${esc(details.user ? `${details.user.installed ? 'installed' : 'not installed'} · ${details.user.enabledLabel}` : '—')}</b></div>
        <div><span>UID</span><b>${esc(details.uid || inventoryUid || '—')}</b></div>
        <div><span>Installer</span><b>${esc(details.installer || '—')}</b></div>
        <div><span>Updated</span><b>${esc(details.lastUpdateTime || '—')}</b></div>
        <div><span>APK path</span><b>${esc(details.codePath || '—')}</b></div>
        ${size ? `<div><span>APK size</span><b>${formatBytes(size.apk)}</b></div>` : ''}
        ${size ? `<div><span>App data</span><b>${formatBytes(size.data)}</b></div>` : ''}
        ${size ? `<div><span>Cache</span><b>${formatBytes(size.cache)}</b></div>` : ''}
      </div>
      ${restoreNote ? `<p class="fineprint" style="margin-top:10px">${esc(restoreNote)}</p>` : ''}
      <h3 style="margin-top:14px">Granted permissions (${details.grantedPermissions.length})</h3>
      <div class="perm-list">${details.grantedPermissions.map(esc).join('<br>') || 'None reported'}</div>
      <div class="row" style="margin-top:14px">
        <button class="btn sm" data-action="single-action" data-pkg="${esc(details.id)}" data-single="forceStop">Force stop</button>
        <button class="btn sm" data-action="single-action" data-pkg="${esc(details.id)}" data-single="clearData">Clear data</button>
        <button class="btn sm" data-action="single-action" data-pkg="${esc(details.id)}" data-single="extract">Extract</button>
      </div>
    </div>`;
}

/* ----------------------------------------------------------------- rescue */

function rescueView() {
  const session = state.rescue || {};
  const running = Boolean(session.running);
  return `
    <div class="page-head">
      <div>
        <h1>Bootloop rescue</h1>
        <p>A phone that soft bricked still keeps the packages you removed. This loop waits for each
        brief ADB window and restores them before Android finishes booting.</p>
      </div>
      <div class="row">
        <button class="btn primary lg" id="rescue-start" data-action="rescue-start" ${running ? 'disabled' : ''}>Start rescue loop</button>
        <button class="btn lg danger" id="rescue-stop" data-action="rescue-stop" ${running ? '' : 'disabled'}>Stop</button>
      </div>
    </div>
    <div class="stack">
      <div class="warn-box">
        Keep the phone on the bootloop — do not boot into fastboot, recovery or BROM. Every restart is
        another chance for ADB to answer. Leave the cable connected and do not unplug the phone while the
        loop is running.
      </div>

      <div class="grid" style="grid-template-columns: minmax(0,1.15fr) minmax(0,0.85fr)">
        <div class="card">
          <h3>How the recovery works</h3>
          <ol class="steps">
            <li><b>Start the loop before the phone restarts.</b> ADBAppDock polls for the transport twice a second.</li>
            <li><b>The moment ADB answers</b> it reads <span class="mono">pm list packages</span> and <span class="mono">cmd list packages -u</span>, then diffs them.</li>
            <li><b>Every package that is retained but not installed</b> is restored with
              <span class="mono">cmd package install-existing</span>, one at a time, before the phone drops the connection.</li>
            <li><b>Progress survives the restart.</b> Confirmed restores are journaled, so the next window continues where the last one stopped.</li>
            <li><b>When the system reports <span class="mono">sys.boot_completed=1</span></b> the rescue stops on its own.</li>
          </ol>
          <div class="row" style="margin-top:16px">
            <label class="check"><input type="checkbox" id="rescue-baseline-only" ${state.rescueOptions.baselineOnly ? 'checked' : ''} /> Restore only packages from my saved baseline</label>
          </div>
          <label class="check"><input type="checkbox" id="rescue-auto-enable" ${state.rescueOptions.autoEnable ? 'checked' : ''} /> Also re-enable packages that were disabled</label>
          <p class="fineprint" style="margin-top:10px">Without a baseline, every retained package is offered for restore.
          Save a baseline while the phone works normally so a rescue knows exactly what belongs on it.</p>
        </div>

        <div class="card">
          <h3>Session</h3>
          <div id="rescue-session"></div>
        </div>
      </div>

      <div class="card">
        <div class="spread">
          <h3 style="margin:0">Live log</h3>
          <div class="row">
            <button class="btn sm ghost" data-action="rescue-export">Export log</button>
            <button class="btn sm ghost" data-action="rescue-reset">New session</button>
          </div>
        </div>
        <div class="log" id="rescue-log"></div>
      </div>

      <div class="card">
        <div class="spread">
          <h3 style="margin:0">Device baselines</h3>
          <button class="btn sm" data-action="baseline-save" ${state.selectedSerial ? '' : 'disabled'}>Save current device</button>
        </div>
        <p class="fineprint" style="margin-top:10px">A baseline is the list of packages a healthy phone should have.
          Save it now, before anything goes wrong.</p>
        <div id="rescue-baselines"></div>
      </div>
    </div>`;
}

function renderRescueSession() {
  const host = $('#rescue-session');
  const logHost = $('#rescue-log');
  const session = state.rescue || {};
  if (host) {
    const phase = PHASES[session.phase] || 'Idle';
    const running = Boolean(session.running);
    host.innerHTML = `
      <div class="phase">${running && session.phase !== 'booted' ? '<span class="spinner"></span>' : ''}
        <span>${esc(phase)}${session.serial ? ` · <span class="mono">${esc(session.serial)}</span>` : ''}</span>
      </div>
      <div class="rescue-status" style="margin-top:14px">
        <div class="stat"><b>${session.connects || 0}</b><span>ADB windows</span></div>
        <div class="stat"><b>${(session.restored || []).length}</b><span>Restored</span></div>
        <div class="stat"><b>${(session.failed || []).length}</b><span>Failed</span></div>
        <div class="stat"><b>${session.pendingCount ?? '—'}</b><span>Pending in window</span></div>
        <div class="stat"><b>${session.drops || 0}</b><span>Drops seen</span></div>
        <div class="stat"><b>${session.installedCount ?? '—'}</b><span>Installed now</span></div>
      </div>
      <p class="fineprint" style="margin-top:12px">
        ${session.serial ? `Last device: ${esc(session.serial)}` : 'No device seen yet.'}
        ${session.baselineUsed ? ' · baseline in use' : ''}
        ${session.bootCompleted ? ' · boot completed' : ''}
      </p>`;
  }
  const startButton = $('#rescue-start');
  const stopButton = $('#rescue-stop');
  if (startButton) startButton.disabled = Boolean(session.running);
  if (stopButton) stopButton.disabled = !session.running;
  if (logHost) {
    const logs = session.logs || [];
    logHost.innerHTML = logs.length
      ? logs
          .map(
            (entry) => `
        <div class="log-line">
          <span class="log-time">${time(entry.at)}</span>
          <span class="log-level ${esc(entry.level)}">${esc(entry.level)}</span>
          <span class="log-msg">${esc(entry.message)}</span>
        </div>`,
          )
          .join('')
      : '<div class="log-line"><span class="log-msg" style="color:#5f6d84">No rescue has run yet.</span></div>';
    logHost.scrollTop = logHost.scrollHeight;
  }
}

async function loadBaselines() {
  const res = await api.rescue.listBaselines();
  if (res && res.ok) state.baselines = res.baselines;
  const host = $('#rescue-baselines');
  if (!host) return;
  if (!state.baselines.length) {
    host.innerHTML = '<p class="fineprint">No baselines saved yet.</p>';
    return;
  }
  host.innerHTML = `
    <table class="table">
      <thead><tr><th>Device</th><th>Packages</th><th>Saved</th><th></th></tr></thead>
      <tbody>
        ${state.baselines
          .map(
            (baseline) => `
          <tr>
            <td class="mono">${esc(baseline.serial)}</td>
            <td>${baseline.count}</td>
            <td>${esc(new Date(baseline.savedAt).toLocaleString())}</td>
            <td style="text-align:right"><button class="btn sm ghost" data-action="baseline-delete" data-serial="${esc(baseline.serial)}">Delete</button></td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
}

/* ---------------------------------------------------------------- console */

const QUICK_COMMANDS = [
  { label: 'pm list packages -3', command: 'pm list packages -3' },
  { label: 'pm list packages -d', command: 'pm list packages -d' },
  { label: 'cmd list packages -u', command: 'cmd list packages -u' },
  { label: 'dumpsys battery', command: 'dumpsys battery' },
  { label: 'wm size', command: 'wm size' },
  { label: 'getprop ro.build.version.release', command: 'getprop ro.build.version.release' },
  { label: 'logcat (last 200)', command: 'logcat -d -t 200' },
  { label: 'top (one shot)', command: 'top -n 1' },
];

function consoleView() {
  return `
    <div class="page-head">
      <div>
        <h1>Console</h1>
        <p>Run an ADB shell command on ${state.selectedSerial ? `<span class="mono">${esc(state.selectedSerial)}</span>` : 'the connected device'}.</p>
      </div>
      <button class="btn ghost" data-action="console-clear">Clear</button>
    </div>
    <div class="stack">
      <div class="card">
        <h3>Quick commands</h3>
        <div class="row">
          ${QUICK_COMMANDS.map((item) => `<button class="btn sm" data-action="console-quick" data-command="${esc(item.command)}">${esc(item.label)}</button>`).join('')}
        </div>
      </div>
      <div class="console-out" id="console-out"></div>
      <div class="card">
        <div class="row">
          <span class="mono" style="color:var(--muted)">adb shell</span>
          <input type="text" id="console-input" placeholder="pm list packages" style="flex:1" ${state.selectedSerial ? '' : 'disabled'} />
          <button class="btn primary" data-action="console-run" ${state.selectedSerial ? '' : 'disabled'}>Run</button>
        </div>
      </div>
    </div>`;
}

function renderConsoleOutput() {
  const host = $('#console-out');
  if (!host) return;
  host.innerHTML = state.console
    .map((line) => {
      if (line.kind === 'cmd') return `<span class="console-cmd">$ adb shell ${esc(line.text)}</span>`;
      if (line.kind === 'err') return `<span class="console-err">${esc(line.text)}</span>`;
      if (line.kind === 'meta') return `<span class="console-meta">${esc(line.text)}</span>`;
      return esc(line.text);
    })
    .join('\n');
  host.scrollTop = host.scrollHeight;
}

async function runConsole(command) {
  if (!command.trim()) return;
  state.console.push({ kind: 'cmd', text: command });
  renderConsoleOutput();
  const res = await api.shell.run(state.selectedSerial, command, 60000);
  if (res.stdout) state.console.push({ kind: 'out', text: res.stdout.replace(/\s+$/, '') });
  if (res.stderr) state.console.push({ kind: 'err', text: res.stderr.replace(/\s+$/, '') });
  if (!res.stdout && !res.stderr) state.console.push({ kind: 'meta', text: res.ok ? '(no output)' : res.error || 'Command failed' });
  if (res.timedOut) state.console.push({ kind: 'err', text: 'Command timed out.' });
  renderConsoleOutput();
}

/* --------------------------------------------------------------- settings */

function toggleRow(title, description, key, value) {
  return `
    <div class="switch-row">
      <div>
        <strong>${esc(title)}</strong>
        <p>${esc(description)}</p>
      </div>
      <label class="check" style="padding:0">
        <input type="checkbox" data-setting="${esc(key)}" ${value ? 'checked' : ''} />
      </label>
    </div>`;
}

function settingsView() {
  const adb = state.adb || {};
  const settings = state.settings || {};
  return `
    <div class="page-head">
      <div>
        <h1>Settings</h1>
        <p>ADB client, behaviour and rescue defaults. Everything is stored on this computer.</p>
      </div>
      <button class="btn" data-action="adb-redetect">Re-detect ADB</button>
    </div>
    <div class="stack">
      <div class="card">
        <h3>ADB client</h3>
        <div class="details-list">
          <div><span>Status</span><b>${adb.available ? 'available' : 'not found'}</b></div>
          <div><span>Source</span><b>${esc(adb.source || '—')}</b></div>
          <div><span>Path</span><b>${esc(adb.path || '—')}</b></div>
          <div><span>Version</span><b>${esc(adb.version || '—')}</b></div>
        </div>
        <div class="row" style="margin-top:14px">
          <button class="btn" data-action="adb-choose">Select adb.exe</button>
          <button class="btn ghost" data-action="adb-kill">Restart ADB server</button>
        </div>
      </div>

      <div class="card">
        <h3>Behaviour</h3>
        ${toggleRow('Confirm destructive actions', 'Ask before uninstalling, disabling or clearing data.', 'confirmDestructive', settings.confirmDestructive)}
        ${toggleRow('Keep app data when uninstalling', 'Uses pm uninstall -k so the package can be restored later.', 'keepDataOnUninstall', settings.keepDataOnUninstall)}
      </div>

      <div class="card">
        <h3>Rescue defaults</h3>
        ${toggleRow('Re-enable disabled packages', 'During a rescue, also enable packages that were disabled and are part of the baseline.', 'rescue.autoEnable', settings.rescue?.autoEnable)}
        ${toggleRow('Only restore baseline packages', 'Restrict restores to packages recorded in the device baseline.', 'rescue.baselineOnly', settings.rescue?.baselineOnly)}
        <div class="switch-row">
          <div>
            <strong>Android user id</strong>
            <p>User 0 is the owner profile on almost every phone.</p>
          </div>
          <input type="number" id="rescue-user" min="0" value="${esc(settings.rescue?.user ?? 0)}" style="width:78px" />
        </div>
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ about */

function aboutView() {
  const update = state.update || {};
  const statusLabel = update.status === 'current'
    ? 'You are on the latest release'
    : update.status === 'update-required'
      ? `Version ${update.latestVersion} is available`
      : update.status === 'no-release'
        ? 'No published release found yet'
        : update.status === 'offline'
          ? 'GitHub could not be reached'
          : 'Update state unknown';
  return `
    <div class="page-head">
      <div>
        <h1>About</h1>
        <p>ADBAppDock ${esc(state.app?.version || '')} — a free ADB application manager with a soft-brick rescue mode.</p>
      </div>
      <button class="btn" data-action="update-check">Check for updates</button>
    </div>
    <div class="stack">
      <div class="card">
        <h3>Know the developer</h3>
        <div class="about-hero">
          <div class="dev-avatar">◆</div>
          <div>
            <h2 style="margin:0">Serene</h2>
            <p style="margin:4px 0 0">Independent developer. I build small, focused tools for Android.</p>
          </div>
        </div>
        <div class="row" style="margin-top:16px">
          <button class="btn primary" data-action="open-site">Visit serene-trackrecord.vercel.app</button>
        </div>
      </div>

      <div class="donate">
        <h2 style="margin:0 0 6px">Support this project</h2>
        <p style="color:#c9f4e6">I am an individual, small developer. If ADBAppDock helped you recover a phone or clean up your
        device, please consider supporting me with a donation of any amount. Every contribution helps me keep
        building and maintaining these tools.</p>
        <button class="btn ok" data-action="open-site">Support the developer</button>
      </div>

      <div class="card">
        <h3>Version &amp; updates</h3>
        <div class="details-list">
          <div><span>Installed</span><b>${esc(update.currentVersion || state.app?.version || '—')}</b></div>
          <div><span>Latest</span><b>${esc(update.latestVersion || '—')}</b></div>
          <div><span>Status</span><b>${esc(statusLabel)}</b></div>
        </div>
        <p class="fineprint">ADBAppDock checks the GitHub release feed on every start and refuses to run on an
        outdated build. No ads, no donation prompts inside the app, no bridge application, no telemetry.</p>
        ${update.error ? `<p class="fineprint" style="color:#ffb3bb">${esc(update.error)}</p>` : ''}
        <div class="row" style="margin-top:12px">
          <button class="btn ghost" data-action="update-open" ${update.latestVersion ? '' : 'disabled'}>Open release page</button>
        </div>
      </div>
    </div>`;
}

/* ----------------------------------------------------------- update gate */

function applyUpdateLock() {
  const lock = $('#lock');
  if (!lock) return;
  const update = state.update || {};
  const status = update.status || 'unknown';
  const blocked = update.blocked === true;
  if (!blocked) {
    lock.classList.add('hidden');
    return;
  }
  lock.classList.remove('hidden');
  const title = $('#lock-title');
  const text = $('#lock-text');
  const actions = $('#lock-actions');
  const badge = $('#lock-badge');
  const fineprint = $('#lock-fineprint');

  if (status === 'update-required') {
    badge.textContent = 'UPDATE REQUIRED';
    title.textContent = `Update to ${update.latestVersion || 'the latest release'}`;
    text.textContent =
      'A newer release is published. ADBAppDock keeps every copy on the latest build so rescue behaviour and device commands stay in sync. Install the update, then reopen the app.';
    actions.innerHTML = `
      <button class="btn primary" data-action="update-open">Download update</button>
      <button class="btn ghost" data-action="update-check">I updated — check again</button>`;
  } else if (status === 'offline') {
    badge.textContent = 'INTERNET REQUIRED';
    title.textContent = 'An internet connection is required';
    text.textContent =
      'ADBAppDock verifies its release before it touches a device. GitHub could not be reached, so the app stays locked until the check succeeds.';
    actions.innerHTML = `<button class="btn primary" data-action="update-check">Try again</button>`;
  } else {
    badge.textContent = 'CHECKING';
    title.textContent = 'Checking for updates…';
    text.textContent = 'ADBAppDock verifies that this copy is on the latest release before it starts.';
    actions.innerHTML = '';
  }
  fineprint.textContent = `Installed v${update.currentVersion || state.app?.version || '—'}${update.error ? ` · ${update.error}` : ''}${update.gateBypassed ? ' · update enforcement bypassed for development' : ''}`;
}

/* --------------------------------------------------------------- actions */

let gateLoaded = false;

/** Device work is only allowed after the release check has cleared the gate. */
function loadAfterGate() {
  if (gateLoaded) return;
  if (state.update && state.update.blocked === false) {
    gateLoaded = true;
    refreshDevices({ silent: true });
  }
}

async function refreshDevices({ silent = false } = {}) {
  if (state.update && state.update.blocked) return;
  state.busy = true;
  if (state.view === 'overview') render();
  const listing = await api.devices.list({ timeout: 15000 });
  state.busy = false;
  if (!listing.ok) {
    state.devices = [];
    state.device = null;
    state.inventory = null;
    state.selectedSerial = null;
    if (!silent) toast(listing.error || 'ADB did not answer.', 'bad');
    render();
    return;
  }
  state.devices = listing.devices || [];
  const available = state.devices.filter((entry) => entry.state === 'device');
  const preferred = listing.selected || state.selectedSerial;
  const chosen =
    available.find((entry) => entry.serial === preferred) ||
    available[0] ||
    state.devices.find((entry) => entry.serial === preferred) ||
    state.devices[0] ||
    null;
  state.selectedSerial = chosen ? chosen.serial : null;

  if (!chosen) {
    state.device = null;
    state.inventory = null;
    state.sizes = {};
    state.sizesLoading = false;
    state.processes = null;
    if (!silent) toast('No device is connected.', 'warn');
    render();
    return;
  }

  const [info, inventory] = await Promise.all([
    api.devices.info(chosen.serial),
    chosen.state === 'device' ? api.packages.list(chosen.serial) : Promise.resolve({ ok: false, error: 'Device is not ready.' }),
  ]);
  state.device = info.ok ? info.device : null;
  if (inventory.ok) {
    state.inventory = inventory;
    state.selection.clear();
    loadSizes(chosen.serial).catch(() => {});
  } else {
    state.inventory = null;
    state.sizes = {};
    state.sizesLoading = false;
    if (!silent) toast(inventory.error || 'Could not read the package list.', 'bad');
  }
  render();
}

async function ensureAdb() {
  const adb = await api.adb.redetect();
  if (adb.ok) {
    state.adb = adb.adb;
    if (state.app) state.app.adb = adb.adb;
    renderAdbPill();
    toast(
      adb.adb.available ? `ADB ready (${adb.adb.source})` : 'ADB is still not available.',
      adb.adb.available ? 'ok' : 'bad',
    );
    render();
  }
}

const ACTION_LABELS = {
  uninstall: 'Uninstall',
  disable: 'Disable',
  enable: 'Enable',
  restore: 'Restore',
  forceStop: 'Force stop',
  clearData: 'Clear data',
};

async function runBulk(action, packages) {
  if (!state.selectedSerial) return;
  if (action === 'extract') {
    const res = await api.packages.extract(state.selectedSerial, packages);
    if (res.canceled) return;
    if (res.ok) toast(`Saved ${res.saved.length} APK file(s).`, 'ok');
    else toast(res.error || (res.errors || []).join('; ') || 'Extract failed.', 'bad');
    return;
  }
  state.busy = true;
  toast(`${ACTION_LABELS[action] || action} started for ${packages.length} package(s)…`, 'info');
  const res = await api.packages.action(state.selectedSerial, action, packages, {
    keepData: state.settings.keepDataOnUninstall,
  });
  state.busy = false;
  if (res.blocked) {
    toast(res.error, 'bad');
    return;
  }
  const results = res.results || [];
  const failed = results.filter((item) => item.success === false);
  if (!failed.length) toast(`${ACTION_LABELS[action] || action}: ${results.length} package(s) done.`, 'ok');
  else toast(`${failed.length} of ${results.length} failed: ${failed.slice(0, 2).map((item) => `${item.pkg} (${item.message})`).join('; ')}`, 'warn', 7000);
  await refreshDevices({ silent: true });
}

function requestBulk(action) {
  const summary = selectionSummary();
  if (!summary.packages.length) return;
  if (action === 'restore') {
    const candidates = [...summary.restorable, ...summary.restoreUnknown].map((pkg) => pkg.id);
    if (!candidates.length) {
      toast('Android removed the code for the selected app(s). Reinstall their APK to bring them back.', 'warn', 7000);
      return;
    }
    const skipped = summary.uninstalled.length - candidates.length;
    const notes = [];
    if (skipped > 0) notes.push(`${skipped} have no code left`);
    if (summary.restoreUnknown.length) notes.push(`${summary.restoreUnknown.length} could not be verified`);
    if (notes.length) {
      toast(`Restoring ${candidates.length} package(s); ${notes.join('; ')}.`, 'info', 7000);
    }
    runBulk(action, candidates);
    return;
  }
  const ids = summary.packages.map((pkg) => pkg.id);
  const destructive = ['uninstall', 'clearData', 'disable'].includes(action);
  if (destructive && state.settings.confirmDestructive) {
    state.confirm = { action, packages: ids, label: ACTION_LABELS[action] };
    renderAppsBulk();
    return;
  }
  state.confirm = null;
  runBulk(action, ids);
}

async function openDetails(pkg) {
  if (!state.selectedSerial) return;
  state.details = null;
  state.detailsError = null;
  state.detailsPackage = pkg;
  renderDetails();
  const res = await api.packages.details(state.selectedSerial, pkg);
  if (res.ok) state.details = res.details;
  else state.detailsError = res.error || 'Could not read package details.';
  renderDetails();
}

async function startRescue() {
  const serial = state.selectedSerial;
  const res = await api.rescue.start({
    serial,
    baselineOnly: state.rescueOptions.baselineOnly,
    autoEnable: state.rescueOptions.autoEnable,
  });
  if (!res.ok) toast(res.error, 'bad');
  else {
    state.rescue = res.status;
    toast('Rescue loop started. Keep the phone connected.', 'ok');
    renderRescueSession();
  }
}

async function stopRescue() {
  const res = await api.rescue.stop('Stopped from the app.');
  if (res.status) state.rescue = res.status;
  renderRescueSession();
  toast('Stopping after the current command.', 'warn');
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;

    if (action === 'nav') {
      state.view = target.dataset.view;
      render();
      if (state.view === 'processes') guard(loadProcesses);
      return;
    }
    if (action === 'proc-refresh') {
      guard(loadProcesses);
      return;
    }
    if (action === 'proc-end') {
      guard(async () => {
        const res = await api.processes.end(state.selectedSerial, {
          pid: Number(target.dataset.pid),
          pkg: target.dataset.pkg || null,
        });
        toast(res.ok ? res.message || 'Process ended.' : res.error || res.message || 'Could not end the process.', res.ok ? 'ok' : 'bad');
        await loadProcesses();
      });
      return;
    }
    if (action === 'toggle-one') return;
    if (action === 'toggle-all') return;
    if (action === 'app-details') {
      if (event.target.closest('input[type="checkbox"]')) return;
      openDetails(target.dataset.pkg);
      return;
    }
    if (action === 'filter') {
      state.filter = target.dataset.filter;
      const chips = $('#app-filters');
      if (chips) {
        chips.querySelectorAll('.chip').forEach((chip) => chip.classList.toggle('is-active', chip.dataset.filter === state.filter));
      }
      renderAppsTable();
      return;
    }
    if (action === 'select-device') {
      api.devices.select(target.dataset.serial).then(() => refreshDevices({ silent: true }));
      return;
    }
    if (action === 'refresh') {
      refreshDevices();
      return;
    }
    if (action === 'adb-redetect') {
      guard(ensureAdb);
      return;
    }
    if (action === 'adb-choose') {
      guard(async () => {
        const res = await api.adb.choose();
        if (res.canceled) return;
        if (res.ok) {
          state.adb = res.adb;
          if (state.app) state.app.adb = res.adb;
          toast('ADB client selected.', 'ok');
        } else toast(res.error || 'That file did not work.', 'bad');
        render();
      });
      return;
    }
    if (action === 'adb-kill') {
      guard(async () => {
        const res = await api.adb.killServer();
        toast(res.ok ? 'ADB server restarted.' : res.message || 'Could not restart ADB.', res.ok ? 'ok' : 'bad');
        refreshDevices({ silent: true });
      });
      return;
    }
    if (action === 'wifi-connect') {
      const host = ($('#wifi-host')?.value || '').trim();
      const port = ($('#wifi-port')?.value || '5555').trim();
      state.wifiHost = host;
      state.wifiPort = port;
      if (!host) {
        toast('Enter the phone IP address first.', 'warn');
        return;
      }
      guard(async () => {
        const res = await api.devices.connect(host, port);
        toast(res.message || res.target, res.ok ? 'ok' : 'bad');
        refreshDevices({ silent: true });
      });
      return;
    }
    if (action === 'reboot') {
      guard(async () => {
        const mode = target.dataset.mode;
        const res = await api.devices.reboot(state.selectedSerial, mode);
        toast(res.message || 'Reboot requested.', res.ok ? 'ok' : 'bad');
      });
      return;
    }
    if (action === 'install-apk') {
      guard(async () => {
        if (!state.selectedSerial) return;
        const res = await api.packages.install(state.selectedSerial);
        if (res.canceled) return;
        toast(res.message || (res.ok ? 'APK installed.' : 'Install failed.'), res.ok ? 'ok' : 'bad', 7000);
        refreshDevices({ silent: true });
      });
      return;
    }
    if (action === 'bulk') {
      requestBulk(target.dataset.bulk);
      return;
    }
    if (action === 'confirm-yes') {
      const pending = state.confirm;
      state.confirm = null;
      renderAppsBulk();
      if (pending) runBulk(pending.action, pending.packages);
      return;
    }
    if (action === 'confirm-no') {
      state.confirm = null;
      renderAppsBulk();
      return;
    }
    if (action === 'clear-selection') {
      state.selection.clear();
      renderAppsTable();
      renderAppsBulk();
      return;
    }
    if (action === 'preset-load') {
      loadPreset();
      return;
    }
    if (action === 'preset-save') {
      guard(savePreset);
      return;
    }
    if (action === 'preset-delete') {
      guard(deletePreset);
      return;
    }
    if (action === 'close-details') {
      state.details = null;
      state.detailsError = null;
      renderDetails();
      return;
    }
    if (action === 'single-action') {
      guard(async () => {
        const pkg = target.dataset.pkg;
        const kind = target.dataset.single;
        if (kind === 'extract') {
          const res = await api.packages.extract(state.selectedSerial, [pkg]);
          if (res.canceled) return;
          toast(res.ok ? `Saved to ${res.destination}` : res.error || 'Extract failed.', res.ok ? 'ok' : 'bad');
          return;
        }
        const res = await api.packages.action(state.selectedSerial, kind, [pkg], {});
        const entry = (res.results || [])[0];
        toast(entry?.success ? `${ACTION_LABELS[kind] || kind} done.` : entry?.message || 'Action failed.', entry?.success ? 'ok' : 'bad');
        refreshDevices({ silent: true });
      });
      return;
    }
    if (action === 'rescue-start') {
      guard(startRescue);
      return;
    }
    if (action === 'rescue-stop') {
      guard(stopRescue);
      return;
    }
    if (action === 'rescue-reset') {
      guard(async () => {
        const res = await api.rescue.reset();
        if (res.ok) state.rescue = res.status;
        renderRescueSession();
      });
      return;
    }
    if (action === 'rescue-export') {
      guard(async () => {
        const res = await api.rescue.exportLog();
        if (res.canceled) return;
        toast(res.ok ? `Log saved to ${res.file}` : res.error || 'Export failed.', res.ok ? 'ok' : 'bad', 7000);
      });
      return;
    }
    if (action === 'baseline-save') {
      guard(async () => {
        const packages = state.inventory?.packages?.filter((pkg) => pkg.installed).map((pkg) => pkg.id) || [];
        const res = await api.rescue.saveBaseline(state.selectedSerial, packages);
        if (res.ok) toast(`Baseline saved (${res.count} packages).`, 'ok');
        else toast(res.error || 'Could not save the baseline.', 'bad');
        loadBaselines();
      });
      return;
    }
    if (action === 'baseline-delete') {
      guard(async () => {
        const res = await api.rescue.deleteBaseline(target.dataset.serial);
        if (res.ok) toast('Baseline deleted.', 'ok');
        loadBaselines();
      });
      return;
    }
    if (action === 'console-quick') {
      runConsole(target.dataset.command);
      return;
    }
    if (action === 'console-run') {
      const input = $('#console-input');
      if (input) {
        runConsole(input.value);
        input.value = '';
      }
      return;
    }
    if (action === 'console-clear') {
      state.console = [];
      renderConsoleOutput();
      return;
    }
    if (action === 'update-check') {
      guard(async () => {
        toast('Checking GitHub releases…');
        const res = await api.updates.check();
        state.update = res;
        applyUpdateLock();
        if (state.view === 'about') render();
        if (!res.blocked) toast(res.status === 'update-required' ? 'Update available.' : 'Release check passed.', res.status === 'update-required' ? 'warn' : 'ok');
      });
      return;
    }
    if (action === 'update-open') {
      api.updates.open();
      return;
    }
    if (action === 'open-site') {
      api.openExternal(state.app?.website || 'https://serene-trackrecord.vercel.app/');
      return;
    }
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target.matches('[data-action="toggle-one"]')) {
      const pkg = target.dataset.pkg;
      if (target.checked) state.selection.add(pkg);
      else state.selection.delete(pkg);
      renderAppsTable();
      renderAppsBulk();
      return;
    }
    if (target.matches('[data-action="toggle-all"]')) {
      const list = filteredPackages();
      if (target.checked) list.forEach((pkg) => state.selection.add(pkg.id));
      else list.forEach((pkg) => state.selection.delete(pkg.id));
      renderAppsTable();
      renderAppsBulk();
      return;
    }
    if (target.id === 'app-sort') {
      state.sort = target.value;
      renderAppsTable();
      return;
    }
    if (target.id === 'preset-select') {
      state.presetSelected = target.value;
      return;
    }
    if (target.id === 'rescue-baseline-only') {
      state.rescueOptions.baselineOnly = target.checked;
      return;
    }
    if (target.id === 'rescue-auto-enable') {
      state.rescueOptions.autoEnable = target.checked;
      return;
    }
    if (target.dataset.setting) {
      const key = target.dataset.setting;
      const value = target.checked;
      const patch = key.includes('.') ? { rescue: { [key.split('.')[1]]: value } } : { [key]: value };
      api.saveSettings(patch).then((res) => {
        if (res.ok) state.settings = res.settings;
      });
      return;
    }
    if (target.id === 'rescue-user') {
      const value = Math.max(0, Number(target.value) || 0);
      api.saveSettings({ rescue: { user: value } }).then((res) => {
        if (res.ok) state.settings = res.settings;
      });
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.id === 'app-search') {
      state.query = event.target.value;
      renderAppsTable();
      return;
    }
    if (event.target.id === 'proc-search') {
      state.procQuery = event.target.value;
      renderProcessTable();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.target.id === 'console-input' && event.key === 'Enter') {
      runConsole(event.target.value);
      event.target.value = '';
    }
    if (event.target.id === 'preset-name' && event.key === 'Enter') {
      guard(savePreset);
      return;
    }
    if (event.target.id === 'wifi-host' && event.key === 'Enter') {
      const button = document.querySelector('[data-action="wifi-connect"]');
      if (button) button.click();
    }
  });
}

async function init() {
  bindEvents();
  api.updates.onState((next) => {
    state.update = next;
    applyUpdateLock();
    loadAfterGate();
    if (state.view === 'about') render();
  });
  api.rescue.onStatus((status) => {
    state.rescue = status;
    if (state.view === 'rescue') renderRescueSession();
  });

  const appState = await api.getState();
  if (appState && appState.ok) {
    state.app = appState;
    state.adb = appState.adb;
    state.settings = appState.settings;
    state.update = appState.update;
    state.update = state.update || { status: 'unknown' };
    state.rescueOptions = {
      baselineOnly: Boolean(appState.settings?.rescue?.baselineOnly),
      autoEnable: appState.settings?.rescue?.autoEnable !== false,
    };
  }

  const rescueStatus = await api.rescue.status();
  if (rescueStatus.ok) state.rescue = rescueStatus.status;

  await loadPresets();
  render();
  applyUpdateLock();
  loadAfterGate();
}

init();
