'use strict';
/* Wayfare: offline travel planner + restaurant organiser.
   All data lives on the phone in IndexedDB (photos stored as compressed JPEG blobs). */

// ---------- storage ----------
const DB_NAME = 'wayfare', DB_VER = 1;
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of ['trips', 'restaurants', 'photos']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => { if (mode === 'readwrite') noteChange(); res(out); };
    t.onerror = () => rej(t.error);
  });
}
const all = s => tx(s, 'readonly', st => st.getAll());
const get = (s, id) => tx(s, 'readonly', st => st.get(id));
const put = (s, v) => tx(s, 'readwrite', st => st.put(v));
const del = (s, id) => tx(s, 'readwrite', st => st.delete(id));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------- backup reminders ----------
// Everything lives only on this phone, so the app nudges you to save a backup file.
// 'unsavedSince' is when the first change after the last backup was made; a backup clears it.
const DAY = 86400000;
const ls = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} },
};
function noteChange() { if (!ls.get('unsavedSince')) ls.set('unsavedSince', Date.now()); }
const backupEvery = () => { const v = ls.get('backupEvery'); return v === null ? 7 : +v; }; // days, 0 = off
function markBackedUp() { ls.set('lastBackup', Date.now()); ls.del('unsavedSince'); ls.del('backupSnooze'); updateBackupDot(); }
function ago(ms) {
  const d = Math.floor((Date.now() - ms) / DAY);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`;
}
// Phones that had data before reminders existed: count it as unsaved since the last backup (or since ever).
async function initBackupTracking() {
  if (ls.get('backupTracking')) return;
  ls.set('backupTracking', '1');
  if (ls.get('unsavedSince')) return;
  const n = (await tx('trips', 'readonly', s => s.count())) + (await tx('restaurants', 'readonly', s => s.count()));
  if (n) ls.set('unsavedSince', ls.get('lastBackup') || 1);
}
// Returns null, or { msg } when it's time to remind.
async function backupDue() {
  const every = backupEvery(), since = +ls.get('unsavedSince') || 0;
  if (!every || !since || Date.now() < (+ls.get('backupSnooze') || 0)) return null;
  const last = +ls.get('lastBackup') || 0;
  const lastTxt = last ? `Your last backup was ${ago(last)}.` : 'You haven’t saved a backup yet.';
  // A trip starting in the next 3 days: remind now, so a lost phone abroad doesn't lose the plans.
  const today = todayISO(), soon = addDays(today, 3);
  const trip = (await all('trips')).filter(t => t.start && t.start >= today && t.start <= soon).sort((a, b) => a.start.localeCompare(b.start))[0];
  if (trip) {
    const n = Math.round((Date.parse(trip.start) - Date.parse(today)) / DAY);
    return { msg: `${esc(trip.name || 'Your trip')} starts ${n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`}. ${lastTxt} Save one before you go.` };
  }
  if (Date.now() - since < every * DAY) return null;
  return { msg: last ? `${lastTxt} You’ve made changes since then.` : `${lastTxt} It keeps your trips and photos safe if this phone is lost.` };
}
async function updateBackupDot() {
  const due = await backupDue().catch(() => null);
  document.querySelector('nav.tabs a[data-tab="settings"]')?.classList.toggle('due', !!due);
}
// Banner shown on the main lists (Trips, Restaurants, Places) when a backup is due.
async function backupNudge() {
  const due = await backupDue().catch(() => null);
  updateBackupDot();
  if (!due || $('#bnudge')) return;
  const b = document.createElement('div'); b.className = 'card nudge'; b.id = 'bnudge';
  b.innerHTML = `<div><b>💾 Time for a backup</b><div class="small muted">${due.msg}</div></div>
    <div class="row" style="margin-top:10px"><button class="btn primary grow" data-b="now">Back up now</button><button class="btn" data-b="later">Later</button></div>`;
  b.onclick = async e => {
    const a = e.target.closest('button')?.dataset.b; if (!a) return;
    if (a === 'later') { ls.set('backupSnooze', Date.now() + DAY); b.remove(); updateBackupDot(); toast('I’ll remind you tomorrow'); }
    if (a === 'now' && await backupNow()) b.remove();
  };
  app.prepend(b);
}

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2200); }
const urlCache = new Map();
async function photoURL(id) {
  if (!id) return null;
  if (urlCache.has(id)) return urlCache.get(id);
  const p = await get('photos', id);
  if (!p) return null;
  const u = URL.createObjectURL(p.blob); urlCache.set(id, u); return u;
}
async function hydrateImgs(root = app) {
  for (const img of root.querySelectorAll('img[data-pid]')) {
    const u = await photoURL(img.dataset.pid);
    if (u) img.src = u;
  }
}
function fmtDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00'); return d.toLocaleDateString(undefined, opts);
}
// Date maths is done in UTC so it gives the same answer in every time zone (e.g. India, UTC+5:30).
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function todayISO() { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10); }
// Repairs trips saved by v0.2 in time zones east of UTC, where every day got the same date.
function repairDays(t) {
  const seen = {}, out = [];
  for (const d of t.days || []) { if (seen[d.date]) seen[d.date].items.push(...d.items); else { seen[d.date] = d; out.push(d); } }
  if (out.length === (t.days || []).length) return false;
  t.days = buildDays(t.start, t.end, out); return true;
}
const priceText = r => r.price === -1 ? '· Free' : r.price > 0 ? '· ' + '$'.repeat(r.price) : '';
function stars(n) { return n ? '<span class="stars">' + '★'.repeat(n) + '</span>' : ''; }
function splitList(s) { return String(s || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean); }
function safeUrl(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } }
// Opens Google Maps turn-by-turn directions from where you are now. Uses exact coordinates when saved,
// otherwise the name and city (short shared links can't be turned into directions).
const mapsPoint = r => typeof r.lat === 'number' && typeof r.lng === 'number' ? `${r.lat},${r.lng}` : [r.name, r.address, r.city].filter(Boolean).join(', ');
function navHref(r, mode) {
  const dest = mapsPoint(r);
  if (!dest) return '';
  return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(dest) + (mode ? '&travelmode=' + mode : '') + '&dir_action=navigate';
}
// Route between two saved spots (not from where you are now).
function routeHref(from, to, mode) {
  return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(mapsPoint(from)) + '&destination=' + encodeURIComponent(mapsPoint(to)) + (mode ? '&travelmode=' + mode : '');
}
function mapsHref(r) {
  const u = safeUrl(r.mapsUrl);
  if (u) return u;
  const q = [r.name, r.address, r.city].filter(Boolean).join(', ');
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
}

// Shrink photos so hundreds fit comfortably on the phone.
async function compress(file, max = 1600, q = 0.82) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', q));
  } catch { return file; }
}
async function savePhotos(files, caption = '') {
  const ids = [];
  for (const f of files) {
    const id = uid();
    await put('photos', { id, blob: await compress(f), caption, created: Date.now() });
    ids.push(id);
  }
  return ids;
}
function pickFiles(multiple, capture) {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = !!multiple;
    if (capture) i.capture = 'environment';
    i.onchange = () => res([...i.files]); i.click();
  });
}
// Front (main) photos: a list, first one is the cover. frontPhotoId is kept as a copy of the cover so
// lists, the map and older backups keep working.
const fronts = r => Array.isArray(r.frontPhotoIds) ? r.frontPhotoIds : r.frontPhotoId ? [r.frontPhotoId] : [];
function setFronts(r, ids) { r.frontPhotoIds = ids; r.frontPhotoId = ids[0] || null; }
// One-time upgrade of items saved before several front photos were possible (also runs after a restore).
async function migrateFronts() {
  for (const r of await all('restaurants')) if (!Array.isArray(r.frontPhotoIds)) { setFronts(r, fronts(r)); await put('restaurants', r); }
}
// Swipeable row of photos (scroll-snap). Returns HTML; call wireSlider on the element afterwards.
function sliderHTML(ids, { id = '', cls = '', start = 0 } = {}) {
  return `<div class="slider ${cls}" ${id ? `id="${id}"` : ''} data-start="${start}">
    <div class="track">${ids.map((p, i) => `<div class="slide"><img data-pid="${esc(p)}" data-i="${i}" alt="Photo ${i + 1} of ${ids.length}"></div>`).join('')}</div>
    ${ids.length > 1 ? `<button class="nav prev" aria-label="Previous photo">‹</button><button class="nav next" aria-label="Next photo">›</button>
    <div class="count">1 / ${ids.length}</div><div class="dots">${ids.map((_, i) => `<span class="${i ? '' : 'on'}"></span>`).join('')}</div>` : ''}
  </div>`;
}
function wireSlider(el, onIndex) {
  const tr = $('.track', el), n = tr.children.length;
  let cur = -1;
  const show = i => {
    if (i === cur) return; cur = i;
    if ($('.count', el)) $('.count', el).textContent = `${i + 1} / ${n}`;
    el.querySelectorAll('.dots span').forEach((d, k) => d.classList.toggle('on', k === i));
    onIndex && onIndex(i);
  };
  const go = i => tr.scrollTo({ left: Math.max(0, Math.min(n - 1, i)) * tr.clientWidth, behavior: 'smooth' });
  tr.addEventListener('scroll', () => show(Math.round(tr.scrollLeft / (tr.clientWidth || 1))), { passive: true });
  $('.prev', el) && ($('.prev', el).onclick = e => { e.stopPropagation(); go(cur - 1); });
  $('.next', el) && ($('.next', el).onclick = e => { e.stopPropagation(); go(cur + 1); });
  const start = +el.dataset.start || 0;
  requestAnimationFrame(() => { tr.scrollLeft = start * tr.clientWidth; show(start); });
  return { index: () => cur, go };
}


// ---------- locations ----------
// Full Google Maps links carry coordinates; short maps.app.goo.gl links don't (and a web app can't open them to find out).
function coordsFromText(t) {
  t = decodeURIComponent(String(t || ''));
  const pats = [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /@(-?\d+\.\d+),\s*(-?\d+\.\d+)/, /[?&](?:q|query|ll|center|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/, /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/];
  for (const p of pats) { const m = t.match(p); if (m) { const lat = +m[1], lng = +m[2]; if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng }; } }
  return null;
}
const hasLoc = r => typeof r.lat === 'number' && typeof r.lng === 'number';
function distKm(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function fmtDist(km) {
  const walk = Math.round(km * 1.3 / 0.08); // ~80 m a minute, streets ~30% longer than a straight line
  const d = km < 1 ? Math.round(km * 1000 / 10) * 10 + ' m' : km.toFixed(km < 10 ? 1 : 0) + ' km';
  return d + (km <= 3 ? ` · ~${Math.max(1, walk)} min walk` : '');
}
// ---------- branches (chain restaurants) ----------
// One restaurant (name, dishes, food photos, notes) can have several branches, each with its own location.
// The restaurant's own address, city, Maps link, location and front photos are its main branch, so records saved
// before branches existed are simply restaurants with one branch. Other branches live in
// r.branches = [{ id, label, address, city, mapsUrl, lat, lng, locSrc, frontPhotoIds }], and r.branchLabel can name the main one.
// A "spot" is the restaurant with one branch's location laid over it, so it works anywhere a restaurant does
// (distances, Navigate, map pins). spot.branchId is '' for the main branch. Trip plans keep it.branchId.
const branchesOf = r => (r && Array.isArray(r.branches) ? r.branches : []);
const isChain = r => branchesOf(r).length > 0;
function spotOf(r, branchId) {
  const b = branchId && branchesOf(r).find(x => x.id === branchId);
  if (!b) return { ...r, branchId: '', branchName: r.branchLabel || '' };
  const fr = b.frontPhotoIds?.length ? b.frontPhotoIds : fronts(r);
  return { ...r, address: b.address || '', city: b.city || r.city || '', mapsUrl: b.mapsUrl || '', lat: b.lat, lng: b.lng, locSrc: b.locSrc,
    frontPhotoIds: fr, frontPhotoId: fr[0] || null, branchId: b.id, branchName: b.label || '' };
}
const spotsOf = r => [spotOf(r), ...branchesOf(r).map(b => spotOf(r, b.id))];
const spotKey = s => s.id + (s.branchId ? '/' + s.branchId : '');
const itemKey = it => it.restaurantId + (it.branchId ? '/' + it.branchId : '');
// What to call a branch: its name, else its address, else its city.
const branchText = s => s.branchName || s.address || (s.branchId ? (s.city ? s.city + ' branch' : 'Other branch') : 'Main branch');
const allCities = r => [...new Set(spotsOf(r).map(s => (s.city || '').trim()).filter(Boolean))];
const inCity = (r, city) => allCities(r).some(c => c.toLowerCase() === city.toLowerCase());
// The branch closest to a point (only branches with a saved location), or null.
function nearestSpot(r, p) {
  let best = null;
  for (const s of spotsOf(r)) if (hasLoc(s)) { const km = distKm(p, s); if (!best || km < best.km) best = { s, km }; }
  return best;
}
// "Ichiran Shibuya" and "Ichiran" look like the same chain.
const normName = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function sameChain(a, b) {
  a = normName(a); b = normName(b);
  if (!a || !b) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return s === l || (s.length >= 3 && l.startsWith(s + ' '));
}
// "Ichiran Shibuya" saved under "Ichiran" → branch name "Shibuya".
function labelFrom(full, base) {
  full = String(full || '').trim(); base = String(base || '').trim();
  if (!base || normName(full) === normName(base) || !full.toLowerCase().startsWith(base.toLowerCase())) return '';
  return full.slice(base.length).replace(/^[\s\-–—,:·|(]+/, '').replace(/\)\s*$/, '').trim();
}

function myPosition() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('Location is not available on this device'));
    navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lng: p.coords.longitude }),
      e => rej(new Error(e.code === 1 ? 'Location permission was declined' : 'Could not get your location')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}
// Look a name up on OpenStreetMap (needs internet; sends only the name and city you typed).
async function nominatim(q) {
  const res = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Lookup failed');
  return (await res.json()).map(x => ({ lat: +x.lat, lng: +x.lon, label: x.display_name }));
}
// Photon searches the same map data but copes better with partial and misspelt names.
async function photon(q) {
  const res = await fetch('https://photon.komoot.io/api/?limit=5&q=' + encodeURIComponent(q));
  if (!res.ok) throw new Error('Lookup failed');
  return ((await res.json()).features || []).map(f => {
    const p = f.properties || {};
    return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: [p.name, p.street && [p.housenumber, p.street].filter(Boolean).join(' '), p.district, p.city, p.country].filter(Boolean).join(', ') };
  });
}
async function lookupPlace(q) {
  const tries = [() => nominatim(q), () => photon(q)];
  let found = [], failures = 0;
  for (const t of tries) {
    try { for (const x of await t()) if (!found.some(y => Math.abs(y.lat - x.lat) < 1e-4 && Math.abs(y.lng - x.lng) < 1e-4)) found.push(x); }
    catch { failures++; }
    if (found.length >= 3) break;
  }
  if (!found.length && failures === tries.length) throw new Error('offline');
  return found.slice(0, 6);
}
// Location block used on the form and the detail page. onSet({lat,lng,src}) is called when a location is chosen.
function locationBlock(el, r, getQuery, onSet) {
  const draw = () => {
    el.innerHTML = `<div class="small">${hasLoc(r) ? `📍 Location saved <span class="muted">(${esc({ link: 'from the Maps link', gps: 'from your phone’s GPS', lookup: 'looked up by name', typed: 'pasted coordinates' }[r.locSrc] || 'saved')})</span> · <a class="link" href="#" data-loc="clear">Remove</a>`
      : '<span class="muted">No location yet. Add one to see what’s nearby.</span>'}</div>
      <div class="row" style="margin-top:6px;flex-wrap:wrap"><button type="button" class="btn grow" data-loc="lookup">🔎 Look up by name</button><button type="button" class="btn grow" data-loc="paste">📋 Paste coordinates</button><button type="button" class="btn grow" data-loc="gps">📡 I’m here now</button></div>
      <div id="locres"></div>`;
  };
  draw();
  el.onclick = async e => {
    const b = e.target.closest('[data-loc],[data-pick]'); if (!b) return;
    e.preventDefault();
    const set = (lat, lng, src) => { Object.assign(r, { lat, lng, locSrc: src }); onSet && onSet(); draw(); toast('Location saved'); };
    if (b.dataset.loc === 'clear') { delete r.lat; delete r.lng; delete r.locSrc; onSet && onSet(); draw(); }
    if (b.dataset.loc === 'paste') {
      const box = $('#locres', el);
      box.innerHTML = `<div class="card small" style="margin:8px 0 0">
        <b>Get the coordinates from Google Maps</b>
        <ol style="margin:6px 0;padding-left:20px"><li>Find the spot in Google Maps.</li><li><b>Press and hold</b> on its exact spot until a red pin drops.</li><li>The numbers appear in the search bar at the top, like <code>13.7527, 100.5048</code>. Tap them and copy.</li></ol>
        <div class="row"><input id="coordin" class="grow" inputmode="decimal" placeholder="13.7527, 100.5048">${navigator.clipboard?.readText ? '<button type="button" class="btn" data-loc="clip">Paste</button>' : ''}</div>
        <p class="muted" id="coordmsg" style="margin:6px 0 0">A full Google Maps link works here too.</p></div>`;
      const inp = $('#coordin', el);
      inp.oninput = () => { const c = coordsFromText(inp.value); if (c) set(c.lat, c.lng, 'typed'); else if (inp.value.trim()) $('#coordmsg', el).textContent = 'That doesn’t look like coordinates yet. They should look like 13.7527, 100.5048'; };
      inp.focus();
    }
    if (b.dataset.loc === 'clip') {
      try { const t = await navigator.clipboard.readText(); const c = coordsFromText(t); if (c) set(c.lat, c.lng, 'typed'); else toast('Copied text isn’t coordinates. Copy the numbers from Google Maps first.'); }
      catch { toast('Couldn’t read the clipboard. Long-press the box and choose Paste.'); }
    }
    if (b.dataset.loc === 'gps') { try { toast('Finding you…'); const p = await myPosition(); set(p.lat, p.lng, 'gps'); } catch (err) { toast(err.message); } }
    if (b.dataset.loc === 'lookup') {
      const q = getQuery(); if (!q.trim()) { toast('Add a name first'); return; }
      const box = $('#locres', el); box.innerHTML = '<p class="small muted">Looking up…</p>';
      try {
        let found = await lookupPlace(q);
        const name = q.split(',')[0];
        if (!found.length && name !== q) found = await lookupPlace(name);
        box.innerHTML = found.length ? `<p class="small muted" style="margin:8px 0 4px">Tap the right one:</p><ul class="list">${found.map((x, i) => `<li data-pick="${i}" style="cursor:pointer"><span class="small">${esc(x.label)}</span></li>`).join('')}</ul>`
          : '<p class="small muted">Nothing found. Small restaurants often aren’t on these free maps. Use 📋 Paste coordinates instead. It takes about 10 seconds.</p>';
        box.dataset.found = JSON.stringify(found);
      } catch { box.innerHTML = '<p class="small muted">Couldn’t look it up. Check your internet connection, or use 📋 Paste coordinates.</p>'; }
    }
    if (b.dataset.pick !== undefined) { const x = JSON.parse($('#locres', el).dataset.found)[+b.dataset.pick]; set(x.lat, x.lng, 'lookup'); }
  };
}

