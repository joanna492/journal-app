/* core.js - data on the device and sync with the private repository.
   Used by the page (index.html) and by the service worker (sw.js). */
(function (root) {
  'use strict';

  const DB_NAME = 'journal';
  const DB_VER = 1;
  const AUDIO_DAYS = 14; // days a recording stays on the device after it has been transcribed

  /* ---------- database on the device ---------- */
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        let r;
        try { r = indexedDB.open(DB_NAME, DB_VER); } catch (e) { dbp = null; reject(e); return; }
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('docs', { keyPath: 'path' }).createIndex('dirty', 'dirty'); // dirty = 1 while waiting to be sent
          d.createObjectStore('recs', { keyPath: 'id' });
          d.createObjectStore('chunks', { keyPath: ['rec', 'n'] });
          d.createObjectStore('meta');
        };
        r.onsuccess = () => {
          r.result.onversionchange = () => { r.result.close(); dbp = null; };
          resolve(r.result);
        };
        r.onerror = () => { dbp = null; reject(r.error); };
      });
    }
    return dbp;
  }
  const ask = (req) => (req instanceof Promise ? req
    : new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }));

  // Fallback for a browser without a database (e.g. a framed preview): data lives until the tab closes.
  let memory = null;
  const memStore = (name) => {
    const m = memory[name];
    const keyOf = (v) => (name === 'docs' ? v.path : name === 'recs' ? v.id : JSON.stringify([v.rec, v.n]));
    const inRange = (range) => [...m].filter(([k]) => !range || JSON.parse(k)[0] === range.lower[0]);
    return {
      get: async (k) => { const v = m.get(k); return v && Object.getPrototypeOf(v) === Object.prototype ? Object.assign({}, v) : v; },
      put: async (v, k) => { m.set(k === undefined ? keyOf(v) : k, v); },
      delete: async (k) => { if (k && k.lower) inRange(k).forEach(([x]) => m.delete(x)); else m.delete(k); },
      getAll: async (range) => (name === 'chunks' ? inRange(range) : [...m]).map((e) => e[1]),
      clear: async () => { m.clear(); },
      index: () => ({ getAll: async () => [...m.values()].filter((v) => v.dirty) }),
    };
  };

  // One transaction: fn gets the stores and must not wait for anything outside the database.
  async function tx(names, mode, fn) {
    let d = null;
    if (!memory) {
      try { d = await db(); }
      catch (e) { memory = { docs: new Map(), recs: new Map(), chunks: new Map(), meta: new Map() }; }
    }
    if (memory) return fn(...names.map(memStore));
    const t = d.transaction(names, mode);
    const done = new Promise((res, rej) => {
      t.oncomplete = () => res();
      t.onabort = () => rej(t.error || new Error('Saving was interrupted'));
      t.onerror = () => {};
    });
    let out;
    try {
      out = await fn(...names.map((n) => t.objectStore(n)));
    } catch (e) {
      try { t.abort(); } catch (_) { /* already closed */ }
      done.catch(() => {});
      throw e;
    }
    await done;
    return out;
  }
  const getAll = (store) => tx([store], 'readonly', (s) => ask(s.getAll()));
  const getMeta = (key, def) => tx(['meta'], 'readonly', (s) => ask(s.get(key))).then((v) => (v === undefined ? def : v));
  const setMeta = (key, val) => tx(['meta'], 'readwrite', (s) => ask(val === undefined ? s.delete(key) : s.put(val, key)));

  /* ---------- telling other tabs ---------- */
  const listeners = new Set();
  let channel = null;
  try {
    channel = new BroadcastChannel('journal');
    channel.onmessage = (e) => listeners.forEach((f) => f(e.data));
  } catch (_) { /* older browser */ }
  function notify(msg) {
    listeners.forEach((f) => f(msg));
    if (channel) channel.postMessage(msg);
  }

  /* ---------- documents ---------- */
  const tidy = (t) => String(t || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n');
  const forFile = (t) => { const s = tidy(t).replace(/\s+$/, ''); return s ? s + '\n' : ''; };

  const getDoc = (path) => tx(['docs'], 'readonly', (s) => ask(s.get(path)));

  async function saveDoc(path, text) {
    await tx(['docs'], 'readwrite', async (s) => {
      const cur = (await ask(s.get(path))) || { path, baseText: '', baseSha: null };
      cur.text = String(text).replace(/\r\n?/g, '\n');
      cur.updated = Date.now();
      await ask(s.put(flag(cur)));
    });
    notify({ type: 'doc', path, local: true });
  }

  // An empty document disappears from the cloud, but its text stays in the repository history.
  const isDirty = (d) => (d.text === d.baseText && !!d.baseSha ? false
    : forFile(d.text) !== forFile(d.baseText) || (!d.baseSha && forFile(d.text) !== ''));
  function flag(d) { if (isDirty(d)) d.dirty = 1; else delete d.dirty; return d; }
  const dirtyDocs = () => tx(['docs'], 'readonly', (s) => ask(s.index('dirty').getAll()));
  const getDocs = (paths) => tx(['docs'], 'readonly', async (s) => { const out = []; for (const p of paths) out.push([p, await ask(s.get(p))]); return out; });

  /* ---------- merging changes from two devices ---------- */
  function lcsMap(base, other) {
    // For every line of base: index of the same line in other, or -1.
    const n = base.length, m = other.length;
    const map = new Array(n).fill(-1);
    let s = 0;
    while (s < n && s < m && base[s] === other[s]) { map[s] = s; s++; }
    let e = 0;
    while (e < n - s && e < m - s && base[n - 1 - e] === other[m - 1 - e]) { map[n - 1 - e] = m - 1 - e; e++; }
    const N = n - s - e, M = m - s - e;
    if (!N || !M) return map;
    const w = M + 1;
    const t = new Uint32Array((N + 1) * w);
    for (let i = N - 1; i >= 0; i--) {
      for (let j = M - 1; j >= 0; j--) {
        t[i * w + j] = base[s + i] === other[s + j]
          ? t[(i + 1) * w + j + 1] + 1
          : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < N && j < M;) {
      if (base[s + i] === other[s + j]) { map[s + i] = s + j; i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
      else j++;
    }
    return map;
  }
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const blank = (a) => a.every((x) => !x.trim());

  // base: last common version, mine: this device, theirs: the cloud.
  // When both sides changed the same place, both versions stay.
  function merge3(base, mine, theirs, label) {
    base = tidy(base).replace(/\s+$/, ''); mine = tidy(mine).replace(/\s+$/, ''); theirs = tidy(theirs).replace(/\s+$/, '');
    if (mine === theirs || theirs === base) return mine;
    if (mine === base) return theirs;
    const B = base ? base.split('\n') : [], A = mine ? mine.split('\n') : [], C = theirs ? theirs.split('\n') : [];
    const ma = lcsMap(B, A), mc = lcsMap(B, C);
    const out = [];
    let i = 0, ia = 0, ic = 0;
    for (;;) {
      let k = i;
      while (k < B.length && (ma[k] < 0 || mc[k] < 0)) k++;
      const end = k >= B.length;
      const o = B.slice(i, k), a = A.slice(ia, end ? A.length : ma[k]), c = C.slice(ic, end ? C.length : mc[k]);
      if (same(a, c)) out.push(...a);
      else if (same(a, o)) out.push(...c);
      else if (same(c, o)) out.push(...a);
      else if (blank(a)) out.push(...c);
      else if (blank(c)) out.push(...a);
      else if (blank(o)) {
        // Both sides added something: the cloud version first, then this device.
        out.push(...trimBlank(c, false), '', ...trimBlank(a, true));
      } else {
        out.push(...c, '', '[' + (label || 'other version') + ']', ...trimBlank(a, true));
      }
      if (end) break;
      out.push(B[k]);
      i = k + 1; ia = ma[k] + 1; ic = mc[k] + 1;
    }
    return out.join('\n').replace(/\n{4,}/g, '\n\n\n');
  }
  function trimBlank(lines, front) {
    const l = lines.slice();
    if (front) while (l.length && !l[0].trim()) l.shift();
    else while (l.length && !l[l.length - 1].trim()) l.pop();
    return l;
  }

  /* ---------- GitHub ---------- */
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  class OfflineError extends Error {}

  class GitHub {
    constructor({ repo, token, api }) {
      this.repo = repo;
      this.token = token;
      this.api = (api || 'https://api.github.com').replace(/\/$/, '');
      this.branch = 'main';
    }
    async call(method, path, body) {
      let r;
      try {
        r = await fetch(this.api + path, {
          method,
          cache: 'no-store', // GitHub lets the browser keep a response for a minute; a fresh one is needed here
          headers: Object.assign(
            { Authorization: 'Bearer ' + this.token, Accept: 'application/vnd.github+json' },
            body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        throw new OfflineError('No connection');
      }
      let data = null;
      const text = await r.text();
      if (text) { try { data = JSON.parse(text); } catch (_) { /* empty or not JSON */ } }
      if (!r.ok) {
        const err = new ApiError(r.status, (data && data.message) || 'HTTP ' + r.status);
        err.limited = r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0');
        throw err;
      }
      return data;
    }
    r(path) { return '/repos/' + this.repo + path; }
    check() { return this.call('GET', this.r('')); }
    async head() { return (await this.call('GET', this.r('/git/ref/heads/' + this.branch))).object.sha; }
    async snapshot(commit) {
      const c = await this.call('GET', this.r('/git/commits/' + commit));
      const t = await this.call('GET', this.r('/git/trees/' + c.tree.sha + '?recursive=1'));
      if (t.truncated) throw new Error('The repository is too big to list its files at once.');
      const files = new Map();
      for (const e of t.tree) if (e.type === 'blob') files.set(e.path, e.sha);
      return { tree: c.tree.sha, files };
    }
    async text(sha) {
      const b = await this.call('GET', this.r('/git/blobs/' + sha));
      return new TextDecoder().decode(fromBase64(b.content));
    }
    // Many files at once (first download of a big archive).
    async texts(shas) {
      const out = new Map();
      const [owner, name] = this.repo.split('/');
      const list = [...new Set(shas)];
      if (list.length > 8) {
        for (let i = 0; i < list.length; i += 60) {
          const part = list.slice(i, i + 60);
          const q = 'query($o:String!,$n:String!){repository(owner:$o,name:$n){'
            + part.map((s, k) => `b${k}:object(oid:"${s}"){... on Blob{text isTruncated}}`).join(' ') + '}}';
          let repoData = null;
          try {
            const r = await this.call('POST', '/graphql', { query: q, variables: { o: owner, n: name } });
            repoData = r && r.data && r.data.repository;
          } catch (e) {
            if (e instanceof OfflineError || e.status === 401) throw e;
          }
          part.forEach((s, k) => {
            const b = repoData && repoData['b' + k];
            if (b && typeof b.text === 'string' && !b.isTruncated) out.set(s, b.text);
          });
        }
      }
      const rest = list.filter((s) => !out.has(s));
      for (let i = 0; i < rest.length; i += 6) {
        await Promise.all(rest.slice(i, i + 6).map(async (s) => out.set(s, await this.text(s))));
      }
      return out;
    }
    async putBlob(bytes) {
      return (await this.call('POST', this.r('/git/blobs'), { content: toBase64(bytes), encoding: 'base64' })).sha;
    }
    // changes: [{path, text}], or [{path, text: null}] to delete
    async commit(head, tree, changes, message) {
      const t = await this.call('POST', this.r('/git/trees'), {
        base_tree: tree,
        tree: changes.map((c) => (c.text === null
          ? { path: c.path, mode: '100644', type: 'blob', sha: null }
          : { path: c.path, mode: '100644', type: 'blob', content: c.text })),
      });
      const c = await this.call('POST', this.r('/git/commits'), { message, tree: t.sha, parents: [head] });
      await this.call('PATCH', this.r('/git/refs/heads/' + this.branch), { sha: c.sha, force: false });
      return { commit: c.sha, tree: t.sha };
    }
  }

  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromBase64(b64) {
    const s = atob(b64.replace(/\s/g, ''));
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  async function blobSha(text) {
    const body = new TextEncoder().encode(text);
    const head = new TextEncoder().encode('blob ' + body.length + '\0');
    const all = new Uint8Array(head.length + body.length);
    all.set(head); all.set(body, head.length);
    const d = new Uint8Array(await crypto.subtle.digest('SHA-1', all));
    return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- which files the page shows ---------- */
  const isDoc = (p) => /^(journal|corrections)\/\d{4}\/\d{4}-\d{2}-\d{2}\.md$/.test(p) || /^anki\/[^/]+\.txt$/.test(p);
  const jobPath = (id) => 'recordings/' + id + '.json';
  // recordings/transcribed/journal/2026/2026-12-21/<id>.json  ->  journal/2026/2026-12-21.md
  const READY = 'recordings/transcribed/';
  const waitingDocs = (files) => [...new Set([...files.keys()]
    .filter((p) => p.startsWith(READY) && p.endsWith('.json'))
    .map((p) => p.slice(READY.length, p.lastIndexOf('/')) + '.md'))];

  /* ---------- sync ---------- */
  const stamp = (d) => d.toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  let running = null, again = false;
  function sync(opts) {
    if (running) { again = true; return running; }
    const go = async () => {
      try {
        let r, sum = { pulled: 0, pushed: 0, paths: [] };
        do {
          again = false; r = await syncOnce(opts || {});
          if (r.ok) sum = { pulled: sum.pulled + r.pulled, pushed: sum.pushed + r.pushed, paths: [...new Set(sum.paths.concat(r.paths))] };
        } while (again);
        return r.ok ? Object.assign(r, sum) : r; // when a second round was needed, report both
      } finally { running = null; }
    };
    // One lock for all tabs and the service worker; if the browser doesn't offer it, sync without it.
    let begun = false;
    const run = () => { begun = true; return go(); };
    const p = root.navigator && navigator.locks
      ? navigator.locks.request('journal-sync', run).catch((e) => { if (begun) throw e; return go(); })
      : go();
    running = p.catch((e) => (running = null, { ok: false, reason: 'error', error: { text: explain(e) } }));
    return running;
  }

  async function syncOnce(opts) {
    const cfg = await getMeta('config');
    if (!cfg) return { ok: false, reason: 'config' };
    notify({ type: 'sync', state: 'start' });
    try {
      const gh = opts.client || (cfg.demo ? root.DemoRepo : new GitHub(cfg));
      let result;
      for (let attempt = 0; ; attempt++) {
        try { result = await pass(gh); break; }
        catch (e) {
          // Someone saved in the meantime (another device or Claude): download and try again.
          if (e instanceof ApiError && (e.status === 422 || e.status === 409) && attempt < 5) {
            await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
            continue;
          }
          throw e;
        }
      }
      await setMeta('lastSync', Date.now());
      await setMeta('lastError', undefined);
      await purgeAudio();
      notify({ type: 'sync', state: 'ok', result });
      return Object.assign({ ok: true }, result);
    } catch (e) {
      const info = { text: explain(e), offline: e instanceof OfflineError, status: e.status || 0, at: Date.now() };
      await setMeta('lastError', info);
      notify({ type: 'sync', state: 'error', error: info });
      return { ok: false, reason: 'error', error: info };
    }
  }

  function explain(e) {
    if (e instanceof OfflineError) return 'No internet. Everything is saved on this device and will be sent later.';
    if (e.limited) return 'GitHub is limiting requests right now. Try again in a few minutes.';
    if (e.status === 401) return 'The access key has expired or is wrong. Paste a new one in Settings.';
    if (e.status === 403) return 'The key can’t write to this repository. Check the permission Contents: Read and write.';
    if (e.status === 404) return 'Can’t find this repository. Check its name and whether the key has access to it.';
    return 'Sync failed: ' + e.message;
  }

  async function pass(gh) {
    const head = await gh.head();
    const seen = await getMeta('head');
    let snap = null, pulled = [];

    if (head !== seen) {
      snap = await gh.snapshot(head);
      pulled = await pull(gh, snap);
      await setMeta('waiting', waitingDocs(snap.files));
      await setMeta('head', head);
      await setMeta('tree', snap.tree);
    }

    // Recordings: the sound first, then a short file that puts it in the queue for transcription.
    const changes = [];
    const sent = [];
    for (const rec of await getAll('recs')) {
      if (rec.state !== 'local' || !rec.blob) continue;
      if (!rec.blobSha) {
        rec.blobSha = await gh.putBlob(new Uint8Array(await rec.blob.arrayBuffer()));
        await patchRec(rec.id, { blobSha: rec.blobSha });
      }
      const job = { id: rec.id, doc: rec.doc, date: rec.date, created: rec.created, seconds: Math.round(rec.seconds || 0), mime: rec.mime, blob: rec.blobSha };
      changes.push({ path: jobPath(rec.id), text: JSON.stringify(job, null, 1) + '\n' });
      sent.push(rec.id);
    }

    const pushed = [];
    for (const d of await dirtyDocs()) {
      const text = forFile(d.text);
      changes.push({ path: d.path, text: text === '' ? null : text });
      pushed.push({ path: d.path, text, raw: d.text });
    }

    if (changes.length) {
      const tree = (snap && snap.tree) || (await getMeta('tree'));
      const message = changes.length === 1 ? changes[0].path : changes.length + ' changes, ' + stamp(new Date());
      const c = await gh.commit(head, tree, changes, message);
      const shas = new Map();
      for (const p of pushed) if (p.text !== '') shas.set(p.path, await blobSha(p.text));
      await tx(['docs', 'recs', 'meta'], 'readwrite', async (docs, recs, meta) => {
        const known = (await ask(meta.get('shas'))) || {};
        for (const p of pushed) {
          if (p.text === '') delete known[p.path]; else known[p.path] = shas.get(p.path);
          const cur = await ask(docs.get(p.path));
          if (!cur) continue;
          if (p.text === '' && cur.text === p.raw) { await ask(docs.delete(p.path)); continue; }
          cur.baseText = p.text;
          cur.baseSha = shas.get(p.path) || null;
          await ask(docs.put(flag(cur)));
        }
        await ask(meta.put(known, 'shas'));
        for (const id of sent) {
          const r = await ask(recs.get(id));
          if (r) { r.state = 'sent'; r.sentAt = Date.now(); r.error = null; await ask(recs.put(r)); }
        }
        await ask(meta.put(c.commit, 'head'));
        await ask(meta.put(c.tree, 'tree'));
      });
      if (sent.length) notify({ type: 'recs' });
    }
    return { pulled: pulled.length, pushed: changes.length, paths: [...new Set(pulled.concat(pushed.map((p) => p.path)))] };
  }

  async function patchRec(id, fields) {
    await tx(['recs'], 'readwrite', async (s) => {
      const r = await ask(s.get(id));
      if (r) await ask(s.put(Object.assign(r, fields)));
    });
  }

  async function pull(gh, snap) {
    const known = await getMeta('shas', {});
    const changed = [], gone = [];
    for (const [path, sha] of snap.files) if (isDoc(path) && known[path] !== sha) changed.push([path, sha]);
    for (const path of Object.keys(known)) if (!snap.files.has(path)) gone.push(path);
    // A big archive downloads in parts; an interrupted download continues where it stopped.
    const touched = [];
    for (let i = 0; i < changed.length; i += 240) {
      const part = changed.slice(i, i + 240);
      const texts = await gh.texts(part.map((c) => c[1]));
      await tx(['docs', 'meta'], 'readwrite', async (s, meta) => {
        const now = (await ask(meta.get('shas'))) || {};
        for (const [path, sha] of part) {
          const theirs = texts.get(sha);
          const d = await ask(s.get(path));
          if (!d) await ask(s.put({ path, text: theirs, baseText: theirs, baseSha: sha, updated: Date.now() }));
          else if (d.baseSha !== sha) {
            const text = isDirty(d) ? merge3(d.baseText, d.text, theirs, 'other version, ' + stamp(new Date(d.updated || Date.now()))) : theirs;
            await ask(s.put(flag(Object.assign(d, { text, baseText: theirs, baseSha: sha }))));
          }
          now[path] = sha;
          touched.push(path);
        }
        await ask(meta.put(now, 'shas'));
      });
      if (changed.length > 240) notify({ type: 'docs', paths: part.map((c) => c[0]), left: Math.max(0, changed.length - i - 240) });
    }
    if (gone.length) {
      await tx(['docs', 'meta'], 'readwrite', async (s, meta) => {
        const now = (await ask(meta.get('shas'))) || {};
        for (const path of gone) {
          delete now[path];
          const cur = await ask(s.get(path));
          if (!cur) continue;
          if (isDirty(cur) && forFile(cur.text)) await ask(s.put(flag(Object.assign(cur, { baseText: '', baseSha: null })))); // changed here: it will go back to the cloud
          else await ask(s.delete(path));
          touched.push(path);
        }
        await ask(meta.put(now, 'shas'));
      });
    }

    // A sent recording that is no longer in the queue has been transcribed.
    let recsChanged = false;
    for (const r of await getAll('recs')) {
      if (r.state !== 'sent') continue;
      const sha = snap.files.get(jobPath(r.id));
      if (!sha) {
        await patchRec(r.id, { state: 'done', doneAt: Date.now(), error: null });
        recsChanged = true;
      } else {
        let job = null;
        try { job = JSON.parse(await gh.text(sha)); } catch (e) { if (e instanceof OfflineError || e instanceof ApiError) throw e; }
        if (job && job.error && job.error !== r.error) { await patchRec(r.id, { error: job.error }); recsChanged = true; }
      }
    }
    if (touched.length && changed.length <= 240) notify({ type: 'docs', paths: touched });
    if (recsChanged) notify({ type: 'recs' });
    return touched;
  }

  /* ---------- recordings ---------- */
  const newId = () => {
    const d = new Date(), p = (n, l) => String(n).padStart(l || 2, '0');
    const rnd = [...crypto.getRandomValues(new Uint8Array(2))].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rnd}`;
  };
  const putRec = (rec) => tx(['recs'], 'readwrite', (s) => ask(s.put(rec))).then(() => notify({ type: 'recs' }));
  const addChunk = (rec, n, data) => tx(['chunks'], 'readwrite', (s) => ask(s.put({ rec, n, data })));
  const chunkRange = (id) => IDBKeyRange.bound([id, -1], [id, Infinity]);

  // Joins the chunks into one recording. Also works after the page was closed while recording.
  async function finishRec(id, fields) {
    const rec = await tx(['recs', 'chunks'], 'readwrite', async (recs, chunks) => {
      const r = await ask(recs.get(id));
      if (!r) return null;
      const parts = await ask(chunks.getAll(chunkRange(id)));
      await ask(chunks.delete(chunkRange(id)));
      if (!parts.length) { await ask(recs.delete(id)); return null; }
      Object.assign(r, { seconds: r.seconds || parts.length * 3 }, fields, {
        state: (fields && fields.state) || 'local', // 'bin' = discarded, can still be undone
        blob: new Blob(parts.map((p) => p.data), { type: r.mime }),
      });
      await ask(recs.put(r));
      return r;
    });
    notify({ type: 'recs' });
    return rec;
  }
  async function dropRec(id) {
    await tx(['recs', 'chunks'], 'readwrite', async (recs, chunks) => {
      await ask(recs.delete(id));
      await ask(chunks.delete(chunkRange(id)));
    });
    notify({ type: 'recs' });
  }
  // Send again: the sound is still on the device.
  async function retryRec(id) {
    await patchRec(id, { state: 'local', blobSha: null, error: null });
    notify({ type: 'recs' });
  }
  async function purgeAudio() {
    const limit = Date.now() - AUDIO_DAYS * 864e5;
    const old = (await getAll('recs')).filter((r) => r.state === 'done' && (r.doneAt || 0) < limit);
    for (const r of old) await dropRec(r.id);
  }

  /* ---------- disconnecting the device ---------- */
  async function wipe() {
    await tx(['docs', 'recs', 'chunks', 'meta'], 'readwrite', async (...s) => { for (const x of s) await ask(x.clear()); });
    notify({ type: 'wipe' });
  }

  root.Core = {
    getAll, getMeta, setMeta, getDoc, getDocs, saveDoc, isDirty, merge3, sync, GitHub, ApiError, OfflineError, explain,
    newId, putRec, patchRec, addChunk, finishRec, dropRec, retryRec, wipe, blobSha, forFile, tidy,
    onChange: (f) => { listeners.add(f); return () => listeners.delete(f); }, notify,
  };
})(typeof self !== 'undefined' ? self : globalThis);
