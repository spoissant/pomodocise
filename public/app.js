'use strict';
// Pomodocise front end. Same timer, tomato and sounds as the proof of concept;
// data now lives in SQLite on the local server (see /api in src/server.js).

const host = {
  notify(title, body) { try { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, silent: true }); } catch {} },
  setIcon() {},
};
const $ = (q) => document.querySelector(q);
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const DAY = 86400000;

/* ───────────── server sync ───────────── */
async function api(method, path, body) {
  const r = await fetch(`/api${path}`, {
    method, keepalive: method !== 'GET' && JSON.stringify(body ?? '').length < 60000,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) { const e = new Error((await r.json().catch(() => ({}))).error || r.statusText); e.status = r.status; throw e; }
  return r.status === 204 ? null : r.json();
}

// Writes go through an ordered queue: if the server is down they wait and retry, nothing is lost while the tab stays open.
const queue = [];
let flushing = false, offline = false;
function enqueue(method, path, body, key) {
  if (key) {
    const q = queue.find((x) => x.key === key && !x.inflight);
    if (q) { q.body = body; return flush(); }
  }
  queue.push({ method, path, body, key });
  flush();
}
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (queue.length) {
      const q = queue[0];
      q.inflight = true;
      try {
        await api(q.method, q.path, q.body);
        queue.shift();
        if (offline) { offline = false; renderBanner(); }
        if (q.key !== 'timer') bc?.postMessage({ type: 'changed', from: TAB });
      } catch (e) {
        q.inflight = false;
        if (e.status && e.status < 500) { console.warn('Dropped a write the server refused:', q, e.message); queue.shift(); continue; }
        if (!offline) { offline = true; renderBanner(); }
        setTimeout(flush, 4000);
        break;
      }
    }
  } finally { flushing = false; }
}
window.addEventListener('beforeunload', (e) => { if (queue.length) { e.preventDefault(); e.returnValue = ''; } });

const TAB = Math.random().toString(36).slice(2);
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('pomodocise') : null;

/* ───────────── data (filled from the server at start) ───────────── */
let settings = null;      // see src/defaults.js
let exercises = [];       // { id, icon, name, unit: reps|sec, min, max, tip, gear, timed, label, enabled }
// log: one entry per break challenge { id, ts, exercise_id, name, icon, unit, timed, label, target, actual: number|null }
//      actual === null means "proposed but not logged yet" (you log it later from the journal)
let log = [];
let focusLog = [];        // timestamps of finished focus sessions

function applyState(st) {
  settings = st.settings;
  exercises = st.exercises;
  log = st.entries;
  focusLog = st.focus;
}

const saveEntry = (e) => enqueue('PUT', `/entries/${encodeURIComponent(e.id)}`, e);
const deleteEntry = (e) => enqueue('DELETE', `/entries/${encodeURIComponent(e.id)}`);

/* ───────────── exercises ───────────── */
const UNIT = { reps: 'reps', sec: 's' };
const ul = (x) => x.label || UNIT[x.unit] || x.unit;
// time-trials: fixed task, the amount is a TIME shown as m:ss, and faster is better
const isTimed = (x) => !!x.timed;
const clock = (sec) => { const r = Math.round(sec); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
function parseAmount(str) {                          // "2:25" → 145,  "145" → 145
  const m = /^\s*(\d+):(\d{1,2})\s*$/.exec(String(str));
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number(String(str).replace(',', '.'));
}
const amountText = (x, n) => isTimed(x) ? clock(n) : `${n} ${ul(x)}`;
const sameExercise = (e, c) => (e.exercise_id != null && c.id != null ? e.exercise_id === c.id : e.name === c.name) && e.unit === c.unit;

// Aim a notch above what you actually did lately (average of your last 5 logged sets of this exercise).
// Each past set is capped at 2× its own target so a typo can't wreck your targets.
function personalTarget(c) {
  const hist = log.filter((e) => sameExercise(e, c) && e.actual > 0).sort((a, b) => b.ts - a.ts).slice(0, 5);
  if (!hist.length) return null;
  const timed = isTimed(c);
  const val = (e) => { const t = e.target || e.actual; return timed ? Math.min(Math.max(e.actual, t * 0.5), t * 2) : Math.min(e.actual, t * 2); };
  const avg = hist.reduce((t, e) => t + val(e), 0) / hist.length;
  if (timed) {                                       // faster is better: aim ~3 % quicker, at least 1 s
    let t = Math.round(avg * 0.97);
    if (t >= avg) t = Math.ceil(avg) - 1;
    return { amount: Math.max(1, t), avg: Math.round(avg * 10) / 10, n: hist.length };
  }
  const step = c.unit === 'sec' ? (avg >= 30 ? 5 : 1) : (avg >= 50 ? 5 : 1);
  let t = Math.round((avg * 1.1) / step) * step;                 // about +10 %
  if (t <= avg) t = Math.ceil((avg + 0.001) / step) * step;      // …and always at least one notch above
  return { amount: t, avg: Math.round(avg * 10) / 10, n: hist.length };
}

const exercisePool = () => exercises.filter((x) => x.enabled && (settings.equipment || !x.gear));
function pickChallenge(previousName) {
  const pool = exercisePool();
  if (!pool.length) return null;
  let c;
  do { c = pool[rand(0, pool.length - 1)]; } while (c.name === previousName && pool.length > 1);
  const mine = personalTarget(c);
  return { ...c, amount: mine ? mine.amount : rand(c.min, c.max), basis: mine };
}

const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };

