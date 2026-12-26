/**
 * Client-side Web Bluetooth ESC/POS thermal printer manager.
 * Uses singleton state so the POS header, ReceiptModal, and Receipt Settings editor
 * all share the same active printer connection.
 */

export const THERMAL_PRINTER_SERVICE_UUIDS: string[] = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard POS thermal printers (Epson/Xprinter/Rongta/Sunmi)
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Star/common BLE thermal printers
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip ISSC transparent UART
  '0000ff00-0000-1000-8000-00805f9b34fb', // Common Chinese 58mm/80mm BLE printers
  '0000fff0-0000-1000-8000-00805f9b34fb', // Common BLE serial thermal printers
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / transparent BLE UART
  '0000fee7-0000-1000-8000-00805f9b34fb', // Tencent / portable pocket printers
  '0000ae30-0000-1000-8000-00805f9b34fb', // Cat/portable thermal printers
];

const LAST_PRINTER_STORAGE_KEY = 'gavii_last_bt_printer_name';
const DEFAULT_CHUNK_SIZE = 100; // Safe BLE MTU payload size for broad Android/Windows/macOS compatibility

interface BluetoothCharacteristicLike {
  properties?: {
    write?: boolean;
    writeWithoutResponse?: boolean;
  };
  writeValue?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
}

interface BluetoothServiceLike {
  getCharacteristics: () => Promise<BluetoothCharacteristicLike[]>;
}

interface BluetoothGattServerLike {
  connected: boolean;
  connect: () => Promise<BluetoothGattServerLike>;
  disconnect: () => void;
  getPrimaryServices: () => Promise<BluetoothServiceLike[]>;
  getPrimaryService: (uuid: string) => Promise<BluetoothServiceLike>;
}

interface BluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: BluetoothGattServerLike;
  addEventListener: (event: string, listener: () => void) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

interface NavigatorBluetoothLike {
  requestDevice: (options: {
    acceptAllDevices?: boolean;
    optionalServices?: string[];
  }) => Promise<BluetoothDeviceLike>;
}

export type BluetoothPrinterStatus =
  | 'unsupported'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'printing'
  | 'error';

export interface BluetoothPrinterState {
  supported: boolean;
  status: BluetoothPrinterStatus;
  deviceName: string | null;
  lastSavedDeviceName: string | null;
  errorMessage: string | null;
}

type Listener = (state: BluetoothPrinterState) => void;

function getBluetoothApi(): NavigatorBluetoothLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as { bluetooth?: NavigatorBluetoothLike };
  if (!nav.bluetooth || typeof nav.bluetooth.requestDevice !== 'function') {
    return null;
  }
  return nav.bluetooth;
}

