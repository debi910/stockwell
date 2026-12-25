import QRCode from 'qrcode';
import type { Books } from './books';
import { VOUCHER_TYPES, type VoucherType } from './books';
import { amountInWords, formatINR } from '../core/money';
import { ddmmyyyy, shortDate, todayISO } from '../core/dates';
import { STATES } from '../core/gst';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function upiLink(upiId: string, payee: string, amountPaise: number, note: string) {
  const p = new URLSearchParams({ pa: upiId, pn: payee, am: (amountPaise / 100).toFixed(2), cu: 'INR', tn: note });
  return `upi://pay?${p.toString()}`;
}

export type BillPaper = 'a4' | 'a5' | '80mm' | '58mm';
export const BILL_PAPERS: BillPaper[] = ['a4', 'a5', '80mm', '58mm'];

/** Printable tax invoice: A4 or A5 (half sheet), or a thermal roll (80 mm or 58 mm) as the company chooses (or as asked for this print).
 *  Opened in a window and printed, or saved as PDF by the desktop app. */
export async function invoiceHtml(books: Books, voucherId: number, paper?: BillPaper): Promise<string> {
  const v = books.voucher(voucherId) as ReturnType<Books['voucher']> & Record<string, any>;
  const c = books.company();
  const party = v.party_id ? books.ledger(v.party_id) : null;
  const lines = v.lines as Record<string, any>[];
  const taxLines = (v.taxLines ?? []) as Record<string, any>[];
  const charges = (v.charges ?? []) as Record<string, any>[];
  // Only nil-rated, exempt or non-GST goods: a bill of supply (Rule 49), not a tax invoice. A mixed bill stays a tax invoice (Rule 46A).
  const untaxed = v.type === 'sales' && [...lines, ...taxLines].length > 0 && [...lines, ...taxLines].every((l) => !(l.gst_rate > 0));
  const title = (v.optional ? 'OPTIONAL · ' : '') + (v.type === 'sales' ? (untaxed ? 'BILL OF SUPPLY' : 'TAX INVOICE') : v.type === 'delivery_note' ? 'DELIVERY CHALLAN' : VOUCHER_TYPES[v.type as VoucherType].label.toUpperCase());
  const showMrp = lines.some((l) => l.mrp > 0);
  let qr = '';
  if (c.upi_id && v.type === 'sales' && v.total > 0) {
    // A vector image: sharp on paper, and made the same way on the PC and in the cloud (which has no canvas).
    const svg = await QRCode.toString(upiLink(c.upi_id, c.name, v.total, `Bill ${v.number}`), { type: 'svg', margin: 1, width: 220 });
    qr = `data:image/svg+xml;base64,${btoa(svg)}`;
  }
  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of [...lines, ...taxLines]) {
    const r = byRate.get(l.gst_rate) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += l.taxable; r.cgst += l.cgst; r.sgst += l.sgst; r.igst += l.igst;
    byRate.set(l.gst_rate, r);
  }
  const intra = !!v.intra;
  // A credit or debit note names the invoice it changes, with that invoice's date (Rule 53(1A)(g)).
  const against = (v.type === 'credit_note' || v.type === 'debit_note') && v.ref_no
    ? books.db.prepare(`SELECT date FROM vouchers WHERE type=? AND number=? AND party_id=? AND cancelled=0 ORDER BY id LIMIT 1`)
      .get(v.type === 'credit_note' ? 'sales' : 'purchase', v.ref_no, v.party_id) as { date: string } | undefined
    : undefined;
  const ref = v.ref_no ? (against ? `Against invoice ${esc(v.ref_no)} dated ${ddmmyyyy(against.date)}` : `Ref: ${esc(v.ref_no)}`) : '';
  const pos = `${esc(STATES[v.place_of_supply] ?? '')} (${esc(v.place_of_supply)})`;
  const reverseCharge = v.type === 'sales' && !untaxed ? 'Tax payable on reverse charge: No' : '';
  const rows = lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td>${esc(l.item_name)}${l.batch_no ? `<div class="sub">Batch ${esc(l.batch_no)}${l.expiry_date ? ` · Exp ${esc(shortDate(l.expiry_date))}` : ''}</div>` : ''}</td>
      <td class="c">${esc(l.hsn)}</td>
      ${showMrp ? `<td class="r">${l.mrp ? formatINR(l.mrp) : ''}</td>` : ''}
      <td class="r">${l.alt_qty ? `${esc(l.alt_qty)} ${esc(l.alt_unit)}<div class="sub">${esc(l.qty)} ${esc(l.unit)}</div>` : `${esc(l.qty)} ${esc(l.unit)}`}${l.free_qty ? `<div class="sub">+${esc(l.free_qty)} free</div>` : ''}</td>
      <td class="r">${l.alt_qty ? `${formatINR(Math.round(l.rate * l.alt_conv))}<div class="sub">per ${esc(l.alt_unit)}</div>` : formatINR(l.rate)}</td>
      <td class="r">${l.discount_pct ? esc(l.discount_pct) + '%' : ''}</td>
      <td class="r">${esc(l.gst_rate)}%</td>
      <td class="r">${formatINR(l.taxable)}</td>
    </tr>`).join('') + taxLines.map((t, i) => `
    <tr><td class="c">${lines.length + i + 1}</td><td>${esc(t.ledger_name)}</td><td class="c">${esc(t.hsn)}</td>${showMrp ? '<td></td>' : ''}<td></td><td></td><td></td>
      <td class="r">${esc(t.gst_rate)}%</td><td class="r">${formatINR(t.taxable)}</td></tr>`).join('');
  const taxRows = [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, t]) => `
    <tr><td class="r">${esc(rate)}%${intra && rate > 0 ? `<div class="sub">CGST ${esc(rate / 2)}% + SGST ${esc(rate / 2)}%</div>` : ''}</td><td class="r">${formatINR(t.taxable)}</td>
    ${intra ? `<td class="r">${formatINR(t.cgst)}</td><td class="r">${formatINR(t.sgst)}</td>` : `<td class="r">${formatINR(t.igst)}</td>`}</tr>`).join('');
  const outstanding = party && books.isBillWise(party.id)
    ? books.pendingBills({ ledgerId: party.id }).reduce((a, b) => a + b.pending, 0) : 0;
  const size = paper ?? (BILL_PAPERS.includes(c.bill_paper) ? c.bill_paper : 'a4');

  if (size === '80mm' || size === '58mm') {
    // A thermal roll: one narrow column, as counter printers give.
    const w = size === '80mm' ? 72 : 48; // printable width in mm
    const itemRows = lines.map((l) => `
      <div class="it"><div>${esc(l.item_name)}${l.hsn || l.batch_no ? ` <span class="sub">${l.hsn ? `HSN ${esc(l.hsn)}` : ''}${l.hsn && l.batch_no ? ' · ' : ''}${l.batch_no ? `B:${esc(l.batch_no)}` : ''}</span>` : ''}</div>
      <div class="row"><span>${esc(l.qty)} ${esc(l.unit)}${l.free_qty ? ` +${esc(l.free_qty)} free` : ''} × ${formatINR(l.rate)}${l.discount_pct ? ` −${esc(l.discount_pct)}%` : ''} · ${esc(l.gst_rate)}%</span><span>${formatINR(l.taxable)}</span></div></div>`).join('')
      + taxLines.map((t) => `<div class="it"><div class="row"><span>${esc(t.ledger_name)}${t.hsn ? ` <span class="sub">SAC ${esc(t.hsn)}</span>` : ''} · ${esc(t.gst_rate)}%</span><span>${formatINR(t.taxable)}</span></div></div>`).join('');
    const tax = [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, t]) =>
      `<div class="row sub"><span>${intra && rate > 0 ? `C ${esc(rate / 2)}% + S ${esc(rate / 2)}%` : `${esc(rate)}%`} on ${formatINR(t.taxable)}</span><span>${intra ? `C ${formatINR(t.cgst)} S ${formatINR(t.sgst)}` : `I ${formatINR(t.igst)}`}</span></div>`).join('');
    const line = (label: string, amount: number, cls = '') => `<div class="row ${cls}"><span>${label}</span><span>${formatINR(amount)}</span></div>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.number)}</title>
