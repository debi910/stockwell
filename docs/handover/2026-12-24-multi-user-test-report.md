# Stockwell multi-user test report

Dec 24, 2026 · Debi

## Result

Four independent test agents drove Stockwell’s real screens click by click. Each person had their own browser: Owner, Manager and two Billing operators. The agents ran **143 tests** and found **28 bugs**. All 28 are fixed in [pull request 8](https://github.com/debi910/stockwell/pull/8), which is not live yet. After the fixes, every test passes, including all the older test suites.

The billing itself held up well. When people billed at the same time, no bill was lost, doubled or overwritten, and the numbering stayed clean. The evening totals matched what the team typed: Sales Overview, Day Book, Outstandings, stock, GST and the edit log.

## What each agent tested

| Agent | What it covered | Tests | Bugs |
| --- | --- | --- | --- |
| Roles | Creating staff, what each role sees and can do, attempts to gain more rights, switching a login off or changing its password mid-work, forgotten password | 65 | 10 |
| Together | 2 to 4 people in one company at the same moment: same bill, same party, stock running out, deletes and renames mid-entry, settings, server restart | 20 | 6 |
| Companies | Several companies, one person in some companies only, office PC link code and billing without internet, office-network (LAN) mode | 26 | 9 |
| Business day | A full day for a Bhubaneswar distributor: purchase, 20 counter bills, returns, receipts, fixes, evening checks, then back-dated days | 32 | 3 |

## The serious bugs (now fixed)

- **Role box did nothing:** on Users and passwords, changing someone’s role showed “Saved” but the role stayed the same.
- **Logins in several companies:** switching off a person or changing their password worked in one company only. The old password still opened the others.
- **Company settings overwritten:** a Manager saving F3 could wipe the GSTIN, bank details and GST lock date that the Owner had set. F11 had the same flaw.
- **Two office PCs without internet:** both could give a bill the same number. One of those bills never reached the books.
- **Offline bill lost:** a bill made offline disappeared if its maker’s login was switched off online in the meantime.
- **Company names visible without a login:** anyone could list the firm’s company names, and another firm’s too.

## What changed for staff

- **Change my password:** everyone, Billing operators too, can now do it from the Gateway (M) or Alt+G. It asks for the current password, and the new one is typed twice.
- **One login for the whole firm:** switching a login off, or giving it a new password, now applies in every company. Roles are still set per company.
- **Switched-off logins:** a person whose login is switched off is now told so, instead of “wrong password”.
- **Switching company:** if a bill is half typed, Stockwell asks before opening another company.
- **Office PC bill numbers:** each office PC now has its own letter in its offline numbers, for example SXA/2026-27/1.
- **Offline entries checked:** an entry that comes up from the office PC is kept aside as an optional voucher for the Owner to check if it is dated more than 7 days back or has a number from outside the office PC’s own series.
- **Keys and messages:** Alt+D works again on the ledger and item alteration screens. Several messages were made plainer.

## Not tested

- Switching the main PC: this runs only inside the Windows app.
- Two-step login and the emailed password code: the code needs the firm’s Gmail to be connected.
- Real-time expiry of the office PC link code: the 15-minute limit was checked, but the agents did not wait it out.

## Detailed agent reports

Each agent’s full report, with click-by-click steps for every bug, is in the project files under reviews/multiuser-dec24/: roles.md, together.md, companies.md and day.md.
