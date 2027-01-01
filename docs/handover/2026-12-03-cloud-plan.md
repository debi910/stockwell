# Stockwell Cloud Plan (3 Dec 2026)

_Copied from the claude.ai page "Stockwell Cloud Plan" (converted from HTML). The decision that followed: Debi chose Cloudflare._

A complete, online-only Stockwell, in the style of Marg Cloud, with no server to babysit, no credit card and no monthly bill.

## The short answer

**Run Stockwell itself on Cloudflare's network, with each company's books stored in Cloudflare's built-in database (Durable Objects).** Staff and owners open it in any browser or on a phone. There is no computer to keep switched on, nothing goes to sleep, and the free plan asks for no card.

This is the way Cloudflare is meant to be used, and our usage is about 3 to 10 percent of its daily free allowance. Cloudflare keeps a rewindable history of the books for 30 days, and Stockwell adds two more copies of its own every night, in Google Drive and in a private GitHub store, plus an hourly copy on the office PC.

Why it fits: this database is SQLite, the engine Stockwell already used, and it answers synchronously. So the tested accounting code moves over largely as it is.

## Oracle kept alive, or Cloudflare?

| Question | Oracle Always Free, kept alive | Cloudflare (recommended) |
|---|---|---|
| Card to sign up | Required: credit card, or a debit card that works like one (PIN debit, prepaid, virtual refused) | Not asked; free plan is the default (confirm at sign-up) |
| Running cost | ₹0 | ₹0 |
| Will it be taken away? | Real risk: Oracle reclaims a free server when CPU, network and memory all stay under 20% for 7 days. Stockwell at 30 bills a day is under all three. | No: nothing to reclaim; runs when someone clicks |
| Keep-alive tools (NeverIdle, lookbusy) | Unproven; anecdotal; the bar moved 10% → 15% → 20% | Not needed |
| Free tier changing quietly | Happened: 15 June 2026 Oracle halved the free ARM server (4 cores/24 GB → 2/12) without announcement | Possible, limits published, we use <10% of most |
| Whole account closed | Reported: May and Dec 2025, one with data deleted | No such reports found |
| The real fix | Pay As You Go (needs the card) | Paid plan $5/month only if ever needed |
| Work to move Stockwell | Small | Medium: 2-3 weeks, accounting code kept |
| Ongoing upkeep | Ours (updates, firewall, certificates, disk) | Cloudflare's |
| Built-in history | 5 disk backups | Rewind to any moment in 30 days |

Recommendation: Cloudflare. Either way the build keeps Stockwell portable: the same code runs on Cloudflare, an Oracle or Indian server, or the office PC. Moving later is a restore of last night's copy, not a rebuild.

## How it works

```mermaid
flowchart LR
  subgraph People["Anywhere"]
    S["Billing staff (office PCs, Chrome)"]
    O["Owner (phone or laptop)"]
  end
  subgraph CF["Cloudflare (free plan)"]
    W["Stockwell web app + logins and roles"]
    D1[("Company A books, SQLite, 30-day rewind")]
    D2[("Company B books ... one per company")]
    C["Nightly backup job"]
  end
  G[("Google Drive, encrypted daily copy")]
  H[("Private GitHub store, encrypted daily copy")]
  P["Office PC, Stockwell Desktop: hourly copy, Tally bridge, works if internet drops"]
  S --> W
  O --> W
  W --> D1
  W --> D2
  C --> G
  C --> H
  P -- pulls hourly --> W
```

Each company gets its own separate database, so one company's mistakes or load never touch another's.

## What each need turns into

- **Browser and phone, anywhere:** normal HTTPS address; installs as an app icon on a phone; same Tally keys on the PC.
- **Owner and Billing roles:** existing logins move over; Owner gets a two-step code; every change in the edit log.
- **Owner dashboard:** phone-first: today's sales, cash and bank, receivables by age, MSME overdue, stock alerts, by company.
- **No data loss:** 30-day rewind inside Cloudflare, nightly encrypted copies to Drive and GitHub, hourly copy on the office PC.
- **If the internet drops:** the office PC opens the last copy (later built further: it bills offline and sends bills up afterwards).
- **Bills, WhatsApp, GST files:** print from the browser (A4 or thermal), WhatsApp buttons, GST/e-Way files download.

