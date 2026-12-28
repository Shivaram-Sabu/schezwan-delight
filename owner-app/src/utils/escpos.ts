import {
  formatBillNumber,
  formatOrderTime,
  OrderRecord,
  parseOrderDate,
  parseOrderItems,
} from './salesUtils';
import {
  LOGO_HEIGHT_PX,
  LOGO_RASTER_BASE64,
  LOGO_WIDTH_BYTES,
  LOGO_WIDTH_PX,
} from './logoBitmap';

export const PAPER_WIDTH = 32; // 58mm Font A normal
export const DOUBLE_WIDTH = 16; // 58mm double-width + double-height
export const DEFAULT_FOOTER_TEXT = 'Thank you! Visit Again';

// Standard 58mm thermal head width is 384 dots (48 bytes/row).
// Adjust PAPER_DOT_WIDTH if your specific HOP-H58 roll prints slightly left or right.
export const PAPER_DOT_WIDTH = 384;
// Left-only white padding keeps the 192px (24-byte) logo centered at 96 dots left/right
// while emitting 36 bytes/row instead of 48 (25% smaller Bluetooth payload, no right-edge clipping).
export const LOGO_LEFT_PAD_BYTES = Math.max(
  0,
  Math.floor((PAPER_DOT_WIDTH - LOGO_WIDTH_PX) / 2 / 8)
);

export interface BillSettings {
  shopAddress?: string;
  shopPhone?: string;
  gstin?: string;
  footerText?: string;
  showLogoOnBill?: boolean;
}

export interface BuiltTicket {
  bytes: Uint8Array;
  base64: string;
  plainText: string;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Pure-JS Uint8Array -> Base64 encoder (safe on Hermes without Node Buffer).
 */
export const bytesToBase64 = (bytes: Uint8Array): string => {
  let result = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < len;
    const hasC = i + 2 < len;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;

    const triplet = (a << 16) | (b << 8) | c;
    result += BASE64_CHARS[(triplet >> 18) & 63];
    result += BASE64_CHARS[(triplet >> 12) & 63];
    result += hasB ? BASE64_CHARS[(triplet >> 6) & 63] : '=';
    result += hasC ? BASE64_CHARS[triplet & 63] : '=';
  }
  return result;
};

/**
 * Pure-JS Base64 -> Uint8Array decoder (safe on Hermes without Node Buffer).
 */
export const base64ToBytes = (b64: string): Uint8Array => {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  let padding = 0;
  if (len >= 1 && clean[len - 1] === '=') padding += 1;
  if (len >= 2 && clean[len - 2] === '=') padding += 1;

  const byteLen = Math.max(0, Math.floor((len * 3) / 4) - padding);
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const c1 = BASE64_CHARS.indexOf(clean[i]);
    const c2 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 3]);

    const triplet = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    if (outIdx < byteLen) out[outIdx++] = (triplet >> 16) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = (triplet >> 8) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = triplet & 0xff;
  }

  return out;
};

let cachedRasterBytes: Uint8Array | null = null;

/**
 * Builds banded ESC/POS raster bit image commands (`GS v 0`) for the pre-baked 1-bit logo.
 * Explicitly brackets the bands with `ESC a 0` (left) and `ESC a 1` (center) and prepends
 * `LOGO_LEFT_PAD_BYTES` of white dots to every row so the logo centers identically across
 * printers that honor OR ignore `ESC a 1` for raster images.
 */
