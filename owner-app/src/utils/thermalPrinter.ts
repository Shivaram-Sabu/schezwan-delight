import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import {
  BillSettings,
  buildBillReceipt,
  buildKotTicket,
  buildTestTicket,
  BuiltTicket,
  bytesToBase64,
  DEFAULT_FOOTER_TEXT,
  renderTicketHtml,
} from './escpos';
import { LOGO_PREVIEW_DATA_URI } from './logoBitmap';
import { assignBillNumberIfMissing } from './billCounter';
import { OrderRecord } from './salesUtils';

const STORAGE_KEY = '@schezwan_delight/printer_settings_v1';
const CONNECT_TIMEOUT_MS = 8000;
const FLUSH_DELAY_MS = 450;
const WRITE_CHUNK_BYTES = 512;
const WRITE_CHUNK_DELAY_MS = 35;

export interface PrinterSettings extends BillSettings {
  printerAddress: string;
  printerName: string;
  autoPrintKot: boolean;
  showLogoOnBill: boolean;
  shopAddress: string;
  shopPhone: string;
  gstin: string;
  footerText: string;
}

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  printerAddress: '',
  printerName: '',
  autoPrintKot: true,
  showLogoOnBill: true,
  shopAddress: '',
  shopPhone: '',
  gstin: '',
  footerText: DEFAULT_FOOTER_TEXT,
};

export interface PairedDeviceInfo {
  name: string;
  address: string;
  bonded?: boolean;
}

export interface PrintResult {
  ok: boolean;
  mode: 'bluetooth' | 'web-print' | 'unsupported';
  error?: string;
  warning?: string;
  billNumber?: number;
}

type BluetoothClassicModule = typeof import('react-native-bluetooth-classic').default;

let cachedBtModule: BluetoothClassicModule | null | undefined;
let printQueue: Promise<unknown> = Promise.resolve();

const getBluetoothModule = (): BluetoothClassicModule | null => {
  if (Platform.OS !== 'android') return null;
  if (!NativeModules || !NativeModules.RNBluetoothClassic) return null;
  if (cachedBtModule !== undefined) return cachedBtModule;

  try {
    const mod = require('react-native-bluetooth-classic');
    cachedBtModule = (mod?.default ?? mod) as BluetoothClassicModule;
    return cachedBtModule;
  } catch {
    cachedBtModule = null;
    return null;
  }
};

export const isNativeBluetoothAvailable = (): boolean => getBluetoothModule() !== null;

export const loadPrinterSettings = async (): Promise<PrinterSettings> => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRINTER_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PRINTER_SETTINGS };

    return {
      printerAddress: typeof parsed.printerAddress === 'string' ? parsed.printerAddress : '',
      printerName: typeof parsed.printerName === 'string' ? parsed.printerName : '',
      autoPrintKot: typeof parsed.autoPrintKot === 'boolean' ? parsed.autoPrintKot : true,
      showLogoOnBill: typeof parsed.showLogoOnBill === 'boolean' ? parsed.showLogoOnBill : true,
      shopAddress: typeof parsed.shopAddress === 'string' ? parsed.shopAddress : '',
      shopPhone: typeof parsed.shopPhone === 'string' ? parsed.shopPhone : '',
      gstin: typeof parsed.gstin === 'string' ? parsed.gstin : '',
      footerText:
        typeof parsed.footerText === 'string' && parsed.footerText.trim()
          ? parsed.footerText
          : DEFAULT_FOOTER_TEXT,
    };
  } catch {
    return { ...DEFAULT_PRINTER_SETTINGS };
  }
};

export const savePrinterSettings = async (
  updates: Partial<PrinterSettings>
): Promise<PrinterSettings> => {
  const current = await loadPrinterSettings();
  const next: PrinterSettings = {
    ...current,
    ...updates,
  };
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
};

export const requestBluetoothPermissions = async (): Promise<{ granted: boolean; error?: string }> => {
  if (Platform.OS !== 'android') {
    return { granted: false, error: 'Bluetooth permissions are only required on Android.' };
  }

  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version) || 0;
  if (apiLevel < 31) {
    // Legacy Android <= 11 grants BLUETOOTH/BLUETOOTH_ADMIN at install time;
    // paired (bonded) devices do not require runtime location permission.
    return { granted: true };
  }

  try {
    const result = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
    ]);

    const connectGranted =
      result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] === PermissionsAndroid.RESULTS.GRANTED;
    const scanGranted =
      result[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] === PermissionsAndroid.RESULTS.GRANTED;

    if (connectGranted && scanGranted) {
      return { granted: true };
    }

    return {
      granted: false,
      error: 'Bluetooth permission denied. Allow Nearby Devices permission in Android Settings.',
    };
  } catch {
    return {
      granted: false,
      error: 'Could not request Bluetooth permissions.',
    };
  }
};

