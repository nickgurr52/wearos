'use strict';

// Web client for the messenger. Talks to the same /api as the watch, on this page's own origin.

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'messenger.session';
const UNSENT_KEY = 'messenger.unsent';
const CHAT_POLL_MS = 2500;
const LIST_POLL_MS = 5000;
const HIDDEN_POLL_MS = 30000; // background tab: only the unread count in the title needs it
const PAUSE_MS = 5 * 60 * 1000; // times are shown after a pause this long, as on the watch
// Limits the server applies (server.js).
const MIN_PASSWORD = 8;
const MAX_TEXT = 2000;
const HISTORY_LIMIT = 500;
const USERS_LIMIT = 50;

let session = loadSession(); // { token, username }
let dialogs = [];
let dialogsLoaded = false;
let dialogsError = null; // the last failed refresh
let dialogsAt = 0; // when the list was last up to date
let chat = null; // { id, peer, messages, cursor, loaded, error, missing, truncated, nodes }
let drafts = {}; // chat id -> text typed but not sent
let unsent = {}; // chat id -> [{ id, from, text, ts, state: 'sending' | 'failed', reason }]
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

// Unsent messages survive a reload and an expired session, for the same user only.
function loadUnsent() {
  try {
    const saved = JSON.parse(localStorage.getItem(UNSENT_KEY));
    if (saved.user !== session.username) return {};
    for (const p of Object.values(saved.chats).flat()) p.state = 'failed';
    return saved.chats;
  } catch {
    return {};
  }
}

