// The owner's view of the car: live position, trips and service. It only reads.
const { url, key } = window.TRACKER;
const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const DARK = matchMedia('(prefers-color-scheme: dark)');
const LIVE_MS = 5000, QUIET_MS = 30000, FRESH_MS = 45000;

// ---- talking to the tracker

let session = JSON.parse(localStorage.getItem('session') || 'null');
const keep = (s) => { session = s; if (s) localStorage.setItem('session', JSON.stringify(s)); else localStorage.removeItem('session'); };

async function auth(kind, body) {
  const r = await fetch(`${url}/auth/v1/token?grant_type=${kind}`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.msg || j.error_description || 'That didn’t work'), { status: r.status });
  keep({ access: j.access_token, refresh: j.refresh_token, until: Date.now() + (j.expires_in - 60) * 1000 });
}

let renewing = null;
async function call(path, options = {}) {
  if (!session) throw Object.assign(new Error('Signed out'), { status: 401 });
  // one renewal at a time, because each refresh code works once
  if (Date.now() > session.until) await (renewing ??= auth('refresh_token', { refresh_token: session.refresh }).finally(() => { renewing = null; }));
  const r = await fetch(`${url}/rest/v1/${path}`, { ...options, headers: { apikey: key, Authorization: `Bearer ${session.access}`, 'Content-Type': 'application/json' } });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(j?.message || 'The tracker didn’t answer'), { status: r.status });
  return j;
}

// ---- map

const style = () => `https://tiles.openfreemap.org/styles/${DARK.matches ? 'dark' : 'positron'}`;
const map = new maplibregl.Map({ container: 'map', style: style(), center: [60, 25], zoom: 2, attributionControl: { compact: true } });
DARK.addEventListener('change', () => map.setStyle(style()));
// the credit starts folded up and opens with a tap
map.once('load', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
const line = (f) => ({ type: 'FeatureCollection', features: f });
let route = line([]);
map.on('style.load', () => {
  map.addSource('route', { type: 'geojson', data: route });
  const layout = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'edge', type: 'line', source: 'route', layout, paint: { 'line-color': css('--bg'), 'line-width': 9 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout, paint: { 'line-width': 5, 'line-color': ['match', ['get', 'd'], 1, css('--red'), 2, css('--mute'), css('--ink')] } });
});
const dot = new maplibregl.Marker({ element: el('div', null, 'car') });

/** Neighbouring stretches driven the same way become one line. */
function draw(points) {
  const parts = [];
  points.forEach((p, i) => {
    if (!i) return;
    const to = [p.lon, p.lat], last = parts.at(-1);
    if (last && last.properties.d === p.driving) last.geometry.coordinates.push(to);
    else parts.push({ type: 'Feature', properties: { d: p.driving }, geometry: { type: 'LineString', coordinates: [[points[i - 1].lon, points[i - 1].lat], to] } });
  });
  route = line(parts);
  map.getSource('route')?.setData(route);
}
const wideScreen = () => innerWidth >= 860;
const room = () => wideScreen() ? { left: 450, right: 60, top: 60, bottom: 60 } : { left: 40, right: 40, top: 50, bottom: $('#sheet').classList.contains('full') ? 60 : peek() + 40 };
function fit(points) {
  if (points.length < 2) return;
  const box = points.reduce((b, p) => b.extend([p.lon, p.lat]), new maplibregl.LngLatBounds());
  // following the car leaves its own padding behind, and the two would add up
  map.stop().setPadding({ left: 0, right: 0, top: 0, bottom: 0 });
  map.fitBounds(box, { padding: room(), maxZoom: 16, duration: 600 });
}

// ---- words

