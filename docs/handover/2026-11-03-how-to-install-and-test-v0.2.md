# Stockwell: how to install and test

Version 0.3 · 7 Nov 2026. Keep using TallyPrime for real work while you test. Stockwell is not ready to replace it until this test round is done.

## 1. Download

1. Sign in to GitHub, then open the latest build: https://github.com/debi910/stockwell/actions/runs/42324874667
2. Scroll to the bottom, to **Artifacts**, and click **Stockwell-Setup** (about 130 MB). It downloads a .zip file.
3. Right-click the .zip and choose **Extract All**. Inside is **Stockwell-Setup.exe**.

## 2. Install on the main PC

The main PC is the one that holds the books. The other PC connects to it.

1. Double-click **Stockwell-Setup.exe**.
2. Windows may show a blue box, "Windows protected your PC". This happens because the app is new and not yet signed. Click **More info**, then **Run anyway**.
3. Open Stockwell from the desktop icon and choose **This is the main PC**.
4. If Windows Firewall asks, tick **Private networks** and click **Allow**. Without this, the second PC cannot connect.
5. Note the address shown at the bottom left, for example `192.168.1.10:7400`. You will need it for the second PC.

## 3. First-time setup

1. Press **F3** (Company). Fill in the firm name, address, GSTIN, phone and UPI ID.
2. Set a **backup folder**, ideally a pen drive or a Google Drive folder. Stockwell backs up every day and when it closes.
3. **Bring in your Tally data (optional but best for testing):**
   - On the main PC, open TallyPrime with the company loaded.
   - In Tally, press F1 (Help) → Settings → Connectivity. Set "TallyPrime acts as" to **Both** and Port to **9000**.
   - In Stockwell, from the Gateway press **I** (Import from Tally).
   - This brings ledgers, stock items, opening balances, pending bills and batches. It does not bring old vouchers.
   - Check that Stockwell's Trial Balance opening figures match Tally's.
4. **Logins:** in F3 → **Users and passwords**, first create an **Owner** (you or the firm's owner), then a **Billing operator** for each staff member. Until you do this, anyone can open the app.

## 4. Connect the second PC

1. Install Stockwell on the second PC in the same way.
2. Choose **Connect to the main PC** and type the main PC's address (for example `192.168.1.10`).
3. The main PC must be on with Stockwell open, like Tally Gold.
4. Tip: ask whoever set up the office router to give the main PC a fixed IP address, so this address never changes.

## 5. What to test (one normal day of work)

The keys are the same as in Tally. Try each item below and tick it off.

- **Sales bill (F8):** pick a party and items. Check that GST, scheme free quantity and the total are right. Save with Ctrl+A.
- **Print (Ctrl+P)** a saved bill, and check that it looks right on paper.
- **WhatsApp bill (Alt+W):** WhatsApp Desktop must be installed and logged in. The PDF is saved and the party's chat opens. Drag the PDF in and press Send.
- **Purchase (F9):** enter a supplier bill, including batch and expiry for dairy items.
- **Receipt (F6) and Payment (F5):** settle against bills, then check that Outstandings shows the right figures.
- **Credit note (Alt+F6):** process a return and check that the stock goes back up.
- **Day Book (K from the Gateway):** open a voucher with Enter, alter it, and save it again.
- **Reports:** Stock Summary, Outstandings, Trial Balance and Profit & Loss. Compare a few figures with Tally.
- **GST (G from the Gateway):** look at GSTR-1 and GSTR-3B for a month. Make the GSTR-1 file, but do not upload it to the portal yet.
- **Alerts & Reminders (L):** check the overdue bills, MSME 45-day alerts and WhatsApp reminders.
- **Both PCs at once:** make a bill on each PC at the same time, and check that both appear in the Day Book on both PCs.
- **Staff login:** log in as a Billing operator and check they cannot delete bills or see Profit & Loss.
- **Backup:** from the Gateway, Backup (U). Make one and check the file appears in your backup folder.

## 5a. New in version 0.3 (what your accounts staff asked for)

- **Opening stock date:** in a stock item, **As on date** under Opening stock. Leave it blank for the books start date. Stock before that date does not include the opening quantity.
- **Ledger date:** every ledger has a **Date** (today unless you change it). In Alter → Ledger, filter the list by date, group, area or salesman.
- **Salesmen:** add them in Create → **Salesman** (M), and give each party its **Salesman** and **Area / Beat** in the ledger. Each bill fills in the party's salesman by itself, and you can change it on the bill. Receipts carry a salesman too, so his collection is counted.
- **Salesman reports:** Display More Reports → **Sales Analysis** (B), or Alt+G "Salesman-wise". View by Salesman, Area, Party, Item, Company or Month (Alt+1 to Alt+6), and filter by any of them. Enter on a row looks inside it (a salesman's parties, then a party's items), and Esc goes back. Day Book, the registers and Outstandings also have a salesman filter.
- **Automatic backup:** in F3 Company, choose **Back up every** (1 to 12 hours, or once a day). For a free cloud copy, install **Google Drive for desktop** on the main PC, sign in with the firm's Gmail, then press **Find Google Drive** next to Cloud backup folder. The Gateway shows the last backup and warns you if one fails.
- **Up to 4 PCs:** install Stockwell on each extra PC and choose **Connect to the main PC**. The bottom bar on each PC shows how many PCs are working.
- **Change main PC / connected PC later:** F3 Company → **This PC → Change…**. Stockwell restarts and shows the choice, with **Keep as it is**. On the main PC, only an Owner can do this.

To test: add 2 salesmen, give them a few parties, make bills and a receipt, then open Sales Analysis by Salesman and by Month.

## 6. Reporting a problem

Write in this chat. For each problem, say:

1. Which screen you were on and what you pressed.
2. What you expected, and what happened instead.
3. A screenshot if possible (press Windows + Shift + S, then paste it here).

Small things count too, such as a confusing word or a key that works differently from Tally. Just list them.
