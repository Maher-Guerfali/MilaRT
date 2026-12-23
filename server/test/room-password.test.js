import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { useMemoryDb } from './memory-db.js';
import { makeRoutes } from '../src/routes.js';

const stores = useMemoryDb();
let server, base;

before(async () => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api', makeRoutes({ uploadDir: path.join(os.tmpdir(), 'mboard-test-uploads') }));
  server = http.createServer(app).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

let ip = 1;
/** A browser: keeps its cookies and has its own IP. */
function visitor() {
  const jar = new Map();
  const from = `10.0.0.${ip++}`;
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        'Content-Type': 'application/json', 'X-Forwarded-For': from,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(';')[0].split('=');
      if (v) jar.set(k, v); else jar.delete(k);
    }
    return { status: res.status, body: await res.json(), cookies: res.headers.getSetCookie() };
  };
}

const PW = 'correct horse';
const note = { id: 'n1', type: 'sticky', data: { text: 'secret note' } };

async function makeRoom(name, password) {
  const owner = visitor();
  const { body } = await owner('POST', '/rooms', { name });
  await owner('PUT', `/boards/${body.rootBoardId}`, { items: [note] });
  if (password) {
    const r = await owner('PUT', `/rooms/${body.code}/password`, { password });
    assert.equal(r.status, 200);
  }
  return { owner, code: body.code, board: body.rootBoardId };
}

/** Every way to read or change a room without entering it. */
const doors = (code, board) => [
  ['GET', `/rooms/${code}`], ['GET', `/rooms/${code.toUpperCase()}`],
  ['GET', `/rooms/${code}/storage`], ['PUT', `/rooms/${code}/storage`, { storage: [] }],
  ['GET', `/rooms/${code}/export`],
  ['POST', `/rooms/${code}/import`, { version: 2, type: 'milart-room', room: {}, boards: [] }],
  ['PUT', `/rooms/${code}/password`, { password: 'taking it over' }],
  ['DELETE', `/rooms/${code}`],
  ['POST', '/boards', { roomCode: code, parentBoardId: board, name: 'x' }],
  ['GET', `/boards/${board}`], ['PUT', `/boards/${board}`, { items: [] }],
  ['POST', `/boards/${board}/items`, { id: 'n2', type: 'sticky' }],
  ['PATCH', `/boards/${board}/items/n1`, { x: 5 }], ['DELETE', `/boards/${board}/items/n1`],
  ['POST', `/boards/${board}/strokes`, { strokes: [{ points: [1, 2, 3] }] }],
  ['DELETE', `/boards/${board}/strokes`],
];

