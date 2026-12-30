// Stockwell Lite: the Windows app on its own. Two PCs at most, no Stockwell Cloud, and a basic Ask Stockwell that
// works out questions on the PC itself (no AI, no internet), answering from the books by the asker's own rules.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp, pcLimit } from '../../src/server/app';
import { liteIntent, mentioned, periodIn, LITE_GUIDES } from '../../src/server/askLite';
import { addDays, todayISO } from '../../src/core/dates';
import { seedDistributor } from './helpers';

const today = todayISO();
const names = {
  parties: ['Ramesh Stores', 'Kalpana Kirana', 'Kolkata Traders', 'Parag Milk Foods Ltd', 'Sri Ganesh Super Mart'],
  ledgers: ['Ramesh Stores', 'Kalpana Kirana', 'SBI Current A/c', 'Cash', 'Rent'],
  items: ['Patanjali Cow Ghee 1L', 'Patanjali Cow Ghee 500ml', 'Gowardhan Dahi 400g', 'Sunrise Garam Masala 100g'],
  salesmen: ['Ravi Kumar'],
  areas: ['Saheed Nagar', 'Old Town'],
};
const intent = (q: string) => liteIntent(q, today, names);

describe('Ask Stockwell, basic: reading a question without AI', () => {
  it('finds parties, items, salesmen and areas named loosely', () => {
    expect(mentioned('how much does ramesh owe', names.parties)).toEqual({ name: 'Ramesh Stores', words: 'ramesh' });
    expect(mentioned('ganesh balance', names.parties)?.name).toBe('Sri Ganesh Super Mart');
    // "ghee" fits two items: the word itself goes on, so the answer lists both.
    expect(mentioned('ghee stock', names.items)).toEqual({ name: '', words: 'ghee' });
    expect(mentioned('stock of ghee 500ml', names.items)?.name).toBe('Patanjali Cow Ghee 500ml');
    expect(mentioned('sales this month', names.parties)).toBeNull();
    expect(mentioned('who owes the most', names.parties)).toBeNull();
  });

  it('reads the period', () => {
    expect(periodIn('sales today', today)).toBe('today');
    expect(periodIn('aaj ka sale', today)).toBe('today');
    expect(periodIn('sales last month', today)).toBe('last_month');
    expect(periodIn('profit this year', today)).toBe('this_year');
    expect(periodIn('collections last week', today)).toBe('last_7_days');
    expect(periodIn('stock', today)).toBeUndefined();
    const m = Number(today.slice(5, 7));
    const y = Number(today.slice(0, 4));
    // A month by name is its latest time up to today.
    expect(periodIn('sales in january', today)).toBe(`${y}-01`);
    if (m < 12) expect(periodIn('sales in december', today)).toBe(`${y - 1}-12`);
  });

  it('works out the common questions', () => {
    expect(intent('How much does Ramesh owe?')).toMatchObject({ do: 'balance', party: 'Ramesh Stores' });
    expect(intent('ramesh ka kitna baki hai')).toMatchObject({ do: 'balance', party: 'Ramesh Stores' });
    expect(intent('pending bills of kalpana')).toMatchObject({ do: 'bills', party: 'Kalpana Kirana' });
    expect(intent('who owes us the most')).toMatchObject({ do: 'outstanding', kind: 'receivable' });
    expect(intent('how much do we owe suppliers')).toMatchObject({ do: 'outstanding', kind: 'payable' });
    expect(intent('overdue bills')).toMatchObject({ do: 'overdue' });
    expect(intent('sales today')).toMatchObject({ do: 'sales', period: 'today', by: 'total' });
    expect(intent('top customers this month')).toMatchObject({ do: 'sales', period: 'this_month', by: 'party' });
    expect(intent('item wise sales last month')).toMatchObject({ do: 'sales', period: 'last_month', by: 'item' });
    expect(intent('area wise sales')).toMatchObject({ do: 'sales', by: 'beat' });
    expect(intent('how much did ravi sell last month')).toMatchObject({ do: 'sales', period: 'last_month', salesman: 'Ravi Kumar' });
    expect(intent('sales in saheed nagar this week')).toMatchObject({ do: 'sales', period: 'this_week', area: 'Saheed Nagar' });
    expect(intent('how much has ramesh bought this year')).toMatchObject({ do: 'sales', period: 'this_year', party: 'Ramesh Stores' });
    expect(intent('purchases this month')).toMatchObject({ do: 'purchases', period: 'this_month' });
    expect(intent('collection today')).toMatchObject({ do: 'collections', period: 'today' });
    expect(intent('collection by salesman this week')).toMatchObject({ do: 'collections', by: 'salesman' });
    expect(intent('profit this year')).toMatchObject({ do: 'profit', period: 'this_year' });
    expect(intent('expenses last month')).toMatchObject({ do: 'expenses', period: 'last_month' });
    expect(intent('cash in hand')).toMatchObject({ do: 'cash_bank' });
    expect(intent('gst to pay this month')).toMatchObject({ do: 'gst', period: 'this_month' });
    expect(intent('ghee stock')).toMatchObject({ do: 'stock', item: 'ghee' });
    expect(intent('stock of dahi')).toMatchObject({ do: 'stock', item: 'Gowardhan Dahi 400g' });
    expect(intent('low stock')).toMatchObject({ do: 'low_stock' });
    expect(intent('dead stock')).toMatchObject({ do: 'slow_stock', days: 60 });
    expect(intent('which customers stopped buying')).toMatchObject({ do: 'lapsed', days: 30 });
    expect(intent('how many bills today')).toMatchObject({ do: 'vouchers', period: 'today', type: 'sales' });
    expect(intent('how is the business doing')).toMatchObject({ do: 'brief' });
    expect(intent('tell me about kalpana')).toMatchObject({ do: 'party', party: 'Kalpana Kirana' });
    expect(intent('how is dahi selling')).toMatchObject({ do: 'item', item: 'Gowardhan Dahi 400g' });
    expect(intent('compare sales with last month')).toMatchObject({ do: 'compare', metric: 'sales', against: 'previous' });
    expect(intent('which brand gives the best margin')).toMatchObject({ do: 'margin', by: 'brand' });
    expect(intent('balance of SBI current')).toMatchObject({ do: 'balance', party: 'SBI Current A/c' });
  });

  it('sends "how do I" questions to the guides, written for Stockwell Lite', () => {
    expect(intent('How do I make a sales return?')).toBeNull();
    expect(intent('how to file gstr1')).toBeNull();
    expect(intent('what can you do')).toBeNull();
    // No cloud, web address, Google Drive or email alerts in Lite's guides.
    const all = JSON.stringify(LITE_GUIDES);
    expect(all).not.toMatch(/Stockwell Cloud|web address|Google Drive|Cloudflare|8-digit/);
    expect(LITE_GUIDES.map((g) => g.id)).not.toContain('email');
    expect(LITE_GUIDES.find((g) => g.id === 'office_pc')?.title).toBe('Connect the second PC');
  });
});

