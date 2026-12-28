import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UR } from '../public/i18n.js';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const app = read('public/app.js');
const holes = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();

test('every screen text has an Urdu translation', () => {
  const calls = [...app.matchAll(/(?<![\w.])t\(((?:[^()']|'[^']*')*)/g)].flatMap((m) => [...m[1].split(', {')[0].matchAll(/'([^']*)'/g)].map((x) => x[1]));
  const errors = [...app.matchAll(/new Error\(\(?'([^']+)'/g)].map((m) => m[1]);
  const server = ['server/app.js', 'server/connect.js'].flatMap((f) => [...read(f).matchAll(/(?:bad|ConnectError)\('([^']+)'/g)].map((m) => m[1]))
    .filter((s) => !['Too large', 'Send JSON', 'Bad JSON', 'Not found'].includes(s)); // never shown to a shopkeeper
  assert.ok(calls.length > 100);
  const missing = [...calls, ...errors, ...server].filter((s) => /[A-Za-z]{2}/.test(s) && !['ur', 'en', 'credit'].includes(s) && !(s in UR));
  assert.deepEqual([...new Set(missing)], []);
});

test('no screen text was left outside the translations', () => {
  const screens = app.replace(/\/\/ --- WhatsApp messages\.[^]*?\/\/ Shrinks the photo/, '').replace(/const PERIODS[^]*?\n};/, '').replace(/\/\/.*$/gm, '');
  const loose = [...screens.matchAll(/(?<!(?<!\w)t\(|toast\(|\? |: |Error\()'([A-Z][a-z]+(?: [^']*)?)'/g)].map((m) => m[1]);
  assert.deepEqual(loose.filter((s) => !['English', 'Ali 500 udhaar', 'Ali 300 wasool', 'AbortError', 'Enter'].includes(s)), []);
});

test('translations keep the same values', () => {
  for (const [en, ur] of Object.entries(UR)) assert.equal(holes(ur), holes(en), en);
});
