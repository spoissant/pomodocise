// SQLite storage (Node's built-in node:sqlite, so there is nothing to compile).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, DEFAULT_EXERCISES, cleanSettings, cleanExercise } from './defaults.js';

const MIGRATIONS = [
  // 1: initial schema
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE exercises (
    id INTEGER PRIMARY KEY,
    icon TEXT NOT NULL, name TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (unit IN ('reps','sec')),
    min INTEGER NOT NULL, max INTEGER NOT NULL,
    tip TEXT NOT NULL DEFAULT '',
    gear INTEGER NOT NULL DEFAULT 0, timed INTEGER NOT NULL DEFAULT 0,
    label TEXT, enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
  );
  -- one row per break challenge; actual NULL = proposed but not logged yet
  -- name/icon/unit/timed/label are a snapshot, so history survives renaming or deleting an exercise
  CREATE TABLE entries (
    id TEXT PRIMARY KEY, ts INTEGER NOT NULL,
    exercise_id INTEGER REFERENCES exercises(id) ON DELETE SET NULL,
    name TEXT NOT NULL, icon TEXT NOT NULL, unit TEXT NOT NULL,
    timed INTEGER NOT NULL DEFAULT 0, label TEXT,
    target INTEGER NOT NULL, actual INTEGER
  );
  CREATE INDEX entries_ts ON entries(ts);
  CREATE INDEX entries_ex ON entries(exercise_id, ts);
  CREATE TABLE focus_sessions (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL UNIQUE, minutes INTEGER);
  `,
];

const bool = (r) => r && { ...r, gear: !!r.gear, timed: !!r.timed, enabled: r.enabled === undefined ? undefined : !!r.enabled };
const plain = (r) => (r ? { ...r } : r);
const entryOut = (r) => r && { ...r, timed: !!r.timed };
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

export function openStore(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');

  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  const tx = (fn) => (...a) => {
    db.exec('BEGIN');
    try { const r = fn(...a); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  const getMeta = (k, d) => { const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(k); return r ? JSON.parse(r.value) : d; };
  const setMeta = (k, v) => db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

  const insertExercise = (x, sort) => {
    const e = cleanExercise(x);
    const r = db.prepare(`INSERT INTO exercises (icon, name, unit, min, max, tip, gear, timed, label, enabled, sort)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(e.icon, e.name, e.unit, e.min, e.max, e.tip, e.gear, e.timed, e.label, e.enabled, sort);
    return Number(r.lastInsertRowid);
  };

  // first run: seed the starter exercises
  if (!getMeta('seeded', false)) {
    tx(() => {
      DEFAULT_EXERCISES.forEach((x, i) => insertExercise(x, i));
      setMeta('settings', DEFAULT_SETTINGS);
      setMeta('seeded', true);
    })();
  }

  const store = {
    db,
    file,
    close: () => { try { db.close(); } catch { /* already closed */ } },

    /* settings & timer */
    getSettings: () => cleanSettings(getMeta('settings', {})),
    saveSettings: (s) => { const v = cleanSettings(s, store.getSettings()); setMeta('settings', v); return v; },
    getTimer: () => getMeta('timer', null),
    saveTimer: (t) => { setMeta('timer', t && typeof t === 'object' ? t : null); return store.getTimer(); },

    /* exercises */
    listExercises: () => db.prepare('SELECT * FROM exercises ORDER BY sort, id').all().map(bool),
    getExercise: (id) => bool(db.prepare('SELECT * FROM exercises WHERE id = ?').get(id)),
    addExercise: (x) => {
      const max = db.prepare('SELECT COALESCE(MAX(sort), -1) m FROM exercises').get().m;
      return store.getExercise(insertExercise(x, max + 1));
    },
    updateExercise: (id, x) => {
      const cur = store.getExercise(id);
      if (!cur) throw httpErr(404, 'No such exercise');
      const e = cleanExercise(x, cur);
      db.prepare(`UPDATE exercises SET icon=?, name=?, unit=?, min=?, max=?, tip=?, gear=?, timed=?, label=?, enabled=?, sort=COALESCE(?, sort) WHERE id=?`)
        .run(e.icon, e.name, e.unit, e.min, e.max, e.tip, e.gear, e.timed, e.label, e.enabled, Number.isInteger(x.sort) ? x.sort : null, id);
      return store.getExercise(id);
    },
    deleteExercise: (id) => { db.prepare('DELETE FROM exercises WHERE id = ?').run(id); },
    resetExercises: tx(() => {
      // put back any starter exercise that's missing (by name); never deletes your own
      const have = new Set(db.prepare('SELECT name FROM exercises').all().map((r) => r.name.toLowerCase()));
      let max = db.prepare('SELECT COALESCE(MAX(sort), -1) m FROM exercises').get().m;
      let added = 0;
      for (const x of DEFAULT_EXERCISES) if (!have.has(x.name.toLowerCase())) { insertExercise(x, ++max); added++; }
      return added;
    }),

    /* entries */
    listEntries: ({ from = 0, to = 8.64e15, limit = 5000 } = {}) =>
      db.prepare('SELECT * FROM entries WHERE ts >= ? AND ts < ? ORDER BY ts DESC LIMIT ?').all(from, to, limit).map(entryOut),
    pendingEntries: () => db.prepare('SELECT * FROM entries WHERE actual IS NULL ORDER BY ts DESC').all().map(entryOut),
    getEntry: (id) => entryOut(db.prepare('SELECT * FROM entries WHERE id = ?').get(id)),
    upsertEntry: (e) => {
      const id = String(e.id ?? '').slice(0, 64);
      if (!id) throw httpErr(400, 'Entry needs an id');
      const cur = store.getEntry(id) || {};
      const v = { ...cur, ...e };
      const num = (n) => (n === null || n === undefined || n === '' ? null : Math.max(0, Math.round(Number(n))));
      const ts = Number(v.ts) || Date.now();
      const target = num(v.target);
      if (!v.name || target === null || !Number.isFinite(target)) throw httpErr(400, 'Entry needs a name and a target');
      let exId = v.exercise_id ?? null;
      if (exId !== null && !store.getExercise(exId)) exId = null;
      db.prepare(`INSERT INTO entries (id, ts, exercise_id, name, icon, unit, timed, label, target, actual) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET ts=excluded.ts, exercise_id=excluded.exercise_id, name=excluded.name, icon=excluded.icon, unit=excluded.unit,
        timed=excluded.timed, label=excluded.label, target=excluded.target, actual=excluded.actual`)
        .run(id, ts, exId, String(v.name).slice(0, 80), String(v.icon || '🏃').slice(0, 16), v.unit === 'sec' ? 'sec' : 'reps',
          v.timed ? 1 : 0, v.label ? String(v.label).slice(0, 20) : null, target, num(v.actual));
      return store.getEntry(id);
    },
    deleteEntry: (id) => { db.prepare('DELETE FROM entries WHERE id = ?').run(String(id)); },

    /* focus sessions */
    listFocus: ({ from = 0, to = 8.64e15 } = {}) => db.prepare('SELECT ts, minutes FROM focus_sessions WHERE ts >= ? AND ts < ? ORDER BY ts').all(from, to).map(plain),
    addFocus: ({ ts, minutes }) => {
      const t = Math.round(Number(ts)) || Date.now();
      db.prepare('INSERT OR IGNORE INTO focus_sessions (ts, minutes) VALUES (?, ?)').run(t, minutes == null ? null : Math.round(Number(minutes)) || null);
      return { ts: t };
    },

    /* export / import */
    exportAll: () => ({
      app: 'pomodocise', format: 1, exportedAt: new Date().toISOString(),
      settings: store.getSettings(),
      exercises: store.listExercises(),
      entries: store.listEntries({ limit: 1e9 }).reverse(),
      focus: store.listFocus(),
    }),

    // Accepts this app's export, or the proof of concept's localStorage
    // ({ "tomato.settings": {...}, "tomato.log": [...], "tomato.focus": [...] }).
    importAll: tx((data, { replace = false } = {}) => {
      if (!data || typeof data !== 'object') throw httpErr(400, 'Not a JSON object');
      const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
      const poc = 'tomato.log' in data || 'tomato.settings' in data || 'tomato.focus' in data;
      const settings = parse(poc ? data['tomato.settings'] : data.settings);
      const entries = parse(poc ? data['tomato.log'] : data.entries) || [];
      const focus = parse(poc ? data['tomato.focus'] : data.focus) || [];
      const exercises = poc ? null : data.exercises;
      if (!Array.isArray(entries) || !Array.isArray(focus)) throw httpErr(400, 'entries and focus must be lists');

      if (replace) {
        db.exec('DELETE FROM entries; DELETE FROM focus_sessions;');
        if (Array.isArray(exercises)) db.exec('DELETE FROM exercises;');
      }
      const counts = { exercises: 0, entries: 0, focus: 0 };

      // exercises: match by name, keep ids from the file when replacing
      const idMap = new Map();
      if (Array.isArray(exercises)) {
        for (const [i, x] of exercises.entries()) {
          const ex = db.prepare('SELECT id FROM exercises WHERE lower(name) = lower(?)').get(String(x.name ?? ''));
          const newId = ex ? store.updateExercise(ex.id, x).id : store.addExercise({ ...x, sort: i }).id;
          if (x.id != null) idMap.set(Number(x.id), newId);
          counts.exercises++;
        }
      }
      const byName = new Map(store.listExercises().map((x) => [x.name.toLowerCase(), x]));
      for (const e of entries) {
        if (!e || !e.name) continue;
        const ex = (e.exercise_id != null && idMap.get(Number(e.exercise_id))) || byName.get(String(e.name).toLowerCase())?.id || null;
        const known = byName.get(String(e.name).toLowerCase());
        store.upsertEntry({
          id: e.id || `${e.ts}-${Math.random().toString(36).slice(2, 8)}`, ts: e.ts, exercise_id: ex,
          name: e.name, icon: e.icon, unit: e.unit === 'sec' ? 'sec' : 'reps',
          timed: e.timed ?? known?.timed ?? false, label: e.label ?? known?.label ?? null,
          target: e.target ?? e.actual ?? 0, actual: e.actual ?? null,
        });
        counts.entries++;
      }
      for (const f of focus) {
        const ts = typeof f === 'number' ? f : f?.ts;
        if (!Number.isFinite(Number(ts))) continue;
        store.addFocus({ ts, minutes: typeof f === 'object' ? f.minutes : null });
        counts.focus++;
      }
      if (settings && typeof settings === 'object') store.saveSettings(settings);
      return counts;
    }),

    /* backups: a consistent copy of the whole database, safe while the app runs */
    backup: (dir) => {
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const target = path.join(dir, `pomodocise-${stamp}.db`);
      if (fs.existsSync(target)) fs.rmSync(target);
      db.prepare('VACUUM INTO ?').run(target);
      setMeta('lastBackup', Date.now());
      return target;
    },
    lastBackup: () => getMeta('lastBackup', 0),
  };
  return store;
}
