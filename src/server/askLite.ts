// Ask Stockwell, basic (Stockwell Lite): the same answers as Stockwell Cloud's helper, read from the books through the
// same routes and the same login rules, but the question is worked out here on the PC by matching its words. No AI,
// no internet, nothing sent anywhere, and nothing kept. It understands the common questions ("how much does Ramesh
// owe", "sales this month", "ghee stock", "how do I make a sales return"); anything else gets the closest guide.
import { answer, guideReply, norm, offline, type AskDeps, type AskReply, type Intent } from '../cloud/ask';
import { findGuide, GUIDES, type Guide } from '../cloud/askGuides';

// ---------- the guides, as they fit Stockwell Lite (no web address, no cloud, two PCs) ----------
const LITE_CHANGES: Record<string, Partial<Guide>> = {
  login: {
    words: ['login', 'log in', 'sign in', 'open stockwell', 'password', 'forgot', 'kaise khole', 'bhul gaya'],
    steps: [
      'Open Stockwell Lite from its icon on the desktop, on the main PC or the second PC.',
      'Pick the company, type your name and password exactly as they were given to you, and press Enter.',
      'If two-step login is on for you, type the 6-digit code from the phone app (Google or Microsoft Authenticator).',
      'Forgot your password? Ask the Owner or a Manager: they set a new one in Gateway > Users and Passwords (Alt+G, type "users").',
      'Make a second Owner login for safety, so one Owner can always set a new password for the other.',
    ],
  },
  users: {
    steps: [
      'Log in as the Owner (or a Manager, who can add Billing operators).',
      'Press Alt+G, type "users" and open Users and Passwords.',
      'Under "Add a user", type the person\'s name and a password of at least 6 letters, pick the role, and save with Ctrl+A.',
      'Tell them their name and password. They can change the password later from the same screen.',
      'To change someone\'s role or password, or to stop a login, use the buttons on that person\'s row.',
    ],
  },
  backup: {
    title: 'Set up backups (a pen drive or another folder)',
    words: ['backup', 'back up', 'pen drive', 'pendrive', 'usb', 'safe', 'copy of books', 'data loss', 'set up backups'],
    steps: [
      'On the main PC, log in as the Owner and open Company Settings (press Y on the Gateway, or F3).',
      'Under "Backup folder", press Choose… and pick a folder on a pen drive or a second disk. Pick how often to back up.',
      'Save with Ctrl+A. Stockwell Lite now backs up by itself every few hours and each time it closes, and checks every copy.',
      'Open Gateway > Backup to see the last backup, or press Ctrl+A there to back up now.',
    ],
    tip: 'Take the pen drive home once a week, so a fire or theft at the office does not take the books with it.',
  },
  office_pc: {
    id: 'office_pc',
    title: 'Connect the second PC',
    words: ['second pc', 'another pc', 'other pc', 'second computer', 'another computer', 'office pc', 'office computer', 'network', 'lan', 'connect pc', 'install', 'dusra computer', 'two pc', '2 pc'],
    steps: [
      'Set up the Owner\'s login on the main PC first (Users and Passwords). Until then the books open only on the main PC.',
      'On the main PC, note its address: it is shown at the bottom of Stockwell Lite (for example 192.168.1.10).',
      'Install Stockwell Lite on the second PC, open it and choose "Connect to the main PC". Type that address and press Connect.',
      'If it cannot connect, allow Stockwell Lite through Windows Firewall on the main PC, and check both PCs are on the same office network.',
    ],
    tip: 'Stockwell Lite works on two PCs: the main PC and one more. Keep the main PC on while the other PC is billing.',
    screen: undefined,
    owner: false,
  },
  tally: {
    steps: [
      'On the main PC, open Stockwell Lite and log in as the Owner.',
      'Open Gateway > Import from Tally (press I). Keep TallyPrime open with the company loaded, or point it to the XML files exported from Tally (Alt+E).',
      'Pick the company and the books\' start date, and start. Stockwell brings the ledgers, items, opening balances and vouchers.',
      'Check the Trial Balance and Stock Summary against Tally\'s.',
    ],
    tip: undefined,
  },
  restore: {
    steps: [
      'One bill changed or deleted by mistake: open the Edit Log (Alt+G, type "edit log") to see what it was and who did it, then enter it again.',
      'A whole day gone wrong, or a new hard disk: on the main PC, open Gateway > Backup and press "Restore from a backup…". Pick the copy from the backup folder or pen drive.',
      'Restoring replaces that company\'s books with the backup. The current books are kept as a safety copy, and other companies are not touched.',
    ],
  },
  ask: {
    steps: [
      'Press Ctrl+K anywhere, or the Ask button at the top, and type a short question.',
      'Ask about the day: "Sales today", "Who owes the most?", "How much does Ramesh Stores owe?", "Pending bills of Ramesh", "Ghee stock", "Low stock".',
      'Ask about a period: "Sales this month by item", "Collections last week", "Profit this year", "GST this month".',
      'Ask how to do something: "How do I connect the second PC?", "How do I file GSTR-1?", "How do I take a backup?".',
    ],
    tip: 'This basic helper works on this PC with no internet and no AI: it matches the words of your question. Every figure comes from your books and your login\'s rules, and it never changes anything.',
  },
};
/** Stockwell Lite's guides: the cloud's, without email alerts and billing offline (Lite has no cloud to be offline from). */
export const LITE_GUIDES: Guide[] = GUIDES.filter((g) => g.id !== 'email' && g.id !== 'offline').map((g) => ({ ...g, ...(LITE_CHANGES[g.id] ?? {}) }));

