import { useEffect, useState } from 'react';
import {
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothPrinterState,
  printEscPosViaBluetooth,
  subscribeBluetoothPrinter,
  type BluetoothPrinterState,
} from './bluetoothPrinter.ts';

export function useBluetoothPrinter() {
  const [state, setState] = useState<BluetoothPrinterState>(() => getBluetoothPrinterState());

  useEffect(() => {
    return subscribeBluetoothPrinter(setState);
  }, []);

  return {
    ...state,
    connect: connectBluetoothPrinter,
    disconnect: disconnectBluetoothPrinter,
    printBytes: printEscPosViaBluetooth,
  };
}
