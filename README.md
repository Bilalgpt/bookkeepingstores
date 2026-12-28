# Khata

A credit (udhaar) ledger for small stores: who took what, who paid, what is left, and when they promised to pay. It runs in the phone's browser.

## Run it

Needs Node 22.13 or newer. There is nothing to install.

    npm start        # http://localhost:3000
    npm test

To open it from a phone on the same Wi-Fi, copy `.env.example` to `.env`, set `HOST=0.0.0.0`, and visit `http://<computer's IP>:3000`.

All data is in `data/khata.db`. Back up that folder. To reset a forgotten password:

    npm run admin -- set-password 03001234567 newpassword

## WhatsApp

### 1. Send from the app (works now, no setup)
After saving an entry, tap **Send on WhatsApp**. WhatsApp opens with the message written; the owner presses send. **Send reminder** works the same way.

### 2. Owner texts a bot number (WhatsApp Cloud API)
The owner sends short messages to one number shared by all stores:

    Ali 500 udhaar - sugar
    Ali 300 wasool
    new Bilal 03001234567 500 udhaar
    Ali balance
    undo

Setup:
1. Put this app on a public HTTPS address.
2. Create a Meta developer app with WhatsApp and add a phone number.
3. Fill in the `WA_` values in `.env` and restart.
4. In Meta's webhook settings use `https://<your address>/webhook` and your `WA_VERIFY_TOKEN`, then subscribe to `messages`.
5. Each owner opens Settings > Link my WhatsApp, and sends the code shown.

### 3. Record messages sent to customers automatically (coexistence)
The owner writes "500 udhaar" to the customer in the WhatsApp Business app and it is recorded against that customer's number. Meta sends these as `smb_message_echoes`.

Meta only allows this for numbers onboarded by a Solution Partner or Tech Provider through Embedded Signup. The onboarding screen is not part of this app. Once a number is onboarded, subscribe to `smb_message_echoes` and connect it to its store:

    npm run admin -- link-number 03001234567 <phone_number_id>

Echoes must be signed with the same Meta app's `WA_APP_SECRET`.

### How messages are read
- Clear messages (one amount plus udhaar/credit or wasool/received/paid/jama) are recorded.
- Unclear ones wait under "needs your check". The app never guesses.
- Conversation that is not about a payment is not stored.
- Deleting or editing the WhatsApp message removes or updates the entry.
- Messages the app wrote end in `Khata#…` so they are not counted twice.

The word lists are at the top of `server/parser.js`; add local words there and an example to `test/parser.test.js`.

## Before real stores use it
- Host it behind HTTPS and back up the database daily.
- Phone numbers are not verified at sign-up.
- It needs an internet connection to save entries.