// ---------- chrome (header, tabs, sheets) ----------
function setHeader(title, { back = false, actions = '' } = {}) {
  $('#title').textContent = title;
  $('#back').hidden = !back;
  $('#actions').innerHTML = actions;
  document.title = title === 'Wayfare' ? 'Wayfare' : title + ' · Wayfare';
}
$('#back').onclick = () => history.length > 1 ? history.back() : (location.hash = '#/trips');
function setTab(t) { document.querySelectorAll('nav.tabs a').forEach(a => a.classList.toggle('on', a.dataset.tab === t)); }
function fab(onclick) { const b = document.createElement('button'); b.className = 'fab'; b.textContent = '+'; b.setAttribute('aria-label', 'Add'); b.onclick = onclick; app.append(b); }

function sheet(html, onMount) {
  const bg = document.createElement('div'); bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('click', e => { if (e.target === bg) close(); });
  document.body.append(bg);
  onMount && onMount(bg.firstElementChild, close);
  return close;
}
// Full-screen photo viewer. Swipe left and right through all the photos; tap or ✕ to close.
function viewer(ids, start = 0, caption = '') {
  if (!Array.isArray(ids)) ids = [ids];
  const v = document.createElement('div'); v.className = 'viewer';
  v.innerHTML = `${sliderHTML(ids, { start })}<button class="close" aria-label="Close">✕</button><div class="cap">${esc(caption || '')}</div>`;
  v.onclick = e => { if (!e.target.closest('.nav')) v.remove(); };
  document.body.append(v); hydrateImgs(v); wireSlider($('.slider', v));
}

// ---------- router ----------
const routes = [];
const route = (re, fn) => routes.push([re, fn]);
async function render() {
  const h = location.hash || '#/trips';
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      app.innerHTML = ''; window.scrollTo(0, 0); await fn(...m.slice(1).map(decodeURIComponent));
      if (/^#\/(trips|food|places)$/.test(h)) backupNudge(); else updateBackupDot();
      return;
    }
  }
  location.hash = '#/trips';
}
window.addEventListener('hashchange', render);

// ======================================================================
// TRIPS
// ======================================================================
route(/^#\/trips$/, async () => {
  setTab('trips'); setHeader('Wayfare');
  const trips = (await all('trips')).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  for (const t of trips) if (repairDays(t)) await put('trips', t);
  if (!trips.length) {
    app.innerHTML = `<div class="empty"><div class="big">🧳</div><p><b>No trips yet</b><br>Add a trip to plan it day by day.</p></div>`;
  } else {
    const today = todayISO();
    app.innerHTML = trips.map(t => {
      const nDays = (t.days || []).length;
      const status = t.start && t.end ? (today < t.start ? 'Upcoming' : today > t.end ? 'Past' : 'Happening now') : '';
      return `<a class="card rcard" href="#/trip/${t.id}">
        <div class="thumb ph">✈️</div>
        <div class="grow"><h3>${esc(t.name)}</h3>
        <div class="muted small">${esc(stopsSummary(t))}</div>
        <div class="small">${t.start ? fmtDate(t.start) + ' – ' + fmtDate(t.end) : ''} · ${nDays} day${nDays === 1 ? '' : 's'}</div>
        ${status ? `<span class="tag">${status}</span>` : ''}</div></a>`;
    }).join('');
  }
  fab(() => editTrip());
});

function buildDays(start, end, existing = []) {
  if (!start || !end || end < start) return existing;
  const byDate = Object.fromEntries(existing.map(d => [d.date, d]));
  const out = [];
  for (let d = start, i = 0; d <= end && i < 120; d = addDays(d, 1), i++) out.push(byDate[d] || { id: uid(), date: d, title: '', items: [] });
  // keep days that fall outside the new range only if they have plans
  for (const d of existing) if ((d.date < start || d.date > end) && d.items.length) out.push(d);
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// A trip is split into destinations (stops), each with a number of days.
// Days are handed out in order from the first day: Tokyo 3, Kyoto 2 → days 1–3 Tokyo, 4–5 Kyoto.
function tripStops(t) {
  if (!t.stops) t.stops = splitList(t.destination).map(city => ({ id: uid(), city, days: 0 }));
  return t.stops;
}
function dayCount(start, end) {
  if (!start || !end || end < start) return 0;
  return Math.round((new Date(end + 'T00:00:00') - new Date(start + 'T00:00:00')) / 864e5) + 1;
}
function stopByDay(t) {
  const out = {}, inRange = (t.days || []).filter(d => d.date >= t.start && d.date <= t.end);
  let i = 0;
  for (const s of tripStops(t)) for (let k = 0; k < s.days && i < inRange.length; k++) out[inRange[i++].id] = s;
  return out;
}
const stopsSummary = t => tripStops(t).map(s => s.city).filter(Boolean).join(' → ') || t.destination || '';

function editTrip(trip) {
  const t = trip || { id: uid(), name: '', destination: '', stops: [], start: '', end: '', days: [], created: Date.now() };
  let stops = tripStops(t).map(s => ({ ...s }));
  if (!stops.length) stops.push({ id: uid(), city: '', days: 1 });
  sheet(`<h2>${trip ? 'Edit trip' : 'New trip'}</h2>
    <label class="f">Trip name</label><input id="tn" value="${esc(t.name)}" placeholder="Japan, spring 2027">
    <div class="row"><div class="grow"><label class="f">First day</label><input id="ts" type="date" value="${esc(t.start)}"></div>
    <div class="grow"><label class="f">Last day</label><input id="te" type="date" value="${esc(t.end)}"></div></div>
    <label class="f">Destinations, in order</label>
    <div id="stops"></div>
    <button class="btn block" id="addstop" style="margin-top:6px">+ Add destination</button>
    <p class="small" id="stopinfo"></p>
    <div class="row" style="margin-top:16px">${trip ? '<button class="btn danger" id="tdel">Delete</button>' : ''}<span class="grow"></span><button class="btn primary" id="tsave">Save</button></div>`,
    (el, close) => {
      const box = $('#stops', el), info = $('#stopinfo', el);
      const total = () => dayCount($('#ts', el).value, $('#te', el).value);
      const used = () => stops.reduce((n, s) => n + (s.days || 0), 0);
      const drawInfo = () => {
        const T = total(), U = used(), start = $('#ts', el).value;
        if (!T && start && U) info.innerHTML = `<span class="muted">Last day will be set to ${fmtDate(addDays(start, U - 1))} (${U} days).</span>`;
        else if (!T) info.innerHTML = '<span class="muted">Pick the trip dates, then share the days out between destinations.</span>';
        else if (U > T) info.innerHTML = `<b style="color:var(--danger)">${U} of ${T} days assigned: ${U - T} too many.</b> Remove some days or move the last day later.`;
        else info.innerHTML = `<b>${U} of ${T} days assigned</b>${U < T ? ` <span class="muted">· ${T - U} left to assign</span>` : ' ✓'}`;
      };
      const draw = () => {
        box.innerHTML = stops.map((s, i) => `<div class="stop" data-i="${i}">
          <input class="grow" data-k="city" value="${esc(s.city)}" placeholder="${['Tokyo', 'Kyoto', 'Osaka', 'Nara'][i % 4]}">
          <div class="stepper"><button class="btn icon" data-act="minus" aria-label="Fewer days">−</button><span><b>${s.days || 0}</b><small>day${s.days === 1 ? '' : 's'}</small></span><button class="btn icon" data-act="plus" aria-label="More days">+</button></div>
          ${i > 0 ? `<button class="btn icon" data-act="up" aria-label="Move up">↑</button>` : ''}
          <button class="btn icon" data-act="remove" aria-label="Remove">✕</button></div>`).join('');
        drawInfo();
      };
      draw();
      box.addEventListener('input', e => { const i = +e.target.closest('.stop').dataset.i; stops[i].city = e.target.value; });
      box.addEventListener('click', e => {
        const b = e.target.closest('[data-act]'); if (!b) return;
        const i = +b.closest('.stop').dataset.i, s = stops[i], T = total();
        if (b.dataset.act === 'plus') { if (T && used() >= T) { toast(`All ${T} days are already assigned`); return; } s.days = (s.days || 0) + 1; }
        if (b.dataset.act === 'minus') s.days = Math.max(0, (s.days || 0) - 1);
        if (b.dataset.act === 'up') [stops[i - 1], stops[i]] = [stops[i], stops[i - 1]];
        if (b.dataset.act === 'remove') stops.splice(i, 1);
        draw();
      });
      $('#addstop', el).onclick = () => {
        const T = total(), left = T ? Math.max(0, T - used()) : 1;
        stops.push({ id: uid(), city: '', days: left }); draw();
        box.lastElementChild.querySelector('input').focus();
      };
      $('#ts', el).onchange = $('#te', el).onchange = drawInfo;
      $('#tsave', el).onclick = async () => {
        let start = $('#ts', el).value, end = $('#te', el).value;
        if (start && end && end < start) [start, end] = [end, start];
        const cleaned = stops.filter(s => s.city.trim()).map(s => ({ ...s, city: s.city.trim() }));
        const U = cleaned.reduce((n, s) => n + s.days, 0);
        if (start && !end) end = addDays(start, Math.max(U, 1) - 1);
        const T = dayCount(start, end);
        if (T && U > T) { toast(`That's ${U - T} day(s) more than the trip has`); return; }
        t.name = $('#tn', el).value.trim() || 'Untitled trip';
        t.start = start; t.end = end; t.stops = cleaned;
        t.destination = cleaned.map(s => s.city).join(', ');
        t.days = buildDays(t.start, t.end, t.days);
        await put('trips', t); close();
        trip ? render() : (location.hash = '#/trip/' + t.id);
      };
      if (trip) $('#tdel', el).onclick = async () => {
        if (!confirm('Delete this trip with its day plans and spending? Restaurants and places are kept.')) return;
        await del('trips', t.id); close(); location.hash = '#/trips';
      };
      if (!trip) $('#tn', el).focus();
    });
}

route(/^#\/trip\/([^/]+)$/, async id => {
  setTab('trips');
  const t = await get('trips', id);
  if (!t) return (location.hash = '#/trips');
  if (repairDays(t)) await put('trips', t);
  const rest = Object.fromEntries((await all('restaurants')).map(r => [r.id, r]));
  setHeader(t.name, { back: true, actions: `<a class="btn icon" href="#/trip/${esc(t.id)}/money" aria-label="Spending">💰</a> <a class="btn icon" href="#/map?trip=${esc(t.id)}" aria-label="Show this trip on the map">🧭</a> <button class="btn icon" id="edt" aria-label="Edit trip">✏️</button>` });
  $('#edt').onclick = () => editTrip(t);
  const today = todayISO();
  if (!t.days.length) {
    app.innerHTML = `<div class="empty"><div class="big">📅</div><p>Set the trip dates to get a page per day.</p></div>`;
    return;
  }
  const sbd = stopByDay(t);
  const stopDates = {};
  for (const d of t.days) { const s = sbd[d.id]; if (s) (stopDates[s.id] ||= []).push(d.date); }
  const unassigned = t.days.filter(d => !sbd[d.id] && d.date >= t.start && d.date <= t.end).length;
  let prevStop;
  const exps = tripExps(t);
  app.innerHTML = `<p class="muted small">${esc(stopsSummary(t))}${unassigned && tripStops(t).length ? ` · <a class="link" href="#" id="assign">${unassigned} day${unassigned === 1 ? '' : 's'} not assigned to a city</a>` : ''}</p>
    <a class="card row" href="#/trip/${esc(t.id)}/money" style="text-decoration:none;color:inherit;padding:10px 14px"><span style="font-size:22px">💰</span><span class="grow">${exps.length ? `<b>${esc(totalText(t, exps))}</b> spent${t.budget > 0 && !sumUp(t, exps).noRate.length ? ` <span class="muted small">of ${money(t.budget, HOME_CUR)} budget</span>` : ''}` : '<b>Spending</b> <span class="muted small">· track what you spend</span>'}</span><span class="link">Open ›</span></a>` + t.days.map((d, i) => {
    const s = sbd[d.id];
    let head = '';
    if ((s && s !== prevStop) || (!s && prevStop)) {
      const ds = s && stopDates[s.id];
      head = s ? `<div class="stophead"><span>📍 ${esc(s.city)}</span><span class="muted small">${ds.length} day${ds.length === 1 ? '' : 's'} · ${fmtDate(ds[0], { day: 'numeric', month: 'short' })}${ds.length > 1 ? ' – ' + fmtDate(ds[ds.length - 1], { day: 'numeric', month: 'short' }) : ''}</span></div>`
        : `<div class="stophead"><span class="muted">No city set</span></div>`;
    }
    prevStop = s;
    const items = [...d.items].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
    return head + `<section class="card day" id="d-${d.id}">
      <div class="row"><div class="grow"><h3>Day ${i + 1} · ${fmtDate(d.date)} ${d.date === today ? '<span class="tag">Today</span>' : ''}</h3>
      <div class="muted small">${esc(d.title || '')}</div>
      ${dayStops(d, rest).on.length ? `<a class="link small" href="#/day/${esc(t.id)}/${esc(d.id)}">🗺️ Route on map (${dayStops(d, rest).on.length} stop${dayStops(d, rest).on.length === 1 ? '' : 's'})</a>` : ''}</div>
      <button class="btn icon" data-dayedit="${d.id}" aria-label="Rename day">✏️</button></div>
      ${items.map(it => {
        const r0 = it.restaurantId && rest[it.restaurantId], r = r0 && spotOf(r0, it.branchId);
        const href = r ? '#/r/' + r.id : '';
        const maps = r ? mapsHref(r) : safeUrl(it.mapsUrl) || (it.place ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(it.place) : '');
        return `<div class="item"><div class="t">${esc(it.time || '')}</div><div class="grow">
          <div><b>${r ? chipIcon(r) + ' ' : ''}${esc(r ? r.name : it.title)}</b></div>
          ${r && isChain(r0) ? `<div class="small muted">🔗 ${esc(branchText(r))} branch</div>` : ''}
          ${it.place && !r ? `<div class="small muted">${esc(it.place)}</div>` : ''}
          ${it.notes ? `<div class="small">${esc(it.notes)}</div>` : ''}
          <div class="small" style="margin-top:4px">${href ? `<a class="link" href="${href}">Details</a> · ` : ''}${maps ? `<a class="link" href="${esc(maps)}" target="_blank" rel="noopener">Map</a> · ` : ''}${(r || it.place) ? `<a class="link" href="${esc(navHref(r || { name: it.place }))}" target="_blank" rel="noopener">Navigate</a> · ` : ''}<a class="link" href="#" data-itemedit="${d.id}|${it.id}">Edit</a></div>
        </div></div>`;
      }).join('')}
      <div class="row dayadd" style="margin-top:10px"><button class="btn grow" data-additem="${d.id}">+ Plan</button><button class="btn grow" data-addfood="${d.id}">+ Restaurant</button><button class="btn grow" data-addplace="${d.id}">+ Place</button></div>
      <div class="small" style="margin-top:8px">${(() => { const de = exps.filter(e => e.date === d.date); return de.length ? `<a class="link" href="#/trip/${esc(t.id)}/money?d=${d.date}">💰 ${esc(totalText(t, de))} spent</a> · ` : ''; })()}<a class="link" href="#" data-addexp="${d.date}">+ Expense</a></div>
    </section>`;
  }).join('');
  $('#assign') && ($('#assign').onclick = e => { e.preventDefault(); editTrip(t); });
  app.onclick = e => {
    const b = e.target.closest('[data-additem],[data-addfood],[data-addplace],[data-itemedit],[data-dayedit],[data-addexp]');
    if (!b) return;
    e.preventDefault();
    if (b.dataset.addexp) editExpense(t, null, { date: b.dataset.addexp });
    if (b.dataset.additem) editItem(t, b.dataset.additem);
    if (b.dataset.addfood) pickForDay(t, b.dataset.addfood, 'food');
    if (b.dataset.addplace) pickForDay(t, b.dataset.addplace, 'place');
    if (b.dataset.itemedit) { const [dId, iId] = b.dataset.itemedit.split('|'); editItem(t, dId, iId); }
    if (b.dataset.dayedit) {
      const d = t.days.find(x => x.id === b.dataset.dayedit);
      sheet(`<h2>Day title</h2><input id="dt" value="${esc(d.title)}" placeholder="e.g. Shibuya and Harajuku"><div class="row" style="margin-top:14px"><span class="grow"></span><button class="btn primary" id="ds">Save</button></div>`,
        (el, close) => { $('#dt', el).focus(); $('#ds', el).onclick = async () => { d.title = $('#dt', el).value.trim(); await put('trips', t); close(); render(); }; });
    }
  };
  const tday = t.days.find(d => d.date === today);
  if (tday) document.getElementById('d-' + tday.id)?.scrollIntoView();
});

