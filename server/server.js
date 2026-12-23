'use strict';

// Messenger backend. No dependencies; all state lives in one JSON file.
//
// Replication: run two (or more) instances with PEERS pointing at each other and the
// same SYNC_KEY. Each server pulls the others' changes and merges them, so clients
// can use whichever server is up. Merging is idempotent, so a server that was down
// simply catches up when it comes back.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');

const PORT = Number(process.env.PORT) || 8080;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PEERS = (process.env.PEERS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const SYNC_KEY = process.env.SYNC_KEY || '';
const SYNC_INTERVAL_MS = Number(process.env.SYNC_INTERVAL_MS) || 3000;
// Website for users, on its own port (0 = off). PORT stays for the watch app.
const WEB_PORT = Number(process.env.WEB_PORT) || 0;
const PUBLIC_DIR = path.join(__dirname, 'public');

const USERNAME_RE = /^[\p{L}\p{N}_.-]{2,24}$/u;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MIN_PASSWORD = 8;
const MAX_TEXT = 2000;
const MAX_BODY = 64 * 1024;
const HISTORY_LIMIT = 500;
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 60 * 1000;

// The key also signs sign-in tokens, so a short one is refused even without peers.
if ((PEERS.length || SYNC_KEY) && SYNC_KEY.length < 16) {
  console.error('SYNC_KEY must be 16+ characters and identical on all servers (leave it empty for a single server)');
  process.exit(1);
}
if (SYNC_KEY.includes('replace-with')) {
  console.error('SYNC_KEY is still the example value from .env.example; set your own secret');
  process.exit(1);
}

// ---------- storage ----------

function emptyDb() {
  // seq: local change counter. Every stored entity carries the seq of its last local change,
  // which is what peers use to ask "what changed since N".
  return { meta: {}, seq: 0, users: {}, revoked: {}, dialogs: {}, peers: {} };
}

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) return emptyDb();
  const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  return { ...emptyDb(), ...parsed };
}

const db = loadDb();
// No prototype, so a name like "constructor" isn't found before anyone registers it.
db.users = Object.assign(Object.create(null), db.users);
db.meta.serverId = process.env.SERVER_ID || db.meta.serverId || crypto.randomBytes(4).toString('hex');
db.meta.secret = db.meta.secret || crypto.randomBytes(32).toString('hex');
const SERVER_ID = db.meta.serverId;
// Shared key => a token issued by one server is accepted by the others.
const TOKEN_SECRET = SYNC_KEY || db.meta.secret;
const msgIds = new Map(Object.values(db.dialogs).map((d) => [d.id, new Set(d.messages.map((m) => m.id))]));

// Written synchronously before responding, so anything acknowledged survives a crash.
// shortcut: whole-file rewrite on every change; move to SQLite above ~20k messages.
function save() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}

const nextSeq = () => ++db.seq;

// ---------- helpers ----------

const key = (name) => name.toLowerCase();
const publicMsg = ({ id, from, text, ts }) => ({ id, from, text, ts });

const scrypt = promisify(crypto.scrypt);

// Async so a burst of sign-ins doesn't block every other request.
async function hashPassword(password, salt) {
  return (await scrypt(password, salt, 64)).toString('hex');
}

// Sign-in attempts per username since the last success: { count, until }.
const failedLogins = new Map();

// Counted before the slow password check, so parallel guesses can't slip past the limit.
function countAttempt(k) {
  const f = failedLogins.get(k) || { count: 0, until: 0 };
  if (f.until > Date.now()) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
  if (f.until) f.count = 0;
  f.count += 1;
  f.until = f.count >= MAX_FAILED_LOGINS ? Date.now() + LOCKOUT_MS : 0;
  failedLogins.set(k, f);
}

