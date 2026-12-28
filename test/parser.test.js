import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, parseCommand } from '../server/parser.js';

const credit = (n) => ({ kind: 'credit', amount: n * 100 }), payment = (n) => ({ kind: 'payment', amount: n * 100 });
const recorded = [
  ['500 udhaar', [credit(500)]], ['Rs. 1,500 udhar likh diya', [credit(1500)]], ['Aap ke 300 wasool ho gaye', [payment(300)]],
  ['Received Rs500, 1500 baqi', [payment(500)]], ['2 kg cheeni 450 udhaar', [credit(450)]], ['5 hazar jama', [payment(5000)]],
  ['1.5k paid', [payment(1500)]], ['۵۰۰ روپے ادھار', [credit(500)]], ['500 روپے وصول', [payment(500)]],
  ['1000 udhaar aur 400 wasool', [credit(1000), payment(400)]], ['Rs 1,20,000 received', [payment(120000)]],
  ['received 500/-', [payment(500)]], ['25 dec 700 udhaar', [credit(700)]],
];
for (const [text, entries] of recorded) test(`records: ${text}`, () => assert.deepEqual(parseMessage(text), { status: 'record', entries }));

for (const text of ['500 received?', 'please 500 udhaar wapas kar dein', '500 wasool nahi hue', 'udhaar ke 500 mil gaye', 'total 1500, 500 paid',
  '500 300 udhaar', 'kal 500 udhaar', '500 paid 1000 baqi', '500 udhaar, nahi', '500 aur 300 udhaar'])
  test(`asks: ${text}`, () => assert.equal(parseMessage(text).status, 'review'));

for (const text of ['Salam, kaise hain?', 'aap ke 2000 baqi hain', 'price 500', 'balance 700 please', 'udhaar band hai', 'call 03001234567',
  'Rs 500 udhaar\n\nKhata#12', ''])
  test(`ignores: ${text}`, () => assert.equal(parseMessage(text).status, 'ignore'));

test('commands', () => {
  const pick = ({ type, name, kind, amount, note, isNew, phone }) => ({ type, name, kind, amount, note, isNew, phone });
  assert.deepEqual(pick(parseCommand('Ali Raza ko 500 udhaar - 2 kg sugar')), { type: 'entry', name: 'Ali Raza', kind: 'credit', amount: 50000, note: '2 kg sugar', isNew: false, phone: null });
  assert.deepEqual(pick(parseCommand('new Bilal 0300-1234567 300 wasool')), { type: 'entry', name: 'Bilal', kind: 'payment', amount: 30000, note: '', isNew: true, phone: '0300-1234567' });
  assert.equal(parseCommand('Ali balance').type, 'balance');
  assert.equal(parseCommand('Undo').type, 'undo');
  assert.equal(parseCommand('hello').type, 'unknown');
  assert.equal(parseCommand('500 udhaar').type, 'unknown');
});
