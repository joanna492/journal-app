/* app.js - look and behavior. Data and sync are in core.js. */
(function () {
  'use strict';
  const C = window.Core;

  /* ---------- small things ---------- */
  const $ = (s, r) => (r || document).querySelector(s);
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
    return el;
  }
  const ICON = {
    left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7',
    sync: 'M20 11a8 8 0 0 0-14.3-4.2L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4.2L20 15M20 20v-5h-5',
    page: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3', list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
    cards: 'M8 4h11v13H8zM5 8v12h11', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    file: 'M12 16V4M7 9l5-5 5 5M5 20h14', find: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
    pause: 'M9 6v12M15 6v12', play: 'M8 5l11 7-11 7z', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  };
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'i'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICON[name]); s.append(p);
    return s;
  }
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const clock = (sec) => { sec = Math.max(0, Math.round(sec || 0)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };

  let toastTimer = 0;
  function toast(text, action, fn, ms) {
    const t = $('#toast');
    t.replaceChildren(h('span', {}, text));
    if (action) t.append(h('button', { onclick: () => { t.hidden = true; fn(); } }, action));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || (action ? 8000 : 4500));
  }

  /* ---------- dates ---------- */
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const noon = (s) => new Date(s + 'T12:00:00');
  const shift = (s, n) => { const d = noon(s); d.setDate(d.getDate() + n); return iso(d); };
  const today = () => iso(new Date());
  const fmt = (o) => new Intl.DateTimeFormat('en-US', Object.assign({ hourCycle: 'h23' }, o));
  function dayName(s) {
    const d = noon(s), t = today();
    const rel = s === t ? 'today' : s === shift(t, -1) ? 'yesterday' : s === shift(t, 1) ? 'tomorrow' : '';
    const big = fmt({ day: 'numeric', month: 'long' }).format(d); // always one line; another year goes below
    const year = d.getFullYear() === new Date().getFullYear() ? '' : ', ' + d.getFullYear();
    return { big, sub: fmt({ weekday: 'long' }).format(d) + (rel ? ', ' + rel : year) };
  }
  const monthName = (m) => fmt({ month: 'long', year: 'numeric' }).format(noon(m + '-01'));
  // In the morning you talk about yesterday, in the afternoon about today.
  const usualDay = () => (new Date().getHours() < 12 ? shift(today(), -1) : today());

  // Claude reads new recordings at these times, so this is when the text appears.
  const CHECKS = ['10:05', '18:05'];
  function nextCheck(sentAt) {
    const d = new Date(sentAt || Date.now()), hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const t = CHECKS.find((c) => c > hm);
    return (!t && iso(d) === today() ? 'tomorrow ' : '') + 'after ' + (t || CHECKS[0]);
  }

  /* ---------- files: my entry and the corrections Claude made to it ---------- */
  const entry = (day) => `journal/${day.slice(0, 4)}/${day}.md`;
  const fixes = (day) => `corrections/${day.slice(0, 4)}/${day}.md`;
  const dayOf = (p) => (p.match(/\d{4}-\d{2}-\d{2}/) || [''])[0];

  /* ---------- state ---------- */
  const S = {
    docs: new Map(), recs: [], waiting: [], cfg: null,
    view: { name: 'day', day: usualDay() },
    q: '', month: today().slice(0, 7),
    syncing: false, error: null, lastSync: 0, install: null,
  };
  const text = (p) => { const d = S.docs.get(p); return d ? d.text : ''; };
  const wide = () => matchMedia('(min-width: 960px)').matches;

  // Without an argument loads everything (start), with a list of paths only those documents.
  async function reload(paths) {
    const [docs, recs, waiting, cfg, error, lastSync] = await Promise.all([
      paths ? C.getDocs(paths) : C.getAll('docs'), C.getAll('recs'), C.getMeta('waiting', []), C.getMeta('config'), C.getMeta('lastError'), C.getMeta('lastSync', 0)]);
    if (paths) for (const [p, d] of docs) { if (d) S.docs.set(p, d); else S.docs.delete(p); }
    else S.docs = new Map(docs.map((d) => [d.path, d]));
    S.recs = recs; S.waiting = waiting; S.cfg = cfg; S.error = error || null; S.lastSync = lastSync;
  }

  /* ---------- screen addresses ---------- */
  const hush = (url) => { try { history.replaceState(null, '', url); } catch (_) { /* framed preview */ } };
  const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
  const goDay = (day) => go('#/day/' + day);
  function route() {
    const [, name, a] = (location.hash || '').split('/');
    if (name === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(a || '')) S.view = { name: 'day', day: a };
    else if (name === 'entries' && !wide()) S.view = { name: 'entries' };
    else if (name === 'record') { S.view = { name: 'day', day: usualDay() }; hush('#/'); render(); startLive(); return; }
    else if (name === 'anki' || name === 'settings') S.view = { name };
    else S.view = { name: 'day', day: usualDay() };
    render();
  }

  function render() {
    if (live.on && currentPath() !== live.doc) { goDay(dayOf(live.doc)); toast('Stop the recording first.'); return; }
    flush();
    const main = $('#main');
    const v = S.view.name;
    main.replaceChildren(v === 'entries' ? listView() : v === 'anki' ? ankiView() : v === 'settings' ? settingsView() : pageView());
    if (v === 'day') fillPage();
    renderNav(); renderSide();
    document.title = v === 'day' ? dayName(S.view.day).big + ' - Journal' : 'Journal';
  }

  function navItems() {
    const n = pendingCards().length;
    return [
      ['day', 'Day', 'page', () => go('#/')],
      ['entries', 'Entries', 'list', () => go('#/entries')],
      ['anki', 'Anki', 'cards', () => go('#/anki'), n],
    ];
  }
  function renderNav() {
    const cur = S.view.name === 'settings' ? 'entries' : S.view.name;
    $('#nav').replaceChildren(...navItems().map(([id, label, ic, fn, n]) =>
      h('button', { onclick: fn, 'aria-current': cur === id ? 'page' : null }, icon(ic), label, n ? h('span', { class: 'badge', 'aria-label': n + ' new' }, String(n)) : null)));
  }
  let sideList = null;
  function renderSide() {
    const side = $('#side');
    if (!wide()) { side.replaceChildren(); sideList = null; return; }
    const n = pendingCards().length;
    const nav = h('div', { class: 'side-nav' },
      h('button', { onclick: () => go('#/'), 'aria-current': S.view.name === 'day' ? 'page' : null }, 'Day'),
      h('button', { onclick: () => go('#/anki'), 'aria-current': S.view.name === 'anki' ? 'page' : null }, 'Anki ', n ? h('span', { class: 'badge' }, String(n)) : null),
      h('button', { onclick: () => go('#/settings'), 'aria-current': S.view.name === 'settings' ? 'page' : null }, 'Settings'));
    if (sideList && side.contains(sideList)) {
      side.querySelector('.side-nav').replaceWith(nav);
      fillRows(sideList);
      return;
    }
    sideList = listBody();
    side.replaceChildren(h('div', { class: 'side-head' }, nav), h('div', { class: 'scroll' }, sideList));
  }

  /* ---------- the page of a day ---------- */
  const page = { path: null, saved: '', ta: null, timer: 0 };
  const currentPath = () => (S.view.name === 'day' ? entry(S.view.day) : null);

  function pageView() {
    const day = S.view.day, n = dayName(day);
    const pick = h('input', { type: 'date', class: 'date-in', tabindex: '-1', 'aria-hidden': 'true', value: day, onchange: (e) => { if (e.target.value) goDay(e.target.value); } });
    const sheet = h('div', { class: 'sheet', onclick: (e) => { if (e.target === e.currentTarget && page.ta && !live.on) page.ta.focus(); } });
    return h('section', { class: 'view' },
      h('header', { class: 'top' },
        h('div', { class: 'date' }, h('button', { onclick: () => { try { pick.showPicker(); } catch (_) { pick.focus(); pick.click(); } }, 'aria-label': n.big + ', ' + n.sub + '. Choose another day' }, h('h1', {}, n.big), h('p', {}, n.sub)), pick),
        h('button', { class: 'ib', 'aria-label': 'Previous day', onclick: () => goDay(shift(day, -1)) }, icon('left')),
        h('button', { class: 'ib', 'aria-label': 'Next day', onclick: () => goDay(shift(day, 1)) }, icon('right')),
        h('button', { class: 'ib syncer', id: 'syncer', onclick: manualSync }, icon('sync'))),
      h('div', { id: 'strips' }), h('div', { class: 'scroll' }, sheet), h('div', { class: 'bar', id: 'bar' }));
  }

  // Something came from the cloud or another tab: refresh what is visible without touching the text being written.
  let shownCards = '';
  function refresh() {
    absorb();
    renderTakes(); renderFixes(); renderStrips(); renderNav(); renderSyncer();
    if (sideList) fillRows(sideList);
    if (S.view.name === 'entries') fillRows($('#main .rows').parentNode);
    if (S.view.name === 'settings' && S.cfg && !$('.range')) render(); // the first entries have just arrived
    if (S.view.name === 'anki' && pendingCards().map((c) => c.raw).join('\n') !== shownCards) render();
  }

  function fillPage() {
    page.path = currentPath(); page.saved = text(page.path);
    page.ta = h('textarea', { placeholder: 'Record or write how this day went.', 'aria-label': 'Entry', spellcheck: 'true', lang: 'en', oninput: onType, onfocus: () => document.body.classList.add('typing'), onblur: () => { document.body.classList.remove('typing'); flush(); } });
    page.ta.value = page.saved;
    $('.sheet').replaceChildren(page.ta, h('div', { id: 'state' }), h('div', { id: 'takes' }),
      h('div', { class: 'live', id: 'live', hidden: true }, h('div', { class: 'count', id: 'count', role: 'timer' }, h('span', { class: 'digits' })), h('canvas', { role: 'img', 'aria-label': 'Sound wave' })),
      h('section', { class: 'fixes', id: 'fixes', 'aria-label': 'Corrections', hidden: true }));
    grow();
    renderTakes(); renderFixes(); renderBar(); renderStrips(); renderSyncer();
  }

  // What Claude corrected in this entry, under the entry itself.
  function renderFixes() {
    const box = $('#fixes');
    if (!box) return;
    const day = S.view.day, lines = text(fixes(day)).split('\n').filter((l) => l.trim());
    const cards = pendingCards().filter((c) => c.path === 'anki/' + day + '.txt').length;
    box.hidden = !lines.length;
    box.replaceChildren(...lines.map((l) => (/^#+ /.test(l) ? h('h2', {}, l.replace(/^#+ /, '')) : fixLine(l))),
      cards ? h('button', { class: 'link', onclick: () => go('#/anki') }, count(cards, 'new card') + ' for Anki') : '');
  }
  // "what I said" → the right form (Polish equivalent): the rule
  function fixLine(l) {
    const m = /^["“](.+?)["”] → (.+?)(?: \(([^)]+)\))?(?:: (.+))?$/.exec(l.trim());
    if (!m) return h('p', {}, l);
    return h('p', {}, h('b', {}, m[2].replace(/^["“]|["”]$/g, '')), m[3] ? ' (' + m[3] + ')' : '', h('small', {}, 'You said “' + m[1] + '”.' + (m[4] ? ' ' + m[4][0].toUpperCase() + m[4].slice(1) : '')));
  }
  function grow() {
    const ta = page.ta;
    if (!ta || (window.CSS && CSS.supports('field-sizing: content'))) return;
    ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
  }
  function onType() { grow(); clearTimeout(page.timer); page.timer = setTimeout(flush, 500); }
  function flush() {
    clearTimeout(page.timer);
    if (!page.ta || !page.path) return;
    const now = page.ta.value;
    if (now === page.saved) return;
    page.saved = now;
    const old = S.docs.get(page.path) || { path: page.path, baseText: '', baseSha: null };
    S.docs.set(page.path, Object.assign({}, old, { text: now, updated: Date.now() }));
    C.saveDoc(page.path, now).then(() => soonSync(4000), () => toast('Couldn’t save on this device. Check the free space.'));
    renderSyncer();
  }
  // The text changed in the background (sync, another tab).
  function absorb() {
    if (!page.ta || !page.path) return;
    const fresh = text(page.path), mine = page.ta.value;
    if (fresh === page.saved) return;
    const next = mine === page.saved ? fresh : C.merge3(page.saved, mine, fresh, 'other version');
    page.saved = fresh;
    if (next !== mine) {
      const at = page.ta.selectionStart, had = document.activeElement === page.ta;
      page.ta.value = next;
      if (had) page.ta.setSelectionRange(at, at);
      grow();
    }
    if (next !== fresh) onType();
  }

  function renderStrips() {
    const box = $('#strips');
    if (!box) return;
    const inbox = S.recs.filter((r) => r.state === 'inbox');
    const kids = [];
    if (inbox.length) {
      kids.push(h('div', { class: 'strip' }, h('span', {}, inbox.length === 1 ? 'A shared recording is waiting. Which day is it about?' : inbox.length + ' shared recordings are waiting. Which day are they about?'),
        h('button', { onclick: () => placeInbox(inbox) }, 'This one'),
        h('button', { onclick: async () => { for (const r of inbox) await C.dropRec(r.id); } }, 'Delete')));
    }
    if (S.cfg && S.cfg.demo) {
      kids.push(h('div', { class: 'strip' }, h('span', {}, 'Preview with sample entries. The transcribed text is always the same here.')));
    } else if (!S.cfg) {
      kids.push(h('div', { class: 'strip' }, h('span', {}, 'Entries are only on this device for now.'), h('button', { onclick: () => go('#/settings') }, 'Connect')));
    } else if (S.error && !S.error.offline) {
      kids.push(h('div', { class: 'strip' }, h('span', {}, S.error.text), S.error.status === 401 || S.error.status === 403 || S.error.status === 404 ? h('button', { onclick: () => go('#/settings') }, 'Settings') : null));
    }
    box.replaceChildren(...kids);
  }

  /* ---------- recordings on the page ---------- */
  function renderTakes() {
    const box = $('#takes');
    if (!box) return;
    const path = page.path;
    const mine = S.recs.filter((r) => r.doc === path && ['local', 'sent', 'done'].includes(r.state)).sort((a, b) => (a.id < b.id ? -1 : 1));
    if (box.querySelector('audio') && box.dataset.key === keyOf(mine)) return; // don't interrupt playback
    box.dataset.key = keyOf(mine);
    box.replaceChildren(...mine.map(takeRow));
    mine.forEach((r, i) => { const c = box.children[i].querySelector('canvas'); if (c) new Wave(c).whole(r.levels); });
    const st = $('#state');
    const wait = S.waiting.includes(path);
    st.replaceChildren(...(wait ? [h('div', { class: 'note' }, 'Straight from the recording. English not checked yet.')] : []));
  }
  const keyOf = (list) => list.map((r) => r.id + r.state + (r.error || '')).join();
  function takeRow(r) {
    const when = fmt({ day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(r.created));
    let state, act = null;
    const late = r.state === 'sent' && Date.now() - (r.sentAt || 0) > 26 * 3600e3;
    if (r.error) { state = h('span', { class: 'err' }, r.error); act = ['Send again', () => C.retryRec(r.id).then(() => soonSync(0))]; }
    else if (r.state === 'done') state = null;
    else if (late) { state = h('span', {}, 'Taking longer than usual'); act = ['Send again', () => C.retryRec(r.id).then(() => soonSync(0))]; }
    else if (r.state === 'sent') state = h('span', {}, S.cfg && S.cfg.demo ? 'Transcribing' : 'Text ' + nextCheck(r.sentAt));
    else if (!S.cfg) state = h('span', {}, 'Not connected yet');
    else if (!navigator.onLine) state = h('span', {}, 'Waiting for internet');
    else state = h('span', {}, S.syncing ? 'Sending' : 'Waiting to be sent');
    const box = h('div', { class: 'take' }, r.state === 'done' ? null : h('canvas', { role: 'img', 'aria-label': 'Sound wave' }));
    const row = h('div', { class: 'row' }, r.state === 'done' ? h('span', {}, 'Recording ' + (r.seconds ? clock(r.seconds) : '')) : h('b', {}, clock(r.seconds)), state, h('span', { class: 'sp' }), h('span', { class: 'links' },
      act ? h('button', { class: 'link', onclick: act[1] }, act[0]) : null,
      r.blob ? h('button', { class: 'link', onclick: (e) => listen(box, r, e.target) }, 'Play') : null,
      r.state === 'sent' && !r.error && !late ? null : h('button', { class: 'link', 'aria-label': 'Delete the recording from ' + when, onclick: () => removeTake(r) }, 'Delete')));
    box.append(row);
    return box;
  }
  function listen(box, r, btn) {
    const old = box.querySelector('audio');
    if (old) { old.pause(); URL.revokeObjectURL(old.src); old.remove(); btn.textContent = 'Play'; return; }
    const a = h('audio', { controls: true, src: URL.createObjectURL(r.blob) });
    box.append(a); btn.textContent = 'Close'; a.play().catch(() => {});
  }
  async function removeTake(r) {
    const before = r.state;
    await C.patchRec(r.id, { state: 'bin' }); await reload([]); renderTakes();
    toast(before === 'done' ? 'Recording deleted. The text stays.' : 'Recording deleted.', 'Undo', async () => { await C.patchRec(r.id, { state: before }); await reload([]); renderTakes(); });
    setTimeout(async () => { const x = (await C.getAll('recs')).find((y) => y.id === r.id); if (x && x.state === 'bin') C.dropRec(r.id); }, 9000);
  }
  async function placeInbox(list) {
    for (const r of list) await C.patchRec(r.id, { state: 'local', doc: page.path, date: dayOf(page.path) });
    await reload([]); renderTakes(); renderStrips(); soonSync(0);
  }

  /* ---------- recording bar ---------- */
  function renderBar() {
    const bar = $('#bar');
    if (!bar) return;
    if (live.on) {
      bar.replaceChildren(
        h('button', { class: 'side', onclick: discardLive }, icon('trash'), 'Discard'),
        h('button', { class: 'main', onclick: stopLive }, h('span', { class: 'stop' }), 'Save'),
        h('button', { class: 'side', onclick: pauseLive }, icon(live.paused ? 'play' : 'pause'), live.paused ? 'Resume' : 'Pause'));
    } else {
      const file = h('input', { type: 'file', accept: 'audio/*,.m4a,.mp3,.ogg,.wav,.amr,.3gp,.aac', multiple: true, hidden: true, onchange: (e) => addFiles([...e.target.files]) });
      bar.replaceChildren(
        h('button', { class: 'main', id: 'record', onclick: startLive }, h('span', { class: 'dot' }), 'Record'),
        h('button', { class: 'side', onclick: () => file.click() }, icon('file'), 'From file'), file);
    }
  }
  async function addFiles(files) {
    for (const f of files) {
      if (f.size > 40e6) { toast('The file “' + f.name + '” is too big (limit 40 MB).'); continue; }
      const seconds = await new Promise((res) => {
        const a = new Audio(); const u = URL.createObjectURL(f);
        const end = (v) => { URL.revokeObjectURL(u); res(v); };
        a.onloadedmetadata = () => end(isFinite(a.duration) ? a.duration : 0); a.onerror = () => end(0); setTimeout(() => end(0), 4000); a.src = u;
      });
      await C.putRec({ id: C.newId(), doc: page.path, date: dayOf(page.path), created: new Date(f.lastModified || Date.now()).toISOString(), seconds, mime: f.type || 'audio/mp4', levels: null, state: 'local', blob: f });
    }
    await reload([]); renderTakes(); soonSync(0);
  }

  /* ---------- recording ---------- */
  const live = {
    on: false, paused: false, doc: null, rec: null, mr: null, stream: null, ctx: null, an: null, lock: null, t0: 0, acc: 0, n: 0, writes: [], levels: [], wave: null, loud: 0,
    seconds() { return (this.acc + (this.on && !this.paused ? Date.now() - this.t0 : 0)) / 1000; },
  };
  const pickMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';

  async function startLive() {
    if (live.on || live.starting) return;
    live.starting = true;
    flush();
    let stream = null;
    try {
      if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('missing');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: false, autoGainControl: true } });
    } catch (e) {
      live.starting = false;
      if (window.DemoVoice) { stream = null; live.starting = true; }
      else {
        toast(e.name === 'NotAllowedError' ? 'The browser can’t use the microphone. Tap the icon next to the page address and turn on Microphone.'
          : e.name === 'NotFoundError' ? 'No microphone found. Connect one and try again.' : 'This browser can’t record. Use Chrome or add a recording from a file.', null, null, 8000);
        return;
      }
    }
    const mime = stream ? pickMime() : 'audio/webm';
    live.rec = { id: C.newId(), doc: page.path, date: dayOf(page.path), created: new Date().toISOString(), seconds: 0, mime: mime || 'audio/webm', levels: null, state: 'rec' };
    await C.putRec(live.rec);
    Object.assign(live, { on: true, paused: false, doc: page.path, stream, t0: Date.now(), acc: 0, n: 0, writes: [], levels: [], starting: false, ending: null });

    if (stream) {
      live.mr = new MediaRecorder(stream, Object.assign({ audioBitsPerSecond: 32000 }, mime ? { mimeType: mime } : {}));
      // The sound is saved every 3 seconds, so closing the page doesn't lose the recording.
      live.mr.ondataavailable = (e) => { if (e.data && e.data.size) live.writes.push(C.addChunk(live.rec.id, live.n++, e.data)); };
      live.mr.start(3000);
      stream.getAudioTracks()[0].onended = () => { if (live.on) stopLive().then(() => toast('The microphone was turned off. The recording is saved up to that moment.')); };
      live.ctx = new (window.AudioContext || window.webkitAudioContext)();
      live.an = live.ctx.createAnalyser(); live.an.fftSize = 1024;
      live.ctx.createMediaStreamSource(stream).connect(live.an);
    }
    keepAwake();
    const box = $('#live'); box.hidden = false;
    live.wave = new Wave($('canvas', box)); live.loud = 0; showCount();
    renderBar();
    box.scrollIntoView({ block: 'end' });
    requestAnimationFrame(tick);
  }
  async function keepAwake() {
    try { live.lock = await navigator.wakeLock.request('screen'); } catch (_) { live.lock = null; }
  }
  let lastTick = 0, lastLevel = 0;
  const wave = new Float32Array(1024);
  function tick(now) {
    if (!live.on) return;
    const dt = Math.min(0.1, (now - (lastTick || now)) / 1000); lastTick = now;
    if (!live.paused) {
      let v;
      if (live.an) {
        live.an.getFloatTimeDomainData(wave);
        let s = 0; for (let i = 0; i < wave.length; i++) s += wave[i] * wave[i];
        const db = 10 * Math.log10(s / wave.length + 1e-9);
        v = Math.max(0, Math.min(1, (db + 50) / 32));
      } else v = window.DemoVoice(live.seconds());
      live.wave.push(v, dt);
      live.loud += (v - live.loud) * Math.min(1, dt * 14); // smooth, no flicker
      if (now - lastLevel > 100) { live.levels.push(Math.round(v * 255)); lastLevel = now; }
    }
    showCount();
    requestAnimationFrame(tick);
  }
  // Timer: the louder you speak, the bolder the digits, so you can see that the microphone hears you.
  function showCount() {
    const box = $('#count .digits');
    if (!box) return;
    const t = clock(live.seconds());
    if (box.dataset.t !== t) {
      if (box.childNodes.length !== t.length) box.replaceChildren(...[...t].map((c) => h('i', { class: c === ':' ? 'c' : '' }, c)));
      else [...t].forEach((c, i) => { if (box.childNodes[i].textContent !== c) box.childNodes[i].textContent = c; });
      box.dataset.t = t;
    }
    box.style.fontWeight = live.paused ? 200 : Math.round(200 + (calm ? 0.5 : live.loud) * 700);
    $('#count').classList.toggle('still', live.paused);
  }
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function pauseLive() {
    if (live.paused) { live.paused = false; live.t0 = Date.now(); if (live.mr) live.mr.resume(); }
    else { live.acc += Date.now() - live.t0; live.paused = true; if (live.mr) live.mr.pause(); }
    renderBar();
  }
  // Stops recording and waits until the last chunk is saved.
  async function endLive(state) {
    if (live.ending) return live.ending;
    live.ending = (async () => {
      const seconds = live.seconds(), rec = live.rec;
      if (live.mr && live.mr.state !== 'inactive') await new Promise((res) => { live.mr.onstop = res; live.mr.stop(); });
      else if (!live.mr) live.writes.push(C.addChunk(rec.id, 0, new Blob(['preview'])));
      await Promise.all(live.writes);
      live.on = false; lastTick = 0;
      if (live.stream) live.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
      if (live.ctx) live.ctx.close();
      if (live.lock) live.lock.release().catch(() => {});
      Object.assign(live, { mr: null, stream: null, ctx: null, an: null, lock: null });
      const done = await C.finishRec(rec.id, { seconds, levels: Uint8Array.from(live.levels), state });
      await reload([]);
      const box = $('#live'); if (box) box.hidden = true;
      renderBar(); renderTakes();
      return done;
    })();
    return live.ending;
  }
  async function stopLive() {
    const r = await endLive('local');
    if (!r) { toast('The recording is empty.'); return; }
    const t = $('#takes'); if (t && t.lastChild) t.lastChild.scrollIntoView({ block: 'nearest' });
    if (S.cfg && !navigator.onLine) toast('Saved on this device. It will be sent when the internet is back.');
    soonSync(0);
  }
  async function discardLive() {
    const r = await endLive('bin');
    if (!r) return;
    toast('Recording discarded.', 'Undo', async () => { await C.patchRec(r.id, { state: 'local' }); await reload([]); renderTakes(); soonSync(0); });
    setTimeout(async () => { const x = (await C.getAll('recs')).find((y) => y.id === r.id); if (x && x.state === 'bin') C.dropRec(r.id); }, 9000);
  }

  /* Sound wave: one bar per 60 ms. Live it moves left; a saved recording fits in whole. */
  class Wave {
    constructor(canvas) {
      this.c = canvas; this.g = canvas.getContext('2d');
      const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1;
      this.w = Math.max(40, r.width); this.h = Math.max(20, r.height);
      canvas.width = Math.round(this.w * d); canvas.height = Math.round(this.h * d);
      this.g.scale(d, d);
      this.max = Math.floor((this.w + 2) / 5);
      this.bars = []; this.top = 0; this.t = 0;
    }
    push(v, dt) {
      this.top = Math.max(this.top, v); this.t += dt;
      if (this.t < 0.06) return;
      this.bars.push(this.top); this.top = 0; this.t = 0;
      if (this.bars.length > this.max) this.bars.shift();
      this.draw();
    }
    whole(levels) {
      const l = levels && levels.length ? levels : null, n = this.max;
      this.bars = Array.from({ length: n }, (_, i) => {
        if (!l) return 0;
        const from = Math.floor((i / n) * l.length), to = Math.max(from + 1, Math.floor(((i + 1) / n) * l.length));
        let m = 0; for (let k = from; k < to && k < l.length; k++) m = Math.max(m, l[k]);
        return m / 255;
      });
      this.draw();
    }
    draw() {
      const g = this.g;
      g.clearRect(0, 0, this.w, this.h); g.fillStyle = '#fff';
      this.bars.forEach((v, i) => { const y = Math.max(3, v * v * this.h); g.beginPath(); g.roundRect(i * 5, (this.h - y) / 2, 3, y, 1.5); g.fill(); });
    }
  }

  /* ---------- sync ---------- */
  let syncTimer = 0;
  function soonSync(ms) { clearTimeout(syncTimer); if (S.cfg) syncTimer = setTimeout(runSync, ms); }
  async function runSync() {
    if (!S.cfg) return null;
    flush();
    S.syncing = true; renderSyncer(); renderTakes();
    // Register a background send before the normal one: the browser finishes it if you close the page right away.
    if (S.recs.some((r) => r.state === 'local')) await inBackground();
    const r = await C.sync();
    S.syncing = false;
    await reload((r.result && r.result.paths) || r.paths || []); refresh(); plan();
    return r;
  }
  async function inBackground() {
    if (window.DemoRepo || !navigator.serviceWorker || !navigator.serviceWorker.controller) return;
    try { const r = await navigator.serviceWorker.ready; if (r.sync) await r.sync.register('send'); } catch (_) { /* without background sending it goes out when the page is opened */ }
  }
  async function manualSync() {
    if (!S.cfg) { go('#/settings'); return; }
    const r = await runSync();
    if (r && r.ok) toast('Synced.'); else if (r && r.error) toast(r.error.text, null, null, 7000);
  }
  function renderSyncer() {
    const b = $('#syncer');
    if (!b) return;
    const n = waitingCount();
    b.className = 'ib syncer' + (S.syncing ? ' busy' : S.error && !S.error.offline ? ' bad' : n ? ' wait' : '');
    const last = S.lastSync ? 'last at ' + fmt({ hour: '2-digit', minute: '2-digit' }).format(new Date(S.lastSync)) : 'not synced yet';
    b.title = S.syncing ? 'Syncing' : n ? `Sync (${count(n, 'change')} waiting)` : 'Sync, ' + last;
    b.setAttribute('aria-label', b.title);
  }
  const waitingCount = () => [...S.docs.values()].filter((d) => d.dirty || (d.text !== d.baseText && C.isDirty(d))).length + S.recs.filter((r) => r.state === 'local').length;
  // Look more often while a recording is being transcribed.
  let planTimer = 0;
  function plan() {
    clearTimeout(planTimer);
    if (!S.cfg || document.hidden) return;
    const busy = S.recs.some((r) => r.state === 'sent' && !r.error && Date.now() - (r.sentAt || 0) < 26 * 3600e3);
    planTimer = setTimeout(runSync, window.DemoRepo ? 1500 : busy ? 60e3 : 5 * 60e3);
  }

  /* ---------- list of entries ---------- */
  function listView() {
    return h('section', { class: 'view' }, h('div', { class: 'scroll' }, h('div', { class: 'plain' },
      h('div', { class: 'head' }, h('h1', {}, 'Entries'), h('button', { class: 'ib', 'aria-label': 'Settings', onclick: () => go('#/settings') }, icon('gear'))),
      listBody())));
  }
  function listBody() {
    const box = h('div', {});
    const find = h('label', { class: 'find' }, icon('find'), h('span', { class: 'vh' }, 'Search'), h('input', { type: 'search', placeholder: 'Search all entries', value: S.q, oninput: (e) => { S.q = e.target.value; clearTimeout(box.wait); box.wait = setTimeout(() => fillRows(box), 120); } }));
    box.append(find, h('div', { class: 'month' }), h('ul', { class: 'rows' }), h('div', { class: 'more' }));
    fillRows(box);
    return box;
  }
  const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
  const folded = new WeakMap();
  const foldDoc = (p) => { const d = S.docs.get(p); let f = folded.get(d); if (f === undefined) { f = fold(d.text); folded.set(d, f); } return f; };

  function fillRows(box) {
    const month = box.querySelector('.month'), rows = box.querySelector('.rows'), more = box.querySelector('.more');
    const all = [...S.docs.keys()].filter((p) => !p.startsWith('anki/') && text(p).trim());
    const q = fold(S.q.trim());
    month.hidden = !!q;
    more.replaceChildren();
    if (q) {
      const hits = all.filter((p) => foldDoc(p).includes(q)).sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || b.localeCompare(a));
      rows.replaceChildren(...hits.slice(0, 100).map((p) => rowFor(p, q)));
      if (!hits.length) more.append(h('p', { class: 'empty' }, 'Nothing matches “' + S.q.trim() + '”.'));
      return;
    }
    const days = all.filter((p) => p.startsWith('journal/'));
    const months = [...new Set(days.map((p) => dayOf(p).slice(0, 7)).concat(today().slice(0, 7), S.month))].filter(Boolean).sort().reverse();
    const i = months.indexOf(S.month);
    const pick = (m) => { S.month = m; fillRows(box); };
    month.replaceChildren(
      h('button', { class: 'ib', 'aria-label': 'Earlier month', disabled: i >= months.length - 1, onclick: () => pick(months[i + 1]) }, icon('left')),
      h('select', { 'aria-label': 'Month', onchange: (e) => pick(e.target.value) }, months.map((m) => h('option', { value: m, selected: m === S.month }, monthName(m)))),
      h('button', { class: 'ib', 'aria-label': 'Later month', disabled: i <= 0, onclick: () => pick(months[i - 1]) }, icon('right')));
    const show = days.filter((p) => dayOf(p).startsWith(S.month)).sort().reverse();
    rows.replaceChildren(...show.map((p) => rowFor(p)));
    if (!show.length) more.append(h('p', { class: 'empty' }, 'No entries this month yet.'));
  }
  function rowFor(p, q) {
    const d = dayOf(p), dt = noon(d), t = text(p).replace(/\s+/g, ' ').trim();
    let body = [t.slice(0, 180)], small = fmt({ weekday: 'short' });
    if (q) {
      const at = fold(t).indexOf(q), from = Math.max(0, at - 50);
      body = [(from ? '…' : '') + t.slice(from, at), h('mark', {}, t.slice(at, at + q.length)), t.slice(at + q.length, at + q.length + 110)];
      small = fmt({ month: 'short', year: 'numeric' });
    }
    return h('li', {}, h('button', { onclick: () => goDay(d), 'aria-current': S.view.name === 'day' && S.view.day === d ? 'true' : null },
      h('div', { class: 'd' }, String(dt.getDate()), h('small', {}, small.format(dt))),
      h('div', {}, p.startsWith('corrections/') ? h('span', { class: 'k' }, 'Corrections') : null, h('div', { class: 's' }, ...body))));
  }

  /* ---------- Anki ---------- */
  const DECK = 'Angielski::English leeches', MODEL = 'Cloze', TAG = 'journal_gap';
  // One card per line: [ ] sentence with {{c1::word::hint}} ||| back of the card
  function pendingCards() {
    const out = [];
    for (const [p, d] of S.docs) {
      if (!p.startsWith('anki/')) continue;
      d.text.split('\n').forEach((line, i) => {
        const m = /^\[ \] (.+?) \|\|\| (.*)$/.exec(line);
        if (m && /\{\{c1::.+?\}\}/.test(m[1])) out.push({ path: p, line: i, raw: line, front: m[1], back: m[2] });
      });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  }
  const skip = new Set();
  function ankiView() {
    const cards = pendingCards();
    shownCards = cards.map((c) => c.raw).join('\n');
    const body = h('div', { class: 'plain' }, h('h1', {}, 'New cards'));
    if (!cards.length) {
      body.append(h('p', {}, 'No new cards.'), h('p', { class: 'quiet' }, 'Cards from your mistakes show up here after Claude checks a new entry.'));
      return h('section', { class: 'view' }, h('div', { class: 'scroll' }, body));
    }
    const list = h('ul', { class: 'cards' }, cards.map((c) => h('li', {}, h('label', {},
      h('input', { type: 'checkbox', checked: !skip.has(c.raw), onchange: (e) => { if (e.target.checked) skip.delete(c.raw); else skip.add(c.raw); acts(); } }),
      h('div', {}, h('div', { class: 'q', lang: 'en' }, ...cloze(c.front)), h('div', { class: 'a' }, c.back))))));
    const bar = h('div', { class: 'acts' });
    const phone = /Android|iPhone|iPad/.test(navigator.userAgent);
    function acts() {
      const yes = cards.filter((c) => !skip.has(c.raw)).length, no = cards.length - yes;
      const add = h('button', { class: 'btn', onclick: (e) => addToAnki(cards, e.target) }, yes ? 'Add to Anki (' + yes + ')' : 'Reject all');
      const file = h('button', { class: 'btn ' + (phone ? '' : 'txt'), disabled: !yes, onclick: () => saveCards(cards) }, 'Save as file (' + yes + ')');
      bar.replaceChildren(...(phone ? [file] : [add, file]), no && yes ? h('span', { class: 'quiet' }, 'Unchecked cards will be rejected.') : '');
    }
    acts();
    body.append(
      h('p', { class: 'quiet' }, phone ? 'Easiest on the computer: open Anki and this page there. On the phone, save the file and open it in AnkiDroid.' : 'They go to the deck “' + DECK + '”. Anki must be open on this computer.'),
      list, bar);
    return h('section', { class: 'view' }, h('div', { class: 'scroll' }, body));
  }
  function cloze(t) {
    return t.split(/(\{\{c\d+::.+?\}\})/).map((x) => {
      const m = /^\{\{c\d+::(.+?)(?:::(.+?))?\}\}$/.exec(x);
      return m ? h('span', {}, h('b', {}, m[1]), m[2] ? ' (' + m[2] + ')' : '') : x;
    });
  }
  async function ankiCall(action, params) {
    const init = { method: 'POST', body: JSON.stringify({ action, version: 6, params: params || {} }) };
    let r;
    try { r = await fetch('http://127.0.0.1:8765', Object.assign({ targetAddressSpace: 'loopback' }, init)); }
    catch (e) { if (!/targetAddressSpace|enum/i.test(e.message)) throw e; r = await fetch('http://127.0.0.1:8765', init); }
    const d = await r.json();
    if (d.error) throw Object.assign(new Error(d.error), { anki: true });
    return d.result;
  }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  async function addToAnki(cards, btn) {
    const yes = cards.filter((c) => !skip.has(c.raw)), no = cards.filter((c) => skip.has(c.raw));
    btn.disabled = true;
    let added = 0, dup = 0;
    try {
      if (yes.length) {
        // AnkiConnect itself asks in the Anki window whether this page may add cards.
        const p = await ankiCall('requestPermission');
        if (p.permission !== 'granted') { toast('Anki didn’t allow this page. Click again and choose “Yes” in the Anki window.', null, null, 8000); btn.disabled = false; return; }
        await ankiCall('createDeck', { deck: DECK });
        const notes = yes.map((c) => ({ deckName: DECK, modelName: MODEL, fields: { Text: esc(c.front), 'Back Extra': esc(c.back) }, options: { allowDuplicate: false, duplicateScope: 'deck' }, tags: [TAG] }));
        const can = await ankiCall('canAddNotes', { notes });
        const fit = notes.filter((_, i) => can[i]);
        dup = notes.length - fit.length;
        if (fit.length) added = (await ankiCall('addNotes', { notes: fit })).filter(Boolean).length;
      }
    } catch (e) {
      btn.disabled = false;
      toast(e.anki ? 'Anki returned an error: ' + e.message : 'Can’t see Anki. Open Anki on this computer (with the AnkiConnect add-on) and let the browser connect to apps on this device.', null, null, 9000);
      return;
    }
    await markCards(yes, 'x'); await markCards(no, '-');
    no.forEach((c) => skip.delete(c.raw));
    render(); soonSync(0);
    toast(!yes.length ? 'Cards rejected.' : `Added to Anki: ${added}.` + (dup ? ` Skipped, already there: ${dup}.` : ''));
  }
  async function markCards(cards, mark) {
    const by = new Map();
    cards.forEach((c) => by.set(c.path, (by.get(c.path) || []).concat(c)));
    for (const [p, list] of by) {
      const lines = text(p).split('\n');
      list.forEach((c) => { if (lines[c.line] === c.raw) lines[c.line] = '[' + mark + ']' + c.raw.slice(3); });
      await C.saveDoc(p, lines.join('\n'));
    }
    await reload([...by.keys()]);
  }
  async function saveCards(cards) {
    const yes = cards.filter((c) => !skip.has(c.raw));
    const out = ['#separator:Tab', '#html:false', '#notetype:' + MODEL, '#deck:' + DECK, '#tags:' + TAG].concat(yes.map((c) => c.front + '\t' + c.back)).join('\n') + '\n';
    download('cards_' + today() + '.txt', new Blob([out], { type: 'text/plain' }));
    toast('File saved. After importing it, mark the cards as added.', 'Mark as added', async () => { await markCards(yes, 'x'); render(); soonSync(0); }, 30000);
  }
  function download(name, blob) {
    const u = URL.createObjectURL(blob);
    const a = h('a', { href: u, download: name }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  }

  /* ---------- settings ---------- */
  function guessRepo() {
    const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
    return m ? m[1] + '/journal' : '';
  }
  function settingsView() {
    const body = h('div', { class: 'plain' }, h('h1', {}, 'Settings'));
    const refused = S.cfg && !S.cfg.demo && S.error && [401, 403, 404].includes(S.error.status); // the key expired or can't open the journal
    if (!S.cfg || refused) connectForm(body, refused);
    exportForm(body);
    if (S.cfg) connected(body);
    if (S.install) body.append(h('h2', {}, 'Home screen icon'), h('p', {}, 'The page then opens like an app, and your voice recorder can share recordings with it.'), h('div', { class: 'acts' }, h('button', { class: 'btn alt', onclick: async () => { S.install.prompt(); await S.install.userChoice; S.install = null; render(); } }, 'Add to home screen')));
    body.append(h('h2', {}, 'Backup'),
      h('p', {}, 'Everything in one .zip file, as plain text. You can open it without this page.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn alt', onclick: () => download('journal_' + today() + '.zip', zip([...S.docs.values()].filter((d) => d.text.trim()).map((d) => [d.path, C.forFile(d.text)]))) }, 'Download backup')));
    if (S.cfg && !S.cfg.demo) disconnect(body);
    return h('section', { class: 'view' }, h('div', { class: 'scroll' }, body));
  }

  /* ---------- export to Word ---------- */
  function exportForm(body) {
    const written = () => [...S.docs.keys()].filter((p) => p.startsWith('journal/') && text(p).trim()).map(dayOf).sort();
    const days = written();
    if (!days.length) return;
    const t = today(), last = days[days.length - 1] > t ? days[days.length - 1] : t;
    const from = h('input', { type: 'date', value: t.slice(0, 4) + '-01-01', oninput: show });
    const to = h('input', { type: 'date', value: last, oninput: show });
    const found = h('span', { class: 'quiet', role: 'status' });
    const save = h('button', { class: 'btn', onclick: () => { download(`Journal_${from.value}_${to.value}.docx`, word(chosen(), from.value, to.value)); toast('Word file saved.'); } }, 'Download Word file');
    const chosen = () => written().filter((d) => d >= from.value && d <= to.value);
    const quick = (label, a, b) => h('button', { class: 'link', onclick: () => { from.value = a; to.value = b; show(); } }, label);
    function show() { const n = chosen().length; save.disabled = !n; found.textContent = n === 1 ? '1 entry' : (n || 'No') + ' entries'; }
    show();
    body.append(h('h2', {}, 'Export to Word'), h('p', {}, 'Entries from the period you choose, in one Word file.'),
      h('div', { class: 'range' }, h('label', { class: 'field' }, h('span', {}, 'From'), from), h('label', { class: 'field' }, h('span', {}, 'To'), to)),
      h('div', { class: 'quick' }, quick('This month', t.slice(0, 7) + '-01', t), quick('This year', t.slice(0, 4) + '-01-01', t), quick('Everything', days[0], last)),
      h('div', { class: 'acts' }, save, found));
  }
  // A .docx is a zip with a few XML files. Months and days are headings, so Word shows them in the navigation pane.
  function word(days, from, to) {
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006/';
    const xml = (x) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + x;
    const safe = (x) => x.replace(/[^\t\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const para = (x, style, more) => '<w:p>' + (style ? `<w:pPr><w:pStyle w:val="${style}"/>${more || ''}</w:pPr>` : '') + x.split('\n').map((l, i) => '<w:r>' + (i ? '<w:br/>' : '') + `<w:t xml:space="preserve">${safe(l)}</w:t></w:r>`).join('') + '</w:p>';
    const long = fmt({ day: 'numeric', month: 'long', year: 'numeric' }), day = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
    let month = '', out = para('Journal', 'Title') + para(long.formatRange(noon(from), noon(to)), 'Subtitle');
    for (const d of days) {
      if (d.slice(0, 7) !== month) { out += para(monthName(d.slice(0, 7)), 'Heading1', month ? '<w:pageBreakBefore/>' : ''); month = d.slice(0, 7); }
      out += para(day.format(noon(d)), 'Heading2') + text(entry(d)).trim().split(/\n\s*\n/).map((x) => para(x)).join('');
    }
    const style = (id, name, ppr, rpr) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
    const size = (n) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`, bold = '<w:b/><w:bCs/>';
    const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
    return zip([
      ['[Content_Types].xml', xml(`<Types xmlns="${P}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}styles+xml"/><Override PartName="/word/footer1.xml" ContentType="${type}footer+xml"/></Types>`)],
      ['_rels/.rels', xml(`<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`)],
      ['word/_rels/document.xml.rels', xml(`<Relationships xmlns="${P}relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/footer" Target="footer1.xml"/></Relationships>`)],
      ['word/styles.xml', xml(`<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>${size(23)}<w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
        + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
        + style('Title', 'Title', '<w:spacing w:after="40" w:line="240" w:lineRule="auto"/>', bold + size(60))
        + style('Subtitle', 'Subtitle', '<w:spacing w:after="520"/>', '<w:color w:val="595959"/>' + size(26))
        + style('Heading1', 'heading 1', '<w:keepNext/><w:keepLines/><w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="0"/>', bold + size(40))
        + style('Heading2', 'heading 2', '<w:keepNext/><w:keepLines/><w:spacing w:before="320" w:after="80" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="1"/>', bold + size(26))
        + style('Footer', 'footer', '<w:spacing w:after="0"/><w:jc w:val="center"/>', '<w:color w:val="7F7F7F"/>' + size(18)) + '</w:styles>')],
      ['word/footer1.xml', xml(`<w:ftr ${W}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`)],
      ['word/document.xml', xml(`<w:document ${W} xmlns:r="${R}"><w:body>${out}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`)],
    ], type + 'document');
  }
  function connectForm(body, again) {
    const mine = again ? S.cfg.repo : guessRepo();
    const repo = h('input', { value: mine, placeholder: 'name/journal', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
    const token = h('input', { type: 'password', placeholder: 'github_pat_…', autocomplete: 'off' });
    const msg = h('div', { role: 'alert' });
    // Every key needs its own name on GitHub, so the name holds the date and time. GitHub allows at most 365 days.
    const name = 'Journal ' + today() + ' ' + new Date().toTimeString().slice(0, 5).replace(':', '.');
    const make = 'https://github.com/settings/personal-access-tokens/new?name=' + name.replace(/ /g, '+') + '&description=Journal+sync&expires_in=365&contents=write';
    const ok = async (e) => {
      e.preventDefault();
      msg.replaceChildren(h('p', { class: 'quiet' }, 'Checking the connection.'));
      const err = await connect(repo.value.trim(), token.value.trim());
      if (err) msg.replaceChildren(h('p', { class: 'say bad' }, err)); else { render(); toast('Connected. Downloading your entries.'); runSync().then(render); }
    };
    body.append(h('h2', {}, again ? 'New access key' : 'Connect this device'),
      h('p', {}, again ? 'The key on this device no longer works. Create a new one; your entries stay here.' : 'Your entries will be on each of your devices and in a private GitHub repository.'),
      h('ol', { class: 'steps' },
        h('li', {}, h('a', { href: make, target: '_blank', rel: 'noopener' }, 'Create an access key on GitHub'), '. Under “Repository access” switch to “Only select repositories” and pick only ' + (mine || 'the journal repository') + ', the one with a padlock.'),
        h('li', {}, 'Press “Generate token”, copy the key and paste it below. It stays only on this device.')),
      h('form', { onsubmit: ok }, h('label', { class: 'field' }, h('span', {}, 'Repository'), repo), h('label', { class: 'field' }, h('span', {}, 'Access key'), token), msg, h('div', { class: 'acts' }, h('button', { class: 'btn', type: 'submit' }, 'Connect'))),
      h('p', { class: 'quiet' }, 'On the phone there is nothing to paste: connect the computer first, then scan the code it shows.'));
  }
  async function connect(repo, token) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return 'Enter the repository as name/journal.';
    if (!token) return 'Paste the access key.';
    if (!/^[\x21-\x7e]+$/.test(token)) return 'This doesn’t look like an access key. Copy it from GitHub again.';
    try {
      const info = await new C.GitHub({ repo, token }).check();
      // The journal must never go to a public repository.
      if (!info.private) return 'This repository is public, so anyone could read your entries. Choose a private one.';
      if (info.permissions && !info.permissions.push) return 'This key can only read. Set Contents: Read and write.';
      await C.setMeta('config', { repo: info.full_name || repo, token });
      await C.setMeta('lastError', undefined);
      await C.setMeta('head', undefined);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      await reload();
      return null;
    } catch (e) { return C.explain(e); }
  }
  function connected(body) {
    const n = waitingCount();
    body.append(h('h2', {}, 'Connection'),
      h('p', {}, S.cfg.demo ? 'Preview with sample data. Nothing is sent anywhere.' : 'This device is connected to ' + S.cfg.repo + '.'),
      h('p', { class: 'quiet' }, (S.lastSync ? 'Last sync: ' + fmt({ day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(S.lastSync)) + '.' : 'Not synced yet.') + (n ? ` ${count(n, 'change')} waiting to be sent.` : '')),
      h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: async () => { await manualSync(); render(); } }, 'Sync')));
    if (S.cfg.demo) return;
    const qr = h('div', {});
    body.append(h('h2', {}, 'Phone'), h('p', {}, 'Scan the code with your phone camera. It contains the access key, so don’t show it to anyone.'), h('div', { class: 'acts' }, h('button', { class: 'btn alt', onclick: () => showQr(qr) }, 'Show code')), qr);
  }
  function disconnect(body) {
    body.append(h('h2', {}, 'Disconnect'), h('p', {}, 'Removes the entries and the key from this device. Everything stays in the repository and on your other devices.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn txt', onclick: async () => {
        if (waitingCount() && !confirm('This device has changes that are not in the repository yet. Disconnecting deletes them. Disconnect anyway?')) return;
        if (!waitingCount() && !confirm('Disconnect this device?')) return;
        page.ta = null; await C.wipe(); await reload(); render();
      } }, 'Disconnect this device')));
  }
  function showQr(box) {
    const data = btoa(JSON.stringify({ r: S.cfg.repo, t: S.cfg.token })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const q = window.qrcode(0, 'L'); q.addData(location.origin + location.pathname + '#k=' + data); q.make();
    const holder = h('div', { class: 'qr', role: 'img', 'aria-label': 'QR code to connect your phone' });
    holder.innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); // only the QR code from the library, no user content
    box.replaceChildren(holder, h('p', { class: 'quiet' }, 'The code disappears in a minute.'));
    setTimeout(() => box.replaceChildren(), 60000);
  }
  async function fromLink() {
    const m = /^#k=([\w-]+)$/.exec(location.hash);
    if (!m) return;
    hush(location.pathname + '#/'); // the key doesn't stay in the browser history
    try {
      const o = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
      const err = await connect(o.r, o.t);
      toast(err || 'Connected to your journal.', null, null, err ? 8000 : 4000);
    } catch (_) { toast('The code is incomplete. Show it on the computer again.'); }
  }

  /* Simple .zip without compression */
  function zip(files, type) {
    const te = new TextEncoder(), parts = [], dir = []; let at = 0;
    const table = zip.t || (zip.t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }));
    const crc = (u) => { let c = 0xffffffff; for (const b of u) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const [name, content] of files) {
      const n = te.encode(name), u = te.encode(content), c = crc(u);
      const hd = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, c, 4], [18, u.length, 4], [22, u.length, 4], [26, n.length, 2], [28, 0, 2]].forEach(([o, v, s]) => (s === 4 ? hd.setUint32(o, v, true) : hd.setUint16(o, v, true)));
      const cd = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, c, 4], [20, u.length, 4], [24, u.length, 4], [28, n.length, 2], [42, at, 4]].forEach(([o, v, s]) => (s === 4 ? cd.setUint32(o, v, true) : cd.setUint16(o, v, true)));
      parts.push(hd.buffer, n, u); dir.push(cd.buffer, n); at += 30 + n.length + u.length;
    }
    const size = dir.reduce((s, x) => s + x.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
    return new Blob([...parts, ...dir, end.buffer], { type: type || 'application/zip' });
  }

  /* ---------- start ---------- */
  C.onChange(async (m) => {
    if (m.type === 'sync' || live.on) return;
    if (m.type === 'doc' && m.path === page.path && page.ta && m.local && text(m.path) === page.saved) { const d = await C.getDoc(m.path); if (d && d.text === page.saved) return; }
    await reload(m.type === 'wipe' ? undefined : m.paths || (m.path ? [m.path] : []));
    if (m.type === 'wipe') render(); else refresh();
  });
  window.addEventListener('hashchange', async () => { if (location.hash.startsWith('#k=')) { await fromLink(); route(); runSync(); } else route(); });
  window.addEventListener('online', () => soonSync(500));
  window.addEventListener('offline', () => { renderTakes(); });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.install = e; });
  window.addEventListener('beforeunload', (e) => { flush(); if (live.on) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { flush(); clearTimeout(planTimer); return; }
    if (live.on) keepAwake();
    Object.assign(seen, { at: Date.now(), touched: false }); askNew();
    if (Date.now() - S.lastSync > 60e3) soonSync(300); else plan();
  });
  // The page opens from this device; then it asks whether there is a newer version of itself. If you haven't touched anything yet,
  // it moves to it at once. Otherwise the new version is there the next time you open the page.
  const seen = { at: Date.now(), touched: false, asked: 0 };
  for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, () => { seen.touched = true; }, { capture: true, passive: true });
  function askNew() {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw && Date.now() - seen.asked > 60e3) { seen.asked = Date.now(); sw.postMessage('check'); }
  }
  function swap() {
    if (seen.touched || live.on || live.starting || document.activeElement === page.ta || Date.now() - seen.at > 20e3) return;
    try { if (Date.now() - (+sessionStorage.swapped || 0) < 60e3) return; sessionStorage.swapped = Date.now(); } catch (_) { return; }
    location.reload();
  }
  let wasWide = wide();
  window.addEventListener('resize', () => { if (wide() !== wasWide) { wasWide = wide(); if (!live.on) route(); } });

  async function start() {
    if (window.DemoRepo) await window.DemoRepo.seed(C);
    await fromLink();
    // A recording interrupted by closing the page is rebuilt from what was already saved.
    for (const r of await C.getAll('recs')) {
      if (r.state === 'rec') { const f = await C.finishRec(r.id, { state: 'local' }); if (f) setTimeout(() => toast('Recovered an interrupted recording.'), 500); }
      else if (r.state === 'bin') await C.dropRec(r.id);
    }
    await reload();
    route();
    soonSync(100);
    if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !window.DemoRepo) {
      navigator.serviceWorker.addEventListener('message', (e) => { if (e.data === 'new-version') swap(); });
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
      askNew();
    }
  }
  window.__journal = { S, live, runSync }; // for tests
  start();
})();
