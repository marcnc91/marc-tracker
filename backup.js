/* ─────────────────────────────────────────────────────────────
   Copia de seguridad automática en un repositorio privado de GitHub.

   - Sube un único fichero (marc-tracker-backup.json) con el mismo formato
     que "Exportar datos", así que sirve también para "Importar datos" y
     para scripts/audit-export.js. Cada subida es un commit: el historial
     del repositorio guarda todas las versiones anteriores.
   - Solo sube si los datos han cambiado (hash del contenido).
   - Nunca sube una copia vacía: si el navegador borra los datos, la copia
     de la nube no se pisa.

   Este fichero no depende del DOM: lo usa la app (window.BackupLib) y los
   tests de Node (require('./backup.js')).
   ───────────────────────────────────────────────────────────── */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.BackupLib = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FILE_PATH = 'marc-tracker-backup.json';
  const API = 'https://api.github.com';

  // Objeto { clave: valor } con las claves ordenadas, para que el JSON sea
  // estable y los diffs del repositorio se lean bien.
  function snapshot(entries, isBackupKey) {
    const out = {};
    Object.keys(entries).filter(isBackupKey).sort().forEach(k => { out[k] = entries[k]; });
    return out;
  }

  function serialize(snap) {
    return JSON.stringify(snap, null, 2) + '\n';
  }

  // FNV-1a de 32 bits: basta para saber si el contenido ha cambiado.
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  function toBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return typeof btoa === 'function' ? btoa(bin) : Buffer.from(bin, 'binary').toString('base64');
  }

  function fromBase64(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function normalizeRepo(repo) {
    const m = String(repo || '').trim()
      .replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
      .match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
    return m ? m[1] + '/' + m[2] : null;
  }

  class BackupError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  function describeStatus(status) {
    if (status === 401) return 'Token no válido o caducado';
    if (status === 403) return 'El token no tiene permiso de escritura en el repositorio';
    if (status === 404) return 'Repositorio no encontrado (revisa el nombre y que el token tenga acceso a él)';
    return 'Error de GitHub (' + status + ')';
  }

  function client({ token, repo, fetch: fetchFn }) {
    const doFetch = fetchFn || ((...a) => fetch(...a));
    const contentsUrl = `${API}/repos/${repo}/contents/${FILE_PATH}`;
    const headers = extra => Object.assign({
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      Accept: 'application/vnd.github+json',
    }, extra);

    async function request(url, opts) {
      let res;
      try { res = await doFetch(url, opts); }
      catch { throw new BackupError('Sin conexión', 0); }
      return res;
    }

    return {
      // { private, canWrite } o lanza BackupError
      async checkRepo() {
        const res = await request(`${API}/repos/${repo}`, { headers: headers(), cache: 'no-store' });
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        const data = await res.json();
        return { private: !!data.private, canWrite: !data.permissions || !!data.permissions.push };
      },

      // { sha, text } o null si el fichero aún no existe
      async getFile() {
        const res = await request(contentsUrl, { headers: headers(), cache: 'no-store' });
        if (res.status === 404) return null;
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        const data = await res.json();
        if (data.encoding === 'base64' && data.content) return { sha: data.sha, text: fromBase64(data.content) };
        // Ficheros de más de 1 MB: la API no incluye el contenido, hay que pedirlo en crudo.
        const raw = await request(contentsUrl, { headers: headers({ Accept: 'application/vnd.github.raw+json' }), cache: 'no-store' });
        if (!raw.ok) throw new BackupError(describeStatus(raw.status), raw.status);
        return { sha: data.sha, text: await raw.text() };
      },

      // ── Ficheros binarios sueltos (fotos de progreso), en base64 ──
      // [{ name, path, sha }] de una carpeta; [] si aún no existe.
      async listDir(dir) {
        const res = await request(`${API}/repos/${repo}/contents/${dir}`, { headers: headers(), cache: 'no-store' });
        if (res.status === 404) return [];
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        const data = await res.json();
        return Array.isArray(data) ? data.filter(f => f.type === 'file').map(f => ({ name: f.name, path: f.path, sha: f.sha })) : [];
      },

      // { sha, b64 } o null si no existe
      async getBinary(path) {
        const url = `${API}/repos/${repo}/contents/${path}`;
        const res = await request(url, { headers: headers(), cache: 'no-store' });
        if (res.status === 404) return null;
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        const data = await res.json();
        if (data.encoding === 'base64' && data.content) return { sha: data.sha, b64: data.content.replace(/\s/g, '') };
        const raw = await request(url, { headers: headers({ Accept: 'application/vnd.github.raw+json' }), cache: 'no-store' });
        if (!raw.ok) throw new BackupError(describeStatus(raw.status), raw.status);
        return { sha: data.sha, b64: bytesToBase64(new Uint8Array(await raw.arrayBuffer())) };
      },

      // Sube (o sustituye) un fichero binario. Si ya existía y no se sabe su sha, lo pide y reintenta.
      async putBinary(path, b64, sha, message) {
        const url = `${API}/repos/${repo}/contents/${path}`;
        const put = s => request(url, {
          method: 'PUT', headers: headers({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(Object.assign({ message, content: b64 }, s ? { sha: s } : {})),
        });
        let res = await put(sha);
        if (res.status === 422 || res.status === 409) {
          const cur = await request(url, { headers: headers(), cache: 'no-store' });
          if (cur.ok) res = await put((await cur.json()).sha);
        }
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        return (await res.json()).content.sha;
      },

      // Borra un fichero; si ya no estaba, no es error.
      async deleteFile(path, sha, message) {
        const res = await request(`${API}/repos/${repo}/contents/${path}`, {
          method: 'DELETE', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ message, sha }),
        });
        if (res.status === 404) return;
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
      },

      // Devuelve el sha nuevo
      async putFile(text, sha, message) {
        const body = { message, content: toBase64(text) };
        if (sha) body.sha = sha;
        const res = await request(contentsUrl, {
          method: 'PUT', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
        });
        if (!res.ok) throw new BackupError(describeStatus(res.status), res.status);
        return (await res.json()).content.sha;
      },
    };
  }

  // Sube la copia si ha cambiado. `state` es lo que la app guarda entre
  // llamadas ({ hash, sha, at, count }); devuelve el estado nuevo y qué pasó.
  async function sync({ entries, isBackupKey, state, gh, now }) {
    const snap = snapshot(entries, isBackupKey);
    const count = Object.keys(snap).length;
    if (!count) return { result: 'empty', state };
    const text = serialize(snap);
    const h = hash(text);
    if (state && state.hash === h) return { result: 'unchanged', state };

    const stamp = (now || new Date()).toISOString().slice(0, 16).replace('T', ' ');
    const message = `Copia automática ${stamp} (${count} registros)`;
    let sha = state && state.sha;
    if (!sha) sha = (await gh.getFile() || {}).sha;
    let newSha;
    try {
      newSha = await gh.putFile(text, sha, message);
    } catch (e) {
      // sha desactualizado (p. ej. se subió desde otro dispositivo): se pide el actual y se reintenta una vez.
      if (e.status !== 409 && e.status !== 422) throw e;
      sha = (await gh.getFile() || {}).sha;
      newSha = await gh.putFile(text, sha, message);
    }
    return { result: 'uploaded', state: { hash: h, sha: newSha, at: (now || new Date()).toISOString(), count } };
  }

  return { FILE_PATH, bytesToBase64, snapshot, serialize, hash, toBase64, fromBase64, normalizeRepo, client, sync, BackupError };
});
