/* Shared by all four apps: sign-in, saved copy of the data, live updates, drawing. */
import ML from '/ml.js';
export const E = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
export const keep = { get(k, d) { try { const v = localStorage.getItem('udane_' + k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('udane_' + k, JSON.stringify(v)); return true; } catch { return false; } } };
export const ui = { lang: 'en', net: navigator.onLine, F: {}, sheet: null, toast: null, data: null, me: null, skew: 0, sure: '' };
export const T = (s, ...v) => String((ui.lang === 'ml' && ML[s]) || s).replace(/\{(\d)\}/g, (_, n) => v[n]);
export const rs = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }), q3 = n => String(Math.round(n * 1000) / 1000), now = () => Date.now() + ui.skew;
/* Loose items are charged in whole rupees, as at a counter. The server uses the same rule. */
export const amt = l => l.unit === 'kg' ? Math.round(l.price * l.qty) : Math.round((l.price * l.qty + Number.EPSILON) * 100) / 100;
export const hm = t => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }), day = t => new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
export const uid = () => Date.now().toString(36) + [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
export const qtyT = (q, unit) => unit === 'kg' ? (q < 1 ? q3(q * 1000) + ' g' : q3(q) + ' kg') : q3(q);
export const inp = (id, label, o = {}) => `<div><label for="${id}">${label}</label><input id="${id}" ${o.num ? 'inputmode="decimal"' : o.tel ? 'inputmode="tel"' : ''} ${o.pin ? 'type="password" inputmode="numeric" maxlength="8"' : `type="${o.type || 'text'}" maxlength="${o.max || 80}"`} autocomplete="${o.auto || 'off'}" placeholder="${E(o.ph || '')}" value="${E(ui.F[id] ?? '')}"></div>`;
export const STATUS = { placed: 'Waiting for shop', changed: 'Waiting for customer', packing: 'Packing', ready: 'Ready', out: 'On the way', done: 'Completed', rejected: 'Not available', cancelled: 'Cancelled', expired: 'Timed out', returning: 'Coming back', failed: 'Not delivered' };
export const tag = s => `<span class="st ${['placed', 'changed'].includes(s) ? 'w' : ['rejected', 'cancelled', 'expired', 'failed', 'returning'].includes(s) ? 'b' : ''}">${T(STATUS[s] || s)}</span>`;
export const sure = (key, label, c = 'no') => `<button class="${c}" data-a="${ui.sure === key ? E(key) : 'sure|' + E(key)}">${ui.sure === key ? T('Press again to confirm') : label}</button>`;
/* A slide for the steps that should never happen by accident. Keyboard and screen readers press it like a button. */
export const swipe = (key, label, off) => `<div class="sw" role="button" tabindex="${off ? -1 : 0}" aria-disabled="${!!off}" data-sw="${E(key)}"><span class="kn" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M18 10l14 14-14 14"/></svg></span><span class="tx">${label}</span></div>`;
export const sheet = h => `<div class="sheet" role="dialog" aria-modal="true"><div>${h}</div></div>`;
let app, view, acts, params = () => '', onData = () => {}, root, vapid = '', tag_ = '', later = false, toastT;
export const toast = (text, undo) => { ui.toast = { text, undo }; clearTimeout(toastT); toastT = setTimeout(() => { ui.toast = null; root.querySelector('.toast')?.remove(); root._h = ''; draw(); }, undo ? 7000 : 4500); draw(); };

export async function call(path, d) {
  let r; try { r = await fetch('/api/' + path, d === undefined ? { headers: { 'x-app': app } } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-app': app }, body: JSON.stringify(d), signal: AbortSignal.timeout(15000) }); } catch { setNet(false); throw Object.assign(Error(T('No network. Try again when it is back.')), { offline: true }); }
  const j = await r.json().catch(() => null); if (r.status >= 500 || !j) throw Object.assign(Error(T('Something went wrong. Try again.')), { offline: r.status >= 500, status: r.status }); setNet(true); if (r.ok) return j;
  if (r.status === 401 && path !== 'in') signedOut(); throw Object.assign(Error(T(j.error)), { status: r.status });
}
export const act = async (a, d = {}) => { const r = await call('do', { ...d, act: a }); await refresh(); return r; };
const setNet = v => { if (ui.net !== v) { ui.net = v; if (v) refresh(); draw(); } };
function signedOut() { ui.me = null; ui.data = null; tag_ = ''; keep.set(app + '_me', null); keep.set(app + '_data', null); stopLive(); draw(true); }
let busy = null, again = false;
export function refresh() { if (!ui.me) return Promise.resolve(); if (busy) { again = true; return busy; } return busy = (async () => { do { again = false; await pull(); } while (again); })().finally(() => busy = null); }
async function pull() {
  let r; const q = params(); try { r = await fetch('/api/state?' + q, { headers: { 'x-app': app, ...(tag_ && pull.q === q ? { 'if-none-match': tag_ } : {}) }, signal: AbortSignal.timeout(15000) }); } catch { if (ui.net) { ui.net = false; draw(); } return; }
  if (r.status === 401) return signedOut(); const t = +r.headers.get('x-time'); if (t) ui.skew = t - Date.now(); if (r.status === 304) { if (!ui.net) { ui.net = true; draw(); } onData(ui.data); return; } if (!r.ok) return;
  const d = await r.json(); tag_ = r.headers.get('etag'); pull.q = q; ui.net = true; if (!ui.me) return; ui.data = d; ui.me = d.me; ui.help = d.help; keep.set(app + '_me', d.me); keep.set(app + '_data', d); onData(d); draw();
}
let es; const startLive = () => { stopLive(); es = new EventSource('/api/events?app=' + app); es.onmessage = () => refresh(); }, stopLive = () => { es?.close(); es = null; };

/* Redraw everything, but never under somebody's fingers while they type. */
const typing = () => { const e = document.activeElement; return root.contains(e) && e.matches('input,select') ; };
/* While someone types in a search box, only the list under it changes. Replacing the box itself would break the phone keyboard. */
let down = false;
const whole = () => (ui.me ? (ui.data ? view() : `<p class="empty">${T('One moment.')}</p>`) : login()) + (ui.toast ? `<div class="toast" role="status"><span>${E(ui.toast.text)}</span>${ui.toast.undo ? `<button data-a="${E(ui.toast.undo)}">${T('Undo')}</button>` : ''}</div>` : '');
/* If one open sheet cannot be drawn, close it rather than freeze the app. */
const full = () => { try { return whole(); } catch (e) { console.error(e); ui.sheet = null; return whole(); } };
function drawList() { const t = document.createElement('template'); t.innerHTML = full(); const a = [...root.querySelectorAll('[data-list]')].at(-1), b = [...t.content.querySelectorAll('[data-list]')].at(-1); if (a && b && a.innerHTML !== b.innerHTML) a.innerHTML = b.innerHTML; later = true; }
export function draw(force) {
  if (!root) return; if (!force && down) { later = true; return; } if (!force && typing()) { if (document.activeElement.hasAttribute('data-live')) drawList(); else later = true; return; } later = false;
  const e = document.activeElement, fid = root.contains(e) ? e.id : '', key = root.contains(e) ? e.dataset?.a : '', sel = fid && e.matches('input') && e.type !== 'time' ? [e.selectionStart, e.selectionEnd] : null, scroll = root.querySelector('.bd')?.scrollTop || 0, sh = root.querySelector('.sheet>div')?.scrollTop || 0, wasV = root.dataset.v || '';
  const h = full();
  if (root._h === h) return; root._h = h; const vid = root.querySelector('video'); root.innerHTML = h; const slot = root.querySelector('video'); if (vid && slot && vid.srcObject) { slot.replaceWith(vid); vid.play().catch(() => { }); }
  for (const i of root.querySelectorAll('input[id],select[id]')) if (i.type !== 'file' && i.id in ui.F && i.value !== String(ui.F[i.id])) i.value = ui.F[i.id];
  const b = root.querySelector('.bd'); if (b && wasV === (ui.v || '')) b.scrollTop = scroll; root.dataset.v = ui.v || ''; const s = root.querySelector('.sheet>div'); if (s) s.scrollTop = sh;
  const f = fid ? document.getElementById(fid) : key ? root.querySelector(`[data-a="${CSS.escape(key)}"]`) : null; if (f) { f.focus({ preventScroll: true }); if (sel && f.setSelectionRange) try { f.setSelectionRange(...sel); } catch { } }
}
/* ---------- sign in and sign up ---------- */
const helpTel = () => ui.help ? `<a href="tel:${E(ui.help)}">${T('Call Udane')}: ${E(ui.help)}</a>` : '';
const WHO = { shop: 'Udane for shops', order: 'Order from the shop near you', ride: 'Udane delivery partner', admin: 'Udane admin' };
function login() {
  if (ui.forgot && app === 'admin') return `<form class="login" data-f="adminpin"><div class="mark">UDANE.</div><h1>Make a new admin PIN</h1><p class="sm">Use the SETUP_KEY from your Railway variables and the number of your admin account.</p>${inp('l-key', 'Setup key from your server', { pin: 0 })}${inp('l-phone', 'Mobile number', { tel: 1, max: 16, auto: 'tel' })}${inp('l-pin', 'New PIN, 6 to 8 numbers', { pin: 1, auto: 'new-password' })}<button class="go" type="submit">Save and sign in</button><button type="button" data-a="forgot|">Go back</button></form>`;
  const n = ui.join, a = app, setup = a === 'admin' && ui.setup, more = n || setup;
  return `<form class="login" data-f="${more ? 'join' : 'in'}"><div class="row"><div class="mark">UDANE.</div><span class="x"></span>${a !== 'admin' ? `<button type="button" data-a="lang">${ui.lang === 'ml' ? 'English' : 'മലയാളം'}</button>` : ''}</div><h1>${T(WHO[a])}</h1>${ui.net ? '' : `<p class="card warn">${T('No network. Try again when it is back.')}</p>`}
  ${a === 'admin' ? '' : `<div class="two seg"><button type="button" class="${n ? '' : 'on'}" data-a="mode|" aria-pressed="${!n}">${T('Sign in')}</button><button type="button" class="${n ? 'on' : ''}" data-a="mode|1" aria-pressed="${!!n}">${T('New account')}</button></div>`}
  ${setup ? inp('l-key', 'Setup key from your server') : ''}${more ? inp('l-name', T('Your name'), { auto: 'name', max: 50 }) : ''}${n && a === 'shop' ? inp('l-shop', T('Shop name'), { max: 60 }) + inp('l-place', T('Where is the shop?'), { ph: T('Road and landmark'), max: 120 }) + `<button type="button" class="${ui.at ? 'line' : ''}" data-a="here">${ui.at ? '✓ ' + T('Shop location saved') : T('I am in the shop now: save its location')}</button>` : ''}
  ${inp('l-phone', T('Mobile number'), { tel: 1, max: 16, auto: 'tel', ph: '98765 43210' })}${inp('l-pin', more ? T('Choose a PIN, {0} to 8 numbers', a === 'admin' ? 6 : 4) : T('PIN'), { pin: 1, auto: more ? 'new-password' : 'current-password' })}
  <button class="go" type="submit">${more ? T('Create account') : T('Sign in')}</button><p class="sm">${more ? (a === 'order' ? T('Your name, number and address are used only to deliver your orders.') + ` <a href="/privacy">${T('Privacy')}</a>` : a === 'admin' ? '' : T('Udane checks every new account before online orders start.')) : a === 'admin' ? '' : T('Forgot your PIN? Call Udane for a new one.')} ${a === 'admin' ? '' : helpTel()}</p>${a === 'admin' && !setup ? '<button type="button" data-a="forgot|1">Forgot your PIN?</button>' : ''}</form>`;
}
export const getPlace = () => new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }), () => no(Error(T('Location is off. Allow it in the phone settings and try again.'))), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }) : no(Error(T('Location is off. Allow it in the phone settings and try again.'))));
const base = {
  lang: () => { ui.lang = ui.lang === 'ml' ? 'en' : 'ml'; keep.set('lang_' + app, ui.lang); document.documentElement.lang = ui.lang; }, mode: m => { ui.join = m; }, forgot: v => { ui.forgot = v; ui.F['l-pin'] = ui.F['l-key'] = ''; }, here: async () => { ui.at = await getPlace(); }, close: () => { ui.sheet = null; },
  sure: (...k) => { const key = ui.sure = k.join('|'); setTimeout(() => { if (ui.sure === key) { ui.sure = ''; draw(); } }, 5000); },
  out: async () => { const s = await sub().catch(() => null); await call('out', { endpoint: s?.endpoint }); signedOut(); }, pinsheet: () => { ui.F['p-old'] = ui.F['p-new'] = ''; ui.sheet = 'pin'; }, pinok: async () => { await act('pin', { old: ui.F['p-old'], pin: ui.F['p-new'] }); ui.sheet = null; ui.F['p-old'] = ui.F['p-new'] = ''; toast(T('PIN changed')); },
  alerts: async () => { if (!('PushManager' in window)) throw Error(T('This phone’s browser cannot show alerts. Use Chrome.')); if (await Notification.requestPermission() !== 'granted') throw Error(T('Alerts are blocked. Allow notifications for this site in Chrome settings.')); const r = await navigator.serviceWorker.ready, s = await r.pushManager.getSubscription() || await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapid }); await act('push', { sub: s.toJSON() }); keep.set(app + '_push', 1); await act('pushtest'); toast(T('Alerts are on. A test alert is coming.')); },
};
const sub = async () => (await navigator.serviceWorker?.getRegistration())?.pushManager.getSubscription();
export const alertsCard = () => 'Notification' in window && Notification.permission === 'granted' && keep.get(app + '_push') ? '' : `<div class="card warn"><b>${T('Turn on alerts')}</b><span>${T('So this phone tells you even when Udane is closed.')}</span><button class="go" data-a="alerts">${T('Turn on alerts')}</button></div>`;
export const account = () => `<div class="card"><div><b>${E(ui.me.name)}</b><div class="sm">${E(ui.me.phone)}</div></div>${app !== 'admin' && ui.help ? `<a class="btn line" href="tel:${E(ui.help)}">${T('Call Udane')}</a>` : ''}<div class="chips"><button data-a="alerts">${T('Test alerts')}</button>${app === 'admin' ? '' : `<button data-a="lang">${ui.lang === 'ml' ? 'English' : 'മലയാളം'}</button>`}<button data-a="pinsheet">${T('Change PIN')}</button><button data-a="leave">${T('Sign out')}</button></div></div>`;
export const pinSheet = () => ui.sheet === 'pin' ? sheet(`<h2>${T('Change PIN')}</h2>${inp('p-old', T('Old PIN'), { pin: 1 })}${inp('p-new', T('New PIN'), { pin: 1, auto: 'new-password' })}<button class="go" data-a="pinok">${T('Save')}</button><button data-a="close">${T('Go back')}</button>`) : '';
/* ---------- start ---------- */
const running = new Set();
export async function start(o) {
  app = o.app; view = o.view; acts = { ...base, leave: base.out, ...o.acts }; params = o.params || params; onData = o.onData || onData; root = document.getElementById('app'); ui.lang = keep.get('lang_' + app, 'en'); document.documentElement.lang = ui.lang; ui.me = keep.get(app + '_me', null); ui.data = ui.me && keep.get(app + '_data', null);
  const go = async (key, f) => { if (running.has(key)) return; running.add(key); try { await f(); } catch (e) { toast(e.message || T('Something went wrong. Try again.')); } finally { running.delete(key); draw(true); } };
  const slide = async el => { const [f, ...a] = el.dataset.sw.split('|'); await go(el.dataset.sw, () => acts[f](...a)); if (el.isConnected) { el.classList.add('back'); el.style.setProperty('--x', '0px'); } };
  let sw = null; root.addEventListener('pointerdown', e => { const el = e.target.closest('.sw'); if (!el || el.getAttribute('aria-disabled') === 'true') return; sw = { el, x: e.clientX, d: 0, max: el.clientWidth - 64 }; el.classList.remove('back', 'nudge'); el.setPointerCapture?.(e.pointerId); });
  root.addEventListener('pointermove', e => { if (sw) { sw.d = Math.max(0, Math.min(sw.max, e.clientX - sw.x)); sw.el.style.setProperty('--x', sw.d + 'px'); } });
  for (const k of ['pointerup', 'pointercancel']) root.addEventListener(k, () => { if (!sw) return; const { el, d, max } = sw; sw = null; if (k === 'pointerup' && d > max * .8) { el.style.setProperty('--x', max + 'px'); slide(el); } else { el.classList.add('back'); el.style.setProperty('--x', '0px'); if (d < 8) { el.classList.add('nudge'); setTimeout(() => el.classList.remove('nudge'), 600); } } });
  root.addEventListener('keydown', e => { const el = e.target.closest?.('.sw'); if (el && (e.key === 'Enter' || e.key === ' ') && el.getAttribute('aria-disabled') !== 'true') { e.preventDefault(); slide(el); } });
  root.addEventListener('click', e => { const s = e.target.closest('.sw'); if (s && e.detail === 0 && !e.pointerType && s.getAttribute('aria-disabled') !== 'true') return slide(s); const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; const [f, ...a] = b.dataset.a.split('|'); if (f !== 'sure') setTimeout(() => { if (ui.sure === b.dataset.a) ui.sure = ''; }, 0); go(b.dataset.a, async () => { if (!acts[f]) return; const r = acts[f](...a); if (r?.then) { b.disabled = true; try { await r; } finally { b.disabled = false; } } }); });
  root.addEventListener('submit', e => { e.preventDefault(); const k = e.target.dataset.f, F = ui.F; go(k, async () => { if (acts[k]) return acts[k](); const r = await call(k, { phone: F['l-phone'], pin: F['l-pin'], name: F['l-name'], shop: F['l-shop'], place: F['l-place'], key: F['l-key'], ...(ui.at || {}) }); ui.F = {}; ui.join = ui.forgot = ''; ui.me = r.me; keep.set(app + '_me', r.me); document.activeElement?.blur?.(); navigator.storage?.persist?.(); await refresh(); startLive(); }); });
  root.addEventListener('input', e => { if (e.target.id && e.target.type !== 'file') { ui.F[e.target.id] = e.target.value; if (e.target.hasAttribute('data-live')) draw(); } }); root.addEventListener('change', e => { const k = e.target.dataset.c; if (k) go(k + e.target.id, () => acts[k](e.target.dataset.k, e.target.value, e.target)); });
  root.addEventListener('focusout', () => setTimeout(() => { if (later) draw(); }, 50)); addEventListener('pointerdown', () => { down = true; }, true); for (const k of ['pointerup', 'pointercancel']) addEventListener(k, () => { down = false; setTimeout(() => { if (later) draw(); }, 80); }, true); addEventListener('online', () => refresh()); addEventListener('offline', () => { ui.net = false; draw(); }); document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); if (ui.me && es?.readyState === 2) startLive(); } });
  draw(); navigator.serviceWorker?.register('/sw.js').catch(() => { }); setInterval(() => { if (!document.hidden) { refresh(); if (ui.me && (!es || es.readyState === 2)) startLive(); } }, 20000);
  call('hello').then(h => { vapid = h.push; ui.help = h.help; ui.setup = h.setup; draw(); }).catch(() => { }); if (ui.me) { await refresh(); if (ui.me) startLive(); if (ui.data) onData(ui.data); }
}
/* ---------- sound for a new order ---------- */
let ac; addEventListener('pointerdown', () => { try { ac ??= new AudioContext(); ac.resume(); } catch { } }, { passive: true });
export const ring = () => { navigator.vibrate?.([300, 120, 300]); if (!ac) return; try { [0, .2, .4].forEach((d, i) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = [660, 880, 1040][i]; g.gain.value = .25; o.connect(g).connect(ac.destination); o.start(ac.currentTime + d); o.stop(ac.currentTime + d + .17); }); } catch { } };
