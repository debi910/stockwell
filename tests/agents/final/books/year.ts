// FINAL QA (books): a whole financial year (1 Apr 2026 to 31 Mar 2027, plus the first days of April 2027) of a
// Bhubaneswar FMCG distributor (Patanjali, Parag Milk Foods, ITC Sunrise), made through Stockwell's own API.
// Fictional firm and parties; nothing from any real firm.
// Deterministic: the same seed gives the same vouchers on every server, so the PC, the Cloudflare driver and
// Stockwell Cloud can be compared to the paisa.
import { type Api, ok, rng, gstin, addDays, monthEnd } from './lib';

export interface YearOpts { seed?: number; billsPerDay?: [number, number]; from?: string; to?: string; log?: (s: string) => void }

export interface World {
  g: (n: string) => number;
  units: Record<string, number>;
  led: Record<string, any>;
  items: Record<string, any>;
  customers: any[];
  suppliers: Record<string, any>;
  godown2: number;
  /** Vouchers the generator meant to save but the server refused, with why (a non-stock refusal is a finding). */
  refused: { what: string; error: string }[];
  counts: Record<string, number>;
  /** Vouchers changed after saving, to check alter/cancel/delete keep the books right. */
  altered: string[]; cancelled: string[]; deleted: string[];
  /** Notable vouchers for later checks. */
  marks: Record<string, any>;
}

const SHELF: Record<string, number> = { ghee: 270, pghee: 240, paneer: 25, milk: 60, cheese: 180 };

