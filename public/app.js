(() => {
'use strict';

/* ============ tiny helpers ============ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const ICONS = window.ICONS || {};
const icon = (name) => { const s = el('span', 'ic'); s.innerHTML = ICONS[name] || ''; return s; };
const MAX = 4;
const HUES = ['#FF2E93', '#19E3FF', '#FFB400', '#B38CFF', '#5CF2A8'];
const hue = (name) => { let h = 0; for (const c of name) h = (h * 31 + c.codePointAt(0)) >>> 0; return HUES[h % HUES.length]; };
const initial = (name) => ([...name][0] || '?').toUpperCase();
const hhmm = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const isTouch = matchMedia('(pointer: coarse)').matches;

$$('[data-icon]').forEach((n) => { n.classList.add('ic'); n.innerHTML = ICONS[n.dataset.icon] || ''; });

const socket = io({ transports: ['websocket', 'polling'] });
const call = (ev, data) => new Promise((res) => {
  socket.timeout(10000).emit(ev, data, (err, r) => res(err ? { ok: false, error: 'timeout' } : r));
});

/* ============ state ============ */
const S = {
  me: null, token: null, code: null, hostId: null, members: new Map(), chatLocked: false, sharer: null,
  pending: [], iceServers: [{ urls: 'stun:stun.l.google.com:19302' }], quality: 1080,
};
const L = { cam: null, micTrack: null, camTrack: null, screen: null, screenKind: null, fileUrl: null };
const peers = new Map();
const meM = () => S.members.get(S.me);
const isHost = () => S.me && S.hostId === S.me;
const nameOf = (id) => (S.members.get(id) || {}).name || 'Someone';
fetch('/config').then((r) => r.json()).then((c) => { if (c.iceServers) S.iceServers = c.iceServers; }).catch(() => {});

/* ============ neon sign ============ */
function buildSigns() {
  const tpl = $('#tpl-sign');
  $$('[data-sign]').forEach((host) => {
    host.replaceChildren(tpl.content.cloneNode(true));
    const h = $('.neon', host);
    h.setAttribute('aria-label', 'Assi tussi, mera naam Jassi');
    $$('.line', h).forEach((line) => {
      const text = line.textContent;
      line.textContent = '';
      line.setAttribute('aria-hidden', 'true');
      [...text].forEach((c) => {
        const s = el('span', 'ch', c === ' ' ? '\u00a0' : c);
        s.style.setProperty('--d', (0.15 + Math.random() * 1.1).toFixed(2) + 's');
        line.appendChild(s);
      });
    });
    const chars = $$('.ch', h).filter((c) => c.textContent.trim());
    [chars[2], chars[Math.floor(chars.length * 0.72)]].forEach((c) => c && c.classList.add('faulty'));
  });
}
buildSigns();

/* ============ views ============ */
function show(view) {
  ['home', 'wait', 'msg', 'room'].forEach((v) => $('#view-' + v).classList.toggle('hidden', v !== view));
  document.body.dataset.view = view;
  requestAnimationFrame(fitSigns);
}
function showMessage(title, body, actionLabel = 'Back to start', href = '/') {
  $('#msg-title').textContent = title;
  $('#msg-body').textContent = body;
  const a = $('#msg-action');
  a.textContent = actionLabel;
  a.href = href;
  show('msg');
}
function toast(text) {
  const t = el('div', 'toast', text);
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 3600);
}

/* ============ home ============ */
const inviteCode = ((location.pathname.match(/^\/r\/([A-Za-z0-9]{4,8})\/?$/) || [])[1] || '').toUpperCase();
const nameInput = $('#name');
try { nameInput.value = localStorage.getItem('jassi:name') || ''; } catch (_) { /* private mode */ }

if (inviteCode) {
  $('#invite-note').classList.remove('hidden');
  $('#invite-code').textContent = inviteCode;
  $('#join-block').classList.add('hidden');
  $('#btn-create').classList.add('hidden');
  $('#btn-join-invite').classList.remove('hidden');
}

function formError(msg) {
  const e = $('#form-error');
  e.textContent = msg || '';
  e.classList.toggle('hidden', !msg);
}
function readName() {
  const n = nameInput.value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!n) { formError('Type your name first. Everyone in the room will see it exactly as you write it.'); nameInput.focus(); return null; }
  formError('');
  try { localStorage.setItem('jassi:name', n); } catch (_) { /* ignore */ }
  return n;
}
const parseCode = (raw) => {
  const m = String(raw).trim().toUpperCase().match(/([A-Z0-9]{6})\/?$/);
  return m ? m[1] : String(raw).trim().toUpperCase();
};
const busy = (b) => $$('#entry .btn').forEach((x) => { x.disabled = b; });

$('#btn-create').addEventListener('click', async () => {
  const name = readName(); if (!name) return;
  busy(true);
  const r = await call('room:create', { name });
  busy(false);
  if (!r.ok) return formError('Could not create the room. Check your connection and try again.');
  history.replaceState(null, '', '/r/' + r.code);
  enterRoom(r);
});

async function requestJoin(code) {
  const name = readName(); if (!name) return;
  if (code.length < 4) return formError('Enter the room code or paste the invite link.');
  busy(true);
  const r = await call('room:join', { code, name });
  busy(false);
  if (r.ok) { $('#wait-code').textContent = code; return show('wait'); }
  const msg = {
    notfound: `We can't find room ${code}. Check the code, or ask the host for a new link.`,
    full: 'This room already has 4 people. Ask the host to make space, then try again.',
    crowded: 'Too many people are waiting to join this room. Try again in a minute.',
    busy: 'You are already in a room. Reload the page to start over.',
    name: 'Type your name first.',
  }[r.error] || 'Could not join. Check your connection and try again.';
  formError(msg);
}
$('#btn-join').addEventListener('click', () => requestJoin(parseCode($('#code').value)));
$('#btn-join-invite').addEventListener('click', () => requestJoin(inviteCode));
$('#entry').addEventListener('submit', (e) => e.preventDefault());
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') (inviteCode ? $('#btn-join-invite') : $('#btn-create')).click(); });
$('#code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
$('#btn-cancel').addEventListener('click', () => { socket.emit('join:cancel'); location.href = inviteCode ? '/r/' + inviteCode : '/'; });

socket.on('join:approved', (r) => { history.replaceState(null, '', '/r/' + r.code); enterRoom(r); });
socket.on('join:denied', ({ reason }) => {
  if (reason === 'closed') showMessage('This room has closed', 'Everyone left before the host could let you in.');
  else showMessage("The host didn't let you in", 'You can ask them for a new invite and try again.', 'Try again', inviteCode ? '/r/' + inviteCode : '/');
});

/* ============ entering the room ============ */
function applySnapshot(r) {
  S.code = r.code; S.hostId = r.hostId; S.chatLocked = r.chatLocked; S.sharer = r.sharer;
  S.members = new Map(r.members.map((m) => [m.id, m]));
}
function enterRoom(r) {
  S.me = r.me; S.token = r.token;
  applySnapshot(r);
  L.cam = new MediaStream();
  meM().streams.camera = L.cam.id;
  socket.emit('streams:info', { camera: L.cam.id, screen: null });
  show('room');
  $('#room-code').textContent = S.code;
  S.members.forEach((m) => { if (m.id !== S.me) createPeer(m.id, true); });
  renderAll();
  try { navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {}); } catch (_) { /* ignore */ }
}
window.addEventListener('pagehide', (e) => { if (S.me && !e.persisted) socket.emit('room:leave'); });

