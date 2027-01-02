# Stockwell user manual

Nov 5, 2026 · Debi

Stockwell works like TallyPrime: nearly all the same keys, the same voucher names, the same Gateway letters. The few differences, and what is not in Stockwell yet, are listed near the end. If you know Tally, you can make a bill on day one. Keep the key card below at your desk.

## Key card

**Vouchers (work from any screen)**

| Key | Opens | Key | Opens |
| --- | --- | --- | --- |
| F4 | Contra | Alt+F6 | Credit Note (sales return) |
| F5 | Payment | Alt+F5 | Debit Note (purchase return) |
| F6 | Receipt | Ctrl+F8 | Sales Order |
| F7 | Journal | Ctrl+F9 | Purchase Order |
| F8 | Sales | Alt+F8 | Delivery Note |
| F9 | Purchase | Alt+F9 | Receipt Note |
| F10 | List of all voucher types | Alt+F7 / Ctrl+F7 | Stock Journal / Physical Stock |

**Moving around**

| Key | Does |
| --- | --- |
| Enter | Next box; on a menu, opens the highlighted line |
| Esc | Back one screen (asks first if a voucher is not saved) |
| Underlined letter | Opens that menu line (C Create, K Day Book, S Stock Summary…) |
| Alt+G | Go To: type any report, voucher or master name |
| F2 | Change the working date (type 5 for the 5th of this month) |
| Alt+F2 | Day Book: jump to the dates. GST Returns: earlier month |
| Ctrl+Q | Leave the screen; on the Gateway, log out |
| Ctrl+N | Calculator (the answer is copied). In a web browser: Alt+N |
| Ctrl+E | Save the table on screen as an Excel (CSV) file |

**Inside a voucher**

| Key | Does |
| --- | --- |
| Ctrl+A | Save (Accept) |
| Y at "Accept?" | Save after the last box |
| Alt+C | Create a new party, ledger or item from the list box |
| Ctrl+Enter | Alter the chosen party or item (Owner) |
| Ctrl+D | Remove the current line |
| Alt+I | Insert a line above |
| Ctrl+I | More details: reference, transport, cheque |
| Alt+S | Stock query for the item |
| Ctrl+R / Alt+R | Bring back the last narration / this party's last narration |
| Ctrl+H | Item mode or accounting mode |
| Ctrl+L | Optional voucher (saved but kept out of the books) |
| Ctrl+T | Post-dated (receipts, payments). In a web browser: Alt+T |
| Alt+2 | Duplicate this voucher |
| Page Up / Page Down | Previous / next voucher |
| Ctrl+P | Save the bill as a PDF for printing |
| Ctrl+Alt+W | Send the bill on WhatsApp |
| Alt+X / Alt+D | Cancel / Delete voucher (Owner) |
| F12 | Show or hide the Free and Disc % columns |

## Opening Stockwell

**Stockwell Cloud (how the firm works).** Open the firm’s Stockwell address in Chrome or Edge, on any PC or phone, and log in. On the office PC, the Stockwell app opens the same books and keeps a copy on the PC: when the internet goes, it switches to that copy by itself within a minute and billing goes on. Bills made there go up to the cloud by themselves when the internet is back, with the same bill numbers.

**Office PCs without the cloud (Stockwell on a main PC, or Stockwell Lite).** The books live on one PC, the main PC. The second PC opens the same books over the office network. The main PC must be switched on, with Stockwell open, while anyone works on the second PC.

**First time on a PC** (done once, usually by the Owner):

- On the main PC choose **This is the main PC**. When Windows Firewall asks, tick **Private networks** and click **Allow**.
- On the second PC choose **Connect to the main PC**, type the main PC's address (shown at the bottom-left of the main PC, for example 192.168.1.10) and press Enter.

**Logging in.** Type your name and password and press Enter. Each person has their own login. Never share yours: the Edit Log records who made every change.

**The screen**

| Part | Where | What it shows |
| --- | --- | --- |
| Top bar | Top | Stockwell, company name, current date and financial year, your name |
| Title bar | Below the top bar | The screen you are on, and the path you came by |
| Main area | Middle | The menu, voucher or report |
| Key bar | Right side | The keys that work on this screen. You can click them too |
| Status bar | Bottom | Main PC address (or which PC you are connected to), and a reminder: Enter next field, Ctrl+A save, Alt+C create, Esc back |