test('the list above covers every room and board route', () => {
  const r = makeRoutes({ uploadDir: path.join(os.tmpdir(), 'mboard-test-uploads') });
  const routes = r.stack.filter((l) => l.route).flatMap((l) =>
    Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
  const known = new Set(doors('CODE', 'ID').map(([m, u]) => `${m} ${u}`
    .replace('/rooms/CODE', '/rooms/:code').replace('/boards/ID', '/boards/:id').replace('/items/n1', '/items/:itemId')));
  const missing = routes.filter((x) => /\/(rooms|boards)/.test(x) && x !== 'POST /rooms' && !known.has(x));
  assert.deepEqual(missing, []);
});

test('open rooms work as before', async () => {
  const { code, board } = await makeRoom('open room');
  const v = visitor();
  assert.equal((await v('GET', `/rooms/${code}`)).body.locked, false);
  assert.equal((await v('GET', `/boards/${board}`)).body.items[0].data.text, 'secret note');
  const sub = await v('POST', '/boards', { roomCode: code, parentBoardId: board, name: 'sub' });
  assert.equal(sub.status, 200);
  assert.equal((await v('GET', `/boards/${sub.body._id}`)).body.breadcrumbs.length, 2);
  assert.equal((await v('GET', `/rooms/${code}/export`)).body.boards.length, 2);
});

test('a protected room refuses every route, and nothing changes', async () => {
  const { owner, code, board } = await makeRoom('closed room', PW);
  const stranger = visitor();
  const beforeState = JSON.stringify([stores.Room, stores.Board]);
  for (const [m, u, b] of doors(code, board)) {
    const r = await stranger(m, u, b);
    assert.equal(r.status, 401, `${m} ${u}`);
    assert.deepEqual(r.body, { error: 'password_required' });
  }
  assert.equal(JSON.stringify([stores.Room, stores.Board]), beforeState);
  assert.equal((await owner('GET', `/boards/${board}`)).status, 200);
});

test('the right password opens it, a wrong one does not', async () => {
  const { code, board } = await makeRoom('door', PW);
  const v = visitor();
  for (const password of ['wrong password', '', undefined, null, { $ne: null }, ['a']]) {
    assert.equal((await v('POST', '/unlock', { code, password })).status, 403);
  }
  const ok = await v('POST', '/unlock', { code: code.toUpperCase(), password: PW });
  assert.equal(ok.status, 200);
  assert.match(ok.cookies[0], /HttpOnly/);
  assert.match(ok.cookies[0], /SameSite=Strict/);
  assert.equal((await v('GET', `/boards/${board}`)).status, 200);
  assert.equal((await v('PUT', `/rooms/${code}/storage`, { storage: [note] })).status, 200);
  assert.equal((await visitor()('GET', `/rooms/${code}`)).status, 401, 'saving the room keeps its lock');
});

test('one room’s password does not open another', async () => {
  const a = await makeRoom('room a', PW);
  const b = await makeRoom('room b', PW);
  assert.equal((await a.owner('GET', `/rooms/${b.code}`)).status, 401);
  assert.equal((await a.owner('POST', '/boards', { roomCode: b.code, parentBoardId: b.board })).status, 401);
});

test('forged and expired cookies are refused', async () => {
  const { code } = await makeRoom('forge', PW);
  const id = stores.Room.find((r) => r.code === code)._id;
  for (const v of [`${Date.now() + 1e6}.${'0'.repeat(64)}`, `1.${'0'.repeat(64)}`, 'x', '']) {
    const r = await fetch(`${base}/rooms/${code}`, { headers: { Cookie: `mb_room_${id}=${v}` } });
    assert.equal(r.status, 401);
  }
});

test('changing needs the current password and signs others out', async () => {
  const { owner, code } = await makeRoom('change', PW);
  const friend = visitor();
  await friend('POST', '/unlock', { code, password: PW });
  assert.equal((await friend('PUT', `/rooms/${code}/password`, { password: 'new password' })).status, 403);
  assert.equal((await friend('PUT', `/rooms/${code}/password`, { password: null })).status, 403);
  assert.equal((await owner('PUT', `/rooms/${code}/password`, { password: 'short', currentPassword: PW })).status, 400);
  assert.equal((await owner('PUT', `/rooms/${code}/password`, { password: 'new password', currentPassword: PW })).status, 200);
  assert.equal((await owner('GET', `/rooms/${code}`)).status, 200);
  assert.equal((await friend('GET', `/rooms/${code}`)).status, 401);
  assert.equal((await friend('POST', '/unlock', { code, password: PW })).status, 403);
  assert.equal((await owner('PUT', `/rooms/${code}/password`, { password: null, currentPassword: 'new password' })).body.locked, false);
  assert.equal((await friend('GET', `/rooms/${code}`)).status, 200);
});

test('guessing is limited, also in parallel, without blocking others', async () => {
  const { code } = await makeRoom('guess', PW);
  const v = visitor();
  const tries = await Promise.all(Array.from({ length: 15 }, () => v('POST', '/unlock', { code, password: 'nope nope' })));
  assert.equal(tries.filter((r) => r.status === 403).length, 10);
  assert.equal((await v('POST', '/unlock', { code, password: PW })).status, 429);
  assert.equal((await visitor()('POST', '/unlock', { code, password: PW })).status, 200);
});

test('passwords are stored hashed and never sent back', async () => {
  const { owner, code } = await makeRoom('stored', PW);
  assert.ok(!JSON.stringify(stores.Room).includes(PW));
  const { hash, key, salt } = stores.Room.find((r) => r.code === code).lock;
  for (const u of [`/rooms/${code}`, `/rooms/${code}/export`, `/rooms/${code}/storage`]) {
    const text = JSON.stringify((await owner('GET', u)).body);
    for (const s of [hash, key, salt]) assert.ok(!text.includes(s), u);
  }
});

test('odd ids get a 404 instead of an error', async () => {
  const v = visitor();
  assert.equal((await v('GET', '/boards/nonsense')).status, 404);
  assert.equal((await v('GET', '/rooms/no-such-room')).status, 404);
  assert.equal((await v('POST', '/unlock', { code: { $ne: null }, password: 'x' })).status, 404);
});
