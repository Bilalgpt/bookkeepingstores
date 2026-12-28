// Shared ledger operations used by both the HTTP API and the WhatsApp webhook.
export const MAX_AMOUNT = 1e12;

export function normalizePhone(input, countryCode = '92') {
  let d = String(input ?? '').trim();
  const intl = d.startsWith('+') || d.startsWith('00');
  d = d.replace(/\D/g, '');
  if (!d) return null;
  if (intl) d = d.replace(/^00/, '');
  else if (d.startsWith('0')) d = countryCode + d.slice(1);
  else if (!d.startsWith(countryCode) && d.length <= 10) d = countryCode + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

export function dateIn(tz, when = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(when);
}

const BALANCE = `COALESCE((SELECT SUM(CASE kind WHEN 'credit' THEN amount ELSE -amount END)
  FROM entries e WHERE e.customer_id = c.id), 0)`;

export function listCustomers(db, storeId) {
  return db.prepare(`SELECT c.id, c.name, c.phone, c.note, c.due_date, c.last_reminded, ${BALANCE} AS balance,
      (SELECT MAX(date) FROM entries e WHERE e.customer_id = c.id) AS last_date
    FROM customers c WHERE store_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE`).all(storeId);
}

export function getCustomer(db, storeId, id) {
  return db.prepare(`SELECT c.id, c.name, c.phone, c.note, c.due_date, ${BALANCE} AS balance
    FROM customers c WHERE store_id = ? AND id = ? AND archived = 0`).get(storeId, id);
}

// Money received and credit given between two dates, both included.
export function report(db, storeId, from, to) {
  const customers = db.prepare(`SELECT c.id, c.name, c.archived,
      SUM(CASE kind WHEN 'payment' THEN amount ELSE 0 END) AS received,
      SUM(CASE kind WHEN 'credit' THEN amount ELSE 0 END) AS credit
    FROM entries e JOIN customers c ON c.id = e.customer_id
    WHERE c.store_id = ? AND e.date BETWEEN ? AND ?
    GROUP BY c.id ORDER BY received DESC, c.name COLLATE NOCASE`).all(storeId, from, to);
  const sum = (k) => customers.reduce((s, c) => s + c[k], 0);
  return { from, to, received: sum('received'), credit: sum('credit'), customers };
}

export function clearDueIfSettled(db, storeId, customerId) {
  const c = getCustomer(db, storeId, customerId);
  if (c && c.balance <= 0 && c.due_date) db.prepare('UPDATE customers SET due_date = NULL WHERE id = ?').run(customerId);
}

export function addEntry(db, storeId, customerId, { kind, amount, note = '', date, due_date, waMessageId = null }) {
  const id = Number(db.prepare(`INSERT INTO entries (customer_id, kind, amount, note, date, wa_message_id)
    VALUES (?, ?, ?, ?, ?, ?)`).run(customerId, kind, amount, note, date, waMessageId).lastInsertRowid);
  if (due_date) db.prepare('UPDATE customers SET due_date = ? WHERE id = ?').run(due_date, customerId);
  clearDueIfSettled(db, storeId, customerId);
  return id;
}

export function addCustomer(db, storeId, { name, phone = null, note = '' }) {
  return Number(db.prepare('INSERT INTO customers (store_id, name, phone, note) VALUES (?, ?, ?, ?)')
    .run(storeId, name, phone, note).lastInsertRowid);
}

// WhatsApp identifies people by phone number, by user id, or both.
export function findByWhatsApp(db, storeId, phone, userId) {
  const by = (col, v) => v && db.prepare(`SELECT id, name, phone, wa_user_id FROM customers WHERE store_id = ? AND ${col} = ? AND archived = 0`).get(storeId, v);
  const byId = by('wa_user_id', userId), c = by('phone', phone) || byId;
  if (!c) return null;
  if (userId && !byId && !c.wa_user_id) db.prepare('UPDATE customers SET wa_user_id = ? WHERE id = ?').run(userId, c.id);
  if (phone && !c.phone) db.prepare('UPDATE customers SET phone = ? WHERE id = ?').run(phone, c.id);
  return c;
}

export function addFromWhatsApp(db, storeId, phone, userId, username) {
  const contact = db.prepare('SELECT name FROM wa_contacts WHERE store_id = ? AND key IN (?, ?)').get(storeId, phone ?? '', userId ?? '');
  const id = addCustomer(db, storeId, { name: contact?.name ?? (phone ? '+' + phone : username ? '@' + username : 'WhatsApp customer'), phone });
  if (userId) db.prepare('UPDATE customers SET wa_user_id = ? WHERE id = ?').run(userId, id);
  return id;
}

export function formatMoney(minor, currency) {
  return `${currency} ${(Math.abs(minor) / 100).toLocaleString('en-US', { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
