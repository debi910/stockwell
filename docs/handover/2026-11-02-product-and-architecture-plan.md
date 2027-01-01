# Product & architecture plan: Tally-class accounting app for Indian SMEs

Nov 2, 2026 · Debi

## Summary

We build an original, offline-first accounting app for Indian small businesses that matches TallyPrime's books, stock and GST features and adds what Tally lacks: getting paid. Bills go out on WhatsApp, money comes in on UPI and matches itself to invoices, udhaar and MSME overdues are tracked, and the CA works in the same books.

- **Build approach:** our own TypeScript ledger core, with government GST APIs bought from a licensed GSP. ERPNext is faster to full compliance but cannot run offline or feel right on a phone.
- **Stack:** React Native for Android, Tauri for Windows, React for web, SQLite on each device synced to Postgres in an India region.
- **MVP (about month 8):** GST billing and returns, books, basic stock, khata, WhatsApp and UPI collection, MSME overdue alerts, CA invite, English and Hindi.
- **Full Tally parity (about month 24):** e-Invoice, e-Way Bill, TDS, payroll, manufacturing, multi-currency and Tally import arrive in Phases 2 and 3.
- **Next step:** Debi answers the seven decisions at the end of this plan; no code starts until the plan is confirmed and a repository exists.

## Revised plan: the distributorship edition (Knopff)

Debi is building this alone, for one FMCG distributor of Patanjali, Parag Milk Foods and ITC Sunrise masala, as a Windows app, as soon as possible, with no budget and no plan to sell it. This section replaces the team plan for now; the sections after it stay as the long-term vision.

| Topic | Original plan | Revised plan |
| --- | --- | --- |
| Users | Thousands of SMEs | One distributor's office |
| Platform | Android, Windows, web | Windows desktop only |
| Team and time | 3 to 4 engineers, MVP in 8 months | Claude writes the code; Debi runs the process, tests and approves; first usable version in about 6 to 8 weeks |
| Cloud and sync | Postgres server in India | None: the main office PC holds the SQLite database and serves it over the office network to the second PC; daily backup to a free Google Drive or OneDrive folder |
| GST filing | Paid GSP API | Free: the app exports JSON files that are uploaded on the government portals |
| WhatsApp | Paid WhatsApp API | Free: the app opens WhatsApp Desktop on the right chat with the bill PDF and message ready; paid API (about ₹0.14 a message with GST) only if fully automatic sending is ever needed |
| Cost | Hosting, APIs, team | ₹0 (VS Code, GitHub, Tauri, React, SQLite are all free) |

**Stack:** Tauri 2 with React and TypeScript for the Windows app, SQLite for the data, plain HTML print for invoice PDFs. Tauri keeps the installer small and runs well on older office PCs.

**Distributor features the generic plan lacked:**

- Company-wise (principal-wise) purchases, stock and margins
- Batches with MRP and expiry, with near-expiry alerts; important for Parag's short-life dairy
- Retailer billing with trade schemes, free quantity and cash discounts
- Beat or route and salesman on each retailer, with route-wise outstanding
- Sales returns, expiry and damage stock, and claims raised to each company
- e-Way Bill JSON for each load that needs one

**First version (weeks 1 to 8):** retailer, company and item masters (HSN, GST rate, MRP, batch); purchase entry; GST sales invoice with schemes; receipts; retailer outstanding and ageing; WhatsApp bill sharing and payment reminders; overdue alerts; batch stock with expiry alerts; day book; GSTR-1 and e-Way Bill JSON export; daily backup.

**Next (weeks 9 to 16):** Trial Balance, P&L and Balance Sheet; bank reconciliation; returns and company claims; beat and salesman reports; importing masters, opening balances and past vouchers from TallyPrime through its XML export, so Tally can run alongside until the new app is trusted.