function readSavedPrinterName(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(LAST_PRINTER_STORAGE_KEY);
    return val && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

function savePrinterName(name: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (name && name.trim()) {
      window.localStorage.setItem(LAST_PRINTER_STORAGE_KEY, name.trim());
    } else {
      window.localStorage.removeItem(LAST_PRINTER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

let activeDevice: BluetoothDeviceLike | null = null;
let activeCharacteristic: BluetoothCharacteristicLike | null = null;
const listeners = new Set<Listener>();

const initialSupported = getBluetoothApi() !== null;

let state: BluetoothPrinterState = {
  supported: initialSupported,
  status: initialSupported ? 'disconnected' : 'unsupported',
  deviceName: null,
  lastSavedDeviceName: readSavedPrinterName(),
  errorMessage: null,
};

function emit(patch: Partial<BluetoothPrinterState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener(state);
  }
}

function handleDeviceDisconnected() {
  activeCharacteristic = null;
  emit({
    status: state.supported ? 'disconnected' : 'unsupported',
    deviceName: null,
  });
}

async function resolveWritableCharacteristic(
  server: BluetoothGattServerLike,
): Promise<BluetoothCharacteristicLike> {
  // First try known thermal printer service UUIDs explicitly
  for (const uuid of THERMAL_PRINTER_SERVICE_UUIDS) {
    try {
      const service = await server.getPrimaryService(uuid);
      const chars = await service.getCharacteristics();
      const writable = chars.find(
        (c) => Boolean(c.properties?.writeWithoutResponse || c.properties?.write),
      );
      if (writable) return writable;
    } catch {
      // Service not advertised on this device; continue probing
    }
  }

  // Fallback: inspect all available primary services
  const allServices = await server.getPrimaryServices();
  for (const service of allServices) {
    try {
      const chars = await service.getCharacteristics();
      const writable = chars.find(
        (c) => Boolean(c.properties?.writeWithoutResponse || c.properties?.write),
      );
      if (writable) return writable;
    } catch {
      // Continue
    }
  }

  throw new Error(
    'Printer terhubung, tetapi karakteristik tulis ESC/POS tidak ditemukan. Pastikan perangkat adalah printer thermal BLE yang kompatibel.',
  );
}

function formatBluetoothError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('user cancelled') || lower.includes('canceled')) {
    return 'Pemilihan printer Bluetooth dibatalkan.';
  }
  if (lower.includes('bluetooth adapter not available') || lower.includes('powered off')) {
    return 'Bluetooth perangkat belum aktif. Nyalakan Bluetooth lalu coba lagi.';
  }
  if (lower.includes('not supported') || lower.includes('web bluetooth')) {
    return 'Browser ini belum mendukung Web Bluetooth. Gunakan Chrome/Edge atau tombol Cetak Browser.';
  }
  return raw || 'Gagal terhubung ke printer Bluetooth.';
}

export function getBluetoothPrinterState(): BluetoothPrinterState {
  const supported = getBluetoothApi() !== null;
  if (supported !== state.supported) {
    state = {
      ...state,
      supported,
      status: supported ? (activeCharacteristic ? 'connected' : 'disconnected') : 'unsupported',
    };
  }
  return state;
}

export function subscribeBluetoothPrinter(listener: Listener): () => void {
  listeners.add(listener);
  listener(getBluetoothPrinterState());
  return () => {
    listeners.delete(listener);
  };
}

export function isBluetoothPrintingSupported(): boolean {
  return getBluetoothApi() !== null;
}

export async function connectBluetoothPrinter(): Promise<boolean> {
  const bt = getBluetoothApi();
  if (!bt) {
    emit({
      supported: false,
      status: 'unsupported',
      errorMessage:
        'Web Bluetooth hanya didukung di Chrome / Edge / Opera melalui HTTPS atau localhost. Gunakan Cetak Browser sebagai alternatif.',
    });
    return false;
  }

  emit({ status: 'connecting', errorMessage: null });

  try {
    const device = await bt.requestDevice({
      acceptAllDevices: true,
      optionalServices: THERMAL_PRINTER_SERVICE_UUIDS,
    });

    if (!device.gatt) {
      throw new Error('Perangkat Bluetooth yang dipilih tidak menyediakan layanan GATT.');
    }

    if (activeDevice && activeDevice.id !== device.id && activeDevice.removeEventListener) {
      activeDevice.removeEventListener('gattserverdisconnected', handleDeviceDisconnected);
    }

    activeDevice = device;
    device.addEventListener('gattserverdisconnected', handleDeviceDisconnected);

    const server = await device.gatt.connect();
    const characteristic = await resolveWritableCharacteristic(server);
    activeCharacteristic = characteristic;

    const resolvedName = device.name?.trim() || 'Printer Thermal Bluetooth';
    savePrinterName(resolvedName);
    emit({
      supported: true,
      status: 'connected',
      deviceName: resolvedName,
      lastSavedDeviceName: resolvedName,
      errorMessage: null,
    });
    return true;
  } catch (err) {
    const msg = formatBluetoothError(err);
    emit({
      status: activeCharacteristic ? 'connected' : 'error',
      errorMessage: msg,
    });
    return false;
  }
}

export function disconnectBluetoothPrinter(): void {
  try {
    if (activeDevice?.gatt?.connected) {
      activeDevice.gatt.disconnect();
    }
  } catch {
    // Ignore disconnect errors
  } finally {
    activeCharacteristic = null;
    emit({
      status: state.supported ? 'disconnected' : 'unsupported',
      deviceName: null,
      errorMessage: null,
    });
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeChunk(char: BluetoothCharacteristicLike, chunk: Uint8Array): Promise<void> {
  // Ensure we pass a clean ArrayBuffer-backed copy compatible with BufferSource
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);

  if (char.properties?.writeWithoutResponse && typeof char.writeValueWithoutResponse === 'function') {
    await char.writeValueWithoutResponse(copy);
    return;
  }
  if (char.properties?.write && typeof char.writeValueWithResponse === 'function') {
    await char.writeValueWithResponse(copy);
    return;
  }
  if (typeof char.writeValue === 'function') {
    await char.writeValue(copy);
    return;
  }
  throw new Error('Karakteristik printer Bluetooth tidak mendukung perintah tulis.');
}

export async function printEscPosViaBluetooth(payload: Uint8Array): Promise<void> {
  if (!getBluetoothApi()) {
    throw new Error('Browser ini tidak mendukung cetak Bluetooth langsung. Gunakan Chrome/Edge atau tombol Cetak Browser.');
  }

  // Reconnect if user previously picked a device in this session and GATT dropped
  if (!activeCharacteristic) {
    if (activeDevice?.gatt) {
      emit({ status: 'connecting', errorMessage: null });
      const server = await activeDevice.gatt.connect();
      activeCharacteristic = await resolveWritableCharacteristic(server);
      emit({
        status: 'connected',
        deviceName: activeDevice.name?.trim() || 'Printer Thermal Bluetooth',
      });
    } else {
      const ok = await connectBluetoothPrinter();
      if (!ok || !activeCharacteristic) {
        throw new Error(state.errorMessage || 'Hubungkan printer Bluetooth terlebih dahulu.');
      }
    }
  }

  const char = activeCharacteristic;
  emit({ status: 'printing', errorMessage: null });

  try {
    for (let offset = 0; offset < payload.byteLength; offset += DEFAULT_CHUNK_SIZE) {
      const end = Math.min(offset + DEFAULT_CHUNK_SIZE, payload.byteLength);
      await writeChunk(char, payload.subarray(offset, end));
      await sleep(18);
    }
    emit({ status: 'connected', errorMessage: null });
  } catch (err) {
    const msg = formatBluetoothError(err);
    activeCharacteristic = null;
    emit({ status: 'error', deviceName: null, errorMessage: msg });
    throw new Error(msg);
  }
}
