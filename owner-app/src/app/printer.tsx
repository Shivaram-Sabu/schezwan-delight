import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useRouter } from 'expo-router';
import { DEFAULT_FOOTER_TEXT } from '../utils/escpos';
import { LOGO_HEIGHT_PX, LOGO_PREVIEW_DATA_URI, LOGO_WIDTH_PX } from '../utils/logoBitmap';
import {
  DEFAULT_PRINTER_SETTINGS,
  getPairedDevices,
  isBluetoothEnabled,
  isNativeBluetoothAvailable,
  loadPrinterSettings,
  PairedDeviceInfo,
  PrinterSettings,
  printTestTicket,
  requestBluetoothPermissions,
  savePrinterSettings,
} from '../utils/thermalPrinter';

export default function PrinterSettingsScreen() {
  const router = useRouter();
  const nativeBtReady = isNativeBluetoothAvailable();

  const [settings, setSettings] = useState<PrinterSettings>({ ...DEFAULT_PRINTER_SETTINGS });
  const [btEnabled, setBtEnabled] = useState<boolean | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceInfo[]>([]);
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [deviceError, setDeviceError] = useState<string | null>(null);

  useEffect(() => {
    const hydrate = async () => {
      const loaded = await loadPrinterSettings();
      setSettings(loaded);

      if (nativeBtReady) {
        const enabled = await isBluetoothEnabled();
        setBtEnabled(enabled);
      }
    };
    hydrate();
  }, [nativeBtReady]);

  const showFeedback = (type: 'success' | 'error' | 'info', message: string) => {
    setFeedback({ type, message });
  };

  const handleRequestPermissions = useCallback(async () => {
    setDeviceError(null);
    const result = await requestBluetoothPermissions();
    if (!result.granted) {
      setDeviceError(result.error || 'Bluetooth permission denied.');
      showFeedback('error', result.error || 'Bluetooth permission denied.');
      return;
    }
    const enabled = await isBluetoothEnabled();
    setBtEnabled(enabled);
    showFeedback('success', enabled ? 'Permissions granted. Bluetooth is ON.' : 'Permissions granted. Turn on Bluetooth to list devices.');
  }, []);

  const handleRefreshDevices = useCallback(async () => {
    setIsLoadingDevices(true);
    setDeviceError(null);
    setFeedback(null);
    try {
      const enabled = await isBluetoothEnabled();
      setBtEnabled(enabled);
      const { devices, error } = await getPairedDevices();
      if (error) {
        setDeviceError(error);
        setPairedDevices([]);
      } else {
        setPairedDevices(devices);
        if (devices.length === 0) {
          setDeviceError('No paired Bluetooth devices found. Pair your HOP-H58 in Android Bluetooth Settings first.');
        }
      }
    } finally {
      setIsLoadingDevices(false);
    }
  }, []);

  const handleSelectDevice = async (device: PairedDeviceInfo) => {
    const updated = await savePrinterSettings({
      printerAddress: device.address,
      printerName: device.name,
      autoPrintKot: settings.printerAddress ? settings.autoPrintKot : true,
    });
    setSettings(updated);
    showFeedback('success', `Saved printer: ${device.name}`);
  };

  const handleClearPrinter = async () => {
    const updated = await savePrinterSettings({
      printerAddress: '',
      printerName: '',
    });
    setSettings(updated);
    showFeedback('info', 'Saved printer cleared.');
  };

  const handleToggleAutoKot = async (value: boolean) => {
    const updated = await savePrinterSettings({ autoPrintKot: value });
    setSettings(updated);
  };

  const handleToggleLogoOnBill = async (value: boolean) => {
    const updated = await savePrinterSettings({ showLogoOnBill: value });
    setSettings(updated);
  };

  const handleSaveBillDetails = async () => {
    setIsSaving(true);
    try {
      const updated = await savePrinterSettings({
        shopAddress: settings.shopAddress.trim(),
        shopPhone: settings.shopPhone.trim(),
        gstin: settings.gstin.trim(),
        footerText: settings.footerText.trim() || DEFAULT_FOOTER_TEXT,
      });
      setSettings(updated);
      showFeedback('success', 'Bill header & footer settings saved.');
    } catch {
      showFeedback('error', 'Could not save settings. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestPrint = async () => {
    setIsTesting(true);
    setFeedback(null);
    try {
      // Persist latest bill footer/details first so the test slip reflects current inputs
      await savePrinterSettings({
        shopAddress: settings.shopAddress.trim(),
        shopPhone: settings.shopPhone.trim(),
        gstin: settings.gstin.trim(),
        footerText: settings.footerText.trim() || DEFAULT_FOOTER_TEXT,
      });
      const result = await printTestTicket();
      if (result.ok) {
        showFeedback(
          'success',
          result.mode === 'web-print'
            ? 'Opened 58mm browser print dialog.'
            : 'Test slip sent to printer!'
        );
      } else {
        showFeedback('error', result.error || 'Test print failed.');
      }
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

      <View style={styles.headerRow}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Text style={styles.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Printer Settings</Text>
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Status Banner */}
        {nativeBtReady ? (
          <View style={styles.statusBannerNative}>
            <View style={styles.statusRow}>
              <Text style={styles.statusTitle}>📡 Bluetooth Classic (Android APK)</Text>
              <View style={[styles.btPill, btEnabled ? styles.btPillOn : styles.btPillOff]}>
                <Text style={[styles.btPillText, btEnabled ? styles.btPillTextOn : styles.btPillTextOff]}>
                  {btEnabled === null ? 'Checking...' : btEnabled ? 'BT ON' : 'BT OFF'}
                </Text>
              </View>
            </View>
            <Text style={styles.statusSub}>
              {settings.printerAddress
                ? `Saved Printer: ${settings.printerName || 'Unnamed'} (${settings.printerAddress})`
                : 'No printer selected yet. Pair your AT POS HOP-H58 and pick it below.'}
            </Text>
          </View>
        ) : (
          <View style={styles.statusBannerFallback}>
            <Text style={styles.fallbackTitle}>ℹ️ Android APK Required for Direct Bluetooth</Text>
            <Text style={styles.fallbackSub}>
              {Platform.OS === 'web'
                ? 'Direct Classic Bluetooth SPP printing works inside the installed Android APK build. On web, print buttons fall back to a compact 58mm browser print dialog.'
                : 'Direct Classic Bluetooth SPP printing is not available in Expo Go or iOS. Build & install the Android APK to print directly to the HOP-H58.'}
            </Text>
          </View>
        )}

        {feedback ? (
          <View
            style={[
              styles.feedbackBox,
              feedback.type === 'error'
                ? styles.feedbackError
                : feedback.type === 'success'
                  ? styles.feedbackSuccess
                  : styles.feedbackInfo,
            ]}
          >
            <Text
              style={[
                styles.feedbackText,
                feedback.type === 'error'
                  ? styles.feedbackErrorText
                  : feedback.type === 'success'
                    ? styles.feedbackSuccessText
                    : styles.feedbackInfoText,
              ]}
            >
              {feedback.type === 'success' ? '✓ ' : feedback.type === 'error' ? '⚠ ' : 'ℹ '}
              {feedback.message}
            </Text>
          </View>
        ) : null}

        {/* Native Bluetooth Device Picker */}
        {nativeBtReady ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Paired Thermal Printers</Text>
            <Text style={styles.helperText}>
              Pair your HOP-H58 once in Android Bluetooth Settings first (common PINs: 0000 or 1234), then refresh below.
            </Text>

            <View style={styles.actionBtnRow}>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={handleRequestPermissions}
                activeOpacity={0.8}
              >
                <Text style={styles.secondaryBtnText}>🔐 Permissions</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.primaryBtnSmall}
                onPress={handleRefreshDevices}
                disabled={isLoadingDevices}
                activeOpacity={0.8}
              >
                {isLoadingDevices ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.primaryBtnSmallText}>↻ Refresh Devices</Text>
                )}
              </TouchableOpacity>
            </View>

            {deviceError ? (
              <Text style={styles.inlineError}>{deviceError}</Text>
            ) : null}

            {pairedDevices.length > 0 ? (
              <View style={styles.deviceList}>
                {pairedDevices.map(dev => {
                  const isSelected = settings.printerAddress === dev.address;
                  return (
                    <TouchableOpacity
                      key={dev.address}
                      style={[styles.deviceRow, isSelected && styles.deviceRowSelected]}
                      onPress={() => handleSelectDevice(dev)}
                      activeOpacity={0.75}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.deviceName, isSelected && styles.deviceNameSelected]}>
                          {dev.name}
                        </Text>
                        <Text style={styles.deviceAddr}>{dev.address}</Text>
                      </View>
                      <Text style={styles.deviceCheck}>{isSelected ? '✓ Selected' : 'Select'}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}

            {settings.printerAddress ? (
              <TouchableOpacity style={styles.clearLinkBtn} onPress={handleClearPrinter}>
                <Text style={styles.clearLinkText}>Clear Saved Printer</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {/* Auto-print KOT Toggle */}
        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.cardTitleCompact}>Auto-print KOT on Accept</Text>
              <Text style={styles.helperTextCompact}>
                Automatically prints a 58mm kitchen ticket on Android APK after accepting a pending order.
              </Text>
            </View>
            <Switch
              value={settings.autoPrintKot}
              onValueChange={handleToggleAutoKot}
              trackColor={{ false: '#cbd5e1', true: '#fca5a5' }}
              thumbColor={settings.autoPrintKot ? '#B82A2B' : '#f1f5f9'}
            />
          </View>
        </View>

        {/* Print Logo on Bill Toggle + Monochrome Preview */}
        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.cardTitleCompact}>Print Logo on Bill</Text>
              <Text style={styles.helperTextCompact}>
                Prints the monochrome logo on customer bills and test slips (KOT stays text-only).
              </Text>
            </View>
            <Switch
              value={settings.showLogoOnBill}
              onValueChange={handleToggleLogoOnBill}
              trackColor={{ false: '#cbd5e1', true: '#fca5a5' }}
              thumbColor={settings.showLogoOnBill ? '#B82A2B' : '#f1f5f9'}
            />
          </View>

          <View style={styles.logoPreviewBox}>
            <Text style={styles.logoPreviewLabel}>Thermal 1-bit Preview ({LOGO_WIDTH_PX}×{LOGO_HEIGHT_PX} px)</Text>
            <View style={styles.logoPaperFrame}>
              <Image
                source={{ uri: LOGO_PREVIEW_DATA_URI }}
                style={styles.logoPreviewImage}
                resizeMode="contain"
              />
            </View>
          </View>
        </View>

        {/* Bill Receipt Details */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Bill Receipt Details (Optional)</Text>
          <Text style={styles.helperText}>
            Leave any field blank to omit it from printed customer bills.
          </Text>

          <Text style={styles.inputLabel}>Shop Address</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. Shop 4, Main Road, Pune"
            placeholderTextColor="#94a3b8"
            value={settings.shopAddress}
            onChangeText={val => setSettings(prev => ({ ...prev, shopAddress: val }))}
          />

          <Text style={styles.inputLabel}>Phone Number</Text>
          <TextInput
            style={styles.input}
            placeholder="e.g. 9876543210"
            placeholderTextColor="#94a3b8"
            keyboardType="phone-pad"
            value={settings.shopPhone}
            onChangeText={val => setSettings(prev => ({ ...prev, shopPhone: val }))}
          />

          <Text style={styles.inputLabel}>GSTIN</Text>
          <TextInput
            style={styles.input}
            placeholder="Optional GSTIN"
            placeholderTextColor="#94a3b8"
            autoCapitalize="characters"
            value={settings.gstin}
            onChangeText={val => setSettings(prev => ({ ...prev, gstin: val }))}
          />

          <Text style={styles.inputLabel}>Footer Message</Text>
          <TextInput
            style={styles.input}
            placeholder={DEFAULT_FOOTER_TEXT}
            placeholderTextColor="#94a3b8"
            value={settings.footerText}
            onChangeText={val => setSettings(prev => ({ ...prev, footerText: val }))}
          />

          <TouchableOpacity
            style={styles.saveBtn}
            onPress={handleSaveBillDetails}
            disabled={isSaving}
            activeOpacity={0.8}
          >
            {isSaving ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.saveBtnText}>Save Bill Details</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Test Print */}
        <TouchableOpacity
          style={[styles.testPrintBtn, isTesting && styles.btnDisabled]}
          onPress={handleTestPrint}
          disabled={isTesting}
          activeOpacity={0.8}
        >
          {isTesting ? (
            <ActivityIndicator size="small" color="#fff" style={{ marginRight: 8 }} />
          ) : (
            <Text style={styles.testPrintIcon}>🖨</Text>
          )}
          <Text style={styles.testPrintBtnText}>
            {isTesting ? 'Printing Test Slip...' : 'Print Test Slip'}
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FEFBEF',
    paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight : 0,
  },

  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#f3f1e9',
    backgroundColor: '#FEFBEF',
  },
  backBtn: { paddingRight: 15 },
  backBtnText: { color: '#B82A2B', fontSize: 16, fontWeight: '800' },
  headerTitle: { fontSize: 22, fontWeight: '900', color: '#1A0E00' },

  content: { flex: 1, backgroundColor: '#fdfbf7' },
  scrollContent: { padding: 18, paddingBottom: 34 },

  statusBannerNative: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#f1eee6',
    borderLeftWidth: 4,
    borderLeftColor: '#B82A2B',
  },
  statusRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 },
  statusTitle: { fontSize: 14, fontWeight: '900', color: '#1A0E00', flex: 1 },
  statusSub: { fontSize: 12, fontWeight: '600', color: '#64748b', lineHeight: 17 },
  btPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  btPillOn: { backgroundColor: '#dcfce7' },
  btPillOff: { backgroundColor: '#fee2e2' },
  btPillText: { fontSize: 11, fontWeight: '900' },
  btPillTextOn: { color: '#15803d' },
  btPillTextOff: { color: '#b91c1c' },

  statusBannerFallback: {
    backgroundColor: '#fffbeb',
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#fde68a',
    borderLeftWidth: 4,
    borderLeftColor: '#d97706',
  },
  fallbackTitle: { fontSize: 14, fontWeight: '900', color: '#92400e', marginBottom: 4 },
  fallbackSub: { fontSize: 12, fontWeight: '600', color: '#78350f', lineHeight: 18 },

  feedbackBox: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 14, borderWidth: 1 },
  feedbackSuccess: { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' },
  feedbackError: { backgroundColor: '#fef2f2', borderColor: '#fecaca' },
  feedbackInfo: { backgroundColor: '#f0f9ff', borderColor: '#bae6fd' },
  feedbackText: { fontSize: 13, fontWeight: '700' },
  feedbackSuccessText: { color: '#15803d' },
  feedbackErrorText: { color: '#b91c1c' },
  feedbackInfoText: { color: '#0369a1' },

  card: {
    backgroundColor: '#fff',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#f1eee6',
    elevation: 1,
  },
  cardTitle: { fontSize: 16, fontWeight: '900', color: '#1A0E00', marginBottom: 4 },
  cardTitleCompact: { fontSize: 15, fontWeight: '900', color: '#1A0E00', marginBottom: 2 },
  helperText: { fontSize: 12, fontWeight: '600', color: '#64748b', lineHeight: 17, marginBottom: 12 },
  helperTextCompact: { fontSize: 12, fontWeight: '600', color: '#64748b', lineHeight: 17 },

  actionBtnRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  secondaryBtn: {
    flex: 1,
    backgroundColor: '#FEFBEF',
    borderWidth: 1,
    borderColor: '#e7d9b9',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '800', color: '#1A0E00' },
  primaryBtnSmall: {
    flex: 1,
    backgroundColor: '#B82A2B',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnSmallText: { fontSize: 13, fontWeight: '800', color: '#fff' },

  inlineError: { fontSize: 12, fontWeight: '700', color: '#b91c1c', marginTop: 4, marginBottom: 6 },

  deviceList: { gap: 8, marginTop: 8 },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    backgroundColor: '#FCF9F2',
    borderWidth: 1.5,
    borderColor: '#ece5d3',
  },
  deviceRowSelected: {
    backgroundColor: '#fef2f2',
    borderColor: '#B82A2B',
  },
  deviceName: { fontSize: 14, fontWeight: '800', color: '#1A0E00' },
  deviceNameSelected: { color: '#B82A2B' },
  deviceAddr: { fontSize: 12, fontWeight: '600', color: '#64748b', marginTop: 2 },
  deviceCheck: { fontSize: 12, fontWeight: '900', color: '#B82A2B' },

  clearLinkBtn: { alignSelf: 'flex-end', marginTop: 10 },
  clearLinkText: { fontSize: 12, fontWeight: '700', color: '#64748b', textDecorationLine: 'underline' },

  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },

  logoPreviewBox: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#f3f1e9',
    alignItems: 'center',
  },
  logoPreviewLabel: { fontSize: 11, fontWeight: '700', color: '#64748b', marginBottom: 8 },
  logoPaperFrame: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    borderStyle: 'dashed',
    borderRadius: 10,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoPreviewImage: { width: 120, height: 120 },

  inputLabel: { fontSize: 12, fontWeight: '800', color: '#334155', marginBottom: 5, marginTop: 6 },
  input: {
    backgroundColor: '#FCF9F2',
    borderWidth: 1,
    borderColor: '#e9e2cf',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    fontWeight: '600',
    color: '#1A0E00',
  },
  saveBtn: {
    backgroundColor: '#B82A2B',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 16,
  },
  saveBtnText: { color: '#fff', fontSize: 14, fontWeight: '900' },

  testPrintBtn: {
    flexDirection: 'row',
    backgroundColor: '#1A0E00',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
  },
  btnDisabled: { opacity: 0.65 },
  testPrintIcon: { fontSize: 16, marginRight: 8 },
  testPrintBtnText: { color: '#fff', fontSize: 15, fontWeight: '900' },
});