// ---------- reading the question ----------
const words = (q: string) => ` ${q} `;
/** Any of these words or phrases, as whole words. */
const has = (q: string, ...list: string[]) => list.some((w) => words(q).includes(` ${w} `));
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_WORDS = MONTHS.map((m, i) => [m, ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][i]]);

/** The period a question names, in the words Ask understands (see periodOf in ask.ts). */
export function periodIn(q: string, today: string): string | undefined {
  if (has(q, 'today', 'todays', 'aaj', 'aj', 'aajka', 'aaj ka')) return 'today';
  if (has(q, 'yesterday', 'kal')) return 'yesterday';
  if (has(q, 'last 7 days', 'past 7 days', 'last week', 'past week', 'pichle hafte', 'pichhle hafte')) return 'last_7_days';
  if (has(q, 'this week', 'is hafte', 'week')) return 'this_week';
  if (has(q, 'last 30 days', 'past 30 days')) return 'last_30_days';
  if (has(q, 'last month', 'previous month', 'pichle mahine', 'pichhle mahine', 'pichla mahina')) return 'last_month';
  if (has(q, 'last year', 'previous year', 'pichle saal', 'pichhle saal')) return 'last_year';
  if (has(q, 'this year', 'is saal', 'financial year', 'fy', 'year')) return 'this_year';
  // A month by name: its latest time up to today ("november" in December 2026 is November 2026).
  for (let i = 0; i < 12; i++) {
    if (has(q, ...MONTH_WORDS[i])) {
      const year = Number(today.slice(0, 4));
      const m = i + 1;
      const y = m > Number(today.slice(5, 7)) ? year - 1 : year;
      return `${y}-${String(m).padStart(2, '0')}`;
    }
  }
  if (has(q, 'this month', 'is mahine', 'month', 'mahine')) return 'this_month';
  return undefined;
}

/** How a list should be split: by party, item, brand, salesman, area or month. */
function splitBy(q: string): string | undefined {
  if (has(q, 'month wise', 'monthwise', 'monthly', 'by month', 'every month', 'each month', 'month by month')) return 'month';
  if (has(q, 'salesman wise', 'salesmen', 'by salesman', 'each salesman', 'salesman')) return 'salesman';
  if (has(q, 'area wise', 'areawise', 'beat wise', 'by area', 'areas', 'beats', 'route wise', 'area', 'beat')) return 'beat';
  if (has(q, 'brand wise', 'brandwise', 'brands', 'brand', 'company wise', 'companies', 'by company', 'stock group')) return 'brand';
  if (has(q, 'item wise', 'itemwise', 'items', 'products', 'product wise', 'top items', 'by item', 'skus', 'item')) return 'item';
  if (has(q, 'party wise', 'partywise', 'customers', 'customer wise', 'parties', 'top customers', 'by party', 'shops', 'buyers', 'customer')) return 'party';
  return undefined;
}