socket.on('connect', async () => {
  if (!S.me || !S.token) return; // first connection
  const r = await call('room:resume', { code: S.code, token: S.token });
  if (!r.ok) return fatal('Connection lost', 'You were disconnected for too long and your seat was released. Ask the host to let you in again.', 'Rejoin', '/r/' + S.code);
  const before = new Set(S.members.keys());
  const mine = meM().streams;
  applySnapshot(r);
  meM().streams = mine;
  before.forEach((id) => { if (!S.members.has(id)) closePeer(id); });
  S.members.forEach((m) => { if (m.id !== S.me && !peers.has(m.id)) createPeer(m.id, true); });
  renderAll();
  toast('Back online');
});
socket.on('disconnect', () => { if (S.me) toast('Connection dropped. Reconnecting...'); });

function fatal(title, body, action, href) {
  peers.forEach((_, id) => closePeer(id));
  [L.micTrack, L.camTrack].forEach((t) => t && t.stop());
  if (L.screen) L.screen.getTracks().forEach((t) => t.stop());
  S.me = null;
  document.body.classList.remove('movie');
  showMessage(title, body, action, href);
}
socket.on('kicked', () => fatal('The host removed you', 'You can ask them for a new invite if this was a mistake.', 'Back to start', '/'));

/* ============ peers (WebRTC mesh, perfect negotiation) ============ */
function createPeer(id, initiator) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection({ iceServers: S.iceServers });
  const p = { id, pc, polite: S.me < id, makingOffer: false, ignoreOffer: false, streams: new Map(), screenSenders: [], micSender: null, camSender: null };
  peers.set(id, p);
  pc.onicecandidate = (e) => { if (e.candidate) socket.emit('signal', { to: id, data: { candidate: e.candidate } }); };
  pc.onnegotiationneeded = async () => {
    try {
      p.makingOffer = true;
      await pc.setLocalDescription();
      socket.emit('signal', { to: id, data: { description: pc.localDescription } });
    } catch (e) { console.warn('negotiation', e); } finally { p.makingOffer = false; }
  };
  pc.ontrack = ({ streams }) => {
    const s = streams[0];
    if (!s) return;
    p.streams.set(s.id, s);
    s.addEventListener('removetrack', () => { if (!s.getTracks().length) p.streams.delete(s.id); renderMedia(); });
    renderMedia();
  };
  pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === 'failed') { try { pc.restartIce(); } catch (_) { /* ignore */ } } };
  pc.onsignalingstatechange = () => { if (pc.signalingState === 'stable') applyQuality(p); };
  if (initiator) p.dc = pc.createDataChannel('hello');
  if (L.micTrack) p.micSender = pc.addTrack(L.micTrack, L.cam);
  if (L.camTrack) p.camSender = pc.addTrack(L.camTrack, L.cam);
  if (L.screen) addScreenTracks(p);
  return p;
}
function closePeer(id) {
  const p = peers.get(id);
  if (!p) return;
  try { p.pc.close(); } catch (_) { /* ignore */ }
  peers.delete(id);
}
socket.on('signal', async ({ from, data }) => {
  if (!S.me) return;
  const p = peers.get(from) || createPeer(from, false);
  const pc = p.pc;
  try {
    if (data.quality !== undefined) { const q = Number(data.quality); p.wantQ = LADDER.includes(q) ? q : null; applyQuality(p); return; }
    if (data.srcH) { S.srcH = Number(data.srcH) || 0; S.srcFrom = from; if (S.viewQ) socket.emit('signal', { to: from, data: { quality: S.viewQ } }); renderControls(); return; }
    if (data.description) {
      const d = data.description;
      const collision = d.type === 'offer' && (p.makingOffer || pc.signalingState !== 'stable');
      p.ignoreOffer = !p.polite && collision;
      if (p.ignoreOffer) return;
      await pc.setRemoteDescription(d);
      if (d.type === 'offer') {
        await pc.setLocalDescription();
        socket.emit('signal', { to: from, data: { description: pc.localDescription } });
      }
    } else if (data.candidate) {
      try { await pc.addIceCandidate(data.candidate); } catch (e) { if (!p.ignoreOffer) throw e; }
    }
  } catch (e) { console.warn('signal', e); }
});

/* ============ room events ============ */
socket.on('peer:joined', ({ member }) => {
  S.members.set(member.id, member);
  createPeer(member.id, false);
  toast(`${member.name} joined`);
  renderAll();
});
socket.on('peer:left', ({ id, name, reason }) => {
  closePeer(id);
  S.members.delete(id);
  const t = tiles.get(id);
  if (t) { t.root.remove(); tiles.delete(id); }
  toast(reason === 'kicked' ? `${name} was removed` : `${name} left`);
  renderAll();
});
socket.on('peer:media', (d) => { const m = S.members.get(d.id); if (m) { Object.assign(m, { mic: d.mic, cam: d.cam, mutedByHost: d.mutedByHost }); renderTiles(); renderControls(); } });
socket.on('peer:streams', ({ id, streams }) => { const m = S.members.get(id); if (m) { m.streams = streams; renderMedia(); } });
socket.on('share:state', ({ sharer }) => {
  const was = S.sharer;
  S.sharer = sharer;
  if (sharer && (!was || was.id !== sharer.id) && sharer.id !== S.me) toast(`${nameOf(sharer.id)} started sharing`);
  renderAll();
});
socket.on('share:forceStop', () => { stopShare(); toast('The host stopped your screen.'); });
socket.on('room:host', ({ hostId, auto }) => {
  const wasHost = S.hostId === S.me;
  S.hostId = hostId;
  if (hostId === S.me) toast(auto ? 'You are the host now' : 'The host passed the host role to you');
  else if (wasHost) { S.pending = []; }
  else toast(`${nameOf(hostId)} is the host now`);
  renderAll();
});
socket.on('room:chatLock', ({ locked }) => { S.chatLocked = locked; toast(locked ? 'The host closed public chat' : 'Public chat is open'); renderChat(); });
socket.on('pending:update', ({ list }) => { S.pending = list; renderRequests(); });
socket.on('force:mute', ({ muted }) => {
  if (muted) { if (L.micTrack) L.micTrack.enabled = false; toast('The host muted you'); }
  else if (L.micTrack) { L.micTrack.enabled = true; toast('The host unmuted you'); }
  pushMedia();
});

