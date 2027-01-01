# Stockwell: complete handover

**Read this first.** This file is written so that any person or AI agent, starting from nothing, can understand
Stockwell: why it exists, what was decided and why, how it is built, how it is deployed and released, what is live,
and what is still unfinished. It was written on 1 January 2027 from the full working memory of the Claude project
that built Stockwell (Nov 2026 to Jan 2027), from the code on `main` (commit `6934fc1`, version 0.5.1) and from the
planning documents. Where this file and the code disagree, **the code wins**.

Supporting files:

- [`docs/handover/`](docs/handover/) holds copies of the planning documents, research and test reports that lived
  on claude.ai (plans, cloud design, Tally research, CA questions and so on), so nothing depends on claude.ai.
- [`README.md`](README.md) is the user-facing guide (install, GST filing, moving from Tally).
- [`DESIGN.md`](DESIGN.md) is the visual design system. Follow it for every new screen.

No secrets are in this file or anywhere in the repo. Section 11 lists every secret by **name**, what it is for,
where it is set, and how to replace it. **This repository is public**, so keep it that way: never commit
passwords, keys, tokens, or a firm's books. A few private details (account emails, the firm's own data, personal
notes) are deliberately left out of this public file; Debi keeps them in a private companion file,
`Stockwell-private-handover.md`, saved outside GitHub.

---

## Contents