export const buildRasterLogoCommands = (bandHeight = 16): Uint8Array => {
  if (!cachedRasterBytes) {
    cachedRasterBytes = base64ToBytes(LOGO_RASTER_BASE64);
  }

  const widthBytes = LOGO_WIDTH_BYTES;
  const padBytes = LOGO_LEFT_PAD_BYTES;
  const paddedWidthBytes = padBytes + widthBytes;
  const totalHeight = LOGO_HEIGHT_PX;
  const xL = paddedWidthBytes & 0xff;
  const xH = (paddedWidthBytes >> 8) & 0xff;

  const chunks: number[] = [];

  // Force left alignment before raster bands to prevent double-shifting
  chunks.push(0x1b, 0x61, 0x00); // ESC a 0

  for (let y = 0; y < totalHeight; y += bandHeight) {
    const rowsInBand = Math.min(bandHeight, totalHeight - y);
    const yL = rowsInBand & 0xff;
    const yH = (rowsInBand >> 8) & 0xff;

    // GS v 0 m xL xH yL yH d1...dk (m = 0 normal density)
    chunks.push(0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH);

    for (let row = 0; row < rowsInBand; row++) {
      for (let p = 0; p < padBytes; p++) {
        chunks.push(0x00);
      }
      const rowStart = (y + row) * widthBytes;
      const rowEnd = rowStart + widthBytes;
      for (let i = rowStart; i < rowEnd; i++) {
        chunks.push(cachedRasterBytes[i]);
      }
    }
  }

  // Restore center alignment so header text stays centered below the logo
  chunks.push(0x1b, 0x61, 0x01); // ESC a 1

  return new Uint8Array(chunks);
};

/**
 * Converts text to safe printable ASCII for 58mm ESC/POS thermal printers.
 */
export const sanitizeAscii = (input: string): string => {
  if (!input) return '';
  return String(input)
    .replace(/₹/g, 'Rs.')
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—−‐‑]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[•·]/g, '.')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
};

/**
 * Word-wraps sanitized text to maxWidth characters without splitting words unnecessarily.
 */
export const wrapText = (input: string, maxWidth: number = PAPER_WIDTH): string[] => {
  const clean = sanitizeAscii(input);
  if (!clean) return [];
  if (clean.length <= maxWidth) return [clean];

  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxWidth) {
      if (current) {
        lines.push(current);
        current = '';
      }
      let remaining = word;
      while (remaining.length > maxWidth) {
        lines.push(remaining.slice(0, maxWidth));
        remaining = remaining.slice(maxWidth);
      }
      current = remaining;
      continue;
    }

    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxWidth) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines;
};

/**
 * Aligns left and right columns within the specified line width, wrapping left text if needed.
 */
export const formatLeftRight = (
  left: string,
  right: string,
  width: number = PAPER_WIDTH
): string[] => {
  const cleanLeft = sanitizeAscii(left);
  const cleanRight = sanitizeAscii(right);

  if (!cleanRight) return wrapText(cleanLeft, width);
  if (cleanLeft.length + 1 + cleanRight.length <= width) {
    const gap = width - cleanLeft.length - cleanRight.length;
    return [`${cleanLeft}${' '.repeat(gap)}${cleanRight}`];
  }

  const wrappedLeft = wrapText(cleanLeft, width);
  const lastIdx = wrappedLeft.length - 1;
  if (lastIdx >= 0 && wrappedLeft[lastIdx].length + 1 + cleanRight.length <= width) {
    const gap = width - wrappedLeft[lastIdx].length - cleanRight.length;
    wrappedLeft[lastIdx] = `${wrappedLeft[lastIdx]}${' '.repeat(gap)}${cleanRight}`;
    return wrappedLeft;
  }

  const rightPad = Math.max(0, width - cleanRight.length);
  wrappedLeft.push(`${' '.repeat(rightPad)}${cleanRight}`);
  return wrappedLeft;
};

const centerPlainLine = (text: string, width: number = PAPER_WIDTH): string => {
  const clean = sanitizeAscii(text);
  if (clean.length >= width) return clean;
  const padLeft = Math.floor((width - clean.length) / 2);
  return `${' '.repeat(padLeft)}${clean}`;
};

const shortOrderId = (id: string): string => {
  const clean = sanitizeAscii(id || '');
  if (!clean) return '------';
  return clean.slice(-6).toUpperCase();
};

const formatMoney = (amount: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `Rs. ${safe.toFixed(2)}`;
};

class EscPosBuilder {
  private bytes: number[] = [];
  private textLines: string[] = [];
  private currentAlign: 'left' | 'center' | 'right' = 'left';

  init(): this {
    this.bytes.push(0x1b, 0x40); // ESC @
    this.currentAlign = 'left';
    return this;
  }

