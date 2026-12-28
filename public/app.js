import { applyLang, lang, setLang, t } from './i18n.js';

const $app = document.getElementById('app'), $sheet = document.getElementById('sheet'), $toast = document.getElementById('toast');
let store = null, renderSeq = 0;

// Builds DOM nodes. Text is always inserted as text, never as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api/' + path, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw new Error('No connection. Nothing was saved.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && store) { store = null; closeSheet(); render(); }
  if (!res.ok) throw new Error(data.error || t('Something went wrong'));
  return data;
}
let toastTimer;
function toast(msg) { $toast.textContent = t(msg); clearTimeout(toastTimer); toastTimer = setTimeout(() => { $toast.textContent = ''; }, 3500); }
const money = (v) => `${store.currency} ${(Math.abs(v) / 100).toLocaleString('en-US', { minimumFractionDigits: v % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const dateText = (d, locale) => new Date(d + 'T00:00').toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
const day = (d) => dateText(d, lang === 'ur' ? 'ur-PK-u-nu-latn' : 'en-GB'); // on screen
const msgDay = (d) => dateText(d, 'en-GB'); // in messages to customers
const own = (text) => h('bdi', {}, text); // typed text keeps its own direction
const toCollect = (n) => t(n === 1 ? 'left to collect from {n} customer' : 'left to collect from {n} customers', { n });
const toMinor = (s) => Math.round(Number(String(s).replace(/,/g, '')) * 100);
const monthEnd = (today) => { const [y, m] = today.split('-').map(Number); return `${y}-${String(m).padStart(2, '0')}-${new Date(y, m, 0).getDate()}`; };
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };

function closeSheet() { if ($sheet.open) $sheet.close(); }
function openSheet(...kids) { $sheet.replaceChildren(...kids); if (!$sheet.open) $sheet.showModal(); }
$sheet.addEventListener('click', (e) => { if (e.target === $sheet) closeSheet(); });

const field = (label, name, props = {}) => h('label', {}, label, h('input', { name, ...props }));
function form(submitLabel, kids, onsubmit, { cancel = true, cls = 'main' } = {}) {
  const err = h('p', { class: 'error', role: 'alert' }), btn = h('button', { class: 'btn ' + cls }, submitLabel);
  return h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try { await onsubmit(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = t(x.message); } finally { btn.disabled = false; }
  } }, kids, err, h('div', { class: 'actions' }, cancel && h('button', { class: 'btn', type: 'button', onclick: closeSheet }, t('Cancel')), btn));
}
function confirmSheet(title, text, label, action) {
  openSheet(h('h2', {}, title), form(label, h('p', {}, text), async () => { await action(); closeSheet(); }));
}

// --- WhatsApp messages. "Khata#" tells the server the entry is already saved, so it is not counted twice.
function waLink(c, text) { return `https://wa.me/${c.phone}?text=${encodeURIComponent(text + '\n\nKhata#' + c.id)}`; }
function standing(balance) {
  const ur = store.lang === 'ur';
  if (balance > 0) return ur ? `Kul baqi: ${money(balance)}` : `Balance left: ${money(balance)}`;
  if (balance < 0) return ur ? `Aap ka advance: ${money(balance)}` : `Your advance: ${money(balance)}`;
  return ur ? 'Aap ka hisaab clear hai. Shukriya!' : 'Your account is clear. Thank you!';
}
const clock = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
// An entry written for an earlier day gets only its date: the time now would be wrong for it.
const stamp = (date) => (store.lang === 'ur' ? 'Tareekh: ' : 'Date: ') + msgDay(date) + (date === store.today ? `, ${clock()}` : '');
function entryText(c, kind, amount, note, date) {
  const extra = note ? ` (${note})` : '';
  const line = store.lang === 'ur'
    ? kind === 'credit' ? `aap ke khate mein ${money(amount)} udhaar likha gaya hai${extra}.` : `aap se ${money(amount)} wasool ho gaye hain${extra}.`
    : kind === 'credit' ? `${money(amount)} was added to your credit${extra}.` : `we received your payment of ${money(amount)}${extra}.`;
  return `${store.name}\n${stamp(date)}\n\n${c.name}, ${line}\n${standing(c.balance)}`;
}
function reminderText(c) {
  const due = c.due_date ? (store.lang === 'ur' ? `\nAdaigi ki tareekh: ${msgDay(c.due_date)}` : `\nPay by: ${msgDay(c.due_date)}`) : '';
  return store.lang === 'ur'
    ? `Assalam o Alaikum ${c.name},\n${stamp(store.today)}\n\n${store.name} par aap ka baqi hisaab ${money(c.balance)} hai.${due}\nMeharbani farma kar adaigi kar dein. Shukriya.`
    : `Hello ${c.name},\n${stamp(store.today)}\n\nYour balance at ${store.name} is ${money(c.balance)}.${due}\nPlease pay when you can. Thank you.`;
}

