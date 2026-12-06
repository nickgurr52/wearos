'use strict';

// Web client for the messenger. Talks to the same /api as the watch, on this page's own origin.

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'messenger.session';
const CHAT_POLL_MS = 2500;
const LIST_POLL_MS = 5000;

let session = loadSession(); // { token, username }
let dialogs = [];
let dialogsLoaded = false;
let dialogsError = '';
let chat = null; // { id, peer, messages, pending, cursor, loaded, error, nodes }
let users = { query: '', items: [], loading: false, error: '', opening: null };

// ---------- helpers ----------

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

function saveSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'No connection to the server. Check your network and try again.');
  }
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && session && path !== '/api/auth') signOut('Your session has expired. Sign in again.');
  if (!res.ok) throw new ApiError(res.status, data.error || `The server answered with an error (${res.status}).`);
  return data;
}

// Message ids come from the client so a retry can never duplicate a message.
// getRandomValues also works on plain http, where crypto.randomUUID does not.
function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
function formatTime(ts) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString() ? timeFormat.format(d) : dateFormat.format(d);
}

function avatarClass(name) {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) | 0;
  return `av-${(Math.abs(h) % 8) + 1}`;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(Boolean));
  return node;
}

function avatar(name) {
  return el('span', { class: `avatar ${avatarClass(name)}`, 'aria-hidden': 'true', text: name.slice(0, 1).toUpperCase() });
}

function setBusy(button, busy) {
  button.disabled = busy;
  button.classList.toggle('is-loading', busy);
  button.setAttribute('aria-busy', String(busy));
}

/** Repeats fn every ms while the tab is visible; never runs two at once. */
function loop(fn, ms) {
  let timer = null;
  let running = false;
  let stopped = true;
  const tick = async () => {
    clearTimeout(timer);
    stopped = false;
    if (running) return;
    running = true;
    try {
      if (!document.hidden) await fn();
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, ms);
    }
  };
  return {
    now: tick,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

const listLoop = loop(refreshDialogs, LIST_POLL_MS);
const chatLoop = loop(refreshChat, CHAT_POLL_MS);

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !session) return;
  listLoop.now();
  if (chat) chatLoop.now();
});

// ---------- sign in ----------

function showLogin(message = '') {
  $('app').hidden = true;
  $('login').hidden = false;
  showCreate(null);
  loginError(message);
  $(session ? 'password' : 'username').focus();
}

function loginError(message, field) {
  $('login-error').textContent = message;
  for (const id of ['username', 'password']) $(id).removeAttribute('aria-invalid');
  if (field) {
    $(field).setAttribute('aria-invalid', 'true');
    $(field).focus();
  }
}

function showCreate(name) {
  $('create-confirm').hidden = !name;
  $('login-actions').hidden = !!name;
  if (name) {
    $('create-text').textContent = `There is no account named “${name}”. Create it with this password?`;
    $('create-yes').focus();
  }
}

async function signIn(create) {
  const username = $('username').value.trim();
  const password = $('password').value;
  if (!username) return loginError('Enter your name.', 'username');
  if (!password) return loginError('Enter your password.', 'password');
  const button = create ? $('create-yes') : $('signin');
  setBusy(button, true);
  loginError('');
  try {
    const r = await api('POST', '/api/auth', { username, password, create });
    session = { token: r.token, username: r.username };
    saveSession(session);
    $('password').value = '';
    showCreate(null);
    start();
  } catch (e) {
    if (e.status === 404 && !create) {
      showCreate(username);
    } else {
      showCreate(null);
      loginError(e.message, e.status === 401 ? 'password' : e.status === 400 ? 'username' : undefined);
    }
  } finally {
    setBusy(button, false);
  }
}

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  signIn(false);
});
$('create-yes').addEventListener('click', () => signIn(true));
$('create-no').addEventListener('click', () => {
  showCreate(null);
  $('username').focus();
});

function signOut(message = '') {
  session = null;
  saveSession(null);
  listLoop.stop();
  chatLoop.stop();
  dialogs = [];
  dialogsLoaded = false;
  dialogsError = '';
  chat = null;
  history.replaceState(null, '', location.pathname);
  showLogin(message);
}

$('signout').addEventListener('click', () => {
  api('POST', '/api/logout').catch(() => {});
  signOut();
});

// ---------- the app ----------

