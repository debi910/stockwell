# Stockwell audit, fixes and Tally parity report

Nov 2, 2026 · Debi

## Summary

Stockwell 0.2 is ready for a trial run alongside TallyPrime. It is not ready to replace Tally until it has run side by side for a month. Four independent auditors reviewed it first and found over 70 problems, plus 35 missing features. Every feature on the missing list is now built (see Version 0.2 below). Three more testers then used it as an FMCG distributor, a pharma wholesaler and a dairy counter clerk, and every bug they found is fixed. 196 automated tests pass (175 checking the books, 21 driving the real screens with the keyboard).

The Tally check found a real mistake: Credit Note and Debit Note used the old Tally.ERP 9 keys. They now match TallyPrime. Six more TallyPrime voucher types and about 20 more TallyPrime keys were added. Delivery Note, Receipt Note, Memorandum, Reversing Journal and Payroll are still missing. They are listed under Still missing, with a plan for each.

## The council of four auditors

Each auditor worked alone and wrote its own report, so no auditor saw another's findings. Auditors 2 and 3 found problems by breaking the running app, and each finding came with a test that reproduces it.

| Auditor | What it checked | What it found | Worst finding |
| --- | --- | --- | --- |
| 1. Tally gaps | Stockwell against TallyPrime 7.x, checked against Tally help pages, CA and trader forums, and GST news | 35 missing features, ranked Must / Should / Later | Credit notes with no items (scheme claims, rate difference) were not possible |
| 2. Accounting and GST | Every voucher, report and GST file against the law and double-entry rules | 27 defects: 2 critical, 6 high, 13 medium, rest low | Nil-rated items reported as taxable in GSTR-1, and GST input credit taken on purchases from unregistered suppliers |
| 3. Reliability and security | Crashes, lost data, network access, logins, backups, the Windows app | 23 issues: 2 critical, 5 high, 9 medium, 7 low | A new install opened the books to anyone on the office Wi-Fi, and a print link carried the login token |
| 4. Usability | A Tally-trained clerk using it by keyboard only | 1 critical, 9 high and 12 medium issues, plus some low ones | After quitting a bill with Esc, Ctrl+A on the next screen still saved the thrown-away bill |

## What was fixed

