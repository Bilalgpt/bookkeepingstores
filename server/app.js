import http from 'node:http';
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tx } from './db.js';
import * as auth from './auth.js';
import { makeWhatsApp, validSignature } from './whatsapp.js';
import { connectStore, disconnectStore, makeGraph } from './connect.js';
import { addCustomer, addEntry, addFromWhatsApp, clearDueIfSettled, dateIn, findByWhatsApp, getCustomer, listCustomers, MAX_AMOUNT, normalizePhone, report } from './ledger.js';

const FILES = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/i18n.js': ['i18n.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/sw.js': ['sw.js', 'text/javascript'], '/offline.html': ['offline.html', 'text/html'],
  '/privacy': ['privacy.html', 'text/html'], '/delete-account': ['delete-account.html', 'text/html'],
  ...Object.fromEntries([180, 192, 512].map((n) => [`/icon-${n}.png`, [`icon-${n}.png`, 'image/png']])),
};
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };

const str = (v, label, max = 100, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) bad(`${label} is required`);
  if (s.length > max) bad(`${label} is too long`);
  return s;
};
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const date = (v, fallback) => v == null || v === '' ? fallback : isDate(v) ? v : bad('Date is not valid');
const amount = (v) => Number.isSafeInteger(v) && v > 0 && v <= MAX_AMOUNT ? v : bad('Enter an amount above zero');
const kind = (v) => ['credit', 'payment'].includes(v) ? v : bad('Choose credit or payment');
const phoneOf = (v, store) => {
  if (!v) return null;
  return normalizePhone(v, store.country_code) ?? bad('That phone number does not look right');
};

async function readBody(req, limit = 1e6) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) bad('Too large', 413); chunks.push(c); }
  return Buffer.concat(chunks);
}
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; // stop spreadsheets running it as a formula
  return `"${s.replaceAll('"', '""')}"`;
};