**About the MSME late-payment alerts:** the legal MSME rules (15 or 45 days, interest, Section 43B(h)) protect a Udyam-registered micro or small supplier when its buyer is a business that must follow them. Most kirana retailers file on presumptive income, so 43B(h) seldom applies to them, and Patanjali, Parag and ITC are not micro or small suppliers. So the app will flag every overdue retailer bill by days and amount, and add the MSME interest figure only where a buyer is actually covered.

## GST connections explained

GST connections are the links between the billing app and three government websites. Everything they do can be done free by exporting a JSON file from the app and uploading it on the website; a paid GST Suvidha Provider (GSP) API only automates the upload.

| Connection | What it is for | When the firm uses it | Free way (our plan) |
| --- | --- | --- | --- |
| GST portal (gst.gov.in) | Filing returns: GSTR-1 lists sales, GSTR-3B pays the tax, GSTR-2B shows purchases your suppliers reported | Every month or quarter | App exports GSTR-1 JSON and a 3B summary; upload or type them on the portal. Download the GSTR-2B file and the app checks it against purchase entries so no input tax credit is missed |
| e-Way Bill portal (ewaybillgst.gov.in) | A permit number for moving goods by vehicle | Each bill sent by vehicle whose value is over ₹50,000 (some states set a different limit within the state) | App makes a bulk e-Way Bill JSON for the day's loads; upload it on the portal and type or import the e-Way Bill numbers back |
| e-Invoice portal (IRP) | Registers each B2B invoice and returns an IRN number and QR code that must be printed on the bill | Only if the firm's turnover has crossed ₹5 crore in any year; then for every bill to a GST-registered retailer | App makes e-Invoice JSON; upload it with the portal's free bulk tool and import the IRN and QR back to print |

The firm is below the e-Invoice turnover limit, so e-Invoice is not needed; only the GST portal and e-Way Bill matter.

**Name:** **Stockwell**, chosen by Debi on 2 Nov 2026 (repository `stockwell`).

**Still to confirm:** whether the firm is Udyam-registered, and which state it is in (for state GST and e-Way Bill limits). Answered: below the e-Invoice turnover limit, 1 to 2 PCs sharing one company, TallyPrime in use today, Claude codes and Debi administers.

## Feature parity scope

We match TallyPrime's twelve feature areas, but not all on day one. The MVP covers what a GST-registered trader or small manufacturer uses every week; payroll, TDS returns and multi-currency follow in later phases. The list comes from the [TallyPrime feature guide](https://claude.ai/artifact/W3tKgbyNJLqH9pgVoiNsRY).

| Area | MVP (Phase 1) | Phase 2 | Phase 3+ |
| --- | --- | --- | --- |
| Accounting | Double entry, standard Indian account groups, ledgers, all 9 core voucher types, bill-wise receivables and payables with credit days, day book, period lock | Cost centres, budgets, post-dated and memo vouchers, interest on overdue bills | Multi-currency with forex gain or loss, scenarios |
| Inventory | Items, groups, units, HSN, price lists, one or more godowns, FIFO and average cost, reorder level | Batches with expiry, sales and purchase orders, delivery and receipt notes, compound units | Bill of materials, manufacturing journal, job work |
| GST | Tax invoices with CGST/SGST/IGST auto-pick, reverse charge, credit and debit notes, GSTR-1 and GSTR-3B JSON, HSN summary | e-Invoice (IRN and QR), e-Way Bill, GSTR-2B and IMS reconciliation, direct filing via a GSP | GSTR-9, CMP-08, cess and MRP-based GST |
| TDS and TCS | TDS on purchase and payment vouchers | Challans and quarterly return files | Lower-deduction certificates, full return validation |
| Payroll | Not in MVP | Not in Phase 2 | Employees, pay heads, PF, ESI, PT, payslips |
| Banking | Bank and cash books, manual reconciliation, statement import (CSV, PDF) | Auto-match of bank and UPI lines, cheque printing | Live bank feeds through the Account Aggregator framework |
| Reports | Trial Balance, P&L, Balance Sheet, ledger, outstanding and ageing, stock summary, GST reports, drill-down to voucher | Cash flow, ratios, Schedule III | Custom report builder |
| Printing and sharing | Invoice templates, PDF, WhatsApp and email share, Excel export | Bulk send, regional-language templates | Branded customer portal |
| Security and audit | Users and roles, audit trail on every edit (required by the Companies Act edit-log rule), period lock | Field-level permissions | Encrypted local data at rest with recovery key |
| Data management | Financial-year rollover, automatic cloud backup, Excel import of masters and opening balances | Tally XML import of masters and vouchers | Company split and merge |
| Access | One owner plus staff on phone and desktop, works offline | CA access with read and comment rights | Multi-branch, consolidation |
| Extensibility | Public REST API | Webhooks | Plugin system (our answer to TDL) |