Messages pop up at the bottom right: green when something is saved, red when something needs fixing. Read the red ones; they say exactly what to do.

## The Gateway menu

The Gateway of Stockwell is the home screen, like Tally's Gateway of Tally. Press the underlined letter, or use the arrow keys and Enter. Esc always brings you back here, one screen at a time. On the left, the **Needs attention** cards show overdue money from retailers, MSME suppliers to pay soon, batches near expiry and items at reorder level; click a card to open it.

Lines marked Owner are hidden for a Billing operator.

| Letter | Opens | Who |
| --- | --- | --- |
| C | Create: Ledger (L), Group (G), Stock Item (I), Stock Group (S), Unit (U), Godown (D) | All |
| A | Alter: Ledger (L), Stock Item (I), GST rate of many items (G), Godowns (D) | Owner |
| H | Chart of Accounts | All |
| V | Vouchers (opens a Sales voucher; F10 changes the type) | All |
| K | Day Book | All |
| I | Import from Tally | Owner |
| U | Backup | Owner |
| B | Balance Sheet | Owner |
| P | Profit & Loss A/c | Owner |
| S | Stock Summary | All |
| O | Outstandings (bills receivable) | All |
| L | Alerts & Reminders | All |
| G | GST Returns & e-Way Bills | All |
| D | Display More Reports | All |
| Y | Company Settings | Owner |

**Display More Reports (D)**

| Letter | Report | Who |
| --- | --- | --- |
| N | Trial Balance | Owner |
| D | Day Book | All |
| L | Ledger (pick a ledger, see its vouchers) | All |
| R | Receivables (Outstandings) | All |
| P | Payables (Outstandings) | All |
| I | Sales Register | All |
| U | Purchase Register | All |
| B | Sales by Beat / Salesman / Party | All |
| Q | Post-dated Cheques | All |
| K | Bank Reconciliation | Owner |
| S | Stock Summary | All |
| W | Godown Summary | All |
| E | Expiry & Alerts | All |
| C | Scheme Claims (free goods) | All |
| O | Orders and Notes Pending | All |
| G | GST Returns & e-Way Bills | All |
| 2 | GSTR-2B Reconciliation | Owner |
| T | TDS Register | Owner |
| A | Edit Log (audit trail) | Owner |

**Go To (Alt+G)** is the quickest way anywhere. Type a few letters, such as "sales reg" or "debit", use the arrows, and press Enter.

**Ask Stockwell (Ctrl+K)** answers questions in plain words, such as “Who owes me money?” or “How do I make a credit note?”. It shows each person only what their login may see.

**Sales Overview (W)**, for the Owner and Managers, shows today’s and this month’s sales (after returns), money received, what customers owe and what needs attention.

## Making a sales bill (F8)

The bill number and date fill in by themselves. The cursor starts in the party box.