export function createApp({ db, config, send, graph = makeGraph(config) }) {
  const signup = config.appId && config.configId && config.appSecret ? { app_id: config.appId, config_id: config.configId, version: config.apiVersion } : null;
  // Meta's sign-up script is only allowed when that feature is switched on.
  const csp = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" + (signup
    ? "; script-src 'self' https://connect.facebook.net; frame-src https://www.facebook.com https://web.facebook.com; connect-src 'self' https://www.facebook.com https://web.facebook.com https://graph.facebook.com; img-src 'self' https://www.facebook.com" : '');
  const handleWebhook = makeWhatsApp(db, config, send);
  const attempts = new Map();
  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const contact = config.contactEmail ? `Email <a href="mailto:${escapeHtml(config.contactEmail)}">${escapeHtml(config.contactEmail)}</a>.` : 'Contact the person who gave you Khata.';
  const today = () => dateIn(config.timezone);
  const unique = (fn, msg) => { try { return fn(); } catch (e) { if (/UNIQUE/.test(e.message)) bad(msg, 409); throw e; } };
  const customerOr404 = (store, id) => getCustomer(db, store.id, Number(id)) ?? bad('Customer not found', 404);
  const publicStore = (s) => ({
    name: s.name, phone: s.phone, currency: s.currency, lang: s.lang, country_code: s.country_code,
    bot_number: config.botNumber || null, bot_linked: s.wa_sender, auto_linked: Boolean(s.wa_phone_number_id), auto_status: s.wa_status, signup, today: today(),
  });

  function throttle(key) {
    const now = Date.now();
    if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const a = attempts.get(key);
    const cur = a && a.until > now ? a : { n: 0, until: now + 15 * 60e3 };
    if (++cur.n > 10) bad('Too many tries. Wait 15 minutes.', 429);
    attempts.set(key, cur);
  }

  const publicRoutes = {
    'POST /api/signup': async ({ body, login, ip }) => {
      throttle('signup' + ip);
      const name = str(body.name, 'Shop name');
      const phone = normalizePhone(body.phone) ?? bad('That phone number does not look right');
      const pw = typeof body.password === 'string' ? body.password : '';
      if (pw.length < 8 || pw.length > 200) bad('Use a password of at least 8 characters');
      const hash = await auth.hashPassword(pw);
      const { lastInsertRowid } = unique(() => db.prepare('INSERT INTO stores (name, phone, password) VALUES (?, ?, ?)').run(name, phone, hash),
        'That phone number already has an account. Log in instead.');
      return login(Number(lastInsertRowid));
    },
    'POST /api/login': async ({ body, login, ip }) => {
      const phone = normalizePhone(body.phone) ?? '';
      throttle('login' + ip + phone);
      const store = db.prepare('SELECT id, password FROM stores WHERE phone = ?').get(phone);
      if (!await auth.checkPassword(String(body.password ?? '').slice(0, 200), store?.password)) bad('Phone number or password is wrong', 401);
      attempts.delete('login' + ip + phone);
      return login(store.id);
    },
  };

  const routes = [
    ['GET', /^\/api\/me$/, ({ store }) => publicStore(store)],
    ['GET', /^\/api\/customers$/, ({ store }) => ({
      customers: listCustomers(db, store.id), today: today(), auto_status: store.wa_status,
      review: db.prepare("SELECT COUNT(*) n FROM wa_messages WHERE store_id = ? AND status = 'review'").get(store.id).n,
    })],
    ['POST', /^\/api\/customers$/, ({ store, body }) => {
      const c = { name: str(body.name, 'Name'), phone: phoneOf(body.phone, store), note: str(body.note, 'Note', 300, false) };
      return { id: unique(() => addCustomer(db, store.id, c), 'Another customer already has that phone number') };
    }],
    ['GET', /^\/api\/customers\/(\d+)$/, ({ store, params }) => {
      const customer = customerOr404(store, params[0]);
      const entries = db.prepare(`SELECT id, kind, amount, note, date, wa_message_id IS NOT NULL AS whatsapp
        FROM entries WHERE customer_id = ? ORDER BY date, id`).all(customer.id);
      return { customer, entries, today: today() };
    }],
    ['PUT', /^\/api\/customers\/(\d+)$/, ({ store, params, body }) => {
      const c = customerOr404(store, params[0]);
      const phone = phoneOf(body.phone, store);
      // A different number is a different WhatsApp account, so forget the old user id.
      unique(() => db.prepare(`UPDATE customers SET name = ?, phone = ?, note = ?, due_date = ?,
          wa_user_id = CASE WHEN ? THEN NULL ELSE wa_user_id END WHERE id = ?`)
        .run(str(body.name, 'Name'), phone, str(body.note, 'Note', 300, false), date(body.due_date, null), c.phone && c.phone !== phone ? 1 : 0, c.id),
      'Another customer already has that phone number');
      return {};
    }],
    ['DELETE', /^\/api\/customers\/(\d+)$/, ({ store, params }) => {
      const c = customerOr404(store, params[0]);
      if (c.balance !== 0) bad('Settle the balance before removing this customer', 409);
      db.prepare('UPDATE customers SET archived = 1 WHERE id = ?').run(c.id);
      return {};
    }],
    ['POST', /^\/api\/customers\/(\d+)\/entries$/, ({ store, params, body }) => {
      const c = customerOr404(store, params[0]);
      const e = { kind: kind(body.kind), amount: amount(body.amount), note: str(body.note, 'Note', 300, false), date: date(body.date, today()), due_date: date(body.due_date, null) };
      const id = tx(db, () => addEntry(db, store.id, c.id, e));
      return { id, customer: getCustomer(db, store.id, c.id) };
    }],
    ['DELETE', /^\/api\/entries\/(\d+)$/, ({ store, params }) => {
      const e = db.prepare('SELECT e.id, e.customer_id FROM entries e JOIN customers c ON c.id = e.customer_id WHERE e.id = ? AND c.store_id = ?').get(Number(params[0]), store.id) ?? bad('Entry not found', 404);
      tx(db, () => { db.prepare('DELETE FROM entries WHERE id = ?').run(e.id); clearDueIfSettled(db, store.id, e.customer_id); });
      return {};
    }],
    ['GET', /^\/api\/report$/, ({ store, query }) => {
      const from = date(query.get('from'), today()), to = date(query.get('to'), today());
      if (from > to) bad('The first day must be before the last day');
      const left = listCustomers(db, store.id).reduce((s, c) => s + Math.max(0, c.balance), 0);
      return { ...report(db, store.id, from, to), left, today: today() };
    }],
    ['POST', /^\/api\/customers\/(\d+)\/reminded$/, ({ store, params }) => {
      db.prepare('UPDATE customers SET last_reminded = ? WHERE id = ?').run(today(), customerOr404(store, params[0]).id);
      return {};
    }],
    ['GET', /^\/api\/inbox$/, ({ store }) => db.prepare(`SELECT w.id, w.body, w.peer, w.date, w.customer_id, c.name AS customer_name
      FROM wa_messages w LEFT JOIN customers c ON c.id = w.customer_id AND c.archived = 0
      WHERE w.store_id = ? AND w.status = 'review' ORDER BY w.id DESC LIMIT 200`).all(store.id)],
    ['POST', /^\/api\/inbox\/(\d+)$/, ({ store, params, body }) => tx(db, () => {
      const m = db.prepare("SELECT * FROM wa_messages WHERE id = ? AND store_id = ? AND status = 'review'").get(Number(params[0]), store.id) ?? bad('Already handled', 404);
      if (body.action === 'ignore') {
        db.prepare("UPDATE wa_messages SET status = 'ignored', body = '' WHERE id = ?").run(m.id);
        return {};
      }
      const e = { kind: kind(body.kind), amount: amount(body.amount) };
      let customer = m.customer_id && getCustomer(db, store.id, m.customer_id);
      customer ||= findByWhatsApp(db, store.id, m.peer, m.peer_user_id);
      if (!customer && !m.peer && !m.peer_user_id) bad('WhatsApp did not say who this was. Add the entry from the customer page.');
      const id = customer?.id ?? addFromWhatsApp(db, store.id, m.peer, m.peer_user_id);
      addEntry(db, store.id, id, { ...e, note: m.body.slice(0, 200), date: m.date, waMessageId: m.id });
      db.prepare("UPDATE wa_messages SET status = 'recorded', customer_id = ? WHERE id = ?").run(id, m.id);
      return { customer_id: id };
    })],
    ['DELETE', /^\/api\/account$/, async ({ store, body }) => {
      throttle('delete' + store.id);
      if (!await auth.checkPassword(String(body.password ?? '').slice(0, 200), store.password)) bad('Password is wrong', 403);
      db.prepare('DELETE FROM stores WHERE id = ?').run(store.id); // customers, entries, messages and logins go with it
      return {};
    }],
    ['PUT', /^\/api\/settings$/, ({ store, body }) => {
      const cc = str(body.country_code, 'Country code', 4).replace('+', '');
      if (!/^[1-9]\d{0,2}$/.test(cc)) bad('Country code is not valid');
      db.prepare('UPDATE stores SET name = ?, currency = ?, country_code = ?, lang = ? WHERE id = ?')
        .run(str(body.name, 'Shop name'), str(body.currency, 'Currency', 6), cc, body.lang === 'en' ? 'en' : 'ur', store.id);
      return {};
    }],
    ['POST', /^\/api\/whatsapp$/, ({ store, body }) => {
      if (!signup) bad('Connecting WhatsApp is not set up on this server yet');
      if (!/^\d{5,30}$/.test(body.waba_id ?? '')) bad('Meta did not say which account to connect. Please try again.');
      return connectStore({ db, config, graph, store, code: str(body.code, 'Code', 2000), wabaId: body.waba_id });
    }],
    ['DELETE', /^\/api\/whatsapp$/, ({ store }) => { tx(db, () => disconnectStore(db, store.id)); return {}; }],
    ['POST', /^\/api\/link-code$/, ({ store }) => {
      if (!config.botNumber) bad('The WhatsApp bot is not set up on this server yet');
      const code = String(randomInt(100000, 1000000));
      unique(() => db.prepare('UPDATE stores SET link_code = ?, link_expires = ? WHERE id = ?').run(code, Date.now() + 15 * 60e3, store.id), 'Try again');
      return { code };
    }],
  ];

  function exportCsv(store) {
    const rows = db.prepare(`SELECT c.name, c.phone, e.date, e.kind, e.amount, e.note FROM entries e
      JOIN customers c ON c.id = e.customer_id WHERE c.store_id = ? ORDER BY c.name COLLATE NOCASE, e.date, e.id`).all(store.id);
    return '\ufeff' + [['Customer', 'Phone', 'Date', 'Type', 'Amount', 'Note'],
      ...rows.map((r) => [r.name, r.phone, r.date, r.kind, r.amount / 100, r.note])].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const { pathname } = url;
    const reply = (status, data, headers = {}) => {
      const text = typeof data === 'string';
      res.writeHead(status, { 'content-type': text ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
      res.end(text ? data : JSON.stringify(data));
    };

    if (pathname === '/webhook' && req.method === 'GET') {
      const q = url.searchParams;
      if (config.verifyToken && q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === config.verifyToken) return reply(200, q.get('hub.challenge') ?? '');
      return reply(403, 'Forbidden');
    }
    if (pathname === '/webhook' && req.method === 'POST') {
      const raw = await readBody(req, 5e6);
      if (!validSignature(raw, req.headers['x-hub-signature-256'], config.appSecret)) return reply(401, 'Bad signature');
      handleWebhook(JSON.parse(raw)); // a failure returns 500, so Meta retries
      return reply(200, 'OK');
    }
    // Proves to Android that the store app and this site belong together, so it opens full screen.
    if (pathname === '/.well-known/assetlinks.json' && config.androidPackage && config.androidFingerprints?.length)
      return reply(200, [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: config.androidPackage, sha256_cert_fingerprints: config.androidFingerprints } }]);
    if (FILES[pathname] && req.method === 'GET') {
      const [file, type] = FILES[pathname];
      let data = await readFile(new URL('../public/' + file, import.meta.url));
      if (pathname === '/privacy' || pathname === '/delete-account') data = data.toString().replace('{{CONTACT}}', () => contact);
      res.writeHead(200, { 'content-type': type.startsWith('image/') ? type : type + '; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
        'content-security-policy': csp });
      return res.end(data);
    }
    if (!pathname.startsWith('/api/')) return reply(404, 'Not found');

    const secure = req.headers['x-forwarded-proto'] === 'https';
    const token = req.headers.cookie?.match(/(?:^|;\s*)sid=([\w-]+)/)?.[1];
    let body = {};
    if (req.method !== 'GET') {
      // Requiring JSON stops other websites from submitting forms here.
      if (!req.headers['content-type']?.startsWith('application/json')) bad('Send JSON', 415);
      try { body = JSON.parse((await readBody(req)).toString() || '{}'); } catch (e) { if (e.status) throw e; bad('Bad JSON'); }
      if (!body || typeof body !== 'object') bad('Bad JSON');
    }
    const open = publicRoutes[`${req.method} ${pathname}`];
    if (open) {
      const login = (id) => auth.cookie(auth.createSession(db, id), secure);
      return reply(200, {}, { 'set-cookie': await open({ body, login, ip: (config.trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress }) });
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
      auth.endSession(db, token);
      return reply(200, {}, { 'set-cookie': auth.cookie('', secure) });
    }
    const store = auth.sessionStore(db, token) || bad('Please log in', 401);
    if (pathname === '/api/export.csv' && req.method === 'GET')
      return reply(200, exportCsv(store), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="khata-${today()}.csv"` });
    for (const [method, re, fn] of routes) {
      const m = method === req.method && pathname.match(re);
      if (m) return reply(200, await fn({ store, body, query: url.searchParams, params: m.slice(1) }));
    }
    bad('Not found', 404);
  }

  return http.createServer((req, res) => handle(req, res).catch((e) => {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.end();
    res.writeHead(e.status ?? 500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: e.status ? e.message : 'Something went wrong. Please try again.' }));
  }));
}
