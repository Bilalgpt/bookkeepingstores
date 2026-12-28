import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';

const db = openDb(':memory:'), sent = [];
const config = { timezone: 'Asia/Karachi', verifyToken: 'v', appSecret: 's', botPhoneNumberId: 'BOT', botNumber: '923000000000', appId: 'APP', configId: 'CFG', apiVersion: 'v27.0',
  contactEmail: 'help@example.test', androidPackage: 'test.khata', androidFingerprints: ['AA:BB'] };
const calls = [];
let numbers = [{ id: 'STORE_B', display_phone_number: '+92 300 2222222', is_on_biz_app: true }];
const graph = async (method, path, opts) => {
  calls.push({ method, path, ...opts });
  if (path === 'oauth/access_token') { if (opts.query.code !== 'good') throw new Error('bad code'); return { access_token: 'TOKEN' }; }
  return path.endsWith('/phone_numbers') ? { data: numbers } : { success: true };
};
const server = createApp({ db, config, graph, send: async (to, body) => { sent.push({ to, body }); } });
let base, a, b;

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    const text = await res.text();
    return { status: res.status, data: res.headers.get('content-type').includes('json') ? JSON.parse(text) : text };
  };
}
async function hook(payload, secret = 's') {
  const raw = JSON.stringify(payload);
  return (await fetch(base + '/webhook', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') } })).status;
}
const wrap = (field, value) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field, value }] }] });
const echo = (m, id = 'STORE_A') => hook(wrap('smb_message_echoes', { messaging_product: 'whatsapp', metadata: { phone_number_id: id }, message_echoes: [{ from: '923001111111', to: '923331234567', timestamp: '1798459200', ...m }] }));
const textEcho = (id, body) => echo({ id, type: 'text', text: { body } });
let n = 0;
const bot = async (body, from = '923001111111', id = 'bot' + ++n) => {
  sent.length = 0;
  assert.equal(await hook(wrap('messages', { metadata: { phone_number_id: 'BOT' }, messages: [{ from, id, timestamp: '1798459200', type: 'text', text: { body } }] })), 200);
  return sent[0]?.body;
};
const balance = async (name) => (await a('GET', '/api/customers')).data.customers.find((c) => c.name === name)?.balance;

before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  a = client(); b = client();
  assert.equal((await a('POST', '/api/signup', { name: 'Store A', phone: '03001111111', password: 'password1' })).status, 200);
  assert.equal((await b('POST', '/api/signup', { name: 'Store B', phone: '03002222222', password: 'password2' })).status, 200);
  db.prepare("UPDATE stores SET wa_phone_number_id = 'STORE_A' WHERE phone = '923001111111'").run();
});
after(() => { server.closeAllConnections(); server.close(); });

test('login is required and wrong passwords fail', async () => {
  assert.equal((await client()('GET', '/api/customers')).status, 401);
  assert.equal((await client()('POST', '/api/login', { phone: '03001111111', password: 'nope' })).status, 401);
  assert.equal((await client()('POST', '/api/login', { phone: '+92 300 1111111', password: 'password1' })).status, 200);
});

test('credit, part payment, due date, and store isolation', async () => {
  const { data: { id } } = await a('POST', '/api/customers', { name: 'Ali', phone: '0321 1234567' });
  assert.equal((await a('POST', '/api/customers', { name: 'Dup', phone: '+923211234567' })).status, 409);
  await a('POST', `/api/customers/${id}/entries`, { kind: 'credit', amount: 100000, due_date: '2027-01-31' });
  let r = await a('POST', `/api/customers/${id}/entries`, { kind: 'payment', amount: 40050 });
  assert.equal(r.data.customer.balance, 59950);
  assert.equal(r.data.customer.due_date, '2027-01-31');
  assert.equal((await a('DELETE', `/api/customers/${id}`)).status, 409);
  for (const amount of [0, -5, 1.5, '100']) assert.equal((await a('POST', `/api/customers/${id}/entries`, { kind: 'credit', amount })).status, 400);
  assert.equal((await b('GET', `/api/customers/${id}`)).status, 404);
  assert.equal((await b('POST', `/api/customers/${id}/entries`, { kind: 'credit', amount: 1 })).status, 404);
  const entry = (await a('GET', `/api/customers/${id}`)).data.entries[0].id;
  assert.equal((await b('DELETE', `/api/entries/${entry}`)).status, 404);
  r = await a('POST', `/api/customers/${id}/entries`, { kind: 'payment', amount: 59950 });
  assert.equal(r.data.customer.due_date, null);
  assert.match((await a('GET', '/api/export.csv')).data, /"Ali","923211234567"/);
});

