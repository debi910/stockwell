// Ask Stockwell's answers: the AI only says what is asked; every figure is read from the books by the asker's rules.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { addDays, todayISO } from '../../src/core/dates';
import { answer, matchNames, periodOf, readIntent, runModels, AskLimitError, offline, type AskDeps, type Role } from '../../src/cloud/ask';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;
const today = todayISO();

/** The asker, reading through the same routes and rules as the screens, with the AI's reply scripted. */
function deps(token: string | null, said: string | ((q: string) => string), role: Role = 'owner'): AskDeps & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked, role, today, company: 'Samal Distributors',
    async get(path) {
      const res = await ctx.app.inject({ method: 'GET', url: path, headers: token ? { 'x-stockwell-token': token } : {} });
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    },
    async model(messages) {
      const q = messages[messages.length - 1].content;
      asked.push(q);
      return typeof said === 'string' ? said : said(q);
    },
  };
}

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: addDays(today, -45), partyId: m.supplier.id, lines: [{ itemId: m.ghee.id, qty: 14, rate: 55000 }, { itemId: m.curd.id, qty: 20, rate: 4000, batchNo: 'B1', expiryDate: addDays(today, 90) }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 12, rate: 60000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: addDays(today, -40), partyId: m.kalpana.id, lines: [{ itemId: m.curd.id, qty: 10, rate: 4500, batchNo: 'B1', expiryDate: addDays(today, 90) }] });
});

