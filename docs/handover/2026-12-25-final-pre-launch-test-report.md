# Stockwell final pre-launch test report

Dec 25, 2026 · Debi

## Result

Four independent tester agents tested PR 11’s code (everything not yet live) on a local practice copy. They found **56 problems: 1 critical, 7 high**, the rest medium and low. All clear bugs are now fixed in [PR 12](https://github.com/debi910/stockwell/pull/12). After the fixes, the type check and the full test suite pass on the PC server, the Cloudflare driver and a local Stockwell Cloud, except 9 tests left red on purpose because they wait on a decision from Debi or a CA. Nothing touched Knopff’s live site, and the firm’s real Tally data was not used.

## What was tested

| Area | How | Found |
| --- | --- | --- |
| A new firm, from Register to its first month | Register wizard, first login, users and roles, forgot password, backups, email alerts, Ask Stockwell, a first week of bills, phones | 17 (2 high) |
| A full year of books and GST | About 4,950 sales from Apr 2026 to Mar 2027 plus year-end, checked against beancount (an independent accounting tool), 300 random property tests, GSTR-1 checked against GSTN’s offline-tool spec | 10 (no high) |
| Data safety | Upgrade from the live version (PR 7) on the same data, backup and restore, Tally import and export, the office PC offline | 13 (1 critical, 4 high) |
| Every screen on every device | 75 screens by keyboard like Tally staff, accessibility (axe-core), speed (Lighthouse), laptops at 125% and 150%, phones, slow internet, printing | 16 (no high) |
| Security scans | Gitleaks (no real secrets in the repo), npm audit (shipped packages clean after a hono update), Semgrep community rules (nothing real) | 0 |

**What held up:** the accounts are right to the paisa all year (beancount agrees with every ledger at every month end), PC and cloud give identical reports, and the upgrade from the live version kept every book, login, setting and backup. No screen crashed. A bill saves in under 0.15 s with 2,000 parties and 5,000 items, and going offline or a lost reply never made a double or lost bill.

## The most serious problems, now fixed

- **Critical:** on the office PC, a bill made after a refused bill could be printed with the same number and never sent, so it was lost. Fixed.
- Office PC bills could be kept aside as unconfirmed after a Windows app restart, for a new user, or for bills waiting during the upgrade. Fixed: the PC asks to log in again before billing, and keys reach it within a minute.
- The Windows app’s memory grew with every bill (5.6 GB after 3,000 bills). Fixed.
- Payment reminder emails could go out 2 or 3 times. Fixed.
- A firm that closed the Register page early needed a developer to finish. Fixed: Register can give a new setup key.
- GSTR-3B asked for cash already covered by last month’s input credit. Fixed.
- Backups of a year were going to pass Google Drive’s 5 MB limit. Fixed.

## Waiting on Debi

1. **Restoring a whole year into a new Cloudflare account takes about 10 nights** on the free plan. The office PC keeps billing meanwhile. Choices: accept it, or pay for one month of Workers Paid ($5) only if a disaster ever happens.
2. **Ask Stockwell’s 150 questions a day are shared by the whole firm**, so one operator can use them all. Split per person?
3. **Billing operators can see purchase cost** in Stock Summary. Hide it?
4. **Sales Overview shows sales before returns.** Show it after returns?
5. **Firms that register on the front page cannot use Google Drive backup** yet (Google needs each address registered). The front page no longer promises it. A proper fix through the console is possible later.
6. **A firm starting mid-year:** books start on 1 April by default. Keep that?

## Waiting on a CA

- Stock value: average of each year’s purchases (Tally style), or of all purchases since the books began (now)?
- Should there be a Profit & Loss A/c ledger to move last year’s profit into Capital?
- Refuse a credit note that cuts GST on a bill after 30 November of the next year (s.34(2))?
- Plus the earlier list: reverse charge, cess, composition and exports are not supported.

## Before staff use it

- Update the office PC’s Windows app together with the cloud, and send any waiting offline bills first.
- Try Alt+N (calculator) and Alt+T (post-dated) in a real Chrome and Edge. Browsers keep Ctrl+N and Ctrl+T, so these are new browser keys.
- Run one real export from the firm’s TallyPrime through the import and compare its GSTR-1 with Tally’s.
- Update the staff manual: Alt+N and Alt+T in the browser, a blank form after saving a new master, A5 bill paper, owners on phones go to the phone page.

## Detailed reports

In the project files: reviews/final-dec25/newfirm.md, books.md, data.md and screens.md, with 150 screenshots in reviews/final-dec25/screens/.
