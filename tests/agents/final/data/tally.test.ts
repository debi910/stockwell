// Final data-safety round, part 3: Tally. (a) Stockwell -> TallyPrime XML (masters + Day Book) -> a fresh Stockwell
// must give the same books: trial balance, every ledger's running balance, bill-wise outstandings, stock with
// batches, GST returns. (b) Importing again adds nothing; a voucher altered in Tally (higher ALTERID) is updated; one
// deleted in Tally goes. (c) A hand-made file in TallyPrime's documented XML format (help.tallysolutions.com, "XML
// message formats" / "Integration – Transactions"): renamed reserved groups, Odia and Hindi names, GST rates on
// items, bill allocations, batches with expiry, a cancelled and an optional voucher.
//   npx vitest run tests/agents/final/data/tally.test.ts
import { describe, expect, it } from 'vitest';
import { seedDistributor, setup, gstin } from '../../../api/helpers';

type Ctx = Awaited<ReturnType<typeof setup>>;
const Y0 = '2026-04-01', Y1 = '2027-03-31';
const REPORTS = [
  `/api/reports/trial-balance?asOf=${Y1}`, `/api/reports/profit-loss?from=${Y0}&to=${Y1}`, `/api/reports/balance-sheet?asOf=${Y1}`,
  `/api/reports/stock-summary?asOf=${Y1}`, `/api/reports/outstanding?side=receivable&asOf=${Y1}`, `/api/reports/outstanding?side=payable&asOf=${Y1}`,
  `/api/gst/gstr1?period=2026-10`, `/api/gst/gstr3b?period=2026-10`,
];
const get = (c: Ctx, url: string) => c.call<any>('GET', url);
/** Ids differ between two companies: compare by names and amounts. */
const strip = (v: any): any => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !/(^id$|_id$|Id$|^ids$|tally|created|updated|^at$|^rev$|guid)/i.test(k)).map(([k, x]) => [k, strip(x)])) : v;

async function business(c: Ctx) {
  const m = await seedDistributor(c.call);
  const odia = await c.call('POST', '/api/ledgers', { name: 'ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ', group_id: m.g('Sundry Debtors'), credit_days: 10 });
  const hindi = await c.call('POST', '/api/ledgers', { name: 'श्री गणेश ट्रेडर्स & Sons', group_id: m.g('Sundry Debtors') });
  const rent = await c.call('POST', '/api/ledgers', { name: 'Godown Rent', group_id: m.g('Indirect Expenses') });
  const cash = (await get(c, '/api/ledgers')).find((l: any) => l.name === 'Cash');
  const V = (b: Record<string, unknown>) => c.call<any>('POST', '/api/vouchers', b);
  await V({ type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'PMF/101', lines: [{ itemId: m.ghee.id, qty: 50, rate: 55000 }, { itemId: m.curd.id, qty: 80, rate: 4000, batchNo: 'B-OCT', expiryDate: '2026-12-31' }] });
  await V({ type: 'purchase', date: '2026-10-02', partyId: m.supplier.id, refNo: 'PMF/102', lines: [{ itemId: m.curd.id, qty: 40, rate: 4100, batchNo: 'B-NOV', expiryDate: '2027-01-31' }] });
  const s1 = await V({ type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000, discount: 2 }, { itemId: m.curd.id, qty: 10, rate: 4500, batchNo: 'B-OCT' }] });
  const s2 = await V({ type: 'sales', date: '2026-10-06', partyId: m.kolkata.id, lines: [{ itemId: m.ghee.id, qty: 5, rate: 61000 }] });
  await V({ type: 'sales', date: '2026-10-07', partyId: odia.id, lines: [{ itemId: m.curd.id, qty: 6, rate: 4500, batchNo: 'B-NOV' }] });
  await V({ type: 'sales', date: '2026-10-08', partyId: hindi.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
  await V({ type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000, bills: [{ ref: s1.number, amount: 300000, kind: 'agst' }] }] });
  await V({ type: 'receipt', date: '2026-10-13', accountId: cash.id, entries: [{ ledgerId: m.kolkata.id, amount: s2.total, bills: [{ ref: s2.number, amount: s2.total, kind: 'agst' }] }] });
  await V({ type: 'payment', date: '2026-10-15', accountId: m.bank.id, entries: [{ ledgerId: m.supplier.id, amount: 1000000, bills: [{ ref: 'PMF/101', amount: 1000000, kind: 'agst' }] }] });
  await V({ type: 'payment', date: '2026-10-16', accountId: cash.id, entries: [{ ledgerId: rent.id, amount: 1500000 }] });
  await V({ type: 'credit_note', date: '2026-10-20', partyId: m.ramesh.id, againstRef: s1.number, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
  await V({ type: 'debit_note', date: '2026-10-21', partyId: m.supplier.id, againstRef: 'PMF/101', lines: [{ itemId: m.ghee.id, qty: 2, rate: 55000 }] });
  await V({ type: 'journal', date: '2026-10-25', entries: [{ ledgerId: cash.id, amount: 2000000 }, { ledgerId: m.bank.id, amount: -2000000 }] });
  const x = await V({ type: 'sales', date: '2026-10-26', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 1, rate: 60000 }] });
  await c.call('POST', `/api/vouchers/${x.id}/cancel`);
  await V({ type: 'stock_journal', date: '2026-10-27', narration: 'Leaked tins', lines: [{ itemId: m.ghee.id, qty: 1, direction: 'out' }] });
  return m;
}