describe('Stockwell Lite on the main PC', () => {
  let ctx: Awaited<ReturnType<typeof buildApp>>;
  let m: Awaited<ReturnType<typeof seedDistributor>>;
  const call = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await ctx.app.inject({ method, url, payload, headers });
    const body = res.body ? JSON.parse(res.body) : null;
    if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode}: ${body?.error}`);
    return body;
  };
  beforeEach(async () => {
    ctx = await buildApp({ dbPath: ':memory:', edition: 'lite' });
    m = await seedDistributor((method, url, payload) => call(method, url, payload));
    await call('POST', '/api/vouchers', { type: 'purchase', date: addDays(today, -45), partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 14, rate: 55000 }] });
    await call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
  });

  it('says it is Lite, and has no Stockwell Cloud', async () => {
    expect(await call('GET', '/api/meta')).toMatchObject({ edition: 'lite', max_pcs: 2, host: 'pc' });
    expect(ctx.cloudCopy).toBeNull();
    await expect(call('GET', '/api/cloud-copy')).rejects.toThrow(/does not use Stockwell Cloud/);
    await expect(call('POST', '/api/cloud-copy/link', { url: 'https://x.workers.dev', code: '12345678' })).rejects.toThrow(/does not use Stockwell Cloud/);
  });

  it('answers questions from the books, with no AI', async () => {
    const ask = (question: string, earlier: string[] = []) => call('POST', '/api/ask', { question, earlier });
    expect((await ask('How much does Ramesh owe?')).text).toMatch(/^Ramesh Stores owes you ₹8,064\./);
    expect((await ask('sales today')).text).toBe('Sales today: ₹8,064 from 1 bill.');
    expect((await ask('and yesterday?', ['sales today'])).text).toBe('No sales yesterday.');
    // 14 bought, 12 sold with 1 free (the 10 + 1 scheme).
    expect((await ask('ghee stock')).text).toBe('Patanjali Cow Ghee 1L: 1 Pcs in stock today.');
    expect((await ask('who owes the most')).table?.rows[0][0]).toBe('Ramesh Stores');
    const how = await ask('How do I take a backup?');
    expect(how.text).toMatch(/^Set up backups \(a pen drive or another folder\):/);
    expect(how.text).not.toMatch(/Google Drive/);
    const pc = await ask('how do i connect the second pc');
    expect(pc.text).toMatch(/^Connect the second PC:/);
    // Something it cannot read still gets a useful pointer.
    expect((await ask('blue elephants')).text).toMatch(/Alt\+G/);
  });

  it('keeps a Billing operator to their own rules', async () => {
    await call('POST', '/api/users', { name: 'Owner', password: 'secret1', role: 'owner' });
    const { token: owner } = await call('POST', '/api/login', { name: 'Owner', password: 'secret1' });
    await call('POST', '/api/users', { name: 'Ravi', password: 'secret2', role: 'operator' }, { 'x-stockwell-token': owner });
    const { token } = await call('POST', '/api/login', { name: 'Ravi', password: 'secret2' });
    const r = await call('POST', '/api/ask', { question: 'profit this year' }, { 'x-stockwell-token': token });
    expect(r.text).toBe('Your login cannot see this. An Owner or Manager can.');
    await expect(call('POST', '/api/ask', { question: 'sales today' })).rejects.toThrow(/log in/i);
  });

  it('lets the main PC and one more PC work, and tells a third PC why not', async () => {
    await call('POST', '/api/users', { name: 'Owner', password: 'secret1', role: 'owner' });
    const from = (ip: string, url: string) => ctx.app.inject({ url, remoteAddress: ip });
    expect((await from('192.168.1.11', '/api/session')).statusCode).toBe(200);
    // A third PC finds the main PC (the setup page's check), then is told plainly.
    expect((await from('192.168.1.12', '/api/meta')).statusCode).toBe(200);
    const third = await from('192.168.1.12', '/api/session');
    expect(third.statusCode).toBe(403);
    expect(third.json()).toMatchObject({ code: 'pc-limit' });
    expect(third.json().error).toMatch(/works on 2 PCs: the main PC and one more\. Another PC \(192\.168\.1\.11\)/);
    // The second PC and the main PC go on working.
    expect((await from('192.168.1.11', '/api/session')).statusCode).toBe(200);
    expect((await from('127.0.0.1', '/api/session')).statusCode).toBe(200);
  });
});

describe('the two-PC limit', () => {
  it('frees a place when a PC has been quiet for two minutes', () => {
    let t = 0;
    const admit = pcLimit(2, 120_000, () => t);
    expect(admit('10.0.0.2', '/api/changes')).toBeNull();
    expect(admit('10.0.0.3', '/api/changes')).toMatch(/Another PC \(10\.0\.0\.2\)/);
    expect(admit('::1', '/api/changes')).toBeNull();
    t = 119_000;
    expect(admit('10.0.0.3', '/api/changes')).not.toBeNull();
    t = 241_000; // 10.0.0.2 last asked at 0
    expect(admit('10.0.0.3', '/api/changes')).toBeNull();
    expect(admit('10.0.0.2', '/api/changes')).toMatch(/Another PC \(10\.0\.0\.3\)/);
  });

  it('is not there in the full Stockwell', async () => {
    const { app } = await buildApp({ dbPath: ':memory:' });
    for (const ip of ['10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5']) expect((await app.inject({ url: '/api/session', remoteAddress: ip })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/meta' })).json().edition).toBeUndefined();
    expect((await app.inject({ method: 'POST', url: '/api/ask', payload: { question: 'sales' } })).statusCode).toBe(404);
  });
});