function saveUnsent() {
  if (!session) return;
  try {
    localStorage.setItem(UNSENT_KEY, JSON.stringify({ user: session.username, chats: unsent }));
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
    throw new ApiError(0, 'No connection to the server.');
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
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const oldDayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

const isToday = (d) => d.toDateString() === new Date().toDateString();

function formatTime(ts) {
  const d = new Date(ts);
  return isToday(d) ? timeFormat.format(d) : dateFormat.format(d);
}

function dayLabel(ts) {
  const d = new Date(ts);
  if (isToday(d)) return 'Today';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return (d.getFullYear() === new Date().getFullYear() ? dayFormat : oldDayFormat).format(d);
}

const isMe = (name) => name.toLowerCase() === session.username.toLowerCase();

// Same hash as avatarColor() on the watch (Theme.kt), so a person has one colour everywhere.
function avatarClass(name) {
  const s = name.toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return `av-${(((h % 8) + 8) % 8) + 1}`;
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

/** Turns web addresses into links. Only text nodes and anchors, never HTML. */
function linkify(text) {
  return text
    .split(/(https?:\/\/\S*[^\s.,!?;:)\]}'"»”])/)
    .map((part, i) => (i % 2 ? el('a', { href: part, target: '_blank', rel: 'noopener noreferrer', text: part }) : part));
}

/**
 * Fills a status region only when its content changes: on a poll that changes nothing, the button
 * keeps its focus and screen readers stay quiet.
 */
function setRegion(id, text = '', { error = false, hidden = false, action } = {}) {
  const node = $(id);
  const key = JSON.stringify([text, error, hidden, action && action[0]]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.className = hidden ? 'visually-hidden' : `region-msg${error ? ' is-error' : ''}`;
  node.replaceChildren(
    ...(text ? [el('p', { text })] : []),
    ...(action ? [el('button', { type: 'button', class: 'btn', text: action[0], onclick: action[1] })] : []),
  );
}

function setBusy(button, busy) {
  button.disabled = busy;
  button.classList.toggle('is-loading', busy);
  button.classList.toggle('keep-motion', busy); // a frozen spinner would look broken
  button.setAttribute('aria-busy', String(busy));
}

/** Repeats fn every ms, or every hiddenMs in a background tab (0 = pause); never runs two at once. */
function loop(fn, ms, hiddenMs = 0) {
  let timer = null;
  let running = false;
  let again = false; // asked while running: go again at once
  let stopped = true;
  const tick = async () => {
    clearTimeout(timer);
    stopped = false;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      if (!document.hidden || hiddenMs) await fn();
    } finally {
      running = false;
      const wait = again ? 0 : (document.hidden && hiddenMs) || ms;
      again = false;
      if (!stopped) timer = setTimeout(tick, wait);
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

const listLoop = loop(refreshDialogs, LIST_POLL_MS, HIDDEN_POLL_MS);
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
  $('username').focus();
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
    $('show-password').checked = false;
    $('password').type = 'password';
    showCreate(null);
    start();
    $('dialogs-title').focus();
  } catch (e) {
    if (e.status === 404 && !create && password.length >= MIN_PASSWORD) {
      showCreate(username);
    } else if (e.status === 404 && !create) {
      loginError(`There is no account named “${username}”. To create it, use a password of at least ${MIN_PASSWORD} characters.`, 'password');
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
$('login-form').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('create-confirm').hidden) $('create-no').click();
});
// The question names one account; once the fields change it no longer matches.
for (const id of ['username', 'password']) $(id).addEventListener('input', () => showCreate(null));
$('show-password').addEventListener('change', (e) => {
  $('password').type = e.target.checked ? 'text' : 'password';
});

function signOut(message = '') {
  session = null;
  saveSession(null);
  listLoop.stop();
  chatLoop.stop();
  dialogs = [];
  dialogsLoaded = false;
  dialogsError = null;
  chat = null;
  drafts = {};
  unsent = {};
  $('text').value = '';
  history.replaceState(null, '', location.pathname);
  renderTitle();
  showLogin(message);
}

$('signout').addEventListener('click', () => {
  const n = Object.values(unsent).flat().length;
  if (n && !confirm(`${n === 1 ? '1 message hasn’t' : `${n} messages haven’t`} been sent. Sign out and delete ${n === 1 ? 'it' : 'them'}?`)) return;
  try {
    localStorage.removeItem(UNSENT_KEY);
  } catch {}
  api('POST', '/api/logout').catch(() => {});
  signOut();
});

// ---------- the app ----------

function start() {
  $('login').hidden = true;
  $('app').hidden = false;
  $('me').textContent = session.username;
  unsent = loadUnsent();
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

function renderTitle() {
  const unread = dialogs.reduce((n, d) => n + d.unread, 0);
  document.title = `${unread ? `(${unread}) ` : ''}${chat && chat.peer ? `${chat.peer} | ` : ''}Messenger`;
}

// ---------- chat list ----------

async function refreshDialogs() {
  if (!session) return;
  try {
    const r = await api('GET', '/api/dialogs');
    dialogs = r.dialogs;
    dialogsError = null;
    dialogsAt = Date.now();
  } catch (e) {
    if (!session) return;
    dialogsError = e;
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
  renderTitle();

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
    setRegion('dialogs-msg', 'Loading your chats', { hidden: true });
    $('no-chat').textContent = '';
    lastDialogsKey = '';
    return;
  }

  // Rebuild only when something changed, so keyboard focus isn't lost on every poll.
  const rows = dialogs.map((d) => ({ ...d, note: rowNote(d.id) }));
  const key = JSON.stringify([rows, chat && chat.id, new Date().toDateString()]);
  if (key !== lastDialogsKey) {
    lastDialogsKey = key;
    const focusedId = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    list.replaceChildren(...rows.map(dialogItem));
    if (focusedId) list.querySelector(`[data-id="${focusedId}"]`)?.focus();
  }

  $('no-chat').textContent = dialogs.length ? 'Pick a chat to read it here' : 'Your chats will open here';
  if (dialogsError) {
    const text = !dialogs.length
      ? `Couldn’t load your chats. ${dialogsError.message}`
      : dialogsError.status
        ? `Couldn’t refresh your chats. ${dialogsError.message}`
        : `Offline. Showing your chats from ${timeFormat.format(dialogsAt)}.`;
    setRegion('dialogs-msg', text, { error: true, action: ['Try again', () => listLoop.now()] });
  } else if (!dialogs.length) {
    setRegion('dialogs-msg', 'No chats yet. Start one with someone who has an account.', {
      action: ['Start a chat', () => showSearch(true)],
    });
  } else {
    setRegion('dialogs-msg');
  }
}

/** What you left behind in a chat matters more than its last message. */
function rowNote(id) {
  const failed = (unsent[id] || []).filter((p) => p.state === 'failed').at(-1);
  if (failed) return { failed: true, text: `Not sent: ${failed.text}` };
  if (drafts[id] && !(chat && chat.id === id)) return { text: `Draft: ${drafts[id]}` };
  return null;
}

function dialogItem(d) {
  const last = d.last;
  const preview = d.note ? d.note.text : !last ? 'No messages yet' : isMe(last.from) ? `You: ${last.text}` : last.text;
  const link = el('a',
    { class: `dialog${d.unread ? ' is-unread' : ''}`, href: `#/c/${d.id}`, 'data-id': d.id },
    avatar(d.peer),
    el('span', { class: 'dialog-name', text: d.peer }),
    last && el('time', { class: 'dialog-time', dateTime: new Date(last.ts).toISOString(), text: formatTime(last.ts) }),
    el('span', { class: `dialog-preview${d.note && d.note.failed ? ' is-failed' : ''}`, text: preview }),
    d.unread
      ? el('span', { class: 'badge' }, String(d.unread > 99 ? '99+' : d.unread), el('span', { class: 'visually-hidden', text: ' unread' }))
      : null,
  );
  if (chat && chat.id === d.id) link.setAttribute('aria-current', 'page');
  return el('li', {}, link);
}

$('dialogs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const links = [...$('dialogs').querySelectorAll('.dialog')];
  const next = links[links.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
});

// ---------- new chat ----------

function showSearch(on, focus = true) {
  $('dialogs-view').hidden = on;
  $('search-view').hidden = !on;
  $('new-chat').hidden = on;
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
  if (users.loading && !users.items.length) {
    list.replaceChildren();
    return setRegion('users-msg', 'Looking for people…');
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
  const n = users.items.length;
  if (users.error) setRegion('users-msg', users.error, { error: true });
  else if (users.loading || users.opening) return;
  else if (!n) setRegion('users-msg', users.query ? `Nobody called “${users.query}”. Check the spelling.` : 'Nobody else has an account yet.');
  else if (n === USERS_LIMIT) setRegion('users-msg', `Showing the first ${n} people. Type more of the name.`);
  else setRegion('users-msg', `${n} ${n === 1 ? 'person' : 'people'} found`, { hidden: true });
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

/** Keeps the half-written text with the chat it belongs to. */
function stashDraft() {
  if (!chat) return;
  const text = $('text').value;
  if (text.trim()) drafts[chat.id] = text;
  else delete drafts[chat.id];
}

function openChat(id) {
  if (chat && chat.id === id) return;
  stashDraft();
  const d = dialogs.find((x) => x.id === id);
  chat = { id, peer: d ? d.peer : '', messages: [], cursor: null, loaded: false, error: '', missing: false, truncated: false, nodes: new Map() };
  $('text').value = drafts[id] || '';
  renderCount();
  $('messages').replaceChildren();
  $('messages').setAttribute('aria-live', 'off'); // the history isn't announced, only what arrives later
  $('app').classList.add('show-chat');
  $('no-chat').hidden = true;
  $('chat').hidden = false;
  $('new-below').hidden = true;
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
  stashDraft();
  const closedId = chat && chat.id;
  chat = null;
  chatLoop.stop();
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
  // With the list hidden on a phone, this is the page's main heading.
  $('peer-name').setAttribute('aria-level', isNarrow() ? '1' : '2');
  $('peer-avatar').className = chat.peer ? `avatar ${avatarClass(chat.peer)}` : '';
  $('peer-avatar').textContent = chat.peer.slice(0, 1).toUpperCase();
  $('text').setAttribute('aria-label', chat.peer ? `Message to ${chat.peer}` : 'Message');
  renderTitle();
}

async function refreshChat() {
  const c = chat;
  if (!c) return;
  try {
    const q = c.cursor ? `?cursor=${encodeURIComponent(c.cursor)}` : '';
    const r = await api('GET', `/api/dialogs/${c.id}/messages${q}`);
    if (chat !== c) return;
    if (!c.cursor) c.truncated = r.messages.length === HISTORY_LIMIT;
    merge(c, r.messages);
    c.cursor = r.cursor;
    c.error = '';
    // Reading the chat marks it read on the server; show that in the list right away.
    const d = dialogs.find((x) => x.id === c.id);
    if (d && d.unread) {
      d.unread = 0;
      renderDialogs();
    }
  } catch (e) {
    if (chat !== c) return;
    c.missing = e.status === 404;
    c.error = c.missing ? 'This chat doesn’t exist or isn’t yours.' : e.message;
  }
  const firstLoad = !c.loaded;
  c.loaded = true;
  renderChat(firstLoad);
}

// Fresh copies win (the servers may settle on an earlier time); a confirmed message replaces its pending copy.
function merge(c, fresh) {
  if (!fresh.length) return;
  const byId = new Map(c.messages.map((m) => [m.id, m]));
  for (const m of fresh) byId.set(m.id, m);
  c.messages = [...byId.values()].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));
  if (unsent[c.id]) dropUnsent(c.id, (p) => byId.has(p.id));
}

function dropUnsent(id, matches) {
  const left = (unsent[id] || []).filter((p) => !matches(p));
  if (left.length) unsent[id] = left;
  else delete unsent[id];
  saveUnsent();
}

/** Messages with day lines between them; times only after a pause, and one sender's run kept together. */
function timeline(c) {
  const items = c.truncated ? [{ id: 'limit', label: `Only the last ${HISTORY_LIMIT} messages are shown` }] : [];
  let prev = null;
  for (const m of [...c.messages, ...(unsent[c.id] || [])]) {
    const ts = Math.max(m.ts, prev ? prev.ts : 0); // an unsent message can be older than the last reply
    const newDay = !prev || new Date(prev.ts).toDateString() !== new Date(ts).toDateString();
    const pause = newDay || ts - prev.ts >= PAUSE_MS;
    if (newDay) items.push({ id: `day ${new Date(ts).toDateString()}`, label: dayLabel(ts) });
    prev = { ...m, ts, state: m.state || 'sent', showTime: pause, joined: !pause && prev.from === m.from };
    items.push(prev);
  }
  return items;
}

function renderChat(scrollToEnd = false) {
  const c = chat;
  const list = $('messages');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const lastBefore = list.lastElementChild;

  const items = timeline(c);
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
      node = item.label ? el('li', { class: 'day' }) : messageNode(item);
      c.nodes.set(item.id, node);
    }
    if (!item.label) updateMessage(node, item);
    else if (node.textContent !== item.label) node.textContent = item.label;
    const want = prev ? prev.nextSibling : list.firstChild;
    if (node !== want) list.insertBefore(node, want);
    prev = node;
  }

  $('composer').hidden = c.missing;
  if (!c.loaded) setRegion('chat-msg', 'Loading messages…');
  else if (c.missing) setRegion('chat-msg', c.error, { error: true, action: ['Back to chats', () => (location.hash = '#/')] });
  else if (c.error) setRegion('chat-msg', c.error, { error: true, action: ['Try again', () => chatLoop.now()] });
  else if (!items.length) setRegion('chat-msg', `No messages yet. Say hello to ${c.peer || 'them'}.`);
  else setRegion('chat-msg');

  if (c.loaded) list.setAttribute('aria-live', 'polite');
  const lastAfter = list.lastElementChild;
  const isNew = lastAfter && lastAfter !== lastBefore;
  // Don't pull the reader away from older messages they scrolled up to; offer a way down instead.
  if (scrollToEnd || nearBottom || (isNew && lastAfter.classList.contains('is-mine'))) list.scrollTop = list.scrollHeight;
  else if (isNew) $('new-below').hidden = false;
}

$('new-below').addEventListener('click', () => {
  $('messages').scrollTop = $('messages').scrollHeight;
  $('messages').focus();
});
$('messages').addEventListener('scroll', (e) => {
  const list = e.target;
  if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) $('new-below').hidden = true;
});

function messageNode(item) {
  const mine = isMe(item.from);
  return el('li', { class: `message${mine ? ' is-mine' : ''}`, 'data-id': item.id },
    el('span', { class: 'visually-hidden', text: mine ? 'You: ' : `${item.from}: ` }),
    el('p', { class: 'message-text' }, ...linkify(item.text)),
    el('p', { class: 'message-meta' }),
  );
}

function updateMessage(node, item) {
  node.classList.toggle('is-joined', item.joined);
  const key = `${item.state} ${item.ts} ${item.showTime}`;
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.dataset.state = item.state;
  const meta = node.querySelector('.message-meta');
  if (item.state === 'sent') {
    const time = new Date(item.ts);
    meta.replaceChildren(
      el('time', { class: item.showTime ? '' : 'visually-hidden', dateTime: time.toISOString(), text: timeFormat.format(time) }),
    );
  } else if (item.state === 'sending') {
    meta.replaceChildren(el('span', { text: 'Sending…' }));
  } else {
    meta.replaceChildren(
      el('span', { class: 'failed', text: item.reason ? `Not sent. ${item.reason}` : 'Not sent' }),
      el('button', { type: 'button', class: 'link', text: 'Retry', onclick: () => retry(item.id) }),
      el('button', { type: 'button', class: 'link', text: 'Delete', onclick: () => discard(item.id) }),
    );
  }
}

// ---------- sending ----------

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || !chat || text.length > MAX_TEXT) return;
  $('text').value = '';
  renderCount();
  send(text);
});