const whole = (n) => Math.round(n).toLocaleString('en');
const minutes = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
const hours24 = () => localStorage.getItem('hours24') === 'yes';
const clock = (ms) => new Date(ms).toLocaleTimeString(hours24() ? 'en-GB' : 'en-US', { hour: 'numeric', minute: '2-digit', hour12: !hours24() });
function day(ms) {
  const d = new Date(ms), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${day(ms)} at ${clock(ms)}`;
}
const name = (t) => (t.origin && t.target && t.origin !== t.target ? `${t.origin} to ${t.target}` : t.origin ? `Around ${t.origin}` : t.target ? `To ${t.target}` : t.open ? 'Driving' : 'Drive');

// ---- what's on screen

let car = null, trips = [], picked = null, points = [], follow = true;
const driving = () => car?.seen_at && Date.now() - Date.parse(car.seen_at) < FRESH_MS && trips[0]?.open;

function showNow() {
  const head = $('#now'), at = car.state?.position, live = driving();
  const box = el('div'), old = trips.find((t) => t.id === picked);
  if (old) box.append(el('strong', name(old)), el('small', `${day(old.start_ms)}, ${clock(old.start_ms)} to ${old.open ? 'now' : clock(old.end_ms)}`));
  else if (!car.seen_at) box.append(el('strong', car.name), el('small', 'Linked. Waiting for the car to get internet.'));
  else box.append(el('strong', live ? 'Driving now' : 'Parked'), el('small', `${car.name}, heard ${ago(Date.parse(car.seen_at))}`));
  head.replaceChildren(box);
  if (old) { const b = el('button', 'Close'); b.onclick = () => pick(null); head.append(b); }
  else if (live && at) { const s = el('div', whole(at.speed), 'speed'); s.append(el('small', ' km/h')); head.append(s); }
  if (at) {
    dot.setLngLat([at.lon, at.lat]).addTo(map);
    dot.getElement().classList.toggle('parked', !live);
    if (follow && live) map.easeTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), 14.5), padding: room(), duration: 900 });
  }
  $('#find').hidden = !at;
}

function showTrips() {
  const box = $('#trips'), list = []; let last = '', ul;
  for (const t of trips) {
    if (day(t.start_ms) !== last) {
      last = day(t.start_ms); const sum = trips.filter((x) => day(x.start_ms) === last).reduce((s, x) => s + x.km, 0);
      list.push(el('h2', `${last}, ${sum.toFixed(1)} km`), (ul = el('ul')));
    }
    const li = el('li'), b = el('button');
    b.append(el('strong', name(t)), el('small', `${clock(t.start_ms)} to ${t.open ? 'now' : clock(t.end_ms)}, ${t.km.toFixed(1)} km`));
    b.setAttribute('aria-pressed', String(t.id === picked)); b.onclick = () => pick(t.id === picked ? null : t.id); li.append(b); ul.append(li);
  }
  if (!trips.length) list.push(el('p', 'Drives appear here by themselves.'));
  box.replaceChildren(...list);
}

function showService() {
  const s = car.state ?? {}, list = [];
  if (s.odometer != null) list.push(el('h2', `${whole(s.odometer)} km on the car`));
  for (const i of s.items ?? []) {
    const late = i.left / i.every < .15, c = el('div', null, 'item' + (late ? ' late' : '')), top = el('div'), bar = el('div', null, 'bar'), fill = el('i');
    top.append(el('div', i.name), el('span', `${whole(Math.abs(i.left))} ${i.unit} ${i.left < 0 ? 'overdue' : 'left'}`));
    fill.style.width = `${Math.max(0, Math.min(1, i.left / i.every)) * 100}%`; bar.append(fill); c.append(top, bar, el('small', `Every ${whole(i.every)} ${i.unit}`)); list.push(c);
  }
  if (!list.length) list.push(el('p', 'Set up the service book in the car and it shows here too.'));
  $('#service').replaceChildren(...list);
}

function showOne() {
  const box = $('#one'), t = trips.find((x) => x.id === picked); box.hidden = !t; if (!t) return;
  const dl = el('dl'), add = (a, b) => { const d = el('div'); d.append(el('dt', a), el('dd', b)); dl.append(d); };
  add('Distance', `${t.km.toFixed(1)} km`); add('Time', minutes(Math.round((t.end_ms - t.start_ms) / 60000))); add('Top speed', `${whole(t.top)} km/h`);
  if (t.moving_ms > 6e4) add('Average', `${whole(t.km / (t.moving_ms / 36e5))} km/h`);
  if (t.boost > 0) add('Peak boost', `${t.boost.toFixed(1)} psi`); if (t.litres > 0 && t.km > 1) add('Fuel', `${(t.litres / t.km * 100).toFixed(1)} L/100`);
  const c = el('canvas'); c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Speed during the trip'); box.replaceChildren(dl, c); chart(c);
}

function chart(c) {
  c.hidden = points.length < 3; if (c.hidden) return;
  const w = c.clientWidth, h = c.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2), g = c.getContext('2d'); c.width = w * dpr; c.height = h * dpr; g.scale(dpr, dpr);
  const from = points[0].time_ms, span = Math.max(points.at(-1).time_ms - from, 1), top = Math.max(40, ...points.map((p) => p.speed)), x = (p) => (p.time_ms - from) / span * w, y = (p) => h - 2 - p.speed / top * (h - 24);
  g.beginPath(); points.forEach((p, i) => (i ? g.lineTo(x(p), y(p)) : g.moveTo(x(p), y(p)))); g.strokeStyle = css('--ink'); g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  g.lineTo(w, h); g.lineTo(0, h); g.globalAlpha = .08; g.fillStyle = css('--ink'); g.fill(); g.globalAlpha = 1;
  g.font = `14px ${css('--body')}`; g.fillStyle = css('--dim'); g.fillText(`Speed, up to ${whole(top)} km/h`, 0, 13);
}

/** Points come a thousand at a time, oldest first. */
async function load(id, after = 0) {
  const all = [];
  for (let from = after; ;) {
    const page = await call(`points?select=time_ms,lat,lon,speed,boost,driving&car=eq.${car.id}&trip=eq.${id}&time_ms=gt.${from}&order=time_ms&limit=1000`);
    all.push(...page); if (page.length < 1000) return all; from = page.at(-1).time_ms;
  }
}

async function pick(id) {
  picked = id; points = []; follow = id == null; draw([]); showTrips(); showOne(); showNow();
  if (id == null) { if (trips[0]?.open) await extend(); showNow(); return; }
  if (!wideScreen()) sheet(false);
  const got = await load(id); if (picked !== id) return;
  points = got; draw(points); showOne(); fit(points);
}

/** Adds what's new to the line on the map: the picked trip, or the one being driven. */
async function extend() {
  const id = picked ?? (trips[0]?.open ? trips[0].id : null); if (id == null || (picked != null && !trips.find((t) => t.id === id)?.open)) return;
  const more = await load(id, points.at(-1)?.time_ms ?? 0); if (id !== (picked ?? trips[0]?.id) || !more.length) return;
  points = points.concat(more); draw(points); if (picked != null) showOne();
}

// ---- keeping it fresh

let timer = 0;
async function refresh() {
  clearTimeout(timer);
  try {
    const [first] = await call('cars?select=id,name,state,seen_at&order=seen_at.desc.nullslast&limit=1');
    if (!first) { why('You’re signed in, but no car is linked yet.'); return; }
    car = first;
    const was = trips[0]?.id;
    trips = await call(`trips?select=*&car=eq.${car.id}&order=start_ms.desc&limit=300`);
    if (picked == null && was !== trips[0]?.id) points = [];
    $('#sheet').hidden = false; $('#claim').hidden = true; $('#login').hidden = true; showNow(); showTrips(); showService(); showCar(); await extend();
    if (!refresh.done) { refresh.done = true; const at = car.state?.position; if (at && !driving()) map.jumpTo({ center: [at.lon, at.lat], zoom: 14, padding: room() }); }
  } catch (e) {
    if (e.status === 400 || e.status === 401 || e.status === 403) { keep(null); start(); return; }
    console.warn(e); if (car) showNow();
  }
  if (!document.hidden) timer = setTimeout(refresh, driving() ? LIVE_MS : QUIET_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && session && car) refresh(); else clearTimeout(timer); });
map.on('dragstart', () => { follow = false; });

// ---- panel, signing in, linking

const peek = () => Math.round(Math.min(300, innerHeight * .42));
const size = () => document.documentElement.style.setProperty('--peek', `${peek()}px`); size(); addEventListener('resize', () => { size(); if (picked != null) showOne(); });
function sheet(full) { $('#sheet').classList.toggle('full', full); $('#grip').setAttribute('aria-expanded', String(full)); }
$('#grip').onclick = () => sheet(!$('#sheet').classList.contains('full'));
let startY = null;
for (const id of ['#grip', '#now']) {
  $(id).addEventListener('touchstart', (e) => { startY = e.touches[0].clientY; }, { passive: true });
  $(id).addEventListener('touchend', (e) => { const by = e.changedTouches[0].clientY - startY; if (Math.abs(by) > 30) { sheet(by < 0); e.preventDefault(); } });
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
  for (const o of document.querySelectorAll('[data-tab]')) { o.setAttribute('aria-pressed', String(o === b)); $('#' + o.dataset.tab).hidden = o !== b; }
  if (!wideScreen()) sheet(true);
};
$('#find').onclick = () => { const at = car?.state?.position; if (!at) return; if (picked != null) pick(null); follow = true; map.easeTo({ center: [at.lon, at.lat], zoom: 15, padding: room() }); };
const signOut = () => { fetch(`${url}/auth/v1/logout`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${session.access}` } }).catch(() => {}); keep(null); location.reload(); };
$('#out').onclick = $('#leave').onclick = signOut;