/* ───────────── daily schedule ───────────── */
const hm = (t) => t.split(':').map(Number);
function windowOn(date) {
  const [h, m] = hm(settings.startTime), [eh, em] = hm(settings.endTime);
  const a = new Date(date); a.setHours(h, m, 0, 0);
  const b = new Date(date); b.setHours(eh, em, 0, 0);
  return { start: a.getTime(), end: b.getTime(), on: settings.days.includes(a.getDay()) };
}
function inWindow(now = Date.now()) { const w = windowOn(new Date(now)); return w.on && now >= w.start && now < w.end; }
function nextWindowStart(after = Date.now()) {
  for (let i = 0; i <= 7; i++) {
    const d = new Date(after); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + i);
    const w = windowOn(d);
    if (w.on && w.start > after) return w.start;
  }
  return null;
}

/* ───────────── timer state ───────────── */
// phase: idle | waiting | focus | break.  Times are absolute timestamps so that
// sleeping laptops / throttled timers can't make the countdown drift, and so the
// state can be saved on the server and picked up again after a reload.
const s = { phase: 'idle', paused: false, endsAt: 0, startAt: 0, remaining: 0, total: 1, cycle: 0, long: false,
            challenge: null, entry: null, hold: null, watch: null, beepSec: 0 };
let active = false;    // only one tab runs the timer (see the lock at the bottom)

function saveTimer() {
  if (!active) return;
  const { phase, paused, endsAt, startAt, remaining, total, cycle, long, challenge } = s;
  enqueue('PUT', '/timer', { phase, paused, endsAt, startAt, remaining, total, cycle, long, challenge, entryId: s.entry ? s.entry.id : null, savedAt: Date.now() }, 'timer');
}

const longEvery = () => settings.longEvery || 0;

function beginFocus(fresh = false) {
  if (fresh || s.phase === 'idle' || s.phase === 'waiting') s.cycle = 0;
  s.phase = 'focus'; s.paused = false; s.challenge = null; s.entry = null; s.long = false; stopHold();
  s.total = settings.focusMin * 60000;
  s.endsAt = Date.now() + s.total;
  saveTimer();
}

function newChallenge() {
  const c = pickChallenge(s.challenge && s.challenge.name);
  s.challenge = c;
  if (!c) { s.entry = null; return; }
  s.entry = { id: `${Date.now()}-${rand(1000, 9999)}`, ts: Date.now(), exercise_id: c.id, name: c.name, icon: c.icon,
              unit: c.unit, timed: !!c.timed, label: c.label || null, target: c.amount, actual: null };
  log.push(s.entry); saveEntry(s.entry);
}

function recordFocus(at) {
  focusLog.push(at);
  enqueue('POST', '/focus', { ts: at, minutes: Math.round(s.total / 60000) });
  s.cycle++;
}

// countFocus=false: a break you start yourself (e.g. after a long meeting) isn't a finished focus session
function beginBreak(countFocus = true, focusEndedAt = Date.now()) {
  if (countFocus) recordFocus(focusEndedAt);
  s.long = countFocus && longEvery() > 0 && s.cycle % longEvery() === 0;
  s.phase = 'break'; s.paused = false; s.beepSec = 0; stopHold();
  s.total = (s.long ? settings.longBreakMin : settings.breakMin) * 60000;
  s.endsAt = Date.now() + s.total;
  newChallenge();
  saveTimer();
  playSound('break');
  if (countFocus) host.notify(s.long ? 'Long break! 🍅🍅' : 'Break time! 🍅', s.challenge ? `${s.challenge.icon} ${challengeText(s.challenge)}` : 'Get up and move.');
  if (!journal.hidden) renderJournal();
}

// The break is over. `away`: it ended while the app was closed, so don't start a focus nobody is there for.
function endBreak(away = false) {
  stopHold();
  if (settings.startMode === 'daily' && !inWindow()) {
    arm();
    if (!away) { host.notify('Done for today 🍅', 'See you at the next session.'); playSound('focus'); }
  } else if (settings.autoNext && !away) {
    beginFocus(); playSound('focus'); host.notify('Back to focus 🍅', 'Break is over.');
  } else {
    toIdle();
    if (!away) { host.notify('Break is over', 'Press Start when you are ready.'); playSound('focus'); }
  }
}

// one-off "start at" time
function schedule() {
  const [h, m] = hm(settings.startTime || '09:00');
  const t = new Date(); t.setHours(h, m, 0, 0);
  if (t.getTime() <= Date.now()) t.setDate(t.getDate() + 1); // already passed today → tomorrow
  wait(t.getTime());
}
// daily schedule: wait for the next work-day window
function arm() {
  const t = nextWindowStart();
  if (t === null) return toIdle();
  wait(t);
}
function wait(at) {
  s.phase = 'waiting'; s.paused = false; s.challenge = null; s.entry = null; s.cycle = 0; s.long = false; stopHold();
  s.startAt = at;
  saveTimer();
}
function toIdle() {
  s.phase = 'idle'; s.paused = false; s.challenge = null; s.entry = null; s.cycle = 0; s.long = false; stopHold();
  saveTimer();
}

function startPerSettings() {
  if (settings.startMode === 'at') schedule();
  else if (settings.startMode === 'daily') inWindow() ? beginFocus(true) : arm();
  else beginFocus(true);
}
// the Stop button: in daily mode it means "done for today", so the next work day starts by itself
function stop() { settings.startMode === 'daily' ? arm() : toIdle(); }

function togglePause() {
  if (!active || (s.phase !== 'focus' && s.phase !== 'break')) return;
  if (!s.paused) { s.remaining = Math.max(0, s.endsAt - Date.now()); s.paused = true; }
  else { s.endsAt = Date.now() + s.remaining; s.paused = false; }
  saveTimer();
  render();
}

