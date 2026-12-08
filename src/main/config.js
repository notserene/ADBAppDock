'use strict';

/**
 * App identity, developer links, and GitHub release feed configuration.
 */
module.exports = {
  appName: 'ADBAppDock',
  website: 'https://serene-trackrecord.vercel.app/',
  releaseOwner: 'notserene',
  releaseRepo: 'ADBAppDock',
  adb: {
    binary: process.platform === 'win32' ? 'adb.exe' : 'adb',
  },
};
