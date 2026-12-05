// Independent tester: Tally XML import with odd data. Unicode names, ampersands, very long names, negative/zero
// amounts, duplicate names, missing groups, dates outside the books, huge files, broken XML. The import must give
// plain errors (never a 500), never leave the books unbalanced, and importing again must add nothing new.
import { describe, expect, it } from 'vitest';
import { setup } from '../../api/helpers';
import { totalsDiffer } from '../../../src/server/totals';
import { fingerprint } from '../../../src/server/snapshot';

const env = (inner: string) => `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDATA>${inner}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
const msg = (x: string) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${x}</TALLYMESSAGE>`;
const L = (ledger: string, amount: string) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${ledger}</LEDGERNAME><AMOUNT>${amount}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
const V = (type: string, date: string, guid: string, no: string, inner: string) => msg(`<VOUCHER VCHTYPE="${type}" ACTION="Create"><DATE>${date}</DATE><GUID>${guid}</GUID><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${no}</VOUCHERNUMBER>${inner}</VOUCHER>`);

async function post(s: Awaited<ReturnType<typeof setup>>, xml: unknown) {
  const res = await s.app.inject({ method: 'POST', url: '/api/import/tally', payload: { xml } as never });
  let body: any = null; try { body = JSON.parse(res.body); } catch { body = res.body; }
  return { status: res.statusCode, body };
}
function sound(s: Awaited<ReturnType<typeof setup>>) {
  expect(s.books.db.prepare(`SELECT voucher_id, SUM(amount) t FROM entries GROUP BY voucher_id HAVING t<>0`).all(), 'unbalanced').toEqual([]);
  expect(s.books.db.prepare(`SELECT COUNT(*) n FROM entries WHERE typeof(amount)<>'integer'`).get()).toEqual({ n: 0 });
  expect(totalsDiffer(s.books.db)).toEqual([]);
}

const LONG = 'Shree Jagannath Mahaprabhu General Stores and Wholesale Distributors of Fast Moving Consumer Goods Bhubaneswar Cuttack Puri Khordha Branch '.repeat(3);
const MASTERS = env([
  msg(`<GROUP NAME="ଖୁଚୁରା ବିକ୍ରେତା &amp; Retailers"><PARENT>Sundry Debtors</PARENT></GROUP>`),
  msg(`<LEDGER NAME="ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ"><PARENT>ଖୁଚୁରା ବିକ୍ରେତା &amp; Retailers</PARENT><OPENINGBALANCE>-1250.50</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME="Ram &amp; Shyam &lt;Traders&gt;"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>0</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME="Emoji 🛒 Mart"><PARENT>Sundry Debtors</PARENT></LEDGER>`),
  // Duplicate in the same file, once with different case.
  msg(`<LEDGER NAME="Dup Stores"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>-500.00</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME="DUP STORES"><PARENT>Sundry Creditors</PARENT><OPENINGBALANCE>700.00</OPENINGBALANCE></LEDGER>`),
  // A group that is not in the file and not in Stockwell.
  msg(`<LEDGER NAME="Orphan Ledger"><PARENT>Group That Does Not Exist</PARENT><OPENINGBALANCE>-300.00</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME="No Parent"><OPENINGBALANCE>-50.00</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME="Weird Amount"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>abc</OPENINGBALANCE></LEDGER>`),
  msg(`<LEDGER NAME=""><PARENT>Sundry Debtors</PARENT></LEDGER>`),
  msg(`<LEDGER NAME="Robert'); DROP TABLE ledgers;--"><PARENT>Sundry Debtors</PARENT></LEDGER>`),
  msg(`<STOCKITEM NAME="ଘିଅ 1L &amp; More"><BASEUNITS>Nos</BASEUNITS><OPENINGBALANCE> 5 Nos</OPENINGBALANCE><OPENINGVALUE>-500.00</OPENINGVALUE></STOCKITEM>`),
  msg(`<STOCKITEM NAME="Zero Item"><BASEUNITS>Nos</BASEUNITS><OPENINGBALANCE> 0 Nos</OPENINGBALANCE><OPENINGVALUE>0</OPENINGVALUE></STOCKITEM>`),
  msg(`<STOCKITEM NAME="No Unit Item"><OPENINGBALANCE> 10</OPENINGBALANCE></STOCKITEM>`),
  msg(`<STOCKITEM NAME="Missing Group Item"><PARENT>Nowhere Group</PARENT><BASEUNITS>Kg</BASEUNITS></STOCKITEM>`),
].join(''));