function tick() {
  if (!active) return;
  const now = Date.now();
  if (s.phase === 'waiting' && now >= s.startAt) { beginFocus(true); playSound('focus'); host.notify('Time to focus 🍅', `${settings.focusMin} minutes, go!`); }
  else if ((s.phase === 'focus' || s.phase === 'break') && !s.paused && now >= s.endsAt) {
    if (s.phase === 'focus') beginBreak();
    else endBreak();
  }
  if (s.phase === 'break' && !s.paused) {
    const sec = Math.ceil((s.endsAt - now) / 1000);
    if (sec >= 1 && sec <= 3 && s.beepSec !== sec) { s.beepSec = sec; playSound('tick'); }
  }
  render();
}

// Pick up a timer saved on the server (after a reload, or a closed tab).
function restore(t) {
  const now = Date.now();
  if (!t || !['waiting', 'focus', 'break'].includes(t.phase)) { settings.startMode === 'daily' ? arm() : toIdle(); return; }
  Object.assign(s, {
    phase: t.phase, paused: !!t.paused, endsAt: +t.endsAt || 0, startAt: +t.startAt || 0, remaining: +t.remaining || 0,
    total: +t.total || 1, cycle: +t.cycle || 0, long: !!t.long, challenge: t.challenge || null, beepSec: 0,
  });
  s.entry = t.entryId ? log.find((e) => e.id === t.entryId) || null : null;
  if (s.phase === 'break' && !s.entry) s.challenge = null;
  if (s.paused) return;
  const HOUR = 3600000;
  if (s.phase === 'waiting' && now >= s.startAt) {
    if (settings.startMode === 'daily') inWindow(now) ? beginFocus(true) : arm();
    else if (now - s.startAt < HOUR) beginFocus(true);
    else toIdle();
  } else if (s.phase === 'focus' && now >= s.endsAt) {
    if (now - s.endsAt < HOUR) beginBreak(true, s.endsAt);   // you still deserve (and need) that break
    else { recordFocus(s.endsAt); endBreak(true); }
  } else if (s.phase === 'break' && now - s.endsAt > 60000) endBreak(true);
}
/* ───────────── sound ───────────── */
// Everything is synthesised with WebAudio, so there are no audio files to ship.
let audio, master;
function ac() {
  audio = audio || new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === 'suspended') audio.resume().catch(() => {});
  if (!master) {
    const comp = audio.createDynamicsCompressor();      // keeps the loud stuff from clipping
    master = audio.createGain(); master.gain.value = 0.6;
    master.connect(comp); comp.connect(audio.destination);
  }
  return audio;
}

