// v0.5: the parts made ready for Stockwell Cloud, checked on the PC server (the cloud runs the same routes).
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { mergeVoucherResults, splitTallyXml } from '../../src/core/tallySplit';
import { todayISO } from '../../src/core/dates';
import { VERSION } from '../../src/server/app';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
});

async function sale() {
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: '2026-10-01', partyId: m.supplier.id, refNo: 'P/1', lines: [{ itemId: m.ghee.id, qty: 30, rate: 55000 }] });
  return ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-05', partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
}

describe('bills on A4 or a thermal roll', () => {
  it('prints the company\'s chosen paper, or the paper asked for', async () => {
    const s = await sale();
    const a4 = (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print` })).body;
    expect(a4).toContain('@page { size: A4');
    await ctx.call('PUT', '/api/company', { bill_paper: '80mm' });
    const roll = (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print` })).body;
    expect(roll).toContain('<meta name="stockwell-roll" content="80">');
    expect(roll).not.toMatch(/size: 80mm auto/); // not CSS: Chromium dropped it and saved rolls on a Letter page
    expect(roll).toContain('width: 72mm');
    // Every figure of the bill is on the roll too.
    for (const text of ['Samal Distributors', s.number, 'Ramesh Stores', 'Patanjali Cow Ghee 1L', 'TOTAL', 'CGST', 'SGST', '8,064.00', 'data:image/svg+xml;base64,']) expect(roll).toContain(text);
    const narrow = (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print?paper=58mm` })).body;
    expect(narrow).toContain('width: 48mm');
    const back = (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print?paper=a4` })).body;
    expect(back).toContain('@page { size: A4');
    const bad = await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print?paper=letter` });
    expect(bad.statusCode).toBe(400);
    await expect(ctx.call('PUT', '/api/company', { bill_paper: 'letter' })).rejects.toThrow(/A4, A5, 80 mm or 58 mm/);
  });

  it('marks a cancelled bill on the roll', async () => {
    const s = await sale();
    await ctx.call('POST', `/api/vouchers/${s.id}/cancel`);
    const roll = (await ctx.app.inject({ method: 'GET', url: `/api/vouchers/${s.id}/print?paper=80mm` })).body;
    expect(roll).toContain('CANCELLED');
  });
});

describe('WhatsApp bills', () => {
  it('says the PDF is attached on the PC, and makes no link there', async () => {
    await ctx.call('PUT', '/api/company', { upi_id: 'samal@sbi' });
    const s = await sale();
    const msg = await ctx.call('GET', `/api/vouchers/${s.id}/whatsapp?link=1`);
    expect(msg.text).toContain('is attached');
    expect(msg.text).not.toContain('http');
    expect(msg.phone).toBe('919861012345');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/bill/100000/abcd' })).statusCode).toBe(404);
  });
});

describe('Tally files for a browser to download', () => {
  it('gives both files, and an operator may not take them', async () => {
    await sale();
    const f = await ctx.call('GET', '/api/export/tally-files');
    expect(f).toMatchObject({ id: '100000', name: 'Samal Distributors', vouchers: 2 });
    expect(f.masters).toContain('<LEDGER NAME="Ramesh Stores"');
    expect(f.dayBook).toContain('<VOUCHER');
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token;
    await ctx.app.inject({ method: 'POST', url: '/api/users', payload: { name: 'Bill', role: 'operator', password: 'bill123' }, headers: { 'x-stockwell-token': owner } });
    const op = (await ctx.call('POST', '/api/login', { name: 'Bill', password: 'bill123' })).token;
    expect((await ctx.app.inject({ method: 'GET', url: '/api/export/tally-files', headers: { 'x-stockwell-token': op } })).statusCode).toBe(403);
  });
});

describe('a big Tally file in parts', () => {
  it('brings in the same books whole or cut into parts', async () => {
    await sale();
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: '2026-10-12', accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
    await ctx.call('POST', '/api/vouchers', { type: 'sales', date: '2026-10-20', partyId: m.kalpana.id, lines: [{ itemId: m.ghee.id, qty: 2, rate: 61000 }] });
    const files = await ctx.call('GET', '/api/export/tally-files');
    const parts = splitTallyXml(files.dayBook, 1);
    expect(parts.length).toBe(4);
    for (const p of parts) expect(p).toMatch(/^<\?xml|^<ENVELOPE/);
    expect(splitTallyXml(files.dayBook, 100)).toEqual([files.dayBook]);

    const whole = await setup();
    await whole.call('POST', '/api/import/tally', { xml: files.masters });
    const w = await whole.call('POST', '/api/import/tally', { xml: files.dayBook });
    const cut = await setup();
    await cut.call('POST', '/api/import/tally', { xml: files.masters });
    let merged: any = null;
    for (const p of parts) merged = mergeVoucherResults(merged, (await cut.call('POST', '/api/import/tally', { xml: p })).vouchers);
    expect(merged.vouchers).toBe(w.vouchers.vouchers);
    expect(merged.byType).toEqual(w.vouchers.byType);
    expect([merged.from, merged.to]).toEqual([w.vouchers.from, w.vouchers.to]);
    const asOf = '2026-10-31';
    expect(await cut.call('GET', `/api/reports/trial-balance?asOf=${asOf}`)).toEqual(await whole.call('GET', `/api/reports/trial-balance?asOf=${asOf}`));
    expect(await cut.call('GET', `/api/reports/stock-summary?asOf=${asOf}`)).toEqual(await whole.call('GET', `/api/reports/stock-summary?asOf=${asOf}`));
    // Bringing the parts in again adds nothing.
    let again: any = null;
    for (const p of parts) again = mergeVoucherResults(again, (await cut.call('POST', '/api/import/tally', { xml: p })).vouchers);
    expect(again.vouchers).toBe(0);
    expect(again.already).toBe(w.vouchers.vouchers);
  });
});

describe('the screens know where they run', () => {
  it('reports the PC, with no bill links', async () => {
    const meta = await ctx.call('GET', '/api/meta');
    expect(meta).toMatchObject({ host: 'pc', shareLinks: false, version: VERSION, today: todayISO() });
  });
});