// Shrinks the photo so it sends quickly. Redrawing it also removes the location hidden in phone photos.
async function shrinkPhoto(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be opened. Try another one.'); });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = h('canvas', { class: 'photo', role: 'img', 'aria-label': t('Picture to send') });
  canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0, canvas.width, canvas.height); img.close();
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('That picture could not be opened. Try another one.');
  return { canvas, file: new File([blob], 'khata.jpg', { type: 'image/jpeg' }) };
}

// Text alone opens the customer's chat directly. WhatsApp links cannot carry a picture,
// so with one we use the phone's Share screen, where the owner picks the customer.
function sendSheet(title, c, text, onsent = () => {}) {
  let photo = null;
  const err = h('p', { class: 'error', role: 'alert' }), slot = h('div'), send = h('div', { class: 'actions' });
  const onchange = async (e) => {
    const chosen = e.target.files[0]; e.target.value = '';
    if (!chosen) return;
    err.textContent = '';
    try {
      const next = await shrinkPhoto(chosen);
      if (!navigator.canShare?.({ files: [next.file] })) throw new Error('This browser cannot send pictures. Open WhatsApp and attach it there, or use Khata in Chrome or Safari on your phone.');
      photo = next;
    } catch (x) { err.textContent = t(x.message); }
    draw();
  };
  // Separate inputs, because many Android phones offer only the gallery unless the camera is asked for.
  const gallery = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange });
  const onPhone = matchMedia('(pointer: coarse)').matches;
  const share = async () => {
    err.textContent = '';
    const message = `${text}\n\nKhata#${c.id}`;
    navigator.clipboard?.writeText(message).catch(() => {}); // some phones drop the caption, so it can be pasted
    try { await navigator.share({ files: [photo.file], text: message }); closeSheet(); onsent(); }
    catch (e) { if (e.name !== 'AbortError') err.textContent = t('The picture could not be shared. Please try again.'); }
  };
  const draw = () => {
    slot.replaceChildren(...(photo ? [photo.canvas, h('p', { class: 'soft' }, t('Choose WhatsApp, then {name}. If the message is missing, paste it: it is already copied.', { name: c.name }))] : []));
    send.replaceChildren(
      ...(photo ? [] : [
        ...(onPhone ? [h('button', { class: 'btn', type: 'button', onclick: () => camera.click() }, t('Take photo'))] : []),
        h('button', { class: 'btn', type: 'button', onclick: () => gallery.click() }, onPhone ? t('Choose from gallery') : t('Add picture'))]),
      ...(photo ? [h('button', { class: 'btn', type: 'button', onclick: () => { photo = null; draw(); } }, t('Remove picture'))] : []),
      photo ? h('button', { class: 'btn payment', type: 'button', onclick: share }, t('Send with picture'))
        : h('a', { class: 'btn payment', target: '_blank', rel: 'noopener', href: waLink(c, text), onclick: () => { setTimeout(closeSheet); onsent(); } }, t('Send on WhatsApp')));
  };
  draw();
  openSheet(h('h2', {}, title), h('p', { class: 'message', dir: 'auto' }, text), camera, gallery, slot, err, send,
    h('button', { class: 'btn wide', type: 'button', onclick: closeSheet }, t('Close')));
}

function remind(c) {
  sendSheet(t('Send reminder'), c, reminderText(c), async () => {
    try { await api('POST', `customers/${c.id}/reminded`); } catch { return; } // only a note of when; the message itself is unaffected
    if (location.hash === '#/reminders') render();
  });
}