/** Words that say what is asked, never part of a name. */
const ASK_WORDS = new Set(['how', 'much', 'many', 'does', 'do', 'did', 'is', 'are', 'was', 'what', 'which', 'who', 'whom', 'the', 'a', 'an', 'of', 'to', 'for', 'from', 'by', 'in', 'on', 'and', 'me', 'my', 'our', 'we', 'us', 'you', 'show', 'tell', 'about', 'give',
  'owe', 'owes', 'due', 'dues', 'balance', 'pending', 'bill', 'bills', 'sales', 'sale', 'stock', 'today', 'month', 'year', 'week', 'last', 'this', 'total', 'list', 'all', 'ka', 'ki', 'ke', 'kitna', 'hai', 'baki', 'stores', 'store',
  'shop', 'traders', 'trader', 'enterprises', 'agency', 'agencies', 'm', 's', 'ms', 'co', 'ltd', 'pvt', 'account', 'ac', 'cash', 'bank', 'gst', 'profit', 'purchase', 'purchases',
  'collection', 'collections', 'receipt', 'receipts', 'payment', 'payments', 'overdue', 'item', 'items', 'party', 'parties', 'top', 'customer', 'customers', 'low', 'reorder', 'value', 'margin',
  'brand', 'wise', 'sold', 'selling', 'new', 'old', 'open', 'help', 'please', 'now', 'till', 'date', 'days', 'first', 'best', 'most', 'least', 'more', 'less', 'with', 'have', 'has', 'kya', 'mera', 'hamara']);

/** Which of these names the question mentions: a unique best (its full name), or the words that fit several. */
export function mentioned(q: string, names: string[]): { name: string; words: string } | null {
  const qw = new Set(q.split(' ').filter(Boolean));
  let best: { name: string; hit: string[]; score: number }[] = [];
  let top = 0;
  for (const name of names) {
    const toks = [...new Set(norm(name).split(' ').filter((t) => t.length > 1 && !/^\d+$/.test(t) && !ASK_WORDS.has(t)))];
    if (!toks.length) continue;
    const hit = toks.filter((t) => qw.has(t));
    if (!hit.length) continue;
    // The whole name, or at least one real word of it ("ghee", "ramesh"), not just "1l" or "pc".
    const frac = hit.length / toks.length;
    if (frac < 1 && !hit.some((t) => t.length >= 4)) continue;
    const score = hit.length * 10 + frac * 5;
    if (score > top) { top = score; best = [{ name, hit, score }]; } else if (score === top) best.push({ name, hit, score });
  }
  if (!best.length) return null;
  if (best.length === 1) return { name: best[0].name, words: best[0].hit.join(' ') };
  return { name: '', words: best[0].hit.join(' ') };
}

export interface Names { parties: string[]; ledgers: string[]; items: string[]; salesmen: string[]; areas: string[] }