describe('Ask Stockwell', () => {
  it('tells what a party owes, from the books, by a loosely typed name', async () => {
    const r = await answer('how much ramesh owes', [], deps(null, '{"do":"balance","party":"ramesh"}'));
    expect(r.text).toMatch(/^Ramesh Stores owes you ₹8,064\./);
    expect(r.text).toMatch(/1 bill pending/);
    expect(r.open?.[0]).toMatchObject({ screen: 'ledger-report', props: { id: m.ramesh.id } });
    // Words around the JSON, as small models sometimes add, are ignored.
    const again = await answer('ramesh balance', [], deps(null, 'Sure! {"do":"balance","party":"Ramesh Stores"} Hope this helps.'));
    expect(again.text).toMatch(/owes you ₹8,064/);
  });

  it('asks which one when a name fits several parties, and says so when none fits', async () => {
    await ctx.call('POST', '/api/ledgers', { name: 'Ramesh Traders', group_id: m.g('Sundry Debtors') });
    const r = await answer('ramesh', [], deps(null, '{"do":"balance","party":"ramesh"}'));
    expect(r.text).toMatch(/Which one/);
    expect(r.chips).toEqual(['How much does Ramesh Stores owe?', 'How much does Ramesh Traders owe?']);
    expect((await answer('x', [], deps(null, '{"do":"balance","party":"Zebra Mart"}'))).text).toMatch(/No party or ledger is called "Zebra Mart"/);
  });

  it('lists pending bills, overdue bills and who owes the most', async () => {
    const bills = await answer('bills of kalpana', [], deps(null, '{"do":"bills","party":"kalpana"}'));
    expect(bills.table?.rows).toHaveLength(1);
    expect(bills.table?.rows[0][2]).toBe('₹473');
    expect(bills.table?.rows[0][3]).toBe('33 days');
    const all = await answer('who owes', [], deps(null, '{"do":"outstanding","kind":"receivable"}'));
    expect(all.text).toBe('2 parties owe you ₹8,537, ₹473 of it past the due date.');
    expect(all.table?.rows.map((r) => r[0])).toEqual(['Ramesh Stores', 'Kalpana Kirana']);
    // An old advance lowers what is owed, but is never counted as late.
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: addDays(today, -60), accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 100000 }] });
    expect((await answer('who owes', [], deps(null, '{"do":"outstanding","kind":"receivable"}'))).text).toBe('2 parties owe you ₹7,537, ₹473 of it past the due date.');
    const late = await answer('overdue', [], deps(null, '{"do":"overdue"}'));
    expect(late.table?.rows).toEqual([['Kalpana Kirana', '₹473', '33 days']]);
    expect((await answer('payables', [], deps(null, '{"do":"outstanding","kind":"payable"}'))).text).toBe('You owe ₹9,464 to 1 supplier, ₹9,464 of it past the due date.');
  });

  it('gives sales for a period, in total, by party and by item', async () => {
    const month = await answer('sales', [], deps(null, '{"do":"sales","period":"last_30_days","by":"total"}'));
    expect(month.text).toBe('Sales in the last 30 days: ₹8,064 from 1 bill.');
    const year = await answer('top customers', [], deps(null, '{"do":"sales","period":"this_year","by":"party","party":"","item":""}'));
    expect(year.table?.rows.map((r) => r.slice(0, 2))).toEqual([['Ramesh Stores', '₹8,064'], ['Kalpana Kirana', '₹473']]);
    const items = await answer('top items', [], deps(null, '{"do":"sales","period":"this_year","by":"item"}'));
    expect(items.table?.head).toEqual(['Item', 'Value (before GST)', 'Qty']);
    expect(items.table?.rows[0]).toEqual(['Patanjali Cow Ghee 1L', '₹7,200', '13']);
    const one = await answer('ghee sales', [], deps(null, '{"do":"sales","period":"this_year","by":"total","item":"ghee"}'));
    expect(one.text).toMatch(/^Sales of Patanjali Cow Ghee 1L this year .*: ₹7,200 before GST from 1 bill\./);
    expect((await answer('sales', [], deps(null, '{"do":"sales","period":"yesterday","by":"total"}'))).text).toBe('No sales yesterday.');
  });

  it('gives stock, low stock and the day\'s entries', async () => {
    expect((await answer('dahi stock', [], deps(null, '{"do":"stock","item":"dahi"}'))).text).toBe('Gowardhan Dahi 400g: 10 Pcs in stock today.');
    const low = await answer('low', [], deps(null, '{"do":"low_stock"}'));
    expect(low.table?.rows[0][0]).toBe('Patanjali Cow Ghee 1L');
    const day = await answer('bills today', [], deps(null, '{"do":"vouchers","period":"today","type":"sales"}'));
    expect(day.text).toBe('1 Sales entry today, ₹8,064 in all.');
    expect(day.table?.rows[0][2]).toBe('Ramesh Stores');
  });

  it('answers "how do I" from the guide, opens screens, and never offers a Billing operator the Owner\'s screens', async () => {
    const how = await answer('sales return?', [], deps(null, '{"do":"help","answer":"Use a Credit Note.","screen":"credit_note"}'));
    expect(how).toMatchObject({ text: 'Use a Credit Note.', open: [{ screen: 'voucher', props: { type: 'credit_note' } }] });
    expect((await answer('open p&l', [], deps(null, '{"do":"open","screen":"profit_loss"}'))).open?.[0].screen).toBe('profit-loss');
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token as string;
    await ctx.app.inject({ method: 'POST', url: '/api/users', headers: { 'x-stockwell-token': owner }, payload: { name: 'Ravi', role: 'operator', password: 'bill123' } });
    const op = (await ctx.call('POST', '/api/login', { name: 'Ravi', password: 'bill123' })).token as string;
    expect((await answer('open p&l', [], deps(op, '{"do":"open","screen":"profit_loss"}', 'operator'))).text).toMatch(/cannot see this/);
    // The operator still gets the day's answers, read with their own login.
    expect((await answer('ramesh', [], deps(op, '{"do":"balance","party":"ramesh"}', 'operator'))).text).toMatch(/owes you ₹8,064/);
    // Without a login, a protected read is refused, not answered.
    expect((await answer('ramesh', [], deps(null, '{"do":"balance","party":"ramesh"}'))).text).toMatch(/cannot see this|Stockwell could not/);
  });

  it('knows the rest of the books: salesman and area, purchases, collections, profit, expenses, cash and bank, GST', async () => {
    await ctx.call('POST', '/api/salesmen', { name: 'Ravi Kumar', area: 'Saheed Nagar' });
    await ctx.call('PUT', `/api/ledgers/${m.ramesh.id}`, { salesman: 'Ravi Kumar' });
    await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: today, accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 300000 }] });
    const rent = await ctx.call('POST', '/api/ledgers', { name: 'Godown Rent', group_id: m.g('Indirect Expenses') });
    await ctx.call('POST', '/api/vouchers', { type: 'payment', date: today, accountId: m.bank.id, entries: [{ ledgerId: rent.id, amount: 1500000 }] });
    // One salesman's sales, typed loosely; by area with what was collected and is still due.
    const ravi = await answer('ravi sales', [], deps(null, '{"do":"sales","period":"this_year","by":"total","salesman":"ravi"}'));
    expect(ravi.text).toMatch(/^Sales by Ravi Kumar this year .*: ₹8,064 from 1 bill\./);
    const areas = await answer('area wise', [], deps(null, '{"do":"sales","period":"this_year","by":"beat"}'));
    expect(areas.table?.head).toEqual(['Area', 'Sales', 'Bills', 'Collected', 'Due now']);
    expect(areas.table?.rows[0]).toEqual(['Saheed Nagar', '₹8,064', '1', '₹3,000', '₹5,064']);
    expect((await answer('x', [], deps(null, '{"do":"sales","period":"this_year","area":"old town"}'))).text).toMatch(/^Sales in Old Town this year .*: ₹473/);
    // How much billing a party has done.
    expect((await answer('ramesh billing', [], deps(null, '{"do":"sales","period":"this_year","by":"total","party":"ramesh"}'))).text).toMatch(/^Sales to Ramesh Stores this year .*: ₹8,064/);
    const buys = await answer('purchases', [], deps(null, '{"do":"purchases","period":"this_year","by":"party"}'));
    expect(buys.text).toMatch(/^Purchases this year .*: ₹9,464 from 1 bill\./);
    expect(buys.table?.rows).toEqual([['Parag Milk Foods Ltd', '₹9,464', '1']]);
    const coll = await answer('collection by salesman', [], deps(null, '{"do":"collections","period":"this_month","by":"salesman"}'));
    expect(coll.text).toBe('Received this month: ₹3,000.');
    expect(coll.table?.rows).toEqual([['Ravi Kumar', '₹3,000', '₹5,064']]);
    const profit = await answer('profit', [], deps(null, '{"do":"profit","period":"this_year"}'));
    expect(profit.text).toMatch(/net loss of ₹/);
    expect(profit.text).toMatch(/Gross profit ₹100 \(1.3% of sales of ₹7,650 before GST\), less running expenses of ₹15,000/);
    const exp = await answer('expenses', [], deps(null, '{"do":"expenses","period":"this_month"}'));
    expect(exp.table?.rows).toEqual([['Godown Rent', '₹15,000']]);
    const cash = await answer('bank balance', [], deps(null, '{"do":"cash_bank"}'));
    expect(cash.table?.rows).toContainEqual(['SBI Current A/c', '₹4,88,000']);
    const tax = await answer('gst', [], deps(null, '{"do":"gst","period":"this_month"}'));
    expect(tax.text).toMatch(/^GST for .*: tax on sales ₹864 \(on ₹7,200 of taxable sales\)/);
    // A Billing operator is not told the profit.
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token as string;
    await ctx.app.inject({ method: 'POST', url: '/api/users', headers: { 'x-stockwell-token': owner }, payload: { name: 'Sonu', role: 'operator', password: 'bill123' } });
    const op = (await ctx.call('POST', '/api/login', { name: 'Sonu', password: 'bill123' })).token as string;
    expect((await answer('profit', [], deps(op, '{"do":"profit","period":"this_year"}', 'operator'))).text).toMatch(/cannot see this/);
    expect((await answer('cash', [], deps(op, '{"do":"cash_bank"}', 'operator'))).text).toMatch(/cannot see this/);
  });

  it('says when a party was last sent a payment reminder, and which late parties were not reminded', async () => {
    expect((await answer('last reminder kalpana', [], deps(null, '{"do":"reminder","party":"kalpana"}'))).text).toBe('No payment reminder has been sent to Kalpana Kirana from Stockwell yet.');
    const none = await answer('reminders', [], deps(null, '{"do":"reminder","party":""}'));
    expect(none.text).toMatch(/^1 late party had no reminder in the last 7 days \(₹473 overdue\)\./);
    // The WhatsApp button notes each reminder with what was due then.
    await ctx.call('POST', `/api/reports/reminder/${m.kalpana.id}/sent`, {});
    const one = await answer('last reminder kalpana', [], deps(null, '{"do":"reminder","party":"kalpana"}'));
    expect(one.text).toMatch(/^Kalpana Kirana was last reminded on WhatsApp today \(.*\), when ₹473 was due\. 1 reminder sent in all\.$/);
    const all = await answer('reminders', [], deps(null, '{"do":"reminder","party":""}'));
    expect(all.text).toMatch(/^Every late party was reminded in the last 7 days\. Latest reminders:/);
    expect(all.table?.rows[0][0]).toBe('Kalpana Kirana');
  });

  it('copes with an AI that does not answer in JSON', async () => {
    expect((await answer('hello', [], deps(null, 'Hello! How can I help?'))).text).toBe('Hello! How can I help?');
    expect((await answer('how to make receipt', [], deps(null, '{"broken'))).text).toMatch(/Receipt/);
    expect(readIntent('{"do":"x","party":"a \\"}\\" b"}')?.party).toBe('a "}" b');
    expect(readIntent('no json')).toBeNull();
    // Earlier questions go along, so "and last month?" can follow on; nothing else is sent.
    const d = deps(null, '{"do":"sales","period":"last_month","by":"total"}');
    await answer('and last month?', ['sales this month'], d);
    expect(d.asked).toEqual(['and last month?']);
  });
});