function signToken(user) {
  const payload = Buffer.from(
    JSON.stringify({
      u: key(user.username),
      c: user.createdAt,
      t: Date.now(),
      n: crypto.randomBytes(9).toString('base64url'),
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

const tokenId = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 32);

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reject(new HttpError(400, 'Invalid JSON'));
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(new HttpError(400, 'Expected a JSON object'));
      resolve(body);
    });
    req.on('error', reject);
  });
}

// ---------- data operations (shared by the API and replication; all idempotent) ----------

function dialogIdFor(a, b) {
  return crypto.createHash('sha256').update([a, b].sort().join('\n')).digest('hex').slice(0, 16);
}

// Deterministic winner if the same name was registered on two servers while they were apart.
const userWins = (a, b) => a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.hash < b.hash);

function putUser(u) {
  if (!u || typeof u.username !== 'string' || typeof u.salt !== 'string' || typeof u.hash !== 'string') return;
  if (typeof u.createdAt !== 'number') return;
  const k = key(u.username);
  const cur = db.users[k];
  if (cur && !userWins(u, cur)) return;
  db.users[k] = { username: u.username, salt: u.salt, hash: u.hash, createdAt: u.createdAt, _seq: nextSeq() };
}

// Revocations only matter while the token could still be valid, so they expire with it.
function putRevoked(id, at) {
  at = Number(at) || Date.now();
  if (typeof id !== 'string' || db.revoked[id] || at < Date.now() - TOKEN_TTL_MS) return;
  db.revoked[id] = { at, _seq: nextSeq() };
}

function pruneRevoked() {
  const cutoff = Date.now() - TOKEN_TTL_MS;
  for (const [id, r] of Object.entries(db.revoked)) if (r.at < cutoff) delete db.revoked[id];
}

function putDialog(members, createdAt, lastRead = {}) {
  if (!Array.isArray(members) || members.length !== 2 || !members.every((m) => typeof m === 'string')) return null;
  createdAt = Number(createdAt) || Date.now();
  const id = dialogIdFor(members[0], members[1]);
  let d = db.dialogs[id];
  let changed = false;
  if (!d) {
    d = { id, members: [...members].sort(), createdAt, updatedAt: createdAt, lastRead: {}, messages: [] };
    db.dialogs[id] = d;
    msgIds.set(id, new Set());
    changed = true;
  } else if (createdAt < d.createdAt) {
    d.createdAt = createdAt;
    changed = true;
  }
  for (const [u, ts] of Object.entries(lastRead || {})) {
    if (d.members.includes(u) && typeof ts === 'number' && ts > (d.lastRead[u] || 0)) {
      d.lastRead[u] = ts;
      changed = true;
    }
  }
  if (changed) d._seq = nextSeq();
  return d;
}

/** Adds a message unless its id is already known; returns the stored message. */
function putMessage(d, m) {
  if (!m || typeof m.id !== 'string' || !ID_RE.test(m.id)) return null;
  if (typeof m.from !== 'string' || typeof m.text !== 'string' || typeof m.ts !== 'number') return null;
  if (!d.members.includes(key(m.from))) return null;
  const ids = msgIds.get(d.id);
  if (ids.has(m.id)) {
    // The client sends each message to every server, and each stamps its own time.
    // Keep the earliest so all servers end up with the same timestamp.
    const cur = d.messages.find((x) => x.id === m.id);
    if (m.ts < cur.ts) {
      cur.ts = m.ts;
      cur.seq = nextSeq();
    }
    return cur;
  }
  const msg = { id: m.id, from: m.from, text: m.text, ts: m.ts, seq: nextSeq() };
  d.messages.push(msg);
  ids.add(msg.id);
  if (msg.ts > d.updatedAt) d.updatedAt = msg.ts;
  return msg;
}

// ---------- replication ----------