/** Works out what a question asks, from its words and the names in the books. Null: a "how do I" question for the guides. */
export function liteIntent(question: string, today: string, n: Names): Intent | null {
  const q = norm(question);
  const period = periodIn(q, today);
  const party = mentioned(q, n.parties);
  const item = party ? null : mentioned(q, n.items);
  const salesman = mentioned(q, n.salesmen);
  const area = party ? null : mentioned(q, n.areas);
  const partyName = party ? party.name || party.words : undefined;
  const itemName = item ? item.name || item.words : undefined;
  // "How do I…", not "how much…" or "how is…".
  const howTo = /^(how (do|to|can|should|does)|kaise|kese|kaese|where (do|can|is)|steps|guide|set ?up|kivabe|kemiti|can i|what is the way)\b/.test(q)
    || has(q, 'how do i', 'how to', 'how can i', 'kaise kare', 'kaise karu', 'kaise karen', 'process', 'procedure');

  if (howTo) return null;
  if (has(q, 'what can you do', 'help', 'kya kar sakte')) return null;

  // Comparisons and "why" questions.
  if (has(q, 'compare', 'comparison', 'vs', 'versus', 'growth', 'grew', 'fell', 'increase', 'decrease', 'why', 'than last', 'than previous', 'up or down')) {
    const metric = has(q, 'purchase', 'purchases', 'bought') ? 'purchases' : has(q, 'collection', 'collections', 'received') ? 'collections'
      : has(q, 'profit', 'munafa') ? 'profit' : has(q, 'expense', 'expenses', 'kharcha') ? 'expenses' : 'sales';
    const against = has(q, 'last year', 'previous year', 'pichle saal') && periodIn(q.replace(/(last|previous) year|pichle saal/g, ' '), today) !== undefined ? 'last_year' : 'previous';
    const p = against === 'last_year' ? periodIn(q.replace(/(last|previous) year|pichle saal/g, ' '), today) : period;
    return { do: 'compare', metric, period: p ?? 'this_month', against, by: splitBy(q) ?? (metric === 'sales' ? 'party' : undefined) };
  }
  if (has(q, 'stopped buying', 'stopped ordering', 'not buying', 'not ordering', 'stopped', 'lost customers', 'inactive', 'lapsed', 'band kar', 'nahi le rahe')) {
    const d = q.match(/(\d+) days?/);
    return { do: 'lapsed', days: d ? Number(d[1]) : 30 };
  }
  if (has(q, 'dead stock', 'slow stock', 'slow moving', 'not selling', 'non moving', 'stuck', 'stock value', 'value of stock')) {
    const d = q.match(/(\d+) days?/);
    return { do: 'slow_stock', days: d ? Number(d[1]) : 60 };
  }
  if (has(q, 'low stock', 'reorder', 'running out', 'running low', 'short', 'shortage', 'out of stock', 'khatam')) return { do: 'low_stock' };
  if (has(q, 'margin', 'margins', 'markup', 'earn the most', 'most profitable')) return { do: 'margin', period: period ?? 'this_year', by: has(q, 'brand', 'brands', 'company', 'companies') ? 'brand' : 'item' };
  if (has(q, 'how is the business', 'how is my business', 'how is business', 'business doing', 'how are we doing', 'summary', 'hisab', 'overview', 'attention', 'focus', 'kaisa chal', 'brief')) return { do: 'brief' };
  if (has(q, 'remind', 'reminder', 'reminders', 'reminded')) return { do: 'reminder', party: partyName ?? '' };
  if (has(q, 'overdue', 'late', 'late payers', 'past due', 'delay', 'delayed')) return partyName ? { do: 'bills', party: partyName } : { do: 'overdue' };

  // One party: what they owe, their bills, or all about them.
  const owing = has(q, 'owe', 'owes', 'owed', 'due', 'dues', 'balance', 'outstanding', 'pending', 'baki', 'udhar', 'lena', 'dena', 'receivable', 'payable', 'kitna');
  if (partyName) {
    if (has(q, 'bill', 'bills', 'invoice', 'invoices') && (owing || has(q, 'unpaid', 'open'))) return { do: 'bills', party: partyName };
    if (owing) return { do: 'balance', party: partyName };
    if (has(q, 'sale', 'sales', 'sold', 'bought', 'buy', 'billing', 'purchase', 'purchases', 'collection', 'collections', 'received', 'paid')) {
      if (has(q, 'purchase', 'purchases') || (has(q, 'bought') && has(q, 'from'))) return { do: 'purchases', period, by: 'total', party: partyName };
      if (has(q, 'collection', 'collections', 'received', 'paid')) return { do: 'collections', period, by: 'total', party: partyName };
      return { do: 'sales', period, by: 'total', party: partyName };
    }
    return { do: 'party', party: partyName };
  }
  // A ledger that is not a party (cash, bank, an expense): its balance.
  if (has(q, 'balance', 'balance of')) {
    const l = mentioned(q, n.ledgers);
    if (l?.name) return { do: 'balance', party: l.name };
  }
  if (owing && !has(q, 'gst', 'tax')) {
    const payable = has(q, 'we owe', 'do we owe', 'payable', 'payables', 'supplier', 'suppliers', 'creditors', 'to pay', 'dena', 'whom');
    return { do: 'outstanding', kind: payable ? 'payable' : 'receivable' };
  }
  if (has(q, 'cash in hand', 'cash balance', 'bank balance', 'cash', 'bank', 'banks')) return { do: 'cash_bank' };
  if (has(q, 'gst', 'tax', 'itc', 'input credit', '3b', 'gstr3b', 'gstr 3b')) return { do: 'gst', period };
  if (has(q, 'profit', 'profits', 'munafa', 'labh', 'loss', 'earning', 'earnings')) return { do: 'profit', period };
  if (has(q, 'expense', 'expenses', 'kharcha', 'spent', 'spend', 'costs', 'rent', 'salary', 'salaries')) return { do: 'expenses', period };
  const who = { salesman: salesman?.name ?? '', area: area?.name ?? '' };
  if (has(q, 'collection', 'collections', 'collected', 'received', 'receipts', 'jama', 'payment received', 'payments received')) {
    const by = splitBy(q);
    return { do: 'collections', period, by: by === 'party' || by === 'salesman' || by === 'beat' ? by : 'total', party: '', ...who };
  }
  if (has(q, 'purchase', 'purchases', 'bought', 'kharid', 'kharida')) {
    const by = splitBy(q);
    return { do: 'purchases', period, by: by === 'party' || by === 'month' ? by : 'total', party: '' };
  }
  if (has(q, 'how many', 'number of', 'count', 'entries', 'vouchers', 'invoices') || (has(q, 'bills', 'bill') && !has(q, 'sales', 'sale'))) {
    const type = has(q, 'receipt', 'receipts') ? 'receipt' : has(q, 'payment', 'payments') ? 'payment' : has(q, 'entries', 'vouchers') ? 'any' : 'sales';
    return { do: 'vouchers', period: period ?? 'today', type };
  }
  if (has(q, 'sale', 'sales', 'sold', 'bikri', 'becha', 'billing', 'turnover', 'revenue', 'top customers', 'top items', 'best selling', 'selling') || salesman || area) {
    if (itemName && has(q, 'selling', 'sell') && !period) return { do: 'item', item: itemName };
    return { do: 'sales', period, by: splitBy(q) ?? 'total', party: '', item: itemName ?? '', ...who };
  }
  if (itemName || has(q, 'stock', 'inventory', 'maal', 'quantity', 'qty')) {
    if (itemName && has(q, 'about', 'selling', 'profile', 'margin')) return { do: 'item', item: itemName };
    return { do: 'stock', item: itemName ?? '' };
  }
  return null;
}

