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

/** What a printed voucher is called, who the party is to us, and what goes on it. Bills we issue carry our terms,
 *  bank and pay-by-UPI code; papers that only record a supplier's bill or goods received carry none of them. */
const PAPER: Partial<Record<VoucherType, { title: string; party: string; ours: boolean; terms?: boolean; pay?: boolean; sign?: string; receiver?: boolean }>> = {
  sales: { title: 'TAX INVOICE', party: 'Billed to', ours: true, terms: true, pay: true, receiver: true },
  credit_note: { title: 'CREDIT NOTE', party: 'Issued to', ours: true },
  delivery_note: { title: 'DELIVERY CHALLAN', party: 'Deliver to', ours: true, terms: true, receiver: true },
  sales_order: { title: 'SALES ORDER', party: 'Customer', ours: true, terms: true },
  rejection_in: { title: 'GOODS RETURNED (REJECTION IN)', party: 'Returned by', ours: false, sign: 'Received and checked by' },
  purchase: { title: 'PURCHASE VOUCHER', party: 'Supplier', ours: false, sign: 'Received and checked by' },
  debit_note: { title: 'DEBIT NOTE', party: 'Issued to', ours: true },
  purchase_order: { title: 'PURCHASE ORDER', party: 'Supplier', ours: true },
  receipt_note: { title: 'GOODS RECEIPT NOTE', party: 'Received from', ours: false, sign: 'Received and checked by' },
  rejection_out: { title: 'GOODS RETURNED (REJECTION OUT)', party: 'Returned to', ours: true },
};

/** Printable tax invoice: A4 or A5 (half sheet), or a thermal roll (80 mm or 58 mm) as the company chooses (or as asked for this print).
 *  Opened in a window and printed, or saved as PDF by the desktop app. */