function showCar() {
  const box = $('#carfacts'), at = car.state?.position; box.replaceChildren(el('h2', car.name));
  box.append(el('p', car.seen_at ? `Last heard ${ago(Date.parse(car.seen_at))}.` : 'Linked, but it hasn’t been online yet.'));
  if (at) box.append(el('p', `Last position ${ago(at.time_ms)}.`));
  box.append(el('p', 'Trips are saved in the car first and upload when it has internet.'));
  $('#report').hidden = !report();
  $('#hours').textContent = hours24() ? 'Use 12-hour times' : 'Use 24-hour times';
}

// the car sends its report for a few minutes only, so the page keeps the last one
const report = () => { const now = car?.state?.report; if (now) localStorage.setItem('report', now); return now || localStorage.getItem('report'); };
$('#report').onclick = async (e) => {
  const b = e.currentTarget;
  try { await navigator.clipboard.writeText(report()); b.textContent = 'Copied'; } catch { b.textContent = 'Copying isn’t allowed here'; }
  setTimeout(() => { b.textContent = 'Copy fault report'; }, 2500);
};

$('#hours').onclick = () => { localStorage.setItem('hours24', hours24() ? 'no' : 'yes'); showNow(); showTrips(); showCar(); };

const why = (text) => {
  $('#sheet').hidden = true; $('#login').hidden = false; $('#why').textContent = text;
  for (const e of document.querySelectorAll('#login label, #login .main')) e.hidden = !!session;
  $('#first').hidden = $('#leave').hidden = !session;
};
const scanned = () => sessionStorage.getItem('code');
/** Keeps the long key from a QR code. It may come from the address or from the camera. */
function take(text) { const m = text.match(/#car=([0-9a-f]{48})$/); if (m) sessionStorage.setItem('code', m[1]); return !!m; }

function start() {
  // out of the address bar at once, so it isn't kept in the history or shared by accident
  if (take(location.hash)) history.replaceState(null, '', location.pathname);
  $('#login').hidden = !!session; $('#claim').hidden = true; $('#sheet').hidden = true;
  if (!session) why(scanned() ? 'Sign in to link the car you scanned.' : 'Sign in to see where your car is and where it has been.');
  else if (scanned()) linking(); else refresh();
}

/** The card for linking: with a scanned key it only asks to confirm, otherwise it offers the camera and the short code. */
async function linking() {
  const long = scanned(); clearTimeout(timer); sheet(false);
  $('#sheet').hidden = true; $('#login').hidden = true; $('#claim').hidden = false; $('#claimwrong').textContent = '';
  $('#checkrow').hidden = !long; $('#coderow').hidden = !!long; if (long) $('#check').textContent = long.slice(-4).toUpperCase();
  $('#claimtitle').textContent = 'Link your car';
  $('#claimwhy').textContent = long ? 'This car has no owner yet. Once it’s yours, nobody else can link it.' : 'In the car, open Boostline, then Settings. The code is under “Trips on your phone”.';
  const [have] = await call('cars?select=name&limit=1').catch(() => []); if (!have) return;
  $('#claimtitle').textContent = 'Link the unit again'; $('#carname').value = have.name;
  $('#claimwhy').textContent = `For “${have.name}”, after Boostline was reinstalled in it. All trips stay, and only the newly linked unit can add to them. ${long ? '' : 'The code is in the car, under Settings, “Trips on your phone”.'}`;
}
$('#link').onclick = $('#first').onclick = linking;
$('#notnow').onclick = () => { stopCamera(); sessionStorage.removeItem('code'); $('#claim').hidden = true; start(); };

let camera = null;
function stopCamera() { camera?.getTracks().forEach((t) => t.stop()); camera = null; $('#video').hidden = true; $('#scan').hidden = false; }
$('#scan').onclick = async () => {
  const video = $('#video'), wrong = $('#claimwrong'); wrong.textContent = '';
  try { camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); } catch { wrong.textContent = 'The camera isn’t allowed for this page. Type the code instead.'; return; }
  video.srcObject = camera; video.hidden = false; $('#scan').hidden = true; await video.play();
  const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true });
  const look = () => {
    if (!camera) return;
    if (video.videoWidth) {
      const k = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight)); c.width = video.videoWidth * k; c.height = video.videoHeight * k; g.drawImage(video, 0, 0, c.width, c.height);
      const found = jsQR(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
      if (found) { if (take(found.data)) { stopCamera(); linking(); return; } wrong.textContent = 'That’s a different QR code. Use the one on the car’s screen.'; }
    }
    setTimeout(look, 120);
  };
  look();
};