function start() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('me').textContent = session.username;
  showSearch(false, false);
  renderDialogs();
  route();
  listLoop.now();
}

window.addEventListener('hashchange', route);

function route() {
  if (!session) return;
  const m = /^#\/c\/([a-f0-9]+)$/.exec(location.hash);
  if (m) openChat(m[1]);
  else closeChat();
}

// ---------- chat list ----------

async function refreshDialogs() {
  if (!session) return;
  try {
    const r = await api('GET', '/api/dialogs');
    dialogs = r.dialogs;
    dialogsError = '';
  } catch (e) {
    if (!session) return;
    dialogsError = e.message;
  }
  dialogsLoaded = true;
  if (chat && !chat.peer) {
    const d = dialogs.find((x) => x.id === chat.id);
    if (d) {
      chat.peer = d.peer;
      renderChatHeader();
    }
  }
  renderDialogs();
}

let lastDialogsKey = '';

function renderDialogs() {
  const list = $('dialogs');
  const msg = $('dialogs-msg');
  msg.className = 'region-msg';
  msg.replaceChildren();

  if (!dialogsLoaded) {
    list.replaceChildren(
      ...[1, 2, 3, 4].map(() =>
        el('li', { class: 'skeleton', 'aria-hidden': 'true' },
          el('span', { class: 'skeleton-round' }),
          el('span', { class: 'skeleton-line' }),
          el('span', { class: 'skeleton-line is-short' }),
        ),
      ),
    );
    msg.append(el('span', { class: 'visually-hidden', text: 'Loading your chats' }));
    lastDialogsKey = '';
    return;
  }

  // Rebuild only when something changed, so keyboard focus isn't lost on every poll.
  const key = JSON.stringify([dialogs, chat && chat.id]);
  if (key !== lastDialogsKey) {
    lastDialogsKey = key;
    const focusedId = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    list.replaceChildren(...dialogs.map(dialogItem));
    if (focusedId) list.querySelector(`[data-id="${focusedId}"]`)?.focus();
  }

  if (dialogsError) {
    msg.classList.add('is-error');
    msg.append(
      el('p', { text: `Couldn’t load your chats. ${dialogsError}` }),
      el('button', { type: 'button', class: 'btn', text: 'Try again', onclick: () => listLoop.now() }),
    );
  } else if (!dialogs.length) {
    msg.append(
      el('p', { text: 'No chats yet. Start one with someone who has an account.' }),
      el('button', { type: 'button', class: 'btn', text: 'Start a chat', onclick: () => showSearch(true) }),
    );
  }
}

function dialogItem(d) {
  const last = d.last;
  const preview = !last ? 'No messages yet' : last.from.toLowerCase() === session.username.toLowerCase() ? `You: ${last.text}` : last.text;
  const link = el('a',
    { class: `dialog${d.unread ? ' is-unread' : ''}`, href: `#/c/${d.id}`, 'data-id': d.id },
    avatar(d.peer),
    el('span', { class: 'dialog-name', text: d.peer }),
    last && el('time', { class: 'dialog-time', dateTime: new Date(last.ts).toISOString(), text: formatTime(last.ts) }),
    el('span', { class: 'dialog-preview', text: preview }),
    d.unread
      ? el('span', { class: 'badge' }, String(d.unread > 99 ? '99+' : d.unread), el('span', { class: 'visually-hidden', text: ' unread' }))
      : null,
  );
  if (chat && chat.id === d.id) link.setAttribute('aria-current', 'page');
  return el('li', {}, link);
}

// ---------- new chat ----------

function showSearch(on, focus = true) {
  $('dialogs-view').hidden = on;
  $('search-view').hidden = !on;
  if (on) {
    $('search').value = '';
    searchUsers('');
    if (focus) $('search').focus();
  } else if (focus) {
    $('new-chat').focus();
  }
}

$('new-chat').addEventListener('click', () => showSearch(true));
$('search-back').addEventListener('click', () => showSearch(false));
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') showSearch(false);
});

let searchTimer = null;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => searchUsers($('search').value.trim()), 250);
});

async function searchUsers(query) {
  users = { ...users, query, loading: true, error: '' };
  renderUsers();
  try {
    const r = await api('GET', `/api/users?q=${encodeURIComponent(query)}`);
    if (users.query !== query) return;
    users = { ...users, items: r.users.map((u) => u.username), loading: false };
  } catch (e) {
    if (users.query !== query) return;
    users = { ...users, loading: false, error: e.message };
  }
  renderUsers();
}

