// Ask Stockwell's business sense: briefs, comparisons and why, party and item profiles, lapsed customers, slow stock and
// margins. Every figure is checked against the books' own reports, and the AI's words are kept only when each number
// in them is one of the books' figures.
import { beforeEach, describe, expect, it } from 'vitest';
import { seedDistributor, setup } from './helpers';
import { addDays, todayISO } from '../../src/core/dates';
import { answer, modelText, readIntent, type AskDeps, type AskMessage, type Role } from '../../src/cloud/ask';
import { checkedInsight, previousPeriod, shiftMonths } from '../../src/cloud/askInsight';
import { periodOf } from '../../src/cloud/ask';

let ctx: Awaited<ReturnType<typeof setup>>;
let m: Awaited<ReturnType<typeof seedDistributor>>;
let atta: { id: number };
let rent: { id: number };
const today = todayISO();
const day = (n: number) => addDays(today, n);

type Model = (q: string, messages: AskMessage[], purpose?: string) => string;
/** The asker, through the same routes and rules as the screens; the AI's two jobs scripted. */
function deps(token: string | null, route: string, explain: Model | string = '', role: Role = 'owner'): AskDeps & { calls: { purpose?: string; messages: AskMessage[] }[]; reads: string[] } {
  const calls: { purpose?: string; messages: AskMessage[] }[] = [];
  const reads: string[] = [];
  return {
    calls, reads, role, today, company: 'Samal Distributors',
    async get(path) {
      reads.push(path);
      const res = await ctx.app.inject({ method: 'GET', url: path, headers: token ? { 'x-stockwell-token': token } : {} });
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    },
    async model(messages, purpose) {
      calls.push({ purpose, messages });
      const q = messages[messages.length - 1].content;
      if (purpose === 'explain') return typeof explain === 'string' ? explain : explain(q, messages, purpose);
      return route;
    },
  };
}
const factsOf = (msgs: AskMessage[]) => msgs[msgs.length - 1].content.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
/** A well-behaved AI: quotes the first figure in the facts and names a next step. */
const quoting: Model = (_q, msgs) => {
  const f = factsOf(msgs).join(' ');
  const money = f.match(/₹[\d,]+/)?.[0] ?? '';
  return `The key figure is ${money}. Call the parties that are late and follow up this week.`;
};

