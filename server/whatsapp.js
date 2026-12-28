import { createHmac, timingSafeEqual } from 'node:crypto';
import { tx } from './db.js';
import { parseMessage, parseCommand } from './parser.js';
import { disconnectStore } from './connect.js';
import { addEntry, addCustomer, addFromWhatsApp, clearDueIfSettled, dateIn, findByWhatsApp, formatMoney, getCustomer, listCustomers, normalizePhone } from './ledger.js';

export function validSignature(raw, header, secret) {
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex'));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function makeWhatsApp(db, config, send = cloudSender(config)) {
  const getMsg = (storeId, wamid) => db.prepare('SELECT * FROM wa_messages WHERE store_id = ? AND wamid = ?').get(storeId, wamid);
  const putMsg = (storeId, wamid, m) => Number(db.prepare(`INSERT INTO wa_messages (store_id, wamid, customer_id, peer, peer_user_id, body, status, date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(storeId, wamid, m.customerId ?? null, m.peer ?? null, m.userId ?? null, m.body ?? '', m.status, m.date).lastInsertRowid);
  const msgDate = (m) => dateIn(config.timezone, Number(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : new Date());

  // Remove whatever a message recorded. Keeps a tombstone so late webhook retries cannot bring it back.
  function retract(store, wamid, date) {
    const old = getMsg(store.id, wamid);
    if (!old) return putMsg(store.id, wamid, { status: 'removed', date });
    const touched = db.prepare('SELECT DISTINCT customer_id FROM entries WHERE wa_message_id = ?').all(old.id);
    db.prepare('DELETE FROM entries WHERE wa_message_id = ?').run(old.id);
    db.prepare("UPDATE wa_messages SET status = 'removed', body = '' WHERE id = ?").run(old.id);
    for (const t of touched) clearDueIfSettled(db, store.id, t.customer_id);
    return old.id;
  }

  // The owner messaged a customer from their own WhatsApp Business app.
  function handleEcho(store, m, contacts = []) {
    const date = msgDate(m);
    if (m.type === 'revoke') return void retract(store, m.revoke.original_message_id, date);
    const isEdit = m.type === 'edit';
    const content = isEdit ? m.edit.message : m;
    const wamid = isEdit ? m.edit.original_message_id : m.id;
    const body = content?.text?.body ?? content?.[content?.type]?.caption ?? '';
    const existing = getMsg(store.id, wamid);
    if (existing && !isEdit) return; // webhook retry

    const { status, entries } = parseMessage(body);
    let msgId = isEdit ? retract(store, wamid, date) : null;
    // Ordinary conversation is never stored.
    if (status === 'ignore') return;

    const peer = normalizePhone('+' + (m.to ?? '')), userId = m.to_user_id ?? null;
    let customer = existing?.customer_id ? getCustomer(db, store.id, existing.customer_id) : null;
    customer ||= findByWhatsApp(db, store.id, peer, userId);
    let customerId = customer?.id ?? null;
    const record = status === 'record' && (customerId || peer || userId);
    if (record && !customerId) {
      const username = contacts.find((c) => userId ? c.user_id === userId : c.wa_id === m.to)?.profile?.username;
      customerId = addFromWhatsApp(db, store.id, peer, userId, username);
    }

    const row = { customerId, peer, userId, body, status: record ? 'recorded' : 'review', date };
    if (msgId) db.prepare('UPDATE wa_messages SET customer_id = ?, peer = ?, peer_user_id = ?, body = ?, status = ? WHERE id = ?').run(customerId, peer, userId, body, row.status, msgId);
    else msgId = putMsg(store.id, wamid, row);
    if (record) for (const e of entries) addEntry(db, store.id, customerId, { ...e, note: body.slice(0, 200), date, waMessageId: msgId });
  }

  // Names from the owner's WhatsApp contacts. They never create customers, only name them.
  function handleContact(store, { type, action, contact }) {
    if (type !== 'contact' || !contact) return;
    const phone = normalizePhone('+' + (contact.phone_number ?? ''));
    const name = String(contact.full_name || contact.first_name || '').trim().slice(0, 100);
    for (const key of [phone, contact.user_id].filter(Boolean)) {
      if (action === 'remove') db.prepare('DELETE FROM wa_contacts WHERE store_id = ? AND key = ?').run(store.id, key);
      else if (name) db.prepare('INSERT INTO wa_contacts VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET name = excluded.name').run(store.id, key, name);
    }
    if (action === 'remove' || !name) return;
    const c = findByWhatsApp(db, store.id, phone, contact.user_id);
    // Replace placeholder names only, never one the owner typed.
    if (c && (c.name === '+' + c.phone || c.name.startsWith('@') || c.name === 'WhatsApp customer'))
      db.prepare('UPDATE customers SET name = ? WHERE id = ?').run(name, c.id);
  }

  function handleAccount(entry, value) {
    const store = db.prepare('SELECT id, wa_connected_at FROM stores WHERE wa_waba_id = ?').get(String(value.waba_info?.waba_id ?? entry.id));
    if (!store || Number(entry.time) < store.wa_connected_at) return; // late notice about an earlier connection
    if (value.event === 'PARTNER_REMOVED') disconnectStore(db, store.id, 'disconnected');
    const status = { ACCOUNT_OFFBOARDED: 'paused', ACCOUNT_RECONNECTED: 'connected' }[value.event];
    if (status) db.prepare('UPDATE stores SET wa_status = ? WHERE id = ?').run(status, store.id);
  }

  function findCustomers(store, name) {
    const tokens = (s) => s.toLowerCase().split(/\s+/).filter(Boolean);
    const q = tokens(name), all = listCustomers(db, store.id);
    const exact = all.filter((c) => tokens(c.name).join(' ') === q.join(' '));
    return exact.length ? exact : all.filter((c) => { const t = tokens(c.name); return q.every((w) => t.includes(w)); });
  }

  // The owner texted the bot number. Returns the reply.
  function handleCommand(from, m) {
    const text = m.text?.body?.trim() ?? '';
    const link = text.match(/^link\s+(\d{6})$/i);
    if (link) {
      const target = db.prepare('SELECT id, name FROM stores WHERE link_code = ? AND link_expires > ?').get(link[1], Date.now());
      if (!target) return 'That code is wrong or has expired. Get a new one from Settings in the app.';
      db.prepare('UPDATE stores SET wa_sender = NULL WHERE wa_sender = ?').run(from);
      db.prepare('UPDATE stores SET wa_sender = ?, link_code = NULL WHERE id = ?').run(from, target.id);
      return `Linked to ${target.name}. Now try: Ali 500 udhaar`;
    }
    const store = db.prepare('SELECT * FROM stores WHERE wa_sender = ?').get(from);
    if (!store) return 'This number is not linked to a store. Open the app, go to Settings, and send the link code here.';
    if (getMsg(store.id, m.id)) return null; // webhook retry

    const money = (v) => formatMoney(v, store.currency);
    const status = (c) => c.balance > 0 ? `Baqi: ${money(c.balance)}` : c.balance < 0 ? `Advance: ${money(c.balance)}` : 'Hisaab clear';
    const cmd = parseCommand(text), date = msgDate(m);

    if (cmd.type === 'undo') {
      const last = db.prepare("SELECT w.wamid, w.body FROM wa_messages w WHERE w.store_id = ? AND w.peer = ? AND w.status = 'recorded' ORDER BY w.id DESC LIMIT 1").get(store.id, 'bot');
      putMsg(store.id, m.id, { status: 'ignored', peer: 'bot', date });
      if (!last) return 'Nothing to undo.';
      retract(store, last.wamid, date);
      return `Removed: ${last.body}`;
    }
    if (cmd.type === 'unknown') return 'Not recorded. Send one entry like:\nAli 500 udhaar - sugar\nAli 300 wasool\nAli balance\nundo';

    const phone = cmd.phone ? normalizePhone(cmd.phone, store.country_code) : null;
    const byPhone = phone && listCustomers(db, store.id).find((c) => c.phone === phone);
    let matches = byPhone ? [byPhone] : findCustomers(store, cmd.name);
    if (cmd.type === 'entry' && cmd.isNew && !byPhone) {
      if (matches.some((c) => c.name.toLowerCase() === cmd.name.toLowerCase())) return `Not recorded. ${cmd.name} already exists. Send it again without "new".`;
      matches = [getCustomer(db, store.id, addCustomer(db, store.id, { name: cmd.name, phone }))];
    }
    if (!matches.length) return `Not recorded. No customer called "${cmd.name}".` + (cmd.type === 'entry' ? ` To add them, send:\nnew ${text}` : '');
    if (matches.length > 1) return `Not recorded. Which one?\n${matches.slice(0, 8).map((c) => `${c.name}${c.phone ? ` (+${c.phone})` : ''}`).join('\n')}\nSend it again with the full name or phone number.`;

    const c = matches[0];
    if (cmd.type === 'balance') return `${c.name}\n${status(c)}`;
    const waMessageId = putMsg(store.id, m.id, { status: 'recorded', customerId: c.id, peer: 'bot', body: text, date });
    addEntry(db, store.id, c.id, { kind: cmd.kind, amount: cmd.amount, note: cmd.note, date, waMessageId });
    return `${c.name}: ${money(cmd.amount)} ${cmd.kind === 'credit' ? 'udhaar' : 'wasool'} ✔\n${status(getCustomer(db, store.id, c.id))}`;
  }

  return function handleWebhook(payload) {
    for (const { entry, field, value } of (payload.entry ?? []).flatMap((e) => (e.changes ?? []).map((c) => ({ entry: e, ...c })))) {
      if (field === 'account_update' && value) { tx(db, () => handleAccount(entry, value)); continue; }
      const numberId = value?.metadata?.phone_number_id;
      if (!numberId) continue;
      if (field === 'smb_message_echoes' || field === 'smb_app_state_sync') {
        const store = db.prepare('SELECT * FROM stores WHERE wa_phone_number_id = ?').get(numberId);
        if (!store) continue;
        if (field === 'smb_app_state_sync') tx(db, () => { for (const s of value.state_sync ?? []) handleContact(store, s); });
        else for (const m of value.message_echoes ?? []) tx(db, () => handleEcho(store, m, value.contacts));
      } else if (field === 'messages' && numberId === config.botPhoneNumberId) {
        for (const m of value.messages ?? []) {
          if (m.type !== 'text' || !m.from) continue;
          const reply = tx(db, () => handleCommand(m.from, m));
          if (reply) send(m.from, reply).catch((e) => console.error('WhatsApp reply failed:', e.message));
        }
      }
    }
  };
}

function cloudSender(config) {
  return async (to, body) => {
    const res = await fetch(`https://graph.facebook.com/${config.apiVersion}/${config.botPhoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  };
}
