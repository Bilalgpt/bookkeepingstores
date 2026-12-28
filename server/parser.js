// Reads shopkeeper messages in English, Roman Urdu and Urdu.
// Rule: record only when it is unmistakable. Anything about money that is not
// fully clear becomes "review", so the owner decides. Never guess with money.

const words = (list) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, 'giu');
const CREDIT = words('udhaa?r|udhari|credit|qarz|qarza|likh diy[ae]|likha|likhe|ادھار|اُدھار|قرض|لکھ دیا|لکھ دیے');
const PAYMENT = words('received|recieved|paid|payment|wasoo?l|vasoo?l|wusoo?l|jama|mil ga(?:ya|ye|yi|e|y)|وصول|موصول|جمع|مل گئے|مل گیا|ادا');
const BALANCE = words('baqi|baaqi|baki|baqaya|balance|remaining|left|due|pending|hisaa?b|باقی|بقایا|حساب|بیلنس');
// Requests, questions, negatives and the future: the money has not moved yet.
const NOT_DONE = words("please|plz|pls|kindly|send|bhej\\w*|dein|de ?do|kar ?do|krdo|kar ?dena|karein|kab|kal|tomorrow|will|would|can|if|agar|nahi|nahin|nhi|not|never|n't|didn't|haven't|hasn't|don't|jaldi|should|برائے|مہربانی|نہیں|کب|کل|اگر|دیں|کریں");
const CURRENCY = '(?:rs\\.?|pkr|inr|bdt|tk|rupees?|rupa?y[ae]?y?|rupiya|₨|₹|৳|روپے|روپیہ)';
const NOT_MONEY_AFTER = /^\s*(?:kgs?|kilos?|g|gm|grams?|l|ltr|lit(?:re|er)s?|ml|pcs?|pieces?|packets?|pkts?|dozen|darjan|pao|bori|bags?|box(?:es)?|x|am|pm|baje|tareekh|tarikh|din|days?|st|nd|rd|th|%|jan\w*|feb\w*|mar(?:ch)?|apr\w*|may|june?|july?|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|کلو|لیٹر|درجن|پیکٹ|تاریخ|بجے|دن)(?![\p{L}])/iu;
const MULTIPLIER = { k: 1e3, hazaa: 1e3, hazar: 1e3, hazaar: 1e3, thousand: 1e3, sau: 100, hundred: 100, lakh: 1e5, lac: 1e5, ہزار: 1e3, سو: 100, لاکھ: 1e5 };
const AMOUNT = new RegExp(`(${CURRENCY}\\s*)?(?<![\\p{L}\\p{N}./:+-])(\\d+(?:\\.\\d{1,2})?)(?!\\d|[/:.-]\\d)(\\s*(?:k|hazaar|hazar|thousand|sau|hundred|lakh|lac|ہزار|سو|لاکھ)(?![\\p{L}]))?(\\s*(?:${CURRENCY}(?![\\p{L}])|/-))?`, 'giu');

export const APP_MARKER = /khata#/i; // on messages the app itself wrote; already in the ledger

export function normalize(text) {
  return String(text ?? '')
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)
    .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0)
    .replace(/[’‘]/g, "'")
    .replace(/(\d)[,،](?=\d{2,3}(?:\D|$))/g, '$1')
    .replace(/(rs\.?|₨|₹)(?=\d)/gi, '$1 ');
}

const has = (re, s) => { re.lastIndex = 0; return re.test(s); };

function amounts(clause) {
  const found = [];
  for (const m of clause.matchAll(AMOUNT)) {
    if (m[2].split('.')[0].length > 7) continue; // phone or account number
    const marked = Boolean(m[1] || m[4]);
    if (!marked && !m[3] && NOT_MONEY_AFTER.test(clause.slice(m.index + m[0].length))) continue;
    const mult = m[3] ? MULTIPLIER[m[3].trim().toLowerCase()] : 1;
    const value = Math.round(Number(m[2]) * mult * 100);
    if (value > 0) found.push({ value, marked });
  }
  const marked = found.filter((f) => f.marked);
  return marked.length ? marked : found;
}

/** @returns {{status:'record'|'review'|'ignore', entries:{kind:string,amount:number}[]}} */
export function parseMessage(text) {
  if (APP_MARKER.test(text)) return { status: 'ignore', entries: [] };
  const clauses = normalize(text)
    .split(/[\n;,،۔!]+|\.(?=\s|$)|(?<=[?؟])|(?<![\p{L}])(?:and|aur|or|but|lekin|magar|اور|لیکن)(?![\p{L}])/iu)
    .filter((c) => c?.trim());
  const entries = [];
  let unclear = false, typed = false, money = false;
  for (const c of clauses) {
    const found = amounts(c);
    const credit = has(CREDIT, c), payment = has(PAYMENT, c);
    if (credit || payment) typed = true;
    if (!found.length) {
      // "500 udhaar, nahi" / "wasool" on its own changes the meaning of its neighbours
      if (credit || payment || has(NOT_DONE, c)) unclear = true;
      continue;
    }
    if (has(BALANCE, c) && !credit && !payment) continue; // states a balance, not a transaction
    money = true;
    const clear = found.length === 1 && credit !== payment && !has(BALANCE, c) && !has(NOT_DONE, c) && !/[?؟]/.test(c);
    if (clear) entries.push({ kind: credit ? 'credit' : 'payment', amount: found[0].value });
    else unclear = true;
  }
  if (!money || !typed) return { status: 'ignore', entries: [] };
  return { status: unclear || !entries.length ? 'review' : 'record', entries };
}

/** Commands an owner texts to the bot: "Ali 500 udhaar - sugar", "Ali balance", "new Ali 0300... 500 udhaar", "undo". */
export function parseCommand(text) {
  const [head, ...rest] = normalize(text).trim().split(/\s+-\s+/);
  if (/^undo$/i.test(head)) return { type: 'undo' };
  const isNew = /^(new|naya|nayi)\s+/i.test(head);
  let body = head.replace(/^(new|naya|nayi)\s+/i, '');
  const phoneMatch = body.match(/\+?\d[\d-]{8,}\d/);
  if (phoneMatch) body = body.replace(phoneMatch[0], ' ');
  const parsed = parseMessage(body);
  const name = body.replace(AMOUNT, ' ').replace(CREDIT, ' ').replace(PAYMENT, ' ').replace(BALANCE, ' ')
    .replace(words('ko|ne|se|ka|ki|ke|for|from|to|by|of|ho|gaya|gaye|hai|hain|liya|diya|کو|نے|سے|کا|کی|کے'), ' ')
    .replace(/[^\p{L}\p{M}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
  const common = { name, isNew, phone: phoneMatch?.[0] ?? null, note: rest.join(' - ').slice(0, 200) };
  if (parsed.status === 'record' && parsed.entries.length === 1 && name) return { type: 'entry', ...parsed.entries[0], ...common };
  if (has(BALANCE, body) && !amounts(body).length && name) return { type: 'balance', ...common };
  return { type: 'unknown' };
}
