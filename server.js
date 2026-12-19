'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_PEOPLE = 4;      // per room
const MAX_PENDING = 8;     // join requests waiting for the host
const GRACE_MS = 25000;    // how long a dropped person keeps their seat
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 64 * 1024, pingInterval: 8000, pingTimeout: 15000 });

app.disable('x-powered-by');
app.get('/healthz', (_q, r) => r.type('text').send('ok'));
app.get('/config', (_q, r) => r.json({ iceServers: iceServers() }));
app.set('trust proxy', 1);

/* ---- "Now showing": one movie, set by the owner with ADMIN_PIN ---- */
const SHOW_FILE = path.join(__dirname, 'show.json');
let show = null;
try { show = JSON.parse(fs.readFileSync(SHOW_FILE, 'utf8')); } catch (_) { show = null; }
const saveShow = () => { try { if (show) fs.writeFileSync(SHOW_FILE, JSON.stringify(show)); else fs.rmSync(SHOW_FILE, { force: true }); } catch (_) { /* disk is optional */ } };
const pinTries = new Map();
app.use('/api', express.json({ limit: '700kb' }));
app.get('/api/show', (_q, r) => r.json({ show: show ? { title: show.title, at: show.at, poster: show.poster } : null }));
app.post('/api/show', (q, r) => {
  const pin = String(process.env.ADMIN_PIN || '');
  if (!pin) return r.status(403).json({ error: 'The owner PIN is not set yet. Add ADMIN_PIN in Render.' });
  const t = pinTries.get(q.ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 600000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 8) return r.status(429).json({ error: 'Too many wrong PINs. Try again in 10 minutes.' });
  const b = q.body || {};
  const given = Buffer.from(String(b.pin || '')), want = Buffer.from(pin);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) { t.n++; pinTries.set(q.ip, t); return r.status(401).json({ error: 'Wrong PIN.' }); }
  if (b.clear) { show = null; saveShow(); return r.json({ ok: true }); }
  const title = String(b.title || '').trim().slice(0, 60), at = Number(b.at);
  if (!title || !Number.isFinite(at)) return r.status(400).json({ error: 'Add a movie name and a time.' });
  let poster = show ? show.poster : '';
  if (typeof b.poster === 'string' && b.poster) {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(b.poster) || b.poster.length > 600000) return r.status(400).json({ error: 'That picture is too big or not a picture.' });
    poster = b.poster;
  }
  show = { title, at, poster };
  saveShow();
  r.json({ ok: true });
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/r/:code', (_q, r) => r.sendFile(path.join(__dirname, 'public', 'index.html')));

function iceServers() {
  try { if (process.env.ICE_SERVERS) return JSON.parse(process.env.ICE_SERVERS); } catch (_) { /* fall through */ }
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
}

/* ---------------- helpers ---------------- */
const rooms = new Map();
const rid = (n = 6) => crypto.randomBytes(n).toString('base64url');
const noop = () => {};

function newCode() {
  for (;;) {
    let c = '';
    for (const b of crypto.randomBytes(6)) c += CODE_CHARS[b % CODE_CHARS.length];
    if (!rooms.has(c)) return c;
  }
}
// The name is kept exactly as typed: only control characters and outer spaces are removed.
const cleanName = (s) => [...String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, 24).join('');

const pub = (m) => ({ id: m.id, name: m.name, mic: m.mic, cam: m.cam, mutedByHost: m.mutedByHost, streams: m.streams });
const snapshot = (room) => ({
  code: room.code, hostId: room.hostId, chatLocked: room.chatLocked, sharer: room.sharer,
  members: [...room.members.values()].map(pub),
});
const send = (m, ev, data) => { if (m && m.sid) io.to(m.sid).emit(ev, data); };
const all = (room, ev, data, exceptId) => room.members.forEach((m) => { if (m.id !== exceptId) send(m, ev, data); });
const resetSocket = (sid) => { const s = io.sockets.sockets.get(sid); if (s) s.data = {}; };

function sendPending(room) {
  const host = room.members.get(room.hostId);
  send(host, 'pending:update', { list: [...room.pending.values()].map((p) => ({ id: p.id, name: p.name })) });
}

function addMember(room, socket, name) {
  const m = {
    id: rid(6), token: rid(16), sid: socket.id, name, mic: false, cam: false, mutedByHost: false,
    streams: { camera: null, screen: null }, dropTimer: null,
  };
  room.members.set(m.id, m);
  socket.data = { code: room.code, mid: m.id };
  return m;
}