/* ============ mic + camera ============ */
function pushMedia() { socket.emit('state:media', { mic: !!(L.micTrack && L.micTrack.enabled), cam: !!L.camTrack }); }
async function toggleMic() {
  if (meM().mutedByHost) return toast('The host muted you. Ask them to unmute you.');
  if (!L.micTrack) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      L.micTrack = s.getAudioTracks()[0];
    } catch (_) { return toast('Allow microphone access to talk.'); }
    L.cam.addTrack(L.micTrack);
    peers.forEach((p) => { p.micSender = p.pc.addTrack(L.micTrack, L.cam); });
  } else {
    L.micTrack.enabled = !L.micTrack.enabled;
  }
  pushMedia();
  renderControls();
}
async function toggleCam() {
  if (L.camTrack) {
    L.camTrack.stop();
    L.cam.removeTrack(L.camTrack);
    peers.forEach((p) => { if (p.camSender) { try { p.pc.removeTrack(p.camSender); } catch (_) { /* ignore */ } p.camSender = null; } });
    L.camTrack = null;
  } else {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } } });
      L.camTrack = s.getVideoTracks()[0];
    } catch (_) { return toast('Allow camera access to turn your camera on.'); }
    L.cam.addTrack(L.camTrack);
    peers.forEach((p) => { p.camSender = p.pc.addTrack(L.camTrack, L.cam); });
  }
  pushMedia();
  renderAll();
}

/* ============ sharing: screen or a video file (one at a time) ============ */
const BITRATE = { 144: 150000, 360: 600000, 480: 1000000, 720: 2500000, 1080: 5000000, 1440: 9000000, 2160: 16000000, 4320: 40000000 };
const LADDER = [144, 360, 720, 1080, 1440, 2160, 4320];
const qLabel = (h) => (h === 2160 ? '4K' : h === 4320 ? '8K' : h + 'p');
// 144p, 360p and 720p are always offered; higher steps appear only if the video really is that sharp
const qualityList = (srcH) => LADDER.filter((h) => h <= 720 || h <= (srcH || 0) + 8);
function addScreenTracks(p) {
  p.screenSenders = L.screen.getTracks().map((t) => p.pc.addTrack(t, L.screen));
  setTimeout(() => applyQuality(p), 1500);
}
function removeScreenTracks(p) {
  p.screenSenders.forEach((s) => { try { p.pc.removeTrack(s); } catch (_) { /* ignore */ } });
  p.screenSenders = [];
  p.sentSrc = null;
}
function sourceHeight() {
  // widescreen films are often 1920x800: judge sharpness by width (16:9 equivalent), so they still count as 1080p
  let w = 0, h = 0;
  if (L.screenKind === 'file') { const v = $('#stage-video'); w = v.videoWidth; h = v.videoHeight; }
  else { const t = L.screen && L.screen.getVideoTracks()[0]; const st = t && t.getSettings(); w = (st && st.width) || 0; h = (st && st.height) || 0; }
  return Math.max(h, Math.round((w * 9) / 16)) || 1080;
}
async function applyQuality(p) {
  if (!L.screen) return;
  const src = sourceHeight();
  if (p.sentSrc !== src) { p.sentSrc = src; socket.emit('signal', { to: p.id, data: { srcH: src } }); }
  const q = p.wantQ || S.quality;
  const scale = Math.max(1, src / q);
  for (const s of p.screenSenders) {
    if (!s.track || s.track.kind !== 'video') continue;
    try {
      const prm = s.getParameters();
      if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
      prm.encodings[0].maxBitrate = BITRATE[q] || 2500000;
      prm.encodings[0].scaleResolutionDownBy = scale;
      prm.degradationPreference = 'maintain-framerate';
      await s.setParameters(prm);
    } catch (_) { /* some browsers ignore this */ }
  }
}
function setQuality(h) { S.quality = h; peers.forEach(applyQuality); renderControls(); }

function beginSharing(stream, kind) {
  L.screen = stream; L.screenKind = kind;
  stream.getVideoTracks().forEach((t) => { t.contentHint = 'motion'; if (kind === 'screen') t.addEventListener('ended', stopShare); });
  meM().streams.screen = stream.id;
  socket.emit('streams:info', { camera: L.cam.id, screen: stream.id });
  peers.forEach(addScreenTracks);
  if (kind === 'file') {
    stream.addEventListener('addtrack', (e) => { if (L.screen !== stream) return; peers.forEach((p) => { if (!p.screenSenders.some((x) => x.track === e.track)) p.screenSenders.push(p.pc.addTrack(e.track, stream)); }); });
  }
  renderAll();
}
async function stopShare() {
  if (!L.screen) return;
  L.screen.getTracks().forEach((t) => t.stop());
  peers.forEach(removeScreenTracks);
  L.screen = null; L.screenKind = null;
  if (L.fileUrl) {
    const sv = $('#stage-video');
    sv.pause(); sv.removeAttribute('src'); sv.controls = false; sv.load();
    URL.revokeObjectURL(L.fileUrl); L.fileUrl = null;
  }
  meM().streams.screen = null;
  socket.emit('streams:info', { camera: L.cam.id, screen: null });
  socket.emit('share:stop');
  renderAll();
}
function busyToast() { toast(`${nameOf(S.sharer.id)} is already sharing. Only one screen at a time.`); }
async function startScreen() {
  if (L.screen) return stopShare();
  if (S.sharer) return busyToast();
  if (!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) return toast("This device can't share its screen. Phones can watch and chat. Use a laptop to share.");
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) { if (e.name !== 'NotAllowedError') toast('Could not start screen sharing.'); return; }
  const r = await call('share:start', { kind: 'screen' });
  if (!r.ok) { stream.getTracks().forEach((t) => t.stop()); return toast(r.error === 'busy' ? `${r.by || 'Someone'} is already sharing. Only one screen at a time.` : 'Could not start sharing.'); }
  try { stream.getVideoTracks()[0].contentHint = 'motion'; } catch (_) { /* optional */ }
  beginSharing(stream, 'screen');
}
async function playFile(file) {
  if (!file) return;
  const r = await call('share:start', { kind: 'file' });
  if (!r.ok) return toast(r.error === 'busy' ? `${r.by || 'Someone'} is sharing. Stop their screen first.` : 'Only the host can play a file.');
  const sv = $('#stage-video');
  const url = URL.createObjectURL(file);
  L.fileUrl = url;
  sv.srcObject = null; sv.src = url; sv.controls = true; sv.muted = false;
  try {
    await new Promise((res, rej) => { sv.onloadedmetadata = res; sv.onerror = () => rej(new Error('unplayable')); });
    await sv.play().catch(() => {});
    const stream = sv.captureStream ? sv.captureStream() : (sv.mozCaptureStream ? sv.mozCaptureStream() : null);
    if (!stream) throw new Error('nocapture');
    if (!stream.getTracks().length) await new Promise((res) => { stream.addEventListener('addtrack', res, { once: true }); setTimeout(res, 2500); });
    beginSharing(stream, 'file');
  } catch (e) {
    toast(e.message === 'nocapture' ? 'This browser cannot stream a file. Use Chrome or Edge on a laptop.' : "That file can't be played in this browser. MP4 (H.264) works best.");
    L.screen = null; L.screenKind = null;
    sv.removeAttribute('src'); sv.controls = false; sv.load();
    URL.revokeObjectURL(url); L.fileUrl = null;
    socket.emit('share:stop');
  }
}
$('#file-input').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; playFile(f); });
function pickFile() {
  if (L.screen) return stopShare();
  if (S.sharer) return toast(`${nameOf(S.sharer.id)} is sharing. Stop their screen first.`);
  $('#file-input').click();
}

