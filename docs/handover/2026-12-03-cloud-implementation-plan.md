# Stockwell Cloud: implementation plan

Dec 3, 2026 · Debi

## Summary

Stockwell becomes a web app on Cloudflare in 6 phases. The building takes days, not weeks: phase 1 is already done. Debi tests each phase as it lands, and staff get it only once all six are finished. It costs ₹0 to run. It is built from day one as a multi-customer product, so it can later be sold as licensed software without being rebuilt.

- **What stays:** the accounting core (ledgers, vouchers, GST, stock, reports), the Tally-style screens and keys, and all 239+ existing tests.
- **What changes:** where the server and data live. The office PC stops being the server and becomes a helper for backups, Tally imports and offline viewing.
- **What is new:** login from anywhere, a phone owner dashboard, 30-day rewind, nightly encrypted backups, a usage meter, and the groundwork for many customers.

**What Debi does:** create a free Cloudflare account (email only), connect a Google account for Drive backups, choose a web address, and test each phase when it is ready. The full design and option comparison is in the [Stockwell Cloud Plan](https://claude.ai/artifact/8Rc17WrD87bc1HUH1aRadL).

## Target architecture

One shared accounting core runs in three places: on Cloudflare, on a normal PC, and inside the tests. Everything around it plugs in. That is what keeps Stockwell open to new features and to other customers later.

| Part | Where it runs | What it does |
| --- | --- | --- |
| Accounting core | Everywhere | Today's ledgers, vouchers, GST, stock and report logic, unchanged. It talks to the database through one small adapter layer. |
| Database adapter | Everywhere | One interface with two drivers: Cloudflare's SQLite (Durable Objects) and better-sqlite3 on a PC. Both are SQLite and both answer instantly, so the core keeps its current code. |
| Company database | Cloudflare | One Durable Object per company: its own SQLite file, 30-day rewind, wakes only when that company is opened. |
| Account directory | Cloudflare | One small database listing customers (firms), their companies, users and roles, licence plan and limits, and nightly summary figures for the owner dashboard. |
| Web server | Cloudflare | Today's routes moved from Fastify to Hono, which runs on Cloudflare and in Node. Handles login, roles and sends each request to the right company. |
| Screens | Browser and phone | Today's React screens, served by Cloudflare. They install as an app on phones (PWA). Tally keys work in Chrome on the PC. |
| Nightly jobs | Cloudflare (Cron) | Encrypted backup of each company to Google Drive and to a private GitHub store, dashboard summaries, usage meter. |
| Stockwell Desktop | Office PC | The current Electron app, slimmed down: hourly copy of the books, Tally bridge (port 9000), read-only books if the internet drops, emergency restore. |

The current Stockwell code is in [github.com/debi910/stockwell](https://github.com/debi910/stockwell). Today it has about 6,100 lines of server code, about 5,400 lines of screens, and about 350 database statements, all synchronous. That last point is why Cloudflare's synchronous SQLite was chosen over databases like Turso, D1 or Postgres, which would need every statement rewritten.

## Phases

Each phase ends with something Debi can open and try, and nothing moves on until all tests pass. Each phase takes a few hours of building and testing. The pace is set mostly by Debi's checks and sign-ups.

1. **Shared core and database adapter (done 3 Dec).** Put every database call behind the adapter. Run all existing tests against both drivers: better-sqlite3 and a local Cloudflare simulator.
   - Done when: all 239+ tests pass on both, and the Windows app still works exactly as today.
2. **Web server on Cloudflare.** Move routes from Fastify to Hono. One company per Durable Object. Logins move to secure cookies with hashed passwords and lockout after wrong tries.
   - Done when: a test company runs on a private workers.dev address, and the screen tests pass in a browser against it.
3. **Desktop-only parts made web-friendly.** Exports and GST/e-Way Bill files download in the browser. Invoices print from the browser in A4 and thermal sizes. WhatsApp buttons use wa.me links. Settings drop folder choices.
   - Done when: a full billing day (sales, receipts, purchase, GSTR-1 file, WhatsApp bill) runs in Chrome.
4. **Accounts, roles and licensing groundwork.** Account directory with customer → companies → users. Owner two-step login. Plan and limits per customer, all set to unlimited for your firm. Owner can add or remove staff logins.
   - Done when: Owner and Billing roles are enforced on Cloudflare, and a second test customer cannot see the first one's data.
5. **Safety net and owner dashboard.** Nightly encrypted backups to Google Drive and GitHub, with a restore tested from each. Usage meter with a warning at 50% of the free limits. Phone dashboard: today's sales, cash and bank, receivables by age, MSME overdue, stock alerts. Stockwell Desktop pulls the hourly copy and opens it read-only.
   - Done when: a company is deleted on purpose in a test account and fully restored from each backup.
6. **Move the real books and go live.** Import each company from the current Stockwell files (or from Tally through Stockwell Desktop). Check every ledger balance and stock figure matches. Hand over the web address and logins.
   - Done when: balances match to the paisa on both sides, and the staff manual is updated.

## Data safety, testing and switchover

The firm keeps billing in the current Stockwell until the cloud version has matched it for 2 full weeks, so nothing is risked during the move.

**Four copies of the books at all times:**

- Cloudflare's own rewind to any moment in the last 30 days.
- Nightly encrypted copy to Google Drive.
- Nightly encrypted copy to a private GitHub store, so the backups sit with two separate companies.
- Hourly copy on the office PC through Stockwell Desktop.

The encryption key is held by the Owner only and printed once for safekeeping. Each backup is a normal Stockwell company file, so it opens in the Windows app too.

**Testing before go-live:**

- All existing tests run on both database drivers, plus new tests for logins, roles, customer separation and backups.
- A restore drill from each backup before go-live, then once a month (the app reminds the Owner).
- A load test of 4 users billing at once, and a check of free-limit use at 10 times the firm's volume.

**Parallel run (2 weeks):** staff enter each day's bills in both. Each evening a comparison report checks day book totals, party balances and stock. Switch only after a GSTR-1 file from the cloud version uploads cleanly on the GST portal.

**If the internet drops:** Stockwell Desktop opens the last hourly copy read-only for balances and stock. Billing waits for the line to return, as with Marg Cloud. Offline billing that syncs later can be added in a later version if the firm needs it.

## Ready for licensing later

The parts that are expensive to change later are built now. The parts only a paying product needs wait until you decide to sell.

| Item | When | Why |
| --- | --- | --- |
| Each customer's data fully separate (own databases, own users) | Now | Retrofitting separation later is the riskiest change there is. |
| Plans and limits per customer (companies, users, features) | Now | Your firm gets unlimited. A new customer gets a plan by changing one setting. |
| Feature switches per customer | Now | New features can go to one customer first, then everyone. |
| Version shown in the app, and safe database upgrades per company | Now | Every customer upgrades without losing data. |
| Self sign-up and free trial | Later | Only needed when strangers sign up. |
| Subscription payments by UPI and cards (e.g. Razorpay) | Later | Only needed when you charge. |
| Your own logo and name per customer on bills | Later | Customers' bills already carry their own firm details. |
| Cloudflare paid plan ($5 a month plus usage) | Later, at roughly 20 to 50 firms | The free daily limits are shared by all customers on one account. |
| Terms of service, privacy policy, data-protection duties | Later, before the first outside customer | Needed under India's data protection law once you hold other firms' data. |

Two things to keep in mind from today. Keep the GitHub repository private and the code under your ownership; the libraries it uses have permissive licences that allow selling. Market it under its own name and never as Tally, since Tally is a trademark.

## Costs, risks and decisions

Running cost for your firm is ₹0. The only optional spend is your own web address, about ₹800 to ₹1,000 a year.

| Risk | What we do about it |
| --- | --- |
| Cloudflare cuts its free plan | Paid plan is $5 a month. The same code also runs on a PC or an Indian server, restored from last night's backup. |
| Free daily limit hit on a busy day | Usage meter warns at 50%. Reports keep running totals so they read little. Nothing is ever charged on the free plan. |
| Internet down at the office | Read-only books on the office PC. A cheap mobile hotspot as a backup line is advised. |
| A wrong entry or bad import | Rewind that one company to any moment in 30 days, or restore last night's copy. |
| Stolen password | Owner two-step login, lockout after wrong tries, every change in the edit log. |
| Cloudflare sign-up asks for a card | Its docs don't say outright that it never asks. If it does, a debit card works and the free plan still charges nothing. |

**Decisions needed from you:**

- [ ] Create the Cloudflare account when phase 2 is ready, and share access with me in the way I'll describe then.
- [ ] Choose the web address: free (name.workers.dev) or your own domain.
- [ ] Pick the Google account that will hold the Drive backups.
- [ ] Confirm with your CA that keeping the books with a cloud provider is fine.
- [ ] Settle two open questions from v0.4.2: one shared login list across companies or separate ones, and what a Billing user may see (balances, Stock Journal).
