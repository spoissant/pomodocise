import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';

let app, base, dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pomodocise-test-'));
  app = createApp({ dbFile: path.join(dir, 'test.db'), backupDir: path.join(dir, 'backups'), log: () => {} });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${app.server.address().port}/api`;
});
after(async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = async (method, p, body, headers = {}) => {
  const r = await fetch(base + p, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text && r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};

test('first run seeds settings and exercises', async () => {
  const { status, body } = await call('GET', '/state');
  assert.equal(status, 200);
  assert.equal(body.settings.focusMin, 25);
  assert.equal(body.settings.longEvery, 4);
  assert.equal(body.exercises.length, 26);
  assert.ok(body.exercises.find((x) => x.name === 'Rowing 500 m').timed);
  assert.equal(body.timer, null);
});

test('settings are validated', async () => {
  const { body } = await call('PUT', '/settings', { focusMin: 999, startMode: 'daily', startTime: '10:00', endTime: '09:00', days: [1, 1, 9, 3] });
  assert.equal(body.focusMin, 180);
  assert.equal(body.startMode, 'daily');
  assert.equal(body.endTime, '23:59');
  assert.deepEqual(body.days, [1, 3]);
  assert.equal(body.breakMin, 5); // untouched keys keep their value
});

test('timer state survives a round trip', async () => {
  const t = { phase: 'focus', paused: false, endsAt: Date.now() + 60000, total: 1500000, cycle: 2 };
  await call('PUT', '/timer', t);
  const { body } = await call('GET', '/state');
  assert.deepEqual(body.timer, t);
});

test('entries: create, log, delete', async () => {
  const ex = (await call('GET', '/exercises')).body[0];
  const e = { ts: Date.now(), exercise_id: ex.id, name: ex.name, icon: ex.icon, unit: ex.unit, target: 12, actual: null };
  let r = await call('PUT', '/entries/abc-1', e);
  assert.equal(r.status, 200);
  assert.equal(r.body.actual, null);
  r = await call('PUT', '/entries/abc-1', { actual: 14 });
  assert.equal(r.body.actual, 14);
  assert.equal(r.body.target, 12);
  const st = (await call('GET', '/state')).body;
  assert.equal(st.entries.find((x) => x.id === 'abc-1').actual, 14);
  r = await call('DELETE', '/entries/abc-1');
  assert.equal(r.status, 204);
  assert.equal((await call('GET', '/state')).body.entries.length, 0);
});

test('exercises: add, edit, delete keeps history', async () => {
  let r = await call('POST', '/exercises', { name: 'Kettlebell swings', icon: '🔔', unit: 'reps', min: 20, max: 10, gear: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.min, 10); // min/max swapped into order
  const id = r.body.id;
  r = await call('PUT', `/exercises/${id}`, { max: 30, enabled: false });
  assert.equal(r.body.max, 30);
  assert.equal(r.body.enabled, false);
  await call('PUT', '/entries/kb-1', { ts: Date.now(), exercise_id: id, name: 'Kettlebell swings', icon: '🔔', unit: 'reps', target: 20, actual: 22 });
  await call('DELETE', `/exercises/${id}`);
  const st = (await call('GET', '/state')).body;
  const e = st.entries.find((x) => x.id === 'kb-1');
  assert.equal(e.exercise_id, null);
  assert.equal(e.name, 'Kettlebell swings');
  assert.equal((await call('POST', '/exercises', { name: '' })).status, 400);
});

test('focus sessions are not double counted', async () => {
  await call('POST', '/focus', { ts: 1000, minutes: 25 });
  await call('POST', '/focus', { ts: 1000, minutes: 25 });
  const csv = (await call('GET', '/export/focus.csv')).body;
  assert.equal(csv.trim().split('\n').length, 2);
});

test('imports the proof of concept localStorage', async () => {
  const now = Date.now();
  const poc = {
    'tomato.settings': JSON.stringify({ focusMin: 30, breakMin: 6, startMode: 'now', soundStyle: 'gentle' }),
    'tomato.log': JSON.stringify([
      { id: `${now}-1111`, ts: now - 5000, name: 'Push-ups', icon: '💪', unit: 'reps', target: 10, actual: 12 },
      { id: `${now}-2222`, ts: now - 4000, name: 'Rowing 500 m', icon: '🚣', unit: 'sec', target: 160, actual: 155 },
      { id: `${now}-3333`, ts: now - 3000, name: 'Squats', icon: '🏋️', unit: 'reps', target: 20, actual: null },
    ]),
    'tomato.focus': JSON.stringify([now - 9000, now - 6000]),
  };
  let r = await call('POST', '/import', poc);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.imported, { exercises: 0, entries: 3, focus: 2 });
  r = await call('POST', '/import', poc); // again: merge must not duplicate
  const st = (await call('GET', '/state')).body;
  assert.equal(st.entries.filter((e) => String(e.id).startsWith(String(now))).length, 3);
  assert.equal(st.focus.filter((t) => t > now - 10000).length, 2);
  const row = st.entries.find((e) => e.name === 'Rowing 500 m');
  assert.equal(row.timed, true);
  assert.ok(row.exercise_id);
  assert.equal(st.settings.focusMin, 30);
  assert.equal(st.settings.soundStyle, 'gentle');
  assert.ok((await call('GET', '/backups')).body.backups.length >= 1); // backup made before import
});

test('export → replace import round trip', async () => {
  const exp = (await call('GET', '/export.json')).body;
  assert.equal(exp.app, 'pomodocise');
  await call('PUT', '/entries/junk-1', { ts: Date.now(), name: 'Junk', icon: 'x', unit: 'reps', target: 1, actual: 1 });
  const r = await call('POST', '/import?mode=replace', exp);
  assert.equal(r.status, 200);
  const st = (await call('GET', '/state')).body;
  assert.ok(!st.entries.find((e) => e.id === 'junk-1'));
  assert.equal(st.entries.length, exp.entries.length);
  assert.equal(st.exercises.length, exp.exercises.length);
  const csv = (await call('GET', '/export/entries.csv')).body;
  assert.match(csv, /^date,time,exercise,unit,target,actual,timed\n/);
});

test('backups', async () => {
  const r = await call('POST', '/backups');
  assert.equal(r.status, 200);
  assert.match(r.body.created, /^pomodocise-.*\.db$/);
  const dl = await fetch(`${base}/backups/${r.body.created}`);
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
});

test('refuses cross-site writes and foreign hosts', async () => {
  assert.equal((await call('PUT', '/settings', { focusMin: 1 }, { Origin: 'https://evil.example' })).status, 403);
  const { port } = app.server.address();
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/state', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(status, 403);
  const form = await fetch(base + '/settings', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(form.status, 415);
});