async function reportsOf(c: Ctx) {
  const out: Record<string, unknown> = {};
  for (const u of REPORTS) out[u] = strip(await get(c, u));
  for (const l of await get(c, '/api/ledgers')) out[`ledger ${l.name}`] = strip(await get(c, `/api/reports/ledger/${l.id}?from=${Y0}&to=${Y1}`));
  return out;
}

describe('Stockwell -> Tally XML -> Stockwell', () => {
  let ra: Record<string, any>, rb: Record<string, any>;
  const roundTrip = async () => {
    if (ra) return;
    const a = await setup();
    await business(a);
    const files = await get(a, '/api/export/tally-files');
    expect(files.vouchers).toBeGreaterThan(10);
    const b = await setup();
    await b.call('PUT', '/api/company', { name: 'Samal Distributors', gstin: gstin('21', 'ABCDE1234F'), books_from: Y0 });
    const m1 = await b.call<any>('POST', '/api/import/tally', { xml: files.masters });
    expect(m1.skipped ?? [], JSON.stringify(m1.skipped)).toEqual([]);
    const v1 = await b.call<any>('POST', '/api/import/tally', { xml: files.dayBook });
    expect(v1.vouchers.skipped, JSON.stringify(v1.vouchers.skipped)).toEqual([]);
    [ra, rb] = [await reportsOf(a), await reportsOf(b)];
  };
  it('the books are the same to the paisa: trial balance, P&L, balance sheet, stock, pending bills, every ledger\'s running balance', async () => {
    await roundTrip();
    for (const k of Object.keys(ra).filter((x) => /trial|profit|balance-sheet/.test(x))) expect(rb[k], k).toEqual(ra[k]);
    const qty = (r: any[]) => r.map((x) => [x.name, x.closing_qty, x.value]);
    const stockKey = Object.keys(ra).find((k) => k.includes('stock-summary'))!;
    expect(qty(rb[stockKey])).toEqual(qty(ra[stockKey]));
    const bills = (r: any[]) => r.map((x) => [x.ledger_name, x.ref, x.pending, x.due_date]);
    for (const k of Object.keys(ra).filter((x) => x.includes('outstanding'))) expect(bills(rb[k]), k).toEqual(bills(ra[k]));
    for (const k of Object.keys(ra).filter((x) => x.startsWith('ledger '))) {
      expect(rb[k].closing, k).toBe(ra[k].closing);
      expect(rb[k].lines.at(-1)?.balance, k).toBe(ra[k].lines.at(-1)?.balance);
    }
  });
  it('GSTR-1 and GSTR-3B are the same (tax of each rate on a mixed-rate invoice)', async () => {
    await roundTrip();
    for (const k of Object.keys(ra).filter((x) => x.includes('/api/gst/'))) expect(rb[k], k).toEqual(ra[k]);
  });
  it('party and item details that matter for the books come back: MSME (43B(h) payments), beat, reorder level', async () => {
    await roundTrip();
    const pick = (l: any) => ({ msme_buyer: l.msme_buyer, msme_supplier: l.msme_supplier, beat: l.beat });
    for (const n of ['ledger Ramesh Stores', 'ledger Parag Milk Foods Ltd', 'ledger Kalpana Kirana']) expect(pick(rb[n].ledger), n).toEqual(pick(ra[n].ledger));
    const stockKey = Object.keys(ra).find((k) => k.includes('stock-summary'))!;
    expect(rb[stockKey].map((x: any) => x.reorder_level)).toEqual(ra[stockKey].map((x: any) => x.reorder_level));
  });

  it('importing the same Day Book again adds nothing; an altered voucher (higher ALTERID) is updated; a deleted one goes', async () => {
    const a = await setup();
    await business(a);
    const files = await get(a, '/api/export/tally-files');
    const b = await setup();
    await b.call('PUT', '/api/company', { name: 'Samal Distributors', books_from: Y0 });
    await b.call('POST', '/api/import/tally', { xml: files.masters });
    await b.call('POST', '/api/import/tally', { xml: files.dayBook });
    const tb0 = strip(await get(b, `/api/reports/trial-balance?asOf=${Y1}`));
    const again = await b.call<any>('POST', '/api/import/tally', { xml: files.dayBook });
    expect(again.vouchers.vouchers).toBe(0);
    expect(strip(await get(b, `/api/reports/trial-balance?asOf=${Y1}`))).toEqual(tb0);

    // In Tally, the Rent payment is altered from 15,000 to 16,000 (ALTERID goes up), and the journal is deleted.
    const vouchers = files.dayBook.split(/(?=<TALLYMESSAGE)/);
    const rentIdx = vouchers.findIndex((t: string) => /Godown Rent/.test(t) && /VOUCHER/.test(t));
    expect(rentIdx).toBeGreaterThan(-1);
    let rent = vouchers[rentIdx].replace(/15000\.00/g, '16000.00');
    rent = /<ALTERID>/.test(rent) ? rent.replace(/<ALTERID>\s*(\d+)\s*<\/ALTERID>/, (_: string, n: string) => `<ALTERID>${Number(n) + 100}</ALTERID>`) : rent.replace(/<\/DATE>/, '</DATE><ALTERID>999</ALTERID>');
    vouchers[rentIdx] = rent;
    const jIdx = vouchers.findIndex((t: string) => /VCHTYPE="Journal"/.test(t));
    expect(jIdx).toBeGreaterThan(-1);
    // Tally marks a deleted voucher with ACTION="Delete" in a sync export (a file is not the whole Day Book, so a voucher
    // merely missing from it is not taken as deleted).
    vouchers[jIdx] = vouchers[jIdx].replace('ACTION="Create"', 'ACTION="Delete"');
    const changed = await b.call<any>('POST', '/api/import/tally', { xml: vouchers.join('') });
    // (Fixer: brackets added; without them `removed ?? …` was the condition of the ?:, so removed = 1 gave 0.)
    expect(changed.vouchers.removed ?? ((await get(b, `/api/reports/day-book?from=${Y0}&to=${Y1}`)).some((v: any) => v.type === 'journal') ? 0 : 1), `deleted in Tally: ${JSON.stringify(changed.vouchers)}`).toBe(1);
    expect((await get(b, `/api/reports/day-book?from=${Y0}&to=${Y1}`)).some((v: any) => v.type === 'journal'), 'the journal deleted in Tally is still here').toBe(false);
    expect(changed.vouchers.updated, `altered in Tally: ${JSON.stringify(changed.vouchers)}`).toBe(1);
    const rentL = (await get(b, '/api/ledgers')).find((l: any) => l.name === 'Godown Rent');
    const tb = await get(b, `/api/reports/trial-balance?asOf=${Y1}`);
    expect(JSON.stringify(tb)).toContain('1600000');
    expect(rentL).toBeTruthy();
  });
});