function renderUsers() {
  const list = $('users');
  const msg = $('users-msg');
  msg.className = 'region-msg';
  msg.replaceChildren();
  if (users.loading && !users.items.length) {
    list.replaceChildren();
    msg.append(el('span', { text: 'Looking for people…' }));
    return;
  }
  list.replaceChildren(
    ...users.items.map((name) => {
      const opening = users.opening === name;
      const button = el('button',
        { type: 'button', class: `user${opening ? ' is-loading' : ''}`, disabled: !!users.opening, onclick: () => startChat(name) },
        avatar(name),
        el('span', { text: name }),
        opening ? el('span', { class: 'user-status', text: 'Opening…' }) : null,
      );
      return el('li', {}, button);
    }),
  );
  if (users.error) {
    msg.classList.add('is-error');
    msg.append(el('p', { text: users.error }));
  } else if (!users.loading && !users.items.length) {
    msg.append(el('p', { text: users.query ? `Nobody called “${users.query}”. Check the spelling.` : 'Nobody else has an account yet.' }));
  } else if (!users.loading && !users.opening) {
    const n = users.items.length;
    msg.append(el('span', { class: 'visually-hidden', text: `${n} ${n === 1 ? 'person' : 'people'} found` }));
  }
}

async function startChat(name) {
  if (users.opening) return;
  users = { ...users, opening: name, error: '' };
  renderUsers();
  try {
    const d = await api('POST', '/api/dialogs', { peer: name });
    if (!dialogs.some((x) => x.id === d.id)) dialogs = [d, ...dialogs];
    users = { ...users, opening: null };
    showSearch(false, false);
    location.hash = `#/c/${d.id}`;
  } catch (e) {
    users = { ...users, opening: null, error: `Couldn’t open the chat. ${e.message}` };
    renderUsers();
    $('search').focus(); // the button that had focus was rebuilt
  }
}

// ---------- conversation ----------

function openChat(id) {
  if (chat && chat.id === id) return;
  const d = dialogs.find((x) => x.id === id);
  chat = { id, peer: d ? d.peer : '', messages: [], pending: [], cursor: null, loaded: false, error: '', nodes: new Map() };
  $('messages').replaceChildren();
  $('messages').setAttribute('aria-live', 'off'); // the history isn't announced, only what arrives later
  $('app').classList.add('show-chat');
  $('no-chat').hidden = true;
  $('chat').hidden = false;
  renderChatHeader();
  renderChat();
  renderDialogs();
  // On a phone the list disappears with the focused link; land on the chat's heading instead of
  // the composer, which would pop the keyboard over the conversation.
  if (isNarrow()) $('peer-name').focus();
  else $('text').focus();
  chatLoop.now();
}

function closeChat() {
  const closedId = chat && chat.id;
  chat = null;
  chatLoop.stop();
  document.title = 'Messenger';
  $('app').classList.remove('show-chat');
  $('chat').hidden = true;
  $('no-chat').hidden = false;
  renderDialogs();
  // On a phone, return focus to the chat just left rather than dropping it on the page.
  if (closedId && isNarrow()) $('dialogs').querySelector(`[data-id="${closedId}"]`)?.focus();
}

function isNarrow() {
  return !matchMedia('(min-width: 60.01rem)').matches;
}

function renderChatHeader() {
  $('peer-name').textContent = chat.peer || 'Chat';
  document.title = chat.peer ? `${chat.peer} | Messenger` : 'Messenger';
  $('text').setAttribute('aria-label', chat.peer ? `Message to ${chat.peer}` : 'Message');
}

async function refreshChat() {
  const c = chat;
  if (!c) return;
  try {
    const q = c.cursor ? `?cursor=${encodeURIComponent(c.cursor)}` : '';
    const r = await api('GET', `/api/dialogs/${c.id}/messages${q}`);
    if (chat !== c) return;
    merge(c, r.messages);
    c.cursor = r.cursor;
    c.error = '';
  } catch (e) {
    if (chat !== c) return;
    c.error = e.status === 404 ? 'This chat doesn’t exist or isn’t yours.' : e.message;
  }
  const firstLoad = !c.loaded;
  c.loaded = true;
  renderChat(firstLoad);
  // Reading the chat marks it read on the server; show that in the list right away.
  const d = dialogs.find((x) => x.id === c.id);
  if (d && d.unread) {
    d.unread = 0;
    renderDialogs();
  }
}

