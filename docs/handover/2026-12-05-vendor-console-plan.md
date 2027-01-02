# Stockwell vendor console plan

Dec 5, 2026 · Plan only. Nothing is built until Debi says go.

## In short

The **Stockwell Console** is Debi's own website, as the software company, for looking after every client's Stockwell: Knopff now, other firms later. Each client keeps a fully separate copy (its own Cloudflare account, its own books). The console never sees anyone's books. It knows each copy's licence, version, health, usage and backups, and it can renew, suspend, switch features, push updates, open support sessions the client allows, and start new clients.

It runs free on Debi's Cloudflare account. Building and testing it takes **about 3 days** at Claude's pace (onboarding new clients is its own job of 3 to 4 days, planned separately).

The controls from the first plan (users, permissions, who is logged in, and so on) move to the firm's **Owner portal**, at the end of this page.

## How the console reaches copies it does not own

The console never logs in to a client's Cloudflare account, holds no client token, and never reads their books. Instead:

- **Each copy reports in.** Every hour a copy sends the console a short report: its version, licence state, whether the last backup worked, errors in the last day (messages only, no customer data), free-plan usage, and counts (companies, users, bills today). No party names, amounts or GST data.
- **Each copy picks up its orders.** With the same call, it asks the console: "Is my licence still good? Any feature changes? Any update to install?"
- **The licence is signed.** The console signs each licence with a secret key only it holds; every copy carries the matching public key and checks the signature, so a licence can't be faked or edited by hand.
- **The console checks from outside too.** Every 15 minutes it opens each copy's public "health" address, so a copy that is down shows red even if it can't report.
- **The client stays in control.** Each copy has its own copy key for these reports. The client's Owner can see exactly what is sent (a "What Stockwell sends to its maker" page), and reports never include books data.

**If the console is down or unreachable,** copies keep working normally. A copy that hasn't reached the console for 30 days just shows a small notice; nothing is locked by a network problem.

## What the console shows and does

### 1. Clients

- List of all clients: firm name, contact person, phone, email, city, GSTIN, website address of their Stockwell, start date, plan, expiry, and a coloured status (healthy, warning, down, expired, suspended).
- Client page with details, notes, a history of renewals and payments received (entered by Debi), and everything below for that copy.
- Search and filter: expiring this month, has errors, not reported today.

### 2. Licence, plan and feature switches

- Plan (for example Free, Standard), start and expiry date, and a grace period after expiry (default 15 days).
- Limits: number of companies, number of users.
- Feature switches per copy: Ask Stockwell on or off and its daily limit, WhatsApp bill links, office PC offline billing, Tally import, and "try new features first" (for pilot clients).
- Changes reach the copy within an hour (or at once with a "Send now" nudge).

### 3. Suspend and renew

- **Renew:** set a new expiry; the copy picks it up within the hour.
- **When a licence runs out:** reminders to the Owner 30, 7 and 1 days before; after expiry plus grace, the copy goes **read-only**: staff can still open, print and download everything, but can't add new entries.
- **Suspend (for example unpaid):** the same read-only state at once, with a message Debi writes.
- **A client's data is never deleted or locked away by the console.** They can always download their books. (Fair to clients, and safer legally.)

### 4. Versions and updates

- Each copy's version, and which copies are behind.
- **Publish a new version** once; then choose: pilot clients first, everyone, or one client.
- **Schedule it:** for example "tonight at 11 PM", so billing is never interrupted. The Owner sees "Update tonight" in their portal and can push it to the next night once.
- The copy updates itself on its own Cloudflare account, using a token the client saved during setup (stored only in their account, never in the console).
- **Undo:** if a copy reports errors after an update, the console can tell it to go back to the previous version (Cloudflare keeps earlier versions).
- New versions only change the books' layout in ways old versions can still read, so going back is safe.

### 5. Health

- Up or down (from the 15-minute check), last report time, version.
- Last nightly backup (worked, checked, failed), Google Drive connected, office PC's last copy.
- Errors in the last 24 hours, grouped (for example "8 times: Could not reach Google Drive").
- **Alerts to Debi by email** (free, through Cloudflare's email sending to Debi's own address): a copy down for 30 minutes, a failed backup two nights running, a licence ending in 7 days, usage above 90%.

### 6. Free-plan usage per copy

- Bars for each copy against Cloudflare's free limits: requests, reads, writes, storage, and Ask Stockwell questions.
- A warning when a client often goes above 70%, so Debi can advise them before something stops.

### 7. Support access and remote help

