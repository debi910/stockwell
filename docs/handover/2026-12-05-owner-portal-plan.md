# Stockwell admin panel and onboarding plan

Dec 5, 2026 · Plan only. Nothing is built until Debi says go.

## In short

One **Admin** window on the Stockwell Cloud website, separate from the staff screens, where Debi (as Owner) can run the whole app without asking Claude: people and their access, who is logged in, what they did, companies, backups, limits and firm settings. It is about **one day of build and testing**, done in two parts, and it costs nothing extra on the Cloudflare free plan.

The second half of this page is a rough plan for later: how another business could set up its own Stockwell (its own Cloudflare, its own Google Drive) without any developer help.

## What exists today (and the gaps)

- **Users** are in Settings → Users: add a user, change password, disable or enable, change role (Owner, Manager, Billing operator), switch off two-step login.
- **Gaps:** no phone, email or notes for a person; a name can't be changed; a user can't be removed; Billing operator rules are fixed in the code (3 back-dated days, no deleting, no profit reports); there is no list of who is logged in, no way to log someone out, and no login history.
- **Each company keeps its own login list**, so a person who works in 2 companies has 2 logins with 2 passwords.
- **Other controls are spread around:** backups and office PC links on the Backup screen, the usage meter on Backup, firm settings (e-Way Bill limit etc.) in Company settings, companies on Alt+F3. The Ask Stockwell daily limit (150) and the 3 back-dated days can only be changed by Claude.

## How it is reached, and who can open it