describe('Ask Stockwell parts', () => {
  it('reads periods the Indian way (April year)', () => {
    expect(periodOf('this_year', '2026-12-05')).toMatchObject({ from: '2026-04-01', to: '2026-12-05' });
    expect(periodOf('last_year', '2026-02-10')).toMatchObject({ from: '2024-04-01', to: '2025-03-31' });
    expect(periodOf('last_month', '2026-01-15')).toMatchObject({ from: '2025-12-01', to: '2025-12-31' });
    expect(periodOf('this_week', '2026-12-05')).toMatchObject({ from: '2026-11-30', to: '2026-12-05' }); // a Saturday
    expect(periodOf('2026-10', '2026-12-05')).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(periodOf('2026-10-01..2026-10-15', '2026-12-05')).toMatchObject({ from: '2026-10-01', to: '2026-10-15' });
    expect(periodOf('nonsense', '2026-12-05')).toMatchObject({ from: '2026-12-01', to: '2026-12-05' });
  });

  it('finds names loosely', () => {
    const rows = [{ name: 'Ramesh Stores' }, { name: 'M/s Kalpana Kirana' }, { name: 'Patanjali Cow Ghee 1L' }];
    expect(matchNames(rows, 'kalpana').best?.name).toBe('M/s Kalpana Kirana');
    expect(matchNames(rows, 'cow ghee').best?.name).toBe('Patanjali Cow Ghee 1L');
    expect(matchNames(rows, 'RAMESH STORES').best?.name).toBe('Ramesh Stores');
    expect(matchNames(rows, 'zebra mart').best).toBeNull();
  });

  it('skips a model that is not free and remembers the one that worked; stops when the free allowance is used up', async () => {
    let kept = '';
    const tried: string[] = [];
    const call = async (model: string) => { tried.push(model); if (model === 'big') throw new Error('5018: only on the Workers Paid plan'); return { response: 'ok' }; };
    expect(await runModels({ models: ['big', 'small'], messages: [], call, worked: (x) => { kept = x; } })).toBe('ok');
    expect(tried).toEqual(['big', 'small']);
    expect(kept).toBe('big,small::small');
    tried.length = 0;
    await runModels({ models: ['big', 'small'], first: kept, messages: [], call, worked: () => {} });
    expect(tried).toEqual(['small']);
    // A new model list (a better model added) tries the list's own order again, not the one remembered from before.
    tried.length = 0;
    await runModels({ models: ['big', 'tiny', 'small'], first: kept, messages: [], call, worked: () => {} });
    expect(tried).toEqual(['big', 'tiny']);
    // What was remembered by an older Stockwell (a bare model name) does not count either.
    tried.length = 0;
    await runModels({ models: ['big', 'small'], first: 'small', messages: [], call, worked: () => {} });
    expect(tried).toEqual(['big', 'small']);
    await expect(runModels({ models: ['a', 'b'], messages: [], call: async () => { throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); }, worked: () => {} })).rejects.toBeInstanceOf(AskLimitError);
  });

  it('without the AI, still points to the right screen', () => {
    const r = offline('how do I enter a receipt', 'operator');
    expect(r.text).toMatch(/Receipt/);
    expect(r.open?.some((o) => o.props?.type === 'receipt')).toBe(true);
    expect(offline('show the balance sheet', 'operator').open?.some((o) => o.screen === 'balance-sheet')).toBe(false);
  });
});