/* ============ rendering ============ */
const tiles = new Map();
function renderAll() { renderTop(); renderTiles(); renderStage(); renderControls(); renderChat(); renderRequests(); }
function renderMedia() { renderStage(); renderTiles(); }
function renderTop() { $('#count').textContent = `${S.members.size} of ${MAX}`; }

const streamFor = (id, role) => {
  const p = peers.get(id), m = S.members.get(id);
  const sid = m && m.streams && m.streams[role];
  return (p && sid && p.streams.get(sid)) || null;
};

function makeTile(id) {
  const root = el('div', 'tile');
  const video = el('video'); video.playsInline = true; video.autoplay = true;
  const avatar = el('div', 'avatar'); const b = el('b'); avatar.appendChild(b);
  const label = el('div', 'label');
  root.append(video, avatar, label);
  const t = { id, root, video, b, label, more: null, you: null };
  if (id === S.me) { t.you = el('span', 'you', 'You'); root.classList.add('self'); root.appendChild(t.you); video.muted = true; }
  else {
    t.more = el('button', 'more'); t.more.type = 'button'; t.more.setAttribute('aria-label', 'Person options'); t.more.appendChild(icon('ellipsis'));
    t.more.addEventListener('click', (e) => { e.stopPropagation(); openPersonMenu(id, t.more); });
    root.appendChild(t.more);
  }
  return t;
}
function updateTile(t) {
  const m = S.members.get(t.id);
  if (!m) return;
  t.root.style.setProperty('--hue', hue(m.name));
  t.b.textContent = initial(m.name);
  t.root.classList.toggle('cam-on', !!m.cam);
  t.label.replaceChildren();
  if (S.hostId === t.id) { const c = icon('crown'); c.classList.add('crown'); t.label.appendChild(c); }
  t.label.appendChild(el('span', 'nm', m.name));
  if (!m.mic) { const x = icon('mic-off'); x.classList.add('muted'); t.label.appendChild(x); }
  const stream = t.id === S.me ? L.cam : streamFor(t.id, 'camera');
  if (t.video.srcObject !== stream) { t.video.srcObject = stream; if (stream) t.video.play().catch(() => {}); }
}
function renderTiles() {
  const wrap = $('#tiles');
  const ids = [...S.members.keys()].sort((a, b) => (a === S.me ? -1 : b === S.me ? 1 : 0));
  tiles.forEach((t, id) => { if (!S.members.has(id)) { t.root.remove(); tiles.delete(id); } });
  ids.forEach((id, i) => {
    let t = tiles.get(id);
    if (!t) { t = makeTile(id); tiles.set(id, t); }
    updateTile(t);
    if (wrap.children[i] !== t.root) wrap.insertBefore(t.root, wrap.children[i] || null);
  });
  let inv = $('.invite-tile', wrap);
  if (S.members.size < MAX) {
    if (!inv) {
      inv = el('button', 'tile invite-tile'); inv.type = 'button';
      inv.append(icon('link'), el('span', '', 'Invite a friend'));
      inv.addEventListener('click', shareInvite);
    }
    wrap.appendChild(inv);
  } else if (inv) inv.remove();
}

function renderStage() {
  const sv = $('#stage-video'), empty = $('#stage-empty'), tag = $('#stage-tag');
  const sh = S.sharer;
  const mine = !!sh && sh.id === S.me;
  let stream = null;
  if (!sh) {
    if (sv.srcObject) sv.srcObject = null;
    if (!L.fileUrl) sv.controls = false;
  } else if (mine) {
    if (L.screenKind === 'screen' && sv.srcObject !== L.screen) { sv.srcObject = L.screen; sv.muted = true; sv.controls = false; sv.play().catch(() => {}); }
  } else {
    stream = streamFor(sh.id, 'screen');
    if (sv.srcObject !== stream) { sv.srcObject = stream; sv.muted = false; sv.controls = false; if (stream) playStage(); }
  }
  const hasPicture = !!sh && (mine || !!stream);
  empty.classList.toggle('hidden', hasPicture);
  empty.classList.toggle('over', !!sh && !hasPicture);
  if (sh && !hasPicture) { $('#empty-title').textContent = `Connecting to ${nameOf(sh.id)}'s screen...`; $('#empty-sub').textContent = 'This usually takes a few seconds.'; $('.empty-actions').classList.add('hidden'); }
  else { $('#empty-title').textContent = 'Nothing on the screen yet'; $('#empty-sub').textContent = isTouch ? 'The host, or anyone on a laptop, can start sharing.' : 'Share your screen or play a video file. Everyone sees it live.'; $('.empty-actions').classList.remove('hidden'); }
  $('#empty-share').classList.toggle('hidden', !canShareScreen());
  $('#empty-file').classList.toggle('hidden', !isHost());
  tag.classList.toggle('hidden', !sh);
  if (sh) {
    $('#stage-tag-text').textContent = mine ? (sh.kind === 'file' ? "You're playing a file" : "You're sharing your screen") : `${nameOf(sh.id)} is ${sh.kind === 'file' ? 'playing a file' : 'sharing'}`;
    $('#btn-stop-theirs').classList.toggle('hidden', mine || !isHost());
  }
}
function playStage() {
  const sv = $('#stage-video');
  sv.play().then(() => $('#tap-play').classList.add('hidden')).catch(() => $('#tap-play').classList.remove('hidden'));
}
$('#tap-play').addEventListener('click', () => { const sv = $('#stage-video'); sv.muted = false; sv.play(); $('#tap-play').classList.add('hidden'); });
$('#btn-stop-theirs').addEventListener('click', () => socket.emit('host:stopShare'));

