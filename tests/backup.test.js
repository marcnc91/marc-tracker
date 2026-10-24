// Ejecutar desde la raíz del repo: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const B = require('../backup.js');

const isBackupKey = k => ['workout-', 'diet-', 'medidas-', 'cardio-', 'weight-', 'exercise-'].some(p => k.startsWith(p)) && k !== 'exercise-migration-backup';

// Simula la API de contenidos de GitHub para un único repositorio.
function fakeGitHub({ isPrivate = true, status } = {}) {
  const gh = { file: null, commits: [], calls: [] };
  let n = 0;
  const reply = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body, text: async () => body });
  gh.fetch = async (url, opts = {}) => {
    gh.calls.push({ url, method: opts.method || 'GET', headers: opts.headers });
    if (status) return reply(status, {});
    if (url.endsWith('/repos/marc/backups')) return reply(200, { private: isPrivate, permissions: { push: true } });
    assert.ok(url.endsWith('/repos/marc/backups/contents/marc-tracker-backup.json'), url);
    if ((opts.method || 'GET') === 'GET') {
      if (!gh.file) return reply(404, {});
      if (opts.headers.Accept === 'application/vnd.github.raw+json') return reply(200, gh.file.text);
      return reply(200, gh.file.big ? { sha: gh.file.sha, encoding: 'none', content: '' } : { sha: gh.file.sha, encoding: 'base64', content: B.toBase64(gh.file.text) });
    }
    const body = JSON.parse(opts.body);
    if ((gh.file && body.sha !== gh.file.sha) || (!gh.file && body.sha)) return reply(409, {});
    gh.file = { sha: 'sha' + (++n), text: B.fromBase64(body.content) };
    gh.commits.push(body.message);
    return reply(200, { content: { sha: gh.file.sha } });
  };
  return gh;
}

const entries = () => ({
  'workout-2026-10-20': { exercises: [{ name: 'Press banca', sets: [{ w: 80, r: 8 }] }] },
  'weight-2026-10-20': 81.4,
  'diet-2026-10-20': { notes: 'Pollo con arroz, café ☕ y ñoquis' },
  'cloud-backup-token': 'github_pat_secreto',
  'gemini-api-key': 'otra-clave',
  'exercise-migration-backup': { store: {} },
});

test('base64 conserva UTF-8 (tildes, ñ, emojis)', () => {
  const s = 'Sentadilla búlgara · ñ · 💪 · ' + 'x'.repeat(100000);
  assert.equal(B.fromBase64(B.toBase64(s)), s);
  assert.equal(B.toBase64('ñ'), Buffer.from('ñ').toString('base64'));
});

test('la copia tiene el formato de "Exportar datos" y no incluye claves ni tokens', () => {
  const snap = B.snapshot(entries(), isBackupKey);
  assert.deepEqual(Object.keys(snap), ['diet-2026-10-20', 'weight-2026-10-20', 'workout-2026-10-20']);
  assert.equal(snap['weight-2026-10-20'], 81.4);
});

test('el JSON es estable aunque cambie el orden de las claves', () => {
  const a = B.serialize(B.snapshot({ 'weight-a': 1, 'workout-b': 2 }, isBackupKey));
  const b = B.serialize(B.snapshot({ 'workout-b': 2, 'weight-a': 1 }, isBackupKey));
  assert.equal(B.hash(a), B.hash(b));
  assert.notEqual(B.hash(a), B.hash(B.serialize({ 'weight-a': 1.5, 'workout-b': 2 })));
});

test('normalizeRepo acepta usuario/repo o la URL y rechaza lo demás', () => {
  assert.equal(B.normalizeRepo(' marc/backups '), 'marc/backups');
  assert.equal(B.normalizeRepo('https://github.com/marc/backups.git'), 'marc/backups');
  assert.equal(B.normalizeRepo('https://github.com/marc/backups/'), 'marc/backups');
  assert.equal(B.normalizeRepo('backups'), null);
  assert.equal(B.normalizeRepo('marc/backups/extra'), null);
});