export const isBluetoothEnabled = async (): Promise<boolean> => {
  const bt = getBluetoothModule();
  if (!bt) return false;
  try {
    return await bt.isBluetoothEnabled();
  } catch {
    return false;
  }
};

export const getPairedDevices = async (): Promise<{
  devices: PairedDeviceInfo[];
  error?: string;
}> => {
  const bt = getBluetoothModule();
  if (!bt) {
    return {
      devices: [],
      error: 'Direct Bluetooth Classic requires the installed Android APK build.',
    };
  }

  const perm = await requestBluetoothPermissions();
  if (!perm.granted) {
    return { devices: [], error: perm.error };
  }

  const enabled = await isBluetoothEnabled();
  if (!enabled) {
    return {
      devices: [],
      error: 'Bluetooth is turned off. Please enable Bluetooth on this device.',
    };
  }

  try {
    const bonded = await bt.getBondedDevices();
    const devices: PairedDeviceInfo[] = bonded.map(dev => ({
      name: dev.name || 'Unnamed Device',
      address: dev.address,
      bonded: Boolean(dev.bonded ?? true),
    }));
    return { devices };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not read paired Bluetooth devices.';
    return { devices: [], error: message };
  }
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const withTimeout = async <T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const printViaWebFallback = async (
  title: string,
  ticket: BuiltTicket,
  logoDataUri?: string
): Promise<PrintResult> => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { ok: false, mode: 'web-print', error: 'Browser print is unavailable in this environment.' };
  }

  const html = renderTicketHtml(title, ticket.plainText, logoDataUri ? { logoDataUri } : undefined);

  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (doc && iframe.contentWindow) {
      doc.open();
      doc.write(html);
      doc.close();
      await delay(150);
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1500);
      return { ok: true, mode: 'web-print' };
    }

    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  } catch {
    // Fall through to popup window fallback
  }

  try {
    const popup = window.open('', '_blank', 'width=320,height=560');
    if (!popup) {
      return {
        ok: false,
        mode: 'web-print',
        error: 'Print dialog was blocked by the browser. Allow popups to print receipts.',
      };
    }
    popup.document.open();
    popup.document.write(html);
    popup.document.close();
    popup.focus();
    setTimeout(() => {
      popup.print();
    }, 150);
    return { ok: true, mode: 'web-print' };
  } catch {
    return {
      ok: false,
      mode: 'web-print',
      error: 'Could not open browser print dialog.',
    };
  }
};

const enqueuePrint = <T>(job: () => Promise<T>): Promise<T> => {
  const next = printQueue.then(job, job);
  printQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
};