Two things from Tally are deliberately not copied: its screen-by-screen look and its TDL language. We keep the strengths users love (keyboard speed, voucher model, instant drill-down) in our own design.

## Beyond Tally: Indian SME problems we solve

Tally keeps correct books; it does little to help a shop owner get paid. Our edge is the money cycle: bill on WhatsApp, collect on UPI, chase udhaar, and match every payment back to the books automatically. These twelve problems drive the extra features, ordered by how often they hurt.

| Problem | Evidence | What we build | Phase |
| --- | --- | --- | --- |
| Getting paid late by bigger buyers | MSME Samadhaan holds 256,892 delayed-payment cases worth ₹55,244 crore, with ₹20,979 crore still pending as of 14 Aug 2026 ([Crisil](https://intelligence.crisil.com/en/homepage/newsroom/press-releases/2026/08/executed-well-msme-bill-can-be-an-ibc-moment-for-delayed-payments.html)). Parliament passed the MSMED (Amendment) Bill 2026 in August ([Business Standard](https://www.business-standard.com/india-news/lok-sabha-passes-msme-bill-to-tackle-delayed-payments-without-debate-126080700876_1.html)). | Overdue tracker per buyer that flags bills past 15 or 45 days, calculates statutory interest, and exports a complaint-ready statement of account | 1 |
| Section 43B(h) on the buying side | Payments to registered micro and small suppliers not made within 45 days are not tax-deductible until paid ([Business Standard](https://www.business-standard.com/finance/personal-finance/45-day-msme-payment-rule-impact-and-details-of-section-43b-h-explained-124032600333_1.html)) | Tag MSME suppliers by Udyam number, warn before day 45, and show the year-end disallowance amount | 1 |
| Udhaar (credit) tracking | Most small shops still run a khata alongside or instead of formal books | A simple "you gave / you got" khata per customer, backed by real ledger entries, with credit limits and a shareable statement | 1 |
| UPI payments that don't match invoices | UPI ran 24.07 billion transactions in Sept 2026, about 802 million a day ([StartupTalky, NPCI data](https://startuptalky.com/india-upi-transactions-september-2026/)); static-QR payments arrive with no invoice reference | A dynamic UPI QR or link on each invoice that marks it paid on its own; a matcher for static-QR and bank lines by amount, time and payer | 1 |
| New UPI fees | From 15 Oct 2026, a 0.4% MDR applies to merchant payments above ₹2,000, capped at ₹300, for merchants receiving over ₹1 lakh a month by UPI ([Angel One](https://www.angelone.in/news/economy/npci-introduces-0-4-mdr-on-upi-payments-above-2-000-from-october-15-2026), [Telangana Today](https://telanganatoday.com/over-96-pc-upi-transactions-small-traders-exempt-from-mdr-npci)) | Book MDR and its GST automatically when a payment lands, and show a monthly UPI fee report | 2 |
| Sending bills and chasing payment | Customers live on WhatsApp; a utility message costs about ₹0.115 plus GST from 1 Oct 2026, per a [BSP's rate page](https://whautomate.com/whatsapp-business-api-pricing-india) (to confirm on Meta's page) | One-tap WhatsApp invoice with a pay link; automatic reminder schedule; customer can reply "paid" or ask for the statement | 1 |
| Patchy internet | Power and network drop often in smaller towns | Full books on the device; billing, stock and reports all work offline and sync later | 1 |
| Owners run the business from a phone | Shop owners rarely sit at a PC during trading hours | Android app as a first-class product, not a cut-down companion | 1 |
| English-only software | Many owners, staff and customers prefer their own language | App and invoices in Hindi and regional languages; voice entry for a sale | 1 (Hindi), 2 (others) |
| Slow, error-prone data entry | Purchase bills arrive as paper or PDF | Photo or PDF of a supplier bill turns into a purchase voucher; GSTR-2B lines become draft purchases | 2 |
| Back-and-forth with the CA | Owners courier data or send backups monthly | Invite the CA with their own login; comments on vouchers; month-close checklist; one CA dashboard across all clients (also our sales channel) | 1 (invite), 2 (dashboard) |
| Compliance deadlines and lost input tax credit | GST, TDS and e-Invoice dates are easy to miss | Compliance calendar with WhatsApp nudges; GSTR-2B mismatch alerts that show credit at risk | 2 |

Also planned: Tally data import so switching is painless (Phase 2), cash-flow forecasting from receivables and payables (Phase 2), and partner credit offers such as invoice discounting (Phase 3).

## Build from scratch or on Frappe/ERPNext

Recommendation: build our own core, and buy the government-facing compliance APIs instead of building them. ERPNext is the right base only if speed to a full compliance product matters more than the offline, mobile-first experience that sets us apart.

| Option | What we get | What it costs us | Fits when |
| --- | --- | --- | --- |
| A. Fork or extend ERPNext + India Compliance | 94% of Tally's features on day one, including e-Invoice, e-Way Bill, GSTR-2B reconciliation, TDS and payroll ([comparison](https://claude.ai/artifact/C3ixMv97S3LCGiWq4EBrBM)) | Server-only web app (Python, MariaDB), no offline mode, a heavy ERP interface that small shops find hard; GPL-3.0, so code we distribute (a desktop or mobile app) must also be GPL; we compete with Frappe's own hosting | We want to sell to growing businesses with a CA or IT help within 3 to 4 months, and we accept that the experience is ERPNext's |
| B. Own core, built from scratch | Full control of offline-first sync, phone-first screens, speed and pricing; proprietary code we can license as we like | 9 to 12 months to reach MVP parity with a small team; the GST rules engine and return formats are ours to keep current | We want to compete with Vyapar, myBillBook and Tally on experience, not just features |
| C. Own core plus bought compliance APIs (recommended) | Option B's control, with e-Invoice, e-Way Bill and return filing done through a licensed GST Suvidha Provider (GSP) API | Per-call API fees (passed on in a higher plan), dependence on one GSP; we still own the tax calculation and return JSON logic | Same as B, while cutting the riskiest compliance work |

Why not ERPNext as the base for this product: the four things Indian small businesses ask for most (work without internet, run on a phone, collect on WhatsApp and UPI, keep udhaar simple) are exactly where ERPNext is weakest. Re-skinning it would still leave a server we cannot take offline. We will still use ERPNext and Frappe Books as references for how Indian GST rules are modelled, without copying GPL code into our product.

## Tech stack and architecture

One TypeScript codebase runs the same ledger logic on the phone, the desktop and the server, so books stay correct offline and sync later. Money is stored as whole paise, never as decimals, and every voucher is append-only with an edit history.

*Diagram: Every device keeps its own books offline and syncs to one cloud copy (architecture · 3 apps, 1 cloud, 5 outside services)*

Android app · Shop owner and staff · Local SQLite, works offline\
Windows and Mac desktop · Keyboard-first data entry · Local SQLite, works offline\
Web app · CA and accountant access · Online, reads from the cloud\
Shared ledger core in TypeScript: vouchers, GST rules, reports\
Two-way sync of vouchers whenever online\
Cloud, hosted in an India region · Sync and API service · Postgres, books of record · Workers: GST, WhatsApp\
GST via GSP · e-Invoice, EWB, · GSTR filing\
WhatsApp API · Invoices and · reminders\
UPI gateway · Dynamic QR and · payment webhooks\
Bank data · Statements and · AA partner\
AI bill reader · Claude reads · purchase bills

Each device writes vouchers to its own SQLite database and syncs them to Postgres when it has a connection; conflicts are rare because vouchers are added, not overwritten.

| Layer | Choice | Why |
| --- | --- | --- |
| Mobile app | React Native with Expo, Android first | Most Indian shop owners run the business on a low-cost Android phone; shares code with web |
| Desktop app | Tauri wrapping the web app, Windows first | Small download, runs on old PCs, keyboard-first like Tally |
| Web app | React with TypeScript | For CAs, accountants and multi-branch owners |
| Local database | SQLite on every device | Full books work with no internet |
| Sync | PowerSync (Postgres to SQLite), or our own append-only voucher log | Proven offline sync; vouchers suit an append-only design |
| Server | Node.js (Fastify) with TypeScript, Postgres, a job queue | Same language as the apps; Postgres is strong for ledgers |
| Hosting | AWS or GCP Mumbai region | Keeps data in India and close to users; fits DPDP Act duties |
| GST filing, e-Invoice, e-Way Bill | API from a licensed GSP | Government APIs need GSP access; buy, don't build |
| WhatsApp | Meta WhatsApp Cloud API directly, or through a BSP | Official route for invoices and reminders at scale |
| UPI collections | A payment gateway such as Razorpay, Cashfree or PhonePe PG | Dynamic QR per invoice and webhooks for auto-matching |
| Bank data | Statement import first; Account Aggregator through a regulated partner later | AA access needs an RBI-regulated FIU partner |
| AI | Claude API for bill reading and plain-language questions on the books | Cuts data entry; answers like "who owes me most" |
| Languages | i18n from day one: English, Hindi, then Bengali, Marathi, Tamil, Telugu, Gujarati, Kannada, Odia | Invoices and app screens in the owner's and customer's language |

## MVP and roadmap

The MVP is a GST billing and books app for a single shop or trader that works offline on Android and Windows and gets them paid faster. It ships around month 8, assuming a team of 3 to 4 engineers, 1 designer and a part-time CA adviser; a solo builder should roughly double these times.

*Diagram: MVP ships in month 8; full Tally parity by month 24 (roadmap · 4 phases, 3 gates, months from kickoff)*

0\. Foundations · Months 1 to 2 · Voucher and ledger · core with tests · Offline sync spike · Design system · Pick GSP and gateway\
1\. MVP · Months 3 to 8 · GST bills, GSTR-1, 3B · Khata and reminders · WhatsApp and UPI QR · Android and Windows · Stock basics, reports · CA invite\
2\. Compliance plus · Months 9 to 14 · e-Invoice, e-Way Bill · GSTR-2B and IMS recon · TDS, Tally import · AI bill reader · Regional languages · CA dashboard\
3\. Scale · Months 15 to 24 · Payroll, PF, ESI · BOM and job work · Multi-currency · Multi-branch · Bank feeds via AA · Credit partners, API\
Gate 1\
Ledger passes audit tests\
Gate 2\
20 pilot shops file GST\
Gate 3\
500 paying businesses

Each gate must be met before the next phase starts; the months are a plan, not a promise.

**In the MVP:** company setup and Indian account groups; ledgers and the 9 core voucher types; GST invoices, credit and debit notes; GSTR-1 and GSTR-3B JSON; items, units, one or more godowns, FIFO and average cost; khata view with WhatsApp reminders and UPI pay links; dynamic UPI QR with auto-marking; MSME overdue and 43B(h) alerts; Trial Balance, P&L, Balance Sheet, outstanding, stock and GST reports with drill-down; staff roles and audit trail; CA invite; Excel import; daily cloud backup; English and Hindi.

**Kept out of the MVP on purpose:** e-Invoice and e-Way Bill (most first customers are under the e-Invoice turnover limit, about ₹5 crore, to verify), payroll, manufacturing, multi-currency and Tally import. Each is in a later phase above.

**MVP exit test:** 20 pilot businesses run their daily billing in the app for two months and their CA files GSTR-1 and GSTR-3B from its output without corrections.

## Risks and open decisions

The biggest risk is not code: it is keeping GST logic correct as rules change, and winning trust from owners and CAs who have used Tally for years.

| Risk | Mitigation |
| --- | --- |
| GST rules and return formats change several times a year | Rules as versioned data with "applicable from" dates; a CA adviser reviews every change; GSP handles portal formats |
| Wrong books lose customers for good | Ledger core with a large test suite of real invoices; trial balance must always tie; append-only vouchers with audit trail |
| Sync conflicts between phone and desktop | Vouchers are append-only; edits create new versions; masters use last-writer-wins with a review list |
| Owners and CAs are loyal to Tally | Free tier for billing and khata; Tally import in Phase 2; win CAs first, since one CA brings many clients |
| Crowded market (Vyapar, myBillBook, Zoho Books, Tally) | Lead with offline Android plus getting-paid features, which no single competitor does end to end |
| Data protection duties under the DPDP Act | India-region hosting, encryption, consent records, and a data-export button from day one |
| Third-party fees (GSP, WhatsApp, payment gateway) | Pass through in paid plans; metered usage shown to the owner |

Decisions needed from Debi before any code:

- [ ] Target segment first: retail and kirana shops, wholesale traders, small manufacturers, or service firms
- [ ] First platform: Android first, Windows desktop first, or both together
- [ ] Build approach: own core with bought compliance APIs (recommended) or ERPNext-based
- [ ] Team: solo, hiring, or an agency; and whether Debi will code
- [ ] Budget and timeline for the first 12 months
- [ ] Business model: free tier plus paid plans, one-time licence like Tally, or CA-led reselling
- [ ] Product name and a GitHub repository to start in

## Sources

- [TallyPrime: Features, Mechanism and Data Guide](https://claude.ai/artifact/W3tKgbyNJLqH9pgVoiNsRY)
- [Open-source TallyPrime alternatives: deep comparison](https://claude.ai/artifact/C3ixMv97S3LCGiWq4EBrBM)
- [Crisil: MSME bill and delayed payments, Aug 2026](https://intelligence.crisil.com/en/homepage/newsroom/press-releases/2026/08/executed-well-msme-bill-can-be-an-ibc-moment-for-delayed-payments.html)
- [Business Standard: Lok Sabha passes MSME bill, Aug 2026](https://www.business-standard.com/india-news/lok-sabha-passes-msme-bill-to-tackle-delayed-payments-without-debate-126080700876_1.html)
- [Business Standard: Section 43B(h) explained](https://www.business-standard.com/finance/personal-finance/45-day-msme-payment-rule-impact-and-details-of-section-43b-h-explained-124032600333_1.html)
- [StartupTalky: UPI transactions, Sept 2026](https://startuptalky.com/india-upi-transactions-september-2026/)
- [Angel One: 0.4% MDR on UPI above ₹2,000](https://www.angelone.in/news/economy/npci-introduces-0-4-mdr-on-upi-payments-above-2-000-from-october-15-2026)
- [Telangana Today: small traders exempt from UPI MDR](https://telanganatoday.com/over-96-pc-upi-transactions-small-traders-exempt-from-mdr-npci)
- [Whautomate: WhatsApp Business API pricing in India](https://whautomate.com/whatsapp-business-api-pricing-india)
