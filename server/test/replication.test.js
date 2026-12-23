'use strict';

// Starts two replicated servers on free ports with temporary data dirs and checks the merge rules.
// Run: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const SERVER = path.join(__dirname, '..', 'server.js');
const SYNC_KEY = 'test-sync-key-0123456789';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-test-'));
const nodes = {};

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function start(name, env = {}) {
  const n = nodes[name];
  n.proc = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(n.port),
      WEB_PORT: n.webPort ? String(n.webPort) : '',
      DATA_DIR: path.join(tmp, name),
      PEERS: nodes[name === 'a' ? 'b' : 'a'].url,
      SYNC_KEY,
      SYNC_INTERVAL_MS: '300',
      ...env,
    },
    stdio: 'ignore',
  });
  await waitFor(() => fetch(n.url + '/health').then((r) => r.ok));
}

function stopProc(proc) {
  return new Promise((resolve) => {
    proc.once('exit', resolve);
    proc.kill();
  });
}

const stop = (name) => stopProc(nodes[name].proc);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(name, method, p, body, token) {
  const r = await fetch(nodes[name].url + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}

const seqOf = (name) => JSON.parse(fs.readFileSync(path.join(tmp, name, 'db.json'), 'utf8')).seq;
const messagesOn = async (name, dialogId, token) =>
  (await api(name, 'GET', `/api/dialogs/${dialogId}/messages`, undefined, token)).body.messages;

let alice, bob, dialogId;

before(async () => {
  for (const name of ['a', 'b']) {
    const port = await freePort();
    nodes[name] = { port, url: `http://127.0.0.1:${port}` };
  }
  nodes.a.webPort = await freePort();
  nodes.a.webUrl = `http://127.0.0.1:${nodes.a.webPort}`;
  await start('a');
  await start('b');
  // Sign-ups are refused until the servers see each other.
  for (const n of Object.values(nodes)) {
    await waitFor(async () => (await (await fetch(n.url + '/health')).json()).peers.every((p) => p.up));
  }
  alice = (await api('a', 'POST', '/api/auth', { username: 'alice', password: 'alice-pass', create: true })).body.token;
  bob = (await api('a', 'POST', '/api/auth', { username: 'bob', password: 'bob-pass1', create: true })).body.token;
  dialogId = (await api('a', 'POST', '/api/dialogs', { peer: 'bob' }, alice)).body.id;
});

after(async () => {
  for (const n of Object.values(nodes)) if (n.proc && n.proc.exitCode === null) await stopProc(n.proc);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('account, token and dialog from A reach B', async () => {
  await waitFor(async () => {
    const r = await api('b', 'GET', '/api/dialogs', undefined, alice);
    return r.status === 200 && r.body.dialogs.some((d) => d.id === dialogId);
  });
});

test('same message id sent to both servers is stored once with the earlier time', async () => {
  const msg = { id: 'dual-write-0001', text: 'hello' };
  const [ra, rb] = await Promise.all([
    api('a', 'POST', `/api/dialogs/${dialogId}/messages`, msg, alice),
    api('b', 'POST', `/api/dialogs/${dialogId}/messages`, msg, alice),
  ]);
  assert.equal(ra.status, 201);
  assert.equal(rb.status, 201);
  const earliest = Math.min(ra.body.ts, rb.body.ts);
  for (const name of ['a', 'b']) {
    await waitFor(async () => {
      const copies = (await messagesOn(name, dialogId, bob)).filter((m) => m.id === msg.id);
      return copies.length === 1 && copies[0].ts === earliest;
    });
  }
});

test('a server that was down catches up', async () => {
  await stop('b');
  await api('a', 'POST', `/api/dialogs/${dialogId}/messages`, { id: 'while-b-down-01', text: 'missed?' }, alice);
  await start('b');
  await waitFor(async () => (await messagesOn('b', dialogId, bob)).some((m) => m.id === 'while-b-down-01'));
});

test('servers go quiet after syncing (no change ping-pong)', async () => {
  // A merge that bumps seq on every pass would keep both counters moving forever.
  await waitFor(async () => {
    const seqs = [seqOf('a'), seqOf('b')].join();
    await sleep(1000); // > 3 sync rounds
    return seqs === [seqOf('a'), seqOf('b')].join();
  }, 10000);
});

test('unknown name is not registered without create: true', async () => {
  const r = await api('a', 'POST', '/api/auth', { username: 'alicee', password: 'alice-pass' });
  assert.equal(r.status, 404);
  const again = await api('a', 'POST', '/api/auth', { username: 'alicee', password: 'other-pass' });
  assert.equal(again.status, 404, 'the typo must not have created an account');
});

test('sign-up needs 8+ characters', async () => {
  const r = await api('a', 'POST', '/api/auth', { username: 'shorty', password: '1234', create: true });
  assert.equal(r.status, 400);
});

test('5 wrong passwords lock the name for a minute', async () => {
  for (let i = 0; i < 5; i++) {
    assert.equal((await api('a', 'POST', '/api/auth', { username: 'bob', password: `wrong-${i}` })).status, 401);
  }
  assert.equal((await api('a', 'POST', '/api/auth', { username: 'bob', password: 'bob-pass1' })).status, 429);
});

test('parallel guesses cannot get past the lock', async () => {
  const guesses = Array.from({ length: 30 }, (_, i) => api('b', 'POST', '/api/auth', { username: 'alice', password: `guess-${i}` }));
  const statuses = (await Promise.all(guesses)).map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 401).length, 5);
  assert.equal(statuses.filter((s) => s === 429).length, 25);
});

test('names built into JavaScript objects are refused cleanly', async () => {
  for (const username of ['constructor', '__proto__']) {
    assert.equal((await api('a', 'POST', '/api/auth', { username, password: 'password-1' })).status, 404);
    assert.equal((await api('a', 'POST', '/api/auth', { username, password: 'password-1', create: true })).status, 400);
    assert.equal((await api('a', 'POST', '/api/dialogs', { peer: username }, alice)).status, 404);
  }
});

test('a malformed address does not take the server down', async () => {
  await new Promise((resolve, reject) => {
    const c = net.connect(nodes.a.webPort, '127.0.0.1', () => c.write('GET // HTTP/1.1\r\nHost: x\r\n\r\n'));
    c.once('data', () => resolve(c.destroy()));
    c.once('error', reject);
    c.once('close', () => reject(new Error('connection dropped')));
  });
  assert.equal((await fetch(nodes.a.url + '/health')).status, 200);
});

test('a short SYNC_KEY is refused even without peers', async () => {
  const p = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(await freePort()), WEB_PORT: '', PEERS: '', SYNC_KEY: '123', DATA_DIR: path.join(tmp, 'short') },
    stdio: 'ignore',
  });
  assert.equal(await new Promise((r) => p.once('exit', r)), 1);
});