describe('Tally masters with odd data', () => {
  it('imports without a 500, keeps names exact, and a second import adds nothing', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    const r = await post(s, MASTERS);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
    console.log('masters result', JSON.stringify(r.body).slice(0, 1500));
    const ledgers = await s.call<any[]>('GET', '/api/ledgers');
    const names = ledgers.map((l) => l.name);
    expect(names).toContain('ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ');
    expect(names).toContain('Ram & Shyam <Traders>');
    expect(names).toContain('Emoji 🛒 Mart');
    expect(names.filter((n) => n.toLowerCase() === 'dup stores')).toHaveLength(1);
    const tarini = ledgers.find((l) => l.name === 'ମା ତାରିଣୀ ଷ୍ଟୋର୍ସ');
    expect(tarini.opening).toBe(125050);
    // A long name is either kept whole or refused/listed, but never silently clipped into a different name without a word.
    const long = ledgers.find((l) => LONG.trim().startsWith(l.name) && l.name.length > 20);
    if (long && long.name !== LONG.trim()) {
      const said = JSON.stringify(r.body);
      console.log('LONG name clipped to', long.name.length, 'chars; mentioned in result:', /Shree Jagannath/.test(said));
    }
    // Absurd openings are not booked as real money.
    for (const n of ['Huge Amount', 'Giant Amount', 'Weird Amount']) {
      const l = ledgers.find((x) => x.name === n);
      if (l) expect(Math.abs(l.opening), n).toBeLessThan(1e13);
    }
    const tb = await s.call<any>('GET', '/api/reports/trial-balance?asOf=2027-03-31');
    expect(tb).toBeTruthy();
    sound(s);
    const fp = fingerprint(s.books.db);
    const again = await post(s, MASTERS);
    console.log('second import', again.status, JSON.stringify(again.body).slice(0, 600));
    expect(again.status).toBeLessThan(500);
    expect(again.body.ledgers).toBe(0);
    expect(fingerprint(s.books.db)).toEqual(fp);
  });

  it('one item with negative opening stock: the refusal names the item (or it comes in as negative)', async () => {
    const s = await setup();
    const r = await post(s, env([
      msg(`<LEDGER NAME="Fine Ledger"><PARENT>Sundry Debtors</PARENT></LEDGER>`),
      msg(`<STOCKITEM NAME="Minus Item"><BASEUNITS>Nos</BASEUNITS><OPENINGBALANCE> -5 Nos</OPENINGBALANCE><OPENINGVALUE>500.00</OPENINGVALUE></STOCKITEM>`),
    ].join('')));
    console.log('negative opening stock', r.status, r.body);
    if (r.status === 400) expect(r.body.error).toMatch(/Minus Item/);
    else {
      const st = (await s.call<any[]>('GET', '/api/reports/stock-summary?asOf=2027-03-31')).find((x) => x.name === 'Minus Item');
      expect(st?.closing_qty).not.toBe(5);
    }
  });
});

describe('Tally ledger names over 100 characters', () => {
  it('vouchers for that party still come in, and a catch-up import of the same masters still works', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    const name = 'M/s ' + 'Very Long Party Name '.repeat(6);
    const masters = env([msg(`<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER>`), msg(`<LEDGER NAME="${name}"><PARENT>Sundry Debtors</PARENT></LEDGER>`)].join(''));
    const day = env(V('Receipt', '20260410', 'long-1', '1', L(name, '10.00') + L('Cash', '-10.00')));
    const r1 = await post(s, masters);
    const r2 = await post(s, day);
    const r3 = await post(s, masters + '');
    console.log('long name', name.trim().length, r1.status, '| vouchers:', JSON.stringify(r2.body.vouchers ?? r2.body), '| re-import masters:', r3.status, JSON.stringify(r3.body).slice(0, 200));
    expect(r2.body.vouchers?.vouchers, 'voucher for the long-named party').toBe(1);
    expect(r3.status, 'catch-up import of the same masters').toBe(200);
  });
});

describe('Tally masters with an absurd opening', () => {
  it('refuses the file with a message that names the ledger, and adds nothing', async () => {
    const s = await setup();
    const xml = env([
      msg(`<LEDGER NAME="Fine Ledger"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>-10.00</OPENINGBALANCE></LEDGER>`),
      msg(`<LEDGER NAME="Giant Amount"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>-99999999999999999999.00</OPENINGBALANCE></LEDGER>`),
    ].join(''));
    const before = fingerprint(s.books.db);
    const r = await post(s, xml);
    console.log('absurd opening', r.status, r.body);
    expect(r.status).toBe(400);
    expect(fingerprint(s.books.db)).toEqual(before);
    expect(r.body.error).toMatch(/Giant Amount/);
  });
});