// --- Connecting the store's own WhatsApp Business number through Meta's sign-up window
let sdk;
function loadSdk() {
  return sdk ??= new Promise((resolve, reject) => {
    const s = h('script', { src: 'https://connect.facebook.net/en_US/sdk.js', crossorigin: 'anonymous' });
    s.onload = () => { FB.init({ appId: store.signup.app_id, version: store.signup.version, xfbml: false }); resolve(); };
    s.onerror = () => { sdk = null; s.remove(); reject(new Error('Could not load Meta sign-up. Check your connection or ad blocker.')); };
    document.head.append(s);
  });
}
function metaSignup() {
  return new Promise((resolve, reject) => {
    let code, waba;
    const finish = (fn, v) => { removeEventListener('message', listen); fn(v); };
    const check = () => { if (code && waba) finish(resolve, { code, waba_id: waba }); };
    const listen = (e) => {
      if (!/^https:\/\/([\w-]+\.)*facebook\.com$/.test(e.origin)) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (m.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') { waba = String(m.data?.waba_id ?? ''); check(); }
      else if (m.event?.startsWith('FINISH')) finish(reject, new Error('That connected a new number. Try again and choose the number you already use in the WhatsApp Business app.'));
      else if (m.event === 'ERROR') finish(reject, new Error(m.data?.error_message || t('Meta reported an error.')));
      else if (m.event === 'CANCEL') finish(reject, new Error('Not connected. You closed the Meta window before finishing.'));
    };
    addEventListener('message', listen);
    FB.login((r) => {
      code = r.authResponse?.code;
      if (!code) return finish(reject, new Error('Not connected. Press Finish on the last Meta screen.'));
      check();
      setTimeout(() => finish(reject, new Error('Meta did not confirm the connection. Please try again.')), 10000);
    }, { config_id: store.signup.config_id, response_type: 'code', override_default_response_type: true,
      extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } });
  });
}
function connectSheet() {
  loadSdk().catch((e) => toast(e.message)); // ready before the tap, or the browser blocks the pop-up
  openSheet(h('h2', {}, t('Connect WhatsApp Business')), form(t('Continue'), [h('ul', { class: 'points' },
    h('li', {}, t('You keep using the WhatsApp Business app as normal.')),
    h('li', {}, t('Messages you send about credit or payments are recorded. Other chats are not saved.')),
    h('li', {}, t('Your WhatsApp contact names are saved here, to name customers.')),
    h('li', {}, t('WhatsApp turns off disappearing messages, view once, live location and new broadcast lists for this number.')),
    h('li', {}, t('Open WhatsApp Business at least every 13 days, or WhatsApp disconnects it.')))],
  async () => {
    if (!window.FB) { await loadSdk(); throw new Error('Ready now. Press Continue again.'); }
    const r = await api('POST', 'whatsapp', await metaSignup());
    closeSheet(); toast(t(r.contacts ? 'Connected {n}' : 'Connected {n}. Contact names could not be copied.', { n: r.number })); render();
  }));
}
const autoWarning = (status) => ({
  disconnected: t('WhatsApp was disconnected. Your messages are not being recorded.'),
  paused: t('WhatsApp is paused because your phone changed. Your messages may not be recorded.'),
})[status];

// --- Shared pieces
const ICONS = {
  book: 'M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 3v18M12 8h4M12 12h4',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  coins: 'M2.500 6h19v12h-19zM12 9.500a2.500 2.500 0 1 0 0 5a2.500 2.500 0 0 0 0-5M6 12h.01M18 12h.01',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  phone: 'M6 3h4l1.5 5L9 10a12 12 0 0 0 5 5l2-2.500 5 1.500v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', ICONS[name]); svg.append(p);
  return svg;
}
// Each language is named in itself, so either reader can find it.
function langButton(redraw = render) {
  const other = lang === 'ur' ? 'en' : 'ur';
  return h('button', { type: 'button', class: 'lang', lang: other, onclick: () => { setLang(other); redraw(); } }, other === 'ur' ? 'اردو' : 'English');
}
function cover(title, { back, action, amount, lines = [] } = {}) {
  return h('header', {}, h('div', { class: 'bar' }, back && h('a', { href: '#/', 'aria-label': t('Back to all customers') }, icon('back')), h('h1', {}, title), action ?? (!back && langButton())),
    amount != null && h('div', { class: 'big num' }, money(amount)), lines.filter(Boolean).map((l) => h('p', {}, l)));
}
function tabs(active) {
  return h('nav', { class: 'tabs', 'aria-label': t('Main') }, [['#/', 'book', t('Khata')], ['#/reminders', 'bell', t('Reminders')], ['#/earnings', 'coins', t('Earnings')], ['#/settings', 'gear', t('Settings')]]
    .map(([href, i, label]) => h('a', { href, 'aria-current': href === active ? 'page' : null }, icon(i), label)));
}
function chips(options, current, onpick, label) {
  return h('div', { class: 'chips', role: 'group', 'aria-label': label }, options.map(([k, text]) =>
    h('button', { type: 'button', class: 'chip', 'aria-pressed': String(k === current), onclick: () => onpick(k) }, text)));
}
const plain = (v) => money(v).slice(store.currency.length + 1); // column headings already show the currency
// A ruled page. Amount columns are as wide as the longest amount, so the rules line up.
function ledger(headings, amounts, rows) {
  const el = h('div', { class: 'ledger' }, h('div', { class: 'line head', 'aria-hidden': 'true' }, headings.map((x) => h('span', {}, x))), rows);
  el.style.setProperty('--cols', headings.length - 1);
  const longest = Math.max(5, ...amounts.map((v) => plain(v).length));
  if (headings.length > 2 && longest > 8) el.classList.add('large'); // on phones, big figures go under the details
  el.style.setProperty('--amt', longest * 0.6 + 'rem'); // rem, so bold and small rows get the same width
  return el;
}
const cell = (label, v, cls) => h('span', { class: 'num ' + cls }, v ? [h('span', { class: 'sr' }, label + ' '), plain(v)] : '');

