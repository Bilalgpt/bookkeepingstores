import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
const SESSION_MS = 90 * 864e5;
const sha = (t) => createHash('sha256').update(t).digest('hex');

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await derive(pw, salt, 32)).toString('hex');
}
export async function checkPassword(pw, stored) {
  const [salt, hash] = (stored ?? '00:' + '0'.repeat(64)).split(':');
  return timingSafeEqual(await derive(pw, Buffer.from(salt, 'hex'), 32), Buffer.from(hash, 'hex')) && Boolean(stored);
}
export function createSession(db, storeId) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(token), storeId, Date.now() + SESSION_MS);
  return token;
}
export const sessionStore = (db, token) => token && db.prepare(
  'SELECT s.* FROM stores s JOIN sessions x ON x.store_id = s.id WHERE x.token = ? AND x.expires > ?').get(sha(token), Date.now());
export const endSession = (db, token) => token && db.prepare('DELETE FROM sessions WHERE token = ?').run(sha(token));
export const cookie = (token, secure) =>
  `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_MS / 1000 : 0}${secure ? '; Secure' : ''}`;