  align(mode: 'left' | 'center' | 'right'): this {
    const code = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    this.bytes.push(0x1b, 0x61, code); // ESC a n
    this.currentAlign = mode;
    return this;
  }

  bold(on: boolean): this {
    this.bytes.push(0x1b, 0x45, on ? 1 : 0); // ESC E n
    return this;
  }

  size(mode: 'normal' | 'doubleHeight' | 'double'): this {
    const code = mode === 'double' ? 0x11 : mode === 'doubleHeight' ? 0x01 : 0x00;
    this.bytes.push(0x1d, 0x21, code); // GS ! n
    return this;
  }

  rawBytes(data: Uint8Array): this {
    for (let i = 0; i < data.length; i++) {
      this.bytes.push(data[i]);
    }
    return this;
  }

  rasterLogo(bandHeight = 16): this {
    this.rawBytes(buildRasterLogoCommands(bandHeight));
    this.currentAlign = 'center';
    this.bytes.push(0x0a); // 1-line feed below logo
    return this;
  }

  private pushAscii(str: string): void {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      this.bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x20);
    }
  }

  line(str = ''): this {
    const safe = str === '' ? '' : str.replace(/[^\x20-\x7E]/g, '');
    this.pushAscii(safe);
    this.bytes.push(0x0a); // LF
    if (this.currentAlign === 'center') {
      this.textLines.push(centerPlainLine(safe, PAPER_WIDTH));
    } else if (this.currentAlign === 'right') {
      const pad = Math.max(0, PAPER_WIDTH - safe.length);
      this.textLines.push(`${' '.repeat(pad)}${safe}`);
    } else {
      this.textLines.push(safe);
    }
    return this;
  }

  wrappedLines(text: string, width: number = PAPER_WIDTH): this {
    const parts = wrapText(text, width);
    for (const part of parts) {
      this.line(part);
    }
    return this;
  }

  divider(char = '-'): this {
    return this.line(char.repeat(PAPER_WIDTH));
  }

  feed(lines = 4): this {
    this.bytes.push(0x1b, 0x64, lines); // ESC d n
    for (let i = 0; i < lines; i++) {
      this.textLines.push('');
    }
    return this;
  }

  build(): BuiltTicket {
    const data = new Uint8Array(this.bytes);
    return {
      bytes: data,
      base64: bytesToBase64(data),
      plainText: this.textLines.join('\n'),
    };
  }
}

const formatItemMeta = (portion?: string, orderType?: string): string => {
  const parts: string[] = [];
  if (portion && typeof portion === 'string' && portion.trim()) {
    parts.push(sanitizeAscii(portion));
  }
  if (orderType && typeof orderType === 'string' && orderType.trim()) {
    const lower = orderType.trim().toLowerCase();
    parts.push(lower === 'parcel' ? 'Parcel' : lower === 'dine-in' ? 'Dine-in' : sanitizeAscii(orderType));
  }
  return parts.join(' | ');
};

/**
 * Kitchen Order Ticket (KOT) — 58mm thermal, text-only (no logo), with item prices and total.
 */