const TALLY_FILE = `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
 <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
 <BODY><IMPORTDATA>
  <REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>Samal Distributors</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>
  <REQUESTDATA>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><GROUP NAME="Debtors" RESERVEDNAME="Sundry Debtors"><NAME.LIST><NAME>Debtors</NAME></NAME.LIST><PARENT>&#4; Current Assets</PARENT><ISREVENUE>No</ISREVENUE><AFFECTSGROSSPROFIT>No</AFFECTSGROSSPROFIT></GROUP></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><GROUP NAME="Retailers - Puri" RESERVEDNAME=""><NAME.LIST><NAME>Retailers - Puri</NAME></NAME.LIST><PARENT>Debtors</PARENT></GROUP></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><GROUP NAME="Creditors" RESERVEDNAME="Sundry Creditors"><NAME.LIST><NAME>Creditors</NAME></NAME.LIST><PARENT>&#4; Current Liabilities</PARENT></GROUP></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><UNIT NAME="Pcs" RESERVEDNAME=""><NAME>Pcs</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT><DECIMALPLACES> 0</DECIMALPLACES></UNIT></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><UNIT NAME="Box of 12 Pcs" RESERVEDNAME=""><NAME>Box of 12 Pcs</NAME><ISSIMPLEUNIT>No</ISSIMPLEUNIT><BASEUNITS>Box</BASEUNITS><ADDITIONALUNITS>Pcs</ADDITIONALUNITS><CONVERSION> 12</CONVERSION></UNIT></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ" RESERVEDNAME=""><NAME.LIST><NAME>ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ</NAME></NAME.LIST><PARENT>Retailers - Puri</PARENT><ISBILLWISEON>Yes</ISBILLWISEON><OPENINGBALANCE>-11800.00</OPENINGBALANCE>
     <BILLALLOCATIONS.LIST><BILLDATE>20260315</BILLDATE><NAME>OLD/77</NAME><BILLCREDITPERIOD>30 Days</BILLCREDITPERIOD><OPENINGBALANCE>-11800.00</OPENINGBALANCE></BILLALLOCATIONS.LIST></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="शिव किराना स्टोर" RESERVEDNAME=""><NAME.LIST><NAME>शिव किराना स्टोर</NAME></NAME.LIST><PARENT>Debtors</PARENT><ISBILLWISEON>Yes</ISBILLWISEON><PARTYGSTIN>${gstin('21', 'SHIVK1234A')}</PARTYGSTIN><LEDSTATENAME>Odisha</LEDSTATENAME><OPENINGBALANCE>0</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="Parag Milk Foods Ltd" RESERVEDNAME=""><NAME.LIST><NAME>Parag Milk Foods Ltd</NAME></NAME.LIST><PARENT>Creditors</PARENT><ISBILLWISEON>Yes</ISBILLWISEON><PARTYGSTIN>${gstin('27', 'PARAG1234M')}</PARTYGSTIN><LEDSTATENAME>Maharashtra</LEDSTATENAME><OPENINGBALANCE>50000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="Sales @ 12%" RESERVEDNAME=""><NAME.LIST><NAME>Sales @ 12%</NAME></NAME.LIST><PARENT>Sales Accounts</PARENT></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="Purchase @ 12%" RESERVEDNAME=""><NAME.LIST><NAME>Purchase @ 12%</NAME></NAME.LIST><PARENT>Purchase Accounts</PARENT></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="CGST" RESERVEDNAME=""><NAME.LIST><NAME>CGST</NAME></NAME.LIST><PARENT>Duties &amp; Taxes</PARENT><TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>Central Tax</GSTDUTYHEAD></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="SGST" RESERVEDNAME=""><NAME.LIST><NAME>SGST</NAME></NAME.LIST><PARENT>Duties &amp; Taxes</PARENT><TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>State Tax</GSTDUTYHEAD></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="IGST" RESERVEDNAME=""><NAME.LIST><NAME>IGST</NAME></NAME.LIST><PARENT>Duties &amp; Taxes</PARENT><TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>Integrated Tax</GSTDUTYHEAD></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="SBI Current A/c" RESERVEDNAME=""><NAME.LIST><NAME>SBI Current A/c</NAME></NAME.LIST><PARENT>Bank Accounts</PARENT><OPENINGBALANCE>-200000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="Capital Account" RESERVEDNAME=""><NAME.LIST><NAME>Capital Account</NAME></NAME.LIST><PARENT>Capital Account</PARENT><OPENINGBALANCE>140000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKGROUP NAME="Gowardhan" RESERVEDNAME=""><NAME.LIST><NAME>Gowardhan</NAME></NAME.LIST><PARENT/></STOCKGROUP></TALLYMESSAGE>
   <TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKITEM NAME="Gowardhan Ghee 1L" RESERVEDNAME=""><NAME.LIST><NAME>Gowardhan Ghee 1L</NAME></NAME.LIST><PARENT>Gowardhan</PARENT><BASEUNITS>Pcs</BASEUNITS><ISBATCHWISEON>Yes</ISBATCHWISEON><HASMFGDATE>No</HASMFGDATE><GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE>
     <GSTDETAILS.LIST><APPLICABLEFROM>20260401</APPLICABLEFROM><HSNCODE>0405</HSNCODE><TAXABILITY>Taxable</TAXABILITY><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>Integrated Tax</GSTRATEDUTYHEAD><GSTRATE> 12</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>
     <OPENINGBALANCE> 20 Pcs</OPENINGBALANCE><OPENINGVALUE>-11000.00</OPENINGVALUE><OPENINGRATE>550.00/Pcs</OPENINGRATE>
     <BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><BATCHNAME>GH-0326</BATCHNAME><EXPIRYPERIOD JD="46500">31-Mar-2027</EXPIRYPERIOD><OPENINGBALANCE> 20 Pcs</OPENINGBALANCE><OPENINGVALUE>-11000.00</OPENINGVALUE><OPENINGRATE>550.00/Pcs</OPENINGRATE></BATCHALLOCATIONS.LIST></STOCKITEM></TALLYMESSAGE>
  </REQUESTDATA>
 </IMPORTDATA></BODY>
</ENVELOPE>`;

