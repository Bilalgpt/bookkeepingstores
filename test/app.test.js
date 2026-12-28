import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';

const db = openDb(':memory:'), sent = [];
const config = { timezone: 'Asia/Karachi', verifyToken: 'v', appSecret: 's', botPhoneNumberId: 'BOT', botNumber: '923000000000' };
const server = createApp({ db, config, send: async (to, body) => { sent.push({ to, body }); } });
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