const printTicketInternal = async (
  title: string,
  ticket: BuiltTicket,
  logoDataUri?: string
): Promise<PrintResult> => {
  if (Platform.OS === 'web') {
    return printViaWebFallback(title, ticket, logoDataUri);
  }

  const bt = getBluetoothModule();
  if (!bt) {
    return {
      ok: false,
      mode: 'unsupported',
      error:
        Platform.OS === 'android'
          ? 'Direct Bluetooth printing requires the installed Android APK (not Expo Go).'
          : 'Direct Classic Bluetooth SPP printing is supported on Android APK builds.',
    };
  }

  const settings = await loadPrinterSettings();
  if (!settings.printerAddress.trim()) {
    return {
      ok: false,
      mode: 'bluetooth',
      error: 'No printer selected. Open Printer Settings to select your HOP-H58.',
    };
  }

  const perm = await requestBluetoothPermissions();
  if (!perm.granted) {
    return {
      ok: false,
      mode: 'bluetooth',
      error: perm.error || 'Bluetooth permission denied.',
    };
  }

  const enabled = await isBluetoothEnabled();
  if (!enabled) {
    return {
      ok: false,
      mode: 'bluetooth',
      error: 'Bluetooth is off. Turn on Bluetooth and retry.',
    };
  }

  let connectedDevice: Awaited<ReturnType<BluetoothClassicModule['connectToDevice']>> | null = null;
  try {
    const alreadyConnected = await bt.isDeviceConnected(settings.printerAddress).catch(() => false);
    if (alreadyConnected) {
      connectedDevice = await bt.getConnectedDevice(settings.printerAddress);
    } else {
      connectedDevice = await withTimeout(
        bt.connectToDevice(settings.printerAddress),
        CONNECT_TIMEOUT_MS,
        'Printer connection timed out. Make sure the HOP-H58 is powered on and nearby.'
      );
    }

    if (!connectedDevice) {
      return {
        ok: false,
        mode: 'bluetooth',
        error: 'Could not connect to printer. Check that it is turned on and paired.',
      };
    }

    // Send small payloads in one write; chunk larger raster payloads so cheap 58mm SPP buffers don't overflow
    const bytes = ticket.bytes;
    if (bytes.length <= WRITE_CHUNK_BYTES) {
      const wrote = await connectedDevice.write(ticket.base64, 'base64');
      if (!wrote) {
        return {
          ok: false,
          mode: 'bluetooth',
          error: 'Printer did not accept data. Check paper roll and printer status.',
        };
      }
    } else {
      for (let offset = 0; offset < bytes.length; offset += WRITE_CHUNK_BYTES) {
        const end = Math.min(offset + WRITE_CHUNK_BYTES, bytes.length);
        const chunkB64 = bytesToBase64(bytes.subarray(offset, end));
        const wrote = await connectedDevice.write(chunkB64, 'base64');
        if (!wrote) {
          return {
            ok: false,
            mode: 'bluetooth',
            error: 'Printer stopped accepting data mid-print. Check paper roll and battery.',
          };
        }
        if (end < bytes.length) {
          await delay(WRITE_CHUNK_DELAY_MS);
        }
      }
    }

    // Allow the HOP-H58 serial buffer to finish flushing before closing the socket
    await delay(FLUSH_DELAY_MS);
    return { ok: true, mode: 'bluetooth' };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    const friendly =
      rawMsg.toLowerCase().includes('timeout')
        ? rawMsg
        : rawMsg.toLowerCase().includes('read failed') || rawMsg.toLowerCase().includes('socket')
          ? 'Printer appears offline or out of range. Power on HOP-H58 and retry.'
          : rawMsg || 'Failed to print ticket.';
    return { ok: false, mode: 'bluetooth', error: friendly };
  } finally {
    if (connectedDevice) {
      try {
        await connectedDevice.disconnect();
      } catch {
        // Ignore disconnect errors after flushing
      }
    }
  }
};

export const printKot = (order: OrderRecord): Promise<PrintResult> =>
  enqueuePrint(async () => {
    const ticket = buildKotTicket(order);
    return printTicketInternal(`KOT - ${order.table_id || 'Order'}`, ticket);
  });

export const printBill = (order: OrderRecord): Promise<PrintResult> =>
  enqueuePrint(async () => {
    let orderForReceipt = order;
    let assignedBillNumber: number | undefined;
    let warning: string | undefined;

    try {
      const assignment = await assignBillNumberIfMissing(order);
      assignedBillNumber = assignment.billNumber;
      orderForReceipt = {
        ...order,
        bill_number: assignment.billNumber,
        bill_date: assignment.billDate,
      };
    } catch (err) {
      const reason = err instanceof Error && err.message ? ` (${err.message})` : '';
      warning = `Bill printed without a sequential Bill No — counter unavailable or offline${reason}.`;
    }

    const settings = await loadPrinterSettings();
    const ticket = buildBillReceipt(orderForReceipt, settings);
    const logoUri = settings.showLogoOnBill ? LOGO_PREVIEW_DATA_URI : undefined;
    const result = await printTicketInternal(
      `Bill - ${orderForReceipt.table_id || 'Order'}`,
      ticket,
      logoUri
    );
    return {
      ...result,
      ...(assignedBillNumber !== undefined ? { billNumber: assignedBillNumber } : {}),
      ...(warning ? { warning } : {}),
    };
  });

export const printTestTicket = (): Promise<PrintResult> =>
  enqueuePrint(async () => {
    const settings = await loadPrinterSettings();
    const ticket = buildTestTicket(settings.printerName || undefined, settings);
    const logoUri = settings.showLogoOnBill ? LOGO_PREVIEW_DATA_URI : undefined;
    return printTicketInternal('Printer Test - Schezwan Delight', ticket, logoUri);
  });
