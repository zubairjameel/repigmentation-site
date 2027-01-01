/* The signed-in page. Everything stays in the memory of this page: closing it forgets all photos.
   shared.js, safe.js and sync.js are the same code as in the phone app. */
const page = $('page'), view = $('view'), addBox = $('add');
let last = '', signedIn = false;
const nameOf = p => p.key[0] === 'p' ? S.patches.find(x => 'p:' + x.id === p.key)?.name || 'Patch' : pose(p.key.slice(2))?.[1] || 'Body';
const shown = () => S.photos.filter(p => p.key[0] !== 'x').sort((a, b) => b.date - a.date);
const longDay = t => new Date(t).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
const FELT = { none: 'No redness', pink: 'Light pink', red: 'Red after 24 hours', burn: 'Burn, pain or blisters' };

function start() {
  page.innerHTML = `<section class="start"><h1>Your photos</h1><p class="lead">Sign in with the Google account you use in the app. You see the same photos and UVB sessions here, sorted by day.</p><button class="main" id="in">Sign in with Google</button><p class="soft" style="margin-top:20px">The photos come straight from your own Google Drive. This website has no copy of them.</p></section>`;
  $('in').onclick = () => Sync.signIn();
}
/* called by sync.js whenever something changed */
window.siteShow = st => {
  if (!Sync.on()) return signedIn ? location.reload() : undefined;
  signedIn = true; $('out').hidden = false;
  const days = new Map(), at = t => { const d = day(t); if (!days.has(d)) days.set(d, { t, l: [], s: [] }); return days.get(d) };
  for (const p of shown()) at(p.date).l.push(p); for (const s of S.sessions) at(s.date).s.push(s);
  const list = [...days].sort((a, b) => a[0] < b[0] ? 1 : -1), n = shown().length, busy = st.state === 'busy', stop = ['signin', 'error'].includes(st.state);
  const html = `<div class="topline"><div><h1>Your photos</h1><p class="soft">${esc(Sync.email())}</p></div><button class="main" id="new">Add photos</button></div>
  ${stop ? `<p class="bad" role="alert">${esc(st.state === 'signin' ? 'Your sign-in has ended.' : st.msg)}</p><button id="again">${st.state === 'signin' ? 'Sign in again' : 'Try again'}</button>` : `<p class="state" role="status">${busy ? esc(st.msg) : n ? `${n} photo${n === 1 ? '' : 's'}, ${S.sessions.length + base()} UVB session${S.sessions.length + base() === 1 ? '' : 's'}` : ''}</p>`}
  ${!list.length && !busy && !stop ? '<p class="lead" style="margin-top:32px">No photos yet. Add some here, or sign in with this Google account in the app.</p>' : ''}
  ${list.map(([, g], i) => `${i && monthOf(list[i - 1][1].t) === monthOf(g.t) ? '' : `<h2 class="month">${monthOf(g.t)}</h2>`}<h3 class="when">${longDay(g.t)}<span>${sesText(g.t)}</span></h3>${g.s.map(s => [s.dose && s.dose + ' mJ/cm²', FELT[s.reaction], s.notes].filter(Boolean).join(', ')).filter(Boolean).map(x => `<p class="note">${esc(x)}</p>`).join('')}${g.l.length ? `<div class="tiles">${g.l.map(p => `<button class="tile" data-photo="${esc(p.id)}"><img src="${url(p)}" alt="" loading="lazy">${esc(nameOf(p))}</button>`).join('')}</div>` : ''}`).join('')}`;
  if (html === last) return; last = html; page.innerHTML = html; $('new').onclick = adding; if ($('again')) $('again').onclick = () => st.state === 'signin' ? Sync.signIn() : Sync.run();
};
page.addEventListener('click', e => { const b = e.target.closest('[data-photo]'); if (b) look(b.dataset.photo) });
$('out').onclick = () => Sync.signOut().then(() => location.reload());