test('webhook rejects bad signatures and verifies token', async () => {
  assert.equal(await hook({}, 'wrong'), 401);
  assert.equal(await (await fetch(base + '/webhook?hub.mode=subscribe&hub.verify_token=v&hub.challenge=42')).text(), '42');
  assert.equal((await fetch(base + '/webhook?hub.mode=subscribe&hub.verify_token=x')).status, 403);
});

test('messages to customers are recorded once, edited and revoked', async () => {
  const who = '+923331234567';
  await textEcho('m1', '1000 udhaar'); await textEcho('m1', '1000 udhaar');
  await textEcho('m2', '300 wasool, 700 baqi');
  await textEcho('m3', 'Rs 1000 udhaar\n\nKhata#5');
  assert.equal(await balance(who), 70000);
  await echo({ id: 'e1', type: 'edit', edit: { original_message_id: 'm1', message: { type: 'text', text: { body: '1200 udhaar' } } } });
  assert.equal(await balance(who), 90000);
  await echo({ id: 'r1', type: 'revoke', revoke: { original_message_id: 'm2' } });
  await textEcho('m2', '300 wasool, 700 baqi'); // late retry must not bring it back
  assert.equal(await balance(who), 120000);
  await textEcho('m9', 'Salam, kal milte hain');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM wa_messages WHERE wamid = 'm9'").get().n, 0);
});

test('unclear messages wait for the owner', async () => {
  await textEcho('u1', 'total 1500, 500 paid');
  const { data } = await a('GET', '/api/inbox');
  assert.equal(data.length, 1);
  assert.equal((await b('GET', '/api/inbox')).data.length, 0);
  assert.equal((await b('POST', `/api/inbox/${data[0].id}`, { kind: 'payment', amount: 1 })).status, 404);
  assert.equal((await a('POST', `/api/inbox/${data[0].id}`, { kind: 'payment', amount: 50000 })).status, 200);
  assert.equal(await balance('+923331234567'), 70000);
});

test('bot: link, record, ambiguity, new customer, undo', async () => {
  assert.match(await bot('Ali 500 udhaar'), /not linked/);
  const { code } = (await a('POST', '/api/link-code')).data;
  assert.match(await bot('LINK ' + code), /Linked to Store A/);
  assert.match(await bot('LINK ' + code, '923009999999'), /wrong or has expired/);
  assert.match(await bot('Ali 500 udhaar - sugar', undefined, 'same'), /Ali: Rs 500 udhaar[^]*Baqi: Rs 500/);
  assert.equal(await bot('Ali 500 udhaar - sugar', undefined, 'same'), undefined);
  assert.equal(await balance('Ali'), 50000);
  assert.match(await bot('Ali Raza 500 udhaar'), /No customer called "Ali Raza"/);
  assert.match(await bot('new Ali Raza 03451234567 200 udhaar'), /Baqi: Rs 200/);
  await bot('new Umar Raza 100 udhaar');
  assert.match(await bot('Raza 50 wasool'), /Which one/);
  assert.match(await bot('undo'), /Umar Raza/);
  assert.equal(await balance('Umar Raza'), 0);
  assert.match(await bot('ali balance'), /Baqi: Rs 500/);
});

