import { openDb } from './db.js';
import { createApp } from './app.js';

const env = process.env;
const config = {
  timezone: env.TIMEZONE || 'Asia/Karachi',
  verifyToken: env.WA_VERIFY_TOKEN, appSecret: env.WA_APP_SECRET, accessToken: env.WA_ACCESS_TOKEN,
  botPhoneNumberId: env.WA_BOT_PHONE_NUMBER_ID, botNumber: env.WA_BOT_NUMBER, apiVersion: env.WA_API_VERSION || 'v27.0',
  trustProxy: env.TRUST_PROXY === '1',
  contactEmail: env.CONTACT_EMAIL, androidPackage: env.ANDROID_PACKAGE,
  androidFingerprints: env.ANDROID_FINGERPRINTS?.split(',').map((s) => s.trim()).filter(Boolean),
  appId: env.WA_APP_ID, configId: env.WA_CONFIG_ID,
};
const port = Number(env.PORT) || 3000, host = env.HOST || '127.0.0.1';
createApp({ db: openDb(env.DB_PATH || 'data/khata.db'), config }).listen(port, host, () => {
  console.log(`Khata is running at http://localhost:${port}`);
  if (!config.appSecret) console.log('WhatsApp webhooks are off (WA_APP_SECRET is not set).');
});
