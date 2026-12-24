import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

// The reader comes from our own server, not from the internet. Loaded only when somebody opens the camera.
prepareZXingModule({ overrides: { locateFile: (p: string, prefix: string) => (p.endsWith('.wasm') ? wasmUrl : prefix + p) } });

export interface Found {
  code: string;
  /** A shop barcode (EAN or UPC): always the item, never a serial number. */
  product: boolean;
  /** Top and bottom in the picture. */
  top: number; bottom: number;
}
// ITF and Codabar are left out: they are not on stock, and are easily misread from half a barcode.
const OPTIONS: ReaderOptions = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'Code93', 'QRCode', 'DataMatrix'], maxNumberOfSymbols: 12, tryHarder: true };

export async function findCodes(img: ImageData): Promise<Found[]> {
  const seen = new Map<string, Found>();
  for (const r of await readBarcodes(img, OPTIONS)) {
    const code = r.text.trim().toUpperCase();
    if (!r.isValid || !code || code.length > 100 || seen.has(code)) continue;
    const ys = [r.position.topLeft.y, r.position.topRight.y, r.position.bottomLeft.y, r.position.bottomRight.y];
    seen.set(code, { code, product: /^(EAN|UPC)/i.test(r.format), top: Math.min(...ys), bottom: Math.max(...ys) });
  }
  return [...seen.values()];
}

/** Codes in a photo from the phone's camera app. */
export async function codesInPhoto(file: Blob) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return findCodes(g.getImageData(0, 0, c.width, c.height));
}
