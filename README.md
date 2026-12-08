# ADBAppDock

A Windows desktop ADB application manager for Android devices, built with an automated **Bootloop Rescue** mode to recover devices that soft-brick after uninstalling essential system packages.

No phone-side companion/bridge app, no ads, no in-app popups, and no telemetry.

- **Developer:** Serene — [serene-trackrecord.vercel.app](https://serene-trackrecord.vercel.app/)
- **Stack:** Electron (main process + local vanilla JS renderer)

## Features

| Area | Capability |
| --- | --- |
| **Device** | Detect USB/network transports, inspect brand/model/Android/API boot state, connect over Wi-Fi, and reboot to system, recovery, bootloader, or power off |
| **Apps** | Full package inventory (installed, user, system, disabled, and uninstalled-but-retained), readable app names, per-app APK/data/cache sizes, search, filter, sort, and multi-select |
| **App actions** | Uninstall (optionally keeping data), disable, enable, restore retained packages, force stop, clear data, extract APK, and install APK/APKS/XAPK |
| **Presets** | Save package selections as named presets and reload them later for bulk actions |
| **Processes** | Live process list with PID, owning app, resident memory, total RAM usage, search, and force-stop |
| **Console** | Interactive `adb shell` runner with quick commands |
| **Bootloop Rescue** | Continuous ADB polling for bootlooping devices, automatic restoration of retained packages across reboot windows, persistent session journaling, optional re-enable of disabled packages, and device baselines |

> App names are derived from package IDs (with built-in mappings for common apps) and package sizes are read via `dumpsys diskstats` (with an APK-size fallback), avoiding the need to install any helper app on the phone.

## How Bootloop Rescue Works

1. Save a **baseline** while your device works normally (**Bootloop rescue → Save current device**).
2. If your phone enters a bootloop after removing a system package, leave it bootlooping — do not enter fastboot, recovery, or BROM.
3. Connect it with a USB cable and click **Start rescue loop**.
4. Whenever ADB briefly connects during a boot attempt, ADBAppDock compares `pm list packages` against `cmd list packages -u` and restores missing retained packages with `cmd package install-existing --user 0 <package>`.
5. Confirmed restores are written to a local session journal so each subsequent boot window picks up where the last one stopped, stopping automatically once `sys.boot_completed=1` is reported.

## Requirements

- Windows 10 / 11 (x64)
- A data-capable USB cable with **USB debugging** enabled on the device
- Internet access on startup (ADBAppDock checks GitHub Releases to verify you are running the latest version)

ADB is bundled under `resources/platform-tools` (Android SDK Platform-Tools, Apache-2.0). A system Android SDK installation or `PATH` `adb.exe` is used as a fallback, or you can pick a custom `adb.exe` under **Settings**.

## Installation

Download the latest `ADBAppDock-Setup-<version>.exe` installer from the [Releases](https://github.com/notserene/ADBAppDock/releases) page and run it.

## Building from Source

```powershell
npm install
npm start       # run locally
npm run dist    # build NSIS installer in release/
```

For local offline/development testing, set `ADBAPPDOCK_SKIP_UPDATE_CHECK=1` to bypass the startup release gate (the **About** tab still shows the live check status).

## Project Structure

```text
src/main/main.js        Electron lifecycle, IPC routing, update gate
src/main/config.js      App identity and GitHub release repository config
src/main/adb.js         ADB binary resolution and process wrapper
src/main/devices.js     Device discovery, properties, Wi-Fi connect, reboot
src/main/packages.js    Package inventory, sizes, and package actions
src/main/processes.js   Process listing and force-stop
src/main/format.js      Output parsers for diskstats, processes, and app names
src/main/rescue.js      Bootloop rescue loop, journaling, and baselines
src/main/updates.js     GitHub release check and version enforcement
src/main/settings.js    Persistent app settings
src/main/presets.js     Saved package selection presets
src/renderer/*          Desktop UI (vanilla HTML/CSS/JS)
resources/platform-tools Bundled Android SDK Platform-Tools
build/                  Application icons
```

Settings, presets, device baselines, rescue logs, and update cache are stored locally under `%APPDATA%/ADBAppDock`.

## License

[MIT](LICENSE)
