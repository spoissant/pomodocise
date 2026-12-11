'use strict';
const $ = (q) => document.querySelector(q);
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('pomodocise') : null;
const TAB = Math.random().toString(36).slice(2);
const changed = () => bc?.postMessage({ type: 'changed', from: TAB });

async function api(method, path, body) {
  const r = await fetch(`/api${path}`, {
    method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.status === 204 ? null : r.json();
}
function toast(msg, err = false) {
  const t = document.createElement('div'); t.className = `toast${err ? ' err' : ''}`; t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), err ? 5000 : 2200);
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message || 'Something went wrong', true); } };
function el(tag, props = {}, ...kids) { const x = Object.assign(document.createElement(tag), props); x.append(...kids); return x; }
const clock = (sec) => { const r = Math.round(sec); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
const parseAmount = (str) => { const m = /^\s*(\d+):(\d{1,2})\s*$/.exec(String(str)); return m ? Number(m[1]) * 60 + Number(m[2]) : Number(String(str).replace(',', '.')); };

/* tabs */
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  for (const t of ['exercises', 'history', 'data']) $(`#tab-${t}`).hidden = t !== b.dataset.tab;
  if (b.dataset.tab === 'history') loadHistory();
  if (b.dataset.tab === 'data') loadBackups();
  location.hash = b.dataset.tab;
}));