export async function invoiceHtml(books: Books, voucherId: number, paper?: BillPaper): Promise<string> {
  const v = books.voucher(voucherId) as ReturnType<Books['voucher']> & Record<string, any>;
  const c = books.company();
  const party = v.party_id ? books.ledger(v.party_id) : null;
  const lines = v.lines as Record<string, any>[];
  const taxLines = (v.taxLines ?? []) as Record<string, any>[];
  const charges = (v.charges ?? []) as Record<string, any>[];
  const kind = PAPER[v.type as VoucherType] ?? { title: VOUCHER_TYPES[v.type as VoucherType].label.toUpperCase(), party: 'Party', ours: true };
  // Only nil-rated, exempt or non-GST goods: a bill of supply (Rule 49), not a tax invoice. A mixed bill stays a tax invoice (Rule 46A).
  const untaxed = v.type === 'sales' && [...lines, ...taxLines].length > 0 && [...lines, ...taxLines].every((l) => !(l.gst_rate > 0));
  const title = (v.optional ? 'OPTIONAL · ' : '') + (untaxed ? 'BILL OF SUPPLY' : kind.title);
  const live = !v.cancelled;
  const showMrp = lines.some((l) => l.mrp > 0);
  let qr = '';
  // A cancelled bill asks for no money: no pay code, no "total due".
  if (kind.pay && live && c.upi_id && v.total > 0) {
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
  const rates = [...byRate.entries()].sort((a, b) => a[0] - b[0]);
  const intra = !!v.intra;
  const taxTotal = (v.cgst ?? 0) + (v.sgst ?? 0) + (v.igst ?? 0);
  // A credit or debit note names the invoice it changes, with that invoice's date (Rule 53(1A)(g)).
  const against = (v.type === 'credit_note' || v.type === 'debit_note') && v.ref_no
    ? books.db.prepare(`SELECT date, ref_date FROM vouchers WHERE type=? AND (number=? OR (type='purchase' AND ref_no=?)) AND party_id=? AND cancelled=0 ORDER BY number=? DESC, id LIMIT 1`)
      .get(v.type === 'credit_note' ? 'sales' : 'purchase', v.ref_no, v.ref_no, v.party_id, v.ref_no) as { date: string; ref_date: string | null } | undefined
    : undefined;
  const refLabel = v.type === 'purchase' || v.type === 'receipt_note' ? 'Supplier bill' : v.type === 'credit_note' || v.type === 'debit_note' ? 'Against bill' : 'Reference';
  const ref = v.ref_no
    ? (against ? `Against invoice ${esc(v.ref_no)} dated ${ddmmyyyy(v.type === 'debit_note' && against.ref_date ? against.ref_date : against.date)}` : `${refLabel}: ${esc(v.ref_no)}${v.ref_date ? ` dated ${ddmmyyyy(v.ref_date)}` : ''}`) : '';
  const pos = `${esc(STATES[v.place_of_supply] ?? '')} (${esc(v.place_of_supply)})`;
  // Place of supply belongs on what we supply (or take back); a supplier's bill or goods received states its own.
  const showPos = !!v.place_of_supply && ['sales', 'credit_note', 'delivery_note', 'sales_order', 'debit_note', 'rejection_out'].includes(v.type);
  // A cash sale has no customer to name.
  const cashParty = !!party && ['Cash-in-Hand'].includes(String((books.db.prepare(`SELECT g.name FROM groups g WHERE g.id=?`).get(party.group_id) as { name?: string } | undefined)?.name));
  const reverseCharge = v.type === 'sales' && !untaxed ? 'Tax payable on reverse charge: No' : '';
  const due = v.type === 'sales' && party ? ((v.bills ?? []) as { ledger_id: number; due_date: string | null }[]).find((b) => b.ledger_id === party.id && b.due_date && b.due_date > v.date)?.due_date : undefined;
  const outstanding = kind.pay && live && party && books.isBillWise(party.id)
    ? books.pendingBills({ ledgerId: party.id }).reduce((a, b) => a + b.pending, 0) : 0;
  const pan = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(c.gstin ?? '') ? c.gstin.slice(2, 12) : '';
  const qtyOf = (l: Record<string, any>) => l.alt_qty ? `${esc(l.alt_qty)} ${esc(l.alt_unit)}<div class="sub">${esc(l.qty)} ${esc(l.unit)}</div>` : `${esc(l.qty)} ${esc(l.unit)}`;
  const units = new Set(lines.map((l) => (l.alt_qty ? l.alt_unit : l.unit)));
  const totalQty = units.size === 1 && lines.length > 1 ? `${esc(Math.round(lines.reduce((a, l) => a + Number(l.alt_qty || l.qty), 0) * 1000) / 1000)} ${esc([...units][0])}` : '';
  const freeQty = lines.reduce((a, l) => a + Number(l.free_qty || 0), 0);
  const size = paper ?? (BILL_PAPERS.includes(c.bill_paper) ? c.bill_paper : 'a4');
  const addr = (o: { address?: string; city?: string; pincode?: string } | null, sep: string) =>
    [esc(o?.address ?? '').replace(/\n/g, sep), [esc(o?.city ?? ''), esc(o?.pincode ?? '')].filter(Boolean).join(' ')].filter(Boolean).join(sep);
  const terms = kind.terms && c.invoice_terms ? esc(c.invoice_terms) : '';

  if (size === '80mm' || size === '58mm') {
    // A thermal roll: one narrow column, as counter printers give. The roll's length is the printer's: @page sets no size
    // (Chromium has no "auto" length), and the desktop app measures the bill when it saves one as a PDF.
    const w = size === '80mm' ? 72 : 48; // printable width in mm
    const itemRows = lines.map((l) => `
      <div class="it"><div class="nm">${esc(l.item_name)}</div>${l.hsn || l.batch_no ? `<div class="sub">${l.hsn ? `HSN ${esc(l.hsn)}` : ''}${l.hsn && l.batch_no ? ' · ' : ''}${l.batch_no ? `Batch ${esc(l.batch_no)}` : ''}${l.expiry_date ? ` · Exp ${esc(shortDate(l.expiry_date))}` : ''}</div>` : ''}
      <div class="row"><span>${esc(l.qty)} ${esc(l.unit)}${l.free_qty ? ` +${esc(l.free_qty)} free` : ''} × ${formatINR(l.rate)}${l.discount_pct ? ` −${esc(l.discount_pct)}%` : ''} · GST ${esc(l.gst_rate)}%</span><span>${formatINR(l.taxable)}</span></div></div>`).join('')
      + taxLines.map((t) => `<div class="it"><div class="row"><span>${esc(t.ledger_name)}${t.hsn ? ` <span class="sub">SAC ${esc(t.hsn)}</span>` : ''} · ${esc(t.gst_rate)}%</span><span>${formatINR(t.taxable)}</span></div></div>`).join('');
    const tax = rates.map(([rate, t]) =>
      `<div class="row sub"><span>${intra && rate > 0 ? `CGST ${esc(rate / 2)}% + SGST ${esc(rate / 2)}%` : `${intra ? 'GST' : 'IGST'} ${esc(rate)}%`} on ${formatINR(t.taxable)}</span><span>${formatINR(t.cgst + t.sgst + t.igst)}</span></div>`).join('');
    const line = (label: string, amount: number, cls = '') => `<div class="row ${cls}"><span>${label}</span><span>${formatINR(amount)}</span></div>`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="stockwell-roll" content="${size === '80mm' ? 80 : 58}"><title>${esc(v.number)}</title>
<style>
  @page { margin: 2mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Inter', 'Segoe UI', Arial, sans-serif; font-size: ${size === '80mm' ? 11 : 9.5}px; line-height: 1.35; color: #000; margin: 0 auto; width: ${w}mm; font-variant-numeric: tabular-nums; }
  .c { text-align: center; } .b { font-weight: 700; } .sub { font-size: .86em; }
  .firm { font-size: 1.4em; font-weight: 800; letter-spacing: .01em; }
  .title { display: inline-block; margin: 5px 0 3px; padding: 1px 8px; border: 1px solid #000; font-weight: 700; letter-spacing: .12em; font-size: .95em; }
  hr { border: 0; border-top: 1px dashed #000; margin: 5px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; } .row span:last-child { text-align: right; white-space: nowrap; }
  .it { margin: 3px 0; } .nm { font-weight: 600; }
  .grand { font-size: 1.35em; font-weight: 800; border-top: 1px solid #000; border-bottom: 1px solid #000; padding: 2px 0; margin: 3px 0; }
  .qr img { width: ${size === '80mm' ? 34 : 28}mm; height: ${size === '80mm' ? 34 : 28}mm; }
  .cancel { font-size: 1.6em; font-weight: 800; border: 2px solid #000; margin: 4px 0; }
</style></head><body>
  <div class="c"><div class="firm">${esc(c.name)}</div>
    <div class="sub">${addr(c, ', ')}</div>
    ${c.gstin ? `<div class="sub">GSTIN ${esc(c.gstin)}</div>` : ''}${c.phone ? `<div class="sub">Ph ${esc(c.phone)}</div>` : ''}
    <div class="title">${title}</div></div>
  ${v.cancelled ? '<div class="cancel c">CANCELLED</div>' : ''}
  <div class="row"><span>No. <b>${esc(v.number)}</b></span><span>${ddmmyyyy(v.date)}</span></div>
  ${cashParty ? '<div>Cash sale</div>' : party ? `<div>${esc(kind.party)}: <b>${esc(party.name)}</b>${party.address || party.city ? `<div class="sub">${addr(party, ', ')}</div>` : ''}${party.gstin ? `<div class="sub">GSTIN ${esc(party.gstin)}</div>` : ''}</div>` : ''}
  ${showPos ? `<div class="sub">Place of supply: ${pos}</div>` : ''}
  ${ref ? `<div class="sub">${ref}</div>` : ''}
  ${v.salesman ? `<div class="sub">Salesman: ${esc(String(v.salesman))}</div>` : ''}
  <hr>${itemRows}<hr>
  ${line(`Taxable value${lines.length > 1 ? ` · ${lines.length} items` : ''}`, v.taxable)}
  ${untaxed ? '' : intra ? line('CGST', v.cgst) + line('SGST', v.sgst) : line('IGST', v.igst)}
  ${charges.map((x) => line(esc(x.ledger_name), x.amount)).join('')}
  ${v.round_off ? line('Round off', v.round_off) : ''}
  <div class="row grand"><span>TOTAL</span><span>₹${formatINR(v.total)}</span></div>
  <div class="sub">${esc(amountInWords(v.total))}</div>
  ${tax && !untaxed ? `<hr>${tax}` : ''}
  ${reverseCharge ? `<div class="sub">${reverseCharge}</div>` : ''}
  ${outstanding ? `<hr>${line('Total due (all bills)', outstanding, 'sub')}` : ''}
  ${qr ? `<div class="c qr" style="margin-top:6px"><img src="${qr}" alt="UPI QR"><div class="sub">Scan to pay by UPI · ${esc(c.upi_id)}</div></div>` : ''}
  ${terms ? `<hr><div class="sub c">${terms}</div>` : ''}
  <div class="c sub" style="margin-top:5px">${kind.pay ? 'Thank you · Visit again' : ''}</div>
</body></html>`;
  }

  const a5 = size === 'a5';
  const cols = showMrp ? 9 : 8;
  const rows = lines.map((l, i) => `
    <tr>
      <td class="c n">${i + 1}</td>
      <td><div class="nm">${esc(l.item_name)}</div>${l.batch_no ? `<div class="sub">Batch ${esc(l.batch_no)}${l.expiry_date ? ` · Exp ${esc(shortDate(l.expiry_date))}` : ''}</div>` : ''}</td>
      <td class="c">${esc(l.hsn)}</td>
      ${showMrp ? `<td class="r">${l.mrp ? formatINR(l.mrp) : ''}</td>` : ''}
      <td class="r">${qtyOf(l)}${l.free_qty ? `<div class="sub free">+${esc(l.free_qty)} free</div>` : ''}</td>
      <td class="r">${l.alt_qty ? `${formatINR(Math.round(l.rate * l.alt_conv))}<div class="sub">per ${esc(l.alt_unit)}</div>` : formatINR(l.rate)}</td>
      <td class="r">${l.discount_pct ? esc(l.discount_pct) + '%' : ''}</td>
      <td class="r">${esc(l.gst_rate)}%</td>
      <td class="r amt">${formatINR(l.taxable)}</td>
    </tr>`).join('') + taxLines.map((t, i) => `
    <tr><td class="c n">${lines.length + i + 1}</td><td><div class="nm">${esc(t.ledger_name)}</div></td><td class="c">${esc(t.hsn)}</td>${showMrp ? '<td></td>' : ''}<td></td><td></td><td></td>
      <td class="r">${esc(t.gst_rate)}%</td><td class="r amt">${formatINR(t.taxable)}</td></tr>`).join('');
  const linesTotal = [...lines, ...taxLines].reduce((a, l) => a + l.taxable, 0);
  const taxRows = rates.map(([rate, t]) => `
    <tr><td>${esc(rate)}%${intra && rate > 0 ? `<span class="sub"> · CGST ${esc(rate / 2)}% + SGST ${esc(rate / 2)}%</span>` : ''}</td><td class="r">${formatINR(t.taxable)}</td>
    ${intra ? `<td class="r">${formatINR(t.cgst)}</td><td class="r">${formatINR(t.sgst)}</td>` : `<td class="r">${formatINR(t.igst)}</td>`}<td class="r">${formatINR(t.cgst + t.sgst + t.igst)}</td></tr>`).join('');
  const meta: [string, string][] = [
    [v.type === 'sales' ? 'Invoice No.' : 'No.', `<b>${esc(v.number)}</b>`],
    ['Date', ddmmyyyy(v.date)],
    ...(due ? [['Due date', ddmmyyyy(due)] as [string, string]] : []),
    ...(showPos ? [['Place of supply', pos] as [string, string]] : []),
  ];
  const details = [
    ref,
    v.vehicle_no ? `Vehicle: ${esc(v.vehicle_no)}` : '',
    v.transporter_name ? `Transporter: ${esc(v.transporter_name)}${v.transporter_id ? ` (${esc(v.transporter_id)})` : ''}` : '',
    v.ewb_no ? `e-Way Bill: <b>${esc(v.ewb_no)}</b>` : '',
    party?.beat ? `Area: ${esc(party.beat)}` : '',
    v.salesman ? `Salesman: ${esc(String(v.salesman))}` : '',
    reverseCharge,
    v.narration ? `Note: ${esc(v.narration)}` : '',
  ].filter(Boolean);
  const bank = kind.pay && live && c.bank_details ? esc(c.bank_details) : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.number)}</title>
<style>
  @page { size: ${a5 ? 'A5' : 'A4'}; margin: ${a5 ? 8 : 12}mm ${a5 ? 8 : 12}mm ${a5 ? 10 : 14}mm;
    @bottom-left { content: "${esc(title)} ${esc(v.number)}"; font: 8px 'Inter', 'Segoe UI', Arial, sans-serif; color: #647080; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8px 'Inter', 'Segoe UI', Arial, sans-serif; color: #647080; } }
  * { box-sizing: border-box; }
  body { font-family: 'Inter', 'Segoe UI', Arial, sans-serif; font-feature-settings: 'cv05', 'cv08'; font-size: ${a5 ? 8.6 : 10.2}px; line-height: 1.4; color: #1b2430; margin: 0;
    -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  b { font-weight: 600; }
  .muted { color: #5d6877; } .sub { font-size: .88em; color: #5d6877; }
  .label { font-size: .8em; font-weight: 600; text-transform: uppercase; letter-spacing: .09em; color: #5d6877; margin-bottom: 3px; }
  .head { display: grid; grid-template-columns: 1fr auto; gap: 16px; align-items: start; padding-bottom: ${a5 ? 7 : 10}px; border-bottom: 1.5px solid #1d3557; }
  .firm { font-size: ${a5 ? 15 : 19}px; font-weight: 700; color: #1d3557; letter-spacing: -.01em; line-height: 1.2; margin-bottom: 3px; }
  .ids { margin-top: 3px; } .ids b { color: #1b2430; }
  .doc { text-align: right; min-width: ${a5 ? 150 : 200}px; }
  .title { font-size: ${a5 ? 11 : 13}px; font-weight: 700; letter-spacing: .14em; color: #1d3557; }
  .doc table { margin: 6px 0 0 auto; border-collapse: collapse; }
  .doc td { padding: 1px 0 1px 12px; text-align: right; white-space: nowrap; } .doc td:first-child { color: #5d6877; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid #cdd3db; }
  .parties > div { padding: ${a5 ? 7 : 10}px 0; } .parties > div + div { border-left: 1px solid #e1e4e9; padding-left: 14px; }
  .pname { font-size: 1.12em; font-weight: 700; margin-bottom: 1px; }
  table.items { width: 100%; border-collapse: collapse; margin-top: ${a5 ? 8 : 12}px; }
  table.items thead th { background: #f3f5f8; color: #3c4757; font-weight: 600; font-size: .78em; text-transform: uppercase; letter-spacing: .07em; padding: ${a5 ? 4 : 6}px 6px; border-top: 1px solid #cdd3db; border-bottom: 1.5px solid #1d3557; text-align: left; }
  table.items thead tr.cont th { background: none; border: 0; text-transform: none; letter-spacing: 0; font-weight: 400; color: #5d6877; padding: 0 0 4px; }
  table.items td { padding: ${a5 ? 4 : 6}px 6px; border-bottom: 1px solid #e6e9ee; vertical-align: top; }
  table.items tfoot td { border-top: 1px solid #cdd3db; border-bottom: 1.5px solid #1d3557; font-weight: 600; background: #f8f9fb; }
  tr { break-inside: avoid; }
  .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } .c { text-align: center; } th.r { text-align: right !important; } th.c { text-align: center !important; }
  .n { color: #647080; width: 22px; } .nm { font-weight: 500; } .amt { font-weight: 600; } .free { color: #1f7a4d; }
  .lower { display: grid; grid-template-columns: 1.25fr 1fr; gap: ${a5 ? 12 : 22}px; margin-top: ${a5 ? 8 : 12}px; break-inside: avoid; }
  table.tax { width: 100%; border-collapse: collapse; font-size: .92em; }
  table.tax th { font-size: .82em; font-weight: 600; text-transform: uppercase; letter-spacing: .06em; color: #5d6877; text-align: right; padding: 3px 5px; border-bottom: 1px solid #cdd3db; }
  table.tax th:first-child { text-align: left; } table.tax td { padding: 3px 5px; border-bottom: 1px solid #eef0f3; }
  table.tax tr.t td { font-weight: 600; border-bottom: 0; border-top: 1px solid #cdd3db; }
  .words { margin-top: 10px; padding: 7px 9px; background: #f8f9fb; border-left: 2px solid #1d3557; }
  .words div:last-child { font-weight: 600; }
  .pay { display: flex; gap: 12px; align-items: flex-start; margin-top: 10px; }
  .qr img { width: ${a5 ? 72 : 96}px; height: ${a5 ? 72 : 96}px; display: block; }
  table.sum { width: 100%; border-collapse: collapse; }
  table.sum td { padding: ${a5 ? 2.5 : 3.5}px 0; } table.sum td:last-child { text-align: right; font-variant-numeric: tabular-nums; }
  table.sum tr.grand td { font-size: ${a5 ? 12 : 15}px; font-weight: 700; color: #1d3557; border-top: 1.5px solid #1d3557; border-bottom: 1.5px solid #1d3557; padding: ${a5 ? 5 : 7}px 0; }
  table.sum tr.due td { color: #5d6877; font-size: .92em; padding-top: 6px; }
  .foot { display: grid; grid-template-columns: 1fr auto; gap: 24px; align-items: end; margin-top: ${a5 ? 12 : 22}px; break-inside: avoid; }
  .signs { display: flex; gap: 28px; align-items: flex-end; }
  .sign { text-align: right; min-width: ${a5 ? 140 : 190}px; } .sign .line { margin-top: ${a5 ? 30 : 44}px; border-top: 1px solid #1b2430; padding-top: 3px; color: #5d6877; }
  .eoe { margin-top: 6px; font-size: .82em; color: #647080; }
  .cancel { color: #b42318; font-size: ${a5 ? 18 : 24}px; font-weight: 800; letter-spacing: .2em; text-align: center; border: 2px solid #b42318; margin: 8px 0 0; padding: 2px; }
  .stamp { position: fixed; top: 42%; left: 0; right: 0; text-align: center; transform: rotate(-24deg); font-size: ${a5 ? 64 : 96}px; font-weight: 800; letter-spacing: .12em; color: rgba(180, 35, 24, .09); pointer-events: none; }
</style></head><body>
  ${v.cancelled ? '<div class="stamp">CANCELLED</div>' : ''}
  <div class="head">
    <div>
      <div class="firm">${esc(c.name)}</div>
      <div class="muted">${addr(c, '<br>')}</div>
      <div class="ids">${c.gstin ? `GSTIN <b>${esc(c.gstin)}</b> · ` : ''}${pan ? `PAN ${esc(pan)} · ` : ''}State ${esc(STATES[c.state_code] ?? '')} (${esc(c.state_code)})</div>
      ${c.phone || c.email || c.udyam_no ? `<div class="muted">${[c.phone ? `Ph ${esc(c.phone)}` : '', esc(c.email), c.udyam_no ? (/^udyam/i.test(c.udyam_no) ? esc(c.udyam_no) : `Udyam ${esc(c.udyam_no)}`) : ''].filter(Boolean).join(' · ')}</div>` : ''}
    </div>
    <div class="doc"><div class="title">${esc(title)}</div>
      <table>${meta.map(([k, x]) => `<tr><td>${k}</td><td>${x}</td></tr>`).join('')}</table></div>
  </div>
  ${v.cancelled ? '<div class="cancel">CANCELLED</div>' : ''}
  <div class="parties">
    <div><div class="label">${esc(kind.party)}</div>
      ${cashParty ? '<div class="pname">Cash sale</div>' : party ? `<div class="pname">${esc(party.name)}</div><div>${addr(party, '<br>')}</div>
      ${party.gstin ? `<div>GSTIN <b>${esc(party.gstin)}</b></div>` : party.state_code ? `<div class="muted">State ${esc(STATES[party.state_code] ?? '')} (${esc(party.state_code)})${v.type === 'sales' ? ' · Unregistered' : ''}</div>` : ''}${party.phone ? `<div class="muted">Ph ${esc(party.phone)}</div>` : ''}` : '<div class="muted">—</div>'}
    </div>
    <div><div class="label">Details</div>${details.length ? details.map((d) => `<div>${d}</div>`).join('') : '<div class="muted">—</div>'}</div>
  </div>
  <table class="items">
    <thead><tr class="cont"><th colspan="${cols}">${esc(title)} ${esc(v.number)} · ${ddmmyyyy(v.date)}${party ? ` · ${esc(party.name)}` : ''}</th></tr>
      <tr><th class="c">#</th><th>Item</th><th class="c">HSN</th>${showMrp ? '<th class="r">MRP</th>' : ''}<th class="r">Qty</th><th class="r">Rate</th><th class="r">Disc</th><th class="r">GST</th><th class="r">Amount</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td></td><td>Total${lines.length + taxLines.length > 1 ? ` · ${lines.length + taxLines.length} lines` : ''}</td><td></td>${showMrp ? '<td></td>' : ''}<td class="r">${totalQty}${freeQty && totalQty ? `<div class="sub free">+${esc(freeQty)} free</div>` : ''}</td><td></td><td></td><td></td><td class="r">${formatINR(linesTotal)}</td></tr></tfoot>
  </table>
  <div class="lower">
    <div>
      ${taxRows && !untaxed ? `<table class="tax"><thead><tr><th>GST rate</th><th>Taxable</th>${intra ? '<th>CGST</th><th>SGST</th>' : '<th>IGST</th>'}<th>Tax</th></tr></thead><tbody>${taxRows}
        ${rates.length > 1 ? `<tr class="t"><td>Total</td><td class="r">${formatINR(linesTotal)}</td>${intra ? `<td class="r">${formatINR(v.cgst)}</td><td class="r">${formatINR(v.sgst)}</td>` : `<td class="r">${formatINR(v.igst)}</td>`}<td class="r">${formatINR(taxTotal)}</td></tr>` : ''}</tbody></table>` : ''}
      <div class="words"><div class="label">Amount in words</div><div>${esc(amountInWords(v.total))}</div></div>
      ${bank || qr ? `<div class="pay">${qr ? `<div class="qr"><img src="${qr}" alt="UPI QR"></div>` : ''}<div>${qr ? `<div class="label">Pay by UPI</div><div>Scan to pay <b>₹${formatINR(v.total)}</b><br>${esc(c.upi_id)}</div>` : ''}${bank ? `<div class="label" style="margin-top:${qr ? 7 : 0}px">Bank details</div><div>${bank}</div>` : ''}</div></div>` : ''}
    </div>
    <table class="sum">
      ${charges.some((x) => x.assessable) ? `<tr><td>Value of goods</td><td>${formatINR(v.taxable - charges.filter((x) => x.assessable).reduce((a, x) => a + x.amount, 0))}</td></tr>` : ''}
      ${charges.filter((x) => x.assessable).map((x) => `<tr><td>${esc(x.ledger_name)}</td><td>${formatINR(x.amount)}</td></tr>`).join('')}
      <tr><td>Taxable value</td><td>${formatINR(v.taxable)}</td></tr>
      ${untaxed ? '' : intra ? `<tr><td>CGST</td><td>${formatINR(v.cgst)}</td></tr><tr><td>SGST</td><td>${formatINR(v.sgst)}</td></tr>` : `<tr><td>IGST</td><td>${formatINR(v.igst)}</td></tr>`}
      ${charges.filter((x) => !x.assessable).map((x) => `<tr><td>${esc(x.ledger_name)}</td><td>${formatINR(x.amount)}</td></tr>`).join('')}
      ${v.round_off ? `<tr><td>Round off</td><td>${formatINR(v.round_off)}</td></tr>` : ''}
      <tr class="grand"><td>Total</td><td>₹${formatINR(v.total)}</td></tr>
      ${outstanding ? `<tr class="due"><td>Total due from you (all bills)</td><td>₹${formatINR(outstanding)}</td></tr>` : ''}
    </table>
  </div>
  <div class="foot">
    <div>${terms ? `<div class="label">Terms</div><div class="muted">${terms}</div>` : ''}<div class="eoe">E. &amp; O.E. · Computer-generated document</div></div>
    <div class="signs">${kind.receiver ? '<div class="sign"><div class="line">Receiver\'s signature</div></div>' : ''}
      <div class="sign">${kind.ours ? `For <b>${esc(c.name)}</b>` : ''}<div class="line">${esc(kind.ours ? 'Authorised signatory' : kind.sign ?? 'Checked by')}</div></div></div>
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