/** Answers one question on this PC. `d` reads the books as the asker (their login's rules apply). */
export async function askLite(question: string, earlier: string[], d: Omit<AskDeps, 'model'>): Promise<AskReply> {
  const q = question.trim().slice(0, 500);
  if (!q) return { text: 'Type a question, for example "How much does Ramesh Stores owe?"' };
  // The names in the books, to see which party, item, salesman or area the question is about.
  const [ledgers, items] = await Promise.all([d.get(`/api/ledgers?asOf=${d.today}`), d.get('/api/items')]);
  const L = ledgers.status === 200 && Array.isArray(ledgers.body) ? ledgers.body as { name: string; group_name?: string; bill_wise?: unknown; salesman?: string; beat?: string }[] : [];
  const I = items.status === 200 && Array.isArray(items.body) ? items.body as { name: string }[] : [];
  const uniq = (xs: (string | undefined)[]) => [...new Set(xs.map((x) => (x ?? '').trim()).filter(Boolean))];
  const names: Names = {
    parties: L.filter((l) => /Sundry (Debtors|Creditors)/.test(l.group_name ?? '') || l.bill_wise).map((l) => l.name),
    ledgers: L.map((l) => l.name),
    items: I.map((x) => x.name),
    salesmen: uniq(L.map((l) => l.salesman)),
    areas: uniq(L.map((l) => l.beat)),
  };
  // "and last month?": a follow-up borrows the last question's subject.
  let intent = liteIntent(q, d.today, names);
  if (!intent && earlier.length && /^(and|what about|aur)\b/.test(norm(q))) {
    const before = liteIntent(earlier[earlier.length - 1], d.today, names);
    if (before) intent = { ...before, period: periodIn(norm(q), d.today) ?? before.period };
  }
  if (!intent) {
    const g = findGuide(q, LITE_GUIDES);
    return g ? guideReply(g, d.role) : offline(q, d.role, LITE_GUIDES);
  }
  const chosen = intent;
  // The answers are the cloud helper's own; only the reading of the question is done here.
  return answer(q, [], { ...d, model: async (_m, purpose) => (purpose === 'explain' ? '' : JSON.stringify(chosen)) });
}
