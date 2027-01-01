# Udane, version 1

One server and four phone apps, for a real pilot in one shop.

| Who | Link |
|---|---|
| Shop | your-link/shop |
| Customer | your-link/order |
| Delivery partner | your-link/ride |
| You (admin) | your-link/admin |

## Put it online

You need a GitHub account (free) and a Render account with a card.

1. On GitHub, make a new **private** repository named `udane`.
2. Unzip this folder. In the repository choose **Add file > Upload files**, drag in everything inside the folder (including the `public` folder), and commit.
3. On Render choose **New > Blueprint** and connect that repository. It reads `render.yaml`. For `CONTACT` type your email. It is shown on the privacy page. Check the price shown, then approve.
4. Wait until the service says it is live. Your link looks like `https://udane-xxxx.onrender.com`.
5. On Render open the service, then **Environment**, and copy the value of `SETUP_KEY`.
6. Open your-link/admin, paste the setup key, and make your admin account. Do this straight away. Keep the key private: it can also replace a lost admin PIN.

Keep one server only. The records are in one file on its disk, so never add a second instance or remove the disk.

## First day in the shop

1. **Shop phone (Android, Chrome):** open your-link/shop, make the account while standing in the shop, and press "save its location". In the Chrome menu choose **Add to Home screen**, and open it from there.
2. **You:** open admin and approve the shop.
3. **Shop phone:** Stock > Add from Excel for a whole list (.xlsx or .csv), or Stock > Add from list. Begin with the 30 items that sell most, with real prices and counts. Use Stock > Count the shelf to correct many at once.
4. **Shop phone:** Today > Shop details: add the shop's UPI ID and the online hours. Then press **Turn on alerts** and check that the test alert comes.
5. **Delivery partner's phone:** open your-link/ride, make an account. Approve it in admin. Turn on alerts.
6. **You:** add a Help number in admin > Prices and settings, then follow the "Ready for real customers" list in To do.
7. **You:** admin > Prices and settings: check the delivery charge, and add Udane's UPI ID if customers may pay the partner by UPI.

## Check these before real customers

- [ ] Cash bill, UPI bill (send ₹1 to check the QR goes to the right person), credit bill and repayment
- [ ] A loose item by weight, and by "how many rupees"
- [ ] Flight mode on: make two bills, close the app, open it again, flight mode off. Both bills must arrive
- [ ] Cancel a bill: stock comes back
- [ ] Count five items on the shelf at closing time and compare with Stock
- [ ] An order from a customer phone: accept, pack, collect with the code, deliver with the code
- [ ] An order with one item marked missing
- [ ] An order nobody answers: it closes after 10 minutes
- [ ] Shop phone locked with the screen off: the order alert still sounds
- [ ] At closing time: Today matches the cash box

Keep the shop's own bill book for the first week, in case something goes wrong.

## What this version does not do

- It does not take card or UPI payments by itself. A person checks that the money came, then presses the button.
- It does not send SMS. People sign in with a mobile number and a PIN they choose, and nobody checks the number belongs to them. The shop is told to call before packing a first order.
- It does not print bills or make GST invoices.

## For a developer

Node 22, SQLite (built in), two libraries. `npm ci`, then `SETUP_KEY=something-long npm start`, and open http://localhost:3000. `npm test` runs the server checks. Records live in `DATA_DIR/udane.db`; daily copies are in `DATA_DIR/backups`. Product photos are separate files in `DATA_DIR/photos` and are not in the backup. Alerts and location need https, or localhost. When you change anything in `public`, raise the number in `public/sw.js`.
To restore a backup: stop the server, replace `udane.db`, delete `udane.db-wal` and `udane.db-shm`, start it.
