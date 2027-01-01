# TallyPrime: Features, Mechanism and Data Guide

Nov 2, 2026 · Debi

## Summary

TallyPrime is a desktop accounting and business-management program from Tally Solutions. It records every transaction once, as a voucher posted to ledgers and stock items. It then works out all books, stock positions, GST returns and financial statements from those vouchers whenever you open a report. The latest version is Release 7.2 (October 12, 2026).

This guide covers three things: what the software can do, how it works inside, and what data a business must enter to run it.

## Feature list

TallyPrime's features fall into twelve areas. The 7.x releases added the items in the last row.

| Area | What it includes |
| --- | --- |
| Accounting | Double-entry books; 28 built-in account groups; ledgers; voucher types (sales, purchase, payment, receipt, contra, journal, debit and credit notes); bill-wise tracking of receivables and payables with credit periods and interest; cost centres and cost categories; budgets and scenarios; multi-currency with forex gain or loss; post-dated vouchers; optional (memo) vouchers |
| Inventory | Stock items, groups and categories; units of measure, including compound units; godowns (locations); batches with manufacturing and expiry dates; stock valuation methods such as FIFO and average cost; price lists and discounts; reorder levels; purchase and sales orders; delivery and receipt notes; job work; bills of materials and manufacturing journals |
| GST | GST-compliant invoices; HSN/SAC codes and tax rates set on items or ledgers; e-Invoice (IRN and QR code); e-Way Bill; GSTR-1, GSTR-3B, GSTR-9 and CMP-08; GSTR-2A and 2B reconciliation; the Invoice Management System (IMS); reverse charge; filing returns online from inside Tally |
| TDS and TCS | Deduction and collection in vouchers; challans; quarterly returns (Forms 138, 140, 143 and 144 under the Income Tax Act 2025); validation for the FVU tool |
| Payroll | Employees and pay heads; attendance; salary processing; PF, ESI, professional tax and gratuity; payslips |
| Banking | Bank reconciliation; cheque printing; payment and deposit slips; Connected Banking with live bank statements; PrimeBanking online payments |
| Reports | Balance Sheet, Profit and Loss, Trial Balance, Day Book, Cash Flow and Funds Flow; ratio analysis; ledger and outstanding reports; stock summary, ageing and movement analysis; Schedule III statements; drill-down from any total to the voucher behind it |
| Printing and sharing | Invoice print templates; email and WhatsApp sharing; export to Excel, PDF, XML and JSON |
| Security and audit | User roles and passwords; TallyVault encryption; Edit Log, which keeps a history of changes to vouchers and masters; voucher locking by period |
| Data management | Splitting a company by financial year; backup and restore; scheduled auto-backup to TallyDrive or a local drive; repairing data; migration from older releases |
| Access and connectivity | Gold multi-user over a LAN; remote access and TallyPrime Cloud Access; browser access to reports; integration through ODBC, XML or JSON; TDL customisation |
| New in 7.0 to 7.2 | SmartFind search across companies; auto backup; PrimeBanking; Docs by Ira and TallyIra AI tools; auto wrap text; OAuth email; longer GST, e-Invoice and e-Way Bill logins; tobacco MRP-based GST; GSTR-9 export; UAE e-Invoicing |

## How it works

Tally stores two kinds of record, masters and vouchers. Every report is worked out from the vouchers when you open it, so there is no separate posting or closing step.

*Diagram: Every report is worked out from your vouchers (how TallyPrime turns entries into reports)*

TDL defines every screen, report and print layout\
Masters (set up once) · Groups, ledgers, items\
Vouchers (daily) · Sales, payments, journals\
Company data folder · One folder per company · Shared by Gold users\
Reports · Books, stock, P and L, GST\
GST and TDS returns · Sent to government portals\
Other software · XML or JSON on port 9000, ODBC

You enter masters once and vouchers every day. Tally keeps both in the company folder and builds every report, return and data feed from them.

