// Connects a store's own WhatsApp Business app number (Meta calls this "coexistence").
// https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
import { normalizePhone } from './ledger.js';

export function makeGraph(config, fetchFn = fetch) {
  return async (method, path, { token, query, body } = {}) => {
    const url = new URL(`https://graph.facebook.com/${config.apiVersion}/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    const res = await fetchFn(url, {
      method,
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(`Meta: ${data.error?.message ?? res.status}`); // never include the URL: it can hold the app secret
    return data;
  };
}

export class ConnectError extends Error { status = 400; }

export async function connectStore({ db, config, graph, store, code, wabaId }) {
  const step = async (what, fn) => {
    try { return await fn(); } catch (e) {
      console.error(`WhatsApp connect, ${what}:`, e.message);
      throw new ConnectError('Meta did not complete the connection. Please try again.');
    }
  };
  // The token is used here and then dropped. Nothing later needs it, so it is not stored.
  const { access_token: token } = await step('code exchange', () => graph('GET', 'oauth/access_token', {
    query: { client_id: config.appId, client_secret: config.appSecret, code },
  }));
  // Asking with the store's own token also proves that this account is theirs.
  const { data = [] } = await step('phone numbers', () => graph('GET', `${wabaId}/phone_numbers`, {
    token, query: { fields: 'id,display_phone_number,is_on_biz_app' },
  }));
  const numbers = data.filter((n) => n.is_on_biz_app);
  if (!numbers.length) throw new ConnectError('That number is not in use on the WhatsApp Business app. Choose the number you already use there.');
  const number = numbers.length === 1 ? numbers[0]
    : numbers.find((n) => normalizePhone('+' + n.display_phone_number.replace(/\D/g, '')) === store.phone);
  if (!number) throw new ConnectError('That account has several numbers. Use the one you signed up with here.');
  if (db.prepare('SELECT 1 FROM stores WHERE wa_phone_number_id = ? AND id <> ?').get(number.id, store.id))
    throw new ConnectError('That WhatsApp number is already connected to another shop.');

  await step('webhook subscription', () => graph('POST', `${wabaId}/subscribed_apps`, { token }));
  // Save before asking for contacts, because Meta starts sending them straight away.
  db.prepare("UPDATE stores SET wa_phone_number_id = ?, wa_waba_id = ?, wa_status = 'connected', wa_connected_at = ? WHERE id = ?")
    .run(number.id, wabaId, Math.floor(Date.now() / 1000), store.id);
  // Contacts only give names to numbers. Chat history is deliberately never requested.
  let contacts = true;
  try {
    await graph('POST', `${number.id}/smb_app_data`, { token, body: { messaging_product: 'whatsapp', sync_type: 'smb_app_state_sync' } });
  } catch (e) { contacts = false; console.error('WhatsApp connect, contacts sync:', e.message); }
  return { number: number.display_phone_number, contacts };
}

export function disconnectStore(db, storeId, status = null) {
  db.prepare('UPDATE stores SET wa_phone_number_id = NULL, wa_waba_id = NULL, wa_status = ? WHERE id = ?').run(status, storeId);
  db.prepare('DELETE FROM wa_contacts WHERE store_id = ?').run(storeId);
}