function changesSince(since) {
  const strip = ({ _seq, ...rest }) => rest;
  return {
    serverId: SERVER_ID,
    seq: db.seq,
    users: Object.values(db.users).filter((u) => u._seq > since).map(strip),
    revoked: Object.entries(db.revoked)
      .filter(([, r]) => r._seq > since)
      .map(([id, r]) => ({ id, at: r.at })),
    dialogs: Object.values(db.dialogs).flatMap((d) => {
      const messages = d.messages.filter((m) => m.seq > since).map(publicMsg);
      return d._seq > since || messages.length
        ? [{ members: d.members, createdAt: d.createdAt, lastRead: d.lastRead, messages }]
        : [];
    }),
  };
}

function applyChanges(ch) {
  const before = db.seq;
  for (const u of ch.users || []) putUser(u);
  for (const r of ch.revoked || []) putRevoked(r.id, r.at);
  for (const x of ch.dialogs || []) {
    const d = putDialog(x.members, x.createdAt, x.lastRead);
    if (d) for (const m of x.messages || []) putMessage(d, m);
  }
  if (db.seq !== before) save();
}

const peerState = new Map(PEERS.map((p) => [p, { up: null, busy: false, again: false, lastOk: 0 }]));

async function syncPeer(peer) {
  const st = peerState.get(peer);
  if (st.busy) {
    st.again = true;
    return;
  }
  st.busy = true;
  try {
    do {
      st.again = false;
      const cursor = db.peers[peer] || { serverId: null, since: 0 };
      const res = await fetch(`${peer}/internal/changes?since=${cursor.since}`, {
        headers: { 'X-Sync-Key': SYNC_KEY },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const ch = await res.json();
      if (ch.serverId === SERVER_ID) throw new Error('peer has the same SERVER_ID as this server');
      // Peer was wiped or replaced: read its whole history again.
      if (cursor.serverId && (cursor.serverId !== ch.serverId || ch.seq < cursor.since)) {
        db.peers[peer] = { serverId: ch.serverId, since: 0 };
        st.again = true;
        continue;
      }
      applyChanges(ch);
      if (cursor.serverId !== ch.serverId || cursor.since !== ch.seq) {
        db.peers[peer] = { serverId: ch.serverId, since: ch.seq };
        save();
      }
      if (st.up !== true) console.log(`peer ${peer} is up (server ${ch.serverId})`);
      st.up = true;
      st.lastOk = Date.now();
    } while (st.again);
  } catch (err) {
    if (st.up !== false) console.warn(`peer ${peer} unreachable: ${err.message}`);
    st.up = false;
  } finally {
    st.busy = false;
  }
}

const syncAll = () => PEERS.forEach((p) => syncPeer(p));

// After a local write, ask peers to pull right away instead of waiting for their timer.
let pokeTimer = null;
function pokePeers() {
  if (!PEERS.length || pokeTimer) return;
  pokeTimer = setTimeout(() => {
    pokeTimer = null;
    for (const p of PEERS) {
      fetch(`${p}/internal/poke`, {
        method: 'POST',
        headers: { 'X-Sync-Key': SYNC_KEY },
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => r.arrayBuffer())
        .catch(() => {});
    }
  }, 50);
}

function changed() {
  save();
  pokePeers();
}

function checkSyncKey(req) {
  const hash = (s) => crypto.createHash('sha256').update(s).digest();
  const given = hash(String(req.headers['x-sync-key'] || ''));
  if (!SYNC_KEY || !crypto.timingSafeEqual(given, hash(SYNC_KEY))) throw new HttpError(403, 'Forbidden');
}

// ---------- API ----------

function auth(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  const t = m && verifyToken(m[1]);
  if (!t || db.revoked[tokenId(m[1])]) throw new HttpError(401, 'Not signed in');
  if (!(Date.now() - t.t < TOKEN_TTL_MS)) throw new HttpError(401, 'Session expired');
  const user = db.users[t.u];
  // With peers, the account may exist elsewhere and not have arrived yet: 503 makes the client fail over.
  if (!user) throw PEERS.length ? new HttpError(503, 'Account not synced to this server yet') : new HttpError(401, 'Not signed in');
  if (user.createdAt !== t.c) throw new HttpError(401, 'Not signed in');
  return { token: m[1], user };
}

function dialogFor(me, id) {
  const d = db.dialogs[id];
  if (!d || !d.members.includes(me)) throw new HttpError(404, 'Dialog not found');
  return d;
}

function summary(d, me) {
  const peerKey = d.members.find((m) => m !== me) || me;
  const last = d.messages.reduce((a, m) => (!a || m.ts > a.ts || (m.ts === a.ts && m.id > a.id) ? m : a), null);
  const lastRead = d.lastRead[me] || 0;
  const unread = d.messages.filter((m) => m.ts > lastRead && key(m.from) !== me).length;
  return {
    id: d.id,
    peer: db.users[peerKey] ? db.users[peerKey].username : peerKey,
    last: last && publicMsg(last),
    unread,
    updatedAt: d.updatedAt,
  };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;

  if (method === 'GET' && (p === '/' || p === '/health')) {
    const peers = PEERS.map((u) => ({ up: peerState.get(u).up, lastSync: peerState.get(u).lastOk || null }));
    return send(res, 200, { ok: true, serverId: SERVER_ID, peers });
  }

  if (p.startsWith('/internal/')) {
    checkSyncKey(req);
    if (method === 'GET' && p === '/internal/changes') {
      return send(res, 200, changesSince(Number(url.searchParams.get('since')) || 0));
    }
    if (method === 'POST' && p === '/internal/poke') {
      syncAll();
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'Not found');
  }

  // Sign in. A free name is registered only with create: true, so a typo doesn't silently make a new account.
  if (method === 'POST' && p === '/api/auth') {
    const { username, password, create } = await readBody(req);
    if (typeof username !== 'string' || !USERNAME_RE.test(username.trim())) {
      throw new HttpError(400, 'Use 2 to 24 letters or digits for the name. Dots, dashes and underscores are fine.');
    }
    if (typeof password !== 'string' || !password) throw new HttpError(400, 'Enter a password');
    const name = username.trim();
    const k = key(name);
    let user = db.users[k];
    let created = false;
    if (user) {
      countAttempt(k);
      const actual = Buffer.from(await hashPassword(password, user.salt), 'hex');
      if (!crypto.timingSafeEqual(actual, Buffer.from(user.hash, 'hex'))) {
        throw new HttpError(401, 'Wrong password');
      }
      failedLogins.delete(k);
    } else {
      if (create !== true) throw new HttpError(404, 'No account with this name');
      if (password.length < MIN_PASSWORD) {
        throw new HttpError(400, `Use a password of at least ${MIN_PASSWORD} characters.`);
      }
      if (k in {}) throw new HttpError(400, 'This name is reserved. Pick another one.');
      // Chats are stored by name: the same name given out on both servers would mix two people's chats.
      if ([...peerState.values()].some((s) => !s.up)) {
        throw new HttpError(409, 'New accounts need both servers online. Try again later.');
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      // Another sign-up (or replication) may have taken the name while we were hashing.
      if (db.users[k]) throw new HttpError(409, 'Name was just taken, try again');
      putUser({ username: name, salt, hash, createdAt: Date.now() });
      user = db.users[k];
      created = true;
      changed();
    }
    return send(res, created ? 201 : 200, { token: signToken(user), username: user.username, created });
  }

  if (!p.startsWith('/api/')) throw new HttpError(404, 'Not found');

  const { token, user } = auth(req);
  const me = key(user.username);

  if (method === 'POST' && p === '/api/logout') {
    pruneRevoked();
    putRevoked(tokenId(token), Date.now());
    changed();
    return send(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/users') {
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const users = Object.values(db.users)
      .filter((u) => key(u.username) !== me && key(u.username).includes(q))
      .sort((a, b) => a.username.localeCompare(b.username))
      .slice(0, 50)
      .map((u) => ({ username: u.username }));
    return send(res, 200, { users });
  }

  if (method === 'GET' && p === '/api/dialogs') {
    const dialogs = Object.values(db.dialogs)
      .filter((d) => d.members.includes(me))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((d) => summary(d, me));
    return send(res, 200, { dialogs });
  }

  // Open (or create) the 1:1 dialog with a peer.
  if (method === 'POST' && p === '/api/dialogs') {
    const { peer } = await readBody(req);
    const peerUser = typeof peer === 'string' && db.users[key(peer.trim())];
    if (!peerUser) throw new HttpError(404, 'User not found');
    const peerKey = key(peerUser.username);
    if (peerKey === me) throw new HttpError(400, 'Cannot chat with yourself');
    const before = db.seq;
    const d = putDialog([me, peerKey], Date.now());
    if (db.seq !== before) changed();
    return send(res, 200, summary(d, me));
  }

  const m = /^\/api\/dialogs\/([a-f0-9]+)\/messages$/.exec(p);
  if (m) {
    const d = dialogFor(me, m[1]);

    // Messages after the client's cursor ("<serverId>.<seq>"). A cursor from another
    // server (after a failover) is meaningless here, so the client gets recent history again.
    if (method === 'GET') {
      const cursor = url.searchParams.get('cursor') || '';
      const dot = cursor.lastIndexOf('.');
      const after = dot > 0 && cursor.slice(0, dot) === SERVER_ID ? Number(cursor.slice(dot + 1)) || 0 : 0;
      let messages = d.messages.filter((x) => x.seq > after);
      if (after === 0) messages = messages.slice(-HISTORY_LIMIT);
      const newest = d.messages.reduce((a, x) => Math.max(a, x.ts), 0);
      if (newest > (d.lastRead[me] || 0)) {
        putDialog(d.members, d.createdAt, { [me]: newest });
        changed();
      }
      return send(res, 200, { messages: messages.map(publicMsg), cursor: `${SERVER_ID}.${db.seq}` });
    }

    // The client may supply the id, which makes retries (e.g. on another server) safe.
    if (method === 'POST') {
      const { id, text } = await readBody(req);
      const clean = typeof text === 'string' ? text.trim() : '';
      if (!clean) throw new HttpError(400, 'Empty message');
      if (clean.length > MAX_TEXT) throw new HttpError(400, 'Message too long');
      if (id !== undefined && (typeof id !== 'string' || !ID_RE.test(id))) throw new HttpError(400, 'Bad message id');
      const msg = putMessage(d, {
        id: id || crypto.randomBytes(12).toString('hex'),
        from: user.username,
        text: clean,
        ts: Date.now(),
      });
      putDialog(d.members, d.createdAt, { [me]: msg.ts });
      changed();
      return send(res, 201, publicMsg(msg));
    }
  }

  throw new HttpError(404, 'Not found');
}

function onApiRequest(req, res) {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server error' : err.message });
  });
}

const server = http.createServer(onApiRequest);

// ---------- website ----------

const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
const WEB_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function serveStatic(req, res) {
  let file = null;
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    file = path.resolve(PUBLIC_DIR, p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
  } catch {}
  const type = file && STATIC_TYPES[path.extname(file)];
  if (!type || !file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404, { ...WEB_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  res.writeHead(200, { ...WEB_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

// Same-origin API for the page; /internal/* (replication) is never reachable here.
const web = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) return onApiRequest(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, WEB_HEADERS);
    return res.end();
  }
  serveStatic(req, res);
});

pruneRevoked();
save();
server.listen(PORT, () => {
  console.log(`Messenger server ${SERVER_ID} on :${PORT}, data in ${DB_FILE}`);
  if (PEERS.length) {
    console.log(`Replicating with ${PEERS.join(', ')}`);
    syncAll();
    setInterval(syncAll, SYNC_INTERVAL_MS);
  }
});
if (WEB_PORT) web.listen(WEB_PORT, () => console.log(`Website on :${WEB_PORT}`));

function shutdown() {
  web.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
