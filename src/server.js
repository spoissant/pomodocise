// A small HTTP server: serves the app from ./public and a JSON API under /api. No dependencies.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const DAY = 86400000;
const KEEP_BACKUPS = 14;

const httpErr = (status, msg) => Object.assign(new Error(msg), { status });

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body) || typeof body === 'string';
  res.writeHead(status, { 'Cache-Control': 'no-store', ...(isBuf ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...headers });
  res.end(body === undefined ? undefined : isBuf ? body : JSON.stringify(body));
}

async function readJson(req, limit = 20 * 1024 * 1024) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw httpErr(415, 'Send JSON (Content-Type: application/json)');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw httpErr(413, 'Too big'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { throw httpErr(400, 'Invalid JSON'); }
}

const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
const localStamp = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return [`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, `${p(d.getHours())}:${p(d.getMinutes())}`]; };

export function createApp({ dbFile, backupDir, host = '127.0.0.1', log = console.log } = {}) {
  const store = openStore(dbFile);
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);

  function listBackups() {
    if (!fs.existsSync(backupDir)) return [];
    return fs.readdirSync(backupDir).filter((f) => /^pomodocise-.*\.db$/.test(f)).sort().reverse()
      .map((name) => { const st = fs.statSync(path.join(backupDir, name)); return { name, size: st.size, mtime: st.mtimeMs }; });
  }
  function backupNow() {
    const file = store.backup(backupDir);
    for (const old of listBackups().slice(KEEP_BACKUPS)) fs.rmSync(path.join(backupDir, old.name), { force: true });
    return path.basename(file);
  }
  function autoBackup() {
    try { if (Date.now() - store.lastBackup() > DAY) log(`Daily backup: ${backupNow()}`); }
    catch (e) { log(`Backup failed: ${e.message}`); }
  }
  autoBackup();
  const backupTimer = setInterval(autoBackup, 60 * 60 * 1000); backupTimer.unref();

  const routes = [
    ['GET', /^\/api\/state$/, () => {
      const from = Date.now() - 400 * DAY;
      const recent = store.listEntries({ from });
      const ids = new Set(recent.map((e) => e.id));
      return {
        settings: store.getSettings(), exercises: store.listExercises(),
        entries: [...recent, ...store.pendingEntries().filter((e) => !ids.has(e.id))],
        focus: store.listFocus({ from }).map((f) => f.ts),
        timer: store.getTimer(), serverTime: Date.now(),
      };
    }],
    ['PUT', /^\/api\/settings$/, async (req) => store.saveSettings(await readJson(req))],
    ['PUT', /^\/api\/timer$/, async (req) => store.saveTimer(await readJson(req))],

    ['GET', /^\/api\/exercises$/, () => store.listExercises()],
    ['POST', /^\/api\/exercises$/, async (req) => store.addExercise(await readJson(req))],
    ['POST', /^\/api\/exercises\/restore-defaults$/, () => ({ added: store.resetExercises() })],
    ['PUT', /^\/api\/exercises\/(\d+)$/, async (req, [id]) => store.updateExercise(Number(id), await readJson(req))],
    ['DELETE', /^\/api\/exercises\/(\d+)$/, (req, [id]) => { store.deleteExercise(Number(id)); return null; }],

    ['GET', /^\/api\/entries$/, (req, m, url) => store.listEntries({
      from: Number(url.searchParams.get('from')) || 0, to: Number(url.searchParams.get('to')) || 8.64e15,
      limit: Math.min(5000, Number(url.searchParams.get('limit')) || 1000) })],
    ['PUT', /^\/api\/entries\/([\w.-]+)$/, async (req, [id]) => store.upsertEntry({ ...(await readJson(req)), id })],
    ['DELETE', /^\/api\/entries\/([\w.-]+)$/, (req, [id]) => { store.deleteEntry(id); return null; }],
    ['POST', /^\/api\/focus$/, async (req) => store.addFocus(await readJson(req))],

    ['GET', /^\/api\/export\.json$/, () => {
      const day = localStamp(Date.now())[0];
      return { body: JSON.stringify(store.exportAll(), null, 2), headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="pomodocise-${day}.json"` } };
    }],
    ['GET', /^\/api\/export\/entries\.csv$/, () => {
      const rows = [['date', 'time', 'exercise', 'unit', 'target', 'actual', 'timed']];
      for (const e of store.listEntries({ limit: 1e9 }).reverse()) rows.push([...localStamp(e.ts), e.name, e.label || e.unit, e.target, e.actual, e.timed ? 'yes' : '']);
      return { body: csv(rows), headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pomodocise-exercises.csv"' } };
    }],
    ['GET', /^\/api\/export\/focus\.csv$/, () => {
      const rows = [['date', 'time', 'minutes']];
      for (const f of store.listFocus()) rows.push([...localStamp(f.ts), f.minutes]);
      return { body: csv(rows), headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pomodocise-focus.csv"' } };
    }],
    ['POST', /^\/api\/import$/, async (req, m, url) => {
      const data = await readJson(req);
      try { backupNow(); } catch (e) { log(`Backup before import failed: ${e.message}`); }
      const counts = store.importAll(data, { replace: url.searchParams.get('mode') === 'replace' });
      return { imported: counts };
    }],

    ['GET', /^\/api\/backups$/, () => ({ dir: backupDir, db: dbFile, backups: listBackups() })],
    ['POST', /^\/api\/backups$/, () => ({ created: backupNow(), backups: listBackups() })],
    ['GET', /^\/api\/backups\/(pomodocise-[\w-]+\.db)$/, (req, [name]) => ({
      body: fs.readFileSync(path.join(backupDir, name)),
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"` } })],
  ];

  function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      send(res, 200, buf, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      // Only answer to localhost names when bound to loopback (blocks DNS-rebinding tricks),
      // and refuse writes coming from other websites.
      const hostName = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
      if (loopback && !['localhost', '127.0.0.1', '::1'].includes(hostName)) return send(res, 403, { error: 'Bad host' });
      const origin = req.headers.origin;
      if (req.method !== 'GET' && req.method !== 'HEAD' && origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`)
        return send(res, 403, { error: 'Cross-site request refused' });

      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
        return serveStatic(req, res, url);
      }
      for (const [method, re, handler] of routes) {
        const m = re.exec(url.pathname);
        if (!m) continue;
        if (method !== req.method) continue;
        const out = await handler(req, m.slice(1), url);
        if (out === null || out === undefined) return send(res, 204);
        if (out.body !== undefined && out.headers) return send(res, 200, out.body, out.headers);
        return send(res, 200, out);
      }
      send(res, 404, { error: 'Not found' });
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) log(e);
      send(res, status, { error: e.message || 'Server error' });
    }
  });

  return {
    server, store,
    close: () => new Promise((resolve) => { clearInterval(backupTimer); server.close(() => { store.close(); resolve(); }); server.closeAllConnections?.(); }),
  };
}