// On a touch keyboard there is no Shift+Enter, so Enter adds a line and the Send button sends.
const touch = matchMedia('(pointer: coarse)').matches;
if (touch) $('send-hint').remove();

$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});
$('text').addEventListener('input', renderCount);

function renderCount() {
  const left = MAX_TEXT - $('text').value.trim().length;
  $('count').hidden = left > 200;
  $('count').textContent = left < 0 ? `${-left} characters too long to send` : `${left} characters left`;
  $('count').classList.toggle('is-error', left < 0);
}

/** Shows the message at once, with a dashed edge until a server confirms it. */
function send(text) {
  const p = { id: newId(), from: session.username, text, ts: Date.now(), state: 'sending' };
  (unsent[chat.id] ||= []).push(p);
  renderChat(true);
  deliver(chat.id, p);
}

function retry(id) {
  const p = unsent[chat.id].find((x) => x.id === id);
  p.state = 'sending';
  renderChat();
  $('messages').focus(); // the button that had focus is gone
  deliver(chat.id, p);
}

function discard(id) {
  dropUnsent(chat.id, (p) => p.id === id);
  renderChat();
  renderDialogs();
  $('messages').focus();
}

/** Works on the chat's id, not the open chat: the user may have moved on before the answer comes. */
async function deliver(chatId, p) {
  saveUnsent();
  try {
    const m = await api('POST', `/api/dialogs/${chatId}/messages`, { id: p.id, text: p.text });
    if (chat && chat.id === chatId) merge(chat, [m]);
    else dropUnsent(chatId, (x) => x.id === p.id);
  } catch (e) {
    p.state = 'failed';
    p.reason = e.status ? e.message : ''; // offline is shown once, above the message box
    saveUnsent();
  }
  if (!session) return;
  if (chat && chat.id === chatId) renderChat();
  renderDialogs();
  listLoop.now();
}

// ---------- boot ----------

if (session) start();
else showLogin();