test('store connects its own WhatsApp Business number', async () => {
  assert.equal((await b('POST', '/api/whatsapp', { code: 'bad', waba_id: '5550001' })).status, 400);
  assert.equal((await b('POST', '/api/whatsapp', { code: 'good', waba_id: '../me' })).status, 400);
  const saved = numbers;
  numbers = [{ ...saved[0], is_on_biz_app: false }];
  assert.match((await b('POST', '/api/whatsapp', { code: 'good', waba_id: '5550001' })).data.error, /not in use/);
  numbers = [{ ...saved[0], id: 'STORE_A' }];
  assert.match((await b('POST', '/api/whatsapp', { code: 'good', waba_id: '5550001' })).data.error, /another shop/);
  numbers = saved; calls.length = 0;
  assert.deepEqual((await b('POST', '/api/whatsapp', { code: 'good', waba_id: '5550001' })).data, { number: '+92 300 2222222', contacts: true });
  assert.deepEqual(calls.map((c) => c.method + ' ' + c.path), ['GET oauth/access_token', 'GET 5550001/phone_numbers', 'POST 5550001/subscribed_apps', 'POST STORE_B/smb_app_data']);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM stores').all()).includes('TOKEN'));
});

test('contact names, and customers whose phone number is hidden', async () => {
  const list = async () => (await b('GET', '/api/customers')).data.customers.map((c) => [c.name, c.phone, c.balance]);
  const contact = (contact, action = 'add') => hook(wrap('smb_app_state_sync', { metadata: { phone_number_id: 'STORE_B' }, state_sync: [{ type: 'contact', action, contact }] }));
  const say = (id, body, who) => hook(wrap('smb_message_echoes', { metadata: { phone_number_id: 'STORE_B' }, contacts: [{ user_id: who.to_user_id, profile: { username: who.username } }],
    message_echoes: [{ id, to: who.to, to_user_id: who.to_user_id, timestamp: '1798459200', type: 'text', text: { body } }] }));
  await contact({ full_name: 'Pablo Morales', phone_number: '923005550001' });
  assert.deepEqual(await list(), []); // contacts alone never become customers
  await say('h1', '500 udhaar', { to: '923005550001', to_user_id: 'PK.1' });
  await say('h2', '200 wasool', { to_user_id: 'PK.1' });
  assert.deepEqual(await list(), [['Pablo Morales', '923005550001', 30000]]);
  await say('h3', '100 udhaar', { to_user_id: 'PK.2', username: 'zara' });
  assert.deepEqual((await list())[0], ['@zara', null, 10000]);
  await contact({ full_name: 'Zara Khan', user_id: 'PK.2' });
  await contact({ full_name: 'Someone Else', phone_number: '923005550001' });
  assert.deepEqual((await list()).map((c) => c[0]), ['Pablo Morales', 'Zara Khan']);
  await say('h4', 'total 900, 100 paid', { to_user_id: 'PK.3' });
  const [item] = (await b('GET', '/api/inbox')).data;
  assert.equal((await b('POST', '/api/inbox/' + item.id, { kind: 'payment', amount: 10000 })).status, 200);
  assert.equal((await list()).length, 3);
});

test('disconnection is shown to the owner', async () => {
  const update = (event, id, time, extra) => hook({ entry: [{ id, time, changes: [{ field: 'account_update', value: { event, ...extra } }] }] });
  const status = async () => { const { data } = await b('GET', '/api/me'); return [data.auto_linked, data.auto_status]; };
  const now = Math.floor(Date.now() / 1000) + 5;
  await update('ACCOUNT_OFFBOARDED', '5550001', now); assert.deepEqual(await status(), [true, 'paused']);
  await update('ACCOUNT_RECONNECTED', '5550001', now); assert.deepEqual(await status(), [true, 'connected']);
  await update('PARTNER_REMOVED', 'PARTNER', 1000, { waba_info: { waba_id: '5550001' } }); assert.deepEqual(await status(), [true, 'connected']);
  await update('PARTNER_REMOVED', 'PARTNER', now, { waba_info: { waba_id: '5550001' } }); assert.deepEqual(await status(), [false, 'disconnected']);
  assert.equal((await b('GET', '/api/customers')).data.customers.length, 3);
});

