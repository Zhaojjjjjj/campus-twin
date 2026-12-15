import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { orderFile } from './database.mjs';

const scrypt = promisify(derive);
const roles = ['viewer', 'operator', 'admin'];
const cookieName = 'campus_order_session';
const sessionSeconds = 8 * 60 * 60;
const digest = token => createHash('sha256').update(token).digest('hex');
function deny(status, message) { throw Object.assign(new Error(message), { status }); }
export async function openAccounts(filename) {
  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  chmodSync(filename, 0o600);
  db.exec(`PRAGMA busy_timeout=3000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, name TEXT REFERENCES accounts(name) ON DELETE CASCADE, expires INTEGER NOT NULL);`);
  return db;
}
export async function manageAccount(db, action, name, role) {
  if (typeof name !== 'string' || !/^[\p{L}\p{N}_.-]{1,64}$/u.test(name)) throw new Error('账号名使用 1–64 个字母、汉字、数字、点、横线或下划线');
  if (action === 'disable') {
    if (!db.prepare('DELETE FROM accounts WHERE name=?').run(name).changes) throw new Error('账号不存在');
    return;
  }
  if (!['create','reset'].includes(action) || !roles.includes(role)) throw new Error('用法：create|reset 账号 viewer|operator|admin，或 disable 账号');
  const password = randomBytes(18).toString('base64url'), salt = randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  db.exec('BEGIN IMMEDIATE');
  try {
    const exists = db.prepare('SELECT 1 FROM accounts WHERE name=?').get(name);
    if (action === 'create' && exists) throw new Error('账号已存在，可使用 reset 重置密码和角色');
    if (action === 'reset' && !exists) throw new Error('账号不存在');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?) ON CONFLICT(name) DO UPDATE SET role=excluded.role,salt=excluded.salt,hash=excluded.hash').run(name, role, salt, hash);
    db.prepare('DELETE FROM sessions WHERE name=?').run(name);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return password;
}

export function accountService(filename) {
  let connection, closed = false;
  const attempts = new Map();
  const tokenFrom = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1) || '';
  const cookie = (req, value, seconds) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${req.socket.encrypted || process.env.TWIN_SECURE_COOKIE === '1' ? '; Secure' : ''}`;
  async function database() {
    if (closed) throw new Error('账号服务已关闭');
    connection ??= openAccounts(filename).catch(error => { connection = undefined; throw error; });
    const db = await connection;
    if (closed) throw new Error('账号服务已关闭');
    return db;
  }
  async function current(req) {
    const token = tokenFrom(req);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    return (await database()).prepare('SELECT a.name,a.role FROM accounts a JOIN sessions s ON a.name=s.name WHERE s.digest=? AND s.expires>?').get(digest(token), Date.now());
  }
  async function login(req, res, input) {
    const name = input.name, password = input.password;
    if (typeof name !== 'string' || name.length > 64 || typeof password !== 'string' || password.length > 256) deny(400, '账号或密码格式有误');
    const ip = req.socket.remoteAddress, now = Date.now();
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
    const entry = attempts.get(ip) ?? { count: 0, until: now + 60000 };
    if (entry.count >= 10) deny(429, '尝试过于频繁，请稍后登录');
    entry.count++; attempts.set(ip, entry);
    const db = await database();
    const user = db.prepare('SELECT * FROM accounts WHERE name=?').get(name);
    const guess = await scrypt(password, user?.salt ?? 'campus-unknown-user', 64);
    if (!timingSafeEqual(guess, user ? Buffer.from(user.hash, 'hex') : Buffer.alloc(64)) || !user) deny(401, '账号或密码有误');
    const token = randomBytes(32).toString('base64url');
    // Recheck the credential in the write itself if an administrator rotated it during scrypt.
    const result = db.prepare('INSERT INTO sessions SELECT ?,name,? FROM accounts WHERE name=? AND hash=?').run(digest(token), now + sessionSeconds * 1000, name, user.hash);
    if (!result.changes) deny(401, '账号已更新，请重新登录');
    db.prepare('DELETE FROM sessions WHERE expires<=? OR digest=?').run(now, digest(tokenFrom(req)));
    attempts.delete(ip);
    res.setHeader('Set-Cookie', cookie(req, token, sessionSeconds));
    return { name, role: user.role };
  }
  async function logout(req, res) {
    (await database()).prepare('DELETE FROM sessions WHERE digest=?').run(digest(tokenFrom(req)));
    res.setHeader('Set-Cookie', cookie(req, '', 0));
  }
  async function dutyStaff() {
    return (await database()).prepare("SELECT name FROM accounts WHERE role IN ('operator','admin') ORDER BY name")
      .all().map(row => row.name);
  }
  let closing;
  function close() {
    if (closing) return closing;
    closed = true;
    attempts.clear();
    closing = Promise.resolve(connection).then(db => { db?.close(); connection = undefined; });
    return closing;
  }
  return { current, login, logout, dutyStaff, initialize: database, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let db;
  try {
    const [action, name, role] = process.argv.slice(2);
    db = await openAccounts(orderFile() + '.accounts.sqlite');
    const password = await manageAccount(db, action, name, role);
    console.log(password ? `账号 ${name}（${role}）的密码：${password}` : '账号已停用，会话已撤销');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { db?.close(); }
}
