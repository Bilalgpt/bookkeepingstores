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
  if (!res.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
let toastTimer;
function toast(msg) { $toast.textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $toast.textContent = ''; }, 3500); }
const money = (v) => `${store.currency} ${(Math.abs(v) / 100).toLocaleString('en-US', { minimumFractionDigits: v % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const day = (d) => new Date(d + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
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
    try { await onsubmit(Object.fromEntries(new FormData(e.target))); } catch (x) { err.textContent = x.message; } finally { btn.disabled = false; }
  } }, kids, err, h('div', { class: 'actions' }, cancel && h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel'), btn));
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
const stamp = (date) => (store.lang === 'ur' ? 'Tareekh: ' : 'Date: ') + day(date) + (date === store.today ? `, ${clock()}` : '');
function entryText(c, kind, amount, note, date) {
  const extra = note ? ` (${note})` : '';
  const line = store.lang === 'ur'
    ? kind === 'credit' ? `aap ke khate mein ${money(amount)} udhaar likha gaya hai${extra}.` : `aap se ${money(amount)} wasool ho gaye hain${extra}.`
    : kind === 'credit' ? `${money(amount)} was added to your credit${extra}.` : `we received your payment of ${money(amount)}${extra}.`;
  return `${store.name}\n${stamp(date)}\n\n${c.name}, ${line}\n${standing(c.balance)}`;
}
function reminderText(c) {
  const due = c.due_date ? (store.lang === 'ur' ? `\nAdaigi ki tareekh: ${day(c.due_date)}` : `\nPay by: ${day(c.due_date)}`) : '';
  return store.lang === 'ur'
    ? `Assalam o Alaikum ${c.name},\n${stamp(store.today)}\n\n${store.name} par aap ka baqi hisaab ${money(c.balance)} hai.${due}\nMeharbani farma kar adaigi kar dein. Shukriya.`
    : `Hello ${c.name},\n${stamp(store.today)}\n\nYour balance at ${store.name} is ${money(c.balance)}.${due}\nPlease pay when you can. Thank you.`;
}

// Shrinks the photo so it sends quickly. Redrawing it also removes the location hidden in phone photos.
async function shrinkPhoto(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be opened. Try another one.'); });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = h('canvas', { class: 'photo', role: 'img', 'aria-label': 'Picture to send' });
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
    } catch (x) { err.textContent = x.message; }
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
    catch (e) { if (e.name !== 'AbortError') err.textContent = 'The picture could not be shared. Please try again.'; }
  };
  const draw = () => {
    slot.replaceChildren(...(photo ? [photo.canvas, h('p', { class: 'soft' }, `Choose WhatsApp, then ${c.name}. If the message is missing, paste it: it is already copied.`)] : []));
    send.replaceChildren(
      ...(photo ? [] : [
        ...(onPhone ? [h('button', { class: 'btn', type: 'button', onclick: () => camera.click() }, 'Take photo')] : []),
        h('button', { class: 'btn', type: 'button', onclick: () => gallery.click() }, onPhone ? 'Choose from gallery' : 'Add picture')]),
      ...(photo ? [h('button', { class: 'btn', type: 'button', onclick: () => { photo = null; draw(); } }, 'Remove picture')] : []),
      photo ? h('button', { class: 'btn payment', type: 'button', onclick: share }, 'Send with picture')
        : h('a', { class: 'btn payment', target: '_blank', rel: 'noopener', href: waLink(c, text), onclick: () => { setTimeout(closeSheet); onsent(); } }, 'Send on WhatsApp'));
  };
  draw();
  openSheet(h('h2', {}, title), h('p', { class: 'message', dir: 'auto' }, text), camera, gallery, slot, err, send,
    h('button', { class: 'btn wide', type: 'button', onclick: closeSheet }, 'Close'));
}

function remind(c) {
  sendSheet('Send reminder', c, reminderText(c), async () => {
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
      else if (m.event === 'ERROR') finish(reject, new Error(m.data?.error_message || 'Meta reported an error.'));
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
  openSheet(h('h2', {}, 'Connect WhatsApp Business'), form('Continue', [h('ul', { class: 'points' },
    h('li', {}, 'You keep using the WhatsApp Business app as normal.'),
    h('li', {}, 'Messages you send about credit or payments are recorded. Other chats are not saved.'),
    h('li', {}, 'Your WhatsApp contact names are saved here, to name customers.'),
    h('li', {}, 'WhatsApp turns off disappearing messages, view once, live location and new broadcast lists for this number.'),
    h('li', {}, 'Open WhatsApp Business at least every 13 days, or WhatsApp disconnects it.'))],
  async () => {
    if (!window.FB) { await loadSdk(); throw new Error('Ready now. Press Continue again.'); }
    const r = await api('POST', 'whatsapp', await metaSignup());
    closeSheet(); toast(`Connected ${r.number}` + (r.contacts ? '' : '. Contact names could not be copied.')); render();
  }));
}
const autoWarning = (status) => ({
  disconnected: 'WhatsApp was disconnected. Your messages are not being recorded.',
  paused: 'WhatsApp is paused because your phone changed. Your messages may not be recorded.',
})[status];

// --- Screens
function authScreen(mode = 'login') {
  const signup = mode === 'signup';
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('h1', {}, 'Khata')), h('p', {}, 'Who owes you, who paid, and what is left.')),
    h('main', {}, h('h2', {}, signup ? 'Create your shop' : 'Log in'),
      form(signup ? 'Create shop' : 'Log in', [
        signup && field('Shop name', 'name', { required: true, maxlength: 100 }),
        field('Your mobile number', 'phone', { type: 'tel', required: true, autocomplete: 'username', placeholder: '0300 1234567' }),
        field('Password', 'password', { type: 'password', required: true, minlength: signup ? 8 : null, autocomplete: signup ? 'new-password' : 'current-password' }),
      ], async (d) => { await api('POST', mode, d); await start(); }, { cancel: false }),
      h('button', { class: 'btn wide', onclick: () => authScreen(signup ? 'login' : 'signup') }, signup ? 'I already have a shop' : 'Create a new shop')));
}

const view = { q: '', filter: 'all', period: 'month', from: '', to: '' };
async function homeScreen(seq) {
  const { customers, review, today, auto_status } = await api('GET', 'customers');
  if (seq !== renderSeq) return;
  store.today = today;
  const owed = customers.reduce((s, c) => s + Math.max(0, c.balance), 0), debtors = customers.filter((c) => c.balance > 0).length;
  const overdue = (c) => c.balance > 0 && c.due_date && c.due_date < today;
  const list = h('div');
  const draw = () => {
    const q = view.q.toLowerCase().trim(), digits = q.replace(/\D/g, '').replace(/^0/, '');
    const shown = customers.filter((c) => (!q || c.name.toLowerCase().includes(q) || (digits && c.phone?.includes(digits)))
      && (view.filter === 'all' || (view.filter === 'owes' ? c.balance > 0 : overdue(c))));
    if (view.filter !== 'all') shown.sort((a, b) => b.balance - a.balance);
    list.replaceChildren(shown.length ? h('ul', { class: 'rows' }, shown.map((c) => h('li', {}, h('a', { class: 'row', href: '#/c/' + c.id },
      h('span', {}, h('strong', {}, c.name), h('span', { class: overdue(c) ? 'soft owed' : 'soft' },
        overdue(c) ? `Overdue since ${day(c.due_date)}` : c.balance > 0 && c.due_date ? `Due ${day(c.due_date)}` : c.last_date ? `Last entry ${day(c.last_date)}` : 'No entries yet')),
      amountCell(c.balance)))))
      : h('p', { class: 'empty' }, customers.length ? 'No customers match.' : 'Add your first customer to start their khata.'));
  };
  draw();
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('h1', {}, store.name), h('a', { href: '#/settings' }, 'Settings')),
      h('div', { class: 'big num' }, money(owed)), h('p', {}, debtors ? `to collect from ${debtors} customer${debtors > 1 ? 's' : ''}` : 'Nothing to collect')),
    h('main', {},
      autoWarning(auto_status) && h('a', { class: 'notice', href: '#/settings' }, autoWarning(auto_status)),
      review > 0 && h('a', { class: 'notice', href: '#/inbox' }, `${review} WhatsApp message${review > 1 ? 's need' : ' needs'} your check`),
      h('div', { class: 'actions top' }, h('a', { class: 'btn', href: '#/earnings' }, 'Earnings'), h('a', { class: 'btn', href: '#/reminders' }, 'Reminders')),
      h('div', { class: 'tools' },
        h('input', { type: 'search', placeholder: 'Search name or number', 'aria-label': 'Search customers', value: view.q, oninput: (e) => { view.q = e.target.value; draw(); } }),
        (() => { const s = h('select', { 'aria-label': 'Show', onchange: (e) => { view.filter = e.target.value; draw(); } },
          h('option', { value: 'all' }, 'All'), h('option', { value: 'owes' }, 'Owes money'), h('option', { value: 'overdue' }, 'Overdue')); s.value = view.filter; return s; })()),
      list),
    h('div', { class: 'dock' }, h('div', {}, h('button', { class: 'btn main', onclick: () => customerSheet() }, 'Add customer'))));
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
  const pick = h('select', { onchange: () => {
    if (pick.value === 'custom') [view.from, view.to] = [from, to]; // start from the days already showing
    view.period = pick.value; render();
  } }, Object.entries(PERIODS).map(([k, [label]]) => h('option', { value: k }, label)));
  pick.value = view.period;
  const err = h('p', { class: 'error', role: 'alert' });
  const dayInput = (label, key) => h('label', {}, label, h('input', { type: 'date', value: view[key], max: store.today, onchange: (e) => {
    if (!e.target.value) return;
    view[key] = e.target.value;
    if (view.from > view.to) err.textContent = 'The first day must be before the last day.'; else render();
  } }));
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { href: '#/' }, 'Back'), h('h1', {}, 'Earnings')),
      h('div', { class: 'big num' }, money(r.received)), h('p', {}, 'received from customers'),
      h('p', {}, from === to ? day(from) : `${day(from)} to ${day(to)}`)),
    h('main', {},
      h('label', {}, 'Show', pick),
      view.period === 'custom' && h('div', { class: 'pair' }, dayInput('From', 'from'), dayInput('To', 'to')), err,
      h('ul', { class: 'rows totals' },
        h('li', { class: 'row' }, h('span', {}, 'Given on credit in this time'), h('strong', { class: 'num owed' }, money(r.credit))),
        h('li', {}, h('a', { class: 'row', href: '#/reminders' }, h('span', {}, h('strong', {}, 'Left to collect now'), h('span', { class: 'soft' }, 'Tap to send reminders')), h('strong', { class: 'num owed' }, money(r.left))))),
      h('h2', {}, 'By customer'),
      r.customers.length ? h('ul', { class: 'rows' }, r.customers.map((c) => h('li', {}, h(c.archived ? 'div' : 'a', { class: 'row', href: c.archived ? null : '#/c/' + c.id },
        h('strong', {}, c.name), h('span', {}, h('strong', { class: 'num paid' }, 'Paid ' + money(c.received)), h('span', { class: 'soft num' }, 'Took ' + money(c.credit)))))))
        : h('p', { class: 'empty' }, 'No entries in these days.'),
      h('p', { class: 'soft foot' }, 'This counts payments recorded in Khata. It does not include cash sales or show profit.')));
}

// --- Everyone who owes, most urgent first
async function remindersScreen(seq) {
  const { customers, today } = await api('GET', 'customers');
  if (seq !== renderSeq) return;
  store.today = today;
  const owing = customers.filter((c) => c.balance > 0), late = (c) => Boolean(c.due_date && c.due_date < today);
  owing.sort((a, b) => (a.last_reminded === today) - (b.last_reminded === today) || late(b) - late(a) || b.balance - a.balance);
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { href: '#/' }, 'Back'), h('h1', {}, 'Send reminders')),
      h('div', { class: 'big num' }, money(owing.reduce((s, c) => s + c.balance, 0))), h('p', {}, `left to collect from ${owing.length} customer${owing.length === 1 ? '' : 's'}`)),
    h('main', {}, owing.length ? h('ul', { class: 'rows' }, owing.map((c) => h('li', { class: 'row' },
      h('a', { class: 'who', href: '#/c/' + c.id }, h('strong', {}, c.name), h('span', { class: 'num owed' }, money(c.balance)),
        h('span', { class: late(c) ? 'soft owed' : 'soft' }, late(c) ? `Overdue since ${day(c.due_date)}` : c.due_date ? `Due ${day(c.due_date)}` : 'No date set'),
        c.last_reminded && h('span', { class: 'soft' }, c.last_reminded === today ? 'Reminded today' : `Reminded ${day(c.last_reminded)}`)),
      c.phone ? h('button', { class: 'btn ' + (c.last_reminded === today ? '' : 'payment'), 'aria-label': `Remind ${c.name}`, onclick: () => remind(c) }, c.last_reminded === today ? 'Send again' : 'Remind')
        : h('button', { class: 'btn', 'aria-label': `Add number for ${c.name}`, onclick: () => customerSheet(c) }, 'Add number'))))
      : h('p', { class: 'empty' }, 'Nobody owes you money.')));
}

function amountCell(b) {
  return h('span', {}, h('strong', { class: 'num ' + (b > 0 ? 'owed' : b < 0 ? 'paid' : '') }, money(b)), h('span', { class: 'soft' }, b > 0 ? 'left to pay' : b < 0 ? 'advance' : 'clear'));
}

function customerSheet(c) {
  const name = field('Name', 'name', { required: true, maxlength: 100, value: c?.name });
  const phone = field('WhatsApp number', 'phone', { type: 'tel', placeholder: '0300 1234567', value: c?.phone ? '+' + c.phone : '' });
  const pick = !c && navigator.contacts?.select && h('button', { type: 'button', class: 'btn wide', onclick: async () => {
    const [p] = await navigator.contacts.select(['name', 'tel']).catch(() => []);
    if (p) { name.querySelector('input').value = p.name?.[0] ?? ''; phone.querySelector('input').value = p.tel?.[0] ?? ''; }
  } }, 'Choose from phone contacts');
  openSheet(h('h2', {}, c ? 'Edit customer' : 'Add customer'), form('Save', [pick, name, phone,
    field('Note', 'note', { maxlength: 300, placeholder: 'Address, house number…', value: c?.note }),
    c && field('Promised to pay by', 'due_date', { type: 'date', value: c.due_date })],
  async (d) => {
    const r = c ? await api('PUT', 'customers/' + c.id, d) : await api('POST', 'customers', d);
    closeSheet(); go('#/c/' + (c?.id ?? r.id));
  }));
}

function entrySheet(c, kind) {
  const credit = kind === 'credit';
  const due = field('Will pay by', 'due_date', { type: 'date', value: c.due_date });
  openSheet(h('h2', {}, credit ? `${c.name} took on credit` : `${c.name} paid`), form(credit ? 'Save credit' : 'Save payment', [
    field(`Amount (${store.currency})`, 'amount', { class: 'amount num', inputmode: 'decimal', required: true, autocomplete: 'off', autofocus: true }),
    field(credit ? 'What did they take?' : 'Note', 'note', { maxlength: 300, placeholder: credit ? 'Sugar, flour…' : 'Cash, JazzCash…' }),
    field('Date', 'date', { type: 'date', required: true, value: store.today }),
    credit && due,
    credit && h('button', { type: 'button', class: 'btn wide', onclick: () => { due.querySelector('input').value = monthEnd(store.today); } }, 'End of this month'),
  ], async (d) => {
    const amount = toMinor(d.amount);
    if (!(amount > 0)) throw new Error('Enter an amount above zero');
    const { customer } = await api('POST', `customers/${c.id}/entries`, { ...d, kind, amount });
    render();
    if (!customer.phone) { closeSheet(); return toast('Saved'); }
    sendSheet('Saved. Send it to the customer?', customer, entryText(customer, kind, amount, d.note.trim(), d.date));
  }, { cls: kind }));
}

async function customerScreen(seq, id) {
  const { customer: c, entries, today } = await api('GET', 'customers/' + id);
  if (seq !== renderSeq) return;
  store.today = today;
  let run = 0, took = 0, paid = 0;
  for (const e of entries) { if (e.kind === 'credit') { run += e.amount; took += e.amount; } else { run -= e.amount; paid += e.amount; } e.after = run; }
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { href: '#/' }, 'Back'), h('h1', {}, c.name), h('button', { onclick: () => customerSheet(c) }, 'Edit')),
      h('div', { class: 'big num' }, money(c.balance)),
      h('p', {}, c.balance > 0 ? 'left to pay' + (c.due_date ? `, due ${day(c.due_date)}` : '') : c.balance < 0 ? 'paid in advance' : 'Account is clear'),
      h('p', { class: 'num' }, `Took ${money(took)}, paid ${money(paid)}`)),
    h('main', {},
      h('div', { class: 'actions' },
        c.phone && c.balance > 0 && h('button', { class: 'btn', onclick: () => remind(c) }, 'Send reminder'),
        c.phone && h('a', { class: 'btn', href: 'tel:+' + c.phone }, 'Call'),
        !c.phone && h('button', { class: 'btn', onclick: () => customerSheet(c) }, 'Add WhatsApp number')),
      c.note && h('p', { class: 'soft' }, c.note),
      entries.length ? h('ul', { class: 'rows' }, entries.toReversed().map((e) => h('li', {}, h('button', { class: 'row', onclick: () => entryDetail(e) },
        h('span', {}, h('strong', {}, e.note || (e.kind === 'credit' ? 'Credit' : 'Payment')), h('span', { class: 'soft' }, day(e.date) + (e.whatsapp ? ', from WhatsApp' : ''))),
        h('span', {}, h('strong', { class: 'num ' + (e.kind === 'credit' ? 'owed' : 'paid') }, `${e.kind === 'credit' ? 'Took' : 'Paid'} ${money(e.amount)}`),
          h('span', { class: 'soft num' }, e.after < 0 ? `Advance ${money(e.after)}` : `Left ${money(e.after)}`))))))
        : h('p', { class: 'empty' }, 'No entries yet. Record what they took or paid below.'),
      c.balance === 0 && h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => confirmSheet('Remove customer?', `${c.name} will no longer appear in your list.`, 'Remove', async () => { await api('DELETE', 'customers/' + c.id); go('#/'); }) }, 'Remove customer'))),
    h('div', { class: 'dock' }, h('div', {},
      h('button', { class: 'btn credit', onclick: () => entrySheet(c, 'credit') }, 'Took on credit'),
      h('button', { class: 'btn payment', onclick: () => entrySheet(c, 'payment') }, 'Paid'))));
}
function entryDetail(e) {
  openSheet(h('h2', {}, `${e.kind === 'credit' ? 'Credit' : 'Payment'} of ${money(e.amount)}`), h('p', {}, day(e.date)), e.note ? h('p', {}, e.note) : '',
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: closeSheet }, 'Close'),
      h('button', { class: 'btn', onclick: () => confirmSheet('Delete this entry?', 'The balance will change. This cannot be undone.', 'Delete entry', async () => { await api('DELETE', 'entries/' + e.id); render(); }) }, 'Delete')));
}

async function inboxScreen(seq) {
  const items = await api('GET', 'inbox');
  if (seq !== renderSeq) return;
  const act = async (m, body) => { try { await api('POST', 'inbox/' + m.id, body); toast(body.action === 'ignore' ? 'Ignored' : 'Saved'); render(); } catch (e) { toast(e.message); } };
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { href: '#/' }, 'Back'), h('h1', {}, 'Check these messages')), h('p', {}, 'They mention money, but it was not clear what to record.')),
    h('main', {}, items.length ? items.map((m) => {
      const input = h('input', { class: 'num', inputmode: 'decimal', autocomplete: 'off' });
      const save = (kind) => { const amount = toMinor(input.value); if (!(amount > 0)) { input.focus(); return toast('Enter the amount first'); } act(m, { kind, amount }); };
      return h('div', { class: 'card' }, h('strong', {}, m.customer_name || (m.peer ? '+' + m.peer : 'Number not shared')), h('p', { class: 'soft' }, day(m.date)), h('blockquote', { dir: 'auto' }, m.body),
        h('label', {}, `Amount (${store.currency})`, input),
        h('div', { class: 'actions' }, h('button', { class: 'btn credit', onclick: () => save('credit') }, 'Took on credit'), h('button', { class: 'btn payment', onclick: () => save('payment') }, 'Paid'),
          h('button', { class: 'btn', onclick: () => act(m, { action: 'ignore' }) }, 'Ignore')));
    }) : h('p', { class: 'empty' }, 'Nothing to check.')));
}

async function settingsScreen(seq) {
  const me = await api('GET', 'me');
  if (seq !== renderSeq) return;
  store = me;
  const lang = h('select', { name: 'lang' }, h('option', { value: 'ur' }, 'Roman Urdu'), h('option', { value: 'en' }, 'English')); lang.value = store.lang;
  const linkBox = h('div');
  $app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { href: '#/' }, 'Back'), h('h1', {}, 'Settings'))),
    h('main', {},
      h('section', { class: 'card' }, h('h2', {}, 'Shop'), form('Save', [field('Shop name', 'name', { required: true, value: store.name }),
        field('Currency', 'currency', { required: true, maxlength: 6, value: store.currency }), field('Country code', 'country_code', { required: true, inputmode: 'tel', value: '+' + store.country_code }),
        h('label', {}, 'Language of messages to customers', lang)], async (d) => { await api('PUT', 'settings', d); toast('Saved'); render(); }, { cancel: false })),
      h('section', { class: 'card' }, h('h2', {}, 'Record by WhatsApp'),
        autoWarning(store.auto_status) && h('p', { class: 'notice' }, autoWarning(store.auto_status)),
        store.auto_linked && [h('p', {}, 'Your WhatsApp Business number is connected. Messages you send to customers are recorded automatically.'),
          h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => confirmSheet('Stop recording from WhatsApp?',
            'Your khata stays. To remove the connection fully, also open WhatsApp Business > Settings > Account > Business Platform and tap Disconnect.', 'Stop recording',
            async () => { await api('DELETE', 'whatsapp'); render(); }) }, 'Stop recording'))],
        store.signup && (!store.auto_linked || store.auto_status === 'paused') && h('div', { class: 'actions' }, h('button', { class: 'btn main', onclick: connectSheet }, 'Connect WhatsApp Business')),
        store.bot_number ? [h('p', {}, store.bot_linked ? `Linked to +${store.bot_linked}. Send entries to +${store.bot_number}, for example:` : 'Link your WhatsApp, then record entries by message, for example:'),
          h('p', {}, h('strong', {}, 'Ali 500 udhaar')), h('p', {}, h('strong', {}, 'Ali 300 wasool')),
          h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: async () => {
            try {
              const { code } = await api('POST', 'link-code');
              linkBox.replaceChildren(h('p', {}, 'Send this from your WhatsApp within 15 minutes:'), h('p', { class: 'code' }, `LINK ${code}`),
                h('a', { class: 'btn payment wide', target: '_blank', rel: 'noopener', href: `https://wa.me/${store.bot_number}?text=LINK%20${code}` }, 'Open WhatsApp'));
            } catch (e) { toast(e.message); }
          } }, store.bot_linked ? 'Link another number' : 'Link my WhatsApp')), linkBox]
          : !store.auto_linked && !store.signup && h('p', { class: 'soft' }, 'Not set up on this server yet. You can still send every entry and reminder to customers on WhatsApp from their page.')),
      h('section', { class: 'card' }, h('h2', {}, 'Your records'), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '/api/export.csv' }, 'Download as spreadsheet'),
        h('button', { class: 'btn', onclick: async () => { await api('POST', 'logout'); store = null; location.hash = ''; render(); } }, 'Log out')))));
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
    $app.replaceChildren(h('main', {}, h('p', { class: 'empty' }, e.message), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/' }, 'All customers'), h('button', { class: 'btn', onclick: render }, 'Try again'))));
  }
}
async function start() { store = await api('GET', 'me').catch(() => null); await render(); }
addEventListener('hashchange', () => { closeSheet(); scrollTo(0, 0); render(); });
// Show WhatsApp entries when the owner comes back to the app, unless they are typing.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && store && !$sheet.open && !/INPUT|SELECT/.test(document.activeElement?.tagName) && location.hash !== '#/settings') render();
});
start();
