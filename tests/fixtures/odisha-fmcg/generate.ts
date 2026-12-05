// Makes a realistic month (November 2026) of a Bhubaneswar FMCG distributor of Patanjali, Parag Milk Foods and
// ITC Sunrise spices: the masters, the opening position on 1 Nov and every day's business, written as what
// happened in the shop ("Maa Tarini Stores ordered 6 Dant Kanti"), not as Stockwell requests. The month test
// (tests/sim) has its staff turn these into vouchers. Same seed, same month, every time.
//
// Names, GSTINs and phone numbers are made up. Items, pack sizes, HSN codes and GST rates follow the real
// products (rates after GST 2.0, 22 Sept 2025); MRPs are close to the 2026 retail listings.
//
// Run: npx tsx tests/fixtures/odisha-fmcg/generate.ts   (rewrites dataset.json beside this file)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstin(state: string, pan: string, entity = '1'): string {
  const body = `${state}${pan}${entity}Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CH.indexOf(body[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return body + CH[(36 - (sum % 36)) % 36];
}

/** Small, fast, seeded random numbers (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
    /** Picks with weights. */
    weighted: <T>(xs: readonly T[], w: (x: T) => number) => {
      const total = xs.reduce((s, x) => s + w(x), 0);
      let r = next() * total;
      for (const x of xs) { r -= w(x); if (r <= 0) return x; }
      return xs[xs.length - 1];
    },
  };
}

export type Brand = 'Patanjali' | 'Parag' | 'Sunrise';
export interface ItemSpec {
  key: string; name: string; brand: Brand; group: string; hsn: string; gst: number; taxability: 'taxable' | 'nil' | 'exempt';
  unit: 'Pcs'; caseOf: number; mrp: number; sale: number; purchase: number;
  /** Perishable dairy: bought in batches with expiry (days of shelf life). */
  shelfDays?: number;
  /** "Buy X get Y free" scheme to retailers. */
  scheme?: [number, number];
  /** How often it sells, 1 = rarely, 10 = every bill. */
  pull: number;
  openingCases: number;
}

// [key, name, hsn, gst, MRP ₹, case of, pull, shelf life days, scheme]
type Row = [string, string, string, number, number, number, number, number?, [number, number]?];
const PATANJALI: Row[] = [
  ['pj-ghee-1l', 'Patanjali Cow Ghee 1L', '04059020', 5, 745, 12, 7],
  ['pj-ghee-500', 'Patanjali Cow Ghee 500ml', '04059020', 5, 385, 24, 6],
  ['pj-dk-100', 'Patanjali Dant Kanti Natural 100g', '33061020', 5, 55, 96, 9, undefined, [12, 1]],
  ['pj-dk-200', 'Patanjali Dant Kanti Natural 200g', '33061020', 5, 106, 48, 7, undefined, [12, 1]],
  ['pj-kk-180', 'Patanjali Kesh Kanti Natural 180ml', '33051090', 5, 89, 48, 5],
  ['pj-honey-500', 'Patanjali Honey 500g', '04090000', 5, 140, 24, 5],
  ['pj-chyawan-1kg', 'Patanjali Chyawanprash 1kg', '30049011', 5, 320, 12, 3],
  ['pj-atta-5kg', 'Patanjali Chakki Fresh Atta 5kg', '11010000', 5, 255, 4, 6],
  ['pj-mustard-1l', 'Patanjali Kachi Ghani Mustard Oil 1L', '15149120', 5, 175, 12, 7],
  ['pj-doodh-bis', 'Patanjali Doodh Biscuit 100g', '19053100', 5, 10, 120, 8],
  ['pj-noodles', 'Patanjali Atta Noodles 240g', '19023010', 5, 48, 48, 4],
  ['pj-amla-1l', 'Patanjali Amla Juice 1L', '20098990', 5, 150, 12, 3],
  ['pj-superwash', 'Patanjali Superwash Detergent Powder 1kg', '34022010', 18, 95, 24, 4],
  ['pj-neem-soap', 'Patanjali Neem Kanti Soap 75g', '34011190', 5, 22, 144, 6, undefined, [10, 1]],
  ['pj-aloe-gel', 'Patanjali Saundarya Aloe Vera Gel 150ml', '33049990', 18, 110, 48, 3],
  ['pj-cornflakes', 'Patanjali Corn Flakes 500g', '19041010', 5, 180, 12, 2],
];
const PARAG: Row[] = [
  ['pg-gow-ghee-1l', 'Gowardhan Cow Ghee 1L', '04059020', 5, 720, 12, 6],
  ['pg-gow-butter', 'Gowardhan Butter 100g', '04051000', 5, 58, 60, 5, 120],
  ['pg-go-cheese', 'Go Cheese Slices 200g', '04069000', 5, 135, 40, 4, 180],
  ['pg-go-uht-1l', 'Go UHT Toned Milk 1L', '04012000', 0, 77, 12, 6, 120],
  ['pg-gow-paneer', 'Gowardhan Fresh Paneer 200g', '04061000', 0, 95, 30, 5, 21],
  ['pg-go-dahi', 'Go Dahi 400g', '04039010', 5, 45, 24, 7, 14],
  ['pg-go-lassi', 'Go Lassi Mango 200ml', '04039090', 5, 25, 30, 4, 90],
  ['pg-topup', 'Topp Up Flavoured Milk Kesar 180ml', '04029990', 5, 30, 30, 3, 120],
  ['pg-avvatar', 'Avvatar Whey Protein 1kg', '21061000', 18, 2499, 6, 1],
  ['pg-poc-milk', 'Pride of Cows Milk 1L', '04011000', 0, 120, 12, 2, 4],
];
const SUNRISE: Row[] = [
  ['sr-haldi-100', 'Sunrise Pure Turmeric Powder 100g', '09103020', 5, 42, 100, 8],
  ['sr-mirch-100', 'Sunrise Pure Chilli Powder 100g', '09042211', 5, 52, 100, 8],
  ['sr-dhania-100', 'Sunrise Pure Coriander Powder 100g', '09092100', 5, 38, 100, 6],
  ['sr-jeera-100', 'Sunrise Pure Jeera Powder 100g', '09093129', 5, 78, 100, 4],
  ['sr-garam-50', 'Sunrise Pure Garam Masala 50g', '09109100', 5, 52, 120, 5],
  ['sr-meat-100', 'Sunrise Pure Meat Masala 100g', '09109100', 5, 96, 60, 5],
  ['sr-fish-100', 'Sunrise Pure Fish Masala 100g', '09109100', 5, 82, 60, 6],
  ['sr-kashmiri-50', 'Sunrise Pure Kashmiri Mirch 50g', '09042211', 5, 24, 120, 3],
  ['sr-panch-100', 'Sunrise Panch Phoron 100g', '09109100', 5, 40, 100, 4],
  ['sr-dalma-50', 'Sunrise Dalma Masala 50g', '09109100', 5, 30, 120, 3],
];

const paise = (rupees: number) => Math.round(rupees * 100);
function makeItems(): ItemSpec[] {
  const out: ItemSpec[] = [];
  const add = (rows: Row[], brand: Brand, group: string, retailerMargin: number, ourMargin: number) => {
    for (const [key, name, hsn, gst, mrp, caseOf, pull, shelf, scheme] of rows) {
      // Retailer buys at MRP less its margin, before GST; we buy at our margin below that.
      const sale = Math.round((paise(mrp) / (1 + gst / 100)) * (1 - retailerMargin));
      const purchase = Math.round(sale * (1 - ourMargin));
      out.push({
        key, name, brand, group, hsn, gst, taxability: gst === 0 ? 'exempt' : 'taxable', unit: 'Pcs', caseOf,
        mrp: paise(mrp), sale, purchase, pull, openingCases: Math.max(1, Math.round(pull / 2)),
        ...(shelf ? { shelfDays: shelf } : {}), ...(scheme ? { scheme } : {}),
      });
    }
  };
  add(PATANJALI, 'Patanjali', 'Patanjali', 0.12, 0.06);
  add(PARAG, 'Parag', 'Parag Milk Foods', 0.14, 0.07);
  add(SUNRISE, 'Sunrise', 'ITC Sunrise Spices', 0.15, 0.08);
  return out;
}

export interface PartySpec {
  key: string; name: string; kind: 'retailer' | 'wholesaler' | 'institution';
  gstin: string; state: string; city: string; beat: string; phone: string; creditDays: number; creditLimit: number;
  msmeBuyer: boolean;
  /** Payment habit: on time, a little late, very late, cash on delivery. */
  habit: 'prompt' | 'late' | 'very-late' | 'cash';
  /** Bills a week, roughly. */
  visits: number;
  opening: number; openingBills: { ref: string; date: string; amount: number }[];
  salesman: string;
}
export interface SupplierSpec { key: string; name: string; brand: Brand; gstin: string; state: string; city: string; creditDays: number; msme: boolean; opening: number }

const BEATS: Record<string, { salesman: string; city: string }> = {
  'Saheed Nagar': { salesman: 'Bikash Sahoo', city: 'Bhubaneswar' },
  'Nayapalli': { salesman: 'Bikash Sahoo', city: 'Bhubaneswar' },
  'Old Town': { salesman: 'Sudhir Behera', city: 'Bhubaneswar' },
  'Rasulgarh': { salesman: 'Sudhir Behera', city: 'Bhubaneswar' },
  'Patia': { salesman: 'Pradeep Mohanty', city: 'Bhubaneswar' },
  'Chandrasekharpur': { salesman: 'Pradeep Mohanty', city: 'Bhubaneswar' },
  'Khandagiri': { salesman: 'Manas Rout', city: 'Bhubaneswar' },
  'Baramunda': { salesman: 'Manas Rout', city: 'Bhubaneswar' },
  'Cuttack Road': { salesman: 'Sudhir Behera', city: 'Cuttack' },
  'Khurda': { salesman: 'Manas Rout', city: 'Khurda' },
};
const SHOP_FIRST = ['Maa Tarini', 'Jay Jagannath', 'Maa Mangala', 'Lingaraj', 'Maa Samaleswari', 'Sai', 'Biraja', 'Maa Kalijai', 'Ganesh', 'Laxmi', 'Durga',
  'Shree Ram', 'Bhagabati', 'Hanuman', 'Maa Ugratara', 'Mahaprabhu', 'Satyanarayan', 'Kanha', 'Om Sai', 'Annapurna', 'Maa Bhabani', 'New', 'Utkal', 'Kalinga', 'Biju'];
const SHOP_LAST = ['Stores', 'Kirana', 'General Store', 'Traders', 'Provision Store', 'Mart', 'Bhandar', 'Enterprises', 'Super Market', 'Dairy & Kirana'];

export interface Dataset {
  seed: number;
  company: { name: string; gstin: string; address: string; city: string; pincode: string; phone: string; upi_id: string; udyam_no: string; booksFrom: string; ewbThresholdRupees: number };
  items: ItemSpec[];
  parties: PartySpec[];
  suppliers: SupplierSpec[];
  salesmen: string[];
  openingCash: number; openingBank: number; capital: number;
  days: DaySpec[];
}
export interface OrderLine { item: string; qty: number; discountPct?: number }
export type Event =
  | { kind: 'order'; party: string; lines: OrderLine[]; by: 'counter' | 'salesman'; paidCash?: boolean; vehicle?: string }
  | { kind: 'purchase'; supplier: string; billNo: string; lines: { item: string; cases: number }[]; freight?: number }
  | { kind: 'return'; party: string; reason: 'expired' | 'damaged' | 'wrong item'; item: string; qty: number }
  | { kind: 'pay-in'; party: string; mode: 'cash' | 'upi' | 'cheque'; amount: 'oldest-bill' | 'all-due' | number; chequeNo?: string; bounces?: string }
  | { kind: 'pay-out'; supplier: string; amount: 'all-due' | number }
  | { kind: 'expense'; ledger: string; amount: number; mode: 'cash' | 'bank'; narration: string }
  | { kind: 'mrp-change'; item: string; mrp: number; sale: number; purchase: number }
  | { kind: 'cash-deposit'; amount: number }
  | { kind: 'late-entry'; daysLate: number; party: string; lines: OrderLine[] }
  | { kind: 'transport-bill'; supplier: string; billNo: string; amount: number }
  /** An operator bills the wrong shop; the manager cancels it and it is billed again to the right one. */
  | { kind: 'wrong-party'; party: string; wrongParty: string; lines: OrderLine[] }
  /** Two operators open the same bill and change it at the same moment. */
  | { kind: 'double-edit' }
  | { kind: 'month-end' };
export interface DaySpec { date: string; events: Event[] }

export function buildDataset(seed = 20261101): Dataset {
  const r = rng(seed);
  const items = makeItems();
  const byKey = new Map(items.map((i) => [i.key, i]));
  const salesmen = [...new Set(Object.values(BEATS).map((b) => b.salesman))];

  // ----- customers -----
  const parties: PartySpec[] = [];
  const used = new Set<string>();
  const beats = Object.keys(BEATS);
  const pan = (n: number) => {
    const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
    return `${L[r.int(0, 22)]}${L[r.int(0, 22)]}${L[r.int(0, 22)]}${'PFC'[n % 3]}${L[r.int(0, 22)]}${String(r.int(1000, 9999))}${L[r.int(0, 22)]}`;
  };
  for (let i = 0; parties.length < 96; i++) {
    const beat = beats[i % beats.length];
    let name = `${r.pick(SHOP_FIRST)} ${r.pick(SHOP_LAST)}`;
    if (used.has(name)) name = `${name}, ${beat}`;
    if (used.has(name)) continue;
    used.add(name);
    const registered = r.chance(0.55);
    const habit = r.weighted(['prompt', 'late', 'very-late', 'cash'] as const, (h) => ({ prompt: 5, late: 3, 'very-late': 1, cash: 2 }[h]));
    const creditDays = habit === 'cash' ? 0 : r.pick([7, 7, 15, 15, 15, 21, 30]);
    parties.push({
      key: `c${String(parties.length + 1).padStart(3, '0')}`, name, kind: 'retailer',
      gstin: registered ? gstin('21', pan(parties.length)) : '', state: '21', city: BEATS[beat].city, beat,
      phone: `9${r.int(400000000, 999999999)}`, creditDays, creditLimit: habit === 'very-late' ? paise(r.pick([25000, 40000])) : 0,
      msmeBuyer: false, habit, visits: r.int(1, 4), opening: 0, openingBills: [], salesman: BEATS[beat].salesman,
    });
  }
  // Wholesalers and institutions: few, big bills (e-Way Bill above ₹50,000), longer credit.
  const big: [string, string, string, string, string, number][] = [
    ['w01', 'Cuttack Wholesale Bazar', '21', 'Cuttack', 'Cuttack Road', 30],
    ['w02', 'Puri Jagannath Traders', '21', 'Puri', 'Khurda', 21],
    ['w03', 'Khurda Krushak Bazar', '21', 'Khurda', 'Khurda', 30],
    ['w04', 'Odisha Hostel Suppliers', '21', 'Bhubaneswar', 'Patia', 45],
    // Across the state border: IGST, and an e-Way Bill whatever the amount above the limit.
    ['w05', 'Howrah Ma Annapurna Agency', '19', 'Howrah', 'Cuttack Road', 30],
    ['w06', 'Vizag Coastal Distributors', '37', 'Visakhapatnam', 'Khurda', 30],
  ];
  for (const [key, name, state, city, beat, days] of big) {
    parties.push({
      key, name, kind: key === 'w04' ? 'institution' : 'wholesaler', gstin: gstin(state, pan(parties.length)), state, city, beat,
      phone: `9${r.int(400000000, 999999999)}`, creditDays: days, creditLimit: 0, msmeBuyer: key === 'w04', habit: key === 'w03' ? 'very-late' : 'late',
      visits: 1, opening: 0, openingBills: [], salesman: BEATS[beat].salesman,
    });
  }
  // October bills still unpaid on 1 Nov (Tally's bill-wise opening).
  for (const p of parties) {
    if (p.habit === 'cash' || !r.chance(0.6)) continue;
    const n = r.int(1, p.habit === 'very-late' ? 3 : 2);
    for (let k = 0; k < n; k++) {
      const day = r.int(1, 31);
      const amount = paise(r.int(p.kind === 'retailer' ? 1500 : 30000, p.kind === 'retailer' ? 18000 : 140000));
      p.openingBills.push({ ref: `S/25-26/${r.int(3000, 4999)}`.replace('25-26', '26-27'), date: `2026-10-${String(day).padStart(2, '0')}`, amount });
    }
    p.opening = p.openingBills.reduce((s, b) => s + b.amount, 0);
  }

  const suppliers: SupplierSpec[] = [
    { key: 'sup-pj', name: 'Patanjali Ayurved Ltd (C&F Cuttack)', brand: 'Patanjali', gstin: gstin('21', 'AABCP1234Q'), state: '21', city: 'Cuttack', creditDays: 15, msme: false, opening: -paise(412500) },
    { key: 'sup-pg', name: 'Parag Milk Foods Ltd', brand: 'Parag', gstin: gstin('27', 'AACCP4567R'), state: '27', city: 'Pune', creditDays: 21, msme: false, opening: -paise(286400) },
    { key: 'sup-itc', name: 'ITC Ltd (Spices C&F Bhubaneswar)', brand: 'Sunrise', gstin: gstin('21', 'AAACI5950L'), state: '21', city: 'Bhubaneswar', creditDays: 14, msme: false, opening: -paise(118900) },
    // A small local transporter who is a registered MSME: paying them after 45 days is a late MSME payment.
    { key: 'sup-tr', name: 'Sri Ganesh Transport', brand: 'Patanjali', gstin: gstin('21', 'BQMPS7788K'), state: '21', city: 'Bhubaneswar', creditDays: 15, msme: true, opening: -paise(18400) },
  ];

  // ----- the month -----
  const days: DaySpec[] = [];
  const pulls = items.map((i) => i.pull);
  const pickItem = () => r.weighted(items, (i) => i.pull);
  void pulls;
  for (let d = 1; d <= 30; d++) {
    const date = `2026-11-${String(d).padStart(2, '0')}`;
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (dow === 0) continue; // Sunday: shop shut
    const events: Event[] = [];
    // Purchases are added after the month's orders are known (below), sized to what sells.
    // Sales: 20-30 bills a day. Monday is busiest, Saturday quieter.
    const bills = r.int(20, 30) + (dow === 1 ? 3 : 0) - (dow === 6 ? 4 : 0);
    for (let b = 0; b < bills; b++) {
      const p = r.weighted(parties.filter((x) => x.kind === 'retailer'), (x) => x.visits);
      const n = r.int(2, 9);
      const seen = new Set<string>();
      const lines: OrderLine[] = [];
      for (let k = 0; k < n; k++) {
        const it = pickItem();
        if (seen.has(it.key)) continue;
        seen.add(it.key);
        const qty = it.caseOf >= 48 ? r.pick([6, 12, 12, 24, 48]) : r.pick([1, 2, 3, 4, 6, 12]);
        lines.push({ item: it.key, qty, ...(r.chance(0.08) ? { discountPct: r.pick([1, 2, 2.5, 3]) } : {}) });
      }
      events.push({ kind: 'order', party: p.key, lines, by: r.chance(0.6) ? 'salesman' : 'counter', ...(p.habit === 'cash' ? { paidCash: true } : {}) });
    }
    // A wholesaler order most days: big bill, often over the e-Way Bill limit.
    if (r.chance(0.5)) {
      const w = r.pick(parties.filter((x) => x.kind !== 'retailer'));
      const lines = r.chance(0.5)
        ? [{ item: 'pj-ghee-1l', qty: r.int(5, 10) * 12 }, { item: 'pg-gow-ghee-1l', qty: r.int(2, 6) * 12 }, { item: 'sr-haldi-100', qty: 200 }]
        : [{ item: 'pj-atta-5kg', qty: r.int(10, 30) * 4 }, { item: 'pj-mustard-1l', qty: r.int(4, 10) * 12 }, { item: 'pj-dk-200', qty: 96 }];
      events.push({ kind: 'order', party: w.key, lines, by: 'salesman', vehicle: `OD02${String.fromCharCode(65 + r.int(0, 25))}${String.fromCharCode(65 + r.int(0, 25))}${r.int(1000, 9999)}` });
    }
    // Returns: expired dairy and damaged packs.
    for (let k = r.int(0, 2); k > 0; k--) {
      const p = r.pick(parties.filter((x) => x.kind === 'retailer'));
      const dairy = items.filter((i) => i.shelfDays && i.shelfDays < 30);
      const it = r.chance(0.6) ? r.pick(dairy) : pickItem();
      events.push({ kind: 'return', party: p.key, reason: it.shelfDays && it.shelfDays < 30 ? 'expired' : r.pick(['damaged', 'wrong item'] as const), item: it.key, qty: r.int(1, 4) });
    }
    // Collections.
    for (let k = r.int(8, 14); k > 0; k--) {
      const p = r.weighted(parties.filter((x) => x.habit !== 'cash'), (x) => ({ prompt: 4, late: 2, 'very-late': 1, cash: 0 }[x.habit]) * x.visits);
      const mode = r.weighted(['cash', 'upi', 'cheque'] as const, (m) => ({ cash: 4, upi: 5, cheque: 2 }[m]));
      const amount = r.chance(0.25) ? paise(r.int(5, 40) * 100) : r.chance(0.5) ? 'oldest-bill' as const : 'all-due' as const;
      events.push({ kind: 'pay-in', party: p.key, mode, amount, ...(mode === 'cheque' ? { chequeNo: String(r.int(100000, 999999)) } : {}) });
    }
    // Supplier payments by NEFT on Saturdays; the transporter is paid late on purpose (MSME 45 days).
    if (dow === 6) for (const s of suppliers.filter((x) => x.key !== 'sup-tr')) events.push({ kind: 'pay-out', supplier: s.key, amount: 'all-due' });
    // Expenses.
    if (d === 2) events.push({ kind: 'expense', ledger: 'Godown Rent', amount: paise(18000), mode: 'bank', narration: 'Godown rent for November' });
    if (dow === 6) events.push({ kind: 'expense', ledger: 'Vehicle Fuel', amount: paise(r.int(2200, 3800)), mode: 'cash', narration: 'Diesel for delivery van' });
    if (r.chance(0.3)) events.push({ kind: 'expense', ledger: 'Staff Welfare', amount: paise(r.int(80, 350)), mode: 'cash', narration: 'Tea and snacks' });
    if (d === 2) events.push({ kind: 'transport-bill', supplier: 'sup-tr', billNo: 'SGT/311', amount: paise(12600) });
    if (d === 20) events.push({ kind: 'wrong-party', party: parties[5].key, wrongParty: parties[6].key, lines: [{ item: 'pj-ghee-500', qty: 6 }, { item: 'sr-meat-100', qty: 12 }] });
    if (d === 10) events.push({ kind: 'double-edit' });
    if (d === 7) events.push({ kind: 'expense', ledger: 'Electricity', amount: paise(4870), mode: 'bank', narration: 'TPCODL bill' });
    if (dow === 6 && d > 20) events.push({ kind: 'expense', ledger: 'Freight Outward', amount: paise(r.int(1500, 2500)), mode: 'cash', narration: 'Sri Ganesh Transport trips (cash)' });
    // Cash goes to the bank on weekdays when it piles up.
    if (dow === 3 || dow === 6) events.push({ kind: 'cash-deposit', amount: -1 });
    // Patanjali cuts the ghee price from 16 Nov: new MRP, new rates.
    if (d === 16) {
      const g = byKey.get('pj-ghee-1l')!;
      events.unshift({ kind: 'mrp-change', item: g.key, mrp: paise(699), sale: Math.round(g.sale * 699 / 745), purchase: Math.round(g.purchase * 699 / 745) });
    }
    // A bill written in the shop on a busy day and entered later.
    if (d === 12) events.push({ kind: 'late-entry', daysLate: 2, party: parties[3].key, lines: [{ item: 'sr-haldi-100', qty: 24 }, { item: 'pj-dk-100', qty: 12 }] });
    if (d === 24) events.push({ kind: 'late-entry', daysLate: 6, party: parties[9].key, lines: [{ item: 'pj-honey-500', qty: 6 }] });
    // A cheque that bounces.
    if (d === 18) {
      const p = parties.find((x) => x.habit === 'very-late' && x.opening > 0)!;
      events.push({ kind: 'pay-in', party: p.key, mode: 'cheque', amount: 'oldest-bill', chequeNo: '448812', bounces: '2026-11-21' });
    }
    if (d === 30) events.push({ kind: 'month-end' });
    days.push({ date, events });
  }

  // Purchases: Patanjali and ITC every Monday and Thursday, Parag dairy every other day (short shelf life),
  // each sized to what will sell before the next delivery, give or take, so a few items still run out.
  const demand = (key: string, from: string, to: string) => days.filter((x) => x.date >= from && x.date < to)
    .flatMap((x) => x.events).reduce((a, e) => a + (e.kind === 'order' ? e.lines.filter((l) => l.item === key).reduce((q, l) => q + l.qty, 0) : 0), 0);
  const plan: [string, Brand, (dow: number, d: number) => boolean][] = [
    ['sup-pj', 'Patanjali', (dow) => dow === 1 || dow === 4],
    ['sup-itc', 'Sunrise', (dow) => dow === 1 || dow === 4],
    ['sup-pg', 'Parag', (_dow, d) => d % 2 === 1],
  ];
  const lastDay = '2026-12-01';
  for (const [supplier, brand, when] of plan) {
    const delivery = days.filter((x) => { const dt = new Date(`${x.date}T00:00:00Z`); return when(dt.getUTCDay(), dt.getUTCDate()); });
    // Opening stock: what sells until the first delivery, and a little more.
    for (const it of items.filter((i) => i.brand === brand)) {
      const need = demand(it.key, '2026-11-01', delivery[0].date) * 1.3 + it.caseOf;
      it.openingCases = Math.max(1, Math.ceil(need / it.caseOf));
    }
    delivery.forEach((x, k) => {
      const until = delivery[k + 1]?.date ?? lastDay;
      const lines = items.filter((i) => i.brand === brand).map((i) => {
        const need = demand(i.key, x.date, until) * (0.9 + r.next() * 0.45);
        return { item: i.key, cases: Math.ceil(need / i.caseOf) };
      }).filter((l) => l.cases > 0);
      if (lines.length) x.events.unshift({ kind: 'purchase', supplier, billNo: `${brand.slice(0, 2).toUpperCase()}/${2100 + k * 3 + plan.findIndex((p) => p[0] === supplier)}`, lines, ...(supplier === 'sup-pg' ? { freight: paise(r.int(800, 1500)) } : {}) });
    });
  }

  return {
    seed,
    company: {
      name: 'Shree Jagannath Distributors', gstin: gstin('21', 'ADEFS4821K'), address: 'Plot 214, Rasulgarh Industrial Estate', city: 'Bhubaneswar', pincode: '751010',
      phone: '9437012345', upi_id: 'sjdistributors@sbi', udyam_no: 'UDYAM-OD-19-0012345', booksFrom: '2026-11-01', ewbThresholdRupees: 50000,
    },
    items, parties, suppliers, salesmen,
    openingCash: paise(38450), openingBank: paise(645200), capital: 0,
    days,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ds = buildDataset();
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dataset.json');
  fs.writeFileSync(out, JSON.stringify(ds, null, 1));
  const orders = ds.days.flatMap((d) => d.events).filter((e) => e.kind === 'order').length;
  console.log(`${out}: ${ds.items.length} items, ${ds.parties.length} customers, ${ds.suppliers.length} suppliers, ${ds.days.length} days, ${orders} sales orders`);
}