function removeMember(room, id, reason) {
  const m = room.members.get(id);
  if (!m) return;
  clearTimeout(m.dropTimer);
  room.members.delete(id);
  if (m.sid && reason !== 'dropped') resetSocket(m.sid);
  if (room.sharer && room.sharer.id === id) { room.sharer = null; all(room, 'share:state', { sharer: null }); }
  all(room, 'peer:left', { id, name: m.name, reason });
  if (room.members.size === 0) return closeRoom(room);
  if (room.hostId === id) {
    const next = room.members.values().next().value; // longest-seated person
    room.hostId = next.id;
    all(room, 'room:host', { hostId: next.id, auto: true });
    sendPending(room);
  }
}

function closeRoom(room) {
  room.pending.forEach((p) => { io.to(p.sid).emit('join:denied', { reason: 'closed' }); resetSocket(p.sid); });
  rooms.delete(room.code);
}

/* ---------------- sockets ---------------- */
io.on('connection', (socket) => {
  socket.data = {};
  const rate = { t: 0, n: 0 };
  const limited = () => { const now = Date.now(); if (now - rate.t > 4000) { rate.t = now; rate.n = 0; } return ++rate.n > 8; };
  const ctx = () => {
    const { code, mid, pid } = socket.data || {};
    const room = rooms.get(code);
    if (!room) return {};
    const me = mid ? room.members.get(mid) : null;
    return { room, me: me && me.sid === socket.id ? me : null, pend: pid ? room.pending.get(pid) : null };
  };
  const hostCtx = () => { const c = ctx(); return c.me && c.room.hostId === c.me.id ? c : {}; };

  socket.on('room:create', (d, ack = noop) => {
    if (socket.data.code) return ack({ ok: false, error: 'busy' });
    const name = cleanName(d && d.name);
    if (!name) return ack({ ok: false, error: 'name' });
    const room = { code: newCode(), hostId: null, members: new Map(), pending: new Map(), chatLocked: false, sharer: null };
    const m = addMember(room, socket, name);
    room.hostId = m.id;
    rooms.set(room.code, room);
    ack({ ok: true, ...snapshot(room), me: m.id, token: m.token });
  });

  socket.on('room:join', (d, ack = noop) => {
    if (socket.data.code) return ack({ ok: false, error: 'busy' });
    const code = String((d && d.code) || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: 'notfound' });
    const name = cleanName(d && d.name);
    if (!name) return ack({ ok: false, error: 'name' });
    if (room.members.size >= MAX_PEOPLE) return ack({ ok: false, error: 'full' });
    if (room.pending.size >= MAX_PENDING) return ack({ ok: false, error: 'crowded' });
    const p = { id: rid(6), sid: socket.id, name };
    room.pending.set(p.id, p);
    socket.data = { code, pid: p.id };
    ack({ ok: true, status: 'waiting' });
    sendPending(room);
  });

  socket.on('join:cancel', () => {
    const { room, pend } = ctx();
    if (room && pend) { room.pending.delete(pend.id); sendPending(room); }
    socket.data = {};
  });

  socket.on('host:decide', (d, ack = noop) => {
    const { room } = hostCtx();
    if (!room) return ack({ ok: false, error: 'forbidden' });
    const p = room.pending.get(d && d.id);
    if (!p) return ack({ ok: true }); // already handled (double click)
    if (!d.allow) {
      room.pending.delete(p.id);
      io.to(p.sid).emit('join:denied', { reason: 'denied' });
      resetSocket(p.sid);
      sendPending(room);
      return ack({ ok: true });
    }
    if (room.members.size >= MAX_PEOPLE) return ack({ ok: false, error: 'full' });
    room.pending.delete(p.id);
    const s = io.sockets.sockets.get(p.sid);
    if (!s) { sendPending(room); return ack({ ok: true }); } // they closed the tab meanwhile
    const m = addMember(room, s, p.name);
    all(room, 'peer:joined', { member: pub(m) }, m.id);
    s.emit('join:approved', { ...snapshot(room), me: m.id, token: m.token });
    sendPending(room);
    ack({ ok: true });
  });

  socket.on('room:resume', (d, ack = noop) => {
    const room = rooms.get(String((d && d.code) || '').toUpperCase());
    const m = room && [...room.members.values()].find((x) => x.token === (d && d.token));
    if (!m) return ack({ ok: false });
    clearTimeout(m.dropTimer);
    m.dropTimer = null;
    m.sid = socket.id;
    socket.data = { code: room.code, mid: m.id };
    ack({ ok: true, ...snapshot(room), me: m.id, token: m.token });
    if (room.hostId === m.id) sendPending(room);
  });

  socket.on('room:leave', () => {
    const { room, me, pend } = ctx();
    if (room && pend) { room.pending.delete(pend.id); sendPending(room); }
    if (room && me) removeMember(room, me.id, 'left');
    socket.data = {};
  });

  socket.on('disconnect', () => {
    const { room, me, pend } = ctx();
    if (room && pend) { room.pending.delete(pend.id); sendPending(room); return; }
    if (room && me) {
      me.sid = null;
      me.dropTimer = setTimeout(() => removeMember(room, me.id, 'dropped'), GRACE_MS);
    }
  });

  /* ---- WebRTC signalling ---- */
  socket.on('signal', (d) => {
    const { room, me } = ctx();
    if (!room || !me || !d || !d.data) return;
    send(room.members.get(d.to), 'signal', { from: me.id, data: d.data });
  });

  socket.on('state:media', (d) => {
    const { room, me } = ctx();
    if (!me || !d) return;
    me.cam = !!d.cam;
    me.mic = me.mutedByHost ? false : !!d.mic;
    all(room, 'peer:media', { id: me.id, mic: me.mic, cam: me.cam, mutedByHost: me.mutedByHost });
  });

  socket.on('streams:info', (d) => {
    const { room, me } = ctx();
    if (!me || !d) return;
    me.streams = { camera: d.camera ? String(d.camera) : null, screen: d.screen ? String(d.screen) : null };
    all(room, 'peer:streams', { id: me.id, streams: me.streams }, me.id);
  });

  /* ---- one main screen at a time ---- */
  socket.on('share:start', (d, ack = noop) => {
    const { room, me } = ctx();
    if (!me) return ack({ ok: false });
    if (room.sharer && room.sharer.id !== me.id) {
      const by = room.members.get(room.sharer.id);
      return ack({ ok: false, error: 'busy', by: by && by.name });
    }
    const kind = d && d.kind === 'file' ? 'file' : 'screen';
    if (kind === 'file' && room.hostId !== me.id) return ack({ ok: false, error: 'forbidden' });
    room.sharer = { id: me.id, kind };
    all(room, 'share:state', { sharer: room.sharer });
    ack({ ok: true });
  });

  socket.on('share:stop', () => {
    const { room, me } = ctx();
    if (!me || !room.sharer || room.sharer.id !== me.id) return;
    room.sharer = null;
    all(room, 'share:state', { sharer: null });
  });

  /* ---- chat ---- */
  socket.on('chat:send', (d, ack = noop) => {
    const { room, me } = ctx();
    if (!me || !d) return ack({ ok: false });
    const text = String(d.text ?? '').trim().slice(0, 500);
    if (!text) return ack({ ok: false });
    if (limited()) return ack({ ok: false, error: 'slow' });
    const base = { id: rid(5), from: { id: me.id, name: me.name }, text, ts: Date.now() };
    if (d.to) {
      const t = room.members.get(d.to);
      if (!t || t.id === me.id) return ack({ ok: false });
      const msg = { ...base, scope: 'private', to: { id: t.id, name: t.name } };
      send(t, 'chat:msg', msg);
      send(me, 'chat:msg', msg);
      return ack({ ok: true });
    }
    if (room.chatLocked && room.hostId !== me.id) return ack({ ok: false, error: 'locked' });
    all(room, 'chat:msg', { ...base, scope: 'public' });
    ack({ ok: true });
  });

  /* ---- host powers ---- */
  socket.on('host:chatLock', (d) => {
    const { room } = hostCtx();
    if (!room) return;
    room.chatLocked = !!(d && d.locked);
    all(room, 'room:chatLock', { locked: room.chatLocked });
  });

  socket.on('host:mute', (d) => {
    const { room } = hostCtx();
    const t = room && room.members.get(d && d.id);
    if (!t) return;
    t.mutedByHost = !!d.muted;
    if (t.mutedByHost) t.mic = false;
    all(room, 'peer:media', { id: t.id, mic: t.mic, cam: t.cam, mutedByHost: t.mutedByHost });
    send(t, 'force:mute', { muted: t.mutedByHost });
  });

  socket.on('host:kick', (d) => {
    const { room, me } = hostCtx();
    const t = room && room.members.get(d && d.id);
    if (!t || t.id === me.id) return;
    send(t, 'kicked', {});
    removeMember(room, t.id, 'kicked');
  });

  socket.on('host:transfer', (d) => {
    const { room, me } = hostCtx();
    const t = room && room.members.get(d && d.id);
    if (!t || t.id === me.id) return;
    send(me, 'pending:update', { list: [] });
    room.hostId = t.id;
    all(room, 'room:host', { hostId: t.id });
    sendPending(room);
  });

  socket.on('host:end', () => {
    const { room } = hostCtx();
    if (!room) return;
    room.members.forEach((m) => clearTimeout(m.dropTimer));
    all(room, 'room:ended', {});
    closeRoom(room);
  });

  socket.on('host:stopShare', () => {
    const { room } = hostCtx();
    if (!room || !room.sharer) return;
    send(room.members.get(room.sharer.id), 'share:forceStop', {});
    room.sharer = null;
    all(room, 'share:state', { sharer: null });
  });
});

server.listen(PORT, () => console.log(`Assi tussi, mera naam Jassi is live on port ${PORT}`));