Every critical and high finding is fixed, along with most medium ones. The fixes are in pull request [#1](https://github.com/debi910/stockwell/pull/1) (commits 7d08b73, beb913a, b834dbf, 29fa324 and a9dd48f).

**Books and GST**

- Stock can no longer go below zero by mistake. Batches are sold soonest-expiry first (FEFO), and expired batches are skipped.
- Credit and debit notes keep the GST rate of the original bill, even after a rate change.
- GSTR-1 now has the nil/exempt section (Table 8) and credit notes to unregistered buyers (cdnur). Table 13 has one row per number series and counts deleted numbers as cancelled.
- GSTR-3B now has 3.1(c), 3.1(e) and Table 5, and uses input credit in the legal order (s.49(5), Rule 88A). Only registered suppliers give input credit.
- Income and expense ledgers start each year at zero, as in Tally, so the Balance Sheet tallies across years.
- MSME late-payment interest is worked out bill by bill from the payment history. The report also says plainly that traders are often not covered by the MSME Act.
- GST 2.0 rates (5, 18, 40) are in, and the old 12 and 28 are kept for past bills.

**Never lose work, never crash silently**

- A screen that fails shows "Go back / Try again" instead of a blank window, and the problem is written to a log file.
- Esc on a half-typed voucher asks "Quit? Yes / No" as Tally does. Pressing Ctrl+A twice can no longer save two copies.
- A save that is retried after a network blip never makes a duplicate voucher.
- The books file is checked when it opens. Every backup is opened and checked after it is made. Backups keep the last 30 copies plus one per month for two years, and go to Documents\\Stockwell\\Backups if no folder is chosen.
- Restore is one button on the main PC, and it keeps a safety copy of the current books first.

**Security**

- Until the Owner's login exists, the books open only on the main PC itself, not over the network.
- Five wrong passwords lock that name for a minute, doubling up to 30 minutes. A login ends after 12 idle hours, and changing a password logs that user out everywhere.
- Print links use a one-minute, one-use pass instead of the login token. The printed bill page cannot run any script.
- The Windows app was upgraded to Electron 45 (the old version had known security holes). Its windows are sandboxed, and only Stockwell's own pages can use its file and print functions.

## Tally parity, key by key

This was checked against Tally's own [keyboard shortcuts page](https://help.tallysolutions.com/keyboard-shortcuts-tally-prime/) and its [groups and ledgers page](https://help.tallysolutions.com/ledgers-and-groups-in-tallyprime/). Before this check, Credit Note and Debit Note were on Ctrl+F8 and Ctrl+F9. Those are the old Tally.ERP 9 keys; in TallyPrime they open Sales Order and Purchase Order. That is now fixed.

**Voucher types and keys**

| TallyPrime voucher | Key | In Stockwell |
| --- | --- | --- |
| Contra, Payment, Receipt, Journal | F4, F5, F6, F7 | Yes, same keys |
| Sales, Purchase | F8, F9 | Yes, same keys |
| Credit Note | Alt+F6 | Yes (fixed today, was Ctrl+F8) |
| Debit Note | Alt+F5 | Yes (fixed today, was Ctrl+F9) |
| Sales Order, Purchase Order | Ctrl+F8, Ctrl+F9 | Yes (added today) |
| Rejection In, Rejection Out | Ctrl+F6, Ctrl+F5 | Yes (added today) |
| Stock Journal | Alt+F7 | Yes (added today) |
| Physical Stock | Ctrl+F7 | Yes (added today) |
| Delivery Note, Receipt Note | Alt+F8, Alt+F9 | Not yet. The key shows a message saying so |
| Memorandum, Reversing Journal, Optional | via F10 | Not yet |
| Payroll, Attendance | Ctrl+F4 | No. The firm runs payroll outside Tally? To confirm |
| List of all voucher types | F10 | Yes (added today) |

**Other keys staff use daily**

| Key | What it does in TallyPrime | In Stockwell |
| --- | --- | --- |
| Ctrl+A | Accept (save) | Yes |
| Esc | Back; asks before throwing away typed work | Yes |
| F2 / Alt+F2 | Change date / change period | Yes (Alt+F2 fixed today, was F2 in reports) |
| F3 | Company | Yes (opens company settings) |
| Alt+C | Create a master from inside a voucher | Yes |
| Alt+G, Ctrl+G | Go To any report, voucher or master | Yes (added today) |
| Alt+D | Delete a voucher | Yes (added today, Owner only) |
| Alt+X | Cancel a voucher | Yes |
| Alt+2 | Duplicate a voucher | Yes (added today) |
| Ctrl+D | Remove the line the cursor is on | Yes (added today) |
| Ctrl+P | Print the current voucher | Yes (was Alt+P, which still works) |
| Ctrl+Alt+W | WhatsApp the current voucher | Yes (was Alt+W, which still works) |
| Ctrl+Q | Leave the screen; quit on the Gateway | Yes (fixed today, was log out from anywhere) |
| Alt+F1 / Alt+F5 | Detailed / condensed view | Partly: Alt+F1 toggles in the Balance Sheet and P&L |
| Ctrl+E, Alt+E | Export the report | Not yet (planned: Excel export on every report) |
| Ctrl+H | Change voucher mode (item / accounting invoice) | Not yet (needed for credit notes with no items) |
| Ctrl+I, Alt+S, Ctrl+O | More details, stock query, related reports | Not yet |
| Alt+R, Ctrl+R | Repeat narration from the last voucher | Not yet |
| Ctrl+T, Ctrl+L | Mark post-dated, mark optional | Not yet |
| Ctrl+N | Calculator | Not yet |
| Page Up / Page Down | Previous or next voucher while altering | Not yet |
| F11, F12 | Features, configure screen | No; Stockwell keeps these in Company settings |

**Built-in masters**

- Groups: all 28 of TallyPrime's groups (15 primary, 13 sub-groups) under the same parents. Two names were spelled differently and now match Tally exactly: Branch/Divisions and Misc. Expenses (ASSET).
- Ledgers: Tally creates only Cash and Profit & Loss A/c. Stockwell also creates Sales, Purchase, CGST, SGST, IGST and Round Off so billing can start on day one. Profit & Loss A/c shows in the Trial Balance and Balance Sheet as in Tally.
- Units: Pcs, Box, Case, Kg, Ltr and Pkt, with their GST UQC codes. Tally creates none.

The Gateway's menu wording follows TallyPrime: Masters (Create, Alter, Chart of Accounts), Transactions (Vouchers, Day Book), Utilities and Reports. Tally's help site does not publish the menu's hot letters, so those need checking on a real TallyPrime screen.

## Version 0.2 (3 Nov): the rest of Tally, and three business test runs

Every feature on the Must and Should lists is now built. Here is what was added:

- **Credit and debit notes with no items** (Ctrl+H accounting mode), for scheme claims and rate-difference notes. They keep the original bill's HSN and GST rate.
- **Extra lines on a bill**: freight, packing, trade and cash discount, TCS. Each one can count in the taxable value or be added after tax. The round off on a purchase can be typed to match the supplier's bill.
- **Alternate units**: type "2 case" and it bills 48 pcs at the case rate.
- **Price levels** (for example Retail and Wholesale) on the party and the item.
- **Godowns**, with a godown column on bills and a Godown Summary.
- **Delivery Note** (Alt+F8) and **Receipt Note** (Alt+F9), and bills made against an order or note. Stock moves only once, and the bill must match the note.
- **Credit limit** and **block when overdue**. The owner can save anyway; the operator is told to ask.
- **Cheques**: post-dated cheques (Ctrl+T) and a register, cheque bounce (Alt+B) that reopens the bills, and bank reconciliation with bank dates.
- **GST**: rates with an applicable-from date and a bulk rate change, quarterly QRMP with IFF, and GSTR-2B matching of purchase bills.
- **Registers and reports**: sales, purchase and note registers, sales by beat, salesman, party or item, scheme claims (free goods), pending orders, and a TDS register.
- **Optional vouchers** (Ctrl+L), **Memorandum** and **Reversing Journal**.
- **Tally's other keys**: Ctrl+I more details, Alt+S stock query, Ctrl+R/Alt+R narration, PgUp/PgDn, Alt+I and Ctrl+D lines, F11 features, F12 configure, Ctrl+E export to Excel, Ctrl+N calculator.
- **Tally migration** now also brings pending bills (bill-wise), batches with expiry and MRP, and stock in other godowns.

### Three business test runs

Three independent testers each ran the app as a different business, with random but realistic work. They found real bugs, and all of them are now fixed. Each fix has a test that fails without it.

| Tester | How they tested | Bugs found | Worst ones |
| --- | --- | --- | --- |
| FMCG distributor (like Knopff) | A full month through the books: schemes, van godown, freight, cases, bounces, PDCs, QRMP | 26 | A receipt could not be set against an opening or Tally bill. A back-dated sale could leave later bills selling stock that was gone. A bill against a delivery note could bill more than was delivered. |
| Pharma wholesaler | Batches, expiry and MRP, rate changes, IGST, returns, TDS, bank reconciliation, Tally import | 21 (many the same as above) | A picked batch could be oversold. A date like 31 September was saved and then missing from GSTR-1. The TDS register added up wrongly. A reprint showed a later MRP. |
| Dairy and kirana counter clerk | Every screen and key in a real browser at 1366x768, as Owner and as Billing operator | 13, plus keyboard-flow issues | Ctrl+Q threw away a filled bill without asking. The cursor got lost after pop-ups and Ctrl+D. Enter got stuck in two forms. A journal's second line did not balance itself as Tally's does. |

Stock is now checked on every date, not just the bill's date, so no change (new, altered, cancelled or deleted) can leave stock below zero on any day. Bad input anywhere now gives a clear message, never a crash.

### Where it still differs from Tally

- The screens follow Tally's layout, keys and words, with Stockwell's own logo, font and colours. It is close to Tally, not a copy.
- Tally lets you alter a Group or Unit from the Alter menu; in Stockwell you can create them but not yet alter them.
- Old vouchers are not brought over from Tally. Masters, opening balances, pending bills and batches are. The plan is to start Stockwell on the 1st of a month.
- The TDS register lists what was deducted; it does not work out TDS for you.
- Payroll is not in Stockwell.
- A Billing operator can still see stock value and bank balances. Tell me if that should be hidden.

## Testing

All 196 automated tests pass, and the tests run on every push. The Windows installer builds on GitHub.

| Test set | Count | What it proves |
| --- | --- | --- |
| Core | 12 | Money in paise, GST rate maths, Indian date entry, financial years |
| Books and GST (API) | 94 | Every voucher type and feature, stock and batch rules, GSTR-1 and GSTR-3B files, MSME interest, logins, backups, Tally import |
| Business test runs | 69 | The distributor and pharma testers' scenarios, kept as permanent tests |
| Screens, driven by keyboard in a real browser | 21 | A full billing day, delivery note then bill, freight, calculator, the clerk's keyboard flow, logins |
| Windows installer build | 1 | The app packages and installs on Windows (GitHub Actions) |

**Fixed from the usability audit:** a quit bill could still be saved with Ctrl+A on the next screen. Expiry dates typed key by key turned into wrong dates. An expired batch could be picked and sold. F2 then Enter on the Gateway also opened a menu. F2 did not change the date of the voucher being entered. The Trial Balance total did not equal its rows. Journal started on Cr. Enter at the end of a bill saved with no Accept prompt.

**Not yet tested on real systems:** uploading the GSTR-1 and e-Way Bill files to the government portals, importing from your real TallyPrime, and two real PCs on the office network. Steps 4 to 7 below cover these.

## What you should do next

Run Stockwell next to TallyPrime for one full month before relying on it. Do not let the Tally subscription lapse until that month matches.

1. **Install it on the main PC.** Download the Windows installer from the latest successful build on [pull request #1](https://github.com/debi910/stockwell/pull/1) (Checks tab, then windows-installer, then Artifacts). On first start, choose "This is the main PC".
2. **Set up the company** with F3: GSTIN, address, UPI ID, bank details. Choose a backup folder on a pen drive or a Google Drive folder, not the same disk.
3. **Create the Owner login** in Settings, then Users. Until you do, the second PC cannot open the books, which is on purpose.
4. **Bring in the masters from Tally.** In TallyPrime, export Masters as XML (Alt+E), then in Stockwell use Import from Tally. Check that the Trial Balance opening totals match Tally's.
5. **Connect the second PC.** Install Stockwell there, choose "Second PC" and type the main PC's address, which is shown on the main PC's status bar.
6. **Enter the same bills in both for a month.** At month end, compare the Trial Balance, stock summary and GSTR-1 totals. Send me any difference, even a small one.
7. **Have your CA look at one month** of Stockwell's GSTR-1 and GSTR-3B files before anything is filed from Stockwell.