## Will the free plan cover the business?

Free allowance resets daily at 5:30 AM IST. Estimated for 30 bills a day and 4 people working all day:

| What is counted | Free each day | Our estimate | Share |
|---|---|---|---|
| Requests | 100,000 | ≈ 6,000-10,000 | 6-10% |
| Rows written | 100,000 | ≈ 3,000-5,000 | 3-5% |
| Rows read | 5,000,000 | ≈ 0.5-2 million | 10-40% |
| Stored books | 5 GB total | ≈ 50 MB a year | < 2% a year |

Rows read is the one to watch; the build keeps running totals so reports stay light, and a usage meter warns the owner at 50%. If a free limit is hit, Cloudflare blocks that action for the rest of the day and charges nothing.

## Why it lasts

- Nothing to keep alive; no idle reclaim, no pausing database.
- Cloudflare's core product: Workers free since 2017, SQLite Durable Objects on free since April 2025.
- If the free plan shrinks: paid plan US $5/month (~₹450), ten times our needs.
- Clean exit: the nightly copy is an ordinary Stockwell company file; the same code runs on a normal computer, so the books can go back to the office PC in minutes or to an Indian VPS paid by UPI (Hostinger ₹599 then ₹999/month + GST) in a day.

## Security

- Always HTTPS, with Cloudflare's free attack protection.
- Passwords as strong hashes, lockout after wrong tries, expiring sessions, two-step for the Owner.
- Billing users cannot delete, back-date or see profit reports.
- Backups encrypted with a key only the owner holds before leaving Cloudflare.
- CA should confirm books held by a foreign provider are fine (same as Marg Cloud or Google Drive).

## What it takes to build and switch

1. One shared core: database calls behind one small layer so the same code runs on Cloudflare and on a PC; all tests run against both.
2. Web server swap to a framework that runs on Cloudflare and Windows alike (became Hono).
3. Replace desktop-only parts: folder exports become downloads, backups become the nightly cloud job, printing through the browser.
4. New pieces: phone dashboard, installable phone app, usage meter, two-step login, nightly encrypted backups.
5. Stockwell Desktop becomes the helper: hourly copy, TallyPrime bridge, offline use.
6. Move the data and run side by side for two weeks.

Free address ending in `workers.dev` works; an own domain costs about ₹800-1,000 a year and is optional.

## Runner-up: Turso

Hosted SQLite, free 5 GB, no card, a live copy on every PC. Second because it answers asynchronously (every database call rewritten), 1-day rewind against 30, it announced joining Supabase, and it splits the system across two companies.

## Everything else checked

| Option | Card? | Verdict | Why |
|---|---|---|---|
| Cloudflare Workers + Durable Objects | No | Recommended | Same SQLite engine, 30-day rewind, never sleeps, within free limits |
| Turso | No | Runner-up | Rewrite of all DB calls, 1-day rewind |
| Supabase free | No | No | Pauses after a quiet week, no backups on free, rewrite |
| Neon free | No | Weak | Sleeps after 5 minutes, 6-hour rewind, rewrite |
| Firebase Spark | No | No | Not a table database; no backups on free |
| Google Sheets + Apps Script | No | No | Not a real database |
| GitHub Pages / Vercel / Netlify alone | No | No | No database; Vercel free is non-commercial |
| Oracle Always Free | Yes | No | Card, idle reclaim |
| Hostinger VPS (UPI) | UPI | Paid fallback | ~₹12-14K a year + GST, we look after it |
| Office PC + tunnel | No | Rejected by Debi | PC must stay on; one machine |

## Still to confirm (at the time)

- Cloudflare sign-up asks for no card (it did not, in practice).
- Free size per database differs in Cloudflare's docs (1 GB vs 10 GB); even 1 GB is ~20 years of books per company.
- The CA's view on books with a foreign cloud provider (still open).

Sources (read 3 Dec 2026): Cloudflare Durable Objects pricing, limits and SQLite storage API docs; Workers pricing; Cloudflare payment methods; Turso, Supabase and Neon pricing/pausing docs; Hostinger India VPS prices; Oracle Always Free resources and FAQ; InfoQ on Oracle's July 2026 free-limit cut; Oracle community reports of closed free accounts (May and Dec 2025).