const canShareScreen = () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !isTouch;

function setBtn(sel, { icn, cls = '', label, text, hidden }) {
  const b = $(sel);
  b.className = b.className.replace(/\b(on|live|danger)\b/g, '').trim() + (cls ? ' ' + cls : '');
  if (icn) { const holder = $('.ic', b); if (holder) holder.innerHTML = ICONS[icn]; }
  if (label) { b.setAttribute('aria-label', label); b.title = label; }
  if (text != null) { const l = $('.lbl', b); if (l) l.textContent = text; }
  if (hidden != null) b.classList.toggle('hidden', hidden);
}
function renderControls() {
  const m = meM(); if (!m) return;
  const micOn = !!(L.micTrack && L.micTrack.enabled) && !m.mutedByHost;
  setBtn('#btn-mic', { icn: micOn ? 'mic' : 'mic-off', cls: micOn ? 'on' : (m.mutedByHost ? 'danger' : ''), label: m.mutedByHost ? 'Muted by the host' : (micOn ? 'Mute microphone' : 'Turn on microphone') });
  setBtn('#btn-cam', { icn: L.camTrack ? 'video' : 'video-off', cls: L.camTrack ? 'on' : '', label: L.camTrack ? 'Turn off camera' : 'Turn on camera' });
  const sharing = !!L.screen, other = !!S.sharer && !sharing;
  setBtn('#btn-share', { cls: sharing && L.screenKind === 'screen' ? 'live' : '', text: sharing && L.screenKind === 'screen' ? 'Stop sharing' : 'Share screen', label: 'Share your screen', hidden: !canShareScreen() || (sharing && L.screenKind === 'file') });
  $('#btn-share').setAttribute('aria-disabled', other ? 'true' : 'false');
  setBtn('#btn-file', { cls: sharing && L.screenKind === 'file' ? 'live' : '', text: sharing && L.screenKind === 'file' ? 'Stop file' : 'Play a file', label: 'Play a video file for everyone', hidden: !isHost() || (sharing && L.screenKind === 'screen') });
  $('#btn-file').setAttribute('aria-disabled', other ? 'true' : 'false');
  $('#btn-quality').classList.toggle('hidden', !sharing);
  $('#quality-label').textContent = qLabel(S.quality);
  const viewing = !!S.sharer && S.sharer.id !== S.me;
  $('#btn-end').classList.toggle('hidden', !isHost());
  $('#btn-vq').classList.toggle('hidden', !viewing);
  $('#vq-label').textContent = S.viewQ ? qLabel(S.viewQ) : 'Auto';
  $('#btn-chat').classList.toggle('on', !document.body.classList.contains('chat-off'));
  $('#btn-movie').classList.toggle('live', document.body.classList.contains('movie'));
}

/* ============ chat ============ */
const chat = { threads: new Map([['public', { title: 'Everyone', msgs: [], unread: 0 }]]), active: 'public' };
const chatShown = () => !document.body.classList.contains('chat-off') || matchMedia('(max-width: 899px)').matches;
function addMessage(msg) {
  const other = msg.from.id === S.me ? msg.to : msg.from;
  const key = msg.scope === 'public' ? 'public' : 'p:' + other.id;
  let t = chat.threads.get(key);
  if (!t) { t = { title: other.name, otherId: other.id, msgs: [], unread: 0 }; chat.threads.set(key, t); }
  t.msgs.push(msg);
  if (chat.active !== key || !chatShown()) t.unread++;
  renderChat();
}
socket.on('chat:msg', addMessage);

function renderChat() {
  if (!S.me) return;
  const tabs = $('#ctabs'); tabs.replaceChildren();
  chat.threads.forEach((t, key) => {
    const b = el('button', 'ctab', t.title); b.type = 'button'; b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(key === chat.active));
    if (t.unread) b.appendChild(el('i', 'dot'));
    b.addEventListener('click', () => { chat.active = key; t.unread = 0; renderChat(); });
    tabs.appendChild(b);
  });
  const t = chat.threads.get(chat.active) || chat.threads.get('public');
  if (!chat.threads.has(chat.active)) chat.active = 'public';
  const box = $('#msgs');
  const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  box.replaceChildren();
  if (!t.msgs.length) box.appendChild(el('div', 'empty', chat.active === 'public' ? 'No messages yet. Say hello to the room.' : `Only you and ${t.title} can see this chat.`));
  t.msgs.forEach((m) => {
    const row = el('div', 'msg'); const meta = el('div', 'meta', m.from.name);
    meta.style.color = hue(m.from.name);
    meta.appendChild(el('span', 'time', hhmm(m.ts)));
    row.append(meta, el('p', '', m.text));
    box.appendChild(row);
  });
  if (stick) box.scrollTop = box.scrollHeight;
  const total = [...chat.threads.values()].reduce((n, x) => n + x.unread, 0);
  const badge = $('#chat-badge'); badge.textContent = total; badge.classList.toggle('hidden', !total || !document.body.classList.contains('chat-off'));
  const isPrivate = chat.active !== 'public';
  const gone = isPrivate && !S.members.has(t.otherId);
  const locked = !isPrivate && S.chatLocked && !isHost();
  $('#cin').classList.toggle('hidden', locked || gone);
  const note = $('#locked-note');
  note.classList.toggle('hidden', !(locked || gone));
  note.textContent = gone ? `${t.title} has left the room.` : 'The host has closed public chat. You can still message people privately.';
  $('#cin-text').placeholder = isPrivate ? `Message ${t.title} privately` : 'Message everyone';
  const lb = $('#btn-lock');
  lb.classList.toggle('hidden', !(isHost() && !isPrivate));
  lb.classList.toggle('closed', S.chatLocked);
  lb.replaceChildren(icon(S.chatLocked ? 'lock' : 'lock-open'), document.createTextNode(S.chatLocked ? 'Chat closed' : 'Chat open'));
  lb.title = S.chatLocked ? 'Open public chat' : 'Close public chat';
}
$('#btn-lock').addEventListener('click', () => socket.emit('host:chatLock', { locked: !S.chatLocked }));
$('#cin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#cin-text'); const text = input.value.trim(); if (!text) return;
  const t = chat.threads.get(chat.active);
  const r = await call('chat:send', { text, to: chat.active === 'public' ? undefined : t.otherId });
  if (r.ok) input.value = '';
  else toast(r.error === 'locked' ? 'The host has closed public chat.' : r.error === 'slow' ? 'Slow down a little.' : 'Message not sent.');
});
function openPrivate(id) {
  const m = S.members.get(id); if (!m) return;
  const key = 'p:' + id;
  if (!chat.threads.has(key)) chat.threads.set(key, { title: m.name, otherId: id, msgs: [], unread: 0 });
  chat.active = key; chat.threads.get(key).unread = 0;
  document.body.classList.remove('chat-off');
  renderChat(); renderControls();
  $('#cin-text').focus();
}
$('#btn-chat').addEventListener('click', () => {
  document.body.classList.toggle('chat-off');
  if (chatShown()) chat.threads.get(chat.active).unread = 0;
  renderChat(); renderControls();
});

