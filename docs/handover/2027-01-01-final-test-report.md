# Stockwell final test report

Jan 1, 2027 · Debi

Stockwell passed the final round: every test suite is green, the Windows app and Stockwell Lite were run for real, and no security hole or lost bill was found. Six small problems were fixed on the release branch. What is left is for the CA, or needs a real GST portal upload or a real TallyPrime.

## What was tested

All tests ran on the release code (version 0.5.1) on a separate copy. Knopff’s live books were not touched. The new website address (stockwell.pages.dev) is blocked from the test machine, so the website was tested on the same files run locally.

| Area | How | Result |
| --- | --- | --- |
| Every existing suite (unit, screens, cloud) | Vitest, Playwright, axe-core, beancount | All pass. The first run had 4 failures, all from tests that assumed a date late in the month (today is the 1st); the tests were fixed |
| A month of a distributor’s work | The simulated Bhubaneswar FMCG month: 5 users, 655 orders | Books reconcile every day |
| Many people billing at once | k6 load test: 16 users for 90 seconds | 810 bills saved, 0 lost, 0 repeated numbers, Trial Balance balances, 95% of answers under 0.23 s |
| Security | OWASP ZAP scan, Nuclei (all templates), Semgrep rules | No holes found. ZAP’s one real point (a loose browser safety policy) is fixed |
| Full Windows app | The real app (Electron) driven by Playwright | Links to the cloud with the Owner’s login; internet cut: it switched to the PC copy in 30 s; an offline bill (S/2026-27/655) went up to the cloud 15 s after the internet came back, same number |
| Counter-roll bill saved as PDF in the Windows app | The app’s own Save PDF | One page, exactly 80 mm wide, all lines and the UPI QR on it |
| Stockwell Lite | The real Lite app, main PC plus a second PC | Second PC is kept out until the Owner login exists, then works. The offline Ask answers without internet |
| Website | Playwright crawl, axe-core, iPhone 13 and Pixel 7 | Front page, Lite, Register and Windows pages load with no errors or accessibility problems and fit phones. The Windows download link waits for the release |

## What was fixed

1. **e-Way Bill file: HSN codes starting with 0.** Ghee (0405), paneer (0406) and masala (0910) went into the file as 405, 406 and 910. They now go as text, so the 0 stays. This follows how India Compliance (the open-source GST app for ERPNext) writes the same portal file.
2. **Sales Overview counts returns.** Sales today and this month are now after sales returns, the same as the P&L and GSTR-3B. The card says how much was returned.
3. **Ask Stockwell’s daily questions are shared fairly.** One Billing operator can use at most half of the day’s questions, and the last quarter is kept for the Owner and Managers.
4. **Stricter browser safety policy on Stockwell Cloud.** The screens now run only Stockwell’s own scripts, which blocks a whole class of attacks.
5. **User manual brought up to date** (online and the PDF in the project files): the cloud and office PC, the three kinds of login, Ask Stockwell, Sales Overview, company switching (Alt+F3), PDF on the Windows app, and the 3-day limit for operators.
6. **Tests that broke on the 1st of a month** now work on any day.

## Objectives

19 of Debi’s 22 objectives are met. Three are partly met, and none is missing.