// One note: pitch glides f → f2, optional wobble (vibrato) and low-pass filter.
function tone({ type = 'sine', f, f2, t = 0, dur = 0.3, vol = 0.3, attack = 0.01, vib = 0, vibHz = 6, lp = 0 }) {
  const a = ac(), t0 = a.currentTime + t;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  if (vib) {
    const l = a.createOscillator(), lg = a.createGain();
    l.frequency.value = vibHz; lg.gain.value = vib; l.connect(lg).connect(o.frequency);
    l.start(t0); l.stop(t0 + dur + 0.05);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
  g.gain.setValueAtTime(vol, t0 + Math.max(attack, dur * 0.7));
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node = o;
  if (lp) { const fl = a.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; o.connect(fl); node = fl; }
  node.connect(g).connect(master);
  o.start(t0); o.stop(t0 + dur + 0.05);
}

function noise({ t = 0, dur = 0.5, vol = 0.2, hp = 3000 }) {      // cymbal / whoosh
  const a = ac(), t0 = a.currentTime + t;
  const buf = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource(); src.buffer = buf;
  const fl = a.createBiquadFilter(); fl.type = 'highpass'; fl.frequency.value = hp;
  const g = a.createGain(); g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(fl).connect(g).connect(master); src.start(t0);
}

const boing = (t = 0) => {
  tone({ f: 180, f2: 800, t, dur: 0.14, vol: 0.4 });
  tone({ f: 800, f2: 140, t: t + 0.14, dur: 0.5, vol: 0.4, vib: 90, vibHz: 24 });
};

const SOUNDS = {
  // BWAAAP-BWAAAP-BWAAAAAAP
  airhorn() {
    [[0, 0.32], [0.42, 0.32], [0.84, 1.1]].forEach(([t, d]) =>
      [233, 277, 349, 466].forEach((f) => tone({ type: 'sawtooth', f, f2: f * 0.96, t, dur: d, vol: 0.16, attack: 0.015, lp: 2800 })));
    noise({ t: 0, dur: 0.15, vol: 0.12, hp: 1500 });
  },
  // emergency-vehicle siren, ×4
  siren() {
    for (let i = 0; i < 4; i++) {
      tone({ type: 'square', f: 600, f2: 1250, t: i * 0.5, dur: 0.25, vol: 0.27, attack: 0.005, lp: 3500 });
      tone({ type: 'square', f: 1250, f2: 600, t: i * 0.5 + 0.25, dur: 0.25, vol: 0.27, attack: 0.005, lp: 3500 });
    }
  },
  // DING-DING-DING-DING-DING-DING!  boxing round starts
  bell() {
    for (let i = 0; i < 7; i++) {
      tone({ type: 'triangle', f: 1760, t: i * 0.1, dur: 0.45, vol: 0.28, attack: 0.002 });
      tone({ type: 'sine', f: 3520, t: i * 0.1, dur: 0.25, vol: 0.1, attack: 0.002 });
    }
    tone({ type: 'triangle', f: 1760, t: 0.8, dur: 1.4, vol: 0.32, attack: 0.002 });
    noise({ t: 0.8, dur: 0.5, vol: 0.08, hp: 6000 });
  },
  // wheeeeEEEEE-BOING
  whistle() {
    tone({ f: 350, f2: 2200, dur: 0.7, vol: 0.3, vib: 25, vibHz: 9 });
    boing(0.72);
  },
  // da-da-da-da-DAAA! level start, back to focus
  powerup() {
    [392, 494, 587, 784, 988, 1175].forEach((f, i) =>
      tone({ type: 'square', f, t: i * 0.07, dur: 0.1, vol: 0.12, attack: 0.004, lp: 4500 }));
    tone({ type: 'sawtooth', f: 200, f2: 1400, t: 0, dur: 0.42, vol: 0.05, lp: 2500 });
    [392, 494, 587, 784].forEach((f) => tone({ type: 'sawtooth', f, t: 0.45, dur: 0.7, vol: 0.1, attack: 0.01, lp: 3200 }));
    tone({ type: 'square', f: 1568, t: 0.45, dur: 0.5, vol: 0.07, lp: 4000 });
    noise({ t: 0.45, dur: 0.35, vol: 0.07, hp: 6000 });
  },
  // victory fanfare, you did it
  fanfare() {
    [[523, 0], [659, 0.11], [784, 0.22], [1047, 0.33]].forEach(([f, t]) =>
      tone({ type: 'square', f, t, dur: 0.12, vol: 0.13, attack: 0.005, lp: 4000 }));
    [523, 659, 784, 1047].forEach((f) => tone({ type: 'sawtooth', f, t: 0.5, dur: 0.9, vol: 0.1, lp: 3000 }));
    noise({ t: 0.5, dur: 0.9, vol: 0.14, hp: 5000 });
  },
  swap() { boing(); },
  tick() { tone({ type: 'square', f: 1000, t: 0, dur: 0.12, vol: 0.14, attack: 0.003, lp: 3000 }); },
};
const BREAK_SOUNDS = ['airhorn', 'siren', 'bell', 'whistle'];

// the old polite chime
function gentle(kind) {
  (kind === 'break' ? [660, 880, 1100] : [880, 660]).forEach((f, i) =>
    tone({ f, t: i * 0.18, dur: 0.35, vol: 0.18, attack: 0.02 }));
}

// kinds: break · focus · log · swap · tick · timer
function playSound(kind, style = settings.soundStyle) {
  if (!settings.sound && style !== 'preview') return;
  try {
    if (style === 'gentle') { if (kind === 'break' || kind === 'focus' || kind === 'timer') gentle(kind === 'break' ? 'break' : 'focus'); return; }
    if (kind === 'break') SOUNDS[BREAK_SOUNDS[rand(0, BREAK_SOUNDS.length - 1)]]();
    else if (kind === 'focus') SOUNDS.powerup();
    else if (kind === 'log') SOUNDS.fanfare();
    else if (kind === 'timer') SOUNDS.bell();
    else if (SOUNDS[kind]) SOUNDS[kind]();
  } catch { /* audio is optional */ }
}

/* ───────────── challenge card ───────────── */
function stopHold() {
  if (s.hold) { clearInterval(s.hold.id); s.hold = null; }
  if (s.watch) { clearInterval(s.watch.id); s.watch = null; }
}

// stopwatch for time-trials (rowing): start, row, stop → your time lands in the box
function toggleWatch() {
  if (s.watch) {
    const secs = (Date.now() - s.watch.start) / 1000;
    clearInterval(s.watch.id); s.watch = null;
    $('#c-actual').value = clock(secs);
    playSound('timer');
  } else s.watch = { start: Date.now(), id: setInterval(renderChallenge, 250) };
  renderChallenge();
}

function startHold() {
  if (!s.challenge || s.challenge.unit !== 'sec' || s.hold) return;
  const end = Date.now() + s.challenge.amount * 1000;
  s.hold = { end, id: setInterval(() => {
    if (Date.now() >= end) { stopHold(); playSound('timer'); }
    renderChallenge();
  }, 250) };
  renderChallenge();
}

function challengeText(c) { return isTimed(c) ? `${c.name} in ${clock(c.amount)}` : `${c.name} · ${c.amount} ${ul(c)}`; }

let shownKey = '';
function renderChallenge() {
  const box = $('#challenge');
  const c = s.phase === 'break' ? s.challenge : null;
  box.hidden = !c || !s.entry;
  if (box.hidden) return;
  const logged = s.entry.actual !== null;
  box.classList.toggle('done', logged);
  $('#c-label').textContent = s.long ? 'Long break challenge' : 'Break challenge';
  $('#c-icon').textContent = c.icon;
  $('#c-text').textContent = challengeText(c);
  $('#c-tip').textContent = logged ? `Logged ${amountText(c, s.entry.actual)} 🎉` : c.tip;
  $('#c-unit').textContent = isTimed(c) ? 'm:ss' : ul(c);
  $('#c-basis').textContent = logged ? '' : c.basis
    ? `📈 Your average: ${isTimed(c) ? clock(c.basis.avg) : c.basis.avg} (last ${c.basis.n}) → aiming a bit ${isTimed(c) ? 'faster' : 'higher'}`
    : '🆕 First time: I\'ll adapt to you once you\'ve logged a few';
  const key = `${s.entry.id}|${c.name}|${c.amount}`;
  if (key !== shownKey) { shownKey = key; $('#c-actual').value = isTimed(c) ? clock(c.amount) : c.amount; }   // don't clobber what you're typing
  const hold = $('#c-hold');
  hold.hidden = c.unit !== 'sec' || logged;
  if (!hold.hidden) {
    if (isTimed(c)) { hold.textContent = s.watch ? `⏹ Stop · ${clock((Date.now() - s.watch.start) / 1000)}` : '⏱ Start stopwatch'; hold.disabled = false; }
    else {
      hold.textContent = s.hold ? `${Math.max(0, Math.ceil((s.hold.end - Date.now()) / 1000))} s…` : `▶ Start ${c.amount}s timer`;
      hold.disabled = !!s.hold;
    }
  }
  $('#c-actual').disabled = $('#c-done').disabled = logged;
  $('#c-swap').hidden = logged;
  $('#c-more').hidden = !logged;
}

function logEntry(entry, value) {
  const n = Math.round(parseAmount(value));
  if (!Number.isFinite(n) || n < 0) return false;
  if (n === 0) { log = log.filter((e) => e !== entry); deleteEntry(entry); }      // "I didn't do it" → drop the entry
  else { entry.actual = n; saveEntry(entry); }
  return true;
}

/* ───────────── rendering ───────────── */
const RING = 590.6;
function fmt(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const mm = String(m).padStart(2, '0'), ss = String(sec).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
/* ───────────── live icon: progress ring + minutes left ───────────── */
// Drawn on a canvas, and used as the browser-tab icon and (in the desktop app) the taskbar / dock icon.
function iconLabel(ms) {
  if (ms < 60000) return `${Math.max(0, Math.ceil(ms / 1000))}s`;
  const m = Math.ceil(ms / 60000);
  return m >= 100 ? `${Math.ceil(ms / 3600000)}h` : String(m);
}

function drawIcon(label, frac, mood) {
  const S = 128, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d'), mid = S / 2;
  const ringCol = mood === 'break' ? '#3ddc84' : mood === 'paused' ? '#9aa0a6' : '#ffc233';
  // ring: track + progress (starts at 12 o'clock, like the one around the tomato)
  x.lineWidth = 13; x.lineCap = 'round';
  x.strokeStyle = 'rgba(140,140,140,.4)'; x.beginPath(); x.arc(mid, mid, 56, 0, Math.PI * 2); x.stroke();
  if (frac > 0) {
    x.strokeStyle = ringCol; x.beginPath();
    x.arc(mid, mid, 56, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac)); x.stroke();
  }
  // tomato
  const g = x.createRadialGradient(50, 50, 6, mid, mid + 4, 50);
  if (mood === 'paused') { g.addColorStop(0, '#c9a9a4'); g.addColorStop(1, '#6e504c'); }
  else { g.addColorStop(0, '#ff8a7a'); g.addColorStop(.55, '#e5382b'); g.addColorStop(1, '#a91f17'); }
  x.fillStyle = g; x.beginPath(); x.ellipse(mid, mid + 6, 44, 39, 0, 0, Math.PI * 2); x.fill();
  // star-shaped green calyx + stub
  x.fillStyle = x.strokeStyle = mood === 'paused' ? '#6f8a6d' : '#46a83f';
  x.fill(new Path2D('M64 26 C50 20 34 24 24 38 C36 36 44 36 50 38 C46 43 44 48 44 54 C52 50 57 46 60 42 L64 54 L68 42 C71 46 76 50 84 54 C84 48 82 43 78 38 C84 36 92 36 104 38 C94 24 78 20 64 26Z'));
  x.lineWidth = 8; x.beginPath(); x.moveTo(64, 32); x.quadraticCurveTo(63, 22, 69, 15); x.stroke();
  // minutes left
  if (label) {
    x.font = `800 ${label.length > 2 ? 44 : 58}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.lineWidth = 9; x.lineJoin = 'round'; x.strokeStyle = 'rgba(60,10,6,.85)'; x.strokeText(label, mid, mid + 9);
    x.fillStyle = '#fff'; x.fillText(label, mid, mid + 9);
  }
  return c.toDataURL('image/png');
}

let iconKey = '';
function updateIcon(left, running, waiting) {
  const mood = s.paused ? 'paused' : s.phase;
  const label = running || waiting ? iconLabel(left) : '';
  const frac = running ? Math.min(1, Math.max(0, 1 - left / s.total)) : 0;
  const key = `${mood}|${label}|${Math.round(frac * 80)}`;               // redraw only when something visibly changes
  if (key === iconKey) return;
  iconKey = key;
  try {
    const url = drawIcon(label, frac, mood);
    const fav = document.getElementById('fav');
    if (fav) fav.href = url;
    host.setIcon(url);
  } catch { /* icon is a nicety */ }
}

function cycleText() {
  const L = longEvery();
  if (!L || (s.phase !== 'focus' && s.phase !== 'break')) return '';
  if (s.phase === 'break' && !s.cycle) return '';
  const done = s.phase === 'break' ? ((s.cycle - 1) % L) + 1 : s.cycle % L;
  const dots = '●'.repeat(done) + (s.phase === 'focus' ? '◐' : '') + '○'.repeat(Math.max(0, L - done - (s.phase === 'focus' ? 1 : 0)));
  const left = L - done - (s.phase === 'focus' ? 1 : 0);
  return `${dots} ${s.phase === 'break' && s.long ? 'long break 🎉' : s.phase === 'focus' && left === 0 ? 'long break next' : `long break in ${s.phase === 'focus' ? left + 1 : left}`}`;
}

function whenText(ts) {
  const d = new Date(ts), today = new Date();
  const days = Math.round((startOfDay(d) - startOfDay(today)) / DAY);
  const t = d.toTimeString().slice(0, 5);
  if (days === 0) return t;
  if (days === 1) return `${t} (tomorrow)`;
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${t}`;
}

function render() {
  if (!settings) return;
  const now = Date.now();
  const running = s.phase === 'focus' || s.phase === 'break';
  const left = s.phase === 'waiting' ? s.startAt - now
             : running ? (s.paused ? s.remaining : s.endsAt - now)
             : settings.focusMin * 60000;

  const app = $('#app');
  app.dataset.phase = s.phase;
  // on a break with the challenge still unlogged, the tomato is nervous until you log it
  const unlogged = s.phase === 'break' && !!s.entry && s.entry.actual === null;
  app.dataset.mood = s.paused ? 'paused' : unlogged ? 'nervous' : s.phase;

  $('#time').textContent = fmt(left);
  updateIcon(left, running, s.phase === 'waiting');
  $('#ring').style.strokeDashoffset = running ? RING * (1 - Math.min(1, Math.max(0, 1 - left / s.total))) : RING;

  let status = 'Ready to focus';
  if (s.phase === 'waiting') status = `Starts at ${whenText(s.startAt)}`;
  else if (s.phase === 'focus') status = s.paused ? 'Focus · paused' : 'Focus';
  else if (s.phase === 'break') status = `${s.long ? 'Long break' : 'Break'}${s.paused ? ' · paused' : ' · move!'}`;
  $('#status').textContent = status;
  $('#cycle').textContent = cycleText();

  const primary = $('#primary');
  if (s.phase === 'idle') primary.textContent = settings.startMode === 'at' ? `▶ Start at ${settings.startTime}` : settings.startMode === 'daily' && !inWindow() ? '▶ Arm schedule' : '▶ Start';
  else if (s.phase === 'waiting') primary.textContent = '▶ Start now';
  else primary.textContent = s.paused ? '▶ Resume' : '⏸ Pause';
  const idleish = s.phase === 'idle' || s.phase === 'waiting';
  $('#s-go').textContent = running ? 'Save' : 'Save & start';
  $('#stop').textContent = idleish ? '💪 Break' : '■ Stop';
  $('#stop').title = idleish ? 'Start with a break and a physical challenge'
    : settings.startMode === 'daily' ? 'Done for today: stop, and start again at the next work-day session' : 'Stop and reset';

  const d0 = startOfDay();
  const focusToday = focusLog.filter((t) => t >= d0).length;
  const loggedToday = log.filter((e) => e.ts >= d0 && e.actual !== null).length;
  const pending = pendingEntries().length;
  document.title = (s.phase === 'idle') ? '🍅 Pomodocise' : `${s.phase === 'break' ? '💪' : s.phase === 'waiting' ? '⏰' : '🍅'} ${fmt(left)}${s.paused ? ' ⏸' : ''}`;
  $('#stats').textContent = `🍅 ${focusToday} focus · 💪 ${loggedToday} logged today`;
  $('#jbtn').textContent = pending ? `📊 ${pending}` : '📊';
  $('#jbtn').title = pending ? `Journal — ${pending} challenge${pending > 1 ? 's' : ''} waiting to be logged` : 'Journal & summary';
  renderChallenge();
}

let otherTab = false;
function renderBanner() {
  const b = $('#banner');
  b.textContent = '';
  if (otherTab) {
    b.append('Pomodocise is running in another tab or window.');
    const btn = document.createElement('button'); btn.textContent = 'Use this tab instead';
    btn.addEventListener('click', () => takeLock(true));
    b.append(document.createElement('br'), btn);
  } else if (offline) b.append('⚠ Can\'t reach the Pomodocise server. Your changes are kept and will be saved when it\'s back (is "npm start" still running?).');
  b.hidden = !otherTab && !offline;
  $('#panel').inert = otherTab;
  $('#panel').style.opacity = otherTab ? '.5' : '';
}

/* ───────────── journal: log what you did + summaries ───────────── */
const journal = $('#journal');
let range = 'today';

const rangeStart = () => range === 'today' ? startOfDay() : startOfDay(Date.now() - (range === 'week' ? 6 : 29) * DAY);
const rangeTitle = () => range === 'today' ? 'Today' : range === 'week' ? 'Last 7 days' : 'Last 30 days';
const pendingEntries = () => log.filter((e) => e.actual === null && e !== s.entry);   // current break has its own card

function fmtTotal(g, n) {
  if (g.unit === 'sec') return n >= 60 ? `${n} s (${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')})` : `${n} s`;
  return `${n} ${ul(g)}`;
}

function sumLine(g) {          // [headline, detail] for one exercise row
  const avg = Math.round(g.total / g.count * 10) / 10;
  if (isTimed(g)) return [`best ${clock(g.best)}`, `${g.count}×${g.count > 1 ? ` · avg ${clock(avg)}` : ''}`];
  return [fmtTotal(g, g.total), `${g.count}×${g.count > 1 ? ` · avg ${avg} · best ${g.best}` : ''}`];
}

function summarize() {
  const from = rangeStart();
  const done = log.filter((e) => e.ts >= from && e.actual !== null).sort((a, b) => a.ts - b.ts);
  const groups = new Map();
  for (const e of done) {
    const k = `${e.exercise_id ?? `n:${e.name}`}|${e.unit}`;
    const g = groups.get(k) || { total: 0, count: 0, best: null };
    Object.assign(g, { icon: e.icon, name: e.name, unit: e.unit, timed: e.timed, label: e.label });   // latest name wins
    g.total += e.actual; g.count++; g.best = g.best === null ? e.actual : (isTimed(e) ? Math.min(g.best, e.actual) : Math.max(g.best, e.actual));
    groups.set(k, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { rows, sessions: done.length, focus: focusLog.filter((t) => t >= from).length };
}

function summaryText() {
  const { rows, sessions, focus } = summarize();
  const lines = [`🍅 Pomodocise summary — ${rangeTitle()}`, `${focus} focus session${focus === 1 ? '' : 's'} · ${sessions} challenge${sessions === 1 ? '' : 's'} logged`];
  for (const g of rows) { const [h, d] = sumLine(g); lines.push(`${g.icon} ${g.name}: ${h} (${d})`); }
  return lines.join('\n');
}

function el(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text !== undefined) x.textContent = text; return x; }

function renderJournal() {
  document.querySelectorAll('.j-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.range === range));

  // pending ("type in how it went")
  const pBox = $('#j-pending'); pBox.textContent = '';
  const pend = pendingEntries().sort((a, b) => b.ts - a.ts);
  if (pend.length) {
    pBox.append(el('div', 'j-h', 'To log — how did it go?'));
    for (const e of pend) {
      const row = el('div', 'j-row');
      const when = new Date(e.ts);
      const label = el('div', 'j-name', `${e.icon} ${e.name}`);
      label.append(el('small', '', ` · target ${isTimed(e) ? clock(e.target) : `${e.target} ${ul(e)}`} · ${when.toDateString() === new Date().toDateString() ? '' : when.toLocaleDateString([], { weekday: 'short' }) + ' '}${when.toTimeString().slice(0, 5)}`));
      const input = el('input', 'j-input'); input.type = 'text'; input.inputMode = 'numeric'; input.value = isTimed(e) ? clock(e.target) : e.target;
      const ok = el('button', 'good', '✓'); ok.title = 'Log this';
      const no = el('button', '', '✕'); no.title = "Didn't do it — remove";
      const submit = () => { if (logEntry(e, input.value)) { playSound('log'); renderJournal(); render(); } };
      ok.addEventListener('click', submit);
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') submit(); });
      no.addEventListener('click', () => { log = log.filter((x) => x !== e); deleteEntry(e); renderJournal(); render(); });
      row.append(label, input, el('span', 'j-unit', isTimed(e) ? 'm:ss' : ul(e)), ok, no);
      pBox.append(row);
    }
  }

  // summary
  const sBox = $('#j-summary'); sBox.textContent = '';
  const { rows, sessions, focus } = summarize();
  sBox.append(el('div', 'j-h', `${rangeTitle()} · ${focus} focus · ${sessions} logged`));
  if (!rows.length) sBox.append(el('div', 'j-empty', 'Nothing logged yet — finish a challenge and log it here or on the break card.'));
  for (const g of rows) {
    const r = el('div', 'j-sum');
    { const [h, d] = sumLine(g); r.append(el('span', 'j-name', `${g.icon} ${g.name}`), el('span', 'j-total', h), el('small', '', d)); }
    sBox.append(r);
  }
  $('#j-copy').disabled = !rows.length;
}

$('#jbtn').addEventListener('click', () => { journal.hidden = !journal.hidden; if (!journal.hidden) { $('#settings').hidden = true; renderJournal(); } });
document.querySelectorAll('.j-tabs button').forEach((b) => b.addEventListener('click', () => { range = b.dataset.range; renderJournal(); }));
$('#j-copy').addEventListener('click', async () => {
  const b = $('#j-copy');
  try { await navigator.clipboard.writeText(summaryText()); b.textContent = 'Copied ✓'; }
  catch { b.textContent = 'Copy failed — select the text instead'; }
  setTimeout(() => { b.textContent = 'Copy summary'; }, 2000);
});

/* ───────────── wiring ───────────── */
function unlock() {
  try { ac(); } catch { /* optional */ }
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch {}
}
// browsers only allow sound after you've clicked something on the page (matters after a reload)
['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, () => { try { ac(); } catch {} }, { once: true, capture: true }));

$('#primary').addEventListener('click', () => {
  unlock();
  if (s.phase === 'idle') startPerSettings();
  else if (s.phase === 'waiting') beginFocus(true);
  else togglePause();
  render();
});
$('#stop').addEventListener('click', () => {
  // when nothing is running this is "💪 Break": skip straight to a break + challenge
  if (s.phase === 'idle' || s.phase === 'waiting') { unlock(); beginBreak(false); } else stop();
  render();
});
document.addEventListener('keydown', (e) => {
  if (e.key === ' ' && !/^(INPUT|BUTTON|TEXTAREA|SELECT|A)$/.test(e.target.tagName)) { e.preventDefault(); togglePause(); }
});

function submitCard() {
  if (!s.entry || s.entry.actual !== null) return;
  if (logEntry(s.entry, $('#c-actual').value)) {
    stopHold();
    if (log.includes(s.entry)) playSound('log');
    else { s.entry = null; s.challenge = null; saveTimer(); }   // logged 0 → removed
    render(); if (!journal.hidden) renderJournal();
  }
}
$('#c-done').addEventListener('click', submitCard);
$('#c-actual').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitCard(); });
$('#c-swap').addEventListener('click', () => {
  const c = pickChallenge(s.challenge.name);
  if (!c) return;
  s.challenge = c;
  Object.assign(s.entry, { exercise_id: c.id, name: c.name, icon: c.icon, unit: c.unit, timed: !!c.timed, label: c.label || null, target: c.amount });
  saveEntry(s.entry); saveTimer(); stopHold(); playSound('swap'); render();
});
$('#c-more').addEventListener('click', () => { newChallenge(); saveTimer(); stopHold(); playSound('swap'); render(); });
$('#c-hold').addEventListener('click', () => (s.challenge && isTimed(s.challenge) ? toggleWatch() : startHold()));

// settings form
$('#s-preview').addEventListener('click', () => { unlock(); const st = $('#s-style').value; playSound('break', st); setTimeout(() => playSound('focus', st), 2200); });
const form = $('#settings');
const DAYNAMES = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAYTITLES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
for (const d of [1, 2, 3, 4, 5, 6, 0]) {
  const l = el('label'); l.title = DAYTITLES[d];
  const cb = el('input'); cb.type = 'checkbox'; cb.value = d; cb.name = 'day';
  l.append(cb, el('span', '', DAYNAMES[d]));
  $('#s-days').append(l);
}
const syncModeUi = () => { $('#s-daily').hidden = form.querySelector('input[name=mode]:checked')?.value !== 'daily'; };
form.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', syncModeUi));
// disabled as well as hidden, so an out-of-range number you can't see never blocks Save
const syncLongUi = () => { const off = !$('#s-longon').checked; $('#s-longbox').hidden = off; $('#s-long').disabled = $('#s-every').disabled = off; };
$('#s-longon').addEventListener('change', syncLongUi);
const clamp = (v, lo, hi, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };

function fillForm() {
  $('#s-focus').value = settings.focusMin;
  $('#s-break').value = settings.breakMin;
  $('#s-long').value = settings.longBreakMin;
  $('#s-every').value = settings.longEvery || 4;
  $('#s-longon').checked = settings.longEvery > 0;
  syncLongUi();
  $('#s-time').value = settings.startTime;
  $('#s-dstart').value = settings.startTime;
  $('#s-dend').value = settings.endTime;
  form.querySelectorAll('input[name=day]').forEach((cb) => { cb.checked = settings.days.includes(Number(cb.value)); });
  $('#s-auto').checked = settings.autoNext;
  $('#s-sound').checked = settings.sound;
  $('#s-style').value = settings.soundStyle;
  $('#s-equip').checked = settings.equipment;
  form.querySelector(`input[name=mode][value=${settings.startMode}]`).checked = true;
  syncModeUi();
}
$('#gear').addEventListener('click', () => { if (form.hidden) { fillForm(); journal.hidden = true; } form.hidden = !form.hidden; });
form.addEventListener('submit', (e) => {
  e.preventDefault();
  unlock();
  const mode = form.querySelector('input[name=mode]:checked').value;
  Object.assign(settings, {
    focusMin: clamp($('#s-focus').value, 1, 180, 25),
    breakMin: clamp($('#s-break').value, 1, 60, 5),
    longBreakMin: clamp($('#s-long').value, 1, 90, 15),
    longEvery: $('#s-longon').checked ? clamp($('#s-every').value, 1, 12, 4) : 0,
    startMode: mode,
    startTime: (mode === 'daily' ? $('#s-dstart').value : $('#s-time').value) || settings.startTime,
    endTime: $('#s-dend').value || settings.endTime,
    days: [...form.querySelectorAll('input[name=day]:checked')].map((cb) => Number(cb.value)),
    autoNext: $('#s-auto').checked,
    sound: $('#s-sound').checked,
    soundStyle: $('#s-style').value,
    equipment: $('#s-equip').checked,
  });
  if (settings.endTime <= settings.startTime) settings.endTime = '23:59';
  enqueue('PUT', '/settings', settings, 'settings');
  form.hidden = true;
  // a running or paused timer is left alone: new durations apply from the next focus or break
  if (s.phase !== 'focus' && s.phase !== 'break') startPerSettings();
  render();
});

/* ───────────── start-up ───────────── */
async function loadState() {
  for (let i = 0; ; i++) {
    try { return await api('GET', '/state'); }
    catch (e) {
      offline = true; renderBanner();
      $('#status').textContent = 'Waiting for the server…';
      await new Promise((r) => setTimeout(r, Math.min(10000, 1000 * 2 ** i)));
    }
  }
}

async function activate() {
  const st = await loadState();
  offline = false; otherTab = false;
  applyState(st);
  active = true;
  restore(st.timer);
  renderBanner();
  render();
  if (!journal.hidden) renderJournal();
}

function deactivate() {
  active = false; otherTab = true; stopHold();
  renderBanner(); render();
}

// Only one tab runs the timer, so two open tabs can't both start breaks and log twice.
const LOCK = 'pomodocise-timer';
function takeLock(steal = false) {
  if (!navigator.locks) return activate();
  navigator.locks.request(LOCK, steal ? { steal: true } : { ifAvailable: true }, async (lock) => {
    if (!lock) { deactivate(); return; }
    await activate();
    return new Promise(() => {});           // hold the lock while this tab is open
  }).catch((e) => { if (e.name === 'AbortError') deactivate(); });
}

// Another tab (e.g. the Manage page) changed data: reload it, keep the running timer as is.
bc?.addEventListener('message', async (ev) => {
  if (ev.data?.from === TAB || ev.data?.type !== 'changed' || queue.length) return;
  try {
    const st = await api('GET', '/state');
    const entryId = s.entry && s.entry.id;
    applyState(st);
    if (active && entryId) { s.entry = log.find((e) => e.id === entryId) || null; if (!s.entry && s.phase === 'break') s.challenge = null; }
    render(); if (!journal.hidden) renderJournal();
    if (!form.hidden) fillForm();
  } catch { /* next change will retry */ }
});

takeLock();
try {
  const w = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),250)'], { type: 'text/javascript' })));
  w.onmessage = tick;
} catch { setInterval(tick, 250); }

// test hook (used by the automated check, harmless otherwise)
window.__pomo = { s, tick, beginBreak, clock, parseAmount, personalTarget, restore, nextWindowStart, inWindow,
  get settings() { return settings; }, get log() { return log; }, get exercises() { return exercises; }, get queue() { return queue; }, summaryText };