// --- Screens
function authScreen(mode = 'login') {
  const signup = mode === 'signup';
  $app.replaceChildren(
    h('div', { class: 'closed' }, langButton(() => authScreen(mode)), h('h1', {}, t('Khata')), h('p', {}, t('Who owes you, who paid, and what is left.')),
      h('main', { class: 'label' }, h('h2', {}, signup ? t('Create your shop') : t('Log in to your shop')),
        form(signup ? t('Create shop') : t('Log in'), [
          signup && field(t('Shop name'), 'name', { required: true, maxlength: 100 }),
          field(t('Your mobile number'), 'phone', { type: 'tel', required: true, autocomplete: 'username', placeholder: '0300 1234567' }),
          field(signup ? t('Password (at least 8 characters)') : t('Password'), 'password', { type: 'password', required: true, minlength: signup ? 8 : null, autocomplete: signup ? 'new-password' : 'current-password' }),
        ], async (d) => { await api('POST', mode, d); await start(); }, { cancel: false }),
        h('button', { class: 'btn wide', onclick: () => authScreen(signup ? 'login' : 'signup') }, signup ? t('I already have a shop') : t('Create a new shop'))),
      h('a', { class: 'link', href: '/privacy' }, t('Privacy policy'))));
}

const view = { q: '', filter: 'all', period: 'month', from: '', to: '' };
async function homeScreen(seq) {
  const { customers, review, today, auto_status } = await api('GET', 'customers');
  if (seq !== renderSeq) return;
  store.today = today;
  const owed = customers.reduce((s, c) => s + Math.max(0, c.balance), 0), debtors = customers.filter((c) => c.balance > 0).length;
  const overdue = (c) => c.balance > 0 && c.due_date && c.due_date < today;
  const list = h('div'), filters = h('div');
  const TESTS = { all: () => true, owes: (c) => c.balance > 0, overdue };
  const draw = () => {
    const q = view.q.toLowerCase().trim(), digits = q.replace(/\D/g, '').replace(/^0/, '');
    const shown = customers.filter((c) => (!q || c.name.toLowerCase().includes(q) || (digits && c.phone?.includes(digits))) && TESTS[view.filter](c));
    if (view.filter !== 'all') shown.sort((a, b) => b.balance - a.balance);
    filters.replaceChildren(chips([['all', t('All')], ['owes', t('Owes')], ['overdue', t('Overdue')]].map(([k, l]) => [k, `${l} ${customers.filter(TESTS[k]).length}`]),
      view.filter, (k) => { view.filter = k; draw(); filters.querySelector('[aria-pressed=true]').focus(); }, t('Show customers')));
    list.replaceChildren(shown.length ? ledger([t('Customer'), store.currency], shown.map((c) => c.balance), shown.map((c) => h('a', { class: 'line', href: '#/c/' + c.id },
      h('span', {}, h('strong', {}, own(c.name)), h('span', { class: overdue(c) ? 'soft owed' : 'soft' },
        overdue(c) ? t('Overdue since {d}', { d: day(c.due_date) }) : c.balance > 0 && c.due_date ? t('Due {d}', { d: day(c.due_date) }) : c.last_date ? t('Last entry {d}', { d: day(c.last_date) }) : t('No entries yet'))),
      h('span', {}, h('strong', { class: 'num ' + (c.balance > 0 ? 'owed' : c.balance < 0 ? 'paid' : 'soft') }, plain(c.balance)), h('span', { class: 'soft' }, c.balance > 0 ? t('left') : c.balance < 0 ? t('advance') : t('clear'))))))
      : h('p', { class: 'empty' }, t('No customers match.')));
  };
  if (customers.length) draw();
  $app.replaceChildren(
    cover(own(store.name), { amount: owed, lines: [debtors ? toCollect(debtors) : t('Nothing to collect')] }),
    h('main', {},
      autoWarning(auto_status) && h('a', { class: 'notice', href: '#/settings' }, autoWarning(auto_status)),
      review > 0 && h('a', { class: 'notice', href: '#/inbox' }, t(review > 1 ? '{n} WhatsApp messages need your check' : '{n} WhatsApp message needs your check', { n: review })),
      customers.length ? [h('div', { class: 'tools' },
        h('input', { type: 'search', placeholder: t('Search name or number'), 'aria-label': t('Search customers'), value: view.q, oninput: (e) => { view.q = e.target.value; draw(); } }),
        h('button', { class: 'btn main', 'aria-label': t('Add customer'), onclick: () => customerSheet() }, icon('plus'), t('Add'))), filters, list]
        : h('div', { class: 'empty' }, h('p', {}, t('Your khata is empty. Add a customer, then write down what they take and pay.')), h('button', { class: 'btn main', onclick: () => customerSheet() }, icon('plus'), t('Add first customer')))),
    tabs('#/'));
}
// --- Earnings for a period
const addDays = (d, n) => { const x = new Date(d + 'T00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const PERIODS = {
  today: ['Today', (t) => [t, t]],
  week: ['Last 7 days', (t) => [addDays(t, -6), t]],
  month: ['This month', (t) => [t.slice(0, 8) + '01', t]],
  lastMonth: ['Last month', (t) => { const end = addDays(t.slice(0, 8) + '01', -1); return [end.slice(0, 8) + '01', end]; }],
  custom: ['Choose days', () => [view.from, view.to]],
};
async function earningsScreen(seq) {
  const [from, to] = PERIODS[view.period][1](store.today);
  const r = await api('GET', `report?from=${from}&to=${to}`);
  if (seq !== renderSeq) return;
  store.today = r.today;
  const pick = chips(Object.entries(PERIODS).map(([k, [label]]) => [k, t(label)]), view.period, (k) => {
    if (k === 'custom' && view.period !== 'custom') [view.from, view.to] = [from, to]; // start from the days already showing
    view.period = k; render();
  }, t('Choose the time'));
  const err = h('p', { class: 'error', role: 'alert' });
  const dayInput = (label, key) => h('label', {}, label, h('input', { type: 'date', value: view[key], max: store.today, onchange: (e) => {
    if (!e.target.value) return;
    view[key] = e.target.value;
    if (view.from > view.to) err.textContent = t('The first day must be before the last day.'); else render();
  } }));
  $app.replaceChildren(
    cover(t('Earnings'), { amount: r.received, lines: [t('received from customers'), from === to ? day(from) : t('{a} to {b}', { a: day(from), b: day(to) })] }),
    h('main', {}, pick,
      view.period === 'custom' && h('div', { class: 'pair' }, dayInput(t('From'), 'from'), dayInput(t('To'), 'to')), err,
      h('div', { class: 'ledger totals' },
        h('div', { class: 'line open' }, h('span', {}, t('Given on credit in this time')), h('strong', { class: 'num' }, money(r.credit))),
        h('a', { class: 'line open', href: '#/reminders' }, h('span', {}, h('strong', {}, t('Left to collect now')), h('span', { class: 'soft' }, t('Send reminders'))), h('strong', { class: 'num owed' }, money(r.left)))),
      r.customers.length ? ledger([t('Customer'), t('Took {c}', { c: store.currency }), t('Paid {c}', { c: store.currency })], [r.credit, r.received], [
        h('div', { class: 'line total' }, h('span', {}, t('Total')), cell(t('Took'), r.credit, 'owed'), cell(t('Paid'), r.received, 'paid')),
        r.customers.map((c) => h(c.archived ? 'div' : 'a', { class: 'line', href: c.archived ? null : '#/c/' + c.id }, h('strong', {}, own(c.name)), cell(t('Took'), c.credit, 'owed'), cell(t('Paid'), c.received, 'paid')))].flat())
        : h('p', { class: 'empty' }, t('No entries in these days.')),
      h('p', { class: 'soft foot' }, t('This counts payments recorded in Khata. It does not include cash sales or show profit.'))),
    tabs('#/earnings'));
}

// --- Everyone who owes, most urgent first
async function remindersScreen(seq) {
  const { customers, today } = await api('GET', 'customers');
  if (seq !== renderSeq) return;
  store.today = today;
  const owing = customers.filter((c) => c.balance > 0), late = (c) => Boolean(c.due_date && c.due_date < today);
  owing.sort((a, b) => (a.last_reminded === today) - (b.last_reminded === today) || late(b) - late(a) || b.balance - a.balance);
  $app.replaceChildren(
    cover(t('Reminders'), { amount: owing.reduce((s, c) => s + c.balance, 0), lines: [owing.length ? toCollect(owing.length) : t('Nothing to collect')] }),
    h('main', {}, owing.length ? h('div', { class: 'ledger' }, owing.map((c) => h('div', { class: 'line open' },
      h('a', { class: 'who', href: '#/c/' + c.id }, h('strong', {}, own(c.name)), h('span', { class: 'num owed' }, money(c.balance)),
        h('span', { class: late(c) ? 'soft owed' : 'soft' }, late(c) ? t('Overdue since {d}', { d: day(c.due_date) }) : c.due_date ? t('Due {d}', { d: day(c.due_date) }) : t('No date set')),
        c.last_reminded && h('span', { class: 'soft' }, c.last_reminded === today ? t('Reminded today') : t('Reminded {d}', { d: day(c.last_reminded) }))),
      h('span', {}, c.phone ? h('button', { class: 'btn small ' + (c.last_reminded === today ? '' : 'payment'), 'aria-label': t('Remind {name}', { name: c.name }), onclick: () => remind(c) }, c.last_reminded === today ? t('Send again') : t('Remind'))
        : h('button', { class: 'btn small', 'aria-label': t('Add number for {name}', { name: c.name }), onclick: () => customerSheet(c) }, t('Add number'))))))
      : h('p', { class: 'empty' }, t('Nobody owes you money.'))),
    tabs('#/reminders'));
}

function customerSheet(c) {
  const name = field(t('Name'), 'name', { required: true, maxlength: 100, value: c?.name });
  const phone = field(t('WhatsApp number'), 'phone', { type: 'tel', placeholder: '0300 1234567', value: c?.phone ? '+' + c.phone : '' });
  const pick = !c && navigator.contacts?.select && h('button', { type: 'button', class: 'btn wide', onclick: async () => {
    const [p] = await navigator.contacts.select(['name', 'tel']).catch(() => []);
    if (p) { name.querySelector('input').value = p.name?.[0] ?? ''; phone.querySelector('input').value = p.tel?.[0] ?? ''; }
  } }, t('Choose from phone contacts'));
  openSheet(h('h2', {}, c ? t('Edit customer') : t('Add customer')), form(t('Save'), [pick, name, phone,
    field(t('Note'), 'note', { maxlength: 300, placeholder: t('Address, house number…'), value: c?.note }),
    c && field(t('Promised to pay by'), 'due_date', { type: 'date', value: c.due_date })],
  async (d) => {
    const r = c ? await api('PUT', 'customers/' + c.id, d) : await api('POST', 'customers', d);
    closeSheet(); go('#/c/' + (c?.id ?? r.id));
  }));
}

function entrySheet(c, kind) {
  const credit = kind === 'credit';
  const due = field(t('Will pay by'), 'due_date', { type: 'date', value: c.due_date });
  openSheet(h('h2', {}, t(credit ? '{name} took on credit' : '{name} paid', { name: c.name })), form(credit ? t('Save credit') : t('Save payment'), [
    field(t('Amount ({c})', { c: store.currency }), 'amount', { class: 'amount num', inputmode: 'decimal', required: true, autocomplete: 'off', autofocus: true }),
    field(credit ? t('What did they take?') : t('Note'), 'note', { maxlength: 300, placeholder: credit ? t('Sugar, flour…') : t('Cash, JazzCash…') }),
    h('div', { class: credit ? 'pair' : '' }, field(t('Date'), 'date', { type: 'date', required: true, value: store.today }), credit && due),
    credit && h('button', { type: 'button', class: 'chip under', onclick: () => { due.querySelector('input').value = monthEnd(store.today); } }, t('Will pay at month end')),
  ], async (d) => {
    const amount = toMinor(d.amount);
    if (!(amount > 0)) throw new Error('Enter an amount above zero');
    const { customer } = await api('POST', `customers/${c.id}/entries`, { ...d, kind, amount });
    render();
    if (!customer.phone) { closeSheet(); return toast('Saved'); }
    sendSheet(t('Saved. Send it to the customer?'), customer, entryText(customer, kind, amount, d.note.trim(), d.date));
  }, { cls: kind }));
  $sheet.querySelector('form').classList.add('for-' + kind);
}

async function customerScreen(seq, id) {
  const { customer: c, entries, today } = await api('GET', 'customers/' + id);
  if (seq !== renderSeq) return;
  store.today = today;
  let run = 0, took = 0, paid = 0;
  for (const e of entries) { if (e.kind === 'credit') { run += e.amount; took += e.amount; } else { run -= e.amount; paid += e.amount; } e.after = run; }
  $app.replaceChildren(
    cover(own(c.name), { back: true, action: h('button', { 'aria-label': t('Edit customer'), onclick: () => customerSheet(c) }, icon('edit')), amount: c.balance,
      lines: [c.balance > 0 ? t(!c.due_date ? 'left to pay' : c.due_date < today ? 'left to pay, overdue since {d}' : 'left to pay, due {d}', { d: c.due_date && day(c.due_date) }) : c.balance < 0 ? t('paid in advance') : t('Account is clear'), c.note && own(c.note)] }),
    h('main', {},
      h('div', { class: 'actions top' },
        c.phone && c.balance > 0 && h('button', { class: 'btn', onclick: () => remind(c) }, icon('bell'), t('Remind')),
        c.phone && h('a', { class: 'btn', href: 'tel:+' + c.phone }, icon('phone'), t('Call')),
        !c.phone && h('button', { class: 'btn', onclick: () => customerSheet(c) }, icon('plus'), t('Add WhatsApp number'))),
      entries.length ? ledger([t('Details'), t('Took {c}', { c: store.currency }), t('Paid {c}', { c: store.currency })], [took, paid], [
        h('div', { class: 'line total' }, h('span', {}, t('Total')), cell(t('Took'), took, 'owed'), cell(t('Paid'), paid, 'paid')),
        entries.toReversed().map((e) => h('button', { class: 'line', onclick: () => entryDetail(e) },
          h('span', {}, h('strong', {}, e.note ? own(e.note) : (e.kind === 'credit' ? t('Credit') : t('Payment'))), h('span', { class: 'soft' }, e.whatsapp ? t('{d}, from WhatsApp', { d: day(e.date) }) : day(e.date)),
            h('span', { class: 'soft num' }, e.after < 0 ? t('Advance {m}', { m: money(e.after) }) : t('Left {m}', { m: money(e.after) }))),
          cell(t('Took'), e.kind === 'credit' && e.amount, 'owed'), cell(t('Paid'), e.kind === 'payment' && e.amount, 'paid')))].flat())
        : h('p', { class: 'empty' }, t('No entries yet. Write down what they took or paid below.')),
      c.balance === 0 && h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => confirmSheet(t('Remove customer?'), t('{name} will no longer appear in your list.', { name: c.name }), t('Remove'), async () => { await api('DELETE', 'customers/' + c.id); go('#/'); }) }, t('Remove customer')))),
    h('div', { class: 'dock' },
      h('button', { class: 'btn credit', onclick: () => entrySheet(c, 'credit') }, t('Took on credit')),
      h('button', { class: 'btn payment', onclick: () => entrySheet(c, 'payment') }, t('Paid'))));
}
function entryDetail(e) {
  openSheet(h('h2', {}, t(e.kind === 'credit' ? 'Credit of {m}' : 'Payment of {m}', { m: money(e.amount) })), h('p', {}, day(e.date)), e.note ? h('p', {}, own(e.note)) : '',
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: closeSheet }, t('Close')),
      h('button', { class: 'btn', onclick: () => confirmSheet(t('Delete this entry?'), t('The balance will change. This cannot be undone.'), t('Delete entry'), async () => { await api('DELETE', 'entries/' + e.id); render(); }) }, t('Delete'))));
}

