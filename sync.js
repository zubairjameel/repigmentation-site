/* Keeps the same progress on every device through the person's own Google Drive.

   Files live in Drive's hidden app folder, which only this app can read:
     dev-<device>.json   everything one device knows, without pictures. A device only ever writes its own file,
                         so two devices can never overwrite each other. Reading them all and keeping the newest
                         version of each record gives the same result everywhere.
     p-<photo>.jpg       one picture, never changed after upload.
   A second copy for the person goes into normal folders by month, day and UVB session (see folders).
   Deleting leaves a small marker ("tomb") so that a deleted item does not come back from another device. */
const Sync = (() => {
  const SCOPES = ['https://www.googleapis.com/auth/drive.appdata', 'https://www.googleapis.com/auth/drive.file'], SCOPE = SCOPES.join(' '); // its own hidden folder, and only the files it made itself
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';
  const LOCAL_KEYS = ['journey', 'pending', 'scanOpen', 'backup', 'remind'];
  const DATA = ['patches', 'measures', 'sessions', 'kv'];
  const cap = () => window.Capacitor?.isNativePlatform?.() ? window.Capacitor : null;
  const platform = () => cap()?.getPlatform() || 'web';
  const cfg = window.APP_CONFIG || {};
  /* only a complete ID counts, so a wrong paste never shows a button that fails */
  const clientId = () => { const s = (({ ios: cfg.googleIosClientId, android: cfg.googleAndroidClientId, web: cfg.googleWebClientId })[platform()] || '').trim(); return /^[\w-]+\.apps\.googleusercontent\.com$/.test(s) ? s : '' };
  const st = { state: 'off', at: null, email: '', msg: '' };
  let busy = null, again = false, timer = 0, token = null;

  /* ---- the website (repigmentation-site, photos.html) ----
     It keeps nothing on the computer: all photos are read again after each sign-in. It never rewrites what the phones wrote,
     it only adds a small file of its own with the photos that were added or deleted there. Web.mine: the ids of those */
  const Web = { mine: new Set(), mem: new Map() };

  /* ---- small persistent values ---- */
  const ls = !cap() && cfg.googleWebClientId ? { get: k => Web.mem.get(k) ?? null, set: (k, v) => { v == null ? Web.mem.delete(k) : Web.mem.set(k, String(v)) } } : { get: k => { try { return localStorage.getItem('rp.' + k) } catch { return null } }, set: (k, v) => { try { v == null ? localStorage.removeItem('rp.' + k) : localStorage.setItem('rp.' + k, v) } catch { } } };
  /* the key to the private Drive folder stays in the iPhone's own Keychain (tools/keychain). Android keeps it inside Google's own service */
  const secret = {
    async get(k = 'refresh') { return platform() === 'ios' ? (await cap().Plugins.Keychain.get({ key: k })).value ?? null : null },
    /* deleting must never stop the person from deleting their data */
    async set(v, k = 'refresh') { if (platform() !== 'ios') return; const p = cap().Plugins.Keychain.set({ key: k, value: v ?? undefined }); await (v == null ? p.catch(e => console.warn(e)) : p) }
  };
  const device = () => { let d = ls.get('device'); if (!d) { d = crypto.randomUUID().slice(0, 13); ls.set('device', d) } return d };
  const seen = { get: () => JSON.parse(ls.get('seen') || '{}'), set: o => ls.set('seen', JSON.stringify(o)) };

  /* ---- network: phones use the native bridge, which has no cross-site limits ---- */
  const toB64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1] || ''); r.onerror = () => no(r.error); r.readAsDataURL(blob) });
  const fromB64 = s => Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0));
  async function http(method, url, { headers = {}, body, bytes } = {}) {
    const c = cap();
    if (!c) { const r = await fetch(url, { method, headers, body }); if (bytes && r.ok) return { status: r.status, data: new Uint8Array(await r.arrayBuffer()) }; let data = await r.text(); try { data = JSON.parse(data) } catch { } return { status: r.status, data } }
    const o = { method, url, headers: { ...headers }, responseType: bytes ? 'blob' : 'text' };
    if (body instanceof Blob) { o.data = await toB64(body); o.dataType = 'file' } else if (body != null) o.data = body;
    const r = await c.Plugins.CapacitorHttp.request(o);
    let data = r.data;
    if (bytes && r.status < 300) data = fromB64(data || '');
    else if (typeof data === 'string') { try { data = JSON.parse(data) } catch { } }
    return { status: r.status, data };
  }
  class SignIn extends Error { }
  async function drive(method, url, o = {}) {
    for (let n = 0; ; n++) {
      const t = await access();
      const r = await http(method, url, { ...o, headers: { ...o.headers, Authorization: 'Bearer ' + t } });
      if (r.status < 300) return r.data;
      if (r.status === 401 && n < 1) { token = null; continue }
      if (r.status === 401) throw new SignIn('Please sign in again');
      if ((r.status === 429 || r.status >= 500) && n < 4) { await new Promise(k => setTimeout(k, 700 * 2 ** n)); continue }
      const why = r.data?.error?.errors?.[0]?.reason || r.data?.error?.message || '';
      const e = new Error(why === 'storageQuotaExceeded' ? 'Your Google Drive is full' : `Google Drive said no (${r.status}${why ? ', ' + why : ''})`); e.status = r.status; throw e;
    }
  }

  /* ---- sign-in ---- */
  const form = o => new URLSearchParams(o).toString();
  const tokenCall = o => http('POST', 'https://oauth2.googleapis.com/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(o) });
  const keep = (t, secs) => { token = { t, until: Date.now() + (secs - 90) * 1000 }; return t };
  async function access() {
    if (token && token.until > Date.now()) return token.t;
    if (platform() === 'android') {
      try { return keep((await cap().Plugins.DriveAuth.token({ interactive: false })).token, 3000) } catch (e) { if (e.code === 'SIGN_IN') throw new SignIn('Please sign in again'); throw new Error(e.message || 'Google sign-in is not answering') }
    }
    const r = await secret.get();
    if (!r) throw new SignIn('Tap to sign in');
    const a = await tokenCall({ client_id: clientId(), grant_type: 'refresh_token', refresh_token: r });
    if (a.status >= 400 && a.status < 500) { await secret.set(null); throw new SignIn('Please sign in again') }
    if (a.status >= 300) throw new Error('Google sign-in is not answering');
    return keep(a.data.access_token, a.data.expires_in);
  }
  const b64url = u8 => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const redirect = () => clientId().split('.').reverse().join('.') + ':/oauth2redirect';
  async function nativeSignIn() { // system browser + PKCE: the app never sees the Google password
    const c = cap(), rnd = () => b64url(crypto.getRandomValues(new Uint8Array(32))), verifier = rnd(), state = rnd();
    await secret.set(JSON.stringify({ verifier, state }), 'pkce');
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    await c.Plugins.Browser.open({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + form({ client_id: clientId(), redirect_uri: redirect(), response_type: 'code', scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' }) });
  }
  async function androidSignIn() {
    let t; try { t = (await cap().Plugins.DriveAuth.token({ interactive: true })).token } catch (e) { console.warn(e); return toast(e.code === 'CLOSED' ? 'Google sign-in was cancelled' : 'Google sign-in did not finish. Please try again.') }
    keep(t, 3000); await signedIn();
  }
  const here = () => location.origin + location.pathname;
  function webSignIn() { // the page goes to Google and comes back: no extra window, because many browsers block those
    const state = b64url(crypto.getRandomValues(new Uint8Array(32))); sessionStorage.setItem('rp.state', state);
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + form({ client_id: clientId(), redirect_uri: here(), response_type: 'token', scope: SCOPE, state, prompt: 'select_account' }));
  }
  /* back from Google. The key lasts about an hour and stays in the memory of the page, so it is taken out of the address at once */
  async function webReturn() {
    const q = new URLSearchParams(location.hash.slice(1)), state = sessionStorage.getItem('rp.state'); if (!q.get('state')) return false;
    sessionStorage.removeItem('rp.state'); history.replaceState(null, '', here());
    if (!state || q.get('state') !== state || !q.get('access_token')) { toast(q.get('error') === 'access_denied' ? 'Google sign-in was cancelled' : 'Google sign-in did not finish. Please try again.'); return false }
    if (!SCOPES.every(x => (q.get('scope') || '').split(' ').includes(x))) { toast('Please sign in again and tick both boxes.'); return false }
    keep(q.get('access_token'), +q.get('expires_in') || 3000);
    try { await signedIn(); return true } catch (e) { console.warn(e); token = null; toast('Sign-in did not finish. Please try again.'); return false }
  }
  async function returned(url) {
    if (platform() !== 'ios') return;
    if (!clientId() || !url?.startsWith(redirect())) return;
    cap().Plugins.Browser.close?.().catch(() => { });
    const q = new URLSearchParams(url.split('?')[1] || ''), p = JSON.parse(await secret.get('pkce') || 'null');
    if (!p || q.get('state') !== p.state) return;
    await secret.set(null, 'pkce');
    if (!q.get('code')) return toast('Google sign-in was cancelled');
    const a = await tokenCall({ client_id: clientId(), grant_type: 'authorization_code', code: q.get('code'), code_verifier: p.verifier, redirect_uri: redirect() });
    if (a.status >= 300) return toast('Google sign-in did not finish. Please try again.');
    if (!SCOPES.every(s => (a.data.scope || '').split(' ').includes(s))) return toast('Please sign in again and tick both boxes, so the app can save in your Google Drive.');
    await secret.set(a.data.refresh_token || null); keep(a.data.access_token, a.data.expires_in); await signedIn();
  }
  async function signedIn() {
    const me = (await drive('GET', API + '/about?fields=user(permissionId,emailAddress)')).user, was = ls.get('account');
    if (was && was !== me.permissionId) { // never mix two people's progress
      const old = ls.get('email'); await forget();
      toast(`This device holds progress from ${old || 'another Google account'}. Use that account, or delete the data on this device first.`); return paint();
    }
    ls.set('account', me.permissionId); ls.set('email', me.emailAddress || ''); ls.set('on', '1');
    toast('Signed in. Getting your progress.'); await run();
  }
  const forget = async () => { token = null; await secret.set(null); ls.set('on', null) };
  async function signOut() {
    const t = token?.t || await secret.get(); await forget(); st.state = 'off'; paint();
    if (t) http('POST', 'https://oauth2.googleapis.com/revoke?' + form({ token: t }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' }).catch(() => { });
  }

  /* ---- merging ---- */
  const goodId = s => typeof s === 'string' && /^[\w-]{1,60}$/.test(s);
  const num = v => v == null || (typeof v === 'number' && isFinite(v));
  const good = o => o && goodId(o.id) && num(o.date) && num(o.x) && num(o.y) && num(o.islands) && num(o.cm2) && num(o.err) && typeof o.u === 'number';
  const meta = p => { const { blob, ...m } = p; return m };
  const own = () => cap() ? ({
    app: 'repigmentation', v: 1, wiped: +ls.get('wiped') || 0,
    data: { patches: S.patches, measures: S.measures, sessions: S.sessions, kv: S.kv.filter(k => !LOCAL_KEYS.includes(k.id)) },
    photos: S.photos.map(meta), tombs: S.tombs
  }) : { app: 'repigmentation', v: 1, wiped: +ls.get('wiped') || 0, data: {}, photos: S.photos.filter(p => Web.mine.has(p.id)).map(meta), tombs: S.tombs.filter(t => Web.mine.has(t.id)) };
  async function merge(doc) {
    if (doc?.app !== 'repigmentation' || !doc.data) return { changed: false, want: [] };
    let changed = false;
    if (doc.wiped > (+ls.get('wiped') || 0)) {
      ls.set('wiped', doc.wiped);
      for (const s of ['photos', ...DATA, 'tombs']) for (const o of [...S[s]]) if ((o.u || 0) <= doc.wiped) { await drop(s, o.id); changed = true }
    }
    const wiped = +ls.get('wiped') || 0, tomb = (s, id) => S.tombs.find(t => t.id === s + '-' + id)?.u || 0;
    for (const t of doc.tombs || []) {
      if (!goodId(t?.id) || typeof t.u !== 'number' || t.u <= wiped || !['photos', ...DATA].includes(t.s) || !goodId(t.of) || t.id !== t.s + '-' + t.of || tomb(t.s, t.of) >= t.u) continue;
      await keepRaw('tombs', { id: t.id, s: t.s, of: t.of, u: t.u });
      const cur = S[t.s].find(o => o.id === t.of); if (cur && (cur.u || 0) <= t.u) { await drop(t.s, t.of); changed = true }
    }
    for (const s of DATA) for (const raw of Array.isArray(doc.data[s]) ? doc.data[s] : []) {
      const o = Safe.record(s, raw); if (!o || !good(o) || o.u <= wiped || o.u <= tomb(s, o.id) || (s === 'kv' && LOCAL_KEYS.includes(o.id))) continue;
      const cur = S[s].find(x => x.id === o.id); if (cur && (cur.u || 0) >= o.u) continue;
      await keepRaw(s, o); changed = true;
    }
    const want = (Array.isArray(doc.photos) ? doc.photos : []).map(p => Safe.record('photos', p)).filter(p => p && good(p) && typeof p.key === 'string' && p.u > wiped && p.u > tomb('photos', p.id) && !S.photos.some(x => x.id === p.id));
    return { changed, want };
  }

  /* ---- one full sync ---- */
  async function list() { const out = []; let next = ''; do { const r = await drive('GET', `${API}/files?` + form({ spaces: 'appDataFolder', pageSize: '1000', fields: 'nextPageToken,files(id,name,size,version)', ...(next && { pageToken: next }) })); out.push(...r.files); next = r.nextPageToken } while (next); return out }
  async function upload(name, blob, old) {
    const id = old?.id || (await drive('POST', API + '/files?fields=id', { headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: cap() ? { name, parents: ['appDataFolder'] } : JSON.stringify({ name, parents: ['appDataFolder'] }) })).id;
    await drive('PATCH', `${UP}/files/${id}?uploadType=media`, { headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob }); return id;
  }
  const get = id => drive('GET', `${API}/files/${id}?alt=media`, { bytes: true });
  async function hash(s) { return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))) }
  async function once() {
    const files = await list(), mine = `dev-${device()}.json`, known = seen.get(); let changed = false;
    const photo = new Map(); for (const f of files) if (f.name.startsWith('p-') && (+f.size > 0 || !photo.has(f.name))) photo.set(f.name, f);
    for (const f of files) {
      if (!/^dev-.*\.json$/.test(f.name) || f.name === mine || !+f.size || known[f.id] === f.version) continue;
      let doc; try { doc = JSON.parse(new TextDecoder().decode(await get(f.id))) } catch (e) { if (e instanceof SyntaxError) continue; throw e }
      const m = await merge(doc); changed ||= m.changed; let all = true, n = 0;
      for (const p of m.want) {
        const pf = photo.get('p-' + p.id + '.jpg'); if (!pf || !+pf.size) { all = false; continue }
        st.msg = `Getting photo ${++n} of ${m.want.length}`; paint();
        await keepRaw('photos', { ...p, blob: new Blob([await get(pf.id)], { type: 'image/jpeg' }) }); changed = true;
      }
      if (all) { known[f.id] = f.version; seen.set(known) } // otherwise look again next time
    }
    if (!cap() && !Web.mine.size) return changed; // only looking: nothing is written
    const todo = S.photos.filter(p => !+(photo.get('p-' + p.id + '.jpg')?.size || 0)); let n = 0;
    for (const p of todo) { st.msg = `Saving photo ${++n} of ${todo.length}`; paint(); const name = 'p-' + p.id + '.jpg'; await upload(name, p.blob, photo.get(name)) }
    const text = JSON.stringify(own()), h = await hash(text), me = files.find(f => f.name === mine);
    if (!me || !+me.size || ls.get('pushed') !== h) { await upload(mine, new Blob([text], { type: 'application/json' }), me); ls.set('pushed', h) }
    /* only after our own record of the deletion is safely stored */
    const wiped = +ls.get('wiped') || 0;
    for (const t of S.tombs.filter(t => t.s === 'photos')) { const f = photo.get('p-' + t.of + '.jpg'); if (f && !S.photos.some(p => p.id === t.of)) await drive('DELETE', API + '/files/' + f.id).catch(e => { if (e.status !== 404) throw e }) }
    if (wiped > (+ls.get('cleaned') || 0)) { for (const f of files) if (f.name !== mine && (f.name.startsWith('p-') ? !S.photos.some(p => 'p-' + p.id + '.jpg' === f.name) : ls.get('wiper') === String(wiped))) await drive('DELETE', API + '/files/' + f.id).catch(e => { if (e.status !== 404) throw e }); ls.set('cleaned', wiped) }
    return changed;
  }
  /* ---- tidy folders that the person can open in Google Drive ----
     Repigmentation / 2027-01 January / 2027-01-01 Fri, UVB session 109 / Left hand.jpg
     These are copies to look at: the app itself reads only its hidden folder. Each file carries a label (rp), so that a new name or another
     day moves it instead of making it twice. Folders are never deleted: the person may have put own files in them. */
  const clean = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Photo';
  const FELT = { none: 'No redness', pink: 'Light pink', red: 'Red after 24 hours', burn: 'Burn, pain or blisters' };
  function plan() {
    const want = new Map([['root', { name: 'Repigmentation' }]]), ses = [...S.sessions].sort((a, b) => a.date - b.date), bs = S.kv.find(k => k.id === 'base'), first = +bs?.v || 0, days = new Map();
    const at = t => { const d = day(t); if (!days.has(d)) days.set(d, { photos: [], ses: [] }); return days.get(d) };
    /* the two extra shots of a check-in (x:) stay in the hidden folder only */
    for (const p of S.photos.filter(p => p.key[0] !== 'x').sort((a, b) => a.date - b.date || (a.id < b.id ? -1 : 1))) at(p.date).photos.push(p);
    ses.forEach((s, i) => at(s.date).ses.push({ ...s, no: first + i + 1 }));
    for (const [d, o] of [...days].sort()) {
      const t = fromDay(d), m = d.slice(0, 7), old = ses.filter(s => day(s.date) < d).length, before = old || !first || d >= day(bs.u) ? first + old : 0, en = (x, k) => new Date(x).toLocaleDateString('en-GB', k);
      want.set('m' + m, { name: m + ' ' + en(t, { month: 'long' }), in: 'root' });
      want.set('d' + d, { name: `${d} ${en(t, { weekday: 'short' })}` + (o.ses.length ? ', UVB session ' + o.ses.map(s => s.no).join(' and ') : before ? `, after ${before} UVB session${before === 1 ? '' : 's'}` : ''), in: 'm' + m });
      if (o.ses.length) want.set('t' + d, { name: 'UVB session.txt', in: 'd' + d, text: o.ses.map(s => [`UVB session ${s.no}`, 'Date: ' + d, s.dose && `Dose: ${s.dose} mJ/cm²`, FELT[s.reaction] && 'Skin after: ' + FELT[s.reaction], s.notes && 'Notes: ' + s.notes].filter(Boolean).join('\r\n')).join('\r\n\r\n') + '\r\n' });
      const used = {}; for (const p of o.photos) {
        const n = clean(p.key[0] === 'p' ? S.patches.find(x => 'p:' + x.id === p.key)?.name || 'Patch' : pose(p.key.slice(2))?.[1] || 'Body'), k = used[n.toLowerCase()] = (used[n.toLowerCase()] || 0) + 1;
        want.set('p-' + p.id, { name: n + (k > 1 ? ' ' + k : '') + (p.blob.type === 'image/png' ? '.png' : '.jpg'), in: 'd' + d, blob: p.blob });
      }
    }
    return want;
  }
  async function folders() {
    const want = plan(), have = new Map(), extra = []; let next = '';
    if (want.size === 1) want.clear();
    const json = (method, url, o) => drive(method, url, { headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: cap() ? o : JSON.stringify(o) });
    do {
      const r = await drive('GET', `${API}/files?` + form({ spaces: 'drive', pageSize: '1000', q: "trashed = false and appProperties has { key='app' and value='repigmentation' }", fields: 'nextPageToken,files(id,name,size,parents,appProperties)', ...(next && { pageToken: next }) }));
      for (const f of r.files) { const k = f.appProperties?.rp, o = have.get(k); if (!k) continue; if (!o) have.set(k, f); else if (f.id < o.id) { extra.push([k, o]); have.set(k, f) } else extra.push([k, f]) }
      next = r.nextPageToken;
    } while (next);
    const file = k => /^[pt]/.test(k), put = (f, blob) => drive('PATCH', `${UP}/files/${f.id}?uploadType=media`, { headers: { 'Content-Type': blob.type }, body: blob }), todo = [...want].filter(([k, w]) => w.blob && !+have.get(k)?.size).length; let n = 0;
    for (const [k, w] of want) {
      let f = have.get(k); const into = w.in && have.get(w.in).id, sum = w.text && (await hash(w.text)).slice(0, 20);
      if (!f) { f = { id: (await json('POST', API + '/files?fields=id', { name: w.name, ...(into && { parents: [into] }), ...(!file(k) && { mimeType: 'application/vnd.google-apps.folder' }), appProperties: { app: 'repigmentation', rp: k } })).id, name: w.name, parents: [into], size: 0, appProperties: {} }; have.set(k, f) }
      const move = into && !f.parents?.includes(into);
      if (f.name !== w.name || move) await json('PATCH', `${API}/files/${f.id}?` + form({ fields: 'id', ...(move && { addParents: into, ...(f.parents?.length && { removeParents: f.parents.join(',') }) }) }), { name: w.name });
      if (w.blob && !+f.size) { st.msg = `Sorting photo ${++n} of ${todo} into folders`; paint(); await put(f, w.blob) }
      if (w.text && (!+f.size || f.appProperties?.sum !== sum)) { await put(f, new Blob([w.text], { type: 'text/plain' })); await json('PATCH', `${API}/files/${f.id}?fields=id`, { appProperties: { sum } }) }
    }
    /* a photo goes only when it was deleted on purpose, not when this phone just does not have it yet */
    const wiped = +ls.get('wiped') || 0, gone = k => !want.has(k) && (k[0] === 't' || S.tombs.some(t => t.s === 'photos' && 'p-' + t.of === k) || wiped > (+ls.get('tidied') || 0));
    for (const [k, f] of [...extra.filter(([k]) => file(k)), ...[...have].filter(([k]) => file(k) && gone(k))]) await drive('DELETE', API + '/files/' + f.id).catch(e => { if (e.status !== 404) throw e });
    if (wiped) ls.set('tidied', wiped);
  }
  function run() {
    if (!ls.get('on') || !clientId() || isDemo || !idb) return Promise.resolve();
    if (busy) { again = true; return busy }
    st.state = 'busy'; st.msg = 'Saving your progress'; paint();
    busy = (async () => {
      try {
        let changed = false; do { again = false; changed = await once() || changed; if (cap() || Web.mine.size) await folders() } while (again);
        st.state = 'ok'; st.at = Date.now(); st.msg = ''; ls.set('at', st.at);
        if (changed) refresh();
      } catch (e) {
        console.warn('sync', e); st.state = e instanceof SignIn ? 'signin' : 'error';
        st.msg = e instanceof SignIn ? e.message : (navigator.onLine === false || e instanceof TypeError) ? !cap() ? 'No internet. Please try again.' : 'No internet. Your progress is safe on this device and will be saved later.' : e.message;
      } finally { busy = null; paint() }
    })(); return busy;
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(run, 2500) };
  const idle = () => !$('sheet').open && $('cam').hidden && $('meas').hidden;
  function refresh() { if (!cap() && window.siteShow) siteShow(st); else if (idle()) { const y = scrollY; render(); scrollTo(0, y) } else setTimeout(refresh, 3000) }

  /* ---- screen ---- */
  const ago = t => { const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : nice(t) };
  function html() {
    if (isDemo) return `<p>Close the example to ${clientId() ? 'sign in' : 'save your own photos'}.</p>`;
    if (!clientId()) return '<p>Your photos and progress are only on this phone. Save a backup file now and then, so you never lose them.</p><div class="row"><button class="pri" data-act="backup">Save backup file</button></div>';
    if (!ls.get('on')) return `<p>Sign in with the same Google account on each phone. Your photos and UVB sessions are saved in your own Google Drive, in folders by month and day. Nobody else can see them unless you share them.</p><div class="row"><button class="pri" data-act="signIn">Sign in with Google</button></div>`;
    const line = st.state === 'busy' ? st.msg : st.state === 'signin' ? 'Not saving right now. Sign in again to continue.' : st.state === 'error' ? st.msg : (st.at || +ls.get('at')) ? 'Saved in your Google Drive ' + ago(st.at || +ls.get('at')) : 'Waiting to save';
    return `<p><b class="${st.state === 'ok' ? 'healing' : st.state === 'error' || st.state === 'signin' ? 'growing' : ''}">${esc(line)}</b></p><p class="soft">${esc(ls.get('email') || '')}</p><p class="soft"><small>In Google Drive, open the folder “Repigmentation”. To delete a photo for good, delete it here in the app.</small></p><div class="row">${st.state === 'signin' ? '<button class="pri" data-act="signIn">Sign in again</button>' : `<button class="pri" data-act="syncNow" ${st.state === 'busy' ? 'disabled' : ''}>Save now</button>`}<button class="txt" data-act="signOut">Sign out</button></div>`;
  }
  const paint = () => { if (!cap() && window.siteShow) return siteShow(st); const b = document.getElementById('syncbox'); if (b) b.innerHTML = html(); const w = document.getElementById('syncwarn'); if (w) w.hidden = !(ls.get('on') && (st.state === 'signin' || st.state === 'error')) };

  async function start() {
    st.at = +ls.get('at') || null; const c = cap();
    if (c) {
      c.Plugins.App.addListener('appUrlOpen', e => returned(e.url).catch(x => toast('Sign-in failed: ' + x.message)));
      c.Plugins.App.addListener('appStateChange', s => { if (s.isActive) run() });
      const u = await c.Plugins.App.getLaunchUrl?.().catch(() => null); if (u?.url) await returned(u.url).catch(() => { });
    }
    addEventListener('online', run); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run() });
    setInterval(() => { if (document.visibilityState === 'visible') run() }, 3e5); await run();
  }
  async function wipeEverywhere() {
    const t = Date.now(); ls.set('wiped', t); ls.set('wiper', t); for (const s of STORES) { if (idb) await tx(s, 'readwrite', x => x.clear()); S[s] = [] }
    seen.set({}); await run(); if (st.state !== 'ok') throw new Error('deleted here, but Google Drive could not be reached. Open the app online to finish.');
  }
  function forgetDevice() { ['seen', 'pushed', 'account', 'email', 'on', 'at', 'device', 'wiped', 'wiper', 'cleaned', 'tidied'].forEach(k => ls.set(k, null)); token = null; st.state = 'off'; st.at = null; return secret.set(null) }

  return { start, run, soon, refresh, html, paint, signIn: () => ({ ios: nativeSignIn, android: androidSignIn, web: webSignIn })[platform()]?.(), signOut, wipeEverywhere, forgetDevice, on: () => !!ls.get('on') && !!clientId(), ready: () => !!clientId(), ok: () => st.state === 'ok', native: cap, _merge: merge, web: Web, webReturn, email: () => ls.get('email') || '', busy: () => !!busy };
})();
