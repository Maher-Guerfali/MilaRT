// Room passwords.
//
// A room without `lock` is open, exactly as before. A room with one can only
// be reached with a signed, HttpOnly cookie, handed out by a correct password.
// The signing key is stored per room and replaced whenever the password
// changes, so changing it signs everyone else out.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { Room } from './models.js';

const scrypt = promisify(crypto.scrypt);
const DAY = 24 * 60 * 60 * 1000;
const COOKIE_MS = 30 * DAY;

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;

export function isUsablePassword(p) {
  return typeof p === 'string' && p.length >= MIN_PASSWORD && p.length <= MAX_PASSWORD;
}

export async function makeLock(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  return { salt, hash, key: crypto.randomBytes(32).toString('hex') };
}

export async function passwordMatches(lock, password) {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
  const given = await scrypt(password, lock.salt, 64);
  return crypto.timingSafeEqual(given, Buffer.from(lock.hash, 'hex'));
}

// `lock` is `select: false` in the schema so it can't end up in a response by
// accident; it has to be asked for here.
export async function getLock(roomId) {
  const room = await Room.findById(roomId).select('+lock').lean();
  return room?.lock?.hash ? room.lock : null;
}

const cookieName = (roomId) => `mb_room_${roomId}`;

function sign(lock, roomId, expires) {
  return crypto.createHmac('sha256', lock.key).update(`${roomId}.${expires}`).digest('hex');
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function cookieOpens(cookieHeader, roomId, lock) {
  const m = /^(\d{1,16})\.([0-9a-f]{64})$/.exec(readCookie(cookieHeader, cookieName(roomId)) || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  return crypto.timingSafeEqual(Buffer.from(m[2], 'hex'), Buffer.from(sign(lock, roomId, m[1]), 'hex'));
}

/** True when the room is open, or the caller already gave its password. */
export async function mayEnter(cookieHeader, roomId) {
  const lock = await getLock(roomId);
  return !lock || cookieOpens(cookieHeader, roomId, lock);
}

export function grantCookie(req, res, roomId, lock) {
  const expires = Date.now() + COOKIE_MS;
  res.cookie(cookieName(roomId), `${expires}.${sign(lock, roomId, expires)}`, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: COOKIE_MS,
    path: '/',
  });
}

export function clearCookie(req, res, roomId) {
  res.clearCookie(cookieName(roomId), { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });
}

// ── Guess limiting ─────────────────────────────────────────────────────
// Counted before the password is checked, so parallel guesses can't slip by.
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_VISITOR = 10;
const MAX_PER_ROOM = 200;
const attempts = new Map(); // key -> { count, resetAt }

function bump(key, max) {
  const now = Date.now();
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (v.resetAt < now) attempts.delete(k);
  }
  let a = attempts.get(key);
  if (!a || a.resetAt < now) { a = { count: 0, resetAt: now + WINDOW_MS }; attempts.set(key, a); }
  a.count += 1;
  return a.count <= max;
}

export function mayGuess(req, roomId) {
  // Visitor first: someone already blocked must not use up the room's allowance.
  return bump(`${roomId}|${req.ip}`, MAX_PER_VISITOR) && bump(`${roomId}`, MAX_PER_ROOM);
}

export function forgetGuesses(req, roomId) {
  attempts.delete(`${roomId}|${req.ip}`);
}