async function editItem(t, dayId, itemId) {
  const d = t.days.find(x => x.id === dayId);
  const it = d.items.find(x => x.id === itemId) || { id: uid(), time: '', title: '', place: '', mapsUrl: '', notes: '' };
  // A chain restaurant on the plan: choose which of its branches you're going to.
  const r = it.restaurantId && await get('restaurants', it.restaurantId), cur = r && spotOf(r, it.branchId).branchId;
  sheet(`<h2>${itemId ? 'Edit plan' : 'Add plan'} · ${fmtDate(d.date)}</h2>
    <div class="row"><div style="width:120px"><label class="f">Time</label><input id="it" type="time" value="${esc(it.time)}"></div>
    <div class="grow"><label class="f">What</label><input id="iw" value="${esc(r ? r.name : it.title)}" placeholder="TeamLab Planets" ${it.restaurantId ? 'disabled' : ''}></div></div>
    ${it.restaurantId ? '' : `<label class="f">Place / address</label><input id="ip" value="${esc(it.place)}">
    <label class="f">Google Maps link (optional)</label><input id="im" value="${esc(it.mapsUrl)}" inputmode="url" placeholder="https://maps.app.goo.gl/…">`}
    ${r && isChain(r) ? `<label class="f">Branch</label><select id="ib">${spotsOf(r).map(s => `<option value="${esc(s.branchId)}" ${s.branchId === cur ? 'selected' : ''}>${esc(branchText(s))}${s.city ? ' · ' + esc(s.city) : ''}</option>`).join('')}</select>` : ''}
    <label class="f">Notes</label><textarea id="in" placeholder="Tickets booked, ref ABC123">${esc(it.notes)}</textarea>
    <label class="f">Move to day</label><select id="iday">${t.days.map((x, i) => `<option value="${x.id}" ${x.id === dayId ? 'selected' : ''}>Day ${i + 1} · ${fmtDate(x.date)}</option>`).join('')}</select>
    <div class="row" style="margin-top:16px">${itemId ? '<button class="btn danger" id="idel">Remove</button>' : ''}<span class="grow"></span><button class="btn primary" id="isave">Save</button></div>`,
    (el, close) => {
      if (!itemId) $('#iw', el).focus();
      $('#isave', el).onclick = async () => {
        it.time = $('#it', el).value;
        if (!it.restaurantId) { it.title = $('#iw', el).value.trim() || 'Plan'; it.place = $('#ip', el).value.trim(); it.mapsUrl = $('#im', el).value.trim(); }
        it.notes = $('#in', el).value.trim();
        if ($('#ib', el)) { if ($('#ib', el).value) it.branchId = $('#ib', el).value; else delete it.branchId; }
        d.items = d.items.filter(x => x.id !== it.id);
        t.days.find(x => x.id === $('#iday', el).value).items.push(it);
        await put('trips', t); close(); render();
      };
      if (itemId) $('#idel', el).onclick = async () => { d.items = d.items.filter(x => x.id !== it.id); await put('trips', t); close(); render(); };
    });
}

