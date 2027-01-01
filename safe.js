/* Checks everything that comes from outside (a backup file, another device) before it is stored, and locks backup files with a password. */
const Safe = (() => {
  const ID = /^[\w-]{1,60}$/, FREE = { patches: ['name'], sessions: ['notes'] }, BAD = ['__proto__', 'constructor', 'prototype'], TEMP = ['journey', 'pending', 'scanOpen'];
  const num = v => typeof v === 'number' && isFinite(v), none = v => v == null, obj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  /* plain data only. Texts lose every sign that could turn into page code, except the two free texts, which are escaped where they are shown */
  function plain(v, deep = 0) {
    if (v === null || typeof v === 'boolean') return v; if (typeof v === 'number') return isFinite(v) ? v : null; if (typeof v === 'string') return v.slice(0, 2000).replace(/[<>&"'`\\]/g, '');
    if (typeof v !== 'object' || deep > 7) return undefined; if (Array.isArray(v)) return v.slice(0, 300000).map(x => plain(x, deep + 1) ?? null);
    const o = {}; for (const [k, x] of Object.entries(v).slice(0, 200)) if (/^[\w-]{1,60}$/.test(k) && !BAD.includes(k)) { const y = plain(x, deep + 1); if (y !== undefined) o[k] = y } return o }
  const shape = s => obj(s) && typeof (s.c ?? '') === 'string' && Array.isArray(s.l) && s.l.length < 2000 && s.l.every(q => obj(q) && (none(q.w) || num(q.w)) && Array.isArray(q.p) && q.p.every(p => Array.isArray(p) && num(p[0]) && num(p[1])));
  const look = l => obj(l) && Number.isInteger(l.w) && Number.isInteger(l.h) && l.w > 0 && l.h > 0 && l.w * l.h <= 3e7 && Array.isArray(l.masks) && l.masks.length <= 200 && l.masks.every(m => Array.isArray(m) && m.every(n => num(n) && n >= 0)) && (none(l.shots) || Array.isArray(l.shots) && l.shots.every(x => typeof x === 'string'));
  const KV = { gap: v => num(v) && v >= 1 && v <= 365, base: v => num(v) && v >= 0 && v <= 1e5, lastScan: num, backup: num, posesOff: v => Array.isArray(v) && v.every(x => typeof x === 'string'), fig: v => obj(v) && ['m', 'f'].includes(v.b) && typeof v.t === 'string',
    remind: v => typeof v === 'boolean' || obj(v) && [v.time, v.uvbTime].every(t => none(t) || /^\d\d:\d\d$/.test(t)) && (none(v.uvb) || Array.isArray(v.uvb) && v.uvb.every(num)) };
  const RULE = {
    patches: o => { if (!num(o.x) || !num(o.y) || typeof o.name !== 'string') return false; if (!none(o.shape) && !shape(o.shape)) delete o.shape; const s = o.spot; if (!none(s) && !(obj(s) && num(s.x) && num(s.y) && typeof s.region === 'string' && typeof s.label === 'string' && (none(s.shape) || shape(s.shape)))) delete o.spot; return true },
    measures: o => { if (typeof o.patchId !== 'string' || typeof o.photoId !== 'string') return false; for (const k of ['cm2', 'err', 'islands', 'outer', 'w', 'h', 'half', 'ppc', 'cx', 'cy']) if (!none(o[k]) && !num(o[k])) return false; return (none(o.lv) || Array.isArray(o.lv) && o.lv.every(num)) && (none(o.mask) || Array.isArray(o.mask) && o.mask.every(num)) && (none(o.look) || look(o.look)) },
    sessions: o => num(o.date) && (none(o.dose) || num(o.dose) || typeof o.dose === 'string' && o.dose.length < 20) && (none(o.reaction) || typeof o.reaction === 'string'),
    kv: o => o.id.startsWith('bs_') ? obj(o.v) && num(o.v.date) && Array.isArray(o.v.a) && o.v.a.every(q => Array.isArray(q) && num(q[0]) && num(q[1])) : !!KV[o.id]?.(o.v),
    photos: o => num(o.date) && typeof o.key === 'string' && /^\w{1,3}:[\w-]{1,60}$/.test(o.key) && (none(o.of) || ID.test(o.of)) && (none(o.scanId) || typeof o.scanId === 'string') };
  /* the record as it may be stored, or null */
  function record(s, o) {
    if (!obj(o) || !RULE[s] || typeof o.id !== 'string' || !ID.test(o.id) || BAD.includes(o.id) || (s === 'kv' && TEMP.includes(o.id)) || ['date', 'u', 'created'].some(k => !none(o[k]) && !num(o[k]))) return null;
    const { blob, ...rest } = o, c = plain(rest); for (const k of FREE[s] || []) if (typeof o[k] === 'string') c[k] = o[k].slice(0, 200); return RULE[s](c) ? c : null }
  /* a photo written as text: only real pictures of a sensible size */
  function picture(t) { if (typeof t !== 'string' || t.length > 4e7) return null; const m = /^data:(image\/(?:jpeg|png|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/.exec(t); if (!m) return null; try { return new Blob([bytes(m[2])], { type: m[1] }) } catch (e) { return null } }

  /* ---- a password on the backup file: PBKDF2 (SHA-256, 600,000 rounds) and AES-256-GCM, both from the phone's own system ---- */
  const bytes = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < u.length; i++) u[i] = b.charCodeAt(i); return u }, text = u => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s) }, ROUNDS = 600000;
  const keyOf = async (pass, salt, iterations, use) => crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, await crypto.subtle.importKey('raw', new TextEncoder().encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, [use]);
  /* every piece has its own number, and knows how many there are, so none can be left out or moved */
  const how = (seed, i, n) => { const iv = new Uint8Array(12); iv.set(seed); new DataView(iv.buffer).setUint32(8, i); return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`repigmentation ${i}/${n}`) } };
  /* Writing and reading go piece by piece, so a backup with years of photos never has to fit into the memory of the phone.
     make: a function that gives the texts of the backup, from the start each time. Long texts are cut, never inside an emoji */
  async function* pieces(make, size = 1e6) { for await (const t of make()) for (let i = 0, n; i < t.length; i = n) { n = Math.min(t.length, i + size); if (/[\ud800-\udbff]/.test(t[n - 1])) n++; yield t.slice(i, n) } }
  async function* lock(make, pass) { const salt = crypto.getRandomValues(new Uint8Array(16)), seed = crypto.getRandomValues(new Uint8Array(8)), key = await keyOf(pass, salt, ROUNDS, 'encrypt'); let n = 0; for await (const _ of pieces(make)) n++;
    yield `{"app":"repigmentation-locked","v":1,"rounds":${ROUNDS},"salt":"${text(salt)}","seed":"${text(seed)}","n":${n},"parts":[`; let i = 0; for await (const t of pieces(make)) { if (i === n) throw new Error('your photos changed. Please try again'); yield (i ? ',"' : '"') + text(new Uint8Array(await crypto.subtle.encrypt(how(seed, i, n), key, new TextEncoder().encode(t)))) + '"'; i++ } if (i !== n) throw new Error('your photos changed. Please try again'); yield ']}' }

  const CUT = 'this backup is damaged or not complete', stranger = () => new Error('this is not a Repigmentation backup');
  /* the text of a chosen file, from start to end */
  async function* texts(file) { const r = file.stream().getReader(), d = new TextDecoder(); let s = ''; try { for (;;) { const { done, value } = await r.read(); if (done) break; s += d.decode(value, { stream: true }); if (s.length > 1e6) { yield s; s = '' } } s += d.decode(); if (s) yield s } finally { r.cancel().catch(() => { }) } }
  /* goes through the text of a backup and yields its records one by one: { list, v } for a record of a list, { key, v } for a single value */
  async function* read(source) {
    const from = source[Symbol.asyncIterator](), MARK = /["{}[\]]/g; let b = '', i = 0;
    const more = async () => { if (b.length - i > 8e7) throw stranger(); const r = await from.next(); if (r.done) throw new Error(CUT); b = b.slice(i) + r.value; i = 0 };
    const next = async () => { for (;;) { while (i < b.length && b.charCodeAt(i) <= 32) i++; if (i < b.length) return b[i]; await more() } };
    /* one whole value, as it stands in the file. k: how far it was looked at, counted from i */
    const value = async () => { const c = await next(); let k = 0, deep = 0;
      for (;;) {
        if (i + k >= b.length) { await more(); continue }
        const ch = b[i + k];
        if (ch === '"') { let q = k + 1; for (;;) { const e = b.indexOf('"', i + q); if (e < 0) { q = b.length - i; await more(); continue } let n = 0; while (b[e - 1 - n] === '\\') n++; q = e - i + 1; if (n % 2 === 0) break } k = q; if (!deep) break; continue }
        if (ch === '{' || ch === '[') { deep++; k++; continue }
        if (ch === '}' || ch === ']') { if (!deep) break; k++; if (!--deep) break; continue }
        if (!deep) { if (ch === ',' || ch <= ' ') break; k++; continue }
        /* inside a record: straight to the next sign that matters */ MARK.lastIndex = i + k; const m = MARK.exec(b); k = m ? m.index - i : b.length - i }
      const t = b.slice(i, i + k); i += k; try { return JSON.parse(t) } catch (e) { throw c === '{' || c === '[' || c === '"' ? new Error(CUT) : stranger() } };
    const open = async c => { if (await next() !== c) throw stranger(); i++ }, key = async () => { let c = await next(); if (c === ',') { i++; c = await next() } if (c === '}') { i++; return null } if (c !== '"') throw new Error(CUT); const k = await value(); await open(':'); return k };
    async function* list(name) { await open('['); for (;;) { let c = await next(); if (c === ',') { i++; c = await next() } if (c === ']') { i++; return } yield { list: name, v: await value() } } }
    try { await open('{'); for (let k; (k = await key()) !== null;) { const c = await next(); if (k === 'parts' && c === '[') yield* list(k); else if (k === 'data' && c === '{') { i++; for (let s; (s = await key()) !== null;) if (await next() === '[') yield* list(s); else await value() } else yield { key: k, v: await value() } } }
    finally { await from.return?.() } }
  /* opens a backup. all(pass) goes through every record; the same password is only turned into a key once */
  async function open(file) {
    const h = Object.create(null); for await (const r of read(texts(file))) { if (r.list) break; h[r.key] = r.v } const locked = h.app === 'repigmentation-locked'; if (!locked) return { locked, all: () => read(texts(file)) };
    if (h.v !== 1 || !Number.isInteger(h.rounds) || h.rounds < 1e5 || h.rounds > 5e6 || !Number.isInteger(h.n) || h.n < 1 || typeof h.salt !== 'string' || typeof h.seed !== 'string') throw new Error(CUT); let key, used;
    async function* clear(pass) { if (used !== pass) { key = await keyOf(pass, bytes(h.salt), h.rounds, 'decrypt'); used = pass } const seed = bytes(h.seed); let i = 0; for await (const r of read(texts(file))) { if (r.list !== 'parts') continue; let t; try { t = await crypto.subtle.decrypt(how(seed, i, h.n), key, bytes(r.v)) } catch (e) { throw new Error(i ? CUT : 'the password is not right') } i++; yield new TextDecoder().decode(t) } if (i !== h.n) throw new Error(CUT) }
    return { locked, all: pass => read(clear(pass)) } }
  return { record, picture, pieces, lock, open }
})();