export async function masters(api: Api): Promise<World> {
  await ok(api, 'PUT', '/api/company', {
    name: 'Mahanadi FMCG Distributors', address: 'Plot 7, Rasulgarh Industrial Estate\nNear NH-16', city: 'Bhubaneswar', pincode: '751010',
    gstin: gstin('21', 'AAMFM4321K', '1'), phone: '0674-2580000', upi_id: 'mahanadi@sbi', books_from: '2026-04-01', msme_interest_rate: 19.5,
    bank_details: 'SBI Rasulgarh, A/c 0000000000, IFSC SBIN0000000', invoice_terms: 'Goods once sold will be taken back only for expiry. Subject to Bhubaneswar jurisdiction.',
  });
  const groups = await ok(api, 'GET', '/api/groups') as any[];
  const g = (n: string) => groups.find((x) => x.name === n)!.id;
  const unitList = await ok(api, 'GET', '/api/units') as any[];
  const units: Record<string, number> = Object.fromEntries(unitList.map((u) => [u.symbol, u.id]));
  for (const s of ['Ramesh Sahoo', 'Bikash Nayak', 'Sudhir Das']) await ok(api, 'POST', '/api/salesmen', { name: s });
  const sg: Record<string, number> = {};
  for (const s of ['Patanjali', 'Parag Milk Foods', 'ITC Sunrise']) sg[s] = (await ok(api, 'POST', '/api/stock-groups', { name: s })).id;
  const godown2 = (await ok(api, 'POST', '/api/godowns', { name: 'Cuttack Road Godown' })).id;

  const L = async (name: string, group: string, extra: Record<string, unknown> = {}) => ok(api, 'POST', '/api/ledgers', { name, group_id: g(group), ...extra });
  const ledgers = await ok(api, 'GET', '/api/ledgers') as any[];
  const builtin = (n: string) => ledgers.find((l) => l.name === n);
  const led: Record<string, any> = {
    cash: builtin('Cash'), sales: builtin('Sales'), purchase: builtin('Purchase'), cgst: builtin('CGST'), sgst: builtin('SGST'), igst: builtin('IGST'), roundoff: builtin('Round Off'),
  };
  led.bank = await L('SBI Current A/c', 'Bank Accounts', { opening: 18_45_000_00 });
  await ok(api, 'PUT', `/api/ledgers/${led.cash.id}`, { opening: 62_350_00 });
  led.van = await L('Delivery Van (Tata Ace)', 'Fixed Assets', { opening: 4_80_000_00 });
  led.deposit = await L('Godown Rent Deposit', 'Deposits (Asset)', { opening: 1_00_000_00 });
  led.loan = await L('HDFC Vehicle Loan', 'Secured Loans', { opening: -2_10_000_00 });
  led.salary = await L('Salary', 'Indirect Expenses');
  led.rent = await L('Godown Rent', 'Indirect Expenses');
  led.power = await L('Electricity', 'Indirect Expenses');
  led.bankch = await L('Bank Charges', 'Indirect Expenses');
  led.disc = await L('Discount Allowed', 'Indirect Expenses');
  led.dep = await L('Depreciation', 'Indirect Expenses');
  led.interest = await L('Interest on Vehicle Loan', 'Indirect Expenses');
  led.packing = await L('Packing Material', 'Indirect Expenses');
  led.freightIn = await L('Freight Inward', 'Direct Expenses', { assessable: 1 });
  led.freightOut = await L('Freight Recovered', 'Indirect Incomes', { assessable: 1 });
  led.display = await L('Display Income', 'Indirect Incomes');
  led.salPay = await L('Salary Payable', 'Provisions');
  led.purchaseIgst = await L('Purchase - Inter State', 'Purchase Accounts');
  led.salesIgst = await L('Sales - Inter State', 'Sales Accounts');

  const S = (name: string, state: string, pan: string, extra: Record<string, unknown> = {}) =>
    L(name, 'Sundry Creditors', { gstin: pan ? gstin(state, pan) : '', state_code: state, address: 'Industrial Area', city: 'X', pincode: '751002', ...extra });
  const suppliers: Record<string, any> = {
    pat: await S('Patanjali Ayurved Ltd', '05', 'AAACP1111Q', { credit_days: 30, city: 'Haridwar', pincode: '249404', opening: -3_25_000_00, opening_bills: [{ ref: 'PAL/25-26/9811', date: '2026-03-12', amount: 3_25_000_00 }] }),
    parag: await S('Parag Milk Foods Ltd', '27', 'AABCP2222M', { credit_days: 21, city: 'Pune', pincode: '411001' }),
    itc: await S('ITC Ltd (Bhubaneswar Branch)', '21', 'AAACI3333C', { credit_days: 15, city: 'Bhubaneswar', pincode: '751024', opening: -84_500_00 }),
    trans: await S('Jagannath Roadways', '21', 'ABCFJ4444R', { credit_days: 30, msme_supplier: 1, udyam_no: 'UDYAM-OD-19-0012345', city: 'Bhubaneswar', pincode: '751006' }),
    pack: await S('Utkal Packaging Works', '21', '', { credit_days: 60, msme_supplier: 1, udyam_no: 'UDYAM-OD-19-0054321', city: 'Cuttack', pincode: '753001' }),
  };
  const beats = ['Saheed Nagar', 'Old Town', 'Patia', 'Rasulgarh', 'Cuttack Road'];
  const salesmen = ['Ramesh Sahoo', 'Bikash Nayak', 'Sudhir Das'];
  const shopNames = ['Maa Tarini Stores', 'Jagannath Kirana', 'Lingaraj General Store', 'Biraja Traders', 'Mangala Bhandar', 'Samaleswari Mart', 'Kalinga Provision',
    'Utkal Super Bazar', 'Konark Daily Needs', 'Mahavir Stores', 'Puri Enterprises', 'Chilika Traders', 'Dhauli Kirana', 'Khandagiri Store', 'Nandankanan Retail',
    'Barabati Stores', 'Ekamra Bazar', 'Bindu Sagar Mart', 'Mukteswar Provisions', 'Rajarani Kirana', 'Hirakud Traders', 'Daringbadi Store', 'Gopalpur Mart',
    'Chandaka Stores', 'Satkosia Kirana', 'Similipal Traders', 'Bhitarkanika Store'];
  const customers: any[] = [];
  for (let i = 0; i < shopNames.length; i++) {
    const registered = i < 12;
    const extra: Record<string, unknown> = {
      beat: beats[i % beats.length], salesman: salesmen[i % 3], credit_days: registered ? 21 : 7, phone: `98610${String(10000 + i).slice(-5)}`,
      address: `Shop ${i + 1}, Main Road`, city: 'Bhubaneswar', pincode: '751001', state_code: '21',
    };
    if (registered) extra.gstin = gstin('21', `AAB${String.fromCharCode(65 + i)}S${String(1000 + i)}${String.fromCharCode(70 + (i % 10))}`);
    if (i === 3) extra.msme_buyer = 1;
    if (i < 6) {
      // Opening balances carried from Tally, bill by bill.
      const amt = (i + 1) * 23_450_00;
      extra.opening = amt;
      extra.opening_bills = [{ ref: `OLD-${i + 1}A`, date: '2026-03-10', amount: Math.round(amt * 0.6) }, { ref: `OLD-${i + 1}B`, date: '2026-03-28', amount: amt - Math.round(amt * 0.6) }];
    }
    customers.push({ ...(await L(shopNames[i], 'Sundry Debtors', extra)), registered, inter: false });
  }
  customers.push({ ...(await L('Howrah Wholesale Agency', 'Sundry Debtors', { gstin: gstin('19', 'AAGFH5555H'), state_code: '19', credit_days: 30, beat: 'Outstation', salesman: 'Sudhir Das', address: 'GT Road', city: 'Howrah', pincode: '711101' })), registered: true, inter: true });
  customers.push({ ...(await L('Jamshedpur Health Mart', 'Sundry Debtors', { state_code: '20', credit_days: 0, beat: 'Outstation', salesman: 'Sudhir Das', address: 'Bistupur', city: 'Jamshedpur', pincode: '831001' })), registered: false, inter: true });

  const I = (name: string, group: string, extra: Record<string, unknown>) => ok(api, 'POST', '/api/items', { name, unit_id: units.Pcs, stock_group_id: sg[group], ...extra });
  const items: Record<string, any> = {
    ghee: await I('Patanjali Cow Ghee 1L', 'Patanjali', { hsn: '0405', gst_rate: 5, sale_rate: 62000, purchase_rate: 56000, mrp: 69500, track_batch: 1, scheme_buy: 10, scheme_free: 1, opening_qty: 120, opening_value: 120 * 55500, opening_batch_no: 'PG-OPEN', opening_expiry: '2026-09-30', reorder_level: 40 }),
    dant: await I('Patanjali Dant Kanti 200g', 'Patanjali', { hsn: '3306', gst_rate: 5, sale_rate: 11000, purchase_rate: 9500, mrp: 12500, alt_unit_id: units.Case, alt_conv: 48, opening_qty: 960, opening_value: 960 * 9400 }),
    atta: await I('Patanjali Chakki Atta 5kg', 'Patanjali', { hsn: '1101', gst_rate: 5, sale_rate: 24000, purchase_rate: 21500, opening_qty: 200, opening_value: 200 * 21000 }),
    kesh: await I('Patanjali Kesh Kanti 200ml', 'Patanjali', { hsn: '3305', gst_rate: 5, sale_rate: 9000, purchase_rate: 7800, scheme_buy: 12, scheme_free: 1, opening_qty: 300, opening_value: 300 * 7700 }),
    gel: await I('Patanjali Aloe Vera Gel 150ml', 'Patanjali', { hsn: '3304', gst_rate: 18, sale_rate: 8500, purchase_rate: 6900, opening_qty: 240, opening_value: 240 * 6800 }),
    pghee: await I('Gowardhan Ghee 1L', 'Parag Milk Foods', { hsn: '0405', gst_rate: 5, sale_rate: 60000, purchase_rate: 54000, track_batch: 1, opening_qty: 80, opening_value: 80 * 53500, opening_batch_no: 'GG-OPEN', opening_expiry: '2026-08-31' }),
    paneer: await I('Gowardhan Fresh Paneer 200g', 'Parag Milk Foods', { hsn: '0406', gst_rate: 0, taxability: 'exempt', sale_rate: 9000, purchase_rate: 7800, track_batch: 1 }),
    milk: await I('Pride of Cows Milk 1L', 'Parag Milk Foods', { hsn: '0401', gst_rate: 0, taxability: 'exempt', sale_rate: 9500, purchase_rate: 8400, track_batch: 1 }),
    cheese: await I('Go Cheese Slices 200g', 'Parag Milk Foods', { hsn: '0406', gst_rate: 5, sale_rate: 13500, purchase_rate: 11800, track_batch: 1 }),
    whey: await I('Avvatar Whey Protein 1kg', 'Parag Milk Foods', { hsn: '2106', gst_rate: 18, sale_rate: 2_45_000, purchase_rate: 2_05_000, opening_qty: 20, opening_value: 20 * 2_04_000 }),
    turmeric: await I('Sunrise Turmeric Powder 200g', 'ITC Sunrise', { hsn: '0910', gst_rate: 5, sale_rate: 5200, purchase_rate: 4450, alt_unit_id: units.Case, alt_conv: 50, opening_qty: 500, opening_value: 500 * 4400 }),
    chilli: await I('Sunrise Chilli Powder 200g', 'ITC Sunrise', { hsn: '0904', gst_rate: 5, sale_rate: 6100, purchase_rate: 5250, opening_qty: 400, opening_value: 400 * 5200 }),
    garam: await I('Sunrise Garam Masala 100g', 'ITC Sunrise', { hsn: '0910', gst_rate: 5, sale_rate: 7400, purchase_rate: 6300, scheme_buy: 10, scheme_free: 1, opening_qty: 300, opening_value: 300 * 6250 }),
    kitchen: await I('Sunrise Kitchen King 100g', 'ITC Sunrise', { hsn: '0910', gst_rate: 5, sale_rate: 6900, purchase_rate: 5900 }),
  };
  // Capital: whatever makes the opening trial balance agree (opening stock included).
  const ls = await ok(api, 'GET', '/api/ledgers?asOf=2026-04-01') as any[];
  const opening = ls.reduce((a, l) => a + l.opening, 0);
  const stock = Object.values(items).reduce((a: number, i: any) => a + (i.opening_value ?? 0), 0);
  led.capital = await L('Capital - Proprietor', 'Capital Account', { opening: -(opening + stock) });
  led.drawings = await L('Drawings - Proprietor', 'Capital Account');
  return { g, units, led, items, customers, suppliers, godown2, refused: [], counts: {}, altered: [], cancelled: [], deleted: [], marks: {} };
}