1. **Company data.** Each company is a numbered folder, such as 10000, inside the Tally data folder. TallyPrime's own database is kept in that folder. Several companies can be open at once, and Gold users on a LAN share the same folder.
2. **Masters.** Masters are the fixed lists: account groups, ledgers, stock items, units, godowns, cost centres, voucher types, employees and tax settings. A ledger belongs to a group, such as Sundry Debtors or Indirect Expenses. That group decides where the ledger appears in the Balance Sheet or P&L.
3. **Vouchers.** A voucher is one transaction, such as a sale, payment or journal. It debits and credits ledgers, which must balance, and it can also move stock items in or out of a godown. GST, TDS and bill references are recorded on the same voucher.
4. **Reports.** Every report is computed from the vouchers. Change one voucher and every report updates straight away. Press Enter on any figure to drill down to the vouchers behind it.
5. **Statutory engine.** Tax ledgers and the HSN and rate details on masters let Tally calculate GST and TDS on each voucher. It then builds returns, e-Invoice JSON and e-Way Bills from those vouchers and exchanges them with government portals over the internet.
6. **TDL layer.** The screens, reports and print formats are defined in Tally Definition Language (TDL). Partners write TDL add-ons to add fields, reports or invoice layouts without changing the core product.
7. **Integration.** TallyPrime can act as an XML or JSON server on a local port, which is 9000 by default, and as an ODBC data source. Other software can then read or post data while Tally is running.
8. **Licensing and users.** Silver allows one user and Gold allows any number of users on a LAN, with record locking. TallyPrime Server suits large teams who need high concurrency. Remote and cloud access are add-on services that need an active TSS.

## Data you need to run it

You set up the company and its masters once and carry forward opening balances. After that, the only daily work is entering vouchers.

| Stage | Data to enter | Examples |
| --- | --- | --- |
| 1. Company | Name, address, state, financial year start, books start date, base currency, password | Ram Traders, Kolkata, April 1, 2026 |
| 2. Features (F11) | Which modules to turn on | Inventory, GST, TDS, payroll, cost centres, multi-currency, bill-wise tracking |
| 3. Statutory details | GSTIN, registration type, e-Invoice and e-Way Bill credentials; TAN and deductor details; PF and ESI codes | 19ABCDE1234F1Z5 |
| 4. Ledgers | One ledger for each customer, supplier, bank, expense, income, tax and capital account, each under its group, with GSTIN, state and credit period for parties | Customers under Sundry Debtors; CGST/SGST/IGST under Duties & Taxes |
| 5. Inventory masters | Units, stock groups, stock items with HSN code, GST rate and price, godowns, batches if used | Item: 5 kg rice bag, HSN 1006, 5% |
| 6. Opening balances | Closing balances from your old books: ledger balances, outstanding bills, opening stock quantity and value, bank balances | Debtor A owes ₹40,000 on Bill 112 |
| 7. Payroll masters (if used) | Employees, pay heads, salary structures, attendance types | Basic, HRA, PF 12% |
| 8. Daily vouchers | Sales and purchase invoices, payments, receipts, contra entries, journals, credit and debit notes, stock journals | Sales invoice to Debtor A |
| 9. Periodic tasks | Bank reconciliation, GST and TDS return filing, payroll runs, year-end split or carry forward, backups | GSTR-1 by the 11th of each month |

Tally can import existing masters and opening data from Excel, XML or JSON, which saves retyping when you move from another system.

## Data and rules behind its calculations

Most tax logic, such as deciding between IGST and CGST plus SGST, is built into Tally. Most rates are entered by you. Tally fetches only portal-issued data, such as IRNs, e-Way Bill numbers and GSTR-2B.

**GST**