/* ============ menus, join requests, dialogs ============ */
const menu = $('#menu');
function closeMenu() { menu.classList.add('hidden'); }
function openMenu(anchor, items, header) {
  menu.replaceChildren();
  if (header) menu.appendChild(el('div', 'hd', header));
  items.forEach((it) => {
    const b = el('button', it.danger ? 'danger' : ''); b.type = 'button'; b.setAttribute('role', 'menuitem');
    if (it.icon) b.appendChild(icon(it.icon));
    b.appendChild(el('span', '', it.label));
    b.addEventListener('click', () => { closeMenu(); it.run(); });
    menu.appendChild(b);
  });
  menu.classList.remove('hidden');
  const r = anchor.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
  let x = Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
  let y = r.bottom + 6; if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 6);
  menu.style.left = x + 'px'; menu.style.top = y + 'px';
}
document.addEventListener('click', (e) => { if (!menu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMenu(); closeDialog(); } });

function openPersonMenu(id, anchor) {
  const m = S.members.get(id); if (!m) return;
  const items = [{ icon: 'message-square', label: 'Message privately', run: () => openPrivate(id) }];
  if (isHost()) {
    items.push({ icon: m.mutedByHost ? 'mic' : 'volume-x', label: m.mutedByHost ? 'Unmute' : 'Mute', run: () => socket.emit('host:mute', { id, muted: !m.mutedByHost }) });
    items.push({ icon: 'crown', label: 'Make host', run: () => socket.emit('host:transfer', { id }) });
    items.push({ icon: 'user-x', label: 'Remove from room', danger: true, run: () => socket.emit('host:kick', { id }) });
  }
  openMenu(anchor, items, m.name);
}

function renderRequests() {
  const box = $('#requests'); box.replaceChildren();
  if (!isHost()) return;
  S.pending.forEach((p) => {
    const card = el('div', 'req');
    const who = el('div', 'req-who'); who.append(el('strong', '', p.name), document.createTextNode(' wants to join'));
    const btns = el('div', 'req-btns');
    const yes = el('button', 'btn small primary', 'Let in'); yes.type = 'button';
    const no = el('button', 'btn small ghost', 'Decline'); no.type = 'button';
    yes.addEventListener('click', async () => { yes.disabled = true; const r = await call('host:decide', { id: p.id, allow: true }); if (!r.ok) { yes.disabled = false; toast(r.error === 'full' ? 'The room is full. 4 people max.' : 'Could not let them in. Try again.'); } });
    no.addEventListener('click', () => call('host:decide', { id: p.id, allow: false }));
    btns.append(yes, no); card.append(who, btns); box.appendChild(card);
  });
}

const dlg = $('#dialog'), dbox = $('#dialog-box');
function closeDialog() { dlg.classList.add('hidden'); dbox.className = 'dialog'; }
dlg.addEventListener('click', (e) => { if (e.target === dlg) closeDialog(); });

function leave() {
  if (!isHost()) return doLeave();
  dbox.replaceChildren(el('h3', '', 'Leaving, host?'), el('p', '', 'Ending the show closes the room for everyone. Or hand over the host role and leave.'));
  const end = el('button', 'btn primary', 'End show for everyone'); end.type = 'button'; end.addEventListener('click', endShow);
  const list = el('div', 'list');
  S.members.forEach((m) => {
    if (m.id === S.me) return;
    const b = el('button', 'btn ghost'); b.type = 'button'; b.append(icon('crown'), el('span', '', `Hand over to ${m.name} and leave`));
    b.addEventListener('click', () => { socket.emit('host:transfer', { id: m.id }); setTimeout(doLeave, 150); });
    list.appendChild(b);
  });
  const stay = el('button', 'btn ghost', 'Stay in the room'); stay.type = 'button'; stay.addEventListener('click', closeDialog);
  dbox.append(end, list, stay);
  dlg.classList.remove('hidden');
}
function endShow() { socket.emit('host:end'); }
function doLeave() { socket.emit('room:leave'); S.me = null; location.href = '/'; }
$('#btn-leave').addEventListener('click', leave);
$('#btn-end').addEventListener('click', () => {
  dbox.replaceChildren(el('h3', '', 'End the show?'), el('p', '', 'The room closes for everyone. Use this when the movie is finished.'));
  const yes = el('button', 'btn primary', 'End show'); yes.type = 'button'; yes.addEventListener('click', endShow);
  const no = el('button', 'btn ghost', 'Keep watching'); no.type = 'button'; no.addEventListener('click', closeDialog);
  dbox.append(yes, no);
  dlg.classList.remove('hidden');
});
socket.on('room:ended', () => { closeDialog(); fatal('The show has ended', 'The host closed the room. Thanks for watching!', 'Back to start', '/'); });

