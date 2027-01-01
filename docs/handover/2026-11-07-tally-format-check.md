# Stockwell and TallyPrime: format check

Nov 7, 2026 · Debi

Stockwell reads and writes TallyPrime's own XML format, and after this round of fixes it handles every real-world case the independent audit raised. The one thing no test here can prove is that a real TallyPrime 6.1 accepts our export files without errors, so that needs one check on the office PC (last section).

TallyPrime's data folder (the `.1800` files) is a private binary format that Tally does not publish. No outside program can read it directly, so Stockwell reads Tally data the two supported ways: live from TallyPrime's XML server on port 9000, or from Alt+E XML export files. This is the same approach used by the best-known open-source Tally extractor, tally-database-loader.

## What already matched Tally

The audit confirmed these parts were right before any fixes.

- **Storage.** Each company has its own numbered folder starting at 100000, the same numbering TallyPrime 3.0+ uses.
- **Requests to TallyPrime.** The masters, Day Book and company-list requests use Tally's documented XML forms. The company is chosen by name, and dates are sent as YYYYMMDD.
- **Signs.** Tally writes a debit as a negative amount, and Stockwell turns this the right way round for openings, vouchers and bills.
- **Invoices.** The Sales or Purchase ledger is read from inside each item line, as Tally keeps it.
- **Stock details.** Free quantity comes from actual vs billed quantity, and godown, batch and expiry are read per line. A bill made against a delivery note does not move the stock twice.
- **Opening bills, GST ledgers and voucher types.** Pending bills come in bill by bill, GST ledgers come in by duty head, and custom voucher types (e.g. "GST Sales") are traced to their parent type.
- **Repeat imports.** Cancelled and optional vouchers are kept but left out of balances. Importing again never doubles anything.
- **Export files.** The envelope, date format, `&#4; Applicable` / `&#4; Any` markers and stock journal layout all follow Tally's own Alt+E output.

## What the audit found and what was fixed

All critical, high and medium findings are fixed in version 0.4.1 (commit ffb581a), and each one has a test. Totals: 221 server tests and 36 screen tests pass.

| Severity | What went wrong with real Tally data | Now |
| --- | --- | --- |
| Critical | Items entered in "voucher mode" (under the ledger line) never entered stock | Read, and stock moves |
| Critical | Payroll vouchers were silently dropped, so salary postings were lost | Come in as journals; attendance is listed as left out |
| Critical | Tally's Profit & Loss A/c opening (earlier years' profit) was dropped, so the opening trial balance was off | Kept in "Profit & Loss A/c (brought forward)" under Reserves & Surplus |
| High | A foreign-currency amount crashed the import | Read at its rupee value; reading an amount can no longer fail |
| High | One bad month stopped every later month | Each month runs on its own; failed months are listed and retried on the next import |
| High | Main groups made in Tally were lost, and their ledgers went to Suspense with no message | Created with Tally's nature (income, expense, asset or liability); any Suspense placement is listed |
| High | Renamed built-in groups (e.g. Sundry Debtors renamed "Trade Receivables") lost bill-wise and debtor handling | Mapped to Stockwell's own group |
| High | Vouchers altered or deleted in Tally were never updated by a catch-up import | Altered ones are brought in again; deleted ones are taken out (with a guard if Tally sends an empty Day Book) |
| High | Post-dated vouchers after today were never asked for | Asked for up to the end of the financial year |
| Medium | Compound units ("1 Box 5 Pcs") were read as 1 | Counted in the smallest unit (15 Pcs) |
| Medium | A rate per Box was applied to a quantity in Pcs | Rate kept per base unit |
| Medium | The 2017 GST rate was taken instead of the Sept 2025 one; old GSTIN and address too | The entry in force today is used, and rate history is kept |
| Medium | Godown-wise opening stock (items without batches) all landed in Main Location | Placed in the right godowns |
| Medium | Small format gaps: both ledger lists added up, several sales ledgers, request encoding, books start date from files | All fixed |
| Export | Batch switches, unit decimals, dated GST and GSTIN tags, Tally's own P&L ledger, invoice layout, delivery-note tracking, cancelled vouchers, made-up GUIDs | All written the way TallyPrime 3.0+ writes them |

Still not carried across, as before: cost centres and GST cess. Balances are not affected.

## What still needs a real TallyPrime test

The tests use Tally-shaped XML written by hand. Only the office's TallyPrime 6.1 can confirm three things. Does its Day Book include memo and post-dated vouchers? Does it accept our export files on Alt+O? Does it link delivery notes to their invoices after an import?

A 20-minute check on the office PC settles all three:

1. In TallyPrime, open one real company and press Alt+E > Masters (XML), then Alt+E > Day Book for one month (XML).
2. In Stockwell, use Import from Tally (I) with those files. Then compare its Trial Balance and Stock Summary with Tally's for that month.
3. In Stockwell, use Export to Tally (X). In TallyPrime, create a scratch company, and import Masters.xml and then DayBook.xml with Alt+O.
4. Send me the import summary Tally shows (Created / Errors) and its Tally.imp log if there are errors. I will fix anything it reports.

Sources: the audit used TallyPrime help pages and the field list of [tally-database-loader](https://github.com/dhananjay1405/tally-database-loader).