const isStockErr = (e: string) => /Not enough stock|would go below zero|expired|Expired stock/.test(e);

/** Weekdays and Saturdays from..to (Sundays closed). */
function workDays(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (new Date(`${d}T00:00:00Z`).getUTCDay() !== 0) out.push(d);
  return out;
}

export async function runYear(api: Api, w: World, o: YearOpts = {}) {
  const r = rng(o.seed ?? 20262027);
  const [lo, hi] = o.billsPerDay ?? [14, 22];
  const from = o.from ?? '2026-04-01';
  const to = o.to ?? '2027-03-31';
  const log = o.log ?? (() => {});
  const count = (k: string) => { w.counts[k] = (w.counts[k] ?? 0) + 1; };
  const post = async (what: string, body: Record<string, unknown>) => {
    const res = await api.req('POST', '/api/vouchers', body);
    if (res.status === 200) { count(String(body.type)); return res.body; }
    const err = String(res.body?.error ?? JSON.stringify(res.body));
    if (!isStockErr(err)) w.refused.push({ what: `${what} ${body.date}`, error: err });
    return null;
  };
  const { led, items, customers, suppliers } = w;
  const it = Object.values(items);
  // Supplier bill numbers, and a rough idea of stock to size purchases.
  let supSeq = 100;
  const stockLevel = new Map<number, number>(it.map((i: any) => [i.id, i.opening_qty ?? 0]));
  const brand: Record<string, any[]> = {
    pat: [items.ghee, items.dant, items.atta, items.kesh, items.gel],
    parag: [items.pghee, items.paneer, items.milk, items.cheese, items.whey],
    itc: [items.turmeric, items.chilli, items.garam, items.kitchen],
  };
  const keyOf = (item: any) => Object.entries(items).find(([, v]) => (v as any).id === item.id)![0];
  const recentSales: any[] = [];
  const recentPurchases: Record<string, any[]> = { pat: [], parag: [], itc: [] };
  let lastMonth = '';

  const purchase = async (code: 'pat' | 'parag' | 'itc', date: string) => {
    const sup = suppliers[code];
    const lines: any[] = [];
    for (const item of brand[code]) {
      const want = item.id === items.whey.id ? 45 : item.id === items.ghee.id || item.id === items.pghee.id ? 70 : item.id === items.dant.id ? 240 : 180;
      const have = stockLevel.get(item.id) ?? 0;
      if (have > want * 1.5 && !item.track_batch) continue;
      const qty = Math.max(12, Math.round(want * 2 - have / 2));
      const k = keyOf(item);
      const line: any = { itemId: item.id, qty, rate: item.purchase_rate + r.int(-200, 300) };
      if (item.track_batch) { line.batchNo = `${k.toUpperCase()}-${date.replace(/-/g, '')}`; line.expiryDate = addDays(date, SHELF[k] ?? 180); line.mfgDate = addDays(date, -3); line.mrp = Math.round(item.sale_rate * 1.15); }
      if (code === 'parag' && r.chance(0.3)) line.freeQty = Math.floor(qty / 20);
      if (r.chance(0.25)) line.discountPct = 2;
      if (k === 'dant' && r.chance(0.5)) { line.unit = 'alt'; line.qty = Math.max(1, Math.round(qty / 48)); line.rate = line.rate * 48; }
      lines.push(line);
    }
    if (!lines.length) return;
    const body: Record<string, unknown> = {
      type: 'purchase', date, partyId: sup.id, refNo: `${code.toUpperCase()}/26-27/${++supSeq}`, refDate: date, lines,
      accountId: code === 'itc' ? led.purchase.id : led.purchaseIgst.id,
    };
    if (code === 'pat' && r.chance(0.5)) body.charges = [{ ledgerId: led.freightIn.id, amount: r.int(800, 2500) * 100 }];
    if (code === 'parag' && r.chance(0.3)) body.roundOff = r.int(-49, 49);
    const v = await post(`purchase ${code}`, body);
    if (v) {
      for (const l of v.lines) stockLevel.set(l.item_id, (stockLevel.get(l.item_id) ?? 0) + l.qty + l.free_qty);
      recentPurchases[code].push(v);
    }
  };

  const days = workDays(from, to);
  let yearEndDone = false;
  const yearEnd = async () => {
    yearEndDone = true;
    await post('depreciation', { type: 'journal', date: '2027-03-31', entries: [{ ledgerId: led.dep.id, amount: 72_000_00 }, { ledgerId: led.van.id, amount: -72_000_00 }], narration: 'Depreciation 15% WDV' });
    await post('salary provision', { type: 'journal', date: '2027-03-31', entries: [{ ledgerId: led.salary.id, amount: 1_24_000_00 }, { ledgerId: led.salPay.id, amount: -1_24_000_00 }], narration: 'March salary payable' });
    await post('drawings', { type: 'payment', date: '2027-03-31', accountId: led.bank.id, entries: [{ ledgerId: led.drawings.id, amount: 1_50_000_00 }] });
  };
  for (const date of days) {
    if (date > '2027-03-31' && !yearEndDone) await yearEnd();
    const month = date.slice(0, 7);
    const dom = Number(date.slice(8));
    if (month !== lastMonth) {
      // Month start: last month's salary, rent, GST, and a write-off of expired stock.
      if (lastMonth) await monthStart(api, w, date, lastMonth, r, post);
      lastMonth = month;
      if (process.env.BOOKS_GC && (globalThis as any).gc) (globalThis as any).gc();
      log(`${month} rss ${Math.round(process.memoryUsage().rss / 1e6)} MB heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB ext ${Math.round(process.memoryUsage().external / 1e6)} MB, vouchers ${Object.values(w.counts).reduce((a, b) => a + b, 0)}`);
    }
    // Purchases: about every ten days from each company.
    if ([1, 2, 11, 12, 21, 22].includes(dom) || date === from) {
      if (dom % 10 === 1 || date === from) { await purchase('pat', date); await purchase('itc', date); }
      if (dom % 10 === 2 || date === from) await purchase('parag', date);
    }
    // A freight bill from the transporter (an MSME) each week, in accounting mode.
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 1) {
      await post('freight bill', { type: 'purchase', date, partyId: suppliers.trans.id, refNo: `JR-${date.replace(/-/g, '')}`, mode: 'accounting',
        taxLines: [{ ledgerId: led.freightIn.id, amount: r.int(3500, 9000) * 100, gstRate: 18, hsn: '996511' }] });
    }
    // Packing material from an unregistered MSME, twice a month.
    if (dom === 5 || dom === 19) await post('packing', { type: 'purchase', date, partyId: suppliers.pack.id, refNo: `UPW${date.replace(/-/g, '')}`, mode: 'accounting', taxLines: [{ ledgerId: led.packing.id, amount: r.int(2000, 6000) * 100 }] });

    // Sales.
    const n = r.int(lo, hi);
    for (let k = 0; k < n; k++) {
      const party = r.chance(0.04) ? customers[r.int(27, 28)] : customers[r.int(0, 26)];
      const nLines = r.int(1, 5);
      const chosen = new Set<any>();
      while (chosen.size < nLines) chosen.add(r.pick(it));
      let lines = [...chosen].map((item: any) => {
        const line: any = { itemId: item.id, qty: item.id === items.whey.id ? r.int(1, 2) : r.int(2, 15), rate: item.sale_rate };
        if (r.chance(0.15)) line.discountPct = r.pick([2, 2.5, 5]);
        if ((item.id === items.dant.id || item.id === items.turmeric.id) && r.chance(0.2)) { line.unit = 'alt'; line.qty = 1; line.rate = item.sale_rate * item.alt_conv; }
        return line;
      });
      const bulk = party.registered && r.chance(0.02);
      if (bulk) lines = lines.map((l) => ({ ...l, qty: l.unit === 'alt' ? 3 : l.qty * 8 }));
      if (party.inter && !party.registered && r.chance(0.5)) lines = [{ itemId: items.whey.id, qty: 36, rate: items.whey.sale_rate }]; // B2C large, inter-state (over ₹1 lakh)
      const body: Record<string, unknown> = { type: 'sales', date, partyId: party.id, lines, accountId: party.inter ? led.salesIgst.id : led.sales.id };
      if (r.chance(0.08)) body.charges = [{ ledgerId: led.freightOut.id, amount: r.int(50, 400) * 100 }];
      if (r.chance(0.05)) body.salesman = r.pick(['Ramesh Sahoo', 'Bikash Nayak', 'Sudhir Das']);
      if (bulk || party.inter) { body.vehicleNo = 'OD02AB1234'; body.distanceKm = party.inter ? 480 : 35; }
      let v = await post('sale', body);
      // Out of stock (or only expired batches left): bill what is there, as a clerk would.
      for (let tries = 0; !v && tries < 3 && (body.lines as any[]).length > 1; tries++) {
        body.lines = (body.lines as any[]).slice(1);
        v = await post('sale (fewer lines)', body);
      }
      if (!v) continue;
      for (const l of v.lines) stockLevel.set(l.item_id, (stockLevel.get(l.item_id) ?? 0) - l.qty - l.free_qty);
      recentSales.push(v);
      if (recentSales.length > 400) recentSales.shift();
    }

    // Receipts: parties pay a few days after their bills, part or full, by cash or cheque.
    const payers = r.int(6, 12);
    for (let k = 0; k < payers; k++) {
      const party = customers[r.int(0, customers.length - 1)];
      const pend = (await ok(api, 'GET', `/api/reports/pending-bills/${party.id}?asOf=${date}`) as any[]).filter((b) => b.pending > 0 && b.bill_date <= addDays(date, -2));
      if (!pend.length) continue;
      const mode = r.next();
      const take = pend.slice(0, r.int(1, Math.min(3, pend.length)));
      let bills = take.map((b) => ({ ref: b.ref, amount: b.pending, kind: 'agst' }));
      let amount = bills.reduce((a, b) => a + b.amount, 0);
      if (mode < 0.25) { bills = [{ ...bills[0], amount: Math.max(100, Math.round(bills[0].amount * r.pick([0.3, 0.5, 0.7]) / 100) * 100) }]; amount = bills[0].amount; }
      else if (mode < 0.3) { bills = []; amount = r.int(10, 50) * 100_00; } // on account
      else if (mode < 0.35) amount += r.int(1, 20) * 100_00; // a bit extra stays on account
      const body: Record<string, unknown> = { type: 'receipt', date, accountId: party.registered ? led.bank.id : led.cash.id, entries: [{ ledgerId: party.id, amount, bills }] };
      if (party.registered) { body.chequeNo = String(r.int(100000, 999999)); body.bankName = 'SBI'; }
      const v = await post('receipt', body);
      // Now and then a cheque bounces.
      if (v && party.registered && r.chance(0.004)) {
        const b = await api.req('POST', `/api/vouchers/${v.id}/bounce`, { date: addDays(date, 3) > to ? date : addDays(date, 3), narration: 'Cheque returned unpaid' });
        if (b.status === 200) { count('bounce'); w.marks.bounce ??= v.number; } else w.refused.push({ what: `bounce ${v.number}`, error: JSON.stringify(b.body) });
      }
    }

    // Saturday: pay suppliers (oldest bills first) and bank the cash.
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 6) {
      for (const sup of Object.values(suppliers) as any[]) {
        const pend = (await ok(api, 'GET', `/api/reports/pending-bills/${sup.id}?asOf=${date}`) as any[]).filter((b) => b.pending < 0);
        // The MSME transporter is paid late on purpose some months (Section 43B(h)).
        const due = pend.filter((b) => b.bill_date <= addDays(date, sup.id === suppliers.trans.id && date.slice(5, 7) >= '01' && date.slice(5, 7) <= '03' ? -50 : -10));
        if (!due.length) continue;
        const bills = due.slice(0, 4).map((b) => ({ ref: b.ref, amount: -b.pending, kind: 'agst' }));
        const amount = bills.reduce((a, b) => a + b.amount, 0);
        await post('payment', { type: 'payment', date, accountId: led.bank.id, entries: [{ ledgerId: sup.id, amount, bills }], chequeNo: String(r.int(100000, 999999)) });
      }
      const cash = (await ok(api, 'GET', `/api/ledgers?asOf=${date}`) as any[]).find((l) => l.id === led.cash.id).balance;
      if (cash > 50_000_00) await post('contra', { type: 'contra', date, accountId: led.cash.id, entries: [{ ledgerId: led.bank.id, amount: Math.floor((cash - 30_000_00) / 100_00) * 100_00 }] });
    }

    // A few times a month: returns, and corrections to bills.
    if (r.chance(0.12) && recentSales.length > 20) {
      const s = recentSales[r.int(0, recentSales.length - 10)];
      const line = s.lines[0];
      if (s.party_id && line && line.qty >= 2) {
        const v = await post('credit note', { type: 'credit_note', date, partyId: s.party_id, againstRef: s.number, accountId: s.account_id,
          lines: [{ itemId: line.item_id, qty: 1, rate: line.rate, discountPct: line.discount_pct || undefined, ...(line.batch_id ? { batchId: line.batch_id } : {}) }], narration: 'Damaged in transit' });
        if (v) { const p = customers.find((c) => c.id === s.party_id); if (p?.registered) w.marks.cdnr ??= v.number; else w.marks.cdnur ??= v.number; }
      }
    }
    if (r.chance(0.04) && recentPurchases.parag.length) {
      const p = recentPurchases.parag[recentPurchases.parag.length - 1];
      const line = p.lines.find((l: any) => l.item_id === items.cheese.id) ?? p.lines[0];
      await post('debit note', { type: 'debit_note', date, partyId: suppliers.parag.id, againstRef: p.ref_no, accountId: led.purchaseIgst.id,
        lines: [{ itemId: line.item_id, qty: Math.min(2, line.qty), rate: line.rate, ...(line.batch_id ? { batchId: line.batch_id } : {}) }], narration: 'Short-dated stock returned' });
    }
    if (r.chance(0.05) && recentSales.length > 3) {
      // A bill made wrongly and cancelled the same day (Tally's Cancel keeps the number).
      const s = recentSales[recentSales.length - 1];
      if (s.date === date) {
        const c = await api.req('POST', `/api/vouchers/${s.id}/cancel`);
        if (c.status === 200) { w.cancelled.push(s.number); recentSales.pop(); for (const l of s.lines) stockLevel.set(l.item_id, (stockLevel.get(l.item_id) ?? 0) + l.qty + l.free_qty); }
      }
    }
    if (r.chance(0.05) && recentSales.length > 3) {
      // A bill altered the same day: one more of its first item.
      const s = recentSales[recentSales.length - 2];
      const full = await ok(api, 'GET', `/api/vouchers/${s.id}`);
      if (!full.cancelled) {
        const lines = full.lines.map((l: any, i: number) => ({ itemId: l.item_id, qty: l.qty + (i === 0 ? 1 : 0), rate: l.rate, discountPct: l.discount_pct || undefined, freeQty: l.free_qty, godownId: l.godown_id ?? undefined }));
        // Batches are left to FEFO again.
        const merged = new Map<number, any>();
        for (const l of lines) { const m = merged.get(l.itemId); if (m) { m.qty += l.qty; m.freeQty += l.freeQty; } else merged.set(l.itemId, { ...l }); }
        const res = await api.req('PUT', `/api/vouchers/${s.id}`, { type: 'sales', date: full.date, partyId: full.party_id, accountId: full.account_id, lines: [...merged.values()].map((l) => ({ ...l, freeQty: undefined })), rev: full.rev,
          charges: full.charges.map((c: any) => ({ ledgerId: c.ledger_id, amount: c.amount })), vehicleNo: full.vehicle_no || undefined, distanceKm: full.distance_km || undefined });
        if (res.status === 200) { w.altered.push(s.number); count('alter'); } else if (!isStockErr(String(res.body?.error))) w.refused.push({ what: `alter ${s.number}`, error: String(res.body?.error) });
      }
    }
    // Display income from Patanjali (a service, as voucher), once a quarter.
    if (['2026-06-30', '2026-09-30', '2026-12-31', '2027-03-31'].includes(date) || (dom === 30 && ['06', '09', '12', '03'].includes(date.slice(5, 7)))) {
      if (!w.marks[`display${month}`]) {
        w.marks[`display${month}`] = await post('display income', { type: 'sales', date, partyId: suppliers.pat.id, mode: 'accounting', taxLines: [{ ledgerId: led.display.id, amount: 25_000_00, gstRate: 18, hsn: '998397' }], narration: 'Shelf display Q' });
      }
    }
  }
  // Year end (31 March): depreciation, salary provision and drawings.
  if (to >= '2027-03-31' && !yearEndDone) await yearEnd();
  log(`year done: ${JSON.stringify(w.counts)}; refused ${w.refused.length}`);
}