async function inboxScreen(seq) {
  const items = await api('GET', 'inbox');
  if (seq !== renderSeq) return;
  const act = async (m, body) => { try { await api('POST', 'inbox/' + m.id, body); toast(body.action === 'ignore' ? t('Ignored') : t('Saved')); render(); } catch (e) { toast(e.message); } };
  $app.replaceChildren(
    cover(t('Check these messages'), { back: true, lines: [t('They mention money, but it was not clear what to record.')] }),
    h('main', {}, items.length ? items.map((m) => {
      const input = h('input', { class: 'num', inputmode: 'decimal', autocomplete: 'off' });
      const save = (kind) => { const amount = toMinor(input.value); if (!(amount > 0)) { input.focus(); return toast('Enter the amount first'); } act(m, { kind, amount }); };
      return h('div', { class: 'card' }, h('strong', {}, m.customer_name ? own(m.customer_name) : (m.peer ? own('+' + m.peer) : t('Number not shared'))), h('p', { class: 'soft' }, day(m.date)), h('blockquote', { dir: 'auto' }, m.body),
        h('label', {}, t('Amount ({c})', { c: store.currency }), input),
        h('div', { class: 'actions' }, h('button', { class: 'btn credit', onclick: () => save('credit') }, t('Took on credit')), h('button', { class: 'btn payment', onclick: () => save('payment') }, t('Paid')),
          h('button', { class: 'btn', onclick: () => act(m, { action: 'ignore' }) }, t('Ignore'))));
    }) : h('p', { class: 'empty' }, t('Nothing to check.'))));
}

