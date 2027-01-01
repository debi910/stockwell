# Stockwell and the cloud: free options

Nov 3, 2026 · Debi

## Update, 7 Nov: running Stockwell fully in the cloud

Yes, Stockwell can run on a free cloud server so the office PCs and the owners' phones all open it in a browser from anywhere. My recommendation is a safer middle path first: **the office PC keeps the books, and a free secure link lets owners open Stockwell from home or on their phone.** A real cloud server is a sensible step two once Stockwell has run the business for a month or two.

Two things change from what you might expect:

- **Logins and roles stay.** In the cloud, anyone on the internet can reach the login page, so Owner and Billing operator logins matter more, not less. What goes away is the LAN setup (typing the main PC's address on the second PC).
- **Billing needs the internet.** With a cloud server, if the office internet or the server is down, nobody can bill. Today billing in the office works without internet.

| Option | Cost | Owners see results from anywhere | Billing if internet is down | Risk to the books | Work in Stockwell |
| --- | --- | --- | --- | --- | --- |
| A. Office PC + free secure link (recommended) | ₹0; a proper web address costs roughly ₹800 a year (my estimate) | Yes, in a browser or on a phone | Office keeps billing | Low: books stay in the office, plus a daily Google Drive backup | Small to medium |
| B. Oracle Cloud free server | ₹0; a card is needed to sign up | Yes | Stops | Medium: Oracle can take back free servers that look idle, and a small office server often looks idle. We would also have to keep it patched | Medium |
| C. Free cloud database (Turso and similar) with the app on each PC | ₹0 | Partly | Stops | Higher: blocked when over a limit, only 1 day of restore | Large rewrite |
| D. Free app hosts (Render, Railway) | ₹0 or a trial | Not suitable | Not suitable | Free servers there sleep and wipe their files on restart, which would lose the books (my knowledge, not checked today) | Not suitable |

Notes from the providers' own pages: Oracle's free server is 2 processors, 12 GB memory and 200 GB disk, only in the region you pick at sign-up, and Oracle says it may reclaim a free server if processor, network and memory use all stay under 20% for 7 days. Tailscale's free plan allows up to 6 users, but its page appears to limit the free plan to non-commercial use, so for a business I'd use Cloudflare's free Tunnel instead (free as far as I know; Cloudflare's page didn't spell out the limits, so we confirm at setup).

What Stockwell would need, for A or B:

1. Open in any browser or phone, not just the Stockwell app. The built-in server already does most of this.
2. Internet-grade login safety: secure (https) connection, lock after repeated wrong passwords, automatic logout, strong Owner passwords.
3. A phone-friendly Owner screen: today's sales, who owes money, stock value, cash and bank.
4. Automatic daily off-site backup to Google Drive, with a tested restore.
5. Option B only: run on a Linux cloud server, with setup and update scripts.

Steps 1 to 4 carry straight over if you later move to option B, so nothing is wasted.

## Short answer

Yes, Stockwell can use the cloud, and it can be done for ₹0. But the safest free setup for the firm is **not** to move the books into a free online database. It is to keep the books on the main office PC, as now, and have Stockwell **copy a backup to Google Drive automatically every day**. If anyone needs to work from home, a free private link (Tailscale) can connect them to the office PC without the data ever leaving it.

The most free storage on offer is **200 GB on Oracle Cloud**, but that is a whole rented server we would have to look after, and Oracle can take it back if it sits idle. The most useful free storage for backups is **Google Drive's 15 GB** (shared with that Gmail account), which is far more than Stockwell will ever need for backups.

Nothing has been changed in the app. This page is only research.

## How much space Stockwell needs

Accounting data is small. A distributor making a few hundred bills a day will most likely use well under 100 MB a year, so even the smallest free plan below (500 MB) would last several years. This is my estimate, not a measurement; once you have tested v0.2 with real bills, we can check the actual file size.

So storage size is not the real question. The real questions are: will the data be safe, will billing keep working when the internet is down, and can the free plan be taken away?

## The free options today

| Service | Free storage | Main catches |
| --- | --- | --- |
| Oracle Cloud Always Free | 200 GB disk, plus a server (2 CPU, 12 GB memory) | Needs a credit or debit card for sign-up (not charged). Server can be reclaimed if idle for 7 days; account suspended after 30+ idle days. We would have to install, update and secure it ourselves. |
| Google Drive | 15 GB (shared with Gmail and Photos) | Fine for backup files. Not a live database. |
| Turso (same database type Stockwell already uses) | 5 GB, 100 databases | Over any limit, the databases are blocked until you pay. Only 1 day of "undo" restore. No card needed. |
| Cloudflare D1 | 5 GB, 10 databases | Daily limit of 100,000 writes; past it, saving fails until the next day. Would need the app's data layer rewritten. |
| Neon (Postgres) | 1 GB per project | Only 6 hours of "undo" restore, no scheduled backups on free. Would need a big rewrite. |
| Supabase (Postgres) | 500 MB per project, 2 projects | Pauses after 1 week without use. No daily backups on free. Would need a big rewrite. |

Companies change free plans with little warning (PlanetScale, a well-known one, ended its free plan). None of these promise anything to free users.

## Three ways to do it, and what each changes

### 1. Daily cloud backup (recommended)

Stockwell already makes backups. We would add a setting so it saves a locked (password-encrypted) backup into a Google Drive folder at day close and when the app shuts. The free Google Drive app on the main PC uploads it.

- **Protects against:** PC theft, fire, a dead hard disk, a virus.
- **Billing without internet:** still works, nothing changes for staff.
- **Change to the app:** small. One new backup setting and a restore screen check.
- **Cost:** ₹0.

### 2. Work from outside the office (optional, later)

Tally's "remote access" works this way too: the data stays on the office PC and the remote user connects to it. For Stockwell, a free tool called Tailscale can make a private, encrypted link between a home laptop and the main office PC. The laptop then connects the same way the second office PC does.

- **Catch:** the main PC must be switched on and online.
- **Change to the app:** almost none. It is a setup step.
- **Cost:** ₹0 on Tailscale's free personal plan.

### 3. Move the books fully into a cloud database (not recommended)

The books would live on a company's server (for example Turso), and every PC would read and write over the internet.

- **Billing without internet:** stops, unless we build an offline mode that syncs later. That is a lot of extra work and the place where data loss bugs usually come from.
- **Risk:** on a free plan, a limit or a policy change can block the books on a busy day. Restore history is only 6 hours to 1 day.
- **Change to the app:** large. The part of the app that saves data would need rewriting and retesting from scratch.

This doesn't meet your rule of production quality with no data loss, so I don't recommend it.

## About "our Tally is in the cloud"

Tally's own help page says its remote access keeps the company data **on the office computer**; Tally's server only passes messages and "does not hold back any data". Silver allows one remote user. So when staff say "cloud", they most likely mean either Tally remote access or a paid "Tally on cloud" rental from a third-party company. It's worth asking them which one, and whether the firm pays anyone for hosting. If it does, that's another bill Stockwell could remove.

## One thing to check with the CA

If the firm is a registered company (Pvt Ltd), the Companies (Accounts) Rules ask for a daily backup of electronic books kept on servers located in India. Google Drive doesn't promise an India location. If the firm is a proprietorship or partnership, this rule doesn't apply. I believe this is correct, but the CA should confirm it.

## Suggested next step

When you're ready for changes, say so and we'll add the automatic Google Drive backup (option 1) in the build. It's small, free, and fully protects against losing the main PC.

## Sources

- Neon free plan: https://neon.com/docs/introduction/plans
- Turso pricing: https://turso.tech/pricing
- Cloudflare D1 pricing: https://developers.cloudflare.com/d1/platform/pricing/
- Supabase free limits (third-party summary, May 2026): https://automationatlas.io/answers/supabase-free-tier-limits-2026/
- Oracle Always Free (vendor blog, checked Oct 31, 2026): https://space-node.net/blog/oracle-cloud-free-vps-guide-2026
- Tally remote access FAQ: https://help.tallysolutions.com/remote-access-faq-tally/

* Oracle Always Free resources (Oracle docs, updated June 2026): https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm
* Tailscale pricing: https://tailscale.com/pricing