// ======================================================================
// SPENDING: a general expense list for each trip. Every expense has a date, amount, currency and type,
// plus an optional note and an optional link to a saved restaurant or place.
// Stored on the trip (t.expenses) so backups and restores include them. Exchange rates are typed in by hand
// (t.currencies = [{ code, rate }] where rate is rupees for 1 unit), so it works offline with no accounts.
// ======================================================================
const HOME_CUR = 'INR';
const EXP_CATS = [['food', '🍜', 'Food & drink'], ['transport', '🚕', 'Transport'], ['stay', '🏨', 'Stay'], ['activity', '🎟️', 'Tickets & activities'], ['shopping', '🛍️', 'Shopping'], ['other', '💸', 'Other']];
const COMMON_CUR = ['JPY', 'THB', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'MYR', 'VND', 'IDR', 'KRW', 'LKR', 'NPR', 'AUD', 'NZD', 'CHF', 'HKD', 'CNY', 'TRY', 'CAD', 'QAR', 'SAR', 'MVR', 'PHP', 'TWD'];
const expCat = k => EXP_CATS.find(c => c[0] === k) || EXP_CATS[EXP_CATS.length - 1];
const tripCurs = t => (t.currencies ||= []);
const tripExps = t => (t.expenses ||= []);
function money(n, cur) {
  n = Math.round(n * 100) / 100;
  if (cur === HOME_CUR && Math.abs(n) >= 100) n = Math.round(n); // converted rupees: whole rupees are enough
  const frac = Number.isInteger(n) || Math.abs(n) >= 1000 ? 0 : 2;
  try { return new Intl.NumberFormat(cur === HOME_CUR ? 'en-IN' : 'en', { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', minimumFractionDigits: frac, maximumFractionDigits: frac }).format(n); }
  catch { return (Math.round(n * 100) / 100).toLocaleString() + ' ' + cur; }
}
const curRate = (t, cur) => cur === HOME_CUR ? 1 : (tripCurs(t).find(c => c.code === cur)?.rate || 0);
const inRupees = (t, e) => { const k = curRate(t, e.currency); return k ? e.amount * k : null; };
const parseAmount = s => { const n = parseFloat(String(s || '').replace(/[,\s]/g, '')); return isFinite(n) ? n : NaN; };
// Totals for a list of expenses: rupees (where a rate is known) and the amount in each currency.
function sumUp(t, list) {
  const byCur = {}, noRate = new Set(); let inr = 0;
  for (const e of list) { byCur[e.currency] = (byCur[e.currency] || 0) + e.amount; const v = inRupees(t, e); if (v === null) noRate.add(e.currency); else inr += v; }
  return { inr, byCur, noRate: [...noRate] };
}
const curLine = s => Object.entries(s.byCur).sort((a, b) => (a[0] === HOME_CUR) - (b[0] === HOME_CUR)).map(([c, n]) => money(n, c)).join(' + ');
// One line for a day or a trip: "₹2,300" or, if no rate is set yet, the amounts in their own currency.
const totalText = (t, list) => { const s = sumUp(t, list); return s.noRate.length ? curLine(s) : money(s.inr, HOME_CUR); };
function defaultExpDate(t) {
  const today = todayISO();
  if (t.start && t.end && today > t.end) return t.start;
  return today;
}

// Add or edit one expense. opts.trips lets you pick the trip (used from a restaurant or place page).
async function editExpense(trip, exp, opts = {}) {
  const trips = opts.trips || [trip];
  let t = trip;
  const e = exp ? { ...exp } : { id: uid(), date: opts.date || defaultExpDate(t), amount: 0, currency: t.lastCur || tripCurs(t)[0]?.code || HOME_CUR, cat: '', note: '', restaurantId: opts.placeId || null, placeName: '', created: Date.now() };
  const saved = await all('restaurants');
  const byId = Object.fromEntries(saved.map(r => [r.id, r]));
  if (!e.cat) e.cat = e.restaurantId && byId[e.restaurantId] ? (kindOf(byId[e.restaurantId]) === 'food' ? 'food' : 'activity') : '';
  const placeOptions = () => {
    const onTrip = new Set(), cities = new Set(tripStops(t).map(s => s.city.toLowerCase()));
    for (const d of t.days || []) for (const it of d.items) if (it.restaurantId) onTrip.add(it.restaurantId);
    const near = saved.filter(r => onTrip.has(r.id) || allCities(r).some(c => cities.has(c.toLowerCase()))), rest = saved.filter(r => !near.includes(r));
    const opt = r => `<option value="${esc(r.id)}" ${r.id === e.restaurantId ? 'selected' : ''}>${chipIcon(r)} ${esc(r.name)}${r.city ? ' · ' + esc(r.city) : ''}</option>`;
    const byName = (a, b) => a.name.localeCompare(b.name);
    return `<option value="">None</option>${e.restaurantId && !byId[e.restaurantId] && e.placeName ? `<option value="" selected>${esc(e.placeName)} (deleted)</option>` : ''}
      ${near.length ? `<optgroup label="On this trip">${near.sort(byName).map(opt).join('')}</optgroup>` : ''}
      ${rest.length ? `<optgroup label="${near.length ? 'Other saved' : 'Saved restaurants and places'}">${rest.sort(byName).map(opt).join('')}</optgroup>` : ''}`;
  };
  const curOptions = () => [...tripCurs(t).map(c => c.code), HOME_CUR].map(c => `<option value="${c}" ${c === e.currency ? 'selected' : ''}>${c === HOME_CUR ? '₹ INR' : esc(c)}</option>`).join('') + '<option value="__new">＋ Other…</option>';
  sheet(`<h2>${exp ? 'Edit expense' : 'Add expense'}</h2>
    ${trips.length > 1 ? `<label class="f">Trip</label><select id="etrip">${trips.map(x => `<option value="${esc(x.id)}" ${x.id === t.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
    <div class="row"><div class="grow"><label class="f">Amount</label><input id="ea" inputmode="decimal" placeholder="0" value="${e.amount || ''}" autocomplete="off"></div>
    <div style="width:118px"><label class="f">Currency</label><select id="ec">${curOptions()}</select></div></div>
    <div id="enew" class="row" hidden style="margin-top:6px"><input id="encode" list="curl" maxlength="3" placeholder="JPY" style="width:90px;text-transform:uppercase"><span class="small muted" style="flex:none">1 =&nbsp;₹</span><input id="enrate" class="grow" inputmode="decimal" placeholder="Rate, e.g. 0.56"></div>
    <datalist id="curl">${COMMON_CUR.map(c => `<option value="${c}">`).join('')}</datalist>
    <div class="small muted" id="einr" style="margin-top:4px;min-height:1.2em"></div>
    <label class="f">Type</label>
    <div class="chips" id="ecat" style="flex-wrap:wrap">${EXP_CATS.map(([k, ic, l]) => `<button type="button" class="chip ${e.cat === k ? 'on' : ''}" data-cat="${k}">${ic} ${l}</button>`).join('')}</div>
    <label class="f">Date</label><input id="ed" type="date" value="${esc(e.date)}">
    <label class="f">What for (optional)</label><input id="en" value="${esc(e.note)}" placeholder="Taxi to the hotel, museum tickets…">
    <label class="f">Linked restaurant or place (optional)</label><select id="ep">${placeOptions()}</select>
    <div class="row" style="margin-top:16px">${exp ? '<button class="btn danger" id="edel">Delete</button>' : ''}<span class="grow"></span><button class="btn primary" id="esave">Save</button></div>`,
    (el, close) => {
      const cur = () => $('#ec', el).value === '__new' ? $('#encode', el).value.trim().toUpperCase() : $('#ec', el).value;
      const hint = () => {
        const a = parseAmount($('#ea', el).value), c = cur();
        const k = $('#ec', el).value === '__new' ? parseAmount($('#enrate', el).value) : curRate(t, c);
        $('#einr', el).textContent = c === HOME_CUR || !(a > 0) ? '' : k > 0 ? `≈ ${money(a * k, HOME_CUR)} at 1 ${c} = ₹${k}` : `No rupee rate for ${c} yet. You can add one under ⚙️ on the spending page.`;
      };
      $('#ea', el).oninput = $('#encode', el).oninput = $('#enrate', el).oninput = hint;
      $('#ec', el).onchange = () => { const isNew = $('#ec', el).value === '__new'; $('#enew', el).hidden = !isNew; if (isNew) $('#encode', el).focus(); hint(); };
      $('#ecat', el).onclick = ev => { const c = ev.target.closest('[data-cat]'); if (!c) return; el.querySelectorAll('#ecat .chip').forEach(x => x.classList.toggle('on', x === c)); };
      $('#ep', el).onchange = () => {
        const r = byId[$('#ep', el).value];
        if (r && !$('#ecat .chip.on', el)) { const k = kindOf(r) === 'food' ? 'food' : 'activity'; el.querySelectorAll('#ecat .chip').forEach(x => x.classList.toggle('on', x.dataset.cat === k)); }
      };
      $('#etrip', el) && ($('#etrip', el).onchange = () => {
        t = trips.find(x => x.id === $('#etrip', el).value);
        if (!tripCurs(t).some(c => c.code === e.currency)) e.currency = t.lastCur || tripCurs(t)[0]?.code || HOME_CUR;
        $('#ec', el).innerHTML = curOptions(); $('#enew', el).hidden = true; $('#ed', el).value = defaultExpDate(t); hint();
      });
      hint();
      if (!exp) $('#ea', el).focus();
      $('#esave', el).onclick = async () => {
        const amount = parseAmount($('#ea', el).value);
        if (!(amount > 0)) { toast('Type the amount first'); $('#ea', el).focus(); return; }
        const c = cur();
        if ($('#ec', el).value === '__new') {
          if (!/^[A-Z]{3}$/.test(c)) { toast('Use the 3-letter currency code, like JPY or THB'); $('#encode', el).focus(); return; }
          const k = parseAmount($('#enrate', el).value);
          if (c !== HOME_CUR && !tripCurs(t).some(x => x.code === c)) tripCurs(t).push({ code: c, rate: k > 0 ? k : 0 });
        }
        const pid = $('#ep', el).value;
        Object.assign(e, {
          amount, currency: c, cat: $('#ecat .chip.on', el)?.dataset.cat || 'other', date: $('#ed', el).value || defaultExpDate(t),
          note: $('#en', el).value.trim(), restaurantId: pid || (byId[e.restaurantId] ? null : e.restaurantId), placeName: pid ? byId[pid].name : (byId[e.restaurantId] ? '' : e.placeName), updated: Date.now(),
        });
        t.lastCur = c;
        // Moving an expense to another trip: take it off the old one.
        if (exp && trip.id !== t.id) { trip.expenses = tripExps(trip).filter(x => x.id !== e.id); await put('trips', trip); }
        const list = tripExps(t), i = list.findIndex(x => x.id === e.id);
        if (i >= 0) list[i] = e; else list.push(e);
        await put('trips', t); close(); toast(exp ? 'Saved' : `Added ${money(amount, c)}`); render();
      };
      if (exp) $('#edel', el).onclick = async () => {
        if (!confirm('Delete this expense?')) return;
        trip.expenses = tripExps(trip).filter(x => x.id !== e.id); await put('trips', trip); close(); render();
      };
    });
}

// Currencies used on a trip, their rupee rates, and an optional budget.
function moneySettings(t) {
  let curs = tripCurs(t).map(c => ({ ...c }));
  if (!curs.length) curs.push({ code: '', rate: '' });
  sheet(`<h2>Currencies and budget</h2>
    <p class="small muted" style="margin-top:0">Rupees (₹) are always available. Add the money they use on this trip and what 1 unit is worth in rupees. Search Google for “1 JPY to INR” to get today’s rate. Changing a rate updates every total.</p>
    <div id="curs"></div><datalist id="curl2">${COMMON_CUR.map(c => `<option value="${c}">`).join('')}</datalist>
    <button class="btn block" id="addcur" style="margin-top:6px">+ Add currency</button>
    <label class="f">Trip budget in rupees (optional)</label><input id="bud" inputmode="decimal" placeholder="e.g. 150000" value="${t.budget || ''}">
    <div class="row" style="margin-top:16px"><span class="grow"></span><button class="btn primary" id="msave">Save</button></div>`,
    (el, close) => {
      const box = $('#curs', el);
      const draw = () => {
        box.innerHTML = curs.map((c, i) => `<div class="stop" data-i="${i}"><input data-k="code" list="curl2" maxlength="3" value="${esc(c.code)}" placeholder="JPY" style="width:84px;text-transform:uppercase">
          <span class="small muted" style="flex:none">1 =&nbsp;₹</span><input data-k="rate" class="grow" inputmode="decimal" value="${esc(c.rate || '')}" placeholder="0.56">
          <button class="btn icon" data-del="${i}" aria-label="Remove currency">✕</button></div>`).join('');
      };
      draw();
      box.addEventListener('input', ev => { const i = +ev.target.closest('.stop').dataset.i; curs[i][ev.target.dataset.k] = ev.target.value; });
      box.addEventListener('click', ev => { const b = ev.target.closest('[data-del]'); if (b) { curs.splice(+b.dataset.del, 1); draw(); } });
      $('#addcur', el).onclick = () => { curs.push({ code: '', rate: '' }); draw(); box.lastElementChild.querySelector('input').focus(); };
      $('#msave', el).onclick = async () => {
        const out = [];
        for (const c of curs) {
          const code = String(c.code || '').trim().toUpperCase();
          if (!code) continue;
          if (!/^[A-Z]{3}$/.test(code)) { toast(`“${code}” isn’t a 3-letter code like JPY`); return; }
          if (code === HOME_CUR || out.some(x => x.code === code)) continue;
          const k = parseAmount(c.rate);
          out.push({ code, rate: k > 0 ? k : 0 });
        }
        const used = new Set(tripExps(t).map(e => e.currency));
        const dropped = tripCurs(t).filter(c => used.has(c.code) && !out.some(x => x.code === c.code));
        // Keep a currency that expenses still use, so their totals don't break.
        for (const c of dropped) out.push(c);
        t.currencies = out;
        const b = parseAmount($('#bud', el).value); t.budget = b > 0 ? b : 0;
        await put('trips', t); close();
        if (dropped.length) toast(`${dropped.map(c => c.code).join(', ')} kept: some expenses use it`);
        render();
      };
    });
}

function expensesCSV(t, byId) {
  const q = v => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  const rows = [['Date', 'Type', 'What for', 'Restaurant or place', 'Amount', 'Currency', 'Rupees']];
  for (const e of [...tripExps(t)].sort((a, b) => a.date.localeCompare(b.date) || a.created - b.created)) {
    const v = inRupees(t, e);
    rows.push([e.date, expCat(e.cat)[2], e.note, byId[e.restaurantId]?.name || e.placeName || '', e.amount, e.currency, v === null ? '' : Math.round(v * 100) / 100]);
  }
  return '﻿' + rows.map(r => r.map(q).join(',')).join('\n');
}

const moneyState = { cat: '' };
route(/^#\/trip\/([^/]+)\/money(?:\?(.*))?$/, async (id, qs) => {
  setTab('trips');
  const t = await get('trips', id);
  if (!t) return (location.hash = '#/trips');
  if (moneyState.trip !== t.id) Object.assign(moneyState, { trip: t.id, cat: '' });
  const byId = Object.fromEntries((await all('restaurants')).map(r => [r.id, r]));
  setHeader('Spending', { back: true, actions: `<button class="btn icon" id="mset" aria-label="Currencies and budget">⚙️</button>` });
  $('#mset').onclick = () => moneySettings(t);
  const exps = tripExps(t), all_ = sumUp(t, exps);
  const dayNo = Object.fromEntries((t.days || []).map((d, i) => [d.date, i + 1]));
  const noCur = !tripCurs(t).length;
  const setupCard = noCur ? `<div class="card"><b>Which money do they use there?</b><p class="small muted" style="margin:4px 0 8px">Add the local currency and its rate in rupees, so every total also shows in ₹.</p><button class="btn primary" id="msetup">Set currency</button></div>` : '';
  if (!exps.length) {
    app.innerHTML = `<p class="muted small" style="margin-top:0">${esc(t.name)}</p>${setupCard}
      <div class="empty"><div class="big">💰</div><p><b>No spending yet</b><br>Tap + to note what you spend: meals, taxis, tickets, hotels, shopping. Linking a restaurant or place is optional.</p></div>`;
  } else {
    const spentDays = new Set(exps.map(e => e.date)).size;
    const cats = EXP_CATS.map(c => ({ c, list: exps.filter(e => expCat(e.cat) === c) })).filter(x => x.list.length).map(x => ({ ...x, s: sumUp(t, x.list) }));
    const maxCat = Math.max(...cats.map(x => x.s.inr), 1);
    const shown = moneyState.cat ? exps.filter(e => expCat(e.cat)[0] === moneyState.cat) : exps;
    const dates = [...new Set(shown.map(e => e.date))].sort().reverse();
    const budget = t.budget > 0 ? t.budget : 0, pct = budget ? Math.min(100, all_.inr / budget * 100) : 0;
    const dayLabel = d => dayNo[d] ? `Day ${dayNo[d]} · ${fmtDate(d)}` : fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + (t.start && d < t.start ? ' · before the trip' : t.end && d > t.end ? ' · after the trip' : '');
    app.innerHTML = `<p class="muted small" style="margin-top:0">${esc(t.name)}</p>
      <div class="card">
        <div class="small muted">Spent so far</div>
        <div class="amt">${all_.noRate.length && !all_.inr ? esc(curLine(all_)) : money(all_.inr, HOME_CUR)}</div>
        ${Object.keys(all_.byCur).length > 1 || !all_.byCur[HOME_CUR] ? `<div class="small muted">${esc(curLine(all_))}</div>` : ''}
        ${budget ? `<div class="bar ${all_.inr > budget ? 'over' : ''}" style="margin-top:10px"><span style="width:${pct}%"></span></div>
          <div class="small" style="margin-top:4px">${all_.inr > budget ? `<b style="color:var(--danger)">${money(all_.inr - budget, HOME_CUR)} over</b> the ${money(budget, HOME_CUR)} budget` : `${money(budget - all_.inr, HOME_CUR)} left of ${money(budget, HOME_CUR)}`}</div>` : ''}
        <div class="small muted" style="margin-top:6px">${exps.length} expense${exps.length === 1 ? '' : 's'} on ${spentDays} day${spentDays === 1 ? '' : 's'}${all_.inr && spentDays > 1 ? ` · about ${money(Math.round(all_.inr / spentDays), HOME_CUR)} a day` : ''}</div>
      </div>
      ${all_.noRate.length ? `<div class="card small">⚠️ No rupee rate for ${esc(all_.noRate.join(', '))}, so ${all_.noRate.length === 1 ? 'it isn’t' : 'they aren’t'} in the ₹ totals. <a class="link" href="#" id="mrate">Add the rate</a></div>` : ''}
      ${setupCard}
      <h2>By type</h2>
      <div class="card" id="mcats">${cats.map(({ c: [k, ic, l], s }) => `<button class="catrow ${moneyState.cat === k ? 'on' : ''}" data-cat="${k}">
        <span>${ic}</span><span class="grow"><span class="row"><span class="grow">${l}</span><b>${s.noRate.length && !s.inr ? esc(curLine(s)) : money(s.inr, HOME_CUR)}</b></span>
        <span class="bar"><span style="width:${s.inr / maxCat * 100}%"></span></span></span></button>`).join('')}
        ${moneyState.cat ? `<p class="small" style="margin:8px 0 0">Showing only ${expCat(moneyState.cat)[2].toLowerCase()} · <a class="link" href="#" id="mall">Show all</a></p>` : '<p class="small muted" style="margin:8px 0 0">Tap a type to see only those.</p>'}</div>
      <h2>By day</h2>
      <div id="mdays">${dates.map(d => {
        const list = shown.filter(e => e.date === d).sort((a, b) => b.created - a.created);
        return `<div class="stophead" id="m-${d}"><span style="font-size:16px">${esc(dayLabel(d))}</span><span class="small">${esc(totalText(t, list))}</span></div>
        <div class="card" style="padding:4px 14px"><ul class="list">${list.map(e => {
          const [, ic, l] = expCat(e.cat), r = byId[e.restaurantId], v = inRupees(t, e);
          const pname = r ? r.name : e.placeName;
          return `<li data-exp="${esc(e.id)}" style="cursor:pointer;align-items:center"><span style="font-size:22px">${ic}</span>
            <div class="grow"><b>${esc(e.note || pname || l)}</b><div class="small muted">${esc(l)}${pname && e.note ? ' · 📍 ' + esc(pname) : ''}</div></div>
            <div style="text-align:right;flex:none"><b>${money(e.amount, e.currency)}</b>${e.currency !== HOME_CUR && v !== null ? `<div class="small muted">≈ ${money(Math.round(v), HOME_CUR)}</div>` : ''}</div></li>`;
        }).join('')}</ul></div>`;
      }).join('')}</div>
      <p style="margin-top:18px"><button class="btn block" id="mcsv">⬇️ Save as spreadsheet (CSV)</button></p>`;
    $('#mcats').onclick = ev => { const b = ev.target.closest('[data-cat]'); if (!b) return; moneyState.cat = moneyState.cat === b.dataset.cat ? '' : b.dataset.cat; render(); };
    $('#mall') && ($('#mall').onclick = ev => { ev.preventDefault(); moneyState.cat = ''; render(); });
    $('#mrate') && ($('#mrate').onclick = ev => { ev.preventDefault(); moneySettings(t); });
    $('#mdays').onclick = ev => { const li = ev.target.closest('[data-exp]'); if (li) editExpense(t, exps.find(e => e.id === li.dataset.exp)); };
    $('#mcsv').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([expensesCSV(t, byId)], { type: 'text/csv' }));
      a.download = `${t.name.replace(/[^\w\- ]+/g, '').trim() || 'trip'} spending.csv`; a.click();
    };
    const jump = new URLSearchParams(qs || '').get('d');
    if (jump) document.getElementById('m-' + jump)?.scrollIntoView();
  }
  $('#msetup') && ($('#msetup').onclick = () => moneySettings(t));
  fab(() => editExpense(t, null, { date: new URLSearchParams(qs || '').get('d') || undefined }));
});

// ======================================================================
// RESTAURANTS AND PLACES
// Both live in the same store; places have kind: 'place'. Older records have no kind and are restaurants.
// ======================================================================
// Meal types: a restaurant can have more than one (e.g. a café for breakfast and dessert).
const MEALS = [['breakfast', '🍳', 'Breakfast'], ['main', '🍽️', 'Lunch / dinner'], ['dessert', '🍰', 'Dessert']];
const CATS = [['sight', '🏛️', 'Sight / landmark'], ['shop', '🛍️', 'Shop / market'], ['building', '🏙️', 'Building'], ['museum', '🖼️', 'Museum / gallery'], ['nature', '🌳', 'Park / nature'], ['activity', '🎟️', 'Activity'], ['other', '📌', 'Other']];
const KINDS = {
  food: {
    tab: 'food', list: '#/food', newHash: '#/r-new', title: 'Restaurants', one: 'restaurant', icon: '🍽️',
    chips: MEALS, field: 'meals', chipsLabel: 'Meal', anyChip: 'Any meal',
    namePh: 'Ichiran Shibuya', addrPh: 'Near Shibuya station, B1 floor', notesPh: 'Opening hours, queue tips, cash only…', tagsPh: 'late night, vegetarian, needs booking',
    frontBtn: '📷 Front of restaurant', frontPrompt: '📷 Add photos of the front, so you can spot it on the street', addFront: '＋ Add front photos',
    galleryTitle: 'Food photos', galleryBtn: '🖼️ Food photos', galleryTip: 'Tip: screenshot dishes from Google Maps reviews or Instagram, then add them here.',
    listA: 'Must try', listAForm: 'Must-try dishes (what people recommend)', listAEmpty: 'Nothing yet. Tap ✏️ to add what people recommend.', itemPh: 'Add a dish',
    listB: 'My order', listBForm: 'What I want to order', listBEmpty: 'Nothing yet. Tap ✏️ to plan your order.', listBTip: 'Tick dishes off as you order them.',
    searchPh: 'Search name, dish, city, tag, notes…', emptyTitle: 'No restaurants yet',
  },
  place: {
    tab: 'places', list: '#/places', newHash: '#/p-new', title: 'Places', one: 'place', icon: '📍',
    chips: CATS, field: 'cats', chipsLabel: 'Type of place', anyChip: 'Any type',
    namePh: 'Wat Arun', addrPh: 'Near Tha Tien pier', notesPh: 'Opening hours, tickets, dress code, best time to go…', tagsPh: 'sunset, free entry, rainy day',
    frontBtn: '📷 Main photo', frontPrompt: '📷 Add photos so you can recognise it when you get there', addFront: '＋ Add main photos',
    galleryTitle: 'Photos', galleryBtn: '🖼️ More photos', galleryTip: 'Tip: save screenshots from Google Maps or Instagram, then add them here.',
    listA: 'Highlights', listAForm: "Highlights (what not to miss)", listAEmpty: 'Nothing yet. Tap ✏️ to add what not to miss.', itemPh: 'Add something',
    listB: 'My to-do list', listBForm: 'Things I want to do or buy here', listBEmpty: 'Nothing yet. Tap ✏️ to add things to do or buy.', listBTip: 'Tick things off as you go.',
    searchPh: 'Search name, highlight, city, tag, notes…', emptyTitle: 'No places yet',
  },
};
const kindOf = r => (r && r.kind === 'place' ? 'place' : 'food');
const chipTags = r => { const K = KINDS[kindOf(r)]; return K.chips.filter(([k]) => (r[K.field] || []).includes(k)).map(([, ic, l]) => `<span class="tag">${ic} ${l}</span>`).join(''); };
const chipNames = r => { const K = KINDS[kindOf(r)]; return K.chips.filter(([k]) => (r[K.field] || []).includes(k)).map(m => m[2]); };
const chipIcon = r => { const K = KINDS[kindOf(r)]; return (K.chips.find(([k]) => (r[K.field] || []).includes(k)) || [, K.icon])[1]; };
const ofKind = (list, kind) => list.filter(r => kindOf(r) === kind);

async function pickForDay(t, dayId, kind) {
  const K = KINDS[kind];
  const city = stopByDay(t)[dayId]?.city || '';
  const same = r => city && inCity(r, city) ? 0 : 1;
  const list = ofKind(await all('restaurants'), kind).sort((a, b) => same(a) - same(b) || a.name.localeCompare(b.name));
  sheet(`<h2>Add a ${K.one} to this day</h2>
    <div class="searchbar"><span>🔎</span><input id="ps" placeholder="Search your ${K.title.toLowerCase()}"></div>
    <div id="pl"></div>
    <button class="btn block" id="pnew" style="margin-top:10px">+ New ${K.one}</button>`,
    (el, close) => {
      const draw = () => {
        const q = $('#ps', el).value.toLowerCase();
        const f = list.filter(r => !q || [r.name, r.city, r.cuisine, ...chipNames(r)].join(' ').toLowerCase().includes(q));
        $('#pl', el).innerHTML = f.length ? `<ul class="list">${f.map(r => `<li data-id="${r.id}" style="cursor:pointer"><div class="grow"><b>${chipIcon(r)} ${esc(r.name)}</b><div class="small muted">${esc([r.cuisine, ...chipNames(r).slice(0, 1), r.city].filter(Boolean).join(' · '))}</div></div></li>`).join('')}</ul>` : '<p class="muted small">No matches.</p>';
      };
      draw(); $('#ps', el).oninput = draw;
      const add = async (id, branchId) => {
        t.days.find(x => x.id === dayId).items.push({ id: uid(), time: '', title: '', restaurantId: id, ...(branchId ? { branchId } : {}), notes: '' });
        await put('trips', t); close(); render();
      };
      $('#pl', el).onclick = async e => {
        const b = e.target.closest('li[data-branch]');
        if (b) return add(b.dataset.rid, b.dataset.branch === 'main' ? '' : b.dataset.branch);
        const li = e.target.closest('li[data-id]'); if (!li) return;
        const r = list.find(x => x.id === li.dataset.id);
        if (!isChain(r)) return add(r.id);
        // A chain: ask which branch, with the ones in this day's city first.
        const here = x => !!city && (x.city || '').toLowerCase() === city.toLowerCase();
        const ss = spotsOf(r).sort((a, b) => here(b) - here(a));
        $('#ps', el).closest('.searchbar').hidden = true; $('#pnew', el).hidden = true;
        $('#pl', el).innerHTML = `<p class="small" style="margin:0 0 6px">Which branch of <b>${esc(r.name)}</b>?</p><ul class="list">${ss.map(x => `<li data-rid="${esc(r.id)}" data-branch="${esc(x.branchId || 'main')}" style="cursor:pointer"><div class="grow"><b>📍 ${esc(branchText(x))}</b>
          <div class="small muted">${esc([x.branchName && x.address, x.city].filter(Boolean).join(' · '))}${hasLoc(x) ? '' : ' · no location yet'}</div></div></li>`).join('')}</ul>`;
      };
      $('#pnew', el).onclick = () => { close(); location.hash = `${K.newHash}?trip=${t.id}&day=${dayId}&city=${encodeURIComponent(city)}`; };
    });
}

// Cities for the dropdown: each trip's destinations first, then any other city already used.
async function cityOptions(extra) {
  const seen = new Map(), groups = [];
  const add = (list, label) => {
    const fresh = [];
    for (const c of list) { const k = (c || '').trim().toLowerCase(); if (k && !seen.has(k)) { seen.set(k, c.trim()); fresh.push(c.trim()); } }
    if (fresh.length) groups.push([label, fresh]);
  };
  const trips = (await all('trips')).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  for (const t of trips) add(tripStops(t).map(s => s.city), t.name);
  add([...(await all('restaurants')).flatMap(allCities), extra].sort(), 'Other cities');
  return { groups, canonical: c => seen.get((c || '').trim().toLowerCase()) || (c || '').trim() };
}

const listStates = {};
for (const kind of ['food', 'place']) {
  const st = { q: '', city: '', cuisine: '', show: 'all', sort: 'recent', trip: '', chip: '' };
  try { Object.assign(st, JSON.parse(localStorage.getItem(kind + 'State') || '{}')); st.q = ''; if (st.meal && !st.chip) st.chip = st.meal; } catch {}
  listStates[kind] = st;
}
const saveState = kind => { try { localStorage.setItem(kind + 'State', JSON.stringify(listStates[kind])); } catch {} };

route(/^#\/food$/, () => listView('food'));
route(/^#\/places$/, () => listView('place'));

async function listView(kind) {
  const K = KINDS[kind], st = listStates[kind];
  setTab(K.tab); setHeader(K.title);
  const [everything, trips] = await Promise.all([all('restaurants'), all('trips')]);
  const list = ofKind(everything, kind);
  const tripOf = {};
  for (const t of trips) for (const d of t.days || []) for (const it of d.items) if (it.restaurantId) (tripOf[it.restaurantId] ||= new Set()).add(t.id);
  // Something belongs to a trip if it's on one of its days OR it's in one of the trip's cities.
  const tripCities = Object.fromEntries(trips.map(t => [t.id, new Set(tripStops(t).map(s => s.city.toLowerCase()))]));
  if (st.trip && !tripCities[st.trip]) st.trip = ''; // trip was deleted
  const cities = [...new Map(list.flatMap(allCities).map(c => [c.toLowerCase(), c])).values()].sort();
  const cuisines = [...new Set(list.map(r => r.cuisine).filter(Boolean))].sort();

  app.innerHTML = `
    <div class="searchbar"><span>🔎</span><input id="q" type="search" placeholder="${esc(K.searchPh)}" value="${esc(st.q)}"></div>
    <div class="chips" id="cities" style="margin-top:8px">
      <button class="chip ${!st.city ? 'on' : ''}" data-city="">All cities</button>
      ${cities.map(c => `<button class="chip ${st.city === c ? 'on' : ''}" data-city="${esc(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div class="chips" id="chipf" style="flex-wrap:wrap">
      <button class="chip ${!st.chip ? 'on' : ''}" data-chip="">${K.anyChip}</button>
      ${K.chips.map(([k, ic, l]) => `<button class="chip ${st.chip === k ? 'on' : ''}" data-chip="${k}">${ic} ${l}</button>`).join('')}
    </div>
    <div class="row" style="margin-top:6px">
      ${kind === 'food' ? `<select id="cui" class="grow"><option value="">Any cuisine</option>${cuisines.map(c => `<option ${st.cuisine === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
      <select id="show" class="grow">
        <option value="all">All</option><option value="todo">Not visited</option><option value="visited">Visited</option><option value="fav">4★ and up</option>
      </select>
    </div>
    <div class="row" style="margin-top:6px">
      <select id="trip" class="grow"><option value="">Any trip</option>${trips.map(t => `<option value="${t.id}" ${st.trip === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <select id="sort" class="grow">
        <option value="recent">Newest first</option><option value="name">Name A–Z</option><option value="rating">Highest rated</option><option value="city">City</option><option value="near">Nearest to me</option>
      </select>
    </div>
    <div id="results"></div>`;
  $('#show').value = st.show; $('#sort').value = st.sort;
  if (kind !== 'food') st.cuisine = '';

  let here = null;
  const clear = () => { Object.assign(st, { q: '', city: '', cuisine: '', chip: '', trip: '', show: 'all' }); saveState(kind); render(); };
  const draw = () => {
    saveState(kind);
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    let f = list.filter(r => {
      if (st.city && !inCity(r, st.city)) return false;
      if (st.cuisine && r.cuisine !== st.cuisine) return false;
      if (st.chip && !(r[K.field] || []).includes(st.chip)) return false;
      if (st.show === 'todo' && r.visited) return false;
      if (st.show === 'visited' && !r.visited) return false;
      if (st.show === 'fav' && (r.rating || 0) < 4) return false;
      if (st.trip && !(tripOf[r.id]?.has(st.trip)) && !allCities(r).some(c => tripCities[st.trip].has(c.toLowerCase()))) return false;
      if (words.length) {
        const hay = [r.name, ...spotsOf(r).flatMap(x => [x.city, x.address, x.branchName]), r.cuisine, r.notes, ...(r.mustTry || []), ...(r.toOrder || []).map(x => x.text), ...(r.tags || []), ...chipNames(r)].join(' ').toLowerCase();
        return words.every(w => hay.includes(w));
      }
      return true;
    });
    const by = {
      recent: (a, b) => (b.created || 0) - (a.created || 0),
      name: (a, b) => a.name.localeCompare(b.name),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || a.name.localeCompare(b.name),
      city: (a, b) => (a.city || '~').localeCompare(b.city || '~') || a.name.localeCompare(b.name),
      near: (a, b) => (near(a)?.km ?? 1e9) - (near(b)?.km ?? 1e9) || a.name.localeCompare(b.name),
    }[st.sort];
    // Chains count by their closest branch.
    const nearMemo = new Map(), near = r => { if (!here) return null; if (!nearMemo.has(r)) nearMemo.set(r, nearestSpot(r, here)); return nearMemo.get(r); };
    f.sort(by);
    const box = $('#results');
    if (!list.length) {
      box.innerHTML = `<div class="empty"><div class="big">${K.icon}</div><p><b>${K.emptyTitle}</b><br>Tap + to add one, or share a place from Google Maps to Wayfare.</p></div>`;
      return;
    }
    const filtered = st.q || st.city || st.cuisine || st.chip || st.trip || st.show !== 'all';
    if (!f.length) {
      box.innerHTML = `<div class="empty"><div class="big">🔍</div><p><b>No ${K.title.toLowerCase()} match these filters</b><br>You have ${list.length} saved.</p><button class="btn primary" id="clearf">Clear filters</button></div>`;
      $('#clearf').onclick = clear;
      return;
    }
    box.innerHTML = `<p class="small muted row"><span class="grow">${f.length} of ${list.length}</span>${filtered ? '<a class="link" href="#" id="clearf">Clear filters</a>' : ''}</p>` + f.map(r => `
      <a class="card rcard" href="#/r/${r.id}">
        ${r.frontPhotoId ? `<img class="thumb" data-pid="${r.frontPhotoId}" alt="">` : r.foodPhotoIds?.[0] ? `<img class="thumb" data-pid="${r.foodPhotoIds[0]}" alt="">` : `<div class="thumb ph">${chipIcon(r)}</div>`}
        <div class="grow"><h3>${esc(r.name)} ${r.visited ? '✅' : ''}</h3>
          <div class="small muted">${esc([r.cuisine, ...(isChain(r) ? [allCities(r).join(', ')] : [r.city])].filter(Boolean).join(' · '))} ${priceText(r)} ${stars(r.rating)}</div>
          ${isChain(r) ? `<div class="small">🔗 ${spotsOf(r).length} branches</div>` : ''}
          ${st.sort === 'near' && near(r) ? `<div class="small">📍 ${fmtDist(near(r).km)}${isChain(r) ? ` · ${esc(branchText(near(r).s))}` : ''}</div>` : ''}
          ${r.mustTry?.length ? `<div class="small">⭐ ${esc(r.mustTry.slice(0, 3).join(', '))}${r.mustTry.length > 3 ? '…' : ''}</div>` : ''}
          ${chipTags(r)}${(r.tags || []).map(x => `<span class="tag">${esc(x)}</span>`).join('')}
        </div></a>`).join('');
    $('#clearf') && ($('#clearf').onclick = e => { e.preventDefault(); clear(); });
    hydrateImgs(box);
  };
  draw();
  $('#q').oninput = e => { st.q = e.target.value; draw(); };
  $('#cities').onclick = e => { const c = e.target.closest('[data-city]'); if (!c) return; st.city = c.dataset.city; document.querySelectorAll('#cities .chip').forEach(x => x.classList.toggle('on', x === c)); draw(); };
  $('#chipf').onclick = e => { const c = e.target.closest('[data-chip]'); if (!c) return; st.chip = c.dataset.chip; document.querySelectorAll('#chipf .chip').forEach(x => x.classList.toggle('on', x === c)); draw(); };
  $('#cui') && ($('#cui').onchange = e => { st.cuisine = e.target.value; draw(); });
  $('#show').onchange = e => { st.show = e.target.value; draw(); };
  $('#sort').onchange = async e => {
    st.sort = e.target.value;
    if (st.sort === 'near' && !here) { try { toast('Finding you…'); here = await myPosition(); } catch (err) { toast(err.message); } }
    draw();
  };
  if (st.sort === 'near' && !here) myPosition().then(p => { here = p; draw(); }).catch(() => {});
  $('#trip').onchange = e => { st.trip = e.target.value; draw(); };
  fab(() => (location.hash = K.newHash));
}

// Detail page (restaurant or place)
route(/^#\/r\/([^/]+)$/, async id => {
  const r = await get('restaurants', id);
  if (!r) return (location.hash = '#/food');
  const K = KINDS[kindOf(r)];
  setTab(K.tab);
  setHeader(r.name, { back: true, actions: `<a class="btn icon" href="#/r-edit/${r.id}" aria-label="Edit">✏️</a>` });
  const maps = mapsHref(r);
  const spots = spotsOf(r), chain = spots.length > 1;
  const trips = await all('trips');
  const onDays = [];
  const fr = fronts(r);
  for (const t of trips) (t.days || []).forEach((d, i) => { if (d.items.some(it => it.restaurantId === r.id)) onDays.push({ t, d, i }); });
  const spentHere = trips.flatMap(t => tripExps(t).filter(e => e.restaurantId === r.id).map(e => ({ t, e }))).sort((a, b) => b.e.date.localeCompare(a.e.date));

  app.innerHTML = `
    ${fr.length ? sliderHTML(fr, { id: 'hero', cls: 'front' }) : `<button class="btn block" id="addfront" style="padding:28px">${K.frontPrompt}</button>`}
    ${fr.length ? `<div class="row small" style="margin-top:6px;gap:6px"><button class="btn" id="morefront">${K.addFront}</button><span class="grow"></span>
      ${fr.length > 1 ? '<button class="btn" id="coverfront" hidden>★ Make cover</button>' : ''}<button class="btn" id="delfront" aria-label="Remove this photo">🗑️</button></div>` : ''}
    <div style="margin-top:12px">
      <div class="small muted">${esc([r.cuisine, r.city].filter(Boolean).join(' · '))} ${priceText(r)}</div>
      ${r.address && !chain ? `<div class="small">${esc(r.address)}</div>` : ''}
      <div style="margin-top:4px">${chain ? `<span class="tag">🔗 ${spots.length} branches</span>` : ''}${chipTags(r)}${(r.tags || []).map(x => `<span class="tag">${esc(x)}</span>`).join('')}</div>
    </div>
    ${chain ? '' : `<div class="row" style="margin-top:12px">
      ${navHref(r) ? `<a class="btn primary grow" href="${esc(navHref(r))}" target="_blank" rel="noopener">🧭 Navigate</a>` : ''}
      ${maps ? `<a class="btn grow" href="${esc(maps)}" target="_blank" rel="noopener">📍 Maps</a>` : ''}
    </div>`}
    <div class="row" style="margin-top:8px">
      ${spots.some(hasLoc) ? `<a class="btn grow" href="#/map?focus=${esc(r.id)}">🗺️ ${chain ? 'All branches on map' : 'View on map'}</a>` : ''}
      <button class="btn grow" id="visit">${r.visited ? '✅ Visited' : 'Mark visited'}</button>
    </div>
    ${kindOf(r) !== 'food' ? '' : chain ? `<h2 class="row" style="align-items:center"><span class="grow">Branches</span><button class="btn" id="bnear" style="font-size:14px;font-weight:normal">📍 Nearest to me</button></h2>
      <div class="card" id="branches"></div>`
      : `<p class="small" style="margin:10px 0 0"><a class="link" href="#" id="addbranch">🔗 Part of a chain? Add another branch</a></p>`}
    ${r.visited || r.rating ? `<div class="card"><div class="small muted">Your rating</div><div class="starpick" id="sp">${[1, 2, 3, 4, 5].map(n => `<button data-n="${n}" class="${n <= (r.rating || 0) ? 'on' : ''}">★</button>`).join('')}</div></div>` : ''}

    <h2>${K.listA}</h2>
    <div class="card">${r.mustTry?.length ? `<ul class="list">${r.mustTry.map(x => `<li>⭐ <span class="grow">${esc(x)}</span></li>`).join('')}</ul>` : `<span class="muted small">${K.listAEmpty}</span>`}</div>

    <h2>${K.listB}</h2>
    <div class="card">${r.toOrder?.length ? `<ul class="list" id="ord">${r.toOrder.map((x, i) => `<li><input type="checkbox" data-i="${i}" ${x.done ? 'checked' : ''}><span class="grow ${x.done ? 'done' : ''}">${esc(x.text)}</span></li>`).join('')}</ul><p class="small muted" style="margin:8px 0 0">${K.listBTip}</p>` : `<span class="muted small">${K.listBEmpty}</span>`}</div>

    <h2>${K.galleryTitle}</h2>
    <div class="gallery" id="gal">${(r.foodPhotoIds || []).map(p => `<div class="g"><img data-pid="${p}" alt="" data-view="${p}"></div>`).join('')}</div>
    <div class="row" style="margin-top:8px"><button class="btn grow" id="addfood">🖼️ Add from gallery</button><button class="btn grow" id="snapfood">📷 Camera</button></div>
    <p class="small muted">${K.galleryTip}</p>

    ${r.notes ? `<h2>Notes</h2><div class="card" style="white-space:pre-wrap">${esc(r.notes)}</div>` : ''}
    <h2>Nearby</h2>
    <div class="card" id="nearby"></div>
    ${onDays.length ? `<h2>In your itinerary</h2><div class="card">${onDays.map(({ t, d, i }) => `<div><a class="link" href="#/trip/${t.id}">${esc(t.name)}: Day ${i + 1}, ${fmtDate(d.date)}</a></div>`).join('')}</div>` : ''}
    ${trips.length ? `<h2>Spending here</h2><div class="card">${spentHere.length ? `<ul class="list">${spentHere.map(({ t, e }) => `<li><span>${expCat(e.cat)[1]}</span><a class="link grow" href="#/trip/${esc(t.id)}/money?d=${e.date}">${esc(e.note || expCat(e.cat)[2])}<div class="small muted">${fmtDate(e.date)} · ${esc(t.name)}</div></a><b>${money(e.amount, e.currency)}</b></li>`).join('')}</ul>` : '<span class="muted small">Nothing noted here yet.</span>'}
      <button class="btn block" id="addexp" style="margin-top:8px">💰 Add expense here</button></div>` : ''}
  `;
  hydrateImgs();

  const save = async () => { r.updated = Date.now(); await put('restaurants', r); };
  // Branches: each one with its own Navigate, map and edit buttons. "Nearest to me" sorts them by distance.
  let me = null;
  const drawBranches = () => {
    const box = $('#branches'); if (!box) return;
    const rows = spots.map(s => ({ s, km: me && hasLoc(s) ? distKm(me, s) : null }));
    if (me) rows.sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));
    box.innerHTML = `<ul class="list">${rows.map(({ s, km }, i) => {
      const own = s.branchId ? branchesOf(r).find(b => b.id === s.branchId).frontPhotoIds || [] : fr;
      return `<li style="align-items:center">
        ${own.length ? `<img class="thumb" style="width:52px;height:52px;cursor:pointer" data-pid="${esc(own[0])}" data-bview="${esc(s.branchId)}" alt="">` : `<div class="thumb ph" style="width:52px;height:52px;font-size:22px">📍</div>`}
        <div class="grow" style="min-width:0"><b>${esc(branchText(s))}</b>${!s.branchId ? ' <span class="tag">Main</span>' : ''}${me && i === 0 && km !== null ? ' <span class="tag">Nearest</span>' : ''}
          <div class="small muted">${esc([s.branchName && s.address, s.city].filter(Boolean).join(' · '))}</div>
          <div class="small">${km !== null ? '📍 ' + fmtDist(km) : hasLoc(s) ? '' : '<span class="muted">No location yet</span>'}</div></div>
        <div class="row" style="gap:4px;flex:none">
          ${navHref(s) ? `<a class="btn icon" href="${esc(navHref(s))}" target="_blank" rel="noopener" aria-label="Navigate to ${esc(branchText(s))}">🧭</a>` : ''}
          ${hasLoc(s) ? `<a class="btn icon" href="#/map?focus=${esc(r.id)}${s.branchId ? '&b=' + esc(s.branchId) : '&b=main'}" aria-label="View on map">🗺️</a>` : ''}
          <button class="btn icon" data-bedit="${esc(s.branchId)}" aria-label="Edit branch">✏️</button></div></li>`;
    }).join('')}</ul>
      <button class="btn block" id="addbranch2" style="margin-top:8px">＋ Add another branch</button>`;
    hydrateImgs(box);
  };
  drawBranches();
  $('#branches') && ($('#branches').onclick = e => {
    const v = e.target.closest('[data-bview]');
    if (v) { const b = branchesOf(r).find(x => x.id === v.dataset.bview); viewer(b ? b.frontPhotoIds : fr, 0, `${r.name} · ${branchText(spotOf(r, v.dataset.bview))}`); return; }
    const ed = e.target.closest('[data-bedit]');
    if (ed) editBranch(r, ed.dataset.bedit, render);
    if (e.target.closest('#addbranch2')) editBranch(r, null, render);
  });
  $('#addbranch') && ($('#addbranch').onclick = e => { e.preventDefault(); editBranch(r, null, render); });
  $('#bnear') && ($('#bnear').onclick = async () => {
    try { toast('Finding you…'); me = await myPosition(); drawBranches(); } catch (err) { toast(err.message); }
  });
  // Front photos: add several, swipe through them, make one the cover (shown in lists and on the map), or remove one.
  const addFront = async () => { const f = await pickFiles(true); if (!f.length) return; toast('Saving photos…'); setFronts(r, [...fr, ...(await savePhotos(f, 'Front'))]); await save(); render(); };
  $('#addfront') && ($('#addfront').onclick = addFront);
  $('#morefront') && ($('#morefront').onclick = addFront);
  if (fr.length) {
    const sl = wireSlider($('#hero'), i => { $('#coverfront') && ($('#coverfront').hidden = i === 0); });
    $('#hero .track').onclick = e => { const im = e.target.closest('img[data-i]'); if (im) viewer(fr, +im.dataset.i, r.name); };
    $('#coverfront') && ($('#coverfront').onclick = async () => { const i = sl.index(); setFronts(r, [fr[i], ...fr.filter((_, k) => k !== i)]); await save(); toast('Cover photo changed'); render(); });
    $('#delfront').onclick = async () => {
      const i = sl.index();
      if (!confirm('Remove this photo?')) return;
      await del('photos', fr[i]); setFronts(r, fr.filter((_, k) => k !== i)); await save(); render();
    };
  }
  $('#visit').onclick = async () => { r.visited = !r.visited; await save(); render(); };
  // Add expense: pick the trip happening today, else the latest trip that goes to this city, else the newest trip.
  $('#addexp') && ($('#addexp').onclick = () => {
    const today = todayISO(), byStart = [...trips].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
    const t = byStart.find(x => x.start <= today && today <= x.end) || byStart.find(x => tripStops(x).some(s => inCity(r, s.city))) || byStart[0];
    editExpense(t, null, { placeId: r.id, trips: byStart });
  });
  $('#sp') && ($('#sp').onclick = async e => { const b = e.target.closest('[data-n]'); if (!b) return; const n = +b.dataset.n; r.rating = r.rating === n ? 0 : n; await save(); render(); });
  $('#ord') && ($('#ord').onchange = async e => { const i = +e.target.dataset.i; r.toOrder[i].done = e.target.checked; await save(); e.target.nextElementSibling.classList.toggle('done', e.target.checked); });
  const addFood = async cam => { const f = await pickFiles(!cam, cam); if (!f.length) return; toast('Saving photos…'); r.foodPhotoIds = [...(r.foodPhotoIds || []), ...(await savePhotos(f))]; await save(); render(); };
  $('#addfood').onclick = () => addFood(false);
  $('#snapfood').onclick = () => addFood(true);
  $('#gal').onclick = e => { const v = e.target.closest('[data-view]'); if (v) viewer(r.foodPhotoIds, r.foodPhotoIds.indexOf(v.dataset.view)); };

  // Nearby: closest restaurants (and places) to this one, by straight-line distance,
  // with filters for type (meal / kind of place), cuisine and how far away.
  const everything = (await all('restaurants')).filter(x => x.id !== r.id);
  let nearKind = kindOf(r) === 'place' ? 'food' : 'place';
  const NEAR_DIST = [[0, 'Any distance'], [0.5, '500 m'], [1, '1 km'], [2, '2 km'], [5, '5 km']];
  const nf = { food: { chip: '', cuisine: '' }, place: { chip: '', cuisine: '' }, maxKm: 0 };
  try { const sv = JSON.parse(localStorage.getItem('nearFilters') || '{}'); Object.assign(nf.food, sv.food); Object.assign(nf.place, sv.place); nf.maxKm = +sv.maxKm || 0; } catch {}
  const saveNf = () => { try { localStorage.setItem('nearFilters', JSON.stringify(nf)); } catch {} };
  let showAll = false;
  // For a chain, "nearby" is measured from one branch at a time (picked with chips). For other chains in the
  // list, their closest branch counts.
  const located = spots.filter(hasLoc);
  let from = located[0];
  const drawNearby = () => {
    const box = $('#nearby');
    if (!from) { box.innerHTML = '<div id="locblk"></div>'; locationBlock($('#locblk'), r, () => [r.name, r.city].filter(Boolean).join(', '), async () => { await save(); render(); }); return; }
    const K = KINDS[nearKind], f = nf[nearKind];
    const cands = ofKind(everything, nearKind);
    const withLoc = cands.map(x => ({ x, n: nearestSpot(x, from) })).filter(({ n }) => n).map(({ x, n }) => ({ x, km: n.km, s: n.s })).sort((a, b) => a.km - b.km);
    // Only offer types and cuisines that some nearby spot actually has (plus whatever is already picked).
    const types = K.chips.filter(([k]) => k === f.chip || withLoc.some(({ x }) => (x[K.field] || []).includes(k)));
    const cuisines = nearKind === 'food' ? [...new Set(withLoc.map(({ x }) => x.cuisine).filter(Boolean).concat(f.cuisine ? [f.cuisine] : []))].sort() : [];
    if (nearKind !== 'food') f.cuisine = '';
    const matches = withLoc.filter(({ x, km }) => (!f.chip || (x[K.field] || []).includes(f.chip)) && (!f.cuisine || x.cuisine === f.cuisine) && (!nf.maxKm || km <= nf.maxKm));
    const filtering = !!(f.chip || f.cuisine || nf.maxKm);
    const shown = showAll ? matches : matches.slice(0, 8), missing = cands.length - withLoc.length;
    const chipRow = (id, attr, items, cur) => `<div class="chips" id="${id}">${items.map(([v, l]) => `<button class="chip ${String(cur) === String(v) ? 'on' : ''}" data-${attr}="${esc(String(v))}">${l}</button>`).join('')}</div>`;
    box.innerHTML = `${located.length > 1 ? `<div class="small muted">From the branch at</div>
      <div class="chips" id="nfrom">${located.map(s => `<button class="chip ${s === from ? 'on' : ''}" data-nfrom="${esc(s.branchId)}">📍 ${esc(branchText(s))}</button>`).join('')}</div>` : ''}
      <div class="chips" id="nk">
        <button class="chip ${nearKind === 'food' ? 'on' : ''}" data-nk="food">🍽️ Restaurants</button><button class="chip ${nearKind === 'place' ? 'on' : ''}" data-nk="place">📍 Places</button></div>
      ${withLoc.length ? `${types.length ? chipRow('ntype', 'nt', [['', K.anyChip], ...types.map(([k, ic, l]) => [k, `${ic} ${l}`])], f.chip) : ''}
      ${cuisines.length ? chipRow('ncui', 'nc', [['', 'Any cuisine'], ...cuisines.map(c => [c, esc(c)])], f.cuisine) : ''}
      ${chipRow('ndist', 'nd', NEAR_DIST.map(([v, l]) => [v, v ? `📏 Within ${l}` : `📏 ${l}`]), nf.maxKm)}
      <div class="small muted" style="margin:4px 0 2px">${filtering ? `${matches.length} of ${withLoc.length} match · <a class="link" href="#" id="nclear">Clear filters</a>` : `Closest first`}</div>` : ''}
      ${shown.length ? `<ul class="list">${shown.map(({ x, km, s }) => `<li style="align-items:center"><a class="rcard grow" href="#/r/${x.id}" style="align-items:center">
          ${s.frontPhotoId ? `<img class="thumb" style="width:52px;height:52px" data-pid="${s.frontPhotoId}" alt="">` : `<div class="thumb ph" style="width:52px;height:52px;font-size:22px">${chipIcon(x)}</div>`}
          <div class="grow"><b>${esc(x.name)}</b> ${x.visited ? '✅' : ''}${isChain(x) ? `<div class="small">🔗 ${esc(branchText(s))} branch</div>` : ''}<div class="small muted">${esc([fmtDist(km), x.cuisine].filter(Boolean).join(' · '))}</div><div>${chipTags(x)}</div></div></a>
          <a class="btn icon" style="flex:none;font-size:14px" href="${esc(routeHref(from, s, km <= 2 ? 'walking' : ''))}" target="_blank" rel="noopener" aria-label="Route from ${esc(r.name)} to ${esc(x.name)}">↪️ Route</a></li>`).join('')}</ul>
          ${matches.length > shown.length ? `<p style="margin:8px 0 0"><button class="btn" id="nmore">Show all ${matches.length}</button></p>` : ''}`
        : withLoc.length ? `<p class="small muted">Nothing nearby matches these filters. Try a wider distance or another type.</p>`
        : `<p class="small muted">No ${K.title.toLowerCase()} with a location yet.</p>`}
      ${missing ? `<p class="small muted" style="margin:8px 0 0">${missing} other ${missing === 1 ? K.one : K.title.toLowerCase()} ${missing === 1 ? 'has' : 'have'} no location yet, so ${missing === 1 ? 'it isn’t' : 'they aren’t'} included.</p>` : ''}
      <p class="small muted" style="margin:8px 0 0">↪️ Route shows the way from ${esc(r.name)}${chain ? ` (${esc(branchText(from))})` : ''} to that spot.${cands.some(isChain) ? ' For chains, their closest branch counts.' : ''}</p>
      <p class="small muted" style="margin:8px 0 0">📍 This ${chain ? 'branch' : KINDS[kindOf(r)].one}’s location: ${esc({ link: 'from the Maps link', gps: 'from your phone’s GPS', lookup: 'looked up by name', typed: 'pasted coordinates' }[from.locSrc] || 'saved')}. Change it with ✏️.</p>`;
    hydrateImgs(box);
    // Keep each row's picked chip in view (rows scroll sideways on a phone).
    box.querySelectorAll('.chips').forEach(row => { const on = row.querySelector('.chip.on'); row.scrollLeft = on ? on.offsetLeft - row.offsetLeft - 16 : 0; });
    const pick = (sel, attr, set) => { const el = $(sel); if (el) el.onclick = e => { const c = e.target.closest(`[data-${attr}]`); if (c) { set(c.dataset[attr]); showAll = false; saveNf(); drawNearby(); } }; };
    pick('#nk', 'nk', v => { nearKind = v; });
    pick('#nfrom', 'nfrom', v => { from = located.find(s => s.branchId === v) || from; });
    pick('#ntype', 'nt', v => { f.chip = v; });
    pick('#ncui', 'nc', v => { f.cuisine = v; });
    pick('#ndist', 'nd', v => { nf.maxKm = +v; });
    const clear = e => { e.preventDefault(); f.chip = ''; f.cuisine = ''; nf.maxKm = 0; showAll = false; saveNf(); drawNearby(); };
    $('#nclear') && ($('#nclear').onclick = clear);
    $('#nmore') && ($('#nmore').onclick = () => { showAll = true; drawNearby(); });
  };
  drawNearby();
});

// Add/edit form
route(/^#\/r-new(?:\?(.*))?$/, async qs => itemForm('food', null, new URLSearchParams(qs || '')));
route(/^#\/p-new(?:\?(.*))?$/, async qs => itemForm('place', null, new URLSearchParams(qs || '')));
route(/^#\/r-edit\/([^/]+)$/, async id => { const r = await get('restaurants', id); itemForm(kindOf(r), r); });

function listEditor(id, items, placeholder) {
  return `<div class="listedit" id="${id}">${[...items, ''].map(v => `<div class="li"><input value="${esc(v)}" placeholder="${esc(placeholder)}"></div>`).join('')}</div>`;
}
function wireListEditor(el, placeholder) {
  el.addEventListener('input', () => {
    const inputs = [...el.querySelectorAll('input')];
    if (inputs[inputs.length - 1].value.trim()) {
      const d = document.createElement('div'); d.className = 'li'; d.innerHTML = `<input placeholder="${esc(placeholder)}">`; el.append(d);
    }
  });
}
const readList = el => [...el.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);

// Parse what Google Maps sends when you tap Share on a place.
function parseShare(p) {
  const text = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean).join('\n');
  const url = (text.match(/https?:\/\/\S+/) || [''])[0];
  let name = (p.get('title') || '').trim();
  if (!name) name = text.replace(url, '').split('\n').map(s => s.trim()).filter(Boolean)[0] || '';
  return { name: name.replace(/https?:\/\/\S+/, '').trim(), mapsUrl: url };
}

async function itemForm(kind, existing, params = new URLSearchParams()) {
  const K = KINDS[kind];
  setTab(K.tab);
  const shared = params.get('share') ? parseShare(params) : {};
  const r = existing || { id: uid(), kind: kind === 'place' ? 'place' : undefined, name: shared.name || '', city: params.get('city') || '', [K.field]: [], cuisine: '', address: '', mapsUrl: shared.mapsUrl || '', mustTry: [], toOrder: [], tags: [], notes: '', price: 0, rating: 0, visited: false, frontPhotoId: null, frontPhotoIds: [], foodPhotoIds: [], created: Date.now() };
  setHeader(existing ? `Edit ${K.one}` : `New ${K.one}`, { back: true });
  const all_ = ofKind(await all('restaurants'), 'food');
  const co = await cityOptions(r.city);
  const curCity = co.canonical(r.city);
  const cuisines = [...new Set(all_.map(x => x.cuisine).filter(Boolean))];
  let pendingFront = [], pendingFood = [];
  const otherKind = kind === 'food' ? 'place' : 'food';

  app.innerHTML = `
    ${!existing ? `<div class="chips" style="margin-bottom:4px"><span class="small muted" style="align-self:center">Save as</span>
      <button class="chip ${kind === 'food' ? 'on' : ''}" data-kind="food">🍽️ Restaurant</button><button class="chip ${kind === 'place' ? 'on' : ''}" data-kind="place">📍 Place</button></div>` : ''}
    ${shared.mapsUrl ? '<div class="card small">📍 Added from Google Maps. Check the name, then fill in the rest.</div>' : ''}
    <label class="f">Name</label><input id="n" value="${esc(r.name)}" placeholder="${esc(K.namePh)}">
    <div id="chainhint"></div>
    ${existing && isChain(r) ? `<div class="card small">🔗 ${esc(r.name)} has ${spotsOf(r).length} branches. The link, location, city and address below are for the main branch${r.branchLabel ? ` (${esc(r.branchLabel)})` : ''}. Edit the other branches on the restaurant page.</div>` : ''}
    <label class="f">Google Maps link</label><input id="m" value="${esc(r.mapsUrl)}" inputmode="url" placeholder="Paste from Maps → Share → Copy link">
    <label class="f">Location (for “nearby”)</label><div id="loc"></div>
    <label class="f">City</label>
    <select id="c"><option value="">Choose a city</option>
      ${co.groups.map(([label, cs]) => `<optgroup label="${esc(label)}">${cs.map(c => `<option ${c === curCity ? 'selected' : ''}>${esc(c)}</option>`).join('')}</optgroup>`).join('')}
      <option value="__new">＋ Type a new city…</option></select>
    <input id="cnew" placeholder="City name" hidden style="margin-top:6px">
    <label class="f">${K.chipsLabel}</label>
    <div class="chips" id="kchips" style="flex-wrap:wrap">${K.chips.map(([k, ic, l]) => `<button type="button" class="chip ${(r[K.field] || []).includes(k) ? 'on' : ''}" data-chip="${k}">${ic} ${l}</button>`).join('')}</div>
    ${kind === 'food' ? `<label class="f">Cuisine</label><input id="cu" list="cul" value="${esc(r.cuisine)}" placeholder="Ramen">
    <datalist id="cul">${cuisines.map(c => `<option value="${esc(c)}">`).join('')}</datalist>` : ''}
    <label class="f">Area / address (optional)</label><input id="a" value="${esc(r.address)}" placeholder="${esc(K.addrPh)}">
    <label class="f">Price</label><select id="pr"><option value="0">Not set</option>${kind === 'place' ? '<option value="-1" ' + (r.price === -1 ? 'selected' : '') + '>Free</option>' : ''}${[1, 2, 3, 4].map(n => `<option value="${n}" ${r.price === n ? 'selected' : ''}>${'$'.repeat(n)}</option>`).join('')}</select>

    <label class="f">${K.listAForm}</label>${listEditor('mt', r.mustTry || [], K.itemPh)}
    <label class="f">${K.listBForm}</label>${listEditor('to', (r.toOrder || []).map(x => x.text), K.itemPh)}
    <label class="f">Tags (comma separated)</label><input id="tg" value="${esc((r.tags || []).join(', '))}" placeholder="${esc(K.tagsPh)}">
    <label class="f">Notes</label><textarea id="no" placeholder="${esc(K.notesPh)}">${esc(r.notes)}</textarea>

    ${existing ? '' : `<label class="f">Photos</label>
      <div class="row"><button class="btn grow" id="pf">${K.frontBtn}</button><button class="btn grow" id="pfd">${K.galleryBtn}</button></div>
      <p class="small muted" id="pinfo"></p>`}
    <div class="row" style="margin-top:18px">${existing ? '<button class="btn danger" id="del">Delete</button>' : ''}<span class="grow"></span><button class="btn primary" id="save">Save</button></div>`;

  // Switch between restaurant and place while adding, keeping what's typed in the name and link.
  app.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => {
    if (b.dataset.kind === kind) return;
    const p = new URLSearchParams(params); p.delete('share'); p.delete('title'); p.delete('text'); p.delete('url');
    p.set('name', $('#n').value); p.set('maps', $('#m').value);
    history.replaceState(null, '', KINDS[otherKind].newHash + '?' + p.toString()); render();
  });
  if (!existing && params.get('name') !== null) { $('#n').value = params.get('name'); $('#m').value = params.get('maps') || ''; }
  // Location: taken from a full Maps link automatically, or set by GPS / name lookup.
  const fromLink = () => { const c = coordsFromText($('#m').value); if (c && !(hasLoc(r) && r.locSrc !== 'link')) { Object.assign(r, c, { locSrc: 'link' }); drawLoc(); } };
  const cityVal = () => $('#c').value === '__new' ? $('#cnew').value : ($('#c').value || '');
  const drawLoc = () => locationBlock($('#loc'), r, () => [$('#n').value, cityVal()].filter(Boolean).join(', '));
  drawLoc(); fromLink(); $('#m').addEventListener('input', fromLink);
  wireListEditor($('#mt'), K.itemPh); wireListEditor($('#to'), K.itemPh);
  if (!co.groups.length) { $('#c').value = '__new'; $('#cnew').hidden = false; }
  $('#c').onchange = e => { const isNew = e.target.value === '__new'; $('#cnew').hidden = !isNew; if (isNew) $('#cnew').focus(); };
  $('#kchips').onclick = e => { const c = e.target.closest('[data-chip]'); if (c) c.classList.toggle('on'); };
  if (!existing) {
    const info = () => { $('#pinfo').textContent = [pendingFront.length ? (pendingFront.length > 1 ? pendingFront.length + ' main photos added' : 'Main photo added') : '', pendingFood.length ? pendingFood.length + ' photo(s) added' : ''].filter(Boolean).join(' · '); };
    $('#pf').onclick = async () => { const f = await pickFiles(true); pendingFront.push(...f); info(); };
    $('#pfd').onclick = async () => { const f = await pickFiles(true); pendingFood.push(...f); info(); };
    if (!$('#n').value) $('#n').focus();
  }
  // Adding a restaurant whose name matches one already saved: offer to add it as another branch of that one.
  if (!existing && kind === 'food') {
    const saved = all_;
    const hint = () => {
      const m = saved.find(x => sameChain($('#n').value, x.name));
      $('#chainhint').innerHTML = m ? `<div class="card small" style="margin-top:8px">🔗 You already saved <b>${esc(m.name)}</b>${allCities(m).length ? ` (${esc(allCities(m).join(', '))})` : ''}. Is this another branch of it?
        <div class="row" style="margin-top:8px"><button type="button" class="btn primary grow" id="asbranch" data-id="${esc(m.id)}">Add as a branch of ${esc(m.name)}</button></div>
        <div class="muted" style="margin-top:6px">It keeps one set of dishes, photos and notes, with this as another location. Fill in the link, location, city and address first.</div></div>` : '';
    };
    hint(); $('#n').addEventListener('input', hint);
    $('#chainhint').onclick = async e => {
      const b = e.target.closest('#asbranch'); if (!b) return;
      const m = await get('restaurants', b.dataset.id); if (!m) return;
      b.disabled = true;
      const br = { id: uid(), label: labelFrom($('#n').value, m.name), city: co.canonical(cityVal()), address: $('#a').value.trim(), mapsUrl: $('#m').value.trim(), frontPhotoIds: [] };
      if (hasLoc(r)) Object.assign(br, { lat: r.lat, lng: r.lng, locSrc: r.locSrc });
      if (pendingFront.length) { toast('Saving photos…'); br.frontPhotoIds = await savePhotos(pendingFront, 'Front'); }
      if (pendingFood.length) m.foodPhotoIds = [...(m.foodPhotoIds || []), ...(await savePhotos(pendingFood))];
      const known = new Set((m.mustTry || []).map(x => x.toLowerCase()));
      m.mustTry = [...(m.mustTry || []), ...readList($('#mt')).filter(x => !known.has(x.toLowerCase()))];
      m.branches = [...branchesOf(m), br]; m.updated = Date.now();
      await put('restaurants', m);
      toast(`Added as a branch of ${m.name}`);
      const tripId = params.get('trip'), dayId = params.get('day');
      if (tripId && dayId) {
        const t = await get('trips', tripId), d = t?.days.find(x => x.id === dayId);
        if (d) { d.items.push({ id: uid(), time: '', title: '', restaurantId: m.id, branchId: br.id, notes: '' }); await put('trips', t); }
        history.replaceState(null, '', '#/trip/' + tripId); render(); return;
      }
      history.replaceState(null, '', '#/r/' + m.id); render();
    };
  }
  $('#save').onclick = async () => {
    const name = $('#n').value.trim();
    if (!name) { toast('Give it a name first'); $('#n').focus(); return; }
    const prevOrder = Object.fromEntries((r.toOrder || []).map(x => [x.text, x.done]));
    Object.assign(r, {
      name, mapsUrl: $('#m').value.trim(), city: $('#c').value === '__new' ? co.canonical($('#cnew').value) : $('#c').value,
      [K.field]: [...document.querySelectorAll('#kchips .chip.on')].map(c => c.dataset.chip), cuisine: $('#cu') ? $('#cu').value.trim() : '',
      address: $('#a').value.trim(), price: +$('#pr').value, mustTry: readList($('#mt')),
      toOrder: readList($('#to')).map(text => ({ text, done: !!prevOrder[text] })),
      tags: splitList($('#tg').value), notes: $('#no').value.trim(), updated: Date.now(),
    });
    if (kind === 'place') r.kind = 'place'; else delete r.kind;
    $('#save').disabled = true;
    if (pendingFront.length) setFronts(r, [...fronts(r), ...(await savePhotos(pendingFront, 'Front'))]);
    if (pendingFood.length) r.foodPhotoIds = [...r.foodPhotoIds, ...(await savePhotos(pendingFood))];
    await put('restaurants', r);
    const tripId = params.get('trip'), dayId = params.get('day');
    if (tripId && dayId) {
      const t = await get('trips', tripId);
      const d = t?.days.find(x => x.id === dayId);
      if (d) { d.items.push({ id: uid(), time: '', title: '', restaurantId: r.id, notes: '' }); await put('trips', t); }
      history.replaceState(null, '', '#/trip/' + tripId); render(); return;
    }
    history.replaceState(null, '', '#/r/' + r.id); render();
  };
  if (existing) $('#del').onclick = async () => {
    if (!confirm(`Delete ${r.name}${isChain(r) ? `, all ${spotsOf(r).length} branches,` : ''} and its photos?`)) return;
    for (const p of new Set([...fronts(r), r.frontPhotoId, ...(r.foodPhotoIds || []), ...branchesOf(r).flatMap(b => b.frontPhotoIds || [])])) if (p) await del('photos', p);
    for (const t of await all('trips')) {
      let changed = false;
      for (const d of t.days || []) { const n = d.items.length; d.items = d.items.filter(i => i.restaurantId !== r.id); changed ||= n !== d.items.length; }
      // Spending is kept; it just remembers the name instead of linking.
      for (const e of t.expenses || []) if (e.restaurantId === r.id) { e.restaurantId = null; e.placeName = r.name; changed = true; }
      if (changed) await put('trips', t);
    }
    await del('restaurants', r.id);
    history.replaceState(null, '', K.list); render();
  };
}

// ======================================================================
// BRANCHES: add, edit and remove the locations of a chain restaurant, or combine two saved entries into one
// ======================================================================
// branchId '' = the main branch (the restaurant's own location), an id = that branch, null = a new branch.
async function editBranch(r, branchId, done) {
  const isMain = branchId === '', old = branchId ? branchesOf(r).find(x => x.id === branchId) : null;
  const w = isMain ? { label: r.branchLabel || '', address: r.address || '', city: r.city || '', mapsUrl: r.mapsUrl || '', lat: r.lat, lng: r.lng, locSrc: r.locSrc }
    : old ? { ...old, frontPhotoIds: [...(old.frontPhotoIds || [])] }
    : { id: uid(), label: '', address: '', city: r.city || '', mapsUrl: '', frontPhotoIds: [] };
  if (!hasLoc(w)) { delete w.lat; delete w.lng; delete w.locSrc; }
  const co = await cityOptions(w.city);
  const pending = [], removed = [];
  sheet(`<h2>${isMain ? 'Main branch' : old ? 'Edit branch' : 'Add a branch'}</h2>
    <p class="small muted" style="margin-top:-6px">${esc(r.name)}${isMain ? ' · the location saved with the restaurant' : ''}</p>
    ${!old && !isMain ? `<p class="small" style="margin:0 0 4px">Same restaurant, another location. The dishes, order list, food photos and notes stay shared.</p>
      <p class="small" style="margin:0"><a class="link" href="#" id="bcomb">Already saved this branch as its own restaurant? Combine them</a></p>` : ''}
    <label class="f">Branch name</label><input id="bl" value="${esc(w.label)}" placeholder="Shibuya, Airport T2, near the hotel…">
    <label class="f">Google Maps link</label><input id="bm" value="${esc(w.mapsUrl)}" inputmode="url" placeholder="Paste from Maps → Share → Copy link">
    <label class="f">Location (for the map and “nearby”)</label><div id="bloc"></div>
    <label class="f">City</label><input id="bc" list="bcl" value="${esc(co.canonical(w.city))}" placeholder="Tokyo">
    <datalist id="bcl">${co.groups.flatMap(([, cs]) => cs).map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <label class="f">Area / address (optional)</label><input id="ba" value="${esc(w.address)}" placeholder="Near Shibuya station, B1 floor">
    ${isMain ? '<p class="small muted">Front photos of the main branch are the ones at the top of the restaurant page.</p>'
      : `<label class="f">Front photos of this branch (optional)</label><div class="gallery" id="bph"></div>
      <button type="button" class="btn block" id="bphadd" style="margin-top:6px">📷 Add front photos</button>
      <p class="small muted" style="margin:6px 0 0">Without its own photos, a branch shows the restaurant’s main front photos.</p>`}
    <div class="row" style="margin-top:16px">${old ? '<button class="btn danger" id="bdel">Remove branch</button>' : ''}<span class="grow"></span><button class="btn primary" id="bsave">Save</button></div>`,
    (el, close) => {
      const drawLoc = () => locationBlock($('#bloc', el), w, () => [r.name, $('#bl', el).value.trim(), $('#bc', el).value.trim()].filter(Boolean).join(', '));
      drawLoc();
      $('#bm', el).oninput = () => { const c = coordsFromText($('#bm', el).value); if (c && !(hasLoc(w) && w.locSrc !== 'link')) { Object.assign(w, c, { locSrc: 'link' }); drawLoc(); } };
      const drawPhotos = () => {
        const box = $('#bph', el); if (!box) return;
        box.innerHTML = w.frontPhotoIds.map((p, i) => `<div class="g"><img data-pid="${esc(p)}" alt=""><button type="button" class="x" data-rm="s${i}" aria-label="Remove photo">✕</button></div>`).join('') +
          pending.map((f, i) => `<div class="g"><img src="${f.url}" alt=""><button type="button" class="x" data-rm="p${i}" aria-label="Remove photo">✕</button></div>`).join('');
        hydrateImgs(box);
      };
      drawPhotos();
      $('#bph', el) && ($('#bph', el).onclick = e => {
        const b = e.target.closest('[data-rm]'); if (!b) return;
        const i = +b.dataset.rm.slice(1);
        if (b.dataset.rm[0] === 's') removed.push(...w.frontPhotoIds.splice(i, 1)); else pending.splice(i, 1);
        drawPhotos();
      });
      $('#bphadd', el) && ($('#bphadd', el).onclick = async () => { for (const f of await pickFiles(true)) pending.push({ f, url: URL.createObjectURL(f) }); drawPhotos(); });
      $('#bcomb', el) && ($('#bcomb', el).onclick = e => { e.preventDefault(); close(); combineSheet(r, done); });
      $('#bsave', el).onclick = async () => {
        const label = $('#bl', el).value.trim(), city = co.canonical($('#bc', el).value), address = $('#ba', el).value.trim(), mapsUrl = $('#bm', el).value.trim();
        if (!isMain && !label && !address && !mapsUrl && !hasLoc(w)) { toast('Give the branch a name or a location'); $('#bl', el).focus(); return; }
        $('#bsave', el).disabled = true;
        const loc = hasLoc(w) ? { lat: w.lat, lng: w.lng, locSrc: w.locSrc } : null;
        if (isMain) {
          Object.assign(r, { branchLabel: label, city, address, mapsUrl });
          if (loc) Object.assign(r, loc); else { delete r.lat; delete r.lng; delete r.locSrc; }
        } else {
          if (pending.length) { toast('Saving photos…'); w.frontPhotoIds.push(...(await savePhotos(pending.map(p => p.f), 'Front'))); }
          for (const p of removed) await del('photos', p);
          const b = { id: w.id, label, city, address, mapsUrl, frontPhotoIds: w.frontPhotoIds, ...(loc || {}) };
          r.branches = old ? branchesOf(r).map(x => x.id === b.id ? b : x) : [...branchesOf(r), b];
        }
        r.updated = Date.now();
        await put('restaurants', r); close(); toast(old || isMain ? 'Branch saved' : 'Branch added'); done && done();
      };
      if (old) $('#bdel', el).onclick = async () => {
        if (!confirm(`Remove the ${branchText(spotOf(r, old.id))} branch? Trip plans that use it will point to the main branch.`)) return;
        for (const p of old.frontPhotoIds || []) await del('photos', p);
        r.branches = branchesOf(r).filter(x => x.id !== old.id); r.updated = Date.now();
        await put('restaurants', r); close(); done && done();
      };
      if (!old && !isMain) $('#bl', el).focus();
    });
}

// Pick another saved restaurant to fold into this one as a branch (for a chain saved twice by accident).
async function combineSheet(r, done) {
  const others = ofKind(await all('restaurants'), 'food').filter(x => x.id !== r.id)
    .sort((a, b) => sameChain(b.name, r.name) - sameChain(a.name, r.name) || a.name.localeCompare(b.name));
  sheet(`<h2>Combine with ${esc(r.name)}</h2>
    <p class="small muted" style="margin-top:-6px">Pick the restaurant that is really another branch of ${esc(r.name)}. Its locations become branches here, and its dishes, order list, food photos, notes, trip plans and spending move over too.</p>
    ${others.length ? `<ul class="list" id="cl">${others.map(x => `<li data-id="${esc(x.id)}" style="cursor:pointer"><div class="grow"><b>${esc(x.name)}</b>${sameChain(x.name, r.name) ? ' <span class="tag">Looks the same</span>' : ''}
      <div class="small muted">${esc([x.cuisine, ...allCities(x)].filter(Boolean).join(' · '))}${isChain(x) ? ` · ${spotsOf(x).length} branches` : ''}</div></div></li>`).join('')}</ul>`
      : '<p class="muted small">No other restaurants saved yet.</p>'}`,
    (el, close) => {
      $('#cl', el) && ($('#cl', el).onclick = async e => {
        const li = e.target.closest('li[data-id]'); if (!li) return;
        const o = others.find(x => x.id === li.dataset.id);
        if (!confirm(`Make ${o.name} a branch of ${r.name}? ${o.name} won’t be a separate restaurant any more.`)) return;
        await combineInto(r, o); close(); toast(`${o.name} is now a branch`); done && done();
      });
    });
}

// Moves restaurant o into r as branches, merging the shared details, then deletes o.
async function combineInto(r, o) {
  const idMap = {};
  const newBranches = spotsOf(o).map(s => {
    const id = uid(); idMap[s.branchId] = id;
    const own = s.branchId ? (branchesOf(o).find(b => b.id === s.branchId).frontPhotoIds || []) : fronts(o);
    const b = { id, label: s.branchName || (s.branchId ? '' : labelFrom(o.name, r.name)), city: s.city || '', address: s.address || '', mapsUrl: s.mapsUrl || '', frontPhotoIds: [...own] };
    if (hasLoc(s)) Object.assign(b, { lat: s.lat, lng: s.lng, locSrc: s.locSrc });
    return b;
  });
  const uniq = a => [...new Map(a.map(x => [String(typeof x === 'string' ? x : x.text).toLowerCase(), x])).values()];
  Object.assign(r, {
    branches: [...branchesOf(r), ...newBranches],
    mustTry: uniq([...(r.mustTry || []), ...(o.mustTry || [])]),
    toOrder: uniq([...(r.toOrder || []), ...(o.toOrder || [])]),
    tags: uniq([...(r.tags || []), ...(o.tags || [])]),
    meals: [...new Set([...(r.meals || []), ...(o.meals || [])])],
    foodPhotoIds: [...(r.foodPhotoIds || []), ...(o.foodPhotoIds || [])],
    cuisine: r.cuisine || o.cuisine || '', price: r.price || o.price || 0,
    rating: Math.max(r.rating || 0, o.rating || 0), visited: !!(r.visited || o.visited),
    notes: [r.notes, o.notes && o.notes !== r.notes ? `From ${o.name}: ${o.notes}` : ''].filter(Boolean).join('\n\n'),
    updated: Date.now(),
  });
  await put('restaurants', r);
  for (const t of await all('trips')) {
    let changed = false;
    for (const d of t.days || []) for (const it of d.items) if (it.restaurantId === o.id) { it.restaurantId = r.id; it.branchId = idMap[it.branchId || ''] || idMap['']; changed = true; }
    for (const e of t.expenses || []) if (e.restaurantId === o.id) { e.restaurantId = r.id; changed = true; }
    if (changed) await put('trips', t);
  }
  await del('restaurants', o.id);
}

// ======================================================================
// MAP: every saved restaurant and place with a location, as pins
// ======================================================================
let leafletP, onMapResize = () => {};
window.addEventListener('resize', () => onMapResize());
// Leaflet (the map library) is only loaded the first time the map is opened.
function loadLeaflet() {
  return leafletP ||= new Promise((res, rej) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css'; document.head.append(css);
    const s = document.createElement('script'); s.src = 'vendor/leaflet/leaflet.js';
    s.onload = () => res(window.L); s.onerror = () => { leafletP = null; rej(new Error('Couldn’t load the map')); };
    document.head.append(s);
  });
}
// The street map background. Warns once if it can't load (no internet).
function osmLayer(L) {
  let warned = false;
  return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, crossOrigin: true, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' })
    .on('tileerror', () => { if (!warned) { warned = true; toast('No internet: only map areas you looked at before can show. Your pins still show.'); } });
}
const mapState = { show: 'all', trip: '', city: '' };
try { Object.assign(mapState, JSON.parse(localStorage.getItem('mapState') || '{}')); } catch {}
const saveMapState = () => { try { localStorage.setItem('mapState', JSON.stringify(mapState)); } catch {} };

route(/^#\/map(?:\?(.*))?$/, async qs => {
  setTab('map'); setHeader('Map');
  // focus=<id> highlights every branch of that restaurant; &b=<branch id> (or b=main) just one of them.
  const params = new URLSearchParams(qs || ''), want = params.get('trip'), focusId = params.get('focus'), focusB = params.get('b');
  if (want) { Object.assign(mapState, { trip: want, city: '' }); saveMapState(); history.replaceState(null, '', '#/map'); }
  const [everything, trips] = await Promise.all([all('restaurants'), all('trips')]);
  // Each branch of a chain is its own pin.
  const allSpots = everything.flatMap(spotsOf);
  trips.sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const tripOf = {};
  for (const t of trips) for (const d of t.days || []) for (const it of d.items) if (it.restaurantId) (tripOf[itemKey(it)] ||= new Set()).add(t.id);
  const isFocus = r => r.id === focusId && (!focusB || (focusB === 'main' ? !r.branchId : r.branchId === focusB));
  const tripCities = Object.fromEntries(trips.map(t => [t.id, new Set(tripStops(t).map(s => s.city.toLowerCase()))]));
  if (mapState.trip && !tripCities[mapState.trip]) mapState.trip = '';

  app.innerHTML = `
    <div class="chips" id="mshow">
      ${[['all', 'Everything'], ['food', '🍽️ Restaurants'], ['place', '📍 Places']].map(([v, l]) => `<button class="chip ${mapState.show === v ? 'on' : ''}" data-show="${v}">${l}</button>`).join('')}
    </div>
    <select id="mtrip" style="margin-top:4px"><option value="">Any trip</option>${trips.map(t => `<option value="${t.id}" ${mapState.trip === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
    <div class="chips" id="mcity" style="margin-top:4px"></div>
    <p class="small muted row" id="mcount" style="margin:6px 0 0"></p>
    <div class="mapwrap"><div id="map"></div><button class="btn icon mapme" id="mme" aria-label="Show where I am">◎</button></div>`;

  let L;
  try { L = await loadLeaflet(); } catch (e) { $('#map').innerHTML = `<div class="empty">${esc(e.message)}. Check your internet and try again.</div>`; return; }
  if (!$('#map')) return; // moved to another page while loading
  const fit = () => { const el = $('#map'); if (!el) return; const top = el.getBoundingClientRect().top + window.scrollY; el.style.height = Math.max(280, window.innerHeight - top - 84) + 'px'; };
  fit();
  const map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView([20, 0], 2);
  osmLayer(L).addTo(map);
  const layer = L.layerGroup().addTo(map);
  onMapResize = () => { if ($('#map')) { fit(); map.invalidateSize(); } };

  const pin = (r, focus) => {
    const k = kindOf(r);
    return L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16],
      html: `<div class="pin ${k}${r.visited && !focus ? ' seen' : ''}${focus ? ' focus' : ''}">${k === 'food' ? '🍽️' : chipIcon(r)}${isChain(r) ? '<i class="chain">🔗</i>' : ''}</div>` });
  };
  const popup = r => {
    const k = kindOf(r), d = document.createElement('div'); d.className = 'mpop';
    const pid = r.frontPhotoId || r.foodPhotoIds?.[0];
    d.innerHTML = `${pid ? `<img data-pid="${esc(pid)}" alt="">` : ''}
      <b>${esc(r.name)}</b> ${r.visited ? '✅' : ''}
      ${isChain(r) ? `<div class="small">🔗 ${esc(branchText(r))} · 1 of ${spotsOf(r).length} branches</div>` : ''}
      <div class="small muted">${k === 'food' ? 'Restaurant' : esc(chipNames(r)[0] || 'Place')}${r.city ? ' · ' + esc(r.city) : ''} ${stars(r.rating)}</div>
      <div class="row" style="margin-top:8px;gap:6px"><a class="btn primary" href="#/r/${esc(r.id)}">Open</a><a class="btn" href="${esc(navHref(r))}" target="_blank" rel="noopener">🧭 Go</a></div>`;
    hydrateImgs(d);
    return d;
  };

  // Pins that would sit on top of each other are shown as one numbered bubble; tap it to zoom in.
  // The spot opened with "View on map" keeps its own highlighted pin and is never grouped.
  let pins = [], focusMarker = null;
  const placePins = () => {
    layer.clearLayers(); focusMarker = null;
    const z = map.getZoom(), groups = [];
    for (const r of pins) {
      if (isFocus(r)) {
        focusMarker = L.marker([r.lat, r.lng], { icon: pin(r, true), title: r.name + (isChain(r) ? ' · ' + branchText(r) : ''), zIndexOffset: 1000 }).bindPopup(() => popup(r), { minWidth: 200, maxWidth: 240 }).addTo(layer);
        continue;
      }
      const pt = map.project([r.lat, r.lng], z);
      const g = z < 17 && groups.find(g => g.pt.distanceTo(pt) < 36);
      if (g) g.items.push(r); else groups.push({ pt, items: [r] });
    }
    for (const { items } of groups) {
      if (items.length === 1) {
        const r = items[0];
        L.marker([r.lat, r.lng], { icon: pin(r), title: r.name + (isChain(r) ? ' · ' + branchText(r) : '') }).bindPopup(() => popup(r), { minWidth: 200, maxWidth: 240 }).addTo(layer);
        continue;
      }
      const kinds = new Set(items.map(kindOf)), b = L.latLngBounds(items.map(r => [r.lat, r.lng]));
      L.marker(b.getCenter(), { title: items.length + ' saved here', icon: L.divIcon({ className: '', iconSize: [40, 40], iconAnchor: [20, 20],
        html: `<div class="pin group ${kinds.size === 1 ? [...kinds][0] : 'mixed'}">${items.length}</div>` }) })
        .on('click', () => map.fitBounds(b.pad(0.3), { maxZoom: 18 })).addTo(layer);
    }
  };
  map.on('zoomend', placePins);

  let first = true;
  const draw = () => {
    saveMapState();
    const ofShow = allSpots.filter(r => mapState.show === 'all' || kindOf(r) === mapState.show);
    const inTrip = ofShow.filter(r => !mapState.trip || tripOf[spotKey(r)]?.has(mapState.trip) || tripCities[mapState.trip].has((r.city || '').toLowerCase()));
    const cities = [...new Map(inTrip.filter(r => r.city).map(r => [r.city.toLowerCase(), r.city.trim()])).values()].sort();
    if (mapState.city && !cities.some(c => c.toLowerCase() === mapState.city.toLowerCase())) mapState.city = '';
    $('#mcity').innerHTML = cities.length > 1 ? `<button class="chip ${!mapState.city ? 'on' : ''}" data-city="">All cities</button>` +
      cities.map(c => `<button class="chip ${mapState.city.toLowerCase() === c.toLowerCase() ? 'on' : ''}" data-city="${esc(c)}">${esc(c)}</button>`).join('') : '';
    const shown = inTrip.filter(r => !mapState.city || (r.city || '').toLowerCase() === mapState.city.toLowerCase());
    const onMap = shown.filter(hasLoc), missing = shown.filter(r => !hasLoc(r));
    pins = onMap; placePins();
    if (onMap.length) map.fitBounds(L.latLngBounds(onMap.map(r => [r.lat, r.lng])).pad(0.15), { maxZoom: 15, animate: !first });
    first = false;
    const foodPins = onMap.filter(r => kindOf(r) === 'food'), food = new Set(foodPins.map(r => r.id)).size, places = onMap.length - foodPins.length;
    const extra = foodPins.length > food ? ` (${foodPins.length} locations)` : '';
    $('#mcount').innerHTML = `<span class="grow">${!everything.length ? 'Nothing saved yet. Add restaurants and places, and they’ll appear here.'
      : !onMap.length ? 'Nothing to show on the map for these filters.'
      : [food && `🍽️ ${food} restaurant${food === 1 ? '' : 's'}${extra}`, places && `📍 ${places} place${places === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
      ${missing.length ? `<a class="link" href="#" id="mmiss">${missing.length} without a location</a>` : ''}`;
    $('#mmiss') && ($('#mmiss').onclick = e => {
      e.preventDefault();
      sheet(`<h2>Not on the map yet</h2><p class="small muted">These don’t have a location saved. Open one, tap ✏️, then use “Look up by name” or “Paste coordinates”, and it will appear on the map.</p>
        <ul class="list">${missing.map(r => `<li><span>${kindOf(r) === 'food' ? '🍽️' : chipIcon(r)}</span><a class="link grow" href="#/r/${esc(r.id)}">${esc(r.name)}${isChain(r) ? ` <span class="small muted">· ${esc(branchText(r))}</span>` : ''}</a><span class="small muted">${esc(r.city || '')}</span></li>`).join('')}</ul>`,
        (el, close) => el.onclick = e => { if (e.target.closest('a')) close(); });
    });
  };
  draw();
  const focused = focusId ? allSpots.filter(r => isFocus(r) && hasLoc(r)) : [];
  if (focused.length) {
    // If the current filters hide any of these spots, clear them so they show.
    if (focused.some(r => !pins.includes(r))) {
      Object.assign(mapState, { show: 'all', trip: '', city: '' });
      document.querySelectorAll('#mshow .chip').forEach(x => x.classList.toggle('on', x.dataset.show === 'all'));
      $('#mtrip').value = '';
      draw();
    }
    if (focused.length === 1) map.setView([focused[0].lat, focused[0].lng], 16, { animate: false });
    else map.fitBounds(L.latLngBounds(focused.map(r => [r.lat, r.lng])).pad(0.2), { maxZoom: 16, animate: false });
    placePins();
    focused.length === 1 && focusMarker && focusMarker.openPopup();
  }
  $('#mshow').onclick = e => { const c = e.target.closest('[data-show]'); if (!c) return; mapState.show = c.dataset.show; document.querySelectorAll('#mshow .chip').forEach(x => x.classList.toggle('on', x === c)); draw(); };
  $('#mtrip').onchange = e => { mapState.trip = e.target.value; mapState.city = ''; draw(); };
  $('#mcity').onclick = e => { const c = e.target.closest('[data-city]'); if (!c) return; mapState.city = c.dataset.city; draw(); };
  let me;
  $('#mme').onclick = async () => {
    try {
      toast('Finding you…');
      const p = await myPosition();
      if (me) me.setLatLng([p.lat, p.lng]); else me = L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).bindTooltip('You are here').addTo(map);
      map.setView([p.lat, p.lng], Math.max(map.getZoom(), 15));
    } catch (err) { toast(err.message); }
  };
});

// ======================================================================
// DAY ROUTE: one day's stops on the map, in order, with walking estimates
// ======================================================================
// Same estimate as fmtDist: streets ~30% longer than a straight line, ~80 m a minute.
const walkMins = km => Math.max(1, Math.round(km * 1.3 / 0.08));
const fmtMins = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}`;
function walkRouteHref(stops) {
  const pt = r => `${r.lat},${r.lng}`;
  const mid = stops.slice(1, -1).map(pt).join('|');
  return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(pt(stops[0])) + '&destination=' + encodeURIComponent(pt(stops[stops.length - 1])) +
    (mid ? '&waypoints=' + encodeURIComponent(mid) : '') + '&travelmode=walking';
}
function dayStops(d, rest) {
  const items = [...d.items].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  const on = [], off = [];
  for (const it of items) {
    const r = it.restaurantId && rest[it.restaurantId] && spotOf(rest[it.restaurantId], it.branchId);
    if (r && hasLoc(r)) on.push({ it, r }); else if (r || it.title || it.place) off.push({ it, r });
  }
  return { on, off };
}

route(/^#\/day\/([^/]+)\/([^/]+)$/, async (tid, did) => {
  setTab('trips');
  const t = await get('trips', tid), d = t && (t.days || []).find(x => x.id === did);
  if (!d) return (location.hash = '#/trips');
  const n = t.days.indexOf(d) + 1;
  setHeader(`Day ${n} · ${fmtDate(d.date)}`, { back: true });
  const rest = Object.fromEntries((await all('restaurants')).map(r => [r.id, r]));
  const { on, off } = dayStops(d, rest);
  const legs = on.slice(1).map((s, i) => distKm(on[i].r, s.r));
  const totalKm = legs.reduce((a, b) => a + b, 0);
  app.innerHTML = `
    ${on.length > 1 ? `<p class="small muted" style="margin:0 0 6px">🚶 ${totalKm < 1 ? Math.round(totalKm * 100) * 10 + ' m' : totalKm.toFixed(1) + ' km'} in total · about ${fmtMins(walkMins(totalKm))} on foot</p>` : ''}
    <div class="mapwrap"><div id="map"></div></div>
    ${on.length > 1 ? `<a class="btn primary block" style="margin-top:10px" href="${esc(walkRouteHref(on.map(s => s.r)))}" target="_blank" rel="noopener">🧭 Walk this route in Google Maps</a>` : ''}
    <div class="card" style="margin-top:10px">
      ${!on.length ? '<p class="muted small" style="margin:0">None of this day’s stops have a location yet. Add restaurants or places with a location to the day to see the route.</p>' : ''}
      ${on.map((s, i) => `${i ? `<div class="leg small muted">${legs[i - 1] <= 3 ? '🚶' : '🚕'} ${fmtDist(legs[i - 1])}</div>` : ''}
        <a class="stopline" href="#/r/${esc(s.r.id)}"><span class="num ${kindOf(s.r)}">${i + 1}</span><span class="grow"><b>${esc(s.r.name)}</b>${isChain(s.r) ? ` <span class="small muted">· ${esc(branchText(s.r))}</span>` : ''}${s.it.time ? ` <span class="small muted">${esc(s.it.time)}</span>` : ''}</span></a>`).join('')}
    </div>
    ${off.length ? `<p class="small muted">Not on the map (no saved location): ${off.map(s => esc(s.r ? s.r.name : s.it.title || s.it.place)).join(', ')}</p>` : ''}
    <p class="small muted">Walking times are estimates from straight-line distance. Google Maps gives the exact route.</p>`;
  let L;
  try { L = await loadLeaflet(); } catch (e) { $('#map').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!$('#map')) return;
  $('#map').style.height = Math.max(260, Math.round(window.innerHeight * 0.45)) + 'px';
  const map = L.map('map').setView(on.length ? [on[0].r.lat, on[0].r.lng] : [20, 0], on.length ? 15 : 2);
  osmLayer(L).addTo(map);
  if (on.length > 1) L.polyline(on.map(s => [s.r.lat, s.r.lng]), { color: '#0f766e', weight: 4, opacity: .8, dashArray: '8 8' }).addTo(map);
  on.forEach((s, i) => L.marker([s.r.lat, s.r.lng], { title: s.r.name, zIndexOffset: 100 - i,
    icon: L.divIcon({ className: '', iconSize: [32, 32], iconAnchor: [16, 16], html: `<div class="num ${kindOf(s.r)} onmap">${i + 1}</div>` }) })
    .bindTooltip(`${i + 1}. ${esc(s.r.name)}`).on('click', () => (location.hash = '#/r/' + s.r.id)).addTo(map));
  if (on.length > 1) map.fitBounds(L.latLngBounds(on.map(s => [s.r.lat, s.r.lng])).pad(0.2), { maxZoom: 16 });
});

// ======================================================================
// BACKUP / SETTINGS
// ======================================================================
const blobToDataURL = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
const dataURLToBlob = async u => (await fetch(u)).blob();

// Saves everything, photos included, into one file. On Android it opens the Share menu, so you can pick
// Google Drive (or any app) in one tap; elsewhere it downloads the file. Returns true once saved.
async function backupNow() {
  toast('Preparing backup…');
  const ph = await all('photos');
  const data = { app: 'wayfare', version: 1, exported: new Date().toISOString(), trips: await all('trips'), restaurants: await all('restaurants'),
    photos: await Promise.all(ph.map(async p => ({ id: p.id, caption: p.caption, created: p.created, data: await blobToDataURL(p.blob) }))) };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = `wayfare-backup-${todayISO()}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); markBackedUp(); toast('Backup saved'); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  markBackedUp(); toast('Backup file downloaded'); return true;
}

route(/^#\/settings$/, async () => {
  setTab('settings'); setHeader('Backup');
  const [trips, rests, photos] = await Promise.all([all('trips'), all('restaurants'), tx('photos', 'readonly', s => s.count())]);
  let usage = '';
  if (navigator.storage?.estimate) { const e = await navigator.storage.estimate(); usage = `${(e.usage / 1048576).toFixed(1)} MB used`; }
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  const last = +ls.get('lastBackup') || 0, unsaved = !!ls.get('unsavedSince'), every = backupEvery();
  app.innerHTML = `
    <div class="card"><b>On this phone</b><div class="small muted">${trips.length} trips · ${ofKind(rests, 'food').length} restaurants · ${ofKind(rests, 'place').length} places · ${photos} photos ${usage ? '· ' + usage : ''}</div>
      <div class="small" style="margin-top:6px">${persisted ? '🔒 Protected from automatic clean-up' : '⚠️ Not yet protected from automatic clean-up.'}</div>
      ${persisted ? '' : '<button class="btn" id="persist" style="margin-top:8px">Protect my data</button>'}</div>
    <div class="card"><b>Back up</b><p class="small muted">Saves everything, photos included, into one file. Keep it in Google Drive so you can restore it on a new phone.</p>
      <div class="small" style="margin-bottom:10px">${last ? `Last backup: ${ago(last)} (${new Date(last).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })})` : 'No backup saved yet.'}
        ${unsaved ? '<br>⚠️ You have changes that aren’t in a backup yet.' : last ? '<br>✅ Everything is backed up.' : ''}</div>
      <button class="btn primary block" id="exp">⬇️ Save backup file</button>
      <label class="f" for="every" style="margin-top:12px">Remind me to back up</label>
      <select id="every">${[[3, 'Every 3 days'], [7, 'Every week'], [14, 'Every 2 weeks'], [30, 'Every month'], [0, 'Never']].map(([v, l]) => `<option value="${v}" ${v === every ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <p class="small muted" style="margin:6px 0 0">Only when something changed since the last backup, and always a few days before a trip starts.</p></div>
    <div class="card"><b>Restore</b><p class="small muted">Load a backup file. Matching items are updated; nothing else is deleted.</p>
      <button class="btn block" id="imp">⬆️ Restore from file</button></div>
    <div class="card"><b>Offline map</b><p class="small muted">Map areas you look at while online are kept on this phone, so they work later without data. Before a trip, on Wi‑Fi, open the Map, pick the trip, and zoom in on each neighbourhood you’ll visit (and each day’s route). Areas you haven’t looked at stay blank offline.</p>
      <div class="small" id="tilesinfo">Checking…</div>
      <button class="btn" id="tilesclear" style="margin-top:8px">Clear saved map</button></div>
    <div class="card"><b>Install on your phone</b><p class="small muted">In Chrome, tap ⋮ then "Add to Home screen" (or "Install app"). After that, open Wayfare from its icon; it works with no internet. Once installed, you can tap Share on any place in Google Maps and choose Wayfare to save it.</p></div>
    <p class="small muted" style="text-align:center">Wayfare v0.18 · <a class="link" href="#" id="upd">Check for updates</a></p>`;
  (async () => {
    try {
      const c = await caches.open('wayfare-tiles'), n = (await c.keys()).length;
      $('#tilesinfo').textContent = n ? `${n} map squares saved` : 'Nothing saved yet.';
    } catch { $('#tilesinfo').textContent = ''; }
  })();
  $('#tilesclear').onclick = async () => { try { await caches.delete('wayfare-tiles'); } catch {} toast('Saved map cleared'); render(); };
  $('#upd').onclick = async e => {
    e.preventDefault();
    if (!window.swReg) { toast('Updates aren’t available here'); return; }
    toast('Checking…');
    try {
      await window.swReg.update();
      const w = window.swReg.installing || window.swReg.waiting;
      if (w) toast('Updating, the app will reload in a moment'); else toast('You have the latest version');
    } catch { toast('Couldn’t check. Are you online?'); }
  };
  $('#persist') && ($('#persist').onclick = async () => { const ok = await navigator.storage.persist(); toast(ok ? 'Protected' : 'Chrome declined. Install the app first, then try again.'); render(); });
  $('#exp').onclick = async () => { if (await backupNow()) render(); };
  $('#every').onchange = e => { ls.set('backupEvery', e.target.value); ls.del('backupSnooze'); updateBackupDot(); toast(+e.target.value ? 'Reminder updated' : 'Reminders turned off'); };
  $('#imp').onclick = () => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'application/json,.json';
    i.onchange = async () => {
      try {
        const data = JSON.parse(await i.files[0].text());
        if (data.app !== 'wayfare') throw new Error('Not a Wayfare backup');
        for (const p of data.photos || []) await put('photos', { id: p.id, caption: p.caption, created: p.created, blob: await dataURLToBlob(p.data) });
        for (const r of data.restaurants || []) await put('restaurants', r);
        for (const t of data.trips || []) await put('trips', t);
        await migrateFronts();
        toast(`Restored ${data.restaurants?.length || 0} restaurants and places, ${data.trips?.length || 0} trips`); render();
      } catch (e) { toast('Could not read that file: ' + e.message); }
    };
    i.click();
  };
});

// ---------- boot ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  // updateViaCache 'none' makes the phone always ask the website for the newest version.
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    window.swReg = reg;
    // Check for a new version whenever the app comes back on screen, not only on a fresh start.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  });
  // When a new version is installed, reload once so it shows straight away.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !document.querySelector('.sheet-bg')) location.reload(); });
}
initBackupTracking().catch(() => {}).then(migrateFronts).catch(() => {}).then(render);