function deleteSheet() {
  openSheet(h('h2', {}, t('Delete your shop for good?')), form(t('Delete everything'), [
    h('p', { class: 'gap' }, t('All customers and entries will be deleted now. Nobody can bring them back. Download your records first if you want a copy.')),
    field(t('Your password'), 'password', { type: 'password', required: true, autocomplete: 'current-password' }),
  ], async (d) => { await api('DELETE', 'account', d); store = null; closeSheet(); location.hash = ''; render(); toast(t('Your shop was deleted')); }, { cls: 'credit' }));
}

async function settingsScreen(seq) {
  const me = await api('GET', 'me');
  if (seq !== renderSeq) return;
  store = me;
  const lang = h('select', { name: 'lang' }, h('option', { value: 'ur' }, t('Roman Urdu')), h('option', { value: 'en' }, t('English'))); lang.value = store.lang;
  const linkBox = h('div');
  $app.replaceChildren(
    cover(t('Settings'), { lines: [own(store.name)] }),
    h('main', {},
      h('section', { class: 'card' }, h('h2', {}, t('Shop')), form(t('Save'), [field(t('Shop name'), 'name', { required: true, value: store.name }),
        field(t('Currency'), 'currency', { required: true, maxlength: 6, value: store.currency }), field(t('Country code'), 'country_code', { required: true, inputmode: 'tel', value: '+' + store.country_code }),
        h('label', {}, t('Language of messages to customers'), lang)], async (d) => { await api('PUT', 'settings', d); toast('Saved'); render(); }, { cancel: false })),
      h('section', { class: 'card' }, h('h2', {}, t('Record by WhatsApp')),
        autoWarning(store.auto_status) && h('p', { class: 'notice' }, autoWarning(store.auto_status)),
        store.auto_linked && [h('p', {}, t('Your WhatsApp Business number is connected. Messages you send to customers are recorded automatically.')),
          h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => confirmSheet(t('Stop recording from WhatsApp?'),
            t('Your khata stays. To remove the connection fully, also open WhatsApp Business > Settings > Account > Business Platform and tap Disconnect.'), t('Stop recording'),
            async () => { await api('DELETE', 'whatsapp'); render(); }) }, t('Stop recording')))],
        store.signup && (!store.auto_linked || store.auto_status === 'paused') && h('div', { class: 'actions' }, h('button', { class: 'btn main', onclick: connectSheet }, t('Connect WhatsApp Business'))),
        store.bot_number ? [h('p', {}, store.bot_linked ? t('Linked to {a}. Send entries to {b}, for example:', { a: '\u2066+' + store.bot_linked + '\u2069', b: '\u2066+' + store.bot_number + '\u2069' }) : t('Link your WhatsApp, then record entries by message, for example:')),
          h('p', {}, h('strong', {}, 'Ali 500 udhaar')), h('p', {}, h('strong', {}, 'Ali 300 wasool')),
          h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
            try {
              const { code } = await api('POST', 'link-code');
              linkBox.replaceChildren(h('p', {}, t('Send this from your WhatsApp within 15 minutes:')), h('p', { class: 'code' }, `LINK ${code}`),
                h('a', { class: 'btn payment wide', target: '_blank', rel: 'noopener', href: `https://wa.me/${store.bot_number}?text=LINK%20${code}` }, t('Open WhatsApp')));
            } catch (e) { toast(e.message); }
          } }, store.bot_linked ? t('Link another number') : t('Link my WhatsApp'))), linkBox]
          : !store.auto_linked && !store.signup && h('p', { class: 'soft' }, t('Not set up on this server yet. You can still send every entry and reminder to customers on WhatsApp from their page.'))),
      h('section', { class: 'card' }, h('h2', {}, t('Your records')), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '/api/export.csv' }, t('Download as spreadsheet')),
        h('button', { class: 'btn', onclick: async () => { await api('POST', 'logout'); store = null; location.hash = ''; render(); } }, t('Log out'))),
        h('p', {}, h('a', { class: 'link', href: '/privacy' }, t('Privacy policy')))),
      h('section', { class: 'card' }, h('h2', {}, t('Delete my shop')), h('p', { class: 'soft' }, t('Removes your shop, customers and all entries for good.')),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: deleteSheet }, t('Delete my shop'))))),
    tabs('#/settings'));
}