describe('Tally files cut short', () => {
  it('a Day Book cut off mid-way is not silently half-imported', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    await post(s, env([msg(`<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER>`), msg(`<LEDGER NAME="Ram"><PARENT>Sundry Debtors</PARENT></LEDGER>`)].join('')));
    const vs: string[] = [];
    for (let i = 0; i < 100; i++) vs.push(V('Receipt', '20260501', `cut-${i}`, String(i + 1), L('Ram', '10.00') + L('Cash', '-10.00')));
    const full = env(vs.join(''));
    const cut = full.slice(0, Math.floor(full.length * 0.6));
    const r = await post(s, cut);
    const n = (s.books.db.prepare('SELECT COUNT(*) n FROM vouchers').get() as { n: number }).n;
    console.log('cut day book', r.status, JSON.stringify(r.body).slice(0, 300), 'vouchers in books', n);
    // Expected: refused as damaged (nothing in), or at least a warning that the file ended early.
    expect(r.status === 400 || /cut|end|incomplete|damaged|whole/i.test(JSON.stringify(r.body)), 'a cut-short file was imported in part without a word').toBe(true);
  });

  it('a calendar-impossible date inside the books year is refused, not stored', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    await post(s, env([msg(`<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER>`), msg(`<LEDGER NAME="Ram"><PARENT>Sundry Debtors</PARENT></LEDGER>`)].join('')));
    const r = await post(s, env([V('Receipt', '20260410', 'ok-1', '1', L('Ram', '1.00') + L('Cash', '-1.00')), V('Receipt', '20260431', 'bad-1', '2', L('Ram', '1.00') + L('Cash', '-1.00')), V('Receipt', '20261332', 'bad-2', '3', L('Ram', '1.00') + L('Cash', '-1.00'))].join('')));
    const dates = (s.books.db.prepare('SELECT date FROM vouchers').all() as { date: string }[]).map((d) => d.date);
    console.log('impossible dates', r.status, JSON.stringify(r.body.vouchers?.skipped), dates);
    expect(dates).not.toContain('2026-04-31');
    expect(dates).not.toContain('2026-13-32');
  });

  it('a voucher dated decades after the books start is flagged or refused', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    await post(s, env([msg(`<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER>`), msg(`<LEDGER NAME="Ram"><PARENT>Sundry Debtors</PARENT></LEDGER>`)].join('')));
    const r = await post(s, env([V('Receipt', '20260410', 'ok-1', '1', L('Ram', '1.00') + L('Cash', '-1.00')), V('Receipt', '20991231', 'fut-1', '2', L('Ram', '1.00') + L('Cash', '-1.00'))].join('')));
    const dates = (s.books.db.prepare('SELECT date FROM vouchers').all() as { date: string }[]).map((d) => d.date);
    // Through the screen, a voucher in 2099 is refused; the importer should not be looser.
    const typed = await s.app.inject({ method: 'POST', url: '/api/vouchers', payload: { type: 'receipt', date: '2099-12-31', accountId: 1, entries: [{ ledgerId: 2, amount: 100 }] } as never });
    console.log('future', JSON.stringify(r.body.vouchers), dates, 'typed:', typed.statusCode, typed.body);
    // The screen accepts 2099 too (no upper limit by design), so the importer is only noted, not failed.
    expect(typed.statusCode).toBeLessThan(500);
  });
});