| Objective (from Debi) | Status | What shows it |
| --- | --- | --- |
| Works like Tally: same keys, voucher names, Gateway letters | Met | Every screen opened by keyboard in the screen test; F2 to F10, Alt+G, Ctrl+A and Alt+C all work |
| Looks nearly like Tally, with Stockwell’s own logo, font and colours | Met | Screens from the runs; Sonner messages in use |
| WhatsApp bills and reminders, free | Met | Ctrl+Alt+W on bills and Outstandings opens WhatsApp with the message (tested for 3 users) |
| MSME late-payment alerts and 43B(h) | Met | Needs attention cards and Alerts & Reminders |
| GST the free way: GSTR-1, 3B, e-Way Bill files, 2B matching | Met | GST tests against the GSTN GSTR-1 format; the e-Way HSN fix above |
| Opening stock date per item | Met | Staff-request tests |
| Ledger date with date filters | Met | Staff-request tests |
| Salesperson on vouchers, reports by salesperson, product, month and area | Met | Staff-request tests |
| Auto backup (PC and Google Drive) | Met | Backup tests; on the cloud: nightly Drive, GitHub and office PC copies |
| Up to 4 PCs on the office network, main PC switch | Met | LAN test with 4 PCs |
| Tally import, several companies | Met | Import tests on Tally formats; Alt+F3 |
| Owner, Manager and Billing operator logins | Met | Role tests; manual updated |
| Cloud web app: login first, staff do entries, admin sees sales | Met | Front page and login tests; Sales Overview |
| Each business gets its own independent copy | Met | Register creates a copy in the firm’s own Cloudflare account (register test) |
| Office PC keeps billing without internet | Met | The real Windows app test above |
| ₹0 running cost, Cloudflare free plan | Met | Nothing needs a paid plan; heavy jobs are spread across nights |
| Ask Stockwell helper, light on the server | Met | 150 questions a day; the fair share above |
| Email payment alerts | Met | Mail tests |
| Stockwell Lite (1 or 2 PCs, no cloud) | Met | The real Lite test above |
| 30-day rewind of the cloud books | Partly | Cloudflare keeps 30 days of history, but there is no button for it; a restore from backup covers the same need |
| Google Drive backup for firms that register themselves | Partly | Their office PC copy works; Drive needs a shared Google sign-in that is not built |
| Setup doable by a normal person with no developer | Partly | Register and the office PC link are step by step. A new firm still has to make a Cloudflare account and paste one key from a template |

## Choices settled in this round

These were left open on Dec 25. Each now follows the recommendation and can be changed later.

| Question | Chosen | Why |
| --- | --- | --- |
| Sales Overview: before or after returns? | After returns, with the returns shown | Matches the P&L and GSTR-3B |
| Share Ask’s daily questions per person? | An operator gets at most half; the last quarter is kept for the Owner | One person can no longer use up the Owner’s questions |
| Hide purchase cost from Billing operators? | No, keep it visible | They enter purchase bills, so hiding it in one report protects nothing |
| Books begin on 1 April by default? | Yes, as in Tally | A firm that starts mid-year sets Books begin from (F3); the message says so |
| Moving a whole year into the cloud takes about 10 nights on the free plan | Keep it; start new firms from opening balances | Moving faster needs the paid plan Debi declined |
| Cash going below zero | A warning with Save anyway, as in Tally | Unchanged |
| Half a piece (0.5 Pcs) on a bill | Still allowed | Needs a decimals setting on units; small, can come later |

## Questions for the CA

Debi can send this list as it is.

1. **Stock value.** Should closing stock be valued at the average cost of this year’s opening stock and purchases (as Tally does), or at the average since the books began?
2. **Profit at year end.** Is it fine to leave last year’s profit in the Profit & Loss A/c, as Tally does, or do you want it moved to the proprietor’s Capital with a journal?
3. **Late credit notes.** A credit note that reduces GST on a bill must be issued by 30 November of the next year (section 34(2)). Should Stockwell refuse, warn, or allow one after that date?
4. **Special GST cases.** Does the firm have any reverse charge (for example, freight paid to a transporter), cess, composition suppliers or exports? Stockwell does not handle these yet.
5. **Deleted bill numbers.** Staff cancel a bill that was given out, and it shows as cancelled in GSTR-1. A bill deleted before it was given out frees its number, as in Tally. Is that fine?
6. **Returns without a bill.** Damaged goods can be taken back on a credit note without naming the bill. Is that fine for GST?
7. **GST rate on a bill.** The Owner or a Manager may bill an item at another valid GST rate than its master; operators cannot. Is that fine?
8. **e-Way Bill limit.** It is set to ₹50,000 for goods moved inside Odisha. Please confirm.
9. **Books stored on Cloudflare** (a foreign company’s servers), with encrypted backups on Google Drive and GitHub. Is that acceptable for the firm’s records?

## Only a real check can confirm

- [ ] **Publish the Windows app release** (Debi), then check the download on the Windows page.
- [ ] **One real e-Way Bill upload** with an item whose HSN starts with 0 (ghee 0405 or masala 0910). The open-source evidence says text is right, but only the portal can settle it.
- [ ] **One real GSTR-1 upload** on the GST portal before switching off Tally.
- [ ] **One real TallyPrime import**: an export from the firm’s TallyPrime through Import from Tally, then compare the Trial Balance.
- [ ] **Alt+N and Alt+T in real Chrome and Edge** on the office PC (calculator and post-dated). They work in the test browser.
- [ ] **After the release:** install the new app on the office PC (send any waiting bills first), and each person who bills offline logs in online once.