<style>
  @page { size: ${size} auto; margin: 2mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Inter', 'Segoe UI', Arial, sans-serif; font-size: ${size === '80mm' ? 11 : 9.5}px; color: #000; margin: 0 auto; width: ${w}mm; }
  .c { text-align: center; } .b { font-weight: 700; } .sub { font-size: .85em; }
  .firm { font-size: 1.35em; font-weight: 800; }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; } .row span:last-child { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .it { margin: 2px 0; } .grand { font-size: 1.3em; font-weight: 800; border-top: 1px solid #000; padding-top: 2px; }
  .qr img { width: ${size === '80mm' ? 34 : 28}mm; height: ${size === '80mm' ? 34 : 28}mm; }
  ${v.cancelled ? '.cancel { font-size: 1.6em; font-weight: 800; border: 2px solid #000; margin: 4px 0; }' : ''}
</style></head><body>
  <div class="c"><div class="firm">${esc(c.name)}</div>
    <div class="sub">${esc(c.address).replace(/\n/g, ', ')}${c.city ? ` ${esc(c.city)} ${esc(c.pincode)}` : ''}</div>
    ${c.gstin ? `<div class="sub">GSTIN ${esc(c.gstin)}</div>` : ''}${c.phone ? `<div class="sub">Ph ${esc(c.phone)}</div>` : ''}
    <div class="b" style="margin-top:3px">${title}</div></div>
  ${v.cancelled ? '<div class="cancel c">CANCELLED</div>' : ''}
  <div class="row"><span>No. <b>${esc(v.number)}</b></span><span>${ddmmyyyy(v.date)}</span></div>
  ${party ? `<div>To: <b>${esc(party.name)}</b>${party.address || party.city ? `<div class="sub">${esc(party.address).replace(/\n/g, ', ')}${party.city ? ` ${esc(party.city)} ${esc(party.pincode)}` : ''}</div>` : ''}${party.gstin ? `<div class="sub">GSTIN ${esc(party.gstin)}</div>` : ''}</div>` : ''}
  ${v.type === 'sales' || party?.gstin ? `<div class="sub">Place of supply: ${pos}</div>` : ''}
  ${ref ? `<div class="sub">${ref}</div>` : ''}
  ${v.salesman ? `<div class="sub">Salesman: ${esc(String(v.salesman))}</div>` : ''}
  <hr>${itemRows}<hr>
  ${line('Taxable value', v.taxable)}
  ${intra ? line('CGST', v.cgst) + line('SGST', v.sgst) : line('IGST', v.igst)}
  ${charges.map((x) => line(esc(x.ledger_name), x.amount)).join('')}
  ${v.round_off ? line('Round off', v.round_off) : ''}
  <div class="row grand"><span>TOTAL</span><span>₹${formatINR(v.total)}</span></div>
  <div class="sub">${esc(amountInWords(v.total))}</div>
  ${tax ? `<hr>${tax}` : ''}
  ${reverseCharge ? `<div class="sub">${reverseCharge}</div>` : ''}
  ${outstanding && v.type === 'sales' ? `<hr>${line('Total due (all bills)', outstanding, 'sub')}` : ''}
  ${qr ? `<div class="c qr" style="margin-top:4px"><img src="${qr}" alt="UPI QR"><div class="sub">Scan to pay by UPI · ${esc(c.upi_id)}</div></div>` : ''}
  ${c.invoice_terms ? `<hr><div class="sub c">${esc(c.invoice_terms)}</div>` : ''}
  <div class="c sub" style="margin-top:4px">Thank you</div>
</body></html>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.number)}</title>
<style>
  @page { size: ${size === 'a5' ? 'A5' : 'A4'}; margin: ${size === 'a5' ? 8 : 12}mm;
    @bottom-right { content: "${esc(v.number)} · Page " counter(page) " of " counter(pages); font: 8.5px 'Inter', 'Segoe UI', Arial, sans-serif; color: #5a6573; } }
  * { box-sizing: border-box; }
  body { font-family: 'Inter', 'Segoe UI', Arial, sans-serif; font-size: ${size === 'a5' ? 9.5 : 11}px; color: #1b2430; margin: 0; }
  .top { display: flex; justify-content: space-between; border-bottom: 2px solid #1f3a5f; padding-bottom: 8px; }
  .firm { font-size: 18px; font-weight: 700; color: #1f3a5f; }
  .title { text-align: right; font-size: 15px; font-weight: 700; letter-spacing: .05em; }
  .muted { color: #5a6573; }
  .boxes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 10px 0; }
  .box { border: 1px solid #c9d1db; border-radius: 4px; padding: 8px; }
  .label { font-size: 9.5px; text-transform: uppercase; letter-spacing: .06em; color: #5a6573; margin-bottom: 3px; }
  table { width: 100%; border-collapse: collapse; }
  /* Printed even with "Background graphics" off, so the heads never come out white on white. */
  th { background: #1f3a5f; color: #fff; font-weight: 600; padding: 5px; font-size: 10px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  tr { break-inside: avoid; }
  thead .cont th { background: none; color: #1b2430; font-weight: 400; text-align: left; padding: 0 0 4px; }
  td { border-bottom: 1px solid #e3e8ee; padding: 5px; vertical-align: top; }
  .r { text-align: right; font-variant-numeric: tabular-nums; } .c { text-align: center; }
  .sub { font-size: 9.5px; color: #5a6573; }
  .totals { display: grid; grid-template-columns: 1.3fr 1fr; gap: 12px; margin-top: 10px; }
  .grand td { font-weight: 700; font-size: 13px; border-top: 2px solid #1f3a5f; }
  .foot { display: flex; justify-content: space-between; margin-top: 16px; align-items: flex-end; }
  .qr { text-align: center; } .qr img { width: 110px; height: 110px; }
  .sign { text-align: right; } .sign .line { margin-top: 42px; border-top: 1px solid #1b2430; padding-top: 3px; }
  ${v.cancelled ? '.cancel { color: #b42318; font-size: 28px; font-weight: 800; text-align: center; border: 3px solid #b42318; margin: 8px 0; }' : ''}
</style></head><body>
  <div class="top">
    <div>
      <div class="firm">${esc(c.name)}</div>
      <div class="muted">${esc(c.address).replace(/\n/g, '<br>')}${c.city ? `<br>${esc(c.city)} ${esc(c.pincode)}` : ''}</div>
      <div>${c.gstin ? `GSTIN ${esc(c.gstin)} · ` : ''}State ${esc(STATES[c.state_code] ?? '')} (${esc(c.state_code)})${c.phone ? ` · Ph ${esc(c.phone)}` : ''}</div>
    </div>
    <div class="title">${title}<div class="muted" style="font-size:11px;font-weight:400;margin-top:6px">No. <b>${esc(v.number)}</b><br>Date ${ddmmyyyy(v.date)}</div></div>
  </div>
  ${v.cancelled ? '<div class="cancel">CANCELLED</div>' : ''}
  <div class="boxes">
    <div class="box"><div class="label">Bill to</div>
      <b>${esc(party?.name ?? '')}</b><br>${esc(party?.address ?? '').replace(/\n/g, '<br>')}${party?.city ? `<br>${esc(party.city)} ${esc(party.pincode)}` : ''}
      ${party?.gstin ? `<br>GSTIN ${esc(party.gstin)}` : ''}${party?.phone ? `<br>Ph ${esc(party.phone)}` : ''}
    </div>
    <div class="box"><div class="label">Details</div>
      Place of supply: ${pos}<br>
      ${v.vehicle_no ? `Vehicle: ${esc(v.vehicle_no)}<br>` : ''}${v.ewb_no ? `e-Way Bill: ${esc(v.ewb_no)}<br>` : ''}
      ${party?.beat ? `Area: ${esc(party.beat)}<br>` : ''}${v.salesman ? `Salesman: ${esc(String(v.salesman))}<br>` : ''}${ref ? `${ref}<br>` : ''}${reverseCharge ? `${reverseCharge}<br>` : ''}
    </div>
  </div>
  <table>
    <thead><tr class="cont"><th colspan="${showMrp ? 9 : 8}">${title} No. <b>${esc(v.number)}</b> · ${ddmmyyyy(v.date)}${party ? ` · ${esc(party.name)}` : ''}</th></tr>
      <tr><th>#</th><th style="text-align:left">Item</th><th>HSN</th>${showMrp ? '<th class="r">MRP</th>' : ''}<th class="r">Qty</th><th class="r">Rate</th><th class="r">Disc</th><th class="r">GST</th><th class="r">Taxable</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <div>
      <table><thead><tr><th class="r">GST rate</th><th class="r">Taxable</th>${intra ? '<th class="r">CGST</th><th class="r">SGST</th>' : '<th class="r">IGST</th>'}</tr></thead><tbody>${taxRows}</tbody></table>
      <p><b>${esc(amountInWords(v.total))}</b></p>
      ${c.bank_details ? `<p class="muted">Bank: ${esc(c.bank_details)}</p>` : ''}
    </div>
    <table>
      ${charges.some((c) => c.assessable) ? `<tr><td>Value of goods</td><td class="r">${formatINR(v.taxable - charges.filter((c) => c.assessable).reduce((a, c) => a + c.amount, 0))}</td></tr>` : ''}
      ${charges.filter((c) => c.assessable).map((c) => `<tr><td>${esc(c.ledger_name)}</td><td class="r">${formatINR(c.amount)}</td></tr>`).join('')}
      <tr><td>Taxable value</td><td class="r">${formatINR(v.taxable)}</td></tr>
      ${intra ? `<tr><td>CGST</td><td class="r">${formatINR(v.cgst)}</td></tr><tr><td>SGST</td><td class="r">${formatINR(v.sgst)}</td></tr>` : `<tr><td>IGST</td><td class="r">${formatINR(v.igst)}</td></tr>`}
      ${charges.filter((c) => !c.assessable).map((c) => `<tr><td>${esc(c.ledger_name)}</td><td class="r">${formatINR(c.amount)}</td></tr>`).join('')}
      ${v.round_off ? `<tr><td>Round off</td><td class="r">${formatINR(v.round_off)}</td></tr>` : ''}
      <tr class="grand"><td>Total</td><td class="r">₹${formatINR(v.total)}</td></tr>
      ${outstanding && v.type === 'sales' ? `<tr><td class="muted">Total due from you (all bills)</td><td class="r muted">₹${formatINR(outstanding)}</td></tr>` : ''}
    </table>
  </div>
  <div class="foot">
    <div class="qr">${qr ? `<img src="${qr}" alt="UPI QR"><div class="sub">Scan to pay ₹${formatINR(v.total)} by UPI<br>${esc(c.upi_id)}</div>` : ''}</div>
    <div class="muted" style="max-width:45%">${esc(c.invoice_terms)}</div>
    <div class="sign">For ${esc(c.name)}<div class="line">Authorised signatory</div></div>
  </div>
</body></html>`;
}

/** Indian mobile number as WhatsApp expects it: 91 followed by 10 digits. */
export function whatsappNumber(phone: string): string | null {
  const d = (phone || '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return null;
}

export function billMessage(books: Books, voucherId: number, link?: string) {
  const v = books.voucher(voucherId) as ReturnType<Books['voucher']> & Record<string, any>;
  const c = books.company();
  const party = books.ledger(v.party_id ?? 0);
  const pending = books.isBillWise(party.id) ? books.pendingBills({ ledgerId: party.id }).reduce((a, b) => a + b.pending, 0) : 0;
  const text = [
    `Namaste ${party.name},`,
    link ? `Your bill ${v.number} dated ${ddmmyyyy(v.date)} for ₹${formatINR(v.total)}: ${link}` : `Your bill ${v.number} dated ${ddmmyyyy(v.date)} for ₹${formatINR(v.total)} is attached.`,
    pending > 0 ? `Total due from you now: ₹${formatINR(pending)}.` : '',
    c.upi_id ? `Pay by UPI to ${c.upi_id}.` : '',
    `Thank you,\n${c.name}${c.phone ? `\n${c.phone}` : ''}`,
  ].filter(Boolean).join('\n');
  return { phone: whatsappNumber(party.phone), partyName: party.name, text, fileName: `${v.number.replace(/[\\/:*?"<>|]/g, '-')}.pdf` };
}

export function reminderMessage(books: Books, ledgerId: number, asOf = todayISO()) {
  const c = books.company();
  const party = books.ledger(ledgerId);
  const all = books.pendingBills({ ledgerId, asOf });
  const bills = all.filter((b) => b.pending > 0);
  // Advances and credit notes not yet set against a bill are the party's money with us: they come off what is asked.
  const credits = all.filter((b) => b.pending < 0);
  const due = bills.reduce((a, b) => a + b.pending, 0);
  const credit = -credits.reduce((a, b) => a + b.pending, 0);
  const total = Math.max(0, due - credit);
  const overdue = bills.filter((b) => b.overdue_days > 0);
  const thanks = `Thank you,\n${c.name}${c.phone ? `\n${c.phone}` : ''}`;
  if (total <= 0) {
    const text = [
      `Namaste ${party.name},`,
      credit > due ? `Nothing is due from you to ${c.name} as on ${ddmmyyyy(asOf)}. ₹${formatINR(credit - due)} of yours is with us and will be adjusted against your next bill.` : `Nothing is due from you to ${c.name} as on ${ddmmyyyy(asOf)}.`,
      thanks,
    ].join('\n');
    return { phone: whatsappNumber(party.phone), partyName: party.name, total: 0, text };
  }
  const lines = bills.map((b) => `• ${b.ref} of ${ddmmyyyy(b.bill_date)}: ₹${formatINR(b.pending)}${b.overdue_days ? ` (${b.overdue_days} days overdue)` : ''}`);
  for (const b of credits) lines.push(`• Less ${b.ref} of ${ddmmyyyy(b.bill_date)} (paid in advance / returned): −₹${formatINR(-b.pending)}`);
  const text = [
    `Namaste ${party.name},`,
    `This is a gentle reminder that ₹${formatINR(total)} is due to ${c.name}${overdue.length ? `, of which ${overdue.length} bill${overdue.length > 1 ? 's are' : ' is'} overdue` : ''}:`,
    ...lines,
    c.upi_id ? `Please pay by UPI to ${c.upi_id} (amount ₹${formatINR(total)}).` : 'Please arrange the payment.',
    thanks,
  ].join('\n');
  return { phone: whatsappNumber(party.phone), partyName: party.name, total, text };
}