- **Where:** the same website, at its own address (`/admin`), with an **Admin** button in the top bar that only Owners see. Staff screens never show it.
- **Who:** Owners get everything. Managers get a smaller Admin (Billing operators' logins, who is logged in, backups) only if the Owner ticks "Let Managers use Admin". Billing operators never see it.
- **Extra lock:** opening Admin asks for the password again (and the two-step code if it is on), and Admin locks itself after 15 minutes without use.
- **Recorded:** every change made in Admin goes into an Admin log (who, what, when, before and after).
- **Can't lock yourself out:** Stockwell always keeps at least one active Owner, and an Owner can't remove or demote themselves if they are the last one. If the Owner forgets the password, a printed rescue code (made once at setup) lets them set a new one.

## The controls

### 1. People

- Add a person: name, phone (for WhatsApp), email, a note (for example "counter 2"), role, and which companies they can open.
- **One login for all companies:** each person gets one name and one password, with ticks for the companies they may use. Today's separate logins are merged by name. (This also settles the earlier open question.)
- Edit name, phone, email, note, role and companies at any time.
- **Reset password:** gives a temporary password that must be changed at the next login.
- Disable (keeps everything, blocks login), enable, or **remove** (their old entries keep their name).
- Unlock a person after too many wrong passwords; switch off their two-step login if they lost their phone.

### 2. What each role can do (permissions)

The three roles stay as they are, and Billing operators get switches instead of fixed rules:

- How many days back they can enter or change bills (0 to 30, today 3).
- Can cancel or delete vouchers (today: no).
- Can see profit and loss, balance sheet, trial balance (today: no).
- Can see the edit log (today: no).
- Can create and alter parties and items, and change rates (today: yes).
- Can use GST returns and e-Way Bill files (today: yes).
- Can download a backup or export to Tally (today: no).
- Which voucher types they may use (sales, purchase, receipt, payment, notes, orders).

Settings can be the same for all Billing operators, or set for one person. A **"Reset to normal"** button puts back today's rules.

### 3. Who is logged in

- Everyone logged in right now: name, company, device and browser, place (city from the internet address), last active.
- **Log out** one person, or **Log out everyone** (for example after a staff member leaves).

### 4. Login history

- Every login and failed attempt for the last 90 days: who, when, device, place. Filter by person or by "failed only".

### 5. Activity

- The existing edit log, made easier to read: who created, changed, cancelled or deleted what, with filters by person, date and company. One click opens the bill as it was before and after.
- The Admin log (changes made in Admin) sits on its own tab.

### 6. Companies

- See all companies with their size, last entry and last backup.
- Create a company, rename one.
- **Delete a company** (for example "Test"): Stockwell first takes a backup, asks you to type the company's name, then hides it for 30 days before it is really gone, so a mistake can be undone.
- See and stop a move of books into the cloud that is still running.

### 7. Backups

- One status line per company: last nightly backup, whether it was checked, Google Drive connected or not, office PC's last hourly copy.
- **Back up now** and **Download backup now**.
- Connect or disconnect Google Drive; link a new office PC (8-digit code) or unlink one.
- Who is asked to set up backups (Owner, or handed to a Manager).

### 8. Usage and limits

- Today's free-plan meter: requests, reads and writes, storage, with a warning at 70% and 90%.
- Ask Stockwell: questions used today, and the daily limit (can be raised up to a safe ceiling that stays free).

### 9. Firm settings

- e-Way Bill limit (today ₹50,000), firm details, GSTIN, bill paper size, MSME reminder days, WhatsApp bill message wording.
- These already exist in Company settings; Admin just shows them in one place for each company.

### 10. Later, not in this build

- **Updates:** an "Update available" button for new Stockwell versions (needed once other businesses use it, see below).
- Login hours (for example 9 AM to 9 PM only) and a maximum discount per person, if you want them.
- Ask Stockwell doing actions with approve and undo (still an idea).

## How it is built

- A new **Admin** area inside the same website, in the same look, with a left menu of the 9 sections above. Keyboard friendly like the rest.
- A shared people list moves from each company's books into the central directory, so one login works for all companies. Existing users are carried over automatically on the first start; nobody has to set a new password.
- Permissions are stored as settings instead of being fixed in the code, and every screen and server check reads them. The server is the real gatekeeper; the screens only hide what isn't allowed.
- Logins record device, place and time; the "logged in now" list comes from the existing sessions.
- Free plan: the extra reads and writes are small (a few hundred a day).

**Testing (done by Claude, not by Debi):** automated tests for each control and each permission switch, "can't lock yourself out" tests, tests that a Billing operator can't reach Admin even by typing the address, a browser run through every screen on the live site, and checks that old logins still work after the merge.

## Timing

- **Part 1, about 5 hours:** People, one login for all companies, permissions, who is logged in, login history, Admin lock and Admin log.
- **Part 2, about 3 hours:** Companies (with safe delete), Backups, Usage and limits, Firm settings, Activity.
- **Testing and live check, about 3 hours.**

In total about one working day; live the next day if you say go now. Part 1 can go live on its own first.

## Onboarding other businesses (rough plan, for later)

The goal: a business owner with basic computer skills gets their own Stockwell in about 30 minutes, with no GitHub, no codes to copy from Claude, and no call to Debi. Each business keeps its own Cloudflare account, its own books and its own Google Drive; only the software is shared.

### The steps the business sees

1. **Download Stockwell for Windows** from a simple public page (the same app the office PC uses for its hourly copy).
2. **The setup wizard opens:** "Make your free Cloudflare account" with a link and pictures (email only, no card).
3. **Connect Cloudflare:** a link opens Cloudflare's "Create token" page with the right boxes already ticked; they press Create and paste the token into the wizard. The wizard then makes their Stockwell site on their own account (for example `sharma-traders.workers.dev`) and fills in all keys by itself.
4. **Firm and Owner:** firm name, GSTIN, state, Owner name and password. A **rescue code** is shown once to print and keep.
5. **Connect Google Drive:** one "Connect" button, sign in to Google, Allow. Nightly backups start.
6. **This PC becomes the office backup PC** automatically, since the wizard is already running on it.
7. **Bring in books from Tally** (the existing import), then add staff in Admin.

### What it needs before launch

- **The setup wizard** in the Windows app (doing the Cloudflare setup from the business's own PC, so their token never passes through Debi's servers).
- **One shared Google sign-in app** for Drive that Debi owns, published and checked by Google once, with a small fixed relay page so it works for every business's web address.
- **Updates:** the Admin "Update available" button, which installs the new version on their Cloudflare with the token saved at setup. Debi only publishes new versions.
- **A public download page and help pages** (free on Cloudflare).
- **Decisions for Debi then:** free or paid licence, whether the code is public, terms of use and privacy note (a CA or lawyer should look at it), and who answers questions from businesses.

### Why this route

- Cloudflare's "Deploy" button needs a GitHub account and copies the code there, which breaks the no-developer rule.
- A website that sets up Cloudflare for them would have to handle their token on Debi's servers; doing it from their own PC is safer and still free.

**Rough effort when the time comes:** about 3 to 4 days, mostly the wizard, the Google sign-in app check, and the update button. Running cost stays ₹0 for Debi and for each business.

## What Debi decides now

- **Go, no-go or changes** for the Admin panel as described.
- **Defaults Claude will use unless told otherwise:** one login for all companies; Managers get the smaller Admin only if the Owner ticks it; deleted companies kept 30 days.
