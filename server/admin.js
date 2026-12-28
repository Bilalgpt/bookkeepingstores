import { openDb } from './db.js';
import { hashPassword } from './auth.js';
import { normalizePhone } from './ledger.js';

const [cmd, phoneArg, value] = process.argv.slice(2);
const db = openDb(process.env.DB_PATH || 'data/khata.db');
const store = phoneArg && db.prepare('SELECT id, name FROM stores WHERE phone = ?').get(normalizePhone(phoneArg));
if (!['set-password', 'link-number'].includes(cmd) || !value) {
  console.log('npm run admin -- set-password <store phone> <new password>\nnpm run admin -- link-number <store phone> <WhatsApp phone_number_id>');
  process.exit(1);
}
if (!store) { console.error('No store with that phone number.'); process.exit(1); }
if (cmd === 'set-password') {
  if (value.length < 8) { console.error('Use at least 8 characters.'); process.exit(1); }
  db.prepare('UPDATE stores SET password = ? WHERE id = ?').run(await hashPassword(value), store.id);
  db.prepare('DELETE FROM sessions WHERE store_id = ?').run(store.id);
} else db.prepare('UPDATE stores SET wa_phone_number_id = ?, wa_status = ? WHERE id = ?').run(value, 'connected', store.id);
console.log(`Done: ${store.name}`);