test('sync: primera subida, sin cambios no sube, con cambios hace un commit nuevo', async () => {
  const gh = fakeGitHub();
  const c = B.client({ repo: 'marc/backups', token: 't', fetch: gh.fetch });
  const now = new Date('2026-10-24T18:30:00Z');
  const e = entries();

  let r = await B.sync({ entries: e, isBackupKey, state: {}, gh: c, now });
  assert.equal(r.result, 'uploaded');
  assert.equal(r.state.count, 3);
  assert.equal(r.state.sha, 'sha1');
  assert.deepEqual(JSON.parse(gh.file.text), B.snapshot(e, isBackupKey));
  assert.ok(!gh.file.text.includes('github_pat'), 'el token no debe subirse');
  assert.equal(gh.commits[0], 'Copia automática 2026-10-24 18:30 (3 registros)');

  const before = gh.calls.length;
  r = await B.sync({ entries: e, isBackupKey, state: r.state, gh: c, now });
  assert.equal(r.result, 'unchanged');
  assert.equal(gh.calls.length, before, 'sin cambios no se llama a GitHub');

  e['weight-2026-10-21'] = 81.1;
  r = await B.sync({ entries: e, isBackupKey, state: r.state, gh: c, now });
  assert.equal(r.result, 'uploaded');
  assert.equal(gh.commits.length, 2);
  assert.equal(JSON.parse(gh.file.text)['weight-2026-10-21'], 81.1);
});

test('sync: nunca pisa la copia con datos vacíos', async () => {
  const gh = fakeGitHub();
  gh.file = { sha: 'old', text: '{"weight-x": 1}' };
  const c = B.client({ repo: 'marc/backups', token: 't', fetch: gh.fetch });
  const r = await B.sync({ entries: { 'gemini-api-key': 'k' }, isBackupKey, state: { hash: 'x', sha: 'old' }, gh: c });
  assert.equal(r.result, 'empty');
  assert.equal(gh.calls.length, 0);
  assert.equal(gh.file.sha, 'old');
});

test('sync: si el sha guardado está desactualizado, lo vuelve a pedir y reintenta', async () => {
  const gh = fakeGitHub();
  gh.file = { sha: 'subido-desde-otro-movil', text: '{}' };
  const c = B.client({ repo: 'marc/backups', token: 't', fetch: gh.fetch });
  const r = await B.sync({ entries: entries(), isBackupKey, state: { hash: 'x', sha: 'viejo' }, gh: c });
  assert.equal(r.result, 'uploaded');
  assert.equal(gh.commits.length, 1);
});

test('getFile: lee ficheros grandes (>1 MB) pidiendo el contenido en crudo', async () => {
  const gh = fakeGitHub();
  gh.file = { sha: 's', text: '{"weight-x": 1}', big: true };
  const f = await B.client({ repo: 'marc/backups', token: 't', fetch: gh.fetch }).getFile();
  assert.deepEqual(f, { sha: 's', text: '{"weight-x": 1}' });
  assert.equal(gh.calls[1].headers.Accept, 'application/vnd.github.raw+json');
});

test('errores: mensajes claros y sin conexión no rompe', async () => {
  const bad = B.client({ repo: 'marc/backups', token: 't', fetch: fakeGitHub({ status: 401 }).fetch });
  await assert.rejects(B.sync({ entries: entries(), isBackupKey, state: {}, gh: bad }), /Token no válido/);
  const offline = B.client({ repo: 'marc/backups', token: 't', fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.getFile(), e => e.message === 'Sin conexión' && e.status === 0);
});

test('checkRepo detecta repositorios públicos', async () => {
  const pub = B.client({ repo: 'marc/backups', token: 't', fetch: fakeGitHub({ isPrivate: false }).fetch });
  assert.equal((await pub.checkRepo()).private, false);
});

test('la app y el service worker cargan backup.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('<script src="backup.js"></script>'));
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8').includes("'./backup.js'"));
});