| Data or rule | What it drives | Where it comes from |
| --- | --- | --- |
| GST rates (0.25% to 40%) and cess rates | Tax on each line of an invoice | You. Set on the company, stock group, item or ledger, each with an "applicable from" date. Tally does not ship a rate list. |
| HSN/SAC codes | Invoice details, HSN summary in GSTR-1 and GSTR-9 | You. Tally checks the code's format and length (7.1). |
| List of states and GST state codes | Place of supply, and the first 2 digits of a GSTIN | Built in |
| Choosing IGST or CGST plus SGST | Interstate sales get IGST; sales within your state get CGST plus SGST | Built-in logic. It compares your state with the party's state or the place of supply. |
| Taxability type (taxable, exempt, nil-rated, non-GST) and supply type (goods or services) | Whether tax applies, and which return table the sale goes in | You choose it on each item or ledger. The rules are built in. |
| Reverse charge | Tax payable by you on purchases instead of the supplier | You mark it on the ledger or item. The liability and return entries are built in. |
| Cess valuation (on value or per quantity) | The cess amount | You enter the rate. The calculation methods are built in. |
| Tax-inclusive MRP (tobacco) | The taxable value worked back from MRP | Built in from 7.1 |
| Rounding | Invoice total rounded up, down or to the nearest unit | You create a round-off ledger and choose the method. The arithmetic is built in. |
| Return formats (GSTR-1, 3B, 9, CMP-08) | How vouchers are grouped into return tables and JSON | Built in, and updated with each release |
| GSTR-2A/2B, IMS and party GSTIN details | Matching your purchases with suppliers' filings, and auto-filling party names and addresses | Fetched from the GST portal |
| e-Invoice JSON schema | The invoice fields sent for e-Invoicing | Built in, following the government (NIC) e-Invoice format |
| IRN, acknowledgement number and signed QR code | Printed on the e-Invoice | Fetched from the Invoice Registration Portal |
| e-Way Bill data and number | Transport document for goods | You supply distance, vehicle and transporter details; the format is built in. The EWB number comes from the NIC portal. |
| Portal login credentials | Online filing, e-Invoice and e-Way Bill | You enter them. The session lasts up to 30 days from 7.2. |

**TDS and TCS**

| Data or rule | What it drives | Where it comes from |
| --- | --- | --- |
| Nature of payment (section), default rates and thresholds | When to deduct and how much | Built in, and updated with releases. You can override them. |
| Deductee type, PAN and lower-deduction certificates | Rate applied, including the higher rate for a missing PAN | You enter them on the party ledger. The rule is built in. |
| Return forms 138, 140, 143 and 144, plus FVU validations | Quarterly return files | Built in from 7.1 |

**Payroll**

| Data or rule | What it drives | Where it comes from |
| --- | --- | --- |
| PF and EPS, ESI | Employee and employer contributions | Built-in statutory pay heads with the standard rates and wage ceilings. You enable them and enter registration codes. |
| Professional tax slabs | PT deducted each month | You enter the slabs for your state |
| Pay heads, salary structures, attendance and gratuity slabs | Gross pay, deductions and net pay | You |

**Other calculations**

| Data or rule | What it drives | Where it comes from |
| --- | --- | --- |
| Stock valuation method (FIFO, average cost and others) | Closing stock and cost of goods sold | You choose it per item. The methods are built in. |
| Exchange rates | Foreign currency entries and forex gain or loss | You enter them. Tally does not fetch rates. |
| Interest rates and credit periods | Interest on overdue bills and ageing | You enter them on the ledger |
| Bank statements | Bank reconciliation | Fetched through Connected Banking for supported banks, or imported by you |
| Financial year, account groups and their place in the statements | Balance Sheet, P&L and Schedule III layout | The 28 groups are built in. You set the financial year. |

Rates and thresholds change by notification, so check the "applicable from" dates after each Budget or GST Council meeting. This section is based on how TallyPrime generally works and on the 7.x release notes. Field names and defaults vary slightly by release.

## Sources and caveats

The 7.x features come from Tally's official release notes. The rest of the feature list and the explanation of how Tally works come from Tally's own product pages and from general knowledge of the product, not from one complete official list. Exact menus and limits can differ between releases.

- [TallyPrime 7.2 release notes](https://help.tallysolutions.com/release-notes-tallyprime-7-2/)
- [TallyPrime 7.1 release notes](https://help.tallysolutions.com/release-notes-tallyprime-7-1/)
- [TallyPrime 7.0 release notes](https://help.tallysolutions.com/release-notes-tallyprime-7-0/)
- [TallyPrime features (Tally Solutions)](https://tallysolutions.com/tally/features-of-tallyprime/)
- [Why businesses choose TallyPrime (Tally Solutions)](https://tallysolutions.com/business-guides/why-businesses-choose-tallyprime/)