/* ───────── exercises ───────── */
function exerciseRow(x) {
  const isNew = x.id == null;
  const f = {
    enabled: el('input', { type: 'checkbox', checked: x.enabled !== false, title: 'Use this exercise' }),
    icon: el('input', { type: 'text', value: x.icon || '🏃' }),
    name: el('input', { type: 'text', value: x.name || '', placeholder: 'Name' }),
    unit: el('select', {}, el('option', { value: 'reps', textContent: 'reps' }), el('option', { value: 'sec', textContent: 'seconds' })),
    min: el('input', { type: 'number', min: 1, value: x.min ?? 10 }),
    max: el('input', { type: 'number', min: 1, value: x.max ?? 20 }),
    label: el('input', { type: 'text', value: x.label || '', placeholder: 'reps', style: 'width:70px' }),
    gear: el('input', { type: 'checkbox', checked: !!x.gear }),
    timed: el('input', { type: 'checkbox', checked: !!x.timed }),
    tip: el('input', { type: 'text', value: x.tip || '', placeholder: 'How to do it well' }),
  };
  f.unit.value = x.unit || 'reps';
  const syncPlaceholder = () => { f.label.placeholder = f.timed.checked ? 'm:ss' : f.unit.value === 'sec' ? 's' : 'reps'; };
  syncPlaceholder();
  const save = el('button', { className: 'good', textContent: isNew ? 'Add' : 'Save', hidden: !isNew });
  const del = el('button', { className: 'danger', textContent: '✕', title: isNew ? 'Cancel' : 'Delete (your logged history stays)' });
  const tr = el('tr', {},
    el('td', { className: 'c keep' }, f.enabled), el('td', { className: 'icon' }, f.icon), el('td', { className: 'name' }, f.name),
    el('td', {}, f.unit), el('td', {}, f.min), el('td', {}, f.max), el('td', {}, f.label),
    el('td', { className: 'c' }, f.gear), el('td', { className: 'c' }, f.timed), el('td', { className: 'tip' }, f.tip),
    el('td', { className: 'keep', style: 'white-space:nowrap' }, save, ' ', del));
  tr.classList.toggle('off', x.enabled === false);
  const value = () => ({
    enabled: f.enabled.checked, icon: f.icon.value, name: f.name.value, unit: f.timed.checked ? 'sec' : f.unit.value,
    min: Number(f.min.value), max: Number(f.max.value), label: f.label.value, gear: f.gear.checked, timed: f.timed.checked, tip: f.tip.value,
  });
  const syncTimed = () => { if (f.timed.checked) f.unit.value = 'sec'; f.unit.disabled = f.timed.checked; f.min.title = f.max.title = f.timed.checked ? 'Target time range, in seconds' : ''; };
  syncTimed();
  const doSave = run(async () => {
    const saved = isNew ? await api('POST', '/exercises', value()) : await api('PUT', `/exercises/${x.id}`, value());
    tr.replaceWith(exerciseRow(saved)); changed(); toast(isNew ? `Added ${saved.name}` : 'Saved');
  });
  for (const input of Object.values(f)) {
    input.addEventListener('input', () => { tr.classList.add('dirty'); save.hidden = false; syncTimed(); syncPlaceholder(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(); });
  }
  // the On checkbox saves right away
  f.enabled.addEventListener('change', () => { tr.classList.toggle('off', !f.enabled.checked); if (!isNew) doSave(); });
  save.addEventListener('click', doSave);
  del.addEventListener('click', run(async () => {
    if (isNew) return tr.remove();
    if (!confirm(`Delete "${x.name}"? Your logged history for it stays.`)) return;
    await api('DELETE', `/exercises/${x.id}`); tr.remove(); changed(); toast('Deleted');
  }));
  return tr;
}
const loadExercises = run(async () => {
  const list = await api('GET', '/exercises');
  $('#ex-body').replaceChildren(...list.map(exerciseRow));
});
$('#ex-add').addEventListener('click', () => { const r = exerciseRow({ enabled: true }); $('#ex-body').append(r); r.querySelector('td.name input').focus(); });
$('#ex-defaults').addEventListener('click', run(async () => {
  const { added } = await api('POST', '/exercises/restore-defaults');
  toast(added ? `Added back ${added} exercise${added > 1 ? 's' : ''}` : 'All starter exercises are already there');
  if (added) { changed(); loadExercises(); }
}));

/* ───────── history ───────── */
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
$('#h-to').value = ymd(new Date());
$('#h-from').value = ymd(new Date(Date.now() - 29 * 86400000));
const loadHistory = run(async () => {
  const from = new Date(`${$('#h-from').value}T00:00`).getTime() || 0;
  const to = (new Date(`${$('#h-to').value}T00:00`).getTime() || Date.now()) + 86400000;
  const list = await api('GET', `/entries?from=${from}&to=${to}&limit=5000`);
  $('#h-count').textContent = `${list.length} challenge${list.length === 1 ? '' : 's'}`;
  $('#h-body').replaceChildren(...list.map((e) => {
    const fmtv = (n) => (n === null ? '' : e.timed ? clock(n) : String(n));
    const unit = e.timed ? 'm:ss' : e.label || (e.unit === 'sec' ? 's' : 'reps');
    const input = el('input', { type: 'text', value: fmtv(e.actual), placeholder: 'not logged', style: 'width:80px' });
    const save = el('button', { className: 'good', textContent: 'Save', hidden: true });
    const del = el('button', { className: 'danger', textContent: '✕', title: 'Delete' });
    input.addEventListener('input', () => { save.hidden = false; });
    const doSave = run(async () => {
      const raw = input.value.trim();
      const actual = raw === '' ? null : Math.round(parseAmount(raw));
      if (actual !== null && (!Number.isFinite(actual) || actual < 0)) throw new Error('Type a number (or m:ss)');
      await api('PUT', `/entries/${encodeURIComponent(e.id)}`, { actual });
      save.hidden = true; changed(); toast('Saved');
    });
    save.addEventListener('click', doSave);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') doSave(); });
    const tr = el('tr', {},
      el('td', { textContent: new Date(e.ts).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }),
      el('td', { textContent: `${e.icon} ${e.name}` }),
      el('td', { textContent: `${fmtv(e.target)} ${unit}` }),
      el('td', { style: 'white-space:nowrap' }, input, ` ${unit}`),
      el('td', { style: 'white-space:nowrap' }, save, ' ', del));
    del.addEventListener('click', run(async () => {
      if (!confirm('Delete this entry?')) return;
      await api('DELETE', `/entries/${encodeURIComponent(e.id)}`); tr.remove(); changed();
    }));
    return tr;
  }));
});
$('#h-load').addEventListener('click', loadHistory);

/* ───────── export, import, backups ───────── */
function backupRows(list) {
  $('#bk-body').replaceChildren(...list.map((b) => el('tr', {},
    el('td', { textContent: new Date(b.mtime).toLocaleString() }),
    el('td', { textContent: `${Math.max(1, Math.round(b.size / 1024))} KB` }),
    el('td', {}, el('a', { href: `/api/backups/${b.name}`, textContent: 'download', download: b.name })))));
  if (!list.length) $('#bk-body').replaceChildren(el('tr', {}, el('td', { textContent: 'No backups yet.' })));
}
const loadBackups = run(async () => {
  const r = await api('GET', '/backups');
  $('#bk-where').replaceChildren('Database: ', el('code', { textContent: r.db }), el('br'), 'Backups: ', el('code', { textContent: r.dir }));
  backupRows(r.backups);
});
$('#bk-now').addEventListener('click', run(async () => { const r = await api('POST', '/backups'); backupRows(r.backups); toast('Backed up ✓'); }));

$('#imp-file').addEventListener('change', () => { $('#imp-go').disabled = !$('#imp-file').files.length; });
$('#imp-go').addEventListener('click', run(async () => {
  const file = $('#imp-file').files[0];
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('That file is not valid JSON'); }
  const mode = $('#imp-mode').value;
  if (mode === 'replace' && !confirm('Replace your history with this file? (A backup is made first.)')) return;
  const { imported: n } = await api('POST', `/import?mode=${mode}`, data);
  toast(`Imported ${n.entries} challenges, ${n.focus} focus sessions${n.exercises ? `, ${n.exercises} exercises` : ''}`);
  changed(); loadExercises(); loadBackups();
}));

/* start */
loadExercises();
const start = location.hash.slice(1);
if (['history', 'data'].includes(start)) document.querySelector(`nav button[data-tab=${start}]`).click();
