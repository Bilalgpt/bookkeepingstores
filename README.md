# Khata

A credit (udhaar) ledger for small stores: who took what, who paid, what is left, and when they promised to pay. It runs in the phone's browser.

- **Earnings:** money received and credit given today, in the last 7 days, this month, last month, or on chosen days. It counts payments recorded here, not cash sales or profit.
- **Send reminders:** the total left to collect and everyone who owes, overdue first. Each reminder is sent with one tap at a time, because WhatsApp links open one chat each.

- **Urdu or English screens:** switch with the button at the top. The choice is remembered on that phone. The language of messages to customers is a separate setting. Translations are in `public/i18n.js`.

## Run it

Needs Node 22.13 or newer. There is nothing to install.

    npm start        # http://localhost:3000
    npm test

To open it from a phone on the same Wi-Fi, copy `.env.example` to `.env`, set `HOST=0.0.0.0`, and visit `http://<computer's IP>:3000`.

All data is in `data/khata.db`. Back up that folder. To reset a forgotten password:

    npm run admin -- set-password 03001234567 newpassword

## Put it online with Railway

1. Create a service from this repo. `railway.json` holds the start command and health check.
2. Add a **Volume** mounted at `/data`. Without it, every deploy erases all records.
3. Set the variables `HOST=0.0.0.0`, `DB_PATH=/data/khata.db`, `TIMEZONE=Asia/Karachi` and `TRUST_PROXY=1`. WhatsApp values go here too, never in the repo.
4. Generate a domain under Settings > Networking.

Run one copy only, because the database is a single file.

## App stores

Ready on the site: `/privacy`, `/delete-account`, Settings > Delete my shop, PNG icons (`node tools/icons.mjs` redraws them) and a no-internet page.
Set `CONTACT_EMAIL` before submitting: it is shown publicly on those pages. After the Android app exists, set `ANDROID_PACKAGE` and `ANDROID_FINGERPRINTS` (upload key and Play signing key) so it opens full screen.

### Android app

`android/` is a small app (`app.khata`) that opens the live site full screen in Chrome. Website changes reach it without a new release.
It needs JDK 21, Gradle 9.6 or newer and Android SDK 36. The signing key is kept outside this repo and must never be committed.

```
cd android
gradle -PkhataKey=<folder>/key.properties :app:bundleRelease :app:assembleRelease
```

`key.properties` holds `storeFile`, `alias` and `password`. Upload the `.aab` to Play Console; install the `.apk` on a phone to test.
Raise `versionCode` in `android/app/build.gradle` for every upload. After the first upload, add Play's own signing fingerprint to `ANDROID_FINGERPRINTS`.

## WhatsApp

### 1. Send from the app (works now, no setup)
After saving an entry, tap **Send on WhatsApp**. WhatsApp opens with the message written; the owner presses send. **Send reminder** works the same way. Both messages include the date and time.

**Take photo** or **Choose from gallery** (**Add picture** on a computer) sends a photo with the message through the phone's Share screen: choose WhatsApp, then the customer. (WhatsApp links cannot carry pictures.) Photos are not stored in Khata.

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

Owners connect in Settings > **Connect WhatsApp Business**. The button appears once the server is set up.

**What Meta requires from you (the app's operator)**
1. Be a Meta Tech Provider or Solution Partner, with Advanced Access to `whatsapp_business_management` and `whatsapp_business_messaging`.
2. Host the app on HTTPS. In Facebook Login for Business > Settings, turn on the Client OAuth options including "Login with the JavaScript SDK", and add your domain to both Allowed domains and Valid OAuth redirect URIs.
3. In Facebook Login for Business > Configurations, create a "WhatsApp Embedded Signup" configuration.
4. Set `WA_APP_ID`, `WA_CONFIG_ID`, `WA_APP_SECRET` and `WA_VERIFY_TOKEN` in `.env` and restart.
5. Point the webhook at `https://<your address>/webhook` and subscribe to `smb_message_echoes`, `smb_app_state_sync` and `account_update`.

**What each store needs:** WhatsApp Business app 2.24.17 or newer, opened at least every 13 days.

**What the app does with the connection**
- It uses the store's Meta token once to connect, then discards it.
- It copies WhatsApp contact names so new customers get a real name. Contacts do not become customers by themselves.
- It does not request old chat history, so past messages are never recorded.
- If WhatsApp disconnects or pauses, the owner sees a warning on the home screen.

If a partner onboarded the number for you, skip the button and run `npm run admin -- link-number 03001234567 <phone_number_id>`. The webhooks must still be signed with your `WA_APP_SECRET`.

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