test('sign-up limit is per visitor behind a proxy', async () => {
  const proxied = createApp({ db: openDb(':memory:'), config: { ...config, trustProxy: true }, graph, send: async () => {} });
  await new Promise((r) => proxied.listen(0, '127.0.0.1', r));
  const signup = async (ip) => (await fetch(`http://127.0.0.1:${proxied.address().port}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: '{}' })).status;
  for (let i = 0; i < 10; i++) assert.equal(await signup('1.1.1.1'), 400);
  assert.equal(await signup('1.1.1.1'), 429);
  assert.equal(await signup('2.2.2.2'), 400);
  proxied.closeAllConnections(); proxied.close();
});

test('earnings for chosen days, and reminder dates', async () => {
  const c = client();
  await c('POST', '/api/signup', { name: 'Store C', phone: '03003333333', password: 'password3' });
  const { data: { id } } = await c('POST', '/api/customers', { name: 'Hina', phone: '03451112222' });
  const add = (kind, amount, date) => c('POST', `/api/customers/${id}/entries`, { kind, amount, date });
  await add('credit', 100000, '2026-10-31'); await add('payment', 20000, '2026-11-01');
  await add('payment', 30000, '2026-11-30'); await add('payment', 5000, '2026-12-01');
  const { data } = await c('GET', '/api/report?from=2026-11-01&to=2026-11-30');
  assert.deepEqual([data.received, data.credit, data.left, data.customers.length], [50000, 0, 45000, 1]);
  assert.equal((await c('GET', '/api/report?from=2026-10-31&to=2026-10-31')).data.credit, 100000);
  assert.equal((await c('GET', '/api/report?from=2026-12-02&to=2026-12-01')).status, 400);
  assert.equal((await c('GET', '/api/report?from=junk')).status, 400);
  assert.ok(!(await a('GET', '/api/report?from=2026-01-01&to=2026-12-31')).data.customers.some((x) => x.name === 'Hina'));
  assert.equal((await a('POST', `/api/customers/${id}/reminded`)).status, 404);
  assert.equal((await c('POST', `/api/customers/${id}/reminded`)).status, 200);
  const list = (await c('GET', '/api/customers')).data;
  assert.equal(list.customers[0].last_reminded, list.today);
});

test('deleting a shop removes everything of that shop only', async () => {
  const count = (table) => db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n;
  const others = db.prepare("SELECT COUNT(*) n FROM entries e JOIN customers c ON c.id = e.customer_id JOIN stores s ON s.id = c.store_id WHERE s.phone <> '923001111111'").get().n;
  const id = db.prepare("SELECT id FROM stores WHERE phone = '923001111111'").get().id;
  assert.ok(db.prepare('SELECT COUNT(*) n FROM wa_messages WHERE store_id = ? AND customer_id IS NOT NULL').get(id).n > 0);
  assert.equal((await a('DELETE', '/api/account', { password: 'wrong' })).status, 403);
  assert.equal((await a('GET', '/api/me')).status, 200);
  assert.equal((await a('DELETE', '/api/account', { password: 'password1' })).status, 200);
  assert.equal((await a('GET', '/api/me')).status, 401);
  for (const table of ['customers', 'wa_messages', 'sessions', 'wa_contacts']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE store_id = ?`).get(id).n, 0, table);
  assert.equal(count('entries'), others);
  assert.ok(others > 0);
});

test('pages and files the app stores need', async () => {
  const get = (p) => fetch(base + p);
  const privacy = await (await get('/privacy')).text();
  assert.match(privacy, /help@example\.test/); assert.doesNotMatch(privacy, /\{\{/);
  assert.equal((await get('/delete-account')).status, 200);
  assert.equal((await get('/icon-512.png')).headers.get('content-type'), 'image/png');
  assert.equal((await (await get('/.well-known/assetlinks.json')).json())[0].target.package_name, 'test.khata');
  const manifest = await (await get('/manifest.webmanifest')).json();
  for (const i of manifest.icons) assert.equal((await get(i.src)).status, 200);
});