test('website port serves the page and the API, never replication or files outside public/', async () => {
  const web = nodes.a.webUrl;
  const page = await fetch(web + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(web + '/app.js')).status, 200);
  const dialogs = await fetch(web + '/api/dialogs', { headers: { Authorization: `Bearer ${alice}` } });
  assert.equal(dialogs.status, 200);
  assert.equal((await fetch(web + '/internal/changes', { headers: { 'X-Sync-Key': SYNC_KEY } })).status, 404);
  assert.equal((await fetch(web + '/..%2fserver.js')).status, 404);
  assert.equal((await fetch(web + '/%2e%2e/package.json')).status, 404);
});

test('non-object JSON body is a 400, not a crash', async () => {
  assert.equal((await api('a', 'POST', '/api/auth', null)).status, 400);
  assert.equal((await api('a', 'POST', `/api/dialogs/${dialogId}/messages`, 5, alice)).status, 400);
});

test('logout on A signs the token out on B', async () => {
  const { token } = (await api('a', 'POST', '/api/auth', { username: 'carol', password: 'carol-pass', create: true })).body;
  await waitFor(async () => (await api('b', 'GET', '/api/dialogs', undefined, token)).status === 200);
  await api('a', 'POST', '/api/logout', undefined, token);
  await waitFor(async () => (await api('b', 'GET', '/api/dialogs', undefined, token)).status === 401);
});

// Last: these stop the servers and edit their files.
test('no sign-ups while the other server is unreachable', async () => {
  await stop('b');
  await waitFor(async () => (await (await fetch(nodes.a.url + '/health')).json()).peers[0].up === false);
  const r = await api('a', 'POST', '/api/auth', { username: 'nobody', password: 'password-1', create: true });
  assert.equal(r.status, 409);
});

test('same name on both servers: the earlier account wins on both', async () => {
  await stop('a');
  const account = (password, createdAt, _seq) => {
    const salt = 'aa';
    return { username: 'dave', salt, hash: crypto.scryptSync(password, salt, 64).toString('hex'), createdAt, _seq };
  };
  for (const [name, password, createdAt] of [['a', 'first-pass', 1000], ['b', 'second-pass', 2000]]) {
    const file = path.join(tmp, name, 'db.json');
    const db = JSON.parse(fs.readFileSync(file, 'utf8'));
    db.users.dave = account(password, createdAt, ++db.seq);
    fs.writeFileSync(file, JSON.stringify(db));
  }
  await start('a');
  await start('b');
  await waitFor(async () => (await api('b', 'POST', '/api/auth', { username: 'dave', password: 'first-pass' })).status === 200);
  assert.equal((await api('a', 'POST', '/api/auth', { username: 'dave', password: 'first-pass' })).status, 200);
  assert.equal((await api('b', 'POST', '/api/auth', { username: 'dave', password: 'second-pass' })).status, 401);
});

test('a deleted account is signed out on a single server', async () => {
  await stop('a');
  await stop('b');
  const file = path.join(tmp, 'a', 'db.json');
  const db = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete db.users.alice;
  fs.writeFileSync(file, JSON.stringify(db));
  await start('a', { PEERS: '' });
  assert.equal((await api('a', 'GET', '/api/dialogs', undefined, alice)).status, 401);
});