1. [What Stockwell is, in one page](#1-what-stockwell-is-in-one-page)
2. [The people, the firm, and the standing rules](#2-the-people-the-firm-and-the-standing-rules)
3. [Timeline: how it got here](#3-timeline-how-it-got-here)
4. [Every decision, with the reason](#4-every-decision-with-the-reason)
5. [System architecture](#5-system-architecture)
6. [Code map, file by file](#6-code-map-file-by-file)
7. [Data model](#7-data-model)
8. [Key mechanisms explained](#8-key-mechanisms-explained)
9. [How the code is written (conventions)](#9-how-the-code-is-written-conventions)
10. [Testing](#10-testing)
11. [Secrets and accounts](#11-secrets-and-accounts)
12. [Deploying, releasing, recovering](#12-deploying-releasing-recovering)
13. [What is live right now](#13-what-is-live-right-now)
14. [Unfinished, unverified, open questions](#14-unfinished-unverified-open-questions)
15. [Ideas and plans not built](#15-ideas-and-plans-not-built)
16. [Gotchas learned the hard way](#16-gotchas-learned-the-hard-way)
17. [How to work with Debi](#17-how-to-work-with-debi)

---

## 1. What Stockwell is, in one page

Stockwell is a **TallyPrime-like accounting, billing, stock and GST app** for Indian FMCG distributors. It was built
for **Knopff**, a distributorship in **Bhubaneswar, Odisha** (GST state code 21) that distributes **Patanjali, Parag
Milk Foods and ITC Sunrise Masala**, to replace TallyPrime Gold.
It is **free, not for profit**, and must cost **₹0 to run**.

It comes in three forms, all from this one codebase:

| Form | What it is | Where the books live |
|---|---|---|
| **Stockwell Cloud** (main, recommended) | A web app on the firm's **own free Cloudflare account**. Opens with a login in any browser. | One SQLite Durable Object per company on Cloudflare; nightly encrypted backups to GitHub (and Google Drive if connected); hourly copy on the office PC. |
| **Stockwell for Windows** (full app, `Stockwell-Setup.exe`) | Electron app. Either the office PC for Stockwell Cloud (shows the cloud, keeps a copy, bills offline when the internet drops), or a stand-alone main PC + LAN PCs like Tally Gold. | Cloud, or a local SQLite file per company on the main PC. |
| **Stockwell Lite** (`Stockwell-Lite-Setup.exe`) | Same Windows app built as an edition: main PC + 1 more PC on the LAN, no cloud, basic offline Ask helper. | Local SQLite on the main PC. |

Around them:

- **The website / vendor console** at **https://stockwell.pages.dev**: public front page, "Register your business"
  wizard (puts a new Stockwell Cloud on a new firm's own Cloudflare account in under a minute), "Log in to your
  company" by company code, download pages `/windows` and `/lite`, and the password-protected **console** at
  `/console` where Debi (as the software vendor) sees every firm's copy: health, version, backups, usage, logins
  (never the books).
- **Knopff's live copy**: https://stockwell.social-knopff.workers.dev (company code `knopff`).

What makes it different from Tally: Tally's keys and screens (staff feel at home), WhatsApp bills and reminders,
UPI QR on bills, MSME late-payment alerts (both directions, Section 43B(h)), expiry and reorder alerts, emailed
payment reminders, salesman/beat reports, schemes ("buy 10 get 1 free"), batches with FEFO, GST files made free
(GSTR-1 JSON, e-Way Bill bulk JSON, GSTR-3B figures, GSTR-2B matching), Tally import/export, browser + phone
access, offline billing, an AI helper ("Ask Stockwell", Ctrl+K) on Cloudflare's free AI, role-based logins,
two-step login, and an edit log of every change.

---

## 2. The people, the firm, and the standing rules

- **Debi** (GitHub `debi910`) owns the project and the repo. Debi **oversees only**: Claude (the AI) wrote all the
  code, tests, docs and deploys. Debi does account sign-ups, payments, business decisions, CA questions, and
  presses buttons this environment cannot (publishing GitHub releases, merging PRs).
- **Knopff**: the first firm. An accounts **employee** there uses Tally daily and gave the v0.3 change requests.
  The firm's accounts staff upload GST manually today. Volume is a few dozen bills a day. The firm is below the
  e-Invoice turnover threshold, so **no e-Invoice** is needed.
- Debi calls their own management Cloudflare account "kliqzers" ("my account to manage everything"): it is the
  account that hosts the console and the website (workers.dev subdomain `stockwell-bbsr`).

### Standing rules (Debi's own words, firm rules for all future work)

1. **Industry-grade quality.** Treat Stockwell as production software for a real business, not a prototype. No
   random errors, crashes or bugs. Test everything thoroughly, including against real-world data shapes and
   independent checks (official specs, open-source tools, independent tester agents), not only your own samples.
2. **Simplicity for end users.** Setup and upkeep must be doable by a normal person with basic Tally/computer skills,
   with **no developer help** afterwards. No GitHub, tokens, terminals or keys for firms. Debi will not be on call.
3. **₹0 running cost.** Stay on Cloudflare's **free plan** (Debi declined the $5/month plan). Every feature must be
   **light on the server** and stay well under the free limits. Measure rows read/written and AI neurons per action
   before shipping.
4. **Works and looks like Tally**, with Stockwell's own logo, font and colours. Same voucher keys and terms.
   Emil Kowalski's **Sonner** for toasts and his animation style. No "vibe-coded" look (see DESIGN.md and §4.9).
5. **Each business gets its own fully independent copy** (own Cloudflare account, own books, own everything). Only
   the software is shared. Not a shared multi-tenant service.
6. **Cloud site opens on a login.** No desktop wording ("select company", "main PC") on the cloud site. A normal
   user logs in and does entries; an admin logs in and sees sales stats.
7. **Don't burden Debi.** Work at full pace, do all testing yourself, ask Debi only for what only Debi can do.
   Give estimates in real (AI) time, hours not weeks.
8. **Never commit the firm's real data** (the Tally data zip) or secrets.

---

## 3. Timeline: how it got here

| Date | What happened |
|---|---|
| 2 Nov 2026 | Research: TallyPrime features guide; deep scan of open-source Tally alternatives (ERPNext 94%, Odoo 65%, Frappe Books 44% ...; none imports Tally natively). Product plan written. Debi's answers: build alone for the firm, Windows desktop, ASAP, zero budget. Name chosen: **Stockwell**. Repo created. |
| 3 Nov | v0.2: Electron + Fastify + better-sqlite3 + React. All "must/should" Tally gaps built, ~50 bugs from 3 tester agents fixed. Office run with 4 staff agents on two PCs: books matched. |
| 5-7 Nov | Employee's requests → **v0.3**: opening stock date, ledger date + filters, salesperson on vouchers with reports, auto backup, LAN up to 4 PCs, main/client switch. **v0.4**: multi-company (Alt+F3), full Tally import (live port 9000 or XML folders), per-company export, back-dated opening stock. Real Tally data arrived as TallyPrime's binary data folder (7 companies, not readable directly). **v0.4.1**: independent Tally audit, all critical/high/medium fixed. |
| 16 Nov | **v0.4.2**: click-by-click tester round fixes. AI features research (not built). |
| 3 Dec | Cloud research; Debi rejected "chip-in" fixes (Oracle keep-alive, office PC + tunnel) and chose the **Cloudflare plan**: Workers + one SQLite Durable Object per company. Phase 1 (database adapter) done. |
| 4 Dec | Phases 2-5 built the same day (Hono instead of Fastify, cloud login, two-step, backups, office PC copy, phone page, usage meter). Debi declined paid plan → free-plan work (running totals etc.). **Cloud live** on Debi's account. Cloud opens on a login; Owner/Manager/Billing operator roles; Google Drive connect. |
| 5 Dec | Code review + Semgrep + tester agents; backup setup prompted at login; office PC links with an 8-digit code; **Ask Stockwell** (Workers AI). Windows app "Use Stockwell Cloud" mode with offline billing. Simulated-month test (PR 3). **Setup wizard** `/install`. Admin panel / onboarding / vendor console **plans** (Debi: "Not now"). |
| 15 Dec | Smaket.ai comparison. |
| 19 Dec | Knopff got **its own Cloudflare account**; copy moved there (relocate.ts). **Vendor console** built in Debi's account. |
| 22 Dec | **Email payment alerts** via the firm's Gmail app password. **Ask Stockwell business understanding** + setup guides. |
| 24 Dec | Marketing explainer video. **Front page** (register + company-code login), support's login management, forgot password. Multi-user click-by-click test round (28 bugs fixed). |
| 25 Dec | UI polish to "industry grade" (DESIGN.md). Offline bills share the cloud's bill series. Abuse/edge-case round (33 findings, PR 11). Final pre-launch round (56 findings, PR 12). |
| 28-29 Dec | Sample PDFs of every bill/report format; print redesign and fixes (PR 13). |
| 30 Dec | **Stockwell Lite** (PR 14), Lite released (`lite-v0.5.0`). Full Windows app on website (PR 15). |
| 1 Jan 2027 | Website moved to **stockwell.pages.dev** (PR 16). Final in-depth round with k6/ZAP/Nuclei/Semgrep, real Electron and Lite runs (PR 17). **PR 15 merged to main** (6934fc1). **app-v0.5.1** released. Everything live. This handover written. |

PR history: PRs 1-14 were stacked branches, all closed as contained in PR 15, which Debi merged to `main`. PR 16
(website address) and PR 17 (final fixes) were merged into PR 15's branch first. There are **no open PRs** other
than the one adding this file.

---

## 4. Every decision, with the reason

### 4.1 Product
- **Own accounting core in TypeScript**, not ERPNext/Odoo: those are server-heavy, can't run offline on a Windows
  PC, don't feel like Tally, and ERPNext is GPL. (Open-source scan scores are in docs/handover.)
- **Windows desktop first** (Nov), then **cloud** (Dec 3) because Debi wanted access from anywhere, still ₹0.
- The name is **Stockwell** (purely English; Debi wanted no Hinglish; Vitaran, LaalBahi rejected; Ledgerline and
  Billwise already exist).
- **GST the free way**: no free legal one-click GST filing exists (return APIs only through paid GSPs; portal bots
  are blocked by captcha/OTP and against the terms). So Stockwell makes files and staff upload them. A paid GSP could
  be added later: about ₹850/yr for returns, about ₹9K/yr for e-Way Bills (GSTZen ₹5/API call was one quote).
- **e-Way Bill limit ₹50,000** in Odisha (intra and inter-state; a setting, CA to confirm).
- **WhatsApp the free way**: click-to-chat opens WhatsApp Desktop with the message typed; the PDF is saved and the
  folder opened; staff drag and send. Fully automatic sending needs the paid WhatsApp Business API.
- **Email reminders** via the firm's **own Gmail with an app password** (Cloudflare Email Sending is not on Workers
  Free; Brevo etc. need sign-up and land in spam when sent "from" a Gmail; a domain costs money). Cap 400/day.

### 4.2 Cloud
- **Cloudflare Workers + one SQLite Durable Object per company**, chosen 3 Dec. Why: no credit card needed, ₹0, 30-day point-in-time recovery built in, synchronous SQL close to better-sqlite3 so
  ~350 statements ported with one adapter. Rejected: Oracle Always Free (card, idle reclaim, silent quota cuts,
  accounts closed without warning), Supabase (7-day pause, no backups), Neon (6 h PITR, sleeps), Firebase, Apps
  Script, Vercel (non-commercial), Turso (runner-up; async rewrite), office PC + Cloudflare Tunnel (PC must stay on).
  Hostinger VPS via UPI (₹599-999/mo) is the paid exit. Build kept portable so Oracle PAYG is "a restore away".
- **Free plan only** (4 Dec). Limits: 100k requests/day, 100k rows written/day, 5M rows read/day, 5 GB storage,
  10k AI neurons/day, reset 00:00 UTC; over a limit that kind of operation fails (no charge). Made to fit with
  running totals (§8.4), staged restores, polling every 20 s, etc.
- **Each firm's own copy** (4 Dec, firm). The front page's Register wizard puts a ready-built Stockwell on the
  firm's own Cloudflare account via API with one pasted token (no GitHub, no "Deploy" button, which would need a
  public repo + firm's GitHub and gives no updates).
- **One front page, own copy each** (24 Dec, Debi's choice on a card).
- **Knopff moved to its own Cloudflare account** (19 Dec); Debi's account keeps only the console + website.
- **Website at stockwell.pages.dev** (1 Jan, free). Own domain (~₹700-1,200/yr) not taken (₹0 rule).

### 4.3 Roles (Owner / Manager / Billing operator)
- **Owner**: everything. **Manager**: everything except managing Owners' and Managers' logins (stored as role
  `operator` + `users.manager=1` to keep an old CHECK constraint). **Billing operator**: all the day's work (bills,
  receipts, payments, notes, orders, masters, rates, cheques, GST files, party/stock reports) but **cannot delete,
  cancel, enter/alter vouchers older than 3 days** (`OPERATOR_BACK_DAYS` in `src/server/http/rules.ts`), see P&L,
  Balance Sheet, Trial Balance, edit log, dashboard or usage, or change company settings, users, imports, backups.
  Operators may alter masters except opening balances/stock. Rules are enforced **on the server**.
- **One login for the firm**: a password change or switch-off in one cloud company follows to every company of the
  firm where the person has that right (`afterUserChange` → `CompanyDO.followLogin`). Roles stay per company.
- Everyone can change their own password (Gateway "Change my password", M).
- Decisions made "easy to change" (1 Jan): operators **keep seeing purchase cost**; cash below zero is a **warning**,
  not a block; `books_from` defaults to **1 April** like Tally.

### 4.4 Offline billing on the office PC
- Offline bills **continue the normal series** (e.g. S/2026-27/106), chosen by Debi on 25 Dec ("one series,
  renumber on clash"). The PC polls `GET /api/copy/numbers` every minute while online; if the printed number was
  taken meanwhile, the cloud gives the next free number, receipts follow, the PC asks for a reprint, the edit log
  records `offline-renumbered`. Advice to staff: **bill offline on one office PC at a time.**
- Entries from the PC must carry the **maker's signature**: a per-login offline secret lives in the cloud
  (`offline_secrets`, never in copies/backups), wrapped with the person's password (`offline_wraps`, in copies); the
  PC unlocks it at offline login and signs (`src/server/offlineKey.ts`). Unsigned entries are kept as **optional
  vouchers** for an Owner/Manager to check. Entries older than 7 days (`OFFLINE_BACK_DAYS`) are kept optional.
- The PC copy is fetched only when the audit id changed, at most hourly (forced after push / "Back up now" / first of
  day). So the offline copy can be up to 1 hour stale.

### 4.5 Accounting decisions
- Money is **integer paise** everywhere (`src/core/money.ts`); totals never drift.
- GST slabs follow **GST 2.0 (22 Sept 2025)**: 5%, 18%, 40% for most goods (12% and 28% removed)
  (`src/core/gst.ts`).
- CGST+SGST or IGST from the party's state; **GSTIN-vs-state mismatch is refused** (state filled from GSTIN).
- Bills round to the rupee; batches picked **FEFO**; scheme free quantity auto-filled.
- **Stock is checked on every date after any change** (`stockLows`/`assertStockKept` in books.ts): no negative stock
  sneaks in by back-dating.
- Bank reconciliation date allowed in a locked period (as Tally). Owner/Manager may bill at another valid GST rate,
  operators not. Unbalanced Stock Journal: Owner/Manager only. Returns without a bill allowed; against a bill capped.
- Sales Overview shows sales **net of credit notes** (returns shown separately).
- Moving a year of books into the cloud takes about **10 nights** on the free plan (staged). Alternative offered:
  start the cloud from opening balances.
- Not built on purpose (for now): unit decimals, cost centres, GST cess, TDS auto-calc, payroll screens.

### 4.6 Backups
- Nightly 20:30 UTC (02:00 IST) encrypted `.swbk` to **GitHub** (draft release "Stockwell backups" in the private
  repo `debi910/stockwell-backups`) and **Google Drive** (if connected). 30 days + the 1st of each month kept.
  Fetch-back check after each upload.
- Office PC keeps an hourly copy; the copy is test-restored in memory on the PC (`restoreTested`), so the cloud
  doesn't spend writes on restore drills.
- Google Drive for firms registered from the front page is **not** available yet (needs one OAuth app + a sign-in
  relay on Debi's domain). Those firms rely on the office PC copy + "Download the books".
- Backup setup is prompted at Owner login until Drive is connected and the office PC's first copy arrived
  (Owner can hand this to a Manager; "Remind me tomorrow").

### 4.7 Ask Stockwell (AI helper)
- Read-only. The model **only routes** the question to JSON; all figures come from the books through the asker's
  own login. "What this means" text from the AI is kept **only if every number in it is in the books' facts**.
- Cloudflare Workers AI (free 10k neurons/day), about 20 neurons a question. Models tried in order:
  qwen3-30b-a3b-fp8, gemma-4-26b-a4b-it, llama-3.1-8b (working one remembered as "list::model").
- Cap `ASK_DAILY_LIMIT` (default 150/day per firm). A Billing operator may use at most half; the last quarter is kept
  for Owner/Managers. Chat is kept only in the browser's sessionStorage.
- 14 written setup guides (`askGuides.ts`); AI only picks a guide id, keyword match works without AI.
- Lite has a basic offline version (`src/server/askLite.ts`, keyword reading).
- Debi's idea for later: the bot doing actions with review/approve + rollback. Not built.

### 4.8 Support and accounts
- Vendor console signs commands with an **Ed25519** key (public at `/api/console-key`); the firm's copy checks them
  (`src/cloud/vendor.ts`). Support can list people, switch logins off/on, sign out, set a new password, pause/restart
  a firm. Each action is written in the firm's edit log. The Owner can switch support's access off.
- Forgot password: emailed 6-digit code if the login has an email and the firm's Gmail is connected; otherwise the
  request is listed for the Owner and the console.
- Two-step login (TOTP, RFC 6238) with 8 recovery codes.

### 4.9 Look and feel
- Tally's structure (Gateway in the middle, keys down the right, amber highlighted line, Enter moves, Esc back).
- Navy `#1d3557`, amber `#f2b33d` only for selection/CTA, Inter with cv05/cv08, tabular numbers, radius 10/6/4,
  hairline borders. No Tailwind, no framer-motion, no component libraries (weight + free plan).
- **Debi's taste (firm):** rounded highlighter pills look "vibe coded". Use square-cornered quiet labels (`.tag`),
  dot + text for states (`.status`), plain brand-colour links (`.link`), callout boxes (`.callout`), metrics split by
  hairlines. Not wanted: gradient text, glow blobs, bobbing, 3D tilt, animated money amounts.
- Toasts (Sonner) are at the top centre, just under the title strip (`src/ui/App.tsx`), as DESIGN.md says. (On 25 Dec
  they were moved off the bill totals; a memory note said "bottom left", but the code is top-centre with a 38 px offset.)

---

## 5. System architecture

```
                         ┌─────────────────────────────── Debi's Cloudflare account ("kliqzers", subdomain stockwell-bbsr)
                         │  Pages project "stockwell"  →  https://stockwell.pages.dev   (pages/public/_worker.js: forwards all)
                         │        │ service binding CONSOLE
                         │        ▼
                         │  Worker "stockwell-console" (src/console/worker.ts, DO ConsoleStore)
                         │   front page, /register wizard, /windows, /lite, /console, /api/find, /api/report, cron */15
                         └───────┬──────────────────────────────────────────────────────────
                  hourly report  │ ▲  signed support commands (Ed25519), health pings every 15 min
                                 ▼ │
  ┌──────────────────────────── a firm's own Cloudflare account (Knopff: subdomain social-knopff)
  │  Worker "stockwell" (src/cloud/worker.ts)  https://stockwell.<code>.workers.dev
  │    static UI (dist/ui) + /api/* →  DO "Directory" (customers, companies, settings, mail, support...)
  │                                  →  DO "CompanyBooks" per company (company-<6 digits>): SQLite books,
  │                                      same routes as the PC (src/server/http), alarms for staged jobs/email
  │    AI binding (Workers AI) for Ask;  crons 20:30 UTC (backups) and :05 hourly (report, 02:05 UTC emails)
  │    outbound: GitHub API (backups), Google Drive API, Gmail SMTP 465 (cloudflare:sockets)
  └───────┬────────────────────────────────────────────────────────
          │ HTTPS: copy pull (/api/copy/*), offline push, number polling
          ▼
  Office PC: Stockwell for Windows (electron/main.ts) in "cloud" mode
    online: window shows the cloud site; offline: opens local copy (SQLite via better-sqlite3), outbox → cloud

  Without cloud: Windows app "main PC" runs Hono on port 7400 (src/server/app.ts), other PCs connect by LAN IP.
```

### 5.1 The one idea that makes it all work
The **accounting core** (`src/server/books.ts`, `reports.ts`, `gstExport.ts`, `tally*.ts`, `totals.ts`, `users.ts`,
`schema.ts`) talks to SQLite only through the **`SqlDb` interface** (`src/server/sql/types.ts`), which is the part of
better-sqlite3 the core uses. Two drivers:

- `sql/node.ts`: better-sqlite3 (Windows app, tests).
- `sql/durable.ts`: a Durable Object's `ctx.storage.sql` (Cloudflare). `sql/params.ts` converts better-sqlite3's
  named/`?` params to the positional-only binds DOs accept. `sql/emulator.ts` fakes DO storage on better-sqlite3 so
  every API test also runs "as Cloudflare" (`npm run test:durable`).

Both are synchronous SQLite, so the **same statements** run on PC and cloud.

The **HTTP routes** are also written once (`src/server/http/router.ts`, `bookRoutes.ts`, `rules.ts`) with **Hono**,
and served by Node on the PC (`src/server/app.ts`, `@hono/node-server`) and by the CompanyBooks Durable Object in the
cloud (`src/cloud/company.ts`). PC-only routes (Tally live import, folders) answer 400 in the cloud.

The **UI** (`src/ui`, React 19 + Vite, Sonner) is one bundle served to Electron, LAN browsers and the cloud. It talks
to `/api/*` via `src/ui/api.ts`. On PC the company is chosen by header `x-stockwell-company`; in the cloud by cookie
`stockwell_login_<companyId>`.

### 5.2 Stack and versions
Node 22, TypeScript, React 19, Vite, Hono 4, better-sqlite3 13, Electron 45, electron-builder 26 (NSIS, unsigned),
Wrangler/Miniflare 4, Vitest, Playwright, fast-check, axe-core, fast-xml-parser, qrcode, @noble/hashes, Inter font
(self-hosted). Cloudflare compatibility date 2026-07-01 with `nodejs_compat`.

### 5.3 Cloud request flow
1. Browser opens `https://stockwell.<code>.workers.dev` → static login page (assets, SPA fallback).
2. `POST /api/cloud/login` (worker.ts) tries the name+password in **every company of customer `main`**, sets one
   HttpOnly Secure SameSite=Strict cookie per company where it's right (`stockwell_login_<id>`). Sessions are stored
   as sha256 of the token in each company's `sessions` table. Failed tries per company in `login_failures`.
3. Every `/api/...` request with `x-stockwell-company` or the path company is forwarded to that company's DO, which
   runs the shared Hono router with rules (`operatorBlocked`) and an **Origin check on non-GET**.
4. UI polls `GET /api/changes` every 20 s in the cloud (4 s on PC) and reloads the open screen when books changed
   (`stockwell:changed` event, hook `useBooksVersion`).

### 5.4 Licensing groundwork (built, dormant)
Directory `customers` have `plan/status/max_companies/max_users/valid_until`; own firm = customer `main`,
unlimited. Ended plan = read-only (`licence-ended`), paused = blocked (`licence-paused`); cached 60 s. Service
controls at `/api/admin/customers` (Bearer SETUP_KEY). Debi may license Stockwell to other firms later (not the
current objective; ideas: free; free core + offline-checked licence key; paid setup help).

---

## 6. Code map, file by file

Line counts as of 0.5.1. Every source file starts with a comment that says what it is; read those first.

### `src/core` (pure maths, no I/O, runs everywhere)
| File | Purpose |
|---|---|
| `money.ts` | Paise integers, rupee formatting (Indian grouping), rounding. |
| `gst.ts` | GST 2.0 slabs, tax split CGST/SGST/IGST, state codes, GSTIN checks. |
| `dates.ts` | ISO dates stored, shown DD-MM-YYYY / 2-Nov-26; financial year; `todayISO()` always **IST**. |
| `groups.ts` | The 28 standard Tally groups (15 primary + 13 sub) and their nature. |
| `tallySplit.ts` | Cuts a big Tally XML into parts the cloud can take per request. |
| `downloads.ts` | `APP_VERSION` and installer download URLs (checked by tests/core/downloads.test.ts). |

### `src/server` (accounting core + PC server)
| File | Lines | Purpose |
|---|---|---|
| `books.ts` | 2246 | **The heart**: masters, vouchers (all types), posting, stock, batches, schemes, bill-wise, validation, edit log (`auditLog`), `rev` stale-save checks, current-user context (AsyncLocalStorage). `Books` class, `BooksError`. |
| `schema.ts` | 432 | Tables, upgrades for older files, starting chart of accounts. `setupBooks` skips when `meta.setup_stamp` matches the build. |
| `reports.ts` | 579 | Trial Balance, P&L, Balance Sheet, ledger, stock summary, outstandings/ageing, registers, sales-by, alerts, BRS, PDC, TDS, scheme claims... |
| `totals.ts` | 398 | **Running totals** kept by triggers (ledger month/day/all, stock month/all, vouchers per day, open bills, voucher series) so reports read few rows. Excluded from backups, rebuilt after restore. `totalsDiffer` checks them in tests. |
| `gstExport.ts` | 508 | GSTR-1 JSON (sections, cancelled, Table 13), GSTR-3B figures, e-Way Bill bulk JSON, GSTR-2B matching. |
| `invoice.ts` | 335 | What a printed voucher is called and shows (tax invoice, bill of supply, cash sale, terms, POS, UPI QR). |
| `rollPdf.ts` | 33 | 80/58 mm roll PDFs measured via CDP. |
| `tally.ts` | 518 | Live TallyPrime XML server (port 9000): masters. |
| `tallyVouchers.ts` | 475 | Vouchers from Tally's Day Book export, exactly as in Tally. |
| `tallyImport.ts` | 193 | Whole company from Tally: masters, openings, vouchers, in jobs. |
| `tallyExport.ts` | 196 | Company as Tally XML (Alt+E / Import Data layout). |
| `tallyFolder.ts` | 20 | PC only: writes Tally XML into a folder per company. |
| `users.ts` | 328 | Logins, roles, scrypt passwords, sessions, lockouts, `afterUserChange`. |
| `totp.ts` | 69 | Two-step codes (RFC 6238 vectors tested). |
| `snapshot.ts` | 409 | `.swbk` portable books file: gzip + optional AES-256-GCM (HKDF of BACKUP_KEY), SHA-256 check, staged restore plan/pieces. |
| `companies.ts` | 260 | PC multi-company: `<userData>/Companies/100000/stockwell.db`. |
| `cloudCopy.ts` | 285 | Office PC's hourly copy from the cloud (`swc_` keys, link by 8-digit code, `cloud-copy.json`). |
| `offline.ts` | 577 | Offline work on the office PC: outbox, signing, number polling, renumber handling. |
| `offlineKey.ts` | 89 | Maker's signature for offline entries. |
| `askLite.ts` | 271 | Basic Ask for Lite. |
| `mail/{smtp,mime,alerts,run}.ts` | | Host-independent SMTP client, MIME builder, who gets reminded, the morning run. |
| `http/router.ts` | 286 | Shared Hono router, sessions/cookies, security headers, login, site/host abstraction. |
| `http/bookRoutes.ts` | 438 | Every route on one company's books. |
| `http/rules.ts` | 140 | What a Billing operator may not do (server-side). |
| `sql/*` | | The SqlDb interface and drivers (§5.1). |
| `app.ts` | 465 | PC server (`PcServer`: inject/listen/close), backups to folder, `VERSION`, Lite edition (`pcLimit`). |
| `db.ts`, `dev.ts` | | Open a books file; dev server on :7400. |

### `src/cloud` (Cloudflare only)
| File | Lines | Purpose |
|---|---|---|
| `worker.ts` | 446 | Front door: static UI, `/api/setup`, `/api/cloud/login|logout|hello|forgot`, `/api/admin/*`, `/api/health`, drive callback, install, relocate, vendor, crons (`scheduled`). |
| `company.ts` | 1288 | `CompanyBooks` DO: shared routes + cloud-only (copy, offline push, backups, staged move, email, bill links, usage). `CLOUD_VERSION`. |
| `directory.ts` | 507 | `Directory` DO: customers, companies, settings (mail, support, password_help, moved_to, Drive token), copy keys, usage. `MAIN_CUSTOMER`. |
| `backup.ts` | 256 | Nightly backups to GitHub + Drive, retention, fetch-back check. |
| `drive.ts` | 57 | Google Drive OAuth connect (drive.file scope). |
| `ask.ts` / `askInsight.ts` / `askGuides.ts` | 808/585/254 | Ask Stockwell router, business insights, written guides. |
| `mail.ts` | 33 | TLS socket to Gmail (465) via `cloudflare:sockets`. |
| `install.ts` | 249 | Setup wizard steps (check/start/upload/finish/ready) that deploy Stockwell to a new account via Cloudflare API. |
| `relocate.ts` | 113 | Move a whole copy to another account (needs `RELOCATE_KEY`; 404 without). |
| `report.ts` | 72 | Hourly report to the console (version, backups, usage, people; never books). |
| `vendor.ts` | 123 | Checks and runs signed support commands. |
| `account.ts` | 86 | Forgot password. |
| `env.ts` | 50 | Every binding/variable the Worker gets (read it). |

### `src/console` (vendor console + website)
`worker.ts` (484: ConsoleStore DO, copies, events, register, find, report intake, signing key, cron health),
`address.ts` (302 from old workers.dev to pages.dev for page views), `public/` (index/site front page with animated
hero, register, console, windows, lite pages; plain CSS/JS, no libraries; everything reported is written with
`textContent`).

### `src/ui` (React)
`App.tsx` (shell, company pick/login, key handling), `nav.tsx` (screen stack, unsaved-work guard), `api.ts`,
`Phone.tsx` (Owner's phone page `/m`), `screens/` (Gateway, Voucher 1190 lines, StockVoucher, Masters, Reports,
More, Settings 1085 lines, Companies, Dashboard, BackupSetup, EmailAlerts, GoTo, index), `components/` (Ask,
Combo (party/item picker: Enter picks highlighted, typo+Enter never creates, Alt+C creates, any word order), Dialog,
ErrorBoundary, Field, Menu, Offline, Skeleton), `styles.css` (tokens at top), `public/` (`_headers` CSP,
`install.html`).

### `electron`
`main.ts` (486: three modes cloud/main/second, offline switching after 2 failed pings 20 s apart, copy every 10 min +
on reconnect, PDF saving, WhatsApp, daily backup, auto-update from GitHub releases, single instance), `setup.html`
+ `preload-setup.ts` (first-run choice), `preload.ts` (safe desktop functions).

### `scripts`, `pages`, `.github/workflows`
`build-electron.mjs`, `build-install.mjs` (wizard's package into `dist/ui/_install`), `build-console.mjs`
(`dist/console`), `dist-lite.mjs`. `pages/` = the Pages project. Workflows: `ci.yml` (tests on Linux: typecheck,
npm test, test:durable, e2e, test:cloud; then Windows installer and Lite installer artifacts), `app-release.yml`
(tag `app-v*`), `lite-release.yml` (tag `lite-v*`).

---

## 7. Data model

Per company (SQLite, same on PC and cloud; see `src/server/schema.ts`):
`company` (one row: name, GSTIN, UPI, bill_paper, lock_upto, books_from, backup settings, e-Way limit...), `meta`,
`groups`, `ledgers` (GSTIN, state, credit days, beat, salesman, MSME flags, email up to 3, `created_on`,
opening), `opening_bills`, `units`, `stock_groups`, `items` (HSN, GST rate, MRP, schemes, batch/expiry, `opening_date`),
`item_gst_rates` (dated rate changes), `price_list`, `godowns`, `salesmen`, `batches`, `vouchers` (type, number,
date, party, salesman, `rev`, optional, cancelled, bank date, EWB no...), `entries` (ledger lines), `inventory`
(item lines, with `date` column and (item_id,date) index), `tax_lines`, `voucher_charges`, `bills` (bill-wise refs),
`reminders`, `audit` (edit log), `users` (role, manager, totp_*, email, last_login_at), `sessions`,
`login_failures`, `bill_links` (WhatsApp links, 90 days), `email_log` (90 days), `backup_runs`, `usage`,
`copy_keys` (office PCs, with letter `mark`), offline tables (`offline_secrets` cloud-only, `offline_wraps`).
Running-total tables (from `totals.ts`): `ledger_month`, `ledger_day`, `ledger_all`, `stock_month`, `stock_all`,
`voucher_day`, `voucher_series`, `bill_open`, `totals_state`.

Directory DO: `customers`, `companies`, `settings`, `copy_keys`, usage. Console DO: `copies`, `events`, `state`
(signing key).

Companies have 6-digit ids (100000, 100001 ...) like Tally. Cloud DO name `company-<id>`.

---

## 8. Key mechanisms explained

### 8.1 Voucher save
UI posts the voucher → `Books` validates (balance, GST split from state, stock after every later date, credit,
operator date window, lock date, `rev` to refuse stale saves) → writes vouchers/entries/inventory/tax_lines in one
transaction → triggers update running totals → audit row. A second Ctrl+A while saving is ignored.

### 8.2 Multi-PC on LAN (no cloud)
Main PC runs Hono on port 7400 (Windows Firewall "Private networks"); others type the IP. Live refresh by polling
`/api/changes`. Lite limits to main + 1 PC (`pcLimit`, 2-minute idle frees a place).

### 8.3 Office PC with the cloud
Link by 8-digit one-use code (15 min) or Owner name+password; the PC gets its own `swc_` key. Online: window shows
the cloud; copy refreshed every 10 min (and on reconnect). Offline (2 failed pings 20 s apart): opens the local copy;
new vouchers, parties and items allowed, other changes refused; outbox sent via
`POST /api/copy/companies/:id/offline` as the maker, signed. PC sends header `x-stockwell-pc: 2`. After a restart the
PC refuses offline writes until re-login.

### 8.4 Fitting the free plan
Index entries count as rows written (insert into a table with 2 indexes = 3 writes); `DELETE` of a whole table counts
per row, `DROP TABLE` counts 0. Measured at firm volume for a year: bill save 4.9k reads / 77 writes; trial balance 9k
reads; balance sheet 11k; stock summary 1.6k; dashboard 23k; GSTR-1 month 35k; nightly snapshot 133k reads. A full
restore of a year ≈ 400k writes, so it's **staged**: over `MOVE_INLINE_ROWS` (8k) it goes in pieces by DO alarm,
60k writes/day, 6k per run, then totals month by month; the Companies screen shows % and nights left, with Stop.
Set `MOVE_DAY_WRITES` (e.g. 5000000) on a paid month to do it in a day. Bench: `npx tsx tests/bench/run.ts`
(`TRACE=op,...` lists heaviest statements).

### 8.5 Backups
`takeSnapshot` → `packSnapshot` (gzip, AES-256-GCM via HKDF of `BACKUP_KEY`; a backup key is auto-made if none) →
GitHub release asset + Drive resumable upload → fetch back and compare. Restore: `/api/companies/from-backup` brings
a `.swbk` in as a new company (PC or cloud); refuses unbalanced vouchers.

### 8.6 Email alerts
Hourly cron at 02:05 UTC (07:35 IST) sends reminders in batches of 20; the company DO alarm (shared with the move job
via `bookAlarm`) sends the rest a minute apart, then the firm summary once a day (`meta.email_summary_day`). Rules:
Sundry Debtors with email, owing ≥ ₹100, a bill overdue or due within 3 days, not emailed in 7 days. Setup: Alerts &
Reminders → Set up email alerts → 3 steps (Google 2-Step, app password, paste 16 letters; Stockwell sends a test).
Only 5 crons per free account, hence no new cron.

### 8.7 Register wizard (new firm)
Firm makes a free Cloudflare account, creates a token from the "Edit Cloudflare Workers" template, pastes it; the
console runs `install.ts` steps: uploads the pre-built Worker + assets, sets secrets (SETUP_KEY via `#setup=`
fragment), joins it to the console (CONSOLE_URL + CONSOLE_KEY), shows the company code (= workers.dev subdomain). If
closed early, "Get a new setup key" (rekey). Trial on a real account under a throwaway name worked in 7 s
(`tests/live/install-trial.ts`).

### 8.8 Tally import
TallyPrime's data folder (`.1800`/`.TSF`) is proprietary binary and **cannot be parsed**. Import goes through
TallyPrime's XML server (F1 → Settings → Connectivity → "Both", port 9000, company open) or XML files from Alt+E. Big
XML is split (`tallySplit.ts`). State taken from GSTIN. Emails from the Tally EMAIL tag. TallyPrime Educational mode
works without a licence but only on the 1st, 2nd and last day of a month.

---

## 9. How the code is written (conventions)

- **Plain words everywhere**: comments, messages and UI text are plain English a shop clerk understands
  ("Only an Owner or Manager can delete."), no jargon. Each file opens with a comment saying what it is and why.
- **Server enforces rules**, the UI only reflects them. Routes matched on the router's decoded pattern.
- **Money in paise**, dates as ISO strings, IST for "today".
- **Same core on PC and cloud**: core files must not import `node:fs`/`path` (file writing lives in `tallyFolder.ts`,
  `app.ts`, electron). `books.ts` uses `node:async_hooks` (fine with `nodejs_compat`).
- **Keyboard first**: one key handler per screen depth (`useScreenKeys`); extra keys go in `useKeyBar` (a second
  `useScreenKeys` replaces `useRows`' handler). The key bar updates one render after a selection change (tests wait
  ~150 ms). Menu items hidden for a role still answer their key with a reason.
- **Every save is idempotent-ish**: `rev` columns refuse stale saves; settings send only changed fields with `_before`.
- **Security**: HttpOnly Secure SameSite=Strict cookies, Origin check on non-GET, CSP in `src/ui/public/_headers`,
  scrypt passwords, sha256 session tokens, lockouts, no HTML injection (`textContent`), signed support commands.
- **No heavy libraries** (weight and free plan).
- **Tests come with every change**, often as independent "agent" tests that encode a tester's findings.
- Versions are bumped in several places at once (§12.3).

---

## 10. Testing

| Command | What it runs |
|---|---|
| `npm run typecheck` | tsc for PC + cloud configs. |
| `npm test` | Vitest: `tests/core`, `tests/api`, `tests/qa/fmcg`, `tests/qa/pharma`, `tests/cloudflare` (parity inside workerd via Miniflare), `tests/agents`, `tests/sim` (simulated month of an Odisha FMCG distributor, reconciled daily against an independent model `tests/sim/world.ts`). |
| `npm run test:durable` | The same API tests on the Durable Object driver (emulator). |
| `npm run test:e2e` | Playwright screen tests (keyboard-driven billing day, office two-PC, print 16 kinds × 4 papers via pdftotext, accessibility with axe). Needs `poppler-utils`. |
| `npm run test:cloud` | Screens + cloud API against `wrangler dev` (no Cloudflare account needed). |
| `tests/live/*.ts` | Against a deployed copy: `probe.ts` (CPU ladder; needs STOCKWELL_URL, STOCKWELL_SETUP_KEY, STOCKWELL_OWNER), `flow.ts` (business day + backup/restore drill), `install-trial.ts`. |
| `tests/bench/` | Rows read/written per action. |

Notes: `tests/agents/final/books` uses **beancount** to recompute a year independently; set `BEANCOUNT_PYTHON` to a
venv with `beancount==3.2.3 beanquery==0.2.0` (CI does). Fixtures: `tests/fixtures/odisha-fmcg` (synthetic: 102
parties, 36 items, 655 orders). Fakes: `tests/fakes` (GitHub, Drive, SMTP, AI). Electron can run in a Linux container
with `xvfb-run` + Playwright `_electron`, `--no-sandbox`, a separate HOME per fake PC; two Electron instances can't
both start on one machine (single-instance), use Chromium for the second PC. Known flaky: **CI on `main` (6934fc1) is red** on a few
timing-sensitive screen tests that wait 8 s for a picker's highlighted line: `masters.test.ts` "Alt+C on the Party
field ...", `billing-day.test.ts` (freight line; Ctrl+N/F11), and once `mishaps.test.ts` "reply is lost". They pass
locally and on re-runs; the real fix (wait for the picker's data instead of a fixed 8 s, or a longer CI timeout) is
still to do. masters.test Alt+C can time
out on CI under load; date-sensitive tests once broke on the 1st of a month (fixed). Don't edit sources while
`test:cloud` runs.

Test rounds done (summary reports in `docs/handover/`; the detailed tester reports, including the security and abuse
findings, are kept privately by Debi, not in this public repo): v0.2 three business-type testers; Nov 7 Tally
audit; Nov 16 click-by-click; Dec 5 code review + Semgrep + month sim + onboarding tester; Dec 24 multi-user (4
agents); Dec 25 abuse (33 findings) and final (56 findings, beancount, GSTN GSTR-1 spec V3.2.4, fast-check, axe,
Lighthouse); Jan 1 final round (k6, OWASP ZAP, Nuclei, Semgrep, real Electron + Lite).

---

## 11. Secrets and accounts

**No values are recorded anywhere.** If one is lost, replace it as described. Secrets on Workers are set with
`npx wrangler secret put <NAME>` (add `-c wrangler.console.jsonc` for the console), with `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` in the shell for the right account.

### On each firm's Worker `stockwell` (Knopff's account)
| Name | For | If lost |
|---|---|---|
| `SETUP_KEY` | Making the first company; admin routes (`/api/admin/*`, Bearer), e.g. `POST /api/admin/password {company,name}` gives a forgotten login a new password. | Put a new value with `wrangler secret put SETUP_KEY`. Nothing else breaks. |
| `BACKUP_KEY` | Encrypts the `.swbk` backups. | **Old backups become unreadable.** Keep it safe. A new one can be set; take a fresh backup right after. (If unset, a key is auto-made and kept in the Directory.) |
| `GITHUB_BACKUP_TOKEN`, `GITHUB_BACKUP_REPO` (=`debi910/stockwell-backups`) | Nightly backups as release assets. Fine-grained token, Contents read/write on that repo. | Make a new fine-grained token on GitHub and put it. Tokens expire: watch the console's backup status. |
| `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET` | Google Drive backup (optional; OAuth client in Google Cloud, redirect `https://<copy>/api/drive/callback`, app **In production** or tokens die in 7 days). | Not set on Knopff as of Jan 1 (no Drive link existed). |
| `CONSOLE_URL`, `CONSOLE_KEY` | Hourly report to the console. Knopff's CONSOLE_URL still points at the old console workers.dev address (works). | Console → copy → "New key", then put it. |
| `RELOCATE_KEY` | Only during a move between accounts. | Removed after the Dec 19 move. |
| `EMAIL_ALERTS` (var/flag in askGuides) and the Gmail app password | The Gmail account is stored in the Directory setting `mail`, never returned by the API. | Firm re-does Alerts → Set up email alerts. |

### On Debi's console Worker `stockwell-console`
| Name | For |
|---|---|
| `CONSOLE_PASSWORD` | Login to `/console`. Replace with `npx wrangler secret put CONSOLE_PASSWORD -c wrangler.console.jsonc`. |
| Ed25519 signing key | Kept inside the ConsoleStore DO state `signing`, not a secret you set. |
| `PUBLIC_URL` (var) | `https://stockwell.pages.dev`. |

### Credentials that lived only in the Claude environment (will disappear with it)
The Claude cloud environment "stockwell backups" had these **environment variables** (values were made by Debi on
Cloudflare/GitHub; Debi can make new ones any time):

- `Cloudflare_AccountID`, `Cloudflare_token`: Debi's account (console + website). An **account** token (verify at
  `/accounts/<id>/tokens/verify`). No Workers AI permission.
- `KNOPFF_CF_ACCOUNT_ID`, `KNOPFF_CF_TOKEN`: Knopff's account. A **user** token (verify at `/user/tokens/verify`).
- `GitHub_token`: for the backups repo.

To deploy without Claude: make an API token in the Cloudflare dashboard (My Profile → API Tokens → template **"Edit
Cloudflare Workers"**; add Pages edit for the website), then in a terminal:
`export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...`.

Passwords for app logins and the console password were given to Debi in
chat threads once; they are not stored anywhere. Any app login can be reset with `POST /api/admin/password` using
SETUP_KEY, or by the Owner in Users and passwords, or by support from the console.

### Accounts
- GitHub `debi910`: repos `stockwell` (**public**, code) and `stockwell-backups` (private, nightly backups).
- Cloudflare (Debi, "kliqzers"): workers.dev subdomain `stockwell-bbsr`; Worker `stockwell-console`; Pages project
  `stockwell`.
- Cloudflare (Knopff): subdomain `social-knopff` (changeable only in the dashboard); Worker `stockwell`.
- Google: optional OAuth client for Drive (not set up yet for Knopff).
- No scheduled jobs exist in the Claude project. All schedules are Cloudflare crons (in the wrangler files) and
  GitHub Actions; they keep running without Claude.

---

## 12. Deploying, releasing, recovering

### 12.1 Local development
```bash
npm install
npm run dev:server   # API on :7400, dev books in .data/
npm run dev:ui       # screens on :5173
npm run cloud:dev    # Stockwell Cloud locally via wrangler dev
```
Dev gotcha: after `electron-builder install-app-deps`, delete `node_modules/better-sqlite3/build/Release/.forge-meta`
and `npm rebuild better-sqlite3`.

### 12.2 Deploying the cloud
- **A firm's copy** (Knopff): with Knopff's token/account id in the shell, `npm run cloud:deploy` (builds UI +
  install package, `wrangler deploy`). **Before updating**: let the office PC send everything waiting (status 0
  waiting), update the office PC's Windows app together with the cloud, and each offline biller logs in online once.
- **Console + website** (Debi's account): `npm run console:deploy`, and `npm run site:deploy` for the Pages
  forwarder (rarely needed).
- After a deploy, workers.dev can serve old static files for about a minute; recheck before calling it broken.
- Rollback: `npx wrangler rollback <version-id>` (or Cloudflare dashboard → Worker → Deployments). Version ids are in §13.
- New firms deploy themselves via the website's Register wizard (which carries the install package built at the last
  `console:deploy`, so **redeploy the console after changing firm code**, or new firms get the old version).
- There is **no remote update** of other firms' copies yet: each copy is updated by deploying to its account.

### 12.3 Releasing the Windows apps
1. Bump the version together in: `package.json` `version`, `VERSION` in `src/server/app.ts`, `CLOUD_VERSION` in
   `src/cloud/company.ts`, `APP_VERSION` in `src/core/downloads.ts`, and the links in
   `src/console/public/windows.html` (Lite: `src/console/public/lite.html`). `tests/core/downloads.test.ts` checks
   them.
2. Merge to `main` (CI green means the Windows build works: `windows-installer` runs the same checks).
3. On GitHub: Releases → new → tag `app-v<version>` (or `lite-v<version>`), target `main`, Publish. The workflow builds
   on Windows and attaches `Stockwell-Setup.exe` / `Stockwell-Lite-Setup.exe`.
4. A failed release tag can't be redone without deleting release + tag; bump the version instead.
5. Installed apps auto-update from GitHub releases (`debi910/stockwell`). The installer is **unsigned**: SmartScreen
   "More info → Run anyway".
6. Redeploy the console so `/windows` points to the new version.
(The empty `app-v0.5.0` release can be deleted.)

### 12.4 Recovering
- **Lost a login**: Owner resets in Users and passwords; support from the console; or `POST /api/admin/password`
  with SETUP_KEY.
- **Damaged company / lost Cloudflare account**: make a new account, deploy (Register wizard or `cloud:deploy`), then
  bring a `.swbk` in (Companies → from backup). Backups are in `debi910/stockwell-backups` (draft release "Stockwell
  backups"), on Drive if connected, on the office PC copy, or "Download the books". Need `BACKUP_KEY` to open
  encrypted ones. Large books restore over nights unless `MOVE_DAY_WRITES` is set on a paid month.
- **Mistake in the last 30 days**: Durable Objects have 30-day point-in-time recovery, but Stockwell has **no button**
  for it (must be done with Cloudflare's API / a small script).
- **Move to another account**: `src/cloud/relocate.ts` (set `RELOCATE_KEY` on both; state/secrets/freeze/export/
  import/check; undo = freeze `{to:null}`; remove the key afterwards).
- **Cloudflare gone for good**: the code is portable (SQLite + Hono); the PC server runs the same core. Oracle PAYG
  or a VPS would need a small Node host around `src/server/app.ts` and restoring `.swbk` files.

---

## 13. What is live right now (1 Jan 2027)

| Thing | Where | Version |
|---|---|---|
| Knopff Stockwell Cloud | https://stockwell.social-knopff.workers.dev (code `knopff`) | Worker version `3d16421d`, reports 0.5.2 = PR 19's code (rollbacks `5baf7c8b`, `c53a6ac9`, `30e094c6`) |
| Console + website | https://stockwell.pages.dev (console Worker `stockwell-console`, old address `stockwell-console.stockwell-bbsr.workers.dev` 302s pages there) | `48afc0ce` (rollback `e711d75f`; earlier `17ab122b`, `9b5e8a98`). Adds a "Made by Kliqzer Technologies" footer link (kliqzertech.me/software/stockwell/) on home, /windows and /lite; code in PR 19, so `main` is one small commit behind until it merges. |
| Windows app | GitHub release `app-v0.5.1` (Stockwell-Setup.exe, 131 MB, NSIS, win32-x64 sqlite) | 0.5.1 |
| Lite | GitHub release `lite-v0.5.0` | 0.5.0 |
| Old Debi-account copy | deleted (Dec 19) | - |

Data on Knopff's copy: customer `main` with company 100001 "Test" (a test company, empty books) and
`selftest` 100000 "Live Test Company". **The firm's real books have not been entered or imported yet.** Gmail for
email alerts not connected; Google Drive not connected; office PC not linked yet (as far as known).

---

## 14. Unfinished, unverified, open questions

### Pending when this was written: PR 19 (version 0.5.2)
[PR 19](https://github.com/debi910/stockwell/pull/19) waits for Debi's merge. It holds: (1) the website footer link
"Made by Kliqzer Technologies" (already live as console `48afc0ce`); (2) a fix in `src/ui/components/Combo.tsx`
for the Alt+C picker: creating a party from a Sales or Purchase bill could highlight "Bank Accounts" while the box
said Sundry Debtors, so Enter filed the party in the wrong group (this also fixes the masters.test race that made
main's CI red); **live on Knopff since 1 Jan evening** (version `3d16421d`, reports 0.5.2; rollback `5baf7c8b`);
(3) version bump to **0.5.2**. Order after merging: publish releases `app-v0.5.2` and `lite-v0.5.2` from main, then redeploy the console
(its download links point at 0.5.2). Any party found under Bank Accounts: fix with Alter → Ledger → Under.

### Must be checked in the real world before staff rely on it
1. **One real e-Way Bill upload** with an HSN that starts with 0 (e.g. 0405, 0910); JSON sends HSN as text now.
2. **One real GSTR-1 upload** on gst.gov.in (Prepare Offline → Upload → Processed).
3. **One real TallyPrime import** (TallyPrime 6.1 export / port 9000 with the firm's data) and a **Trial Balance
   comparison** with Tally.
4. **Alt+N (calculator) and Alt+T (post-dated)** in real Chrome/Edge.
5. Google Drive backup with real OAuth keys; a signed support action from the live console; the Ask Stockwell real
   model answers on the live copy; the DO CPU limit with `tests/live/probe.ts`.
6. Register wizard end to end on a brand-new Cloudflare account (new copy answering, subdomain creation, template
   permissions incl. AI) was only partly verified.

### Before staff use (rollout)
Suggested: 1 week practice on a spare PC, 3 weeks double entry with Tally, switch after one GSTR-1 upload works.
Update the office PC app with the cloud (send waiting bills first); each offline biller logs in online once. Staff
manual: see docs/handover (updated Jan 1; PDF in the project files).

### Questions for the CA (9 from the Jan 1 report, plus earlier)
Full list in `docs/handover/` (final report). Themes: foreign cloud storage of books OK?; e-Way limit ₹50,000;
stock average per FY vs since start; P&L A/c ledger; Section 34(2) credit-note cut-off; deleted bill number reuse;
credit notes without a bill; RCM (incl. GTA freight), cess, composition, exports; GSTR-3B set-off; exempt credit
notes in 9B; expired stock valuation.

### Open decisions for Debi (made provisionally, easy to change)
Operators seeing purchase cost; Ask cap per firm vs per person; books_from default 1 April; ~10-night year move vs
starting from opening balances; cash below zero = warning; only-Owner + no email + support off = no self-service
recovery; are all 7 companies in the employee's Tally data needed; ledger "date" = date party was added.

### Partly met objectives (Jan 1 report)
30-day rewind has no button; Drive for Register firms; a new firm still makes a Cloudflare account + token itself.

### Known gaps (not built)
Receipts/payments have no printout; bill-wise in Journal, item movement report, price list screen; phone layout is
only the Owner page `/m` (no full mobile layout); unit decimals; TDS auto-calc; payroll; cost centres; GST cess;
credit-note batch is typed text; stock/credit errors only at save with no operator override; items can save without
HSN; remote updates of firm copies; signed licence orders; email alerts from the console (no free sender without a
domain); code signing for the installer.

---

## 15. Ideas and plans not built

- **AI features** (research 16 Nov, ranked): 1 company bill reader (PDF templates + e-invoice QR + Gemini Flash-Lite
  for photos → draft Purchase), 2 GSTR-2B/IMS matcher, 3 WhatsApp order inbox (Odia/Hindi/English voice → Sales
  Order; Sarvam STT ₹0.49/min), 4 bank/UPI auto-match, 5 collections assistant, 6 scheme/claim tracker, 7 bill
  guardrails, 8 smart reorder, 9 Ask (built), 10 AI voice calls (parked). Rule: AI drafts only, code computes totals,
  a person saves; manual path always works offline. Estimated < ₹300/month. Gemini free tier trains on data, so use
  paid for real data.
- **Owner portal** (firm admin window: one people list, per-person permission switches, login hours, sessions,
  activity, safe company delete). Plan only; Debi said "Not now".
- **Vendor console later phases**: signed licence/feature orders, remote updates (backup first, auto-rollback),
  time-limited support login, Help inbox, banners, invite codes, pilot rollouts.
- **Google sign-in relay** for Drive for all firms (one OAuth app "Stockwell" on Debi's domain, drive.file scope,
  In production, 100-user cap unverified; needs a domain ~₹800-1,000/yr and a privacy policy).
- From the Smaket.ai comparison: salesman phone order-taking, quotations/proforma, barcode labels, morning low-stock
  WhatsApp to Owner, festival greetings.
- Agentic Ask (do actions with review/approve + rollback).
- **Promotion (1 Jan 2027):** plan in [`docs/handover/2027-01-01-promotion-plan.md`](docs/handover/2027-01-01-promotion-plan.md);
  11 promo image designs (hero, keys, dues, gst, stock, bill, phone, goto, ask, two, cta) in square, portrait,
  landscape and banner sizes plus a LinkedIn carousel PDF, kept in Debi's project files (not in the repo). They were
  made from the simulated month (`npx tsx tests/sim/serve.ts`) with made-up brand names, captured and composed with
  Playwright. Claim rules: no real brand names or Tally logo; say "Tally-style", not "replaces Tally"; no testimonials
  or user counts; GST = "files to upload". The plan says to finish the real GSTR-1, e-Way Bill and Tally checks, the
  CA answers and 3-4 weeks of use at Knopff before promoting widely.
- Licensing to other firms later (free / licence key / paid setup).

---

## 16. Gotchas learned the hard way

- **Durable Object SQL**: positional binds only (`?N` = Nth value; better-sqlite3 treats `?N` as a *named* param);
  no BEGIN/SAVEPOINT (use `transactionSync`, nests); `PRAGMA integrity_check` refused (`quick_check` ok); errors look
  like "msg: SQLITE_X (extended: SQLITE_Y)"; a deferred FK violation at commit **resets the object** (never use
  `defer_foreign_keys`).
- Free-plan row counting (§8.4). Only 5 crons per free account.
- `qrcode` has no canvas in workerd: bill QR is SVG.
- CSP blocks Playwright's `addScriptTag`: inject axe with `page.evaluate`.
- Cloudflare Workers AI needs a login in local dev: tests use a fake AI (`AI_TEST_URL`) and `.wrangler-test.jsonc`
  without the ai binding.
- Don't deploy one branch over another thread's live deploy (it happened for 5 min on Dec 22).
- Tally's real export shapes (voucher mode, payroll, forex, renamed groups) broke hand-written test XML. Test with
  real or documented formats.
- In the Claude environment: electronjs.org, osv.dev, semgrep.dev, smaket.ai and pages.dev were blocked; `workers.dev`
  in an allowlist doesn't cover subdomains; tags/releases couldn't be created (403), so Debi published releases.

---

## 17. How to work with Debi

- Debi writes short messages from a phone, often in a hurry. Lead with the answer or the one decision needed.
- Debi expects work done end to end at full pace, fully tested, with no bugs surfacing afterwards. When bugs are
  found, own them plainly and fix them.
- Ask only for sign-ups, payments, business/CA decisions, and a final check. Offer a clear recommended option.
- Keep everything ₹0 and simple for non-technical firm staff.
- Debi likes independent test rounds by several "agents", real open-source testing tools, and reports with a plain
  verdict on whether the objectives are met.
