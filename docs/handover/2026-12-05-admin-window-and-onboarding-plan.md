# Stockwell admin window and onboarding plan

Dec 5, 2026 · Debi

## Summary

Stockwell gets one **Admin window**: a separate screen, opened from the same web address, where Debi (as Owner) manages every login, what each person may do, the companies, backups and settings, without asking Claude. Nothing is built yet; Debi says go or changes the controls list below first.

For other businesses later, the plan is a **guided setup wizard**: a firm makes a free Cloudflare account, pastes one token into the wizard, and the wizard installs its own private Stockwell copy, then walks it through Google Drive backup, its first company and the Tally import. Updates arrive as an **Install update** button inside each firm's Admin window. No firm ever touches GitHub.

Decisions for Debi now: approve the Admin window controls (Part 1). The onboarding part (Part 2) is a rough plan with no decision needed yet.

## Part 1: the Admin window

The Admin window is a second screen at `/admin` on the same Stockwell site, opened in its own browser tab beside the billing screen. It is mouse-friendly (forms and tables), unlike the keyboard-first Tally screens, because it is used rarely and by one person.

**Who can open it.** The Owner always. A Manager only if the Owner ticks "Manager may use Admin", and then without the Owner/Manager logins section. Billing operators never. Opening it asks for the password again and the 2-step code if 2-step is on, and it locks itself after 15 minutes without use.

**What changes underneath.** Today each company keeps its own separate list of logins, so a person who works in 3 companies has 3 logins to manage. The Admin window adds **one people list for the whole firm**: each person is added once, and the window gives them access to one or more companies, with a role in each. Their login works in every company they are allowed into. Existing logins are merged by name the first time the window opens (the Owner confirms any clash).

**How permissions work.** Each role (Owner, Manager, Billing operator) comes with a sensible set of switches already on. The Owner can then turn single switches on or off for one person, for example letting one operator see the outstanding report but not profit. A person's page shows in plain words what they can and cannot do.

## Admin window controls

The window has eight sections down its left side. Items marked *new* do not exist in Stockwell today; the rest exist in scattered screens and move here.

| Section | What the admin can do there |
| --- | --- |
| People | Add a person (name, mobile, email, notes). Edit their details. Reset their password (they must change it at next login). Switch a login off or back on. Delete a person who never made an entry. See last login, how many entries they made this month, and 2-step on/off. *New: one list for all companies, mobile/email/notes fields.* |
| Access | Tick which companies each person may open and their role in each. Per-person switches: see profit and balance sheet; see other people's sales; alter or delete bills; change masters (parties, items, prices); change opening balances; back-dating limit in days (today it is fixed at 3 for operators); GST returns and e-Way Bill files; Tally import and export; backup and restore; WhatsApp sending. Optional login hours (for example 9 AM to 9 PM). *Mostly new.* |
| Who is signed in | Every open session: person, company, device and browser, place by network, since when. Sign one out or sign everyone out. Force 2-step on for Owners and Managers. *New.* |
| Activity log | Who did what and when (created, altered, cancelled a bill, changed a password), filter by person, company, date, kind. Export to Excel. *Exists per company; here it covers all.* |
| Companies | List, create, rename, close a financial year, archive a company (read-only), see each one's size. Start a Tally import into one. *Exists in the Companies screen; moves here.* |
| Backups | Google Drive connected or not, last nightly backup, office PC last copy, run a backup now, download one, restore drill result, linked office PCs (unlink one). *Exists in Backup screen; moves here.* |
| Usage and health | Today's use against Cloudflare's free limits (rows read and written, requests, storage) as bars with a warning at 70%. Ask Stockwell questions used today. Errors seen by staff in the last 7 days. *Partly exists (/api/usage).* |
| Settings and updates | Firm details, e-Way Bill limit, WhatsApp message wording, Ask Stockwell daily cap, Stockwell version and (later) the Install update button. |

What the Admin window will not do: edit bills or ledgers (those stay in the normal Tally-style screens), or let anyone see a password.

## Admin window safety rules and build

Safety rules built in:

- At least one active Owner must always remain; the window refuses to remove or demote the last one.
- A Manager can never change an Owner's login or give anyone more power than they have.
- Every change in the window is written to the activity log with the old and new value.
- Switching a login off, changing a password or changing a role signs that person out everywhere at once (this already happens today).
- If the Owner forgets their password, a one-time recovery code (printed when 2-step is set up) or the setup key gets them back in.