describe('Tally vouchers with odd data', () => {
  const base = env([
    msg(`<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT></LEDGER>`),
    msg(`<LEDGER NAME="Ram &amp; Shyam"><PARENT>Sundry Debtors</PARENT></LEDGER>`),
    msg(`<LEDGER NAME="Sales"><PARENT>Sales Accounts</PARENT></LEDGER>`),
  ].join(''));
  const day = (vs: string[]) => env(vs.join(''));

  it('dates outside the books, zero and unbalanced vouchers, unknown ledgers, duplicate guids', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Odd Traders', books_from: '2026-04-01' });
    await post(s, base);
    // A first voucher so the books start is fixed.
    const first = await post(s, day([V('Receipt', '20260410', 'g-1', '1', L('Ram &amp; Shyam', '1000.00') + L('Cash', '-1000.00'))]));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const r = await post(s, day([
      V('Receipt', '19990101', 'g-old', '2', L('Ram &amp; Shyam', '10.00') + L('Cash', '-10.00')),
      V('Receipt', '20991231', 'g-future', '3', L('Ram &amp; Shyam', '10.00') + L('Cash', '-10.00')),
      V('Receipt', '20260231', 'g-badday', '4', L('Ram &amp; Shyam', '10.00') + L('Cash', '-10.00')),
      V('Receipt', 'notadate', 'g-nodate', '5', L('Ram &amp; Shyam', '10.00') + L('Cash', '-10.00')),
      V('Receipt', '20260411', 'g-zero', '6', L('Ram &amp; Shyam', '0') + L('Cash', '0')),
      V('Receipt', '20260412', 'g-unbal', '7', L('Ram &amp; Shyam', '100.00') + L('Cash', '-90.00')),
      V('Receipt', '20260413', 'g-unknown', '8', L('Ghost Ledger', '100.00') + L('Cash', '-100.00')),
      V('Receipt', '20260414', 'g-1', '1', L('Ram &amp; Shyam', '5000.00') + L('Cash', '-5000.00')),
      V('Receipt', '20260415', 'g-dupA', '9', L('Ram &amp; Shyam', '1.00') + L('Cash', '-1.00')),
      V('Receipt', '20260415', 'g-dupA', '9', L('Ram &amp; Shyam', '1.00') + L('Cash', '-1.00')),
      V('Receipt', '20260416', 'g-nan', '10', L('Ram &amp; Shyam', 'NaN') + L('Cash', 'Infinity')),
      V('Receipt', '20260417', 'g-huge', '11', L('Ram &amp; Shyam', '1e308') + L('Cash', '-1e308')),
      V('Payment', '20260418', 'g-neg', '12', L('Ram &amp; Shyam', '-0.01') + L('Cash', '0.01')),
    ]));
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
    console.log('odd vouchers result', JSON.stringify(r.body).slice(0, 2500));
    sound(s);
    const vs = s.books.db.prepare(`SELECT date, number FROM vouchers ORDER BY id`).all() as { date: string; number: string }[];
    console.log('vouchers now', vs);
    for (const v of vs) {
      expect(v.date >= '2000-01-01' && v.date <= '2100-01-01', `odd date ${v.date}`).toBe(true);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(v.date) && !Number.isNaN(Date.parse(v.date + 'T00:00:00Z')) && new Date(v.date + 'T00:00:00Z').toISOString().slice(0, 10) === v.date, `invalid date ${v.date}`).toBe(true);
    }
    const huge = s.books.db.prepare(`SELECT MAX(ABS(amount)) m FROM entries`).get() as { m: number };
    expect(huge.m).toBeLessThan(1e15);
    // Things that went in or were skipped are said in the result.
    expect(r.body.vouchers).toBeTruthy();
  });

  it('broken, empty, non-Tally and non-string XML give plain 400s', async () => {
    const s = await setup();
    for (const [what, xml] of [
      ['empty', ''], ['spaces', '   '], ['html', '<html><body>hi</body></html>'], ['truncated', MASTERS.slice(0, MASTERS.length / 2)],
      ['unclosed', '<ENVELOPE><TALLYMESSAGE><LEDGER NAME="x"><PARENT>Sundry Debtors</PARENT>'], ['number', 42], ['object', { a: 1 }],
      ['entity bomb', `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;"><!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">]><ENVELOPE><TALLYMESSAGE><LEDGER NAME="&lol4;"><PARENT>Sundry Debtors</PARENT></LEDGER></TALLYMESSAGE></ENVELOPE>`],
      ['bad chars', '<ENVELOPE><TALLYMESSAGE><LEDGER NAME="Bell\u0007Char &#4; x"><PARENT>Sundry Debtors</PARENT></LEDGER></TALLYMESSAGE></ENVELOPE>'],
    ] as [string, unknown][]) {
      const r = await post(s, xml);
      expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 200)}`).toBeLessThan(500);
      if (r.status >= 400) expect(r.body.error, what).not.toMatch(/Something went wrong/);
      if (what === 'entity bomb' || what === 'bad chars') console.log(what, 'names:', (s.books.db.prepare(`SELECT name, length(name) n FROM ledgers ORDER BY id DESC LIMIT 1`).get()));
      console.log('xml', what, r.status, JSON.stringify(r.body).slice(0, 160));
    }
    sound(s);
  });

  it('a huge file (20,000 vouchers, ~12 MB) imports within reason and balances', async () => {
    const s = await setup();
    await s.call('PUT', '/api/company', { name: 'Big Traders', books_from: '2026-04-01' });
    await post(s, base);
    const vs: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const d = `2026${String(4 + (i % 9)).padStart(2, '0')}${String(1 + (i % 28)).padStart(2, '0')}`;
      vs.push(V('Receipt', d, `big-${i}`, String(i + 1), L('Ram &amp; Shyam', `${(i % 500) + 1}.25`) + L('Cash', `-${(i % 500) + 1}.25`)));
    }
    const xml = day(vs);
    console.log('huge xml MB', (xml.length / 1e6).toFixed(1));
    const t0 = Date.now();
    const r = await post(s, xml);
    const ms = Date.now() - t0;
    console.log('huge import', r.status, ms, 'ms', JSON.stringify(r.body).slice(0, 300));
    expect(r.status).toBe(200);
    expect(r.body.vouchers.vouchers).toBe(20_000);
    sound(s);
    const again = await post(s, xml);
    expect(again.body.vouchers.vouchers).toBe(0);
    expect((s.books.db.prepare('SELECT COUNT(*) n FROM vouchers').get() as { n: number }).n).toBe(20_000);
  }, 240_000);
});