export const buildKotTicket = (order: OrderRecord): BuiltTicket => {
  const b = new EscPosBuilder();
  const orderDate = parseOrderDate(order);
  const timeStr = orderDate ? formatOrderTime(orderDate, true) ?? '' : 'Time N/A';
  const items = parseOrderItems(order.items_json);
  const rawTotal = Number(order.wave_total);
  const grandTotal = Number.isFinite(rawTotal) ? rawTotal : 0;
  const customerNote = order.notes?.trim() || '';
  const wokNote = order.wok_notes?.trim() || '';
  const showWokNote = !!wokNote && wokNote !== customerNote;

  b.init();
  b.align('center').bold(true).size('double').line('KOT');
  b.wrappedLines(order.table_id || 'TABLE', DOUBLE_WIDTH);
  b.size('normal').bold(false);

  const billNoLabel = formatBillNumber(order.bill_number);

  b.align('left');
  b.divider('-');
  if (billNoLabel) {
    b.bold(true).line(`Bill No: ${billNoLabel}`).bold(false);
  }
  for (const l of formatLeftRight(`#${shortOrderId(order.id)}`, timeStr, PAPER_WIDTH)) {
    b.line(l);
  }
  b.divider('=');

  if (items.length === 0) {
    b.line('(No items listed)');
  } else {
    for (const food of items) {
      const qty = Number(food?.qty) || 0;
      const name = typeof food?.name === 'string' && food.name.trim() ? food.name.trim() : 'Unnamed item';
      const rawPrice: unknown = food?.price;
      const hasPrice =
        rawPrice !== undefined &&
        rawPrice !== null &&
        (typeof rawPrice === 'number' || (typeof rawPrice === 'string' && rawPrice.trim() !== '')) &&
        Number.isFinite(Number(rawPrice));
      const amountStr = hasPrice ? formatMoney(Number(rawPrice) * (qty || 1)) : '';

      b.bold(true);
      for (const l of formatLeftRight(`${qty}x ${name}`, amountStr, PAPER_WIDTH)) {
        b.line(l);
      }
      b.bold(false);

      const meta = formatItemMeta(food?.portion, food?.orderType);
      if (meta) {
        b.wrappedLines(`  (${meta})`, PAPER_WIDTH);
      }
    }
  }

  b.divider('-');
  b.bold(true);
  for (const l of formatLeftRight('TOTAL', formatMoney(grandTotal), PAPER_WIDTH)) {
    b.line(l);
  }
  b.bold(false);

  if (customerNote) {
    b.divider('=');
    b.align('center').bold(true).line('*** SPECIAL INSTRUCTIONS ***');
    b.align('left').wrappedLines(customerNote, PAPER_WIDTH).bold(false);
    b.divider('=');
  } else {
    b.divider('-');
  }

  if (showWokNote) {
    b.bold(true).wrappedLines(`NOTE: ${wokNote}`, PAPER_WIDTH).bold(false);
    b.divider('-');
  }

  b.feed(4);
  return b.build();
};

/**
 * Customer Bill / Receipt — 58mm thermal, uses order.wave_total as source of truth.
 */
export const buildBillReceipt = (order: OrderRecord, settings?: BillSettings): BuiltTicket => {
  const b = new EscPosBuilder();
  const orderDate = parseOrderDate(order);
  const timeStr = orderDate ? formatOrderTime(orderDate, true) ?? '' : 'Time N/A';
  const items = parseOrderItems(order.items_json);
  const rawTotal = Number(order.wave_total);
  const grandTotal = Number.isFinite(rawTotal) ? rawTotal : 0;

  const shopAddress = settings?.shopAddress?.trim() || '';
  const shopPhone = settings?.shopPhone?.trim() || '';
  const gstin = settings?.gstin?.trim() || '';
  const footerText = settings?.footerText?.trim() || DEFAULT_FOOTER_TEXT;

  b.init();
  if (settings?.showLogoOnBill !== false) {
    b.rasterLogo(16);
  }
  b.align('center').bold(true).size('normal').line('SCHEZWAN DELIGHT').bold(false);

  if (shopAddress) b.wrappedLines(shopAddress, PAPER_WIDTH);
  if (shopPhone) b.wrappedLines(`Ph: ${shopPhone}`, PAPER_WIDTH);
  if (gstin) b.wrappedLines(`GSTIN: ${gstin}`, PAPER_WIDTH);

  b.divider('-');
  b.bold(true).line('BILL / RECEIPT').bold(false);

  const billNoLabel = formatBillNumber(order.bill_number);

  b.align('left');
  if (billNoLabel) {
    b.bold(true).line(`Bill No: ${billNoLabel}`).bold(false);
  }
  for (const l of formatLeftRight(order.table_id || 'Table', `#${shortOrderId(order.id)}`, PAPER_WIDTH)) {
    b.line(l);
  }
  b.wrappedLines(timeStr, PAPER_WIDTH);
  b.divider('-');

  for (const l of formatLeftRight('Item', 'Amount', PAPER_WIDTH)) {
    b.bold(true).line(l).bold(false);
  }
  b.divider('-');

  if (items.length === 0) {
    b.line('(No items listed)');
  } else {
    for (const food of items) {
      const qty = Number(food?.qty) || 0;
      const name = typeof food?.name === 'string' && food.name.trim() ? food.name.trim() : 'Unnamed item';
      const rawPrice: unknown = food?.price;
      const hasPrice =
        rawPrice !== undefined &&
        rawPrice !== null &&
        (typeof rawPrice === 'number' || (typeof rawPrice === 'string' && rawPrice.trim() !== '')) &&
        Number.isFinite(Number(rawPrice));
      const amountStr = hasPrice ? formatMoney(Number(rawPrice) * (qty || 1)) : '';

      for (const l of formatLeftRight(`${qty}x ${name}`, amountStr, PAPER_WIDTH)) {
        b.line(l);
      }

      const meta = formatItemMeta(food?.portion, food?.orderType);
      if (meta) {
        b.wrappedLines(`  (${meta})`, PAPER_WIDTH);
      }
    }
  }

  b.divider('=');
  b.bold(true).size('doubleHeight');
  for (const l of formatLeftRight('TOTAL', formatMoney(grandTotal), PAPER_WIDTH)) {
    b.line(l);
  }
  b.size('normal').bold(false);
  b.divider('=');

  b.align('center').wrappedLines(footerText, PAPER_WIDTH);
  b.feed(4);
  return b.build();
};