- **The client allows it, not Debi.** In their Owner portal the Owner presses "Allow Stockwell support", picks how long (1 hour, 1 day, 3 days) and what kind (look only, or look and fix).
- The console then shows "Support allowed until …" and an **Open** button that logs Debi in as "Stockwell Support" for that time only.
- Everything support does is written in that firm's own edit log; the Owner can end it at any time, and it ends by itself.
- **Help requests:** staff or the Owner press "Ask for help" in Stockwell, write a line and optionally attach a screenshot; it lands in the console's Help inbox with the copy's version and recent errors. Debi replies from the console and the reply shows in their Stockwell.
- **Notices:** Debi can show a banner on one copy or all (for example "New version tonight: faster GST return").

### 8. Onboarding new clients from the console

- **Add client:** Debi enters the firm and contact, picks plan and expiry, and gets an **invite code**.
- The client installs Stockwell for Windows and types the invite code; the setup wizard (from the onboarding plan) creates their Cloudflare site, Owner login, Google Drive backup and office PC link.
- The new copy registers with the console by itself, using the invite code.
- The client page shows setup progress: Cloudflare connected, site live, Owner made, Drive connected, office PC linked, Tally books brought in.
- Knopff becomes client number 1: its copy registers itself the first time it gets the console update.

## Where the console runs, at ₹0

- A small Cloudflare Worker with its own database on **Debi's own free Cloudflare account**, at an address like `console-stockwell.workers.dev`. It stores client records, reports, licences and help requests only.
- Load is tiny: one report per copy per hour and a few health checks. Even 100 clients stay far inside the free limits.
- Its own data is backed up nightly to Debi's Google Drive, using the same backup code as Stockwell.
- New versions for clients are kept as downloadable release files that copies fetch when told to update (a public releases-only spot; Debi's main code can stay private).

## Security

- **Only Debi logs in:** password plus two-step code from a phone app, both required. If Cloudflare's free login gate (Cloudflare Access) is available without a card, it is added in front, so the console asks for an emailed code before even showing the login page.
- **No client secrets in the console:** no client Cloudflare tokens, no books, no client passwords. If the console were ever broken into, an attacker could not read any firm's books.
- **Signed orders:** licences, feature switches and update orders are signed by the console's private key; copies refuse anything unsigned. A fake console can't send orders.
- **Copy keys:** each copy has its own reporting key, stored only as a fingerprint in the console; one can be cancelled without touching others.
- **Support is opt-in, time-limited and logged** in the client's own books.
- Every console action (renew, suspend, update, support login) goes into the console's own log.
- Clients are told in plain words (terms and the "What Stockwell sends" page) exactly what is reported.

## How it is built, and timing

- **Part A, about 1 day:** the console site and Debi's login, client list and pages, copy reports, health checks, usage bars, email alerts, licence with renew and suspend, feature switches. Knopff's copy starts reporting in. The current hidden "customers and plans" controls inside the firm's copy are replaced by this.
- **Part B, about half a day:** support access, Help inbox and notices.
- **Part C, about 1 day:** published versions, self-update on the client's own Cloudflare, scheduled and pilot rollouts, undo. This needs one early proof that a copy can update itself on the free plan; if it can't, the office PC's Windows app does the update instead.
- **Testing (by Claude):** a fake second client copy run alongside the real one, tests for every order and signature, a suspended-and-renewed drill, an update-and-undo drill on the live site, and a check that no books data ever leaves a copy.
- **Onboarding from the console** (invite codes, setup wizard) comes with the onboarding job, about 3 to 4 more days, when Debi wants to take on other firms.

**What Debi does:** nothing to set up beyond saying go; the console uses Debi's existing Cloudflare account. Later, a CA or lawyer should read the terms before selling to other firms.

## Owner portal (for each firm's Owner, smaller)

These stay inside each firm's own Stockwell, for that firm's Owner (Knopff today). From the first plan:

- **People:** add, edit (name, phone, email, note), disable, remove, reset password, unlock, switch off two-step; one login for all the firm's companies.
- **Billing operator switches:** days back for entries, cancel or delete, profit reports, edit log, downloads, voucher types; "Reset to normal".
- **Who is logged in** with log out (one or everyone), and **login history** for 90 days.
- **Companies:** create, rename, safe delete (backup first, kept 30 days).
- **Backups, usage and firm settings** in one place.
- **New, for the console:** "Allow Stockwell support", "Ask for help", update notices, licence and expiry shown, and the "What Stockwell sends to its maker" page.

About 1 day of build and testing, and it can go before or after the console.

## What Debi decides now

- Go, no-go or changes for the console.
- Whether to build the Owner portal too, and in which order. Suggested: Owner portal first (the firm uses it daily), then the console.