async function submit(form, alert, work) {
  const b = form.querySelector('.main'); b.disabled = true; alert.textContent = '';
  try { await work(); } catch (e) { alert.textContent = e.status === 400 ? 'That email and password don’t match.' : e.message; } finally { b.disabled = false; }
}
$('#login').onsubmit = (e) => { e.preventDefault(); submit(e.target, $('#wrong'), async () => { await auth('password', { email: $('#email').value, password: $('#password').value }); $('#password').value = ''; start(); }); };
$('#claim').onsubmit = (e) => { e.preventDefault(); submit(e.target, $('#claimwrong'), async () => {
  const long = scanned(), short = $('#code').value.replace(/[^A-Za-z0-9]/g, ''), car_name = $('#carname').value;
  if (!long && short.length !== 8) throw new Error('The code has 8 letters and numbers.');
  try { await (long ? call('rpc/claim_car', { method: 'POST', body: JSON.stringify({ car_key: long, car_name }) }) : call('rpc/claim_code', { method: 'POST', body: JSON.stringify({ link_code: short, car_name }) })); }
  catch (x) { throw new Error(x.message); }
  stopCamera(); sessionStorage.removeItem('code'); $('#code').value = ''; start();
}); };
addEventListener('hashchange', () => { if (location.hash) start(); });
start();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