/** The first working day of a month: salary, rent, power, loan EMI, bank charges, GST of last month, expired stock. */
async function monthStart(api: Api, w: World, date: string, last: string, r: ReturnType<typeof rng>, post: (what: string, b: Record<string, unknown>) => Promise<any>) {
  const { led } = w;
  if (!(last === '2027-03')) await post('salary', { type: 'payment', date, accountId: led.bank.id, entries: [{ ledgerId: led.salary.id, amount: 1_18_000_00 + r.int(0, 60) * 100_00 }], narration: `Salary for ${last}` });
  else await post('salary paid', { type: 'payment', date, accountId: led.bank.id, entries: [{ ledgerId: led.salPay.id, amount: 1_24_000_00 }], narration: 'March salary' });
  await post('rent', { type: 'payment', date, accountId: led.bank.id, entries: [{ ledgerId: led.rent.id, amount: 25_000_00 }] });
  await post('power', { type: 'payment', date, accountId: led.cash.id, entries: [{ ledgerId: led.power.id, amount: r.int(3800, 6900) * 100 + r.int(0, 99) }] });
  await post('emi', { type: 'payment', date, accountId: led.bank.id, entries: [{ ledgerId: led.loan.id, amount: 8_200_00 }, { ledgerId: led.interest.id, amount: 2_150_00 }] });
  const ch = r.int(150, 900) * 100 + 18;
  await post('bank charges', { type: 'journal', date: monthEnd(last), entries: [{ ledgerId: led.bankch.id, amount: ch }, { ledgerId: led.bank.id, amount: -ch }], narration: `SMS and cheque charges ${last}` });
  // GST of last month, from the GST ledgers as they stand at its end (input credit first, then cash).
  const bal = new Map((await ok(api, 'GET', `/api/ledgers?asOf=${monthEnd(last)}`) as any[]).map((l) => [l.id, l.balance]));
  const credit = { igst: Math.max(0, bal.get(led.igst.id) ?? 0), cgst: Math.max(0, bal.get(led.cgst.id) ?? 0), sgst: Math.max(0, bal.get(led.sgst.id) ?? 0) };
  const due = { igst: Math.max(0, -(bal.get(led.igst.id) ?? 0)), cgst: Math.max(0, -(bal.get(led.cgst.id) ?? 0)), sgst: Math.max(0, -(bal.get(led.sgst.id) ?? 0)) };
  const moves: [string, string, number][] = [];
  const take = (f: 'igst' | 'cgst' | 'sgst', t: 'igst' | 'cgst' | 'sgst') => { const x = Math.min(credit[f], due[t]); if (x > 0) { credit[f] -= x; due[t] -= x; if (f !== t) moves.push([f, t, x]); } };
  take('igst', 'igst'); take('igst', 'cgst'); take('igst', 'sgst'); take('cgst', 'cgst'); take('cgst', 'igst'); take('sgst', 'sgst'); take('sgst', 'igst');
  if (moves.length) {
    // Set-off journal: the liability head is debited, the credit head credited.
    const entries = new Map<number, number>();
    for (const [f, t, x] of moves) { entries.set(led[t].id, (entries.get(led[t].id) ?? 0) + x); entries.set(led[f].id, (entries.get(led[f].id) ?? 0) - x); }
    await post('gst set-off', { type: 'journal', date: addDays(date, 1), entries: [...entries].map(([ledgerId, amount]) => ({ ledgerId, amount })), narration: `GST set-off ${last}` });
  }
  const cash = (['igst', 'cgst', 'sgst'] as const).filter((h) => due[h] > 0);
  // Heads where credit paid the same head need no journal (the ledger nets itself).
  if (cash.length) {
    w.marks.gstPaid ??= [];
    const v = await post('gst payment', { type: 'payment', date: addDays(date, 1), accountId: led.bank.id, entries: cash.map((h) => ({ ledgerId: led[h].id, amount: due[h] })), narration: `GST paid for ${last}` });
    if (v) w.marks.gstPaid.push({ month: last, due: { ...due }, number: v.number });
  }
  // Expired batches written off (Stock Journal, out only).
  for (const k of ['ghee', 'pghee', 'paneer', 'milk', 'cheese']) {
    const item = w.items[k];
    const batches = await ok(api, 'GET', `/api/items/${item.id}/batches?asOf=${date}`) as any[];
    const dead = batches.filter((b) => b.qty > 0 && b.expiry_date && b.expiry_date < date);
    if (dead.length) await post('expiry write-off', { type: 'stock_journal', date, lines: dead.map((b) => ({ itemId: item.id, batchId: b.id, qty: b.qty, direction: 'out' })), narration: 'Expired stock destroyed' });
  }
  // Once a quarter: move stock to the second godown and back.
  if (['2026-07', '2026-10', '2027-01'].includes(date.slice(0, 7))) {
    const q = 24;
    await post('godown transfer', { type: 'stock_journal', date, lines: [{ itemId: w.items.atta.id, qty: q, direction: 'out' }, { itemId: w.items.atta.id, qty: q, direction: 'in', godownId: w.godown2 }] });
    await post('godown back', { type: 'stock_journal', date: addDays(date, 2), lines: [{ itemId: w.items.atta.id, qty: q, direction: 'out', godownId: w.godown2 }, { itemId: w.items.atta.id, qty: q, direction: 'in' }] });
  }
}
