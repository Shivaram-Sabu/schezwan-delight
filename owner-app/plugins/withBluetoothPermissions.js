const { withAndroidManifest } = require('expo/config-plugins');

const PERMISSION_ATTRIBUTES = {
  'android.permission.BLUETOOTH': {
    'android:maxSdkVersion': '30',
  },
  'android.permission.BLUETOOTH_ADMIN': {
    'android:maxSdkVersion': '30',
  },
  'android.permission.ACCESS_FINE_LOCATION': {},
  'android.permission.BLUETOOTH_CONNECT': {},
  'android.permission.BLUETOOTH_SCAN': {
    'android:usesPermissionFlags': 'neverForLocation',
  },
};

/**
 * Ensures Classic Bluetooth permissions carry the right Android API attributes:
 * - maxSdkVersion="30" on legacy BLUETOOTH and BLUETOOTH_ADMIN
 * - usesPermissionFlags="neverForLocation" on BLUETOOTH_SCAN (Android 12+)
 */
module.exports = function withBluetoothPermissions(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }

    const permissions = manifest['uses-permission'];

    Object.entries(PERMISSION_ATTRIBUTES).forEach(([name, extraAttrs]) => {
      const existing = permissions.find((entry) => entry.$ && entry.$['android:name'] === name);
      if (existing) {
        existing.$ = {
          ...existing.$,
          ...extraAttrs,
        };
      } else {
        permissions.push({
          $: {
            'android:name': name,
            ...extraAttrs,
          },
        });
      }
    });

    return modConfig;
  });
};