// Fresh copies win (the servers may settle on an earlier time); a confirmed message replaces its pending copy.
function merge(c, fresh) {
  if (!fresh.length) return;
  const byId = new Map(c.messages.map((m) => [m.id, m]));
  for (const m of fresh) byId.set(m.id, m);
  c.messages = [...byId.values()].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  c.pending = c.pending.filter((p) => !byId.has(p.id));
}

function renderChat(scrollToEnd = false) {
  const c = chat;
  const list = $('messages');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const lastBefore = list.lastElementChild;

  const items = [
    ...c.messages.map((m) => ({ ...m, state: 'sent' })),
    ...c.pending.map((p) => ({ id: p.id, from: session.username, text: p.text, ts: null, state: p.failed ? 'failed' : 'sending' })),
  ];
  const keep = new Set(items.map((x) => x.id));
  for (const [id, node] of c.nodes) {
    if (!keep.has(id)) {
      node.remove();
      c.nodes.delete(id);
    }
  }
  let prev = null;
  for (const item of items) {
    let node = c.nodes.get(item.id);
    if (!node) {
      node = messageNode(item);
      c.nodes.set(item.id, node);
    }
    updateMessage(node, item);
    const want = prev ? prev.nextSibling : list.firstChild;
    if (node !== want) list.insertBefore(node, want);
    prev = node;
  }

  const msg = $('chat-msg');
  msg.className = 'region-msg';
  msg.replaceChildren();
  if (!c.loaded) {
    msg.append(el('span', { text: 'Loading messages…' }));
  } else if (c.error) {
    msg.classList.add('is-error');
    msg.append(el('p', { text: c.error }));
  } else if (!items.length) {
    msg.append(el('p', { text: `No messages yet. Say hello to ${c.peer || 'them'}.` }));
  }

  if (c.loaded) list.setAttribute('aria-live', 'polite');
  const lastAfter = list.lastElementChild;
  const ownNew = lastAfter && lastAfter !== lastBefore && lastAfter.classList.contains('is-mine');
  // Don't pull the reader away from older messages they scrolled up to.
  if (scrollToEnd || nearBottom || ownNew) list.scrollTop = list.scrollHeight;
}

function messageNode(item) {
  const mine = item.from.toLowerCase() === session.username.toLowerCase();
  return el('li', { class: `message${mine ? ' is-mine' : ''}`, 'data-id': item.id },
    el('span', { class: 'visually-hidden', text: mine ? 'You: ' : `${item.from}: ` }),
    el('p', { class: 'message-text', text: item.text }),
    el('p', { class: 'message-meta' }),
  );
}

function updateMessage(node, item) {
  if (node.dataset.state === item.state && node.dataset.ts === String(item.ts)) return;
  node.dataset.state = item.state;
  node.dataset.ts = String(item.ts);
  const meta = node.querySelector('.message-meta');
  if (item.state === 'sent') {
    meta.replaceChildren(el('time', { dateTime: new Date(item.ts).toISOString(), text: formatTime(item.ts) }));
  } else if (item.state === 'sending') {
    meta.replaceChildren(el('span', { text: 'Sending…' }));
  } else {
    meta.replaceChildren(
      el('span', { text: 'Not sent.' }),
      el('button', { type: 'button', class: 'retry', text: 'Retry', onclick: () => retry(item.id) }),
    );
  }
}

// ---------- sending ----------

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || !chat) return;
  $('text').value = '';
  send(text);
});

$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

/** Shows the message at once, dimmed, and delivers it in the background. */
function send(text) {
  const p = { id: newId(), text, failed: false };
  chat.pending.push(p);
  renderChat(true);
  deliver(chat, p);
}

function retry(id) {
  const p = chat && chat.pending.find((x) => x.id === id && x.failed);
  if (!p) return;
  p.failed = false;
  renderChat();
  deliver(chat, p);
}

async function deliver(c, p) {
  try {
    const m = await api('POST', `/api/dialogs/${c.id}/messages`, { id: p.id, text: p.text });
    merge(c, [m]);
    c.error = '';
  } catch (e) {
    p.failed = true;
    c.error = `A message wasn’t sent. ${e.message}`;
  }
  if (chat === c) renderChat();
  if (session) listLoop.now();
}

// ---------- boot ----------

if (session) start();
else showLogin();
