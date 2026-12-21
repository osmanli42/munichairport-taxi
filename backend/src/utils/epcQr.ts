import QRCode from 'qrcode';

// EPC069-12 "GiroCode": banking apps read recipient, IBAN, amount and reference from it.

export function isValidIban(raw: string): boolean {
  const iban = raw.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  let rest = 0;
  for (const ch of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of parseInt(ch, 36).toString()) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** Returns null when the data would not make a valid transfer; the invoice then has no QR code. */
export function epcPayload(o: { name: string; iban: string; bic?: string; amount: number; reference: string }): string | null {
  const iban = (o.iban || '').replace(/\s/g, '').toUpperCase();
  const bic = (o.bic || '').replace(/\s/g, '').toUpperCase();
  const name = (o.name || '').replace(/\s+/g, ' ').trim().slice(0, 70);
  const amount = Math.round(Number(o.amount) * 100) / 100;
  if (!name || !isValidIban(iban) || !(amount >= 0.01 && amount <= 999999999.99)) return null;
  return [
    'BCD', '002', '1', 'SCT',
    /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(bic) ? bic : '',
    name, iban, `EUR${amount.toFixed(2)}`,
    '', '', // purpose code, structured reference
    o.reference.replace(/\s+/g, ' ').trim().slice(0, 140),
  ].join('\n');
}

/** Draws the code as vector squares, so it stays sharp in print. */
export function drawQr(doc: PDFKit.PDFDocument, payload: string, x: number, y: number, size: number): void {
  const { modules } = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const m = size / modules.size;
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (!modules.get(row, col)) continue;
      // Join neighbouring modules, otherwise viewers show hairlines between them.
      let end = col;
      while (end + 1 < modules.size && modules.get(row, end + 1)) end++;
      doc.rect(x + col * m, y + row * m, (end - col + 1) * m, m);
      col = end;
    }
  }
  doc.fill('#000000');
}