/**
 * Diagnostic Test Ticket — checks width, alignment, and currency rendering on 58mm paper.
 */
export const buildTestTicket = (printerName?: string, settings?: BillSettings): BuiltTicket => {
  const b = new EscPosBuilder();
  const nowStr = formatOrderTime(new Date(), true) ?? new Date().toLocaleString();
  const footerText = settings?.footerText?.trim() || DEFAULT_FOOTER_TEXT;

  b.init();
  if (settings?.showLogoOnBill !== false) {
    b.rasterLogo(16);
  }
  b.align('center').bold(true).line('SCHEZWAN DELIGHT').bold(false);
  b.line('Printer Test OK');
  b.bold(true).line('Bill No: #001 (TEST)').bold(false);
  if (printerName && printerName.trim()) {
    b.wrappedLines(`Printer: ${printerName.trim()}`, PAPER_WIDTH);
  }
  b.wrappedLines(nowStr, PAPER_WIDTH);
  b.divider('-');
  b.align('left');
  b.line('12345678901234567890123456789012');
  for (const l of formatLeftRight('Sample Total', 'Rs. 270.00', PAPER_WIDTH)) {
    b.bold(true).line(l).bold(false);
  }
  b.divider('-');
  b.align('center').wrappedLines(footerText, PAPER_WIDTH);
  b.feed(4);
  return b.build();
};

const escapeHtml = (str: string): string =>
  str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export interface RenderTicketHtmlOptions {
  logoDataUri?: string;
}

/**
 * Renders a compact 58mm monospace HTML ticket for web printing / preview fallback.
 */
export const renderTicketHtml = (
  title: string,
  plainText: string,
  options?: RenderTicketHtmlOptions
): string => {
  const logoHtml = options?.logoDataUri
    ? `<div style="width:100%;text-align:center;margin:0 0 6px 0;"><img class="logo" src="${escapeHtml(options.logoDataUri)}" alt="Logo" /></div>`
    : '';

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: 58mm auto; margin: 0; }
    body {
      box-sizing: border-box;
      margin: 0 auto;
      padding: 4mm 2mm;
      width: 58mm;
      font-family: 'Courier New', Courier, monospace;
      font-size: 11px;
      line-height: 1.3;
      color: #000;
      background: #fff;
    }
    .logo {
      display: block;
      margin: 0 auto;
      max-width: 140px;
      width: 140px;
      height: auto;
      image-rendering: pixelated;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: inherit;
      font-size: inherit;
    }
  </style>
</head>
<body>
  ${logoHtml}
  <pre>${escapeHtml(plainText)}</pre>
</body>
</html>`;
};
