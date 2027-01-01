# Introducing Stockwell to the staff

Nov 5, 2026 · Debi

Lead with one message: **Stockwell is Tally with our own name on it. Same keys, same words, plus WhatsApp bills and reminders. Nobody loses their job or their way of working.** The staff guide in this doc is for Debi to read before talking; the companion [Stockwell user manual](https://claude.ai/artifact/7qQVbSUM9PHzyfLN3yV5Rb) is what you hand to staff.

## Before the talk

Have these ready so the talk ends with a working demo, not a promise.

- [ ] Stockwell installed on the main PC, with **This is the main PC** chosen at first start and Windows Firewall allowed on Private networks.
- [ ] Company details filled in with F3: name, GSTIN, state 21 Odisha, UPI ID, and a backup folder (pen drive or Google Drive folder).
- [ ] Masters brought in from Tally: Gateway › **I** (Import from Tally), with TallyPrime open and its port set to 9000. Then check Stockwell's Trial Balance opening figures match Tally's.
- [ ] A **spare PC or laptop with Stockwell set up as its own main PC, for practice, so staff can play without touching the** real books.
- [ ] Logins made: Gateway › **Y** (Company Settings) › **Users and passwords**. Create the Owner first (the firm's owner or Debi), then one **Billing operator** login per staff member.
- [ ] WhatsApp Desktop installed on the billing PC and logged in with the firm's number.
- [ ] The second PC connected: choose **Connect to the main PC** and type the address shown at the bottom-left of the main PC.
- [ ] Printed copies of the user manual's one-page key card for each desk.

Decide two things with the firm's owner first, because staff will ask: who is the Owner (can delete, see profit, change settings), and how long Tally keeps running alongside (suggested: one full month, until one GST return has been filed from Stockwell).

## The 2-minute pitch

Say it in your own words, in Odia or Hindi if that is easier. The points, in order:

1. **Why we are changing.** Tally costs us money every year for the licence renewal. Stockwell was built just for our business and costs nothing to run, ever.
2. **You already know it.** The keys are the same as Tally: F8 for a sales bill, F9 purchase, F6 receipt, F5 payment, F4 contra, F7 journal. Enter moves to the next box, Ctrl+A saves, Esc goes back, Alt+C creates a party or item from inside a bill. The Gateway menu has the same letters: C Create, A Alter, V Vouchers, K Day Book, S Stock Summary, B Balance Sheet, D Display More Reports.
3. **What is new and easier.**
   - Send a bill on WhatsApp straight from the bill screen (Ctrl+Alt+W).
   - Send payment reminders on WhatsApp from Alerts & Reminders, without typing anything.
   - A UPI QR code prints on every bill, so shops can pay at once.
   - The opening screen shows what needs attention today: overdue retailers, MSME suppliers to pay, stock near expiry, items to reorder.
   - Batches are picked soonest-expiry first, and scheme free quantity (buy 10 get 1) fills itself in.
   - GST: Stockwell makes the GSTR-1 and e-Way Bill files. You upload them on the portal exactly as you do now.
4. **Your login, your work.** Each person gets their own name and password. A Billing operator makes bills, receipts and payments for today. Changing old entries, deleting, and the profit figures stay with the Owner. This protects you too: if a figure is questioned, the Edit Log shows who changed what.
5. **Nothing is thrown away.** Tally keeps running next to Stockwell for the first month. If anything looks wrong, we check it against Tally.

Close with: "Try it for a week. Every problem you find, tell me, and it gets fixed."

## When someone says "everything happens in the cloud"

Answer honestly: **Stockwell keeps the books on our main office PC, not on the internet.** That is also how most TallyPrime setups work, so very little changes for them.

What to say:

- "In Stockwell, one PC in the office is the main PC. The books live there. The second PC opens the same books over the office network, so both of you see every bill the moment it is saved."
- "It does not need the internet to make bills. If the internet goes down, billing carries on. Only WhatsApp and the GST portal need the internet."
- "The books are copied to a backup folder every day and when Stockwell closes, and the last 30 copies are kept. If that folder is a Google Drive folder, the copy goes to the cloud by itself."
- "The one rule: the main PC must be on, with Stockwell open, while the second PC works. Same as Tally with two PCs."

If they mean they can see Tally from home or another place: Stockwell does not do that yet. Say so plainly and note who needs it. Remote access can be added later at no cost (for example with a free private network tool), but it is not built today.

It is worth checking what "cloud" means in our current Tally setup before the talk. A TallyPrime Silver licence is for one user, so three people working at once suggests Gold, Tally on cloud, or remote access to one PC. Ask the employee: "Where do you open Tally from, and does it work when the internet is off?"

## Common worries and honest answers

| They may ask | Say |
| --- | --- |
| Will I have to learn everything again? | No. Same keys and same names as Tally. The first day feels 90% the same. The manual's key card shows the few differences. |
| What if I make a mistake? | Before saving, Esc asks "Quit?" so nothing is lost by accident. After saving, tell the Owner; the Owner can alter or cancel it. Same as asking for a Tally correction. |
| Why can't I change yesterday's bill? | A Billing operator can only make and change today's entries. This keeps closed days and GST figures safe. The Owner can change older ones. |
| What if the computer breaks? | The books are backed up every day to a separate folder, and the last 30 copies are kept. The Owner can restore one from Gateway › U (Backup). |
| What if the main PC is off? | The second PC shows "Cannot reach the Stockwell server". Switch the main PC on and open Stockwell there, then carry on. |
| Does GST filing change? | Hardly. Stockwell saves the GSTR-1 file and the e-Way Bill file; you upload them on the portal as you do now. GSTR-3B figures are shown on screen to type in. |
| Can I still print bills? | Yes. Ctrl+P saves the bill as an A4 PDF in Documents › Stockwell › Bills. Open it and print. |
| WhatsApp sends the PDF by itself? | Almost. Stockwell opens the party's chat with the message typed and opens the folder with the PDF. Drag the PDF into the chat and press Send. WhatsApp does not let free apps attach files. |
| Is the old data there? | Parties, items, groups, opening balances, pending bills and batches come over from Tally. Old vouchers stay in Tally for looking up. |

Be upfront that Stockwell is new. The GST file upload, the import from our real Tally, and the two-PC setup still need to be proven in our office. That is why Tally keeps running for the first month.

## Live demo (about 10 minutes)

Let the employee press the keys while you talk. Use the practice PC.

1. **Log in** with their own name and password. Point at the Gateway: company details on the left, "Needs attention" cards, and the menu on the right with underlined letters.
2. **Make a sales bill.** Press F8. Pick the party (type a few letters, Enter). Watch the balance line: it shows the party's balance, whether CGST+SGST or IGST applies, and their GSTIN. Pick an item, type quantity, Enter through rate and discount. Press Enter on an empty item line to finish items, Enter through narration, then **Y** at "Accept?".
3. **Send it on WhatsApp.** The "Last saved" line at the top shows the bill. Press Ctrl+Alt+W. Show the PDF folder opening and the chat opening with the message ready.
4. **Create a party on the fly.** In a new bill, type a new shop name in the party box and press Alt+C. Fill the ledger with mobile number and GSTIN, Ctrl+A, and you are back in the bill.
5. **Take a payment.** Press F6 (Receipt). Pick Cash or the bank, then the party, type the amount, and settle it against their pending bills in the Bill-wise details box.
6. **Look things up.** Esc back to the Gateway. Press K for Day Book (Enter opens a voucher), O for Outstandings, S for Stock Summary. Press Alt+G and type "sales reg" to show Go To.
7. **Send a reminder.** Gateway › L (Alerts & Reminders). Click **WhatsApp reminder** on an overdue bill.
8. **Show the safety net.** Start a bill, press Esc: Stockwell asks before throwing it away.

Finish by handing over the printed key card.

## Rollout: side by side with Tally

1. **Week 1, practice.** Staff practise on a spare PC or laptop where Stockwell is set up as its own main PC, so practice bills never reach the real books. Real billing stays in Tally.
2. **Weeks 2 to 4, double entry.** Every bill goes into both Tally and Stockwell. At day end, compare the Day Book totals and the cash balance in both. Note every difference and every confusing screen.
3. **Month end check.** Compare Trial Balance, Stock Summary and Outstandings between the two. Make the GSTR-1 file from Stockwell and upload it; if the portal accepts it, the GST side is proven.
4. **Switch.** Stop entering in Tally. Keep Tally installed, read-only, for looking up old vouchers. Decide on the Tally renewal only after this point.

Staff get the printable user manual; this guide stays with Debi.