function look(id) {
  const p = S.photos.find(x => x.id === id); if (!p) return;
  view.innerHTML = `<img src="${url(p)}" alt="${esc(nameOf(p))}, ${esc(nice(p.date))}"><h2>${esc(nameOf(p))}</h2><p class="soft">${esc([nice(p.date), sesText(p.date)].filter(Boolean).join(', '))}</p><div class="row"><button id="vc">Close</button><button id="vd" class="plain">Delete photo</button></div>`;
  view.showModal(); $('vc').onclick = () => view.close(); let sure = false;
  $('vd').onclick = async e => {
    if (!sure) { sure = true; e.target.textContent = 'Tap again to delete it everywhere'; return }
    const also = [['photos', p.id], ...S.photos.filter(x => x.of === p.id).map(x => ['photos', x.id]), ...S.measures.filter(m => m.photoId === p.id).map(m => ['measures', m.id])];
    for (const [s, k] of also) { const t = { id: s + '-' + k, s, of: k, u: Date.now() }; Sync.web.mine.add(t.id); await keepRaw('tombs', t); await drop(s, k) }
    view.close(); await Sync.run(); if (Sync.ok()) toast('Deleted here, in Google Drive and in the app');
  };
}

let picked = [];
function adding() {
  picked.forEach(x => URL.revokeObjectURL(x.src)); picked = [];
  addBox.innerHTML = `<h2 id="addh">Add photos</h2><p class="soft">Choose one or more. They are saved in your own Google Drive.</p><label class="pick main" style="margin-top:16px">Choose photos<input type="file" id="files" accept="image/*" multiple></label><div id="rows"></div><p id="addbad" class="bad" role="alert" hidden></p><div class="row"><button class="main" id="save" disabled>Save</button><button id="stop">Cancel</button></div>`;
  addBox.showModal(); $('stop').onclick = () => addBox.close();
  const what = [...S.patches.filter(p => !p.fresh || S.photos.some(x => x.key === 'p:' + p.id)).map(p => ['p:' + p.id, p.name]), ...POSES.map(p => ['b:' + p[0], p[1]])], say = t => { $('addbad').textContent = t; $('addbad').hidden = !t };
  $('files').onchange = async e => {
    const files = [...e.target.files]; e.target.value = ''; say(''); let bad = 0;
    for (const f of files) try {
      const copy = await copied(f), taken = await takenOn(copy), i = await chosen(f), blob = await shrink(i, i.naturalWidth, i.naturalHeight, 1920), x = { blob, src: URL.createObjectURL(blob), id: uid() }; picked.push(x);
      const r = document.createElement('div'); r.className = 'new'; r.innerHTML = `<img src="${x.src}" alt=""><div><label>What does it show?<select><option value="">Choose</option>${what.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('')}</select></label><label>Date taken<input type="date" max="${day(Date.now())}" value="${taken}"></label><button class="plain" type="button">Remove</button></div>`;
      x.key = r.querySelector('select'); x.date = r.querySelector('input'); r.querySelector('button').onclick = () => { picked = picked.filter(y => y !== x); r.remove(); $('save').disabled = !picked.length }; $('rows').append(r);
    } catch (err) { console.warn(err); bad++ }
    if (bad) say(`${bad === 1 ? 'One photo' : bad + ' photos'} could not be opened. Save it as JPG and try again.`); $('save').disabled = !picked.length };
  $('save').onclick = async () => {
    if (picked.some(x => !x.key.value)) return say('Choose what each photo shows.'); if (picked.some(x => !/^\d{4}-\d\d-\d\d$/.test(x.date.value) || x.date.value > day(Date.now()))) return say('Enter the date each photo was taken.');
    const l = picked, n = l.length; for (const x of l) { Sync.web.mine.add(x.id); await keepRaw('photos', { id: x.id, key: x.key.value, blob: x.blob, date: fromDay(x.date.value), scanId: null, u: Date.now() }) }
    addBox.close(); await Sync.run(); if (Sync.ok()) toast(`${n === 1 ? 'Photo' : n + ' photos'} saved in your Google Drive`) };
}
addEventListener('beforeunload', e => { if (signedIn && Sync.busy()) e.preventDefault() });
start(); Sync.webReturn();