async function render() {
  const seq = ++renderSeq;
  if (!store) return authScreen();
  const customer = location.hash.match(/^#\/c\/(\d+)$/);
  try {
    if (customer) await customerScreen(seq, customer[1]);
    else if (location.hash === '#/inbox') await inboxScreen(seq);
    else if (location.hash === '#/earnings') await earningsScreen(seq);
    else if (location.hash === '#/reminders') await remindersScreen(seq);
    else if (location.hash === '#/settings') await settingsScreen(seq);
    else await homeScreen(seq);
  } catch (e) {
    if (seq !== renderSeq || !store) return;
    $app.replaceChildren(h('main', {}, h('p', { class: 'empty' }, t(e.message)), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/' }, t('All customers')), h('button', { class: 'btn', onclick: render }, t('Try again')))));
  }
}
async function start() { store = await api('GET', 'me').catch(() => null); await render(); }
addEventListener('hashchange', () => { closeSheet(); scrollTo(0, 0); render(); });
// Show WhatsApp entries when the owner comes back to the app, unless they are typing.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && store && !$sheet.open && !/INPUT|SELECT/.test(document.activeElement?.tagName) && location.hash !== '#/settings') render();
});
navigator.serviceWorker?.register('/sw.js').catch(() => {}); // only for the no-internet page
applyLang();
start();