1. **Party A/c name.** Type a few letters of the shop's name; the list narrows. Use the arrows and press Enter. A new shop? Type its name and press **Alt+C** to create it (see Creating parties and items).
2. **Check the balance line** under the party. It shows the party's current balance, its state, whether **CGST + SGST** (inside Odisha) or **IGST** (outside) applies, its GSTIN or "Unregistered", and any credit limit or price level.
3. **Sales ledger.** Usually already filled. Press Enter.
4. **Against order / note.** Appears only if the party has a pending Sales Order or Delivery Note. Pick it to copy its items, or press Enter on the empty box to skip.
5. **Item lines.** For each item:
   - **Name of item:** type and pick from the list.
   - **Batch:** leave on "Auto (FEFO)" and Stockwell takes the batch that expires soonest. Expired batches are never offered.
   - **Quantity:** type the number. For items sold by the case, type "2 case" to sell in the bigger unit.
   - **Free:** fills itself if the item has a scheme (buy 10 get 1). Change it if needed.
   - **Rate** and **Disc %:** the rate comes from the item (or the party's price level). Change if needed.
   - GST % and Amount show by themselves.
6. **Finish items:** press Enter on an empty item line.
7. **Freight, discount, TCS (optional).** Pick a ledger such as Freight and type the amount. Type a minus amount for a discount. Enter on an empty line moves on.
8. **Narration.** Type a note, or Ctrl+R to bring back the last one.
9. **Vehicle / distance.** Needed when the bill is over ₹50,000: a yellow **e-Way Bill needed** tag appears. Type the vehicle number and distance in km.
10. **Save.** Press Enter at the end and **Y** at "Accept?", or press **Ctrl+A** at any time.

After saving, a green message shows the bill number and total, and the form clears for the next bill. The **Last saved** line at the top has two buttons for that bill: **Print (Ctrl+P)** and **WhatsApp (Ctrl+Alt+W)**.

While a bill is saving, **Saving…** shows beside its number. On a slow internet line this can take a few seconds, so wait for the green message. If you press Ctrl+P or Ctrl+Alt+W straight after Ctrl+A, Stockwell prints or sends this bill as soon as it is saved. In a web browser, refreshing, pressing Back or closing the tab with a half-typed voucher asks you first.

**Sending the bill on WhatsApp.** WhatsApp Desktop must be open and logged in. Press Ctrl+Alt+W. Stockwell saves the PDF, opens the folder it is in, and opens the party's WhatsApp chat with the message typed. Drag the PDF from the folder into the chat and press Send. If the party has no mobile number, Stockwell says so; add it to the party's ledger.

**If Stockwell will not save:**

- "Enter a quantity for …": an item line has no quantity. Type it, or remove the line with Ctrl+D.
- Over the credit limit, or the party has an overdue bill: an Owner can choose **Save anyway**. A Billing operator must ask the Owner.
- Not enough stock: check the quantity, or ask whether the purchase bill has been entered.
- "No. … was just used by another PC": nothing is wrong. The other PC saved first, so your bill took the next number.

## Other vouchers

**Purchase (F9).** Same as a sales bill, with three differences:

- Type the **Supplier invoice no.** from the supplier's bill.
- For batch items, type the **Batch**, **Expiry** (for example 30-11-27) and **MRP** printed on the pack.
- **Round off:** leave it blank to round to the rupee, or type the round off shown on the supplier's bill so the totals match exactly.

**Receipt (F6): money in from a party.**

1. **Account:** pick Cash or the bank account the money went into.
2. On the line below, pick the **party** and type the amount.
3. Press Enter on the amount. The **Bill-wise details** box lists the party's pending bills. Type how much of each bill is settled now, then Ctrl+A to close the box.
4. Narration, then Y at "Accept?".

For a cheque, press **Ctrl+I** (More details) to type the cheque or UTR number, cheque date and bank name. For a cheque dated later, press **Ctrl+T** (Alt+T in a web browser) to mark it post-dated; it waits in Post-dated Cheques until its date.

**Payment (F5): money out.** The same as a receipt: pick Cash or bank, then the supplier or expense ledger, and settle the supplier's bills in Bill-wise details.

**Contra (F4).** Cash deposited in the bank, cash withdrawn, or a transfer between two bank accounts. Only cash and bank ledgers are offered.

**Journal (F7).** Adjustments with Debit and Credit columns. A new line takes the side and amount that balance the entry; change them if needed.

**Credit Note (Alt+F6): goods returned by a shop.** Pick the party and the **Against bill** it relates to, then the items returned. **Debit Note (Alt+F5)** is the same for goods we return to a supplier.

**Orders and notes.** Sales Order (Ctrl+F8), Purchase Order (Ctrl+F9), Delivery Note (Alt+F8) and Receipt Note (Alt+F9) work as in Tally. When you later make the sales or purchase bill, pick the order or note in **Against order / note** and its items fill in.

**F10** lists every voucher type, grouped the same way as Tally. Inside an empty voucher, pressing another voucher key (for example F9 in a sales bill) switches to that type.

## Finding, changing and printing vouchers

**Day Book (Gateway › K)** lists the day's vouchers. Use the arrows to pick one and press Enter to open it. **Alt+F2** changes the dates shown. The keys on the right work on the highlighted voucher: Alt+2 duplicate, Alt+X cancel, Alt+D delete (Owner).

**Changing a voucher.** Open it, change what is needed, and press Ctrl+A. Esc asks before leaving without saving. Page Up and Page Down move to the previous and next voucher of the same type.

**Who can change what**

| Task | Billing operator | Owner |
| --- | --- | --- |
| Make sales, purchase, receipt, payment vouchers | Today's date only | Any date |
| Change a voucher | Today's vouchers only | Any |
| Cancel or delete a voucher | No | Yes |
| Create a party or item | Yes | Yes |
| Alter a party or item | No | Yes |
| Profit & Loss, Balance Sheet, Trial Balance, Edit Log | No | Yes |
| Backup, Import, Company Settings, Users | No | Yes |

If you need an older entry changed, ask the Owner. A red message tells you when something is for the Owner only.

**Cancel, not delete, for sales bills.** GST needs every bill number accounted for. **Alt+X (Cancel)** keeps the number and marks the bill CANCELLED. **Alt+D (Delete)** removes it; a copy stays in the Edit Log.

**Printing.** On a bill, press **Ctrl+P**. Stockwell saves a PDF in **Documents › Stockwell › Bills** and shows where. Open the PDF and print it. The paper is chosen in Company Settings: A4, A5 (half sheet), or an 80 mm or 58 mm roll. Every bill carries a UPI QR code so the shop can pay straight away. A long bill repeats its number and party at the top of every page. A bill with only exempt goods is titled Bill of Supply, and a credit note shows the bill it is against and that bill’s date.

**Exporting to Excel.** On any report or list, press **Ctrl+E** to save the table as a CSV file that opens in Excel.

## Creating parties and items

Create from **Gateway › C (Create)**. After **Ctrl+A** a blank form opens for the next one, as in TallyPrime; press Esc to go back to Create. Or, from inside a voucher, type the new name in a list box and press **Alt+C**. After Ctrl+A you return to the voucher with the new party or item already picked, and the cursor moves on to the next box.

**A new shop or supplier (Ledger)**

| Box | What to type |
| --- | --- |
| Name | The shop's name as it should print on bills |
| Under | Sundry Debtors for shops we sell to, Sundry Creditors for suppliers (filled in for you from a bill) |
| Opening balance | Only when setting up; leave 0 for a new party |
| Address, City / Town, Pincode, State | For the bill. State decides CGST+SGST or IGST |
| GSTIN | For registered shops. Leave blank for unregistered |
| Mobile (WhatsApp) | Needed to send bills and reminders on WhatsApp |
| Credit period (days) | After this many days a bill counts as overdue |
| Credit limit | 0 means no limit |
| Stop bills if any bill is overdue | Yes blocks new bills until old ones are paid |
| Beat / Route, Salesman | For Sales by Beat / Salesman reports and reminder lists |
| Price level | Wholesale, Retail and so on, if the Owner set them up |
| MSME boxes | Tick if the buyer or supplier is a registered MSME |

**A new item (Stock Item)**

| Box | What to type |
| --- | --- |
| Name | As it should print, e.g. Patanjali Dant Kanti 200g |
| Under (company) | The brand's Stock Group: Patanjali, Parag, ITC Sunrise |
| Units / Alternate unit | e.g. Pcs, with Case = 24 Pcs, so you can type "2 case" on a bill |
| HSN code, GST rate % | From the supplier's bill |
| MRP, Selling rate, Purchase rate | Rates before GST |
| Track batches & expiry | Yes for anything with an expiry date |
| Reorder level | Stockwell warns when stock falls to this |
| Scheme: Buy quantity, Free quantity | e.g. buy 10, free 1. The Free column then fills itself |

A Billing operator can create new parties and items but cannot change them later. Tell the Owner if a party's details are wrong; the Owner presses Ctrl+Enter on it in any list to alter it.

## Reports, alerts and WhatsApp reminders

Reports open on their list: use the arrows and press Enter to open the line below it, and Esc to come back. **Change the dates in the From and To boxes at the top (in Day Book, Alt+F2 jumps there)**. Reports refresh by themselves when anyone, on either PC, saves a voucher.

| Report | How to open | Useful keys |
| --- | --- | --- |
| Day Book | Gateway › K | Enter opens the voucher |
| Stock Summary | Gateway › S | Enter shows the item's batches and expiry. A "reorder" tag marks low stock |
| Outstandings | Gateway › O (receivables); D › P for payables | Filter by beat. Ctrl+Alt+W sends a WhatsApp reminder to the highlighted party |
| Ledger | D › L, then pick the ledger | Ctrl+Alt+W sends a reminder for the balance |
| Sales / Purchase Register | D › I / D › U | Month by month, Enter for the vouchers |
| Sales by Beat / Salesman / Party | D › B | Who sold what, where |
| Trial Balance, P&L, Balance Sheet | D › N, Gateway › P, Gateway › B (Owner) | Alt+F1 detailed or condensed |

**Alerts & Reminders (Gateway › L)** is the daily to-do list:

- **Overdue bills**: every bill past the party's credit period, with days overdue. Click **WhatsApp reminder** on a line, and WhatsApp opens with the reminder message typed for that party. Check it and press Send.
- **Late payments under the MSME Act**: interest we can claim from buyers marked as MSME.
- **MSME suppliers to pay (Section 43B(h))**: suppliers who must be paid by the date shown, or the purchase is not tax-deductible this year. Pay these first.
- **Stock expiring soon**: batches near expiry, so they can be sold or returned in time.

## GST returns and e-Way Bills

Stockwell makes the files; you upload them on the government portals as you do today. Open **Gateway › G**. The month shows at the top: **Alt+F2** goes to the earlier month, **Shift+F2** to the next. Press **1**, **3** or **E** for the three tabs.

**GSTR-1 (by the 11th)**

1. Tab 1 shows the sales bills, B2B bills, credit notes and taxable value for the month.
2. If a **Fix these before uploading** box appears, correct those bills first (usually a missing or wrong GSTIN).
3. Press **Ctrl+E** (Save GSTR-1 file) and choose where to save it.
4. On gst.gov.in: Returns Dashboard › pick the month › GSTR-1 › Prepare Offline › Upload the file. Wait for "Processed", then Prepare Online › Generate Summary › File with EVC.

**GSTR-3B (by the 20th).** Tab 3 shows the figures to type into the portal. Check input tax credit against GSTR-2B first (Owner: D › 2). The **Credit brought forward** row is the input credit left over from earlier months, as per the books. If the portal’s credit ledger shows less, pay the difference in cash.

**e-Way Bills.** Odisha needs one for goods over ₹50,000 moving inside the state.

1. On the bill, fill in the vehicle number and distance.
2. Tab E lists bills that need one. Tick the bills and press **Ctrl+E** to save the e-Way Bill file.
3. On ewaybillgst.gov.in: e-Waybill › Generate Bulk › upload the file.
4. Type the e-Way Bill number the portal gives back into the box next to that bill.

The **Open GST portal** and **Open e-Way Bill portal** buttons open the websites.

## For the Owner

**Users and passwords.** Gateway › Y (Company Settings) › **Users and passwords**. Until the first user exists, Stockwell opens without a password and the second PC cannot connect. Create the Owner first, then a **Billing operator** for each staff member. Here you can also change a password or disable a user who leaves.

**Three kinds of login.** The **Owner** sees and does everything. A **Manager** does the same, except changing the Owner’s login. A **Billing operator** does the day’s work (bills, receipts, payments, parties, items, GST files) for the last 3 days, but cannot see profit or the balance sheet, delete, or change company settings. Everyone can change their own password (Gateway › M).

**Company details (F3).** Name, address, GSTIN, state, Udyam number, MSME interest rate, e-Way Bill limit (₹50,000 for Odisha), expiry alert days, UPI ID for the QR code on bills, bank details, terms, and the backup folder.

**Company features (F11).** Allow stock below zero, price levels (e.g. Wholesale, Retail), expiry warning days, and GST filing monthly or quarterly (QRMP). Godowns, batches, alternate units and credit limits switch on by themselves when you use them.

**Backup (Gateway › U).** Stockwell backs up by itself once a day on the main PC and when it closes, checks each copy, and keeps the last 30 plus one a month for two years. Set the backup folder to a pen drive or a Google Drive folder, so a dead hard disk does not take the books with it. **Back up now (Ctrl+A)** makes an extra copy at any time.

**Backups on Stockwell Cloud.** When the Owner first logs in, Stockwell asks to set up backups: a nightly copy to Google Drive and a copy on the office PC. After that they run by themselves; Gateway › U shows when the last one was made.

**Restore.** On the main PC only, with Stockwell closed on the second PC: Backup › **Restore from a backup…**. The current books are kept as a safety copy first.

**Import from Tally (Gateway › I).** In TallyPrime press F1 (Help) › Settings › Connectivity, set "TallyPrime acts as" to Both and the port to 9000, and keep the company open. Then click **Import from Tally**. Groups, ledgers, opening balances, pending bills, units, stock groups, items and batches come across. Check Stockwell's Trial Balance against Tally's afterwards.

**Edit Log (D › A).** Every change, by whom and when, including deleted vouchers.

**Moving the main PC.** Click the address at the bottom-left of Stockwell to change a PC's setup. Ask the router's admin for a fixed IP address for the main PC so the second PC never loses it.

## Where Stockwell differs from Tally

| In Tally | In Stockwell |
| --- | --- |
| Gateway of Tally | Gateway of Stockwell, same letters |
| F3 selects a company | F3 opens Company details; Alt+F3 selects a company |
| Ctrl+P opens the print screen | In the Windows app, Ctrl+P saves the bill as a PDF (A4, A5 or counter roll) in Documents › Stockwell › Bills; in a browser it opens the print window |
| Ctrl+Alt+W sends from inside Tally | Ctrl+Alt+W opens WhatsApp Desktop with the message typed; drag in the PDF and press Send |
| No daily to-do screen | Needs attention cards on the Gateway, and Alerts & Reminders (L) |
| Batch picked by hand | Batch picked soonest-expiry first by itself (you can still change it) |
| GST returns from Tally's own GST screens | Save the file in Stockwell, upload it on the portal |
| Old vouchers | Stay in Tally; Stockwell starts from the opening balances |

Also: in Stockwell, **Alt+F2** works only in the Day Book and on the GST screen. In other reports, change the dates in the From and To boxes at the top. Stockwell looks close to Tally, but has its own logo, font and colours.

**Not in Stockwell yet.** For these, keep using Tally or ask Debi:

- Payroll (Ctrl+F4) and employee salaries
- Working out TDS by itself (the TDS Register is there, but TDS is entered by hand)
- Old vouchers from Tally (only masters, opening balances, pending bills and batches come across)
- e-Invoice (not needed while turnover is under ₹5 crore)
- Reports: Cash Flow, Funds Flow, Ratio Analysis, cost centres, budgets
- Cheque printing

## Fixing common problems

| You see | Do this |
| --- | --- |
| "Cannot reach the Stockwell server" on the second PC | Check the main PC is on and Stockwell is open there. Then carry on |
| "No Stockwell found at …" when connecting | Check the address at the bottom-left of the main PC, and that Windows Firewall allows Stockwell there |
| The books are locked to other PCs until the Owner's login is set up | On the main PC, create the Owner login (Company Settings › Users and passwords), then click Try again |
| "… is for the Owner only" | Ask the Owner to do it |
| "A Billing operator can enter and change vouchers from the last 3 days only" | Press F2 and set today's date, or ask the Owner for an older date |
| "No mobile number for …" | Add the mobile number in the party's ledger (Owner) |
| WhatsApp does not open | Install WhatsApp Desktop and log in with the firm's number |
| A pop-up box is stuck | Press Esc |
| "Windows protected your PC" when installing | Click More info › Run anyway |
| “Stockwell was started again. Log in again to bill without internet.” on the office PC | Log in again on the office PC, then carry on billing |
| “This PC cannot send your bills to Stockwell Cloud yet” when logging in on the office PC | While the internet works, log in once on Stockwell Cloud, then log in on the office PC again. Bills made before that are kept for the Owner to check (Ctrl+L) |
| On a phone, the Owner or a Manager sees a short summary page, not the full screens | That is the phone page. Tap Open the full Stockwell at the bottom for the full screens |

Anything else: note the exact red message and what you pressed, and tell Debi.
