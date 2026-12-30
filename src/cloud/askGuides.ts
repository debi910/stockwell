// Setup and "how do I" guides for Ask Stockwell: the steps people get stuck on, written once, here.
//
// The AI never writes these steps. At most it picks which guide fits the question (by its id); the steps shown are
// always these words, so they cannot be made up. Without the AI (switched off, or the day's allowance used up) the
// guide is found by the words in the question. Nothing here is stored on the server or costs anything to run.
// When a screen changes, change its guide here: tests/api/ask-guides.test.ts checks each guide's screen still exists.
import { WINDOWS_APP_URL } from '../core/downloads';
export interface Guide {
  id: string;
  title: string;
  /** Words people use for it (English, and Hindi/Odia in English letters). */
  words: string[];
  steps: string[];
  /** A tip after the steps. */
  tip?: string;
  /** A screen to open (an id of Ask Stockwell's screens). */
  screen?: string;
  /** Only an Owner or Manager can do it. */
  owner?: boolean;
}

/** The email alerts update (Alerts & Reminders > Set up email alerts) ships separately: its guide shows once it has.
 *  Set this to true in the same change that brings email alerts. */
export const EMAIL_ALERTS = true;

const ALL_GUIDES: Guide[] = [
  {
    id: 'login',
    title: 'Open Stockwell and log in',
    words: ['login', 'log in', 'sign in', 'open stockwell', 'password', 'forgot', 'website', 'address', 'link', 'kaise khole', 'bhul gaya'],
    steps: [
      'Open the firm\'s Stockwell web address in Chrome or Edge, on a computer or a phone. Save it as a bookmark.',
      'Type your name and password exactly as they were given to you, and press Enter.',
      'If two-step login is on for you, type the 6-digit code from the phone app (Google or Microsoft Authenticator).',
      'Forgot your password? Ask the Owner or a Manager: they set a new one in Gateway > Users and Passwords (Alt+G, type "users").',
      'The Owner forgot their own password? Another Owner can reset it. If there is none, whoever set up Stockwell can give a new one.',
    ],
    tip: 'After 5 wrong passwords Stockwell makes you wait a minute before the next try. Log out with Ctrl+Q on the Gateway.',
  },
  {
    id: 'users',
    title: 'Add a user, change a role or a password',
    words: ['add user', 'new user', 'staff', 'operator', 'manager', 'owner', 'role', 'change password', 'remove user', 'login for', 'access', 'permission'],
    steps: [
      'Log in as the Owner (or a Manager, who can add Billing operators).',
      'Press Alt+G, type "users" and open Users and Passwords.',
      'Under "Add a user", type the person\'s name and a password of at least 6 letters, pick the role, and save with Ctrl+A.',
      'Give them the web address, their name and the password. They can change the password later from the same screen.',
      'To change someone\'s role or password, or to stop a login, use the buttons on that person\'s row.',
    ],
    tip: 'Owner: everything. Manager: everything in the books, and adds Billing operators. Billing operator: bills, receipts and the day\'s work, but cannot delete, cancel, see profit or change settings.',
    screen: 'users',
    owner: true,
  },
  {
    id: 'two_step',
    title: 'Turn on two-step login',
    words: ['two step', 'two-step', '2fa', 'otp', 'authenticator', 'security', 'code from phone', 'hack'],
    steps: [
      'Install Google Authenticator or Microsoft Authenticator on your phone.',
      'In Stockwell, press Alt+G, type "users" and open Users and Passwords.',
      'Press "Turn on two-step login" and scan the QR code with the phone app (or type the key shown under it).',
      'Type the 6-digit code the app shows, to confirm.',
      'Save the recovery codes it gives you (Save the codes), keep them safe, then press "I have kept them".',
    ],
    tip: 'Lost the phone? Log in with one of the recovery codes in place of the 6-digit code, then turn two-step login off and on again.',
    screen: 'users',
  },
  {
    id: 'company',
    title: 'Fill in the company\'s details (GSTIN, address, bank, UPI)',
    words: ['company details', 'company settings', 'gstin', 'gst number', 'address', 'bank details', 'upi', 'qr', 'bill paper', 'printer', 'logo', 'terms', 'udyam', 'msme', 'e-way limit', 'books begin', 'lock books', 'f3'],
    steps: [
      'Log in as the Owner or a Manager and open Gateway > Company Settings (press Y on the Gateway).',
      'Fill in the name, address, city, PIN code, phone and e-mail as they should print on bills.',
      'Type the GSTIN and pick the State (Odisha is 21). Add the Udyam number if the firm is MSME-registered.',
      'Add the UPI ID (bills then print a QR code to pay), the bank details and the terms for the bill.',
      'Pick the Bill paper (A4, A5 or a thermal roll) to match the printer.',
      'Save with Ctrl+A.',
    ],
    tip: 'After a GST return is filed, set "Lock books up to" to the last day of that month, so nobody changes those bills by mistake.',
    screen: 'company',
    owner: true,
  },
  {
    id: 'backup',
    title: 'Set up backups (Google Drive and the office PC)',
    words: ['backup', 'back up', 'google drive', 'drive', 'safe', 'copy of books', 'data loss', 'set up backups'],
    steps: [
      'Log in as the Owner. Stockwell shows "Set up backups first" until both steps are done (or open Gateway > Backup).',
      'Step 1, Google Drive: press "Connect Google Drive" and sign in with the firm\'s Google account. A copy goes there every night at 2 am. Stockwell sees only its own "Stockwell backups" folder.',
      'Step 2, office PC: press "Link an office PC" and follow the steps it shows (see "Link the office PC"). The PC then keeps a copy every hour, even without internet.',
      'Busy? Press "Hand this to a Manager", and a Manager can finish it.',
    ],
    tip: 'The books themselves stay on Cloudflare with 30 days of undo. These two copies are extra safety.',
    screen: 'backup',
    owner: true,
  },
  {
    id: 'office_pc',
    title: 'Link the office PC (Windows app)',
    words: ['office pc', 'office computer', 'windows app', 'install', 'setup.exe', 'desktop app', 'link pc', 'link code', '8 digit', 'eight digit', 'computer setup'],
    steps: [
      'In Stockwell on the web (as the Owner), open Set up backups or Gateway > Backup and press "Link an office PC". An 8-digit code and the web address appear. The code works for 15 minutes and one PC.',
      `On the office PC, download the Stockwell Windows app from ${WINDOWS_APP_URL} , install it and open it.`,
      'Choose "Use Stockwell Cloud", then "I have an 8-digit code instead".',
      'Type the web address and the 8-digit code exactly as shown, and press "Link this PC".',
      'Wait a minute: the web screen shows a tick when the PC has its first copy.',
    ],
    tip: 'Stockwell already on that PC? Open Backup > Copy from Stockwell Cloud there and press Link. Keep the PC on during office hours so its copy stays fresh.',
    screen: 'backup',
    owner: true,
  },
  {
    id: 'offline',
    title: 'Keep billing when the internet is down',
    words: ['internet', 'internet down', 'no internet', 'offline', 'net nahi', 'network gone', 'wifi', 'without internet'],
    steps: [
      'Use the Stockwell Windows app on the linked office PC. When the internet drops, it opens its own copy of the books by itself.',
      'Make bills and receipts as usual. They carry on the same number series as the cloud; if a number was used online meanwhile, the bill takes the next free number when it goes up and the office PC asks you to reprint it.',
      'New parties and items can be made; other changes wait for the internet.',
      'When the internet is back, the PC sends those entries up by itself, in the name of whoever made them.',
    ],
    tip: 'Bill offline on one office PC at a time. A bill the cloud cannot take (for example, stock already sold) is kept as an optional voucher there to check.',
  },
  {
    id: 'tally',
    title: 'Bring the books across from TallyPrime',
    words: ['tally', 'tallyprime', 'import', 'migrate', 'move data', 'old data', 'shift data', 'tally se'],
    steps: [
      'On the office PC, open the Stockwell Windows app and log in as the Owner.',
      'Open Gateway > Import from Tally (press I). Keep TallyPrime open with the company loaded, or point it to the XML files exported from Tally (Alt+E).',
      'Pick the company and the books\' start date, and start. Stockwell brings the ledgers, items, opening balances and vouchers.',
      'Check the Trial Balance and Stock Summary against Tally\'s.',
      'To move it to the cloud: Gateway > Backup > "Save the books for Stockwell Cloud (.swbk)". Then in Stockwell on the web, Select Company (Alt+F3) > "Bring in a Stockwell backup" and pick that file.',
    ],
    tip: 'A big year of books goes up in parts over a few nights, to stay inside the free plan. The Companies screen shows how far it has got.',
    owner: true,
  },
  {
    id: 'masters',
    title: 'Start fresh: parties, items and opening balances',
    words: ['opening balance', 'opening stock', 'start fresh', 'new books', 'create party', 'create item', 'masters', 'salesman', 'area', 'beat', 'credit limit', 'credit days'],
    steps: [
      'Parties: Gateway > Create > Ledger. Customers go under Sundry Debtors, suppliers under Sundry Creditors. Fill in GSTIN, phone (for WhatsApp), credit days, credit limit, area and salesman.',
      'Opening balance: type what the party owed on the books\' first day, and list the unpaid bills that make it up, so dues and overdue days are right.',
      'Items: Gateway > Create > Stock Item. Fill in the brand (Stock Group), unit, HSN, GST rate, rates and reorder level.',
      'Opening stock: on the item, type the quantity, its value and the date it was counted.',
      'Salesmen: Gateway > Create > Salesman, then pick them on parties or on bills.',
    ],
    tip: 'Only an Owner or Manager can enter or change opening balances and opening stock.',
    screen: 'new_party',
  },
  {
    id: 'whatsapp',
    title: 'Send bills and payment reminders on WhatsApp',
    words: ['whatsapp', 'send bill', 'share bill', 'reminder', 'payment reminder', 'message party'],
    steps: [
      'Put the party\'s mobile number on their ledger (Gateway > Alter > Ledger).',
      'Have WhatsApp Desktop (or WhatsApp Web) open and logged in with the firm\'s number.',
      'A bill: after saving it, press Ctrl+Alt+W (or the WhatsApp button). WhatsApp opens with the bill message; press Send.',
      'A reminder: open Outstandings or Alerts & Reminders, pick the party and press Alt+W. WhatsApp opens with the dues; press Send.',
    ],
    tip: 'This is free: Stockwell only fills in the message, and you press Send. Stockwell notes when each reminder was sent.',
    screen: 'alerts',
  },
  {
    // Ships with the email alerts update (Alerts & Reminders > Set up email alerts).
    id: 'email',
    title: 'Set up email payment reminders',
    words: ['email', 'e-mail', 'mail', 'gmail', 'app password', 'email reminder', 'email alerts', 'daily summary'],
    steps: [
      'Log in as the Owner or a Manager and open Alerts & Reminders (press L on the Gateway), then "Set up email alerts".',
      'Step 1: open Google\'s 2-Step Verification page from the button, signed in to the firm\'s Gmail, and switch it on if it is off.',
      'Step 2: open the App passwords page from the button, make one named "Stockwell", and copy the 16 letters Google shows.',
      'Step 3: paste the 16 letters in Stockwell and save. Stockwell sends a test email first, so you know it works.',
      'Put each shop\'s email address on its ledger (Gateway > Alter > Ledger). Shops without one are simply skipped.',
    ],
    tip: 'Free: up to 400 emails a day from the firm\'s own Gmail. Each shop gets its own reminder at most once a week, and the firm gets one summary a day. Change who and when in Alerts > Email settings.',
    screen: 'alerts',
    owner: true,
  },
  {
    id: 'gst',
    title: 'File GSTR-1 and GSTR-3B',
    words: ['gst return', 'gstr1', 'gstr-1', 'gstr 1', 'gstr3b', 'gstr-3b', 'file gst', 'gst filing', 'json', 'gst portal', 'e-way', 'eway', 'return file'],
    steps: [
      'Open Gateway > GST Returns & e-Way Bills (press G) and pick the month.',
      'Check the totals, then press "Save GSTR-1 file (Ctrl+E)".',
      'Open the GST portal and log in. Go to Returns Dashboard, choose the month, then GSTR-1 > Prepare Offline.',
      'Under Upload, choose the file you saved and wait for "Processed". Then GSTR-1 > Prepare Online, check the totals match Stockwell\'s, Generate Summary and file with EVC or DSC.',
      'For GSTR-3B, open its tab in the same screen and copy each figure into the portal\'s GSTR-3B. Match input credit with GSTR-2B first (GSTR-2B Reconciliation).',
    ],
    tip: 'After filing, lock the month in Company Settings ("Lock books up to") so its bills cannot change.',
    screen: 'gst',
  },
  {
    id: 'new_company',
    title: 'Make another company',
    words: ['new company', 'another company', 'second company', 'create company', 'select company', 'switch company', 'alt+f3'],
    steps: [
      'Log in as the Owner and press Alt+F3 (Select Company).',
      'Press "Create company (Alt+C)", type its name and save.',
      'Open it and fill in its details in Company Settings, then make its users.',
      'Switch between companies any time with Alt+F3.',
    ],
    owner: true,
  },
  {
    id: 'restore',
    title: 'Get back old books or undo a mistake',
    words: ['restore', 'undo', 'deleted by mistake', 'recover', 'old backup', 'go back', 'galti'],
    steps: [
      'One bill changed or deleted by mistake: open the Edit Log (Alt+G, type "edit log") to see what it was and who did it, then enter it again.',
      'A whole day gone wrong: tell the Owner, who can ask whoever set up Stockwell. Stockwell Cloud can go back to any moment of the last 30 days.',
      'From a backup file: Select Company (Alt+F3) > "Bring in a Stockwell backup" and pick a .swbk file from Google Drive or the office PC. It comes in as a separate company, so nothing is overwritten.',
    ],
    screen: 'edit_log',
    owner: true,
  },
  {
    id: 'ask',
    title: 'Get the most from Ask Stockwell',
    words: ['what can you do', 'help', 'ask stockwell', 'chatbot', 'how to use you', 'kya kar sakte'],
    steps: [
      'Press Ctrl+K anywhere, or the Ask button at the top, and type a question in plain words (English, Hindi or Odia in English letters).',
      'Ask about the business: "How is the business doing?", "Why are sales down this month?", "Tell me about Sharma Stores", "Which shops stopped ordering?", "Which stock is not selling?", "Which brand earns the most?".',
      'Ask about the day: "Sales today", "Who owes the most?", "Pending bills of Ramesh", "Ghee stock".',
      'Ask how to do something: "How do I link the office PC?", "How do I file GSTR-1?".',
    ],
    tip: 'Every figure comes from your books and your login\'s rules; Ask Stockwell only reads and never changes anything.',
  },
];

export const GUIDES: Guide[] = ALL_GUIDES.filter((g) => g.id !== 'email' || EMAIL_ALERTS);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The guide whose words fit the question best, if any fits well enough. */
export function findGuide(question: string, guides: Guide[] = GUIDES): Guide | null {
  const q = ` ${norm(question)} `;
  let best: { g: Guide; s: number } | null = null;
  for (const g of guides) {
    let s = 0;
    for (const w of g.words) if (q.includes(` ${norm(w)} `) || (norm(w).length >= 5 && q.includes(norm(w)))) s += norm(w).split(' ').length + 1;
    if (s > (best?.s ?? 0)) best = { g, s };
  }
  return best && best.s >= 2 ? best.g : null;
}

export const guideById = (id: string | undefined) => GUIDES.find((g) => g.id === id) ?? null;

/** The list the AI picks from: id and title only, so it adds little to each question. */
export const GUIDE_MENU = GUIDES.map((g) => `${g.id}: ${g.title}`).join('; ');