/* ============ help: how to allow camera, mic and screen ============ */
const HELP = {
  pc: [
    ['Use Chrome or Edge', 'Open the invite link, type your name and wait for the host to let you in. Screen sharing and video files work best in Chrome or Edge.'],
    ['Turn on your microphone', 'Click the mic button at the bottom. A box appears at the top left of the browser. Click Allow.', ['Use your microphone?', 'Allow while visiting the site', 'Block']],
    ['Turn on your camera', 'Click the camera button. Click Allow in the same kind of box.', ['Use your camera?', 'Allow while visiting the site', 'Block']],
    ['If you clicked Block by mistake', 'Click the icon on the left of the address bar (a lock or sliders), switch Microphone and Camera to Allow, then reload the page.'],
    ['Share your screen', 'Click Share screen. Choose the Chrome Tab (best for movies), pick the tab, tick "Also share tab audio", then click Share.', ['Chrome Tab, then tick "Also share tab audio"', 'Share', 'Cancel']],
    ['Sound check', 'Turn your volume up. Use headphones so your friends do not hear an echo. If nobody hears you, check that the mic button is not crossed out.'],
  ],
  phone: [
    ['Use Chrome (Android) or Safari (iPhone)', 'Phones can watch, chat, and use camera and mic. Phones cannot share their screen.'],
    ['Turn on your microphone', 'Tap the mic button. A box pops up. Tap While using the app (Android) or Allow (iPhone).', ['Allow to use your microphone?', 'While using the app', "Don't allow"]],
    ['Turn on your camera', 'Tap the camera button and allow it the same way.', ['Allow to take pictures and record video?', 'While using the app', "Don't allow"]],
    ['If you tapped Don\'t allow', 'Android: tap the icon left of the address bar, then Permissions, allow Camera and Microphone, and reload. iPhone: tap aA in the address bar, then Website Settings, set Camera and Microphone to Allow, and reload.'],
    ['Watching the movie', 'Tap the video once to show the full screen and quality buttons. If the screen is blank, tap Tap to play. Turn the phone volume up, and turn the phone sideways for movie mode.'],
  ],
};
function showHelp(tab = 'pc') {
  dbox.className = 'dialog help';
  const tabs = el('div', 'htabs');
  [['pc', 'Laptop / PC'], ['phone', 'Mobile']].forEach(([k, label]) => { const b = el('button', 'btn ghost' + (k === tab ? ' on' : ''), label); b.type = 'button'; b.addEventListener('click', () => showHelp(k)); tabs.appendChild(b); });
  const steps = HELP[tab].map(([t, d, m], i) => {
    const st = el('div', 'hstep'); st.append(el('h4', '', `${i + 1}. ${t}`), el('p', '', d));
    if (m) { const x = el('div', 'mock'); x.append(el('b', '', m[0]), el('span', 'ok', m[1]), el('span', '', m[2])); st.appendChild(x); }
    return st;
  });
  const close = el('button', 'btn primary', 'Got it'); close.type = 'button'; close.addEventListener('click', closeDialog);
  dbox.replaceChildren(el('h3', '', 'How to use it'), tabs, ...steps, close);
  dlg.classList.remove('hidden');
}
/* ============ app menu (every screen) ============ */
function goHome() {
  if (S.me) {
    if (isHost()) return leave();
    dbox.replaceChildren(el('h3', '', 'Leave the room?'), el('p', '', 'The host will have to let you in again if you come back.'));
    const yes = el('button', 'btn primary', 'Leave'); yes.type = 'button'; yes.addEventListener('click', doLeave);
    const no = el('button', 'btn ghost', 'Stay'); no.type = 'button'; no.addEventListener('click', closeDialog);
    dbox.append(yes, no); dlg.classList.remove('hidden');
    return;
  }
  if (document.body.dataset.view === 'wait') socket.emit('join:cancel');
  location.href = '/';
}
function openAppMenu(e) {
  e.stopPropagation();
  openMenu(e.currentTarget, [
    { icon: 'house', label: S.me ? 'Home (leave the room)' : (inviteCode ? 'Home / join with a code' : 'Home'), run: goHome },
    { icon: 'circle-help', label: 'How to allow camera, mic and screen', run: () => showHelp('pc') },
    { icon: 'clapperboard', label: "Set tonight's movie (owner)", run: openShowForm },
    { icon: 'crown', label: 'Made by Abhinav Singh', run: () => {} },
  ]);
}
$('#btn-menu').addEventListener('click', openAppMenu);
$('#btn-menu-room').addEventListener('click', openAppMenu);
let fabTimer;
function flashFab() { document.body.classList.add('fab-on'); clearTimeout(fabTimer); fabTimer = setTimeout(() => document.body.classList.remove('fab-on'), 3500); }
document.addEventListener('pointerdown', flashFab);
flashFab();

// keep the big sign inside its frame on every phone: shrink only if a line is wider than the frame
function fitSigns() {
  document.querySelectorAll('.neon').forEach((n) => {
    n.style.fontSize = '';
    const cs = getComputedStyle(n);
    const avail = n.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (!(avail > 0)) return;
    let need = 0;
    n.querySelectorAll('.line').forEach((l) => { l.style.display = 'inline-block'; need = Math.max(need, l.offsetWidth); l.style.display = ''; });
    if (need > avail) n.style.fontSize = (parseFloat(cs.fontSize) * avail / need * 0.96) + 'px';
  });
}
window.addEventListener('resize', fitSigns);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitSigns);
fitSigns();