How it would be built, at Claude's pace:

1. Firm-wide people list and access table in the directory, with the merge of today's per-company logins (about half a day).
2. Permission switches enforced by the server on every request, not only hidden in the screen, with tests for each switch (about half a day).
3. The Admin window screens, moving the Companies and Backup screens in (about half a day).
4. Sessions list, login hours, usage bars, full test run, live check on the firm's site (a few hours).

Total about 2 days of build and testing, all within the Cloudflare free plan. Staff see no change except a clearer message if they try something they are not allowed to do.

## Part 2: onboarding a new business

A new firm should get from "never heard of Stockwell" to billing in about 30 minutes, on a laptop, with no call to Debi. Each firm's copy is its own: its own Cloudflare account, its own books, its own Google Drive. Only the software is shared.

The steps the firm follows:

1. Open the Stockwell website (Debi's, for example stockwell.in) and press **Get Stockwell free**. A setup wizard opens and explains the steps in Hindi, Odia or English, with a 3-minute video.
2. **Make a free Cloudflare account.** The wizard opens Cloudflare's sign-up page in a new tab. The firm signs up with the firm's email, confirms it, and comes back.
3. **Give the wizard permission once.** The wizard opens Cloudflare's "Create token" page with the right permissions already ticked. The firm presses Create and pastes the token back. The wizard checks it and shows a green tick.
4. **Choose the web address.** The firm picks a short name, giving an address like `mehta-traders.workers.dev` (or later their own domain).
5. **Install.** The wizard uploads Stockwell into the firm's own Cloudflare account, sets up its database and secret keys, and opens the new site. About 1 minute.
6. **Create the Owner.** On the firm's new site: firm name, GSTIN, state, financial year, Owner name and password, then 2-step on the Owner's phone. The site prints a recovery sheet to keep in the office.
7. **Connect Google Drive** for nightly backups (one Google sign-in, see below).
8. **First company and Tally data** (see below).
9. **Link the office PC** with the 8-digit code, so the PC keeps a copy and can bill when the internet is down.
10. **Add staff** in the Admin window. Done.

The wizard remembers where the firm stopped, so step 7 onwards can be done another day. The Owner's first-login checklist (already built for backups) is extended to cover steps 7 to 10.

## Linking Cloudflare: options

Recommended: **the guided setup wizard with one pasted token (option C)**. It is the only option that needs no GitHub for the firm and still lets updates reach every copy.

| Option | How it works | For the firm | Updates | Verdict |
| --- | --- | --- | --- | --- |
| A. Deploy to Cloudflare button | Cloudflare copies a **public** repository into the firm's own GitHub or GitLab account and builds it there with Workers Builds. It can create the database and ask for secrets. | Needs a GitHub account and a dev-style screen. Debi's code would have to be public. | The firm's copy does not follow Debi's repository by itself; someone must pull changes on GitHub. | No: breaks the no-GitHub rule. |
| B. Sign in with Cloudflare (OAuth) | The firm clicks "Allow" on a Cloudflare page, no token to copy. | Easiest. | Through the stored permission. | Not open to outside apps today; revisit if Cloudflare offers it. |
| C. Setup wizard + pasted token | The firm makes a token from a pre-filled link and pastes it once. The wizard uploads the ready-built Stockwell straight through Cloudflare's API. | One copy-and-paste. No GitHub. Code can stay private. | The token is kept encrypted inside the firm's own copy, so its Admin window can install updates. | **Recommended.** |
| D. Debi installs it for them | The firm adds Debi to their Cloudflare account, Debi runs the install. | Easiest for the firm. | Debi does each update. | Breaks "Debi is not on call". Keep only as a paid help option. |

The wizard itself is a small free Cloudflare site on Debi's account. It never stores the firm's token or data: the token goes from the browser to Cloudflare and then into the firm's own copy.

## Google Drive backup for other firms

Recommended: **Debi owns one Google sign-in app called "Stockwell", and a small sign-in relay on Debi's own domain passes each firm's Google sign-in back to that firm's copy.** The firm just presses Connect Google Drive and picks its Google account, as Debi's firm does today.

Why a relay is needed: Google only sends a sign-in back to web addresses listed in the Google app, and every firm has a different address. Listing each one by hand would make Debi a bottleneck. With the relay, Google always returns to one address (for example `login.stockwell.in`), and the relay forwards the one-time code to the firm's own copy, which keeps the Drive permission. The relay stores nothing.

What Google requires:

- Stockwell asks only for `drive.file` access (it sees only the backup files it made itself). Google lists this as a **non-sensitive** scope, so only basic brand verification is needed, not a paid security audit.
- The Google app must be set to **In production**. In Testing mode, sign-ins expire after 7 days and backups would silently stop.
- Brand verification needs a home page, a privacy policy page and a domain Debi owns and verifies with Google. A `workers.dev` address cannot be used, so Debi needs a domain (about ₹800-1,000 a year). Until verified, firms see an "unverified app" warning and Google caps the app at 100 users.

Fallback with no domain: each firm skips Drive and relies on the office PC copy plus "Download backup now". This works but is weaker.

## First company, updates, licensing and support

**First company and Tally data.** After the Owner is created, the site offers three starts: a fresh company, a company from Tally, or a restore from a Stockwell backup. From Tally, the firm installs Stockwell on the office PC that runs TallyPrime, presses Import from Tally, ticks companies, and the PC sends the masters and vouchers up (this importer exists in v0.4). Because the free plan allows 100,000 rows written a day, a full year is moved over several nights with a progress bar (already built). A shorter path is offered too: opening balances and stock only, ready the same day.

**How updates reach every copy.** Debi (with Claude) publishes each new version as one signed, ready-built package on Debi's update site. Each firm's copy checks once a day and shows "Version 1.3 is ready" with a plain list of what changed. The Owner presses Install update in the Admin window; the copy installs itself using its stored Cloudflare token, takes a backup first, and rolls back on its own if the new version fails a self-check. Firms can wait, but security fixes are flagged. Debi's own firm gets each version a week earlier as the test site.

**Licensing options** (no decision needed now):

- Free for everyone, with a "Made by" credit. Simplest, ₹0 to run.
- Free core, paid yearly licence key for extras (WhatsApp inbox, AI bill reader, more companies). The key is checked offline, so there is no licence server to keep running. Stockwell already has plans and limits built in.
- Paid setup help: Debi or a local CA partner installs it for a one-time fee.

**Support without Debi on call.** Help pages and short videos in the wizard; Ask Stockwell answering how-to questions; a Help → Send problem report button that bundles the error and version (no books) for email; a WhatsApp community for firms; release notes in the app. Each firm's books live only in its own account, so Debi never holds anyone's data.

## Risks and what Debi would need

| Risk | Effect | Plan |
| --- | --- | --- |
| Cloudflare free limits (100,000 rows written and 5 million read a day, 5 GB) | A busy firm with hundreds of bills a day could hit a limit; that kind of work stops until 5:30 AM IST. | Usage bars in the Admin window warn at 70%. A bigger firm pays Cloudflare $5 a month itself. |
| Card at Cloudflare sign-up | Some firms may be asked for a card. | Debi's own sign-up on Dec 4 needed none. Confirm again before launch. |
| Google brand verification | Up to 100 users and an "unverified" warning until done. | Do it before the first outside firm. Needs domain, home page, privacy policy. |
| Cloudflare changes its API or rules | Install or update could break. | Wizard and updater tested against a spare account before each release. |
| Debi's update site or relay goes away | Existing copies keep working; only updates and new Drive sign-ins stop. | Design so every copy runs fully without Debi's sites. |
| Wrong tax figures or lost data at a firm | Legal and trust problems. | Licence terms with a clear disclaimer; CA review of GST outputs before launch; nightly backups on by default. |

What Debi would need for launch, roughly: a domain (about ₹800-1,000 a year), a Google Cloud project with the Stockwell sign-in app verified, a privacy policy and terms page, and a CA's check of the GST files. Everything else is ₹0 on Cloudflare's free plan.

Sources, checked Dec 5, 2026: [Deploy to Cloudflare buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/), [Deploy button secrets support](https://developers.cloudflare.com/changelog/2025-07-01-workers-deploy-button-supports-environment-variables-and-secrets), [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [Google sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), [7-day tokens in Testing mode](https://community.n8n.io/t/oauth2-token-expires-every-7-days-for-google-drive-n8n-cloud-private-google-account-how-to-make-it-persistent/157586).