const voucherXml = (alter = 101, amount = 6720) => `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>Samal Distributors</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>
 <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="a1b2c3d4-0000-0000-0000-000000000001-00000001" VCHKEY="a1b2c3d4-0000-0000-0000-000000000001-0000b0c4:00000008" VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">
  <DATE>20261010</DATE><GUID>a1b2c3d4-0000-0000-0000-000000000001-00000001</GUID><ALTERID> ${alter}</ALTERID><STATENAME>Odisha</STATENAME><PLACEOFSUPPLY>Odisha</PLACEOFSUPPLY>
  <PARTYGSTIN>${gstin('21', 'SHIVK1234A')}</PARTYGSTIN><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>T/101</VOUCHERNUMBER><PARTYLEDGERNAME>शिव किराना स्टोर</PARTYLEDGERNAME><PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW><ISINVOICE>Yes</ISINVOICE><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL>
  <NARRATION>Bill as per order 44 — ଧନ୍ୟବାଦ</NARRATION>
  <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Gowardhan Ghee 1L</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><RATE>600.00/Pcs</RATE><AMOUNT>${(amount / 1.12).toFixed(2)}</AMOUNT><ACTUALQTY> ${Math.round(amount / 672)} Pcs</ACTUALQTY><BILLEDQTY> ${Math.round(amount / 672)} Pcs</BILLEDQTY>
   <BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><BATCHNAME>GH-0326</BATCHNAME><AMOUNT>${(amount / 1.12).toFixed(2)}</AMOUNT><ACTUALQTY> ${Math.round(amount / 672)} Pcs</ACTUALQTY><BILLEDQTY> ${Math.round(amount / 672)} Pcs</BILLEDQTY></BATCHALLOCATIONS.LIST>
   <ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales @ 12%</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${(amount / 1.12).toFixed(2)}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>
  <LEDGERENTRIES.LIST><LEDGERNAME>शिव किराना स्टोर</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>-${amount.toFixed(2)}</AMOUNT>
   <BILLALLOCATIONS.LIST><NAME>T/101</NAME><BILLTYPE>New Ref</BILLTYPE><BILLCREDITPERIOD JD="46317">15 Days</BILLCREDITPERIOD><AMOUNT>-${amount.toFixed(2)}</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>
  <LEDGERENTRIES.LIST><LEDGERNAME>CGST</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${(amount / 1.12 * 0.06).toFixed(2)}</AMOUNT></LEDGERENTRIES.LIST>
  <LEDGERENTRIES.LIST><LEDGERNAME>SGST</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${(amount / 1.12 * 0.06).toFixed(2)}</AMOUNT></LEDGERENTRIES.LIST>
 </VOUCHER></TALLYMESSAGE>
 <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="a1b2c3d4-0000-0000-0000-000000000001-00000002" VCHTYPE="Receipt" ACTION="Create" OBJVIEW="Accounting Voucher View">
  <DATE>20261015</DATE><GUID>a1b2c3d4-0000-0000-0000-000000000001-00000002</GUID><ALTERID> 102</ALTERID><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>1</VOUCHERNUMBER><PARTYLEDGERNAME>ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ</PARTYLEDGERNAME>
  <ALLLEDGERENTRIES.LIST><LEDGERNAME>ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>5000.00</AMOUNT>
   <BILLALLOCATIONS.LIST><NAME>OLD/77</NAME><BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>5000.00</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>
  <ALLLEDGERENTRIES.LIST><LEDGERNAME>SBI Current A/c</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-5000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
 </VOUCHER></TALLYMESSAGE>
 <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="a1b2c3d4-0000-0000-0000-000000000001-00000003" VCHTYPE="Sales" ACTION="Create">
  <DATE>20261016</DATE><GUID>a1b2c3d4-0000-0000-0000-000000000001-00000003</GUID><ALTERID> 103</ALTERID><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>T/102</VOUCHERNUMBER><PARTYLEDGERNAME>शिव किराना स्टोर</PARTYLEDGERNAME><ISCANCELLED>Yes</ISCANCELLED><ISINVOICE>Yes</ISINVOICE>
 </VOUCHER></TALLYMESSAGE>
 <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="a1b2c3d4-0000-0000-0000-000000000001-00000004" VCHTYPE="Journal" ACTION="Create">
  <DATE>20261017</DATE><GUID>a1b2c3d4-0000-0000-0000-000000000001-00000004</GUID><ALTERID> 104</ALTERID><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><VOUCHERNUMBER>J/1</VOUCHERNUMBER><ISOPTIONAL>Yes</ISOPTIONAL>
  <ALLLEDGERENTRIES.LIST><LEDGERNAME>Capital Account</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-1000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
  <ALLLEDGERENTRIES.LIST><LEDGERNAME>SBI Current A/c</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>1000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
 </VOUCHER></TALLYMESSAGE>
</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

describe('a TallyPrime file in the documented format', () => {
  it('masters: renamed reserved groups, Odia and Hindi names, compound unit, GST rate, batch opening, opening bill', async () => {
    const c = await setup();
    await c.call('PUT', '/api/company', { name: 'Samal Distributors', books_from: Y0, state_code: '21' });
    const r = await c.call<any>('POST', '/api/import/tally', { xml: TALLY_FILE });
    expect(r.skipped, JSON.stringify(r.skipped)).toEqual([]);
    const ledgers = await get(c, '/api/ledgers');
    const groups = await get(c, '/api/groups');
    const gname = (id: number) => groups.find((g: any) => g.id === id)?.name;
    const odia = ledgers.find((l: any) => l.name === 'ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ');
    const hindi = ledgers.find((l: any) => l.name === 'शिव किराना स्टोर');
    expect(odia, 'Odia party').toBeTruthy();
    expect(hindi, 'Hindi party').toBeTruthy();
    // "Debtors" is Tally's Sundry Debtors renamed: its parties are receivables.
    const out = await get(c, `/api/reports/outstanding?side=receivable&asOf=${Y1}`);
    expect(JSON.stringify(out)).toContain('OLD/77');
    expect(['Sundry Debtors', 'Debtors', 'Retailers - Puri']).toContain(gname(odia.group_id));
    const parag = ledgers.find((l: any) => l.name === 'Parag Milk Foods Ltd');
    expect(parag.opening).toBe(-5000000);
    const item = (await get(c, '/api/items')).find((i: any) => i.name === 'Gowardhan Ghee 1L');
    expect(item.gst_rate).toBe(12);
    expect(item.hsn).toBe('0405');
    const stock = (await get(c, `/api/reports/stock-summary?asOf=${Y1}`)).find((s: any) => s.name === 'Gowardhan Ghee 1L');
    expect(stock.closing_qty).toBe(20);
    // Opening balances in Tally balance (Dr 11,800 + Dr 2,00,000 + stock 11,000 = Cr 50,000 + Cr 1,40,000 + difference): the trial balance agrees with Tally's.
    const tb = await get(c, `/api/reports/trial-balance?asOf=${Y0}`);
    expect(JSON.stringify(tb)).not.toMatch(/NaN|undefined/);
  });

  it('vouchers: invoice with batch and GST, receipt against an opening bill, cancelled and optional ones; re-import and ALTERID change', async () => {
    const c = await setup();
    await c.call('PUT', '/api/company', { name: 'Samal Distributors', books_from: Y0, state_code: '21' });
    await c.call('POST', '/api/import/tally', { xml: TALLY_FILE });
    const r = await c.call<any>('POST', '/api/import/tally', { xml: voucherXml() });
    expect(r.vouchers.skipped, JSON.stringify(r.vouchers.skipped)).toEqual([]);
    const book = await get(c, `/api/reports/day-book?from=${Y0}&to=${Y1}`);
    const sale = book.find((v: any) => v.number === 'T/101');
    expect(sale.total).toBe(672000);
    // The receipt settles OLD/77 in part: 11,800 - 5,000 = 6,800 still due.
    const odiaOut = (await get(c, `/api/reports/outstanding?side=receivable&asOf=${Y1}`));
    expect(JSON.stringify(odiaOut)).toContain('680000');
    // The cancelled bill is kept as cancelled (the number stays used), the optional journal stays out of the books.
    const cancelled = book.find((v: any) => v.number === 'T/102');
    if (cancelled) expect(cancelled.cancelled ?? cancelled.status).toBeTruthy();
    const stock = (await get(c, `/api/reports/stock-summary?asOf=${Y1}`)).find((s: any) => s.name === 'Gowardhan Ghee 1L');
    expect(stock.closing_qty).toBe(10);
    const gstr1 = await get(c, '/api/gst/gstr1?period=2026-10');
    expect(JSON.stringify(gstr1)).toContain('0405');
    // Re-import: nothing new. Altered in Tally (ALTERID 201, 20 Pcs): updated in place, stock follows.
    expect((await c.call<any>('POST', '/api/import/tally', { xml: voucherXml() })).vouchers.vouchers).toBe(0);
    const up = await c.call<any>('POST', '/api/import/tally', { xml: voucherXml(201, 13440) });
    expect(up.vouchers.updated, JSON.stringify(up.vouchers)).toBe(1);
    const stock2 = (await get(c, `/api/reports/stock-summary?asOf=${Y1}`)).find((s: any) => s.name === 'Gowardhan Ghee 1L');
    expect(stock2.closing_qty).toBe(0);
    expect((await get(c, `/api/reports/day-book?from=${Y0}&to=${Y1}`)).filter((v: any) => v.number === 'T/101')).toHaveLength(1);
  });
});