beforeEach(async () => {
  ctx = await setup();
  m = await seedDistributor(ctx.call);
  const pcs = m.pcs;
  const g = await ctx.call<any[]>('GET', '/api/stock-groups');
  atta = await ctx.call('POST', '/api/items', { name: 'Patanjali Chakki Atta 5kg', unit_id: pcs, stock_group_id: g.find((x) => x.name === 'Patanjali').id, hsn: '1101', gst_rate: 0, sale_rate: 25000, purchase_rate: 20000 });
  rent = await ctx.call('POST', '/api/ledgers', { name: 'Godown Rent', group_id: m.g('Indirect Expenses') });
  await ctx.call('POST', '/api/vouchers', { type: 'purchase', date: day(-130), partyId: m.supplier.id, lines: [
    { itemId: m.ghee.id, qty: 100, rate: 55000 },
    { itemId: m.curd.id, qty: 200, rate: 4000, batchNo: 'B1', expiryDate: day(30) },
    { itemId: atta.id, qty: 20, rate: 20000 },
  ] });
  // Ramesh buys ghee every 10 days, right up to last week (4 a time, under the scheme's 10).
  for (let n = -120; n <= -5; n += 10) await ctx.call('POST', '/api/vouchers', { type: 'sales', date: day(n), partyId: m.ramesh.id, lines: [{ itemId: m.ghee.id, qty: 4, rate: 60000 }] });
  // Kalpana bought curd three times, then stopped.
  for (const n of [-100, -80, -60]) await ctx.call('POST', '/api/vouchers', { type: 'sales', date: day(n), partyId: m.kalpana.id, lines: [{ itemId: m.curd.id, qty: 30, rate: 4500, batchNo: 'B1', expiryDate: day(30) }] });
  await ctx.call('POST', '/api/vouchers', { type: 'sales', date: today, partyId: m.kolkata.id, lines: [{ itemId: m.ghee.id, qty: 5, rate: 60000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'receipt', date: day(-20), accountId: m.bank.id, entries: [{ ledgerId: m.ramesh.id, amount: 1000000 }] });
  await ctx.call('POST', '/api/vouchers', { type: 'payment', date: today, accountId: m.bank.id, entries: [{ ledgerId: rent.id, amount: 1500000 }] });
});

describe('Ask Stockwell understands the business', () => {
  it('gives a brief of the business, and keeps the AI\'s reading only when its numbers are the books\'', async () => {
    const d = deps(null, '{"do":"brief"}', quoting);
    const r = await answer('how is my business doing', [], d);
    expect(r.text).toMatch(/^How Samal Distributors stands today/);
    const rows = Object.fromEntries(r.table!.rows.map((x) => [x[0], x[1]]));
    // Each line matches the books' own reports.
    const owed = await ctx.call<any[]>('GET', `/api/reports/outstanding?kind=receivable&asOf=${today}`);
    expect(rows['Customers owe']).toBe(`₹${(owed.reduce((t, b) => t + b.pending, 0) / 100).toLocaleString('en-IN')}`);
    const dash = await ctx.call('GET', `/api/dashboard?asOf=${today}`);
    expect(rows['Sales today']).toBe(`₹${(dash.today.sales.amount / 100).toLocaleString('en-IN')}`);
    expect(rows['Cash and bank']).toBe(`₹${(dash.money.total / 100).toLocaleString('en-IN')}`);
    expect(rows['Items to reorder']).toBe(String(dash.stock.low));
    const pay = await ctx.call<any[]>('GET', `/api/reports/outstanding?kind=payable&asOf=${today}`);
    expect(rows['You owe suppliers']).toBe(`₹${(-pay.reduce((t, b) => t + b.pending, 0) / 100).toLocaleString('en-IN')}`);
    expect(rows['Stopped buying (30 days)']).toBe('1');
    // The books go back 130 days, so the pace of sales over 120 days is known.
    const sold = (await ctx.call('GET', `/api/reports/sales-by?by=party&from=${day(-119)}&asOf=${today}`)).totals.total;
    expect(rows['Days of sales unpaid']).toBe(String(Math.round(owed.reduce((t, b) => t + b.pending, 0) / (sold / 120))));
    expect(r.insight).toMatch(/^The key figure is ₹[\d,]+\. Call the parties/);
    // The facts the AI got name the lapsed party, and the AI was asked only twice (route, then explain).
    expect(d.calls.map((c) => c.purpose)).toEqual(['route', 'explain']);
    expect(factsOf(d.calls[1].messages).join('\n')).toMatch(/Kalpana Kirana/);
    // A made-up figure loses the AI's words; the books' figures still stand.
    const wrong = await answer('how is my business doing', [], deps(null, '{"do":"brief"}', 'Sales grew 37% to ₹9,99,999 this month, well done.'));
    expect(wrong.insight).toBeUndefined();
    expect(wrong.table?.rows.length).toBe(r.table!.rows.length);
    // The AI failing (or its allowance running out) while explaining loses only the extra words.
    const broken = await answer('how is my business doing', [], deps(null, '{"do":"brief"}', () => { throw new Error('4006: daily free allocation'); }));
    expect(broken.insight).toBeUndefined();
    expect(broken.table?.rows.length).toBe(r.table!.rows.length);
  });

  it('compares two periods and says which parties, items and brands moved it', async () => {
    const a = periodOf(`${day(-29)}..${today}`, today);
    const b = periodOf(`${day(-69)}..${day(-30)}`, today);
    const books = async (from: string, to: string) => (await ctx.call('GET', `/api/reports/sales-by?by=party&from=${from}&asOf=${to}`)).totals.total as number;
    const [now, before] = [await books(a.from, a.to), await books(b.from, b.to)];
    const r = await answer('why are sales down', [], deps(null, `{"do":"compare","metric":"sales","period":"${a.from}..${a.to}","against":"${b.from}..${b.to}","by":"party"}`, quoting));
    expect(r.text).toContain(`₹${(now / 100).toLocaleString('en-IN')}`);
    expect(r.text).toContain(`against ₹${(before / 100).toLocaleString('en-IN')}`);
    const kalpana = r.table!.rows.find((x) => x[0] === 'Kalpana Kirana')!;
    expect(kalpana[1]).toBe('₹0');
    expect(kalpana[3]).toMatch(/^−₹/);
    expect(r.table!.rows.find((x) => x[0] === 'Kolkata Traders')?.[2]).toBe('₹0');
    expect(r.insight).toBeTruthy();
    // By brand: item lines, before GST.
    const brand = await answer('brand', [], deps(null, `{"do":"compare","metric":"sales","period":"${a.from}..${a.to}","against":"${b.from}..${b.to}","by":"brand"}`));
    expect(brand.text).toMatch(/^Sales before GST/);
    expect(brand.table!.rows.map((x) => x[0]).sort()).toEqual(['Parag Milk Foods', 'Patanjali']);
    // Profit and expenses compare the Profit & Loss of both periods.
    const exp = await answer('expenses', [], deps(null, '{"do":"compare","metric":"expenses","period":"this_month"}'));
    expect(exp.table?.rows[0]).toEqual(['Godown Rent', '₹15,000', '₹0', '+₹15,000']);
    const profit = await answer('profit', [], deps(null, '{"do":"compare","metric":"profit","period":"this_month"}'));
    expect(profit.table?.rows.map((x) => x[0])).toEqual(['Sales (before GST)', 'Gross profit', 'Running expenses', 'Net profit', 'Gross margin']);
  });

  it('finds customers who stopped buying, with their last bill', async () => {
    const r = await answer('which shops stopped ordering', [], deps(null, '{"do":"lapsed","days":30}'));
    expect(r.table?.rows).toEqual([['Kalpana Kirana', expect.stringMatching(/^\d+-\w{3}-\d{2}$/), '₹1,418']]);
    expect(r.table!.rows[0][1]).toBe((await import('../../src/core/dates')).shortDate(day(-60)));
    expect(r.chips).toEqual(['Tell me about Kalpana Kirana']);
    // Ramesh, who buys every 10 days, is not on it.
    expect(JSON.stringify(r)).not.toContain('Ramesh');
  });

  it('shows stock that is not moving, and what the stock is worth', async () => {
    const r = await answer('dead stock', [], deps(null, '{"do":"slow_stock","days":60}'));
    const summary = await ctx.call<any[]>('GET', `/api/reports/stock-summary?asOf=${today}`);
    const worth = summary.filter((x) => x.closing_qty > 0).reduce((t, x) => t + x.value, 0);
    expect(r.text).toContain(`Stock today: ₹${(worth / 100).toLocaleString('en-IN')}`);
    // Curd last went out 60 days ago, atta never: neither moved in the last 60 days.
    expect(r.table?.rows).toEqual([['Gowardhan Dahi 400g', '110 Pcs', '₹4,400'], ['Patanjali Chakki Atta 5kg', '20 Pcs', '₹4,000']]);
    expect(r.text).toContain('2 items did not go out at all in the last 60 days: ₹8,400 is stuck in them.');
    // Over 90 days curd did move, 60 of them against 110 left: slow, not dead.
    const ninety = await answer('slow stock', [], deps(null, '{"do":"slow_stock","days":90}'));
    expect(ninety.table?.rows.map((x) => x[0])).toEqual(['Patanjali Chakki Atta 5kg']);
    expect(ninety.more?.[0].table?.rows.find((x) => x[0] === 'Gowardhan Dahi 400g')).toEqual(['Gowardhan Dahi 400g', '110 Pcs', '₹4,400', '165 days']);
  });

  it('works out margins by item and brand, and keeps them from a Billing operator', async () => {
    const r = await answer('margin', [], deps(null, '{"do":"margin","period":"this_year","by":"item"}'));
    const ghee = r.table!.rows.find((x) => x[0] === 'Patanjali Cow Ghee 1L')!;
    expect(ghee[3]).toBe('8.3%');
    const curd = r.table!.rows.find((x) => x[0] === 'Gowardhan Dahi 400g')!;
    expect(curd[3]).toBe('11.1%');
    // A year, item by item, is too heavy for the free plan: the last 3 months are used, and it says so.
    expect(r.text).toMatch(/Items sold in the last 3 months \(.*\): .* Item by item, Stockwell looks at 3 months at most/);
    const reads = deps(null, '{"do":"compare","metric":"sales","period":"this_year","by":"item"}');
    const cmp = await answer('items this year vs last', [], reads);
    expect(cmp.text).toMatch(/Item by item, Stockwell looks at 3 months at most/);
    const asked = reads.reads.filter((x) => x.includes('sales-by')).map((x) => new URLSearchParams(x.split('?')[1]));
    for (const q of asked) expect((Date.parse(q.get('asOf')!) - Date.parse(q.get('from')!)) / 864e5).toBeLessThan(92);
    const brand = await answer('margin', [], deps(null, '{"do":"margin","period":"this_year","by":"brand"}'));
    expect(brand.table!.rows.map((x) => x[0])).toEqual(['Patanjali', 'Parag Milk Foods']);
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await ctx.call('POST', '/api/login', { name: 'Papa', password: 'secret1' })).token as string;
    await ctx.app.inject({ method: 'POST', url: '/api/users', headers: { 'x-stockwell-token': owner }, payload: { name: 'Ravi', role: 'operator', password: 'bill123' } });
    const op = (await ctx.call('POST', '/api/login', { name: 'Ravi', password: 'bill123' })).token as string;
    expect((await answer('margin', [], deps(op, '{"do":"margin"}', '', 'operator'))).text).toMatch(/cannot see this/);
    // The operator's item answer has no cost, value or margin; the brief has no profit, cash or margin.
    const item = await answer('ghee', [], deps(op, '{"do":"item","item":"ghee"}', '', 'operator'));
    expect(item.text).not.toMatch(/margin|worth|cost/);
    expect(item.text).toMatch(/in stock today/);
    const b = await answer('brief', [], deps(op, '{"do":"brief"}', '', 'operator'));
    expect(b.table!.rows.map((x) => x[0])).not.toContain('Gross margin this month');
    expect(b.table!.rows.map((x) => x[0])).not.toContain('Cash and bank');
    expect(b.table!.rows.map((x) => x[0])).toContain('Customers owe');
  });

  it('tells everything about one party: dues, buying by month, last bill, payments, what they buy', async () => {
    const d = deps(null, '{"do":"party","party":"ramesh"}', quoting);
    const r = await answer('tell me about ramesh', [], d);
    const led = (await ctx.call<any[]>('GET', `/api/ledgers?asOf=${today}`)).find((l) => l.id === m.ramesh.id);
    expect(r.text).toContain(`Ramesh Stores owes you ₹${(led.balance / 100).toLocaleString('en-IN')}.`);
    expect(r.text).toContain('Last bill on');
    expect(r.text).toContain('Paid you 1 time in the last 180 days, ₹10,000 in all');
    expect(r.text).toContain('Buys most (last 90 days, before GST): Patanjali Cow Ghee 1L');
    expect(r.table!.rows).toHaveLength(6);
    const bought = r.table!.rows.reduce((t, x) => t + Number(x[1].replace(/[₹,]/g, '')), 0);
    const books = await ctx.call('GET', `/api/reports/sales-by?by=party&partyId=${m.ramesh.id}&from=${shiftMonths(`${today.slice(0, 7)}-01`, -5)}&asOf=${today}`);
    expect(bought * 100).toBe(books.totals.total);
    expect(r.insight).toBeTruthy();
    // A supplier: what you owe, what you bought.
    const s = await answer('parag', [], deps(null, '{"do":"party","party":"parag milk"}'));
    expect(s.text).toMatch(/^You owe Parag Milk Foods Ltd ₹/);
    expect(s.text).toMatch(/Bought from them ₹[\d,]+ in the last 6 months, in 1 bill/);
  });

  it('tells everything about one item: stock, pace, days left, margin, batches, buyers', async () => {
    const r = await answer('how is ghee selling', [], deps(null, '{"do":"item","item":"cow ghee"}'));
    // Sold 4 a time to Ramesh (every 10 days) and 5 to Kolkata today: 9 bills in the last 90 days.
    const sold = (await ctx.call('GET', `/api/reports/sales-by?by=item&itemId=${m.ghee.id}&from=${day(-89)}&asOf=${today}`)).totals.qty;
    expect(r.text).toContain(`Sold ${sold} Pcs in the last 90 days`);
    const left = 100 - 4 * 12 - 5;
    expect(r.text).toContain(`Patanjali Cow Ghee 1L: ${left} Pcs in stock today, worth ₹${(left * 550).toLocaleString('en-IN')}`);
    expect(r.text).toContain(`lasts about ${Math.round(left / (sold / 90))} days`);
    expect(r.text).toContain('margin of 8.3%');
    expect(r.text).toContain('Last bought on');
    const curd = await answer('curd', [], deps(null, '{"do":"item","item":"dahi"}'));
    expect(curd.text).toMatch(/1 batch \(110 Pcs\) expire by/);
  });

  it('answers several questions in one, one after another', async () => {
    const r = await answer('sales today and who owes most', [], deps(null, '{"asks":[{"do":"sales","period":"today","by":"total"},{"do":"outstanding","kind":"receivable"}]}'));
    expect(r.text).toMatch(/^Sales today: ₹3,360 from 1 bill\./);
    expect(r.more).toHaveLength(1);
    expect(r.more![0].text).toMatch(/owe you/);
    expect(readIntent('{"asks":[{"do":"brief"},{"do":"lapsed","days":"45"},{"do":"x"},{"do":"y"}]}')?.asks?.map((a) => a.do)).toEqual(['brief', 'lapsed', 'x']);
    expect(readIntent('{"asks":[{"do":"brief"},{"do":"lapsed","days":"45"}]}')?.asks?.[1].days).toBe(45);
  });
});

describe('Ask Stockwell pieces', () => {
  it('sets each period against the right earlier one', () => {
    const t = '2026-12-22';
    expect(previousPeriod(periodOf('this_month', t), undefined, t)).toMatchObject({ from: '2026-11-01', to: '2026-11-22' });
    expect(previousPeriod(periodOf('2026-10', t), undefined, t)).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
    expect(previousPeriod(periodOf('this_month', '2026-03-31'), undefined, '2026-03-31')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousPeriod(periodOf('this_year', t), undefined, t)).toMatchObject({ from: '2025-04-01', to: '2025-12-22' });
    expect(previousPeriod(periodOf('last_7_days', t), undefined, t)).toMatchObject({ from: '2026-12-09', to: '2026-12-15' });
    expect(previousPeriod(periodOf('this_month', t), 'last_year', t)).toMatchObject({ from: '2025-12-01', to: '2025-12-22' });
    expect(previousPeriod(periodOf('2026-11', t), '2026-10', t)).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    expect(shiftMonths('2024-03-31', -1)).toBe('2024-02-29');
    expect(shiftMonths('2026-01-15', -2)).toBe('2025-11-15');
  });

  it('keeps the AI\'s words only when every number is one of the facts', () => {
    const facts = ['Sales: ₹4,52,000 from 31 bills, up 12%.', 'Kalpana Kirana last bill on 23-Oct-26.'];
    expect(checkedInsight('Sales are ₹4,52,000, up 12%. Call Kalpana Kirana, silent since 23 Oct.', facts, 'q')).toBeTruthy();
    expect(checkedInsight('Sales are ₹4.52 lakh.', facts, 'q')).toBeUndefined();
    expect(checkedInsight('Sales rose 15%.', facts, 'q')).toBeUndefined();
    expect(checkedInsight('{"do":"brief"}', facts, 'q')).toBeUndefined();
    expect(checkedInsight('<think>\n</think>\n**Sales** are steady; follow up the late payers.', facts, 'q')).toBe('Sales are steady; follow up the late payers.');
    expect(checkedInsight('Over the last 30 days sales held up well.', facts, 'what about the last 30 days')).toBeTruthy();
  });

  it('reads either shape of a model\'s answer, without its thinking', () => {
    expect(modelText({ response: '{"do":"brief"}' })).toBe('{"do":"brief"}');
    expect(modelText({ choices: [{ message: { content: '<think>\nhmm {x}\n</think>\n\n{"do":"brief"}' } }] })).toBe('{"do":"brief"}');
    expect(modelText({ response: { do: 'brief' } })).toBe('{"do":"brief"}');
    expect(modelText({ choices: [{ message: { content: null } }] })).toBe('');
  });
});