/* ============ "Now showing" poster ============ */
let showInfo = null;
async function loadShow() {
  try { const r = await fetch('/api/show'); showInfo = (await r.json()).show; } catch (_) { return; }
  renderShowcase();
}
function renderShowcase() {
  const box = $('#showcase');
  if (!showInfo || Date.now() > showInfo.at + 4 * 3600000) { box.classList.add('hidden'); return; }
  const dayDiff = Math.round((new Date(new Date(showInfo.at).toDateString()) - new Date(new Date().toDateString())) / 86400000);
  const day = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : new Date(showInfo.at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
  const kids = [el('div', 'marq', 'Now showing')];
  if (showInfo.poster) {
    const fr = el('div', 'poster'); const img = el('img'); img.src = showInfo.poster; img.alt = showInfo.title + ' poster'; fr.appendChild(img);
    kids.push(el('div', 'bulbline'), fr, el('div', 'bulbline'));
  }
  kids.push(el('h2', 'mt', showInfo.title), el('p', 'when', `${day} · ${hhmm(showInfo.at)}`), el('p', 'count', ''));
  box.replaceChildren(...kids);
  box.classList.remove('hidden');
  tickCount();
}
function tickCount() {
  const c = $('#showcase .count');
  if (!c || !showInfo) return;
  const ms = showInfo.at - Date.now();
  if (ms <= 0) { c.textContent = 'Showing now. Create a room and press play!'; return; }
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  c.textContent = 'Starts in ' + (d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`);
}
async function resizePoster(file) {
  const url = URL.createObjectURL(file);
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const k = Math.min(1, 600 / img.width, 900 / img.height);
  const c = el('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return c.toDataURL('image/jpeg', 0.82);
}
function openShowForm() {
  dbox.className = 'dialog show-form';
  const field = (label, input) => { const w = el('div'); w.append(el('label', '', label), input); return w; };
  const pin = el('input'); pin.type = 'password'; pin.placeholder = 'Owner PIN'; pin.autocomplete = 'off';
  const title = el('input'); title.type = 'text'; title.maxLength = 60; title.placeholder = 'Movie name'; title.value = showInfo ? showInfo.title : '';
  const when = el('input'); when.type = 'datetime-local';
  const d = new Date(showInfo ? showInfo.at : Date.now()); if (!showInfo) d.setHours(18, 0, 0, 0);
  when.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const file = el('input'); file.type = 'file'; file.accept = 'image/*';
  const btn = (cls, text, fn) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
  const send = async (payload) => {
    let r, j = {};
    try { r = await fetch('/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); j = await r.json().catch(() => ({})); }
    catch (_) { return toast('Could not reach the server'); }
    if (!r.ok) return toast(j.error || 'Could not save');
    toast(payload.clear ? 'Movie removed' : 'Movie saved');
    closeDialog(); loadShow();
  };
  const save = async () => {
    if (!title.value.trim() || !when.value) return toast('Add a movie name and a time');
    const body = { pin: pin.value, title: title.value, at: new Date(when.value).getTime() };
    try { if (file.files[0]) body.poster = await resizePoster(file.files[0]); } catch (_) { return toast('Could not read that picture'); }
    send(body);
  };
  dbox.replaceChildren(el('h3', '', "Tonight's movie"), el('p', '', 'Only the owner can change this. Enter your PIN.'),
    field('PIN', pin), field('Movie name', title), field('Starts at (your local time)', when), field('Poster picture', file),
    btn('btn primary', 'Save movie', save), btn('btn ghost', 'Remove movie', () => send({ pin: pin.value, clear: true })), btn('btn ghost', 'Cancel', closeDialog));
  dlg.classList.remove('hidden');
}
loadShow();
setInterval(loadShow, 60000);
setInterval(tickCount, 1000);

/* ============ invite + more menu ============ */
async function shareInvite() {
  const url = location.origin + '/r/' + S.code;
  if (isTouch && navigator.share) { try { await navigator.share({ title: 'Assi tussi, mera naam Jassi', text: 'Join my watch party', url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); }
  catch (_) { const t = el('textarea'); t.value = url; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (__) { /* ignore */ } t.remove(); }
  toast('Invite link copied');
}
$('#btn-copy').addEventListener('click', shareInvite);

$('#btn-more').addEventListener('click', (e) => {
  e.stopPropagation();
  const items = [{ icon: 'link', label: 'Invite a friend', run: shareInvite }];
  if (canShareScreen()) items.push({ icon: 'monitor-up', label: L.screenKind === 'screen' ? 'Stop sharing' : 'Share screen', run: startScreen });
  if (isHost()) items.push({ icon: 'clapperboard', label: L.screenKind === 'file' ? 'Stop the file' : 'Play a video file', run: pickFile });
  if (L.screen) qualityList(sourceHeight()).forEach((h) => items.push({ icon: S.quality === h ? 'check' : 'settings-2', label: `Quality ${qLabel(h)}`, run: () => setQuality(h) }));
  if (isHost()) items.push({ icon: S.chatLocked ? 'lock-open' : 'lock', label: S.chatLocked ? 'Open public chat' : 'Close public chat', run: () => socket.emit('host:chatLock', { locked: !S.chatLocked }) });
  openMenu(e.currentTarget, items);
});
$('#btn-quality').addEventListener('click', (e) => {
  e.stopPropagation();
  openMenu(e.currentTarget, qualityList(sourceHeight()).map((h) => ({ icon: S.quality === h ? 'check' : 'settings-2', label: `${qLabel(h)}${h >= 1080 ? ' (needs fast upload)' : ''}`, run: () => setQuality(h) })), 'Video quality');
});
// each viewer picks their own quality; the sharer's browser applies it for that viewer only
$('#btn-vq').addEventListener('click', (e) => {
  e.stopPropagation();
  const sh = S.sharer;
  if (!sh) return;
  const set = (h) => { S.viewQ = h; socket.emit('signal', { to: sh.id, data: { quality: h } }); renderControls(); };
  const list = qualityList(S.srcFrom === sh.id ? S.srcH : 0);
  openMenu(e.currentTarget, [{ icon: S.viewQ ? 'settings-2' : 'check', label: 'Auto', run: () => set(null) }, ...list.map((h) => ({ icon: S.viewQ === h ? 'check' : 'settings-2', label: qLabel(h), run: () => set(h) }))], 'Video quality');
});

/* ============ control wiring ============ */
$('#btn-mic').addEventListener('click', toggleMic);
$('#btn-cam').addEventListener('click', toggleCam);
$('#btn-share').addEventListener('click', startScreen);
$('#btn-file').addEventListener('click', pickFile);
$('#empty-share').addEventListener('click', startScreen);
$('#empty-file').addEventListener('click', pickFile);

/* ============ movie mode ============ */
let uiTimer;
function setMovie(on) {
  document.body.classList.toggle('movie', on);
  const holder = $('#btn-movie-stage .ic');
  if (holder) holder.innerHTML = ICONS[on ? 'shrink' : 'expand'];
  const b = $('#btn-movie .ic'); if (b) b.innerHTML = ICONS[on ? 'shrink' : 'expand'];
  if (on) {
    const root = document.documentElement;
    if (root.requestFullscreen) root.requestFullscreen().then(() => { try { screen.orientation.lock('landscape').catch(() => {}); } catch (_) { /* ignore */ } }).catch(() => {});
  } else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  renderControls();
}
const toggleMovie = () => setMovie(!document.body.classList.contains('movie'));
$('#btn-movie').addEventListener('click', toggleMovie);
$('#btn-movie-stage').addEventListener('click', (e) => { e.stopPropagation(); toggleMovie(); });
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('movie')) setMovie(false); });
$('#stage').addEventListener('click', () => {
  document.body.classList.add('show-ui');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(() => document.body.classList.remove('show-ui'), 3500);
});

/* the page never scrolls sideways, but keep tile audio alive if a tab is backgrounded */
document.addEventListener('visibilitychange', () => { if (!document.hidden) tiles.forEach((t) => t.video.srcObject && t.video.play().catch(() => {})); });

// test hook (no effect for normal use)
window.__jassi = { S, L, peers };
})();
