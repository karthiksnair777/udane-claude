/* Udane server. One process, one SQLite file. Every rule about stock, money and orders is enforced here, not in the phone. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as webpush from 'web-push';
import QR from 'qrcode';
import CATALOGUE from './catalogue.js';
import { knownPhoto, searchWords } from './photos.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), DATA = process.env.DATA_DIR || path.join(HERE, 'data'), PORT = process.env.PORT || 3000;
fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'udane.db'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shops(id TEXT PRIMARY KEY, name TEXT, place TEXT, phone TEXT, lat REAL, lng REAL, upi TEXT DEFAULT '', opens TEXT DEFAULT '08:00', closes TEXT DEFAULT '20:00', state TEXT DEFAULT '', closed INTEGER DEFAULT 0, at INTEGER);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, role TEXT, phone TEXT, name TEXT, pin TEXT, shop TEXT REFERENCES shops(id), state TEXT DEFAULT '', off INTEGER DEFAULT 0, at INTEGER, UNIQUE(role,phone));
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT REFERENCES users(id), at INTEGER);
CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, name TEXT, ml TEXT, find TEXT, unit TEXT, price REAL);
CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, shop TEXT REFERENCES shops(id), prod TEXT REFERENCES products(id), name TEXT, ml TEXT, unit TEXT, price REAL, barcode TEXT DEFAULT '', low REAL DEFAULT 0, off INTEGER DEFAULT 0, gone INTEGER DEFAULT 0, at INTEGER);
CREATE TABLE IF NOT EXISTS moves(id INTEGER PRIMARY KEY, item TEXT REFERENCES items(id), qty REAL, why TEXT, ref TEXT, who TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS moves_item ON moves(item);
CREATE TABLE IF NOT EXISTS bills(id TEXT PRIMARY KEY, shop TEXT REFERENCES shops(id), method TEXT, name TEXT, total REAL, lines TEXT, at INTEGER, saved INTEGER, who TEXT, offline INTEGER, void INTEGER DEFAULT 0, void_why TEXT, void_by TEXT, void_at INTEGER);
CREATE INDEX IF NOT EXISTS bills_shop ON bills(shop,at);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, g TEXT, no TEXT, shop TEXT, customer TEXT, name TEXT, phone TEXT, place TEXT, lat REAL, lng REAL, lines TEXT, total REAL, fee REAL, status TEXT, pay TEXT DEFAULT '', pcode TEXT, ccode TEXT, rider TEXT, tried TEXT DEFAULT '[]', cash_back INTEGER DEFAULT 0, fee_back INTEGER DEFAULT 0, shop_paid INTEGER DEFAULT 0, failed TEXT DEFAULT '', at INTEGER, changed INTEGER, events TEXT);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status); CREATE INDEX IF NOT EXISTS orders_shop ON orders(shop,at); CREATE INDEX IF NOT EXISTS orders_cust ON orders(customer,at);
CREATE TABLE IF NOT EXISTS push(endpoint TEXT PRIMARY KEY, user TEXT REFERENCES users(id), sub TEXT);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY, t INTEGER, by TEXT, who TEXT, text TEXT);`);
for (const [t, c, d] of [['items', 'photo', "TEXT DEFAULT ''"], ['items', 'photo_try', 'INTEGER DEFAULT 0'], ['items', 'photo_by', "TEXT DEFAULT ''"], ['orders', 'want', "TEXT DEFAULT 'cash'"]]) if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`);
const PHOTOS = path.join(DATA, 'photos'); fs.mkdirSync(PHOTOS, { recursive: true });
const cache = new Map(), Q = s => cache.get(s) || cache.set(s, db.prepare(s)).get(s);
const one = (s, ...a) => Q(s).get(...a), all = (s, ...a) => Q(s).all(...a), run = (s, ...a) => Q(s).run(...a);
const tx = f => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
const setting = (k, d) => { const r = one('SELECT v FROM settings WHERE k=?', k); return r ? JSON.parse(r.v) : d; }, setSetting = (k, v) => run('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v));
for (const c of CATALOGUE) run('INSERT OR IGNORE INTO products(id,name,ml,find,unit,price) VALUES(?,?,?,?,?,NULL)', c.id, c.name, c.ml, c.find, c.unit);

/* ---------- small helpers ---------- */
class Bad extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
const now = () => Date.now(), id = p => p + now().toString(36) + randomBytes(5).toString('hex'), r2 = n => Math.round((n + Number.EPSILON) * 100) / 100, r3 = n => Math.round(n * 1000) / 1000;
const txt = (v, what, max = 80, min = 1) => { const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' '); if (s.length < min) throw new Bad(what); return s.slice(0, max); };
const num = (v, what, lo, hi) => { const n = typeof v === 'number' ? v : String(v ?? '').trim() === '' ? NaN : Number(v); if (!Number.isFinite(n) || n < lo || n > hi) throw new Bad(what); return n; };
const qtyOk = (v, unit) => { const n = r3(num(v, 'Enter how many.', 0.001, 10000)); if (unit !== 'kg' && !Number.isInteger(n)) throw new Bad('This item is sold in whole numbers.'); return n; };
const phoneOk = v => { const p = String(v ?? '').replace(/[\s-]/g, '').replace(/^(\+91|0)/, ''); if (!/^[6-9]\d{9}$/.test(p)) throw new Bad('Enter a 10-digit mobile number.'); return p; };
const code4 = () => String(randomInt(1000, 10000)), sha = s => createHash('sha256').update(s).digest('hex');
const pinHash = p => { const s = randomBytes(16); return s.toString('hex') + ':' + scryptSync(p, s, 32).toString('hex'); };
const pinSame = (p, h) => { const [s, k] = h.split(':'); return timingSafeEqual(scryptSync(p, Buffer.from(s, 'hex'), 32), Buffer.from(k, 'hex')); };
const pinOk = (v, role) => { const p = String(v ?? ''); const n = role === 'admin' ? 6 : 4; if (!new RegExp(`^\\d{${n},8}$`).test(p)) throw new Bad(`Choose a PIN of ${n} to 8 numbers.`); if (/^(\d)\1+$/.test(p) || '0123456789'.includes(p)) throw new Bad('That PIN is too easy to guess. Choose another.'); return p; };
const loc = (lat, lng) => { if (lat == null || lng == null) return [null, null]; const a = Number(lat), b = Number(lng); return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? [a, b] : [null, null]; };
const log = (by, who, text) => run('INSERT INTO log(t,by,who,text) VALUES(?,?,?,?)', now(), by, who || '', text);
/* Too many wrong tries: wait. Kept in memory, which is enough for one server. */
const tries = new Map();
const guard = (key, max = 5, mins = 15) => { const t = tries.get(key); if (t && t.until > now() && t.n >= max) throw new Bad(`Too many wrong tries. Wait ${Math.ceil((t.until - now()) / 6e4)} minutes.`, 429); return { miss() { const x = tries.get(key); tries.set(key, { n: (x && x.until > now() ? x.n : 0) + 1, until: now() + mins * 6e4 }); }, ok() { tries.delete(key); } }; };
setInterval(() => { for (const [k, v] of tries) if (v.until < now()) tries.delete(k); }, 6e5).unref();

/* ---------- alerts ---------- */
let vapid = setting('vapid'); if (!vapid) { vapid = webpush.generateVAPIDKeys(); setSetting('vapid', vapid); }
const EMAIL = String(process.env.CONTACT || '').trim().replace(/^mailto:/, ''), MAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]+$/i.test(EMAIL) ? EMAIL : '';
webpush.setVapidDetails('mailto:' + (MAIL || 'admin@example.com'), vapid.publicKey, vapid.privateKey);
function alertTo(users, title, body, url) {
  for (const u of users) for (const s of all('SELECT * FROM push WHERE user=?', u.id))
    webpush.sendNotification(JSON.parse(s.sub), JSON.stringify({ title, body, url }), { TTL: 900, urgency: 'high', timeout: 10000 }).catch(e => { if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push WHERE endpoint=?', s.endpoint); });
}
const staff = shop => all("SELECT id FROM users WHERE role='shop' AND shop=?", shop), admins = () => all("SELECT id FROM users WHERE role='admin'"), freeRiders = () => all("SELECT id FROM users WHERE role='rider' AND state='' AND off=0");
const live = new Set(); let soon;
const changed = () => { clearTimeout(soon); soon = setTimeout(() => { for (const r of live) r.write('data: x\n\n'); }, 60); };
setInterval(() => { for (const r of live) r.write(': hi\n\n'); }, 25000).unref();

/* ---------- stock: a list of movements, never a typed-over number ---------- */
const stock = item => r3(one('SELECT COALESCE(SUM(qty),0) n FROM moves WHERE item=?', item).n);
const moveStock = (item, qty, why, ref, who) => run('INSERT INTO moves(item,qty,why,ref,who,at) VALUES(?,?,?,?,?,?)', item, r3(qty), why, ref || '', who || '', now());
/* Loose items are charged in whole rupees, as at a counter. */
const sum = ls => r2(ls.reduce((t, l) => t + (l.unit === 'kg' ? Math.round(l.price * l.qty) : r2(l.price * l.qty)), 0));

/* ---------- which shop gets an order ---------- */
const S = () => ({ base: 20, upto: 10, step: 5, extra: 10, reach: 5, upi: '', help: '', ...setting('udane', {}) });
const dist = (s, c) => { if (s.lat == null || c.lat == null) return null; const r = Math.PI / 180, a = Math.sin((c.lat - s.lat) * r / 2) ** 2 + Math.cos(s.lat * r) * Math.cos(c.lat * r) * Math.sin((c.lng - s.lng) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(a)); };
const openNow = s => { if (s.opens === s.closes) return true; const t = new Date(now() + 198e5).toISOString().slice(11, 16); return s.opens < s.closes ? t >= s.opens && t < s.closes : t >= s.opens || t < s.closes; };
const near = (c, skip = []) => { const R = S().reach; return all("SELECT * FROM shops WHERE state='' AND closed=0").filter(s => openNow(s) && !skip.includes(s.id)).map(s => ({ ...s, d: dist(s, c) })).filter(s => s.d == null || s.d <= R).sort((a, b) => (a.d ?? 1e9) - (b.d ?? 1e9)); };
const sells = (shop, prod, qty) => all('SELECT * FROM items WHERE shop=? AND prod=? AND off=0 AND gone=0', shop, prod).find(i => stock(i.id) >= qty);
/* One online price for a product in every shop: the one Udane set, or the lowest shop price until Udane sets one. */
const online = prod => one('SELECT price p FROM products WHERE id=?', prod)?.p ?? one("SELECT MIN(i.price) p FROM items i JOIN shops s ON s.id=i.shop WHERE i.prod=? AND i.gone=0 AND s.state=''", prod)?.p ?? null;
function assign(want, c, skip) {
  const shops = near(c, skip), mk = (s, ws) => ({ shop: s.id, name: s.name, d: s.d, lines: ws.map(w => { const i = sells(s.id, w.prod, w.qty); return { item: i.id, prod: w.prod, name: i.name, ml: i.ml, unit: i.unit, price: w.price ?? online(w.prod), qty: w.qty }; }) });
  const whole = want.length && shops.find(s => want.every(w => sells(s.id, w.prod, w.qty))); if (whole) return { parts: [mk(whole, want)], missing: [] };
  let left = [...want]; const parts = [];
  while (left.length) { let best, n = 0; for (const s of shops) { const k = left.filter(w => sells(s.id, w.prod, w.qty)).length; if (k > n) { best = s; n = k; } } if (!best) break; const got = left.filter(w => sells(best.id, w.prod, w.qty)); parts.push(mk(best, got)); left = left.filter(w => !got.includes(w)); }
  return { parts, missing: left };
}
const kgOf = l => { if (l.unit === 'kg') return l.qty; const m = /([\d.]+)\s*(kg|g|ml|l)\b/i.exec(l.name); return l.qty * (m ? +m[1] / (/^(g|ml)$/i.test(m[2]) ? 1000 : 1) : .3); };
const weight = ls => ls.reduce((t, l) => t + kgOf(l), 0), feeFor = ls => { const s = S(); return s.base + s.extra * Math.max(0, Math.ceil((weight(ls) - s.upto) / s.step - 1e-9)); };
const kmT = d => d == null ? '' : `, ${d.toFixed(1)} km away`;

/* ---------- product photos: small files next to the database ---------- */
function savePhoto(item, buf, by = null) {
  const ext = buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.subarray(0, 4).toString('hex') === '89504e47' ? 'png' : buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : ''; if (!ext || buf.length > 250000) throw new Bad('This photo could not be used. Try another one.');
  const f = randomBytes(12).toString('hex') + '.' + ext, was = one('SELECT photo p FROM items WHERE id=?', item)?.p; fs.writeFileSync(path.join(PHOTOS, f), buf); run('UPDATE items SET photo=?,photo_by=? WHERE id=?', f, by ? JSON.stringify(by) : '', item); if (was) fs.rm(path.join(PHOTOS, was), { force: true }, () => { });
}
/* Real photos from two free libraries, both with credit: packets from Open Food Facts (by barcode or name), loose goods from Wikimedia Commons (photos.js). One at a time and slowly, as they ask. */
const OFF = process.env.OFF_URL || 'https://world.openfoodfacts.org', FIND = process.env.OFF_URL || 'https://search.openfoodfacts.org', WIKI = process.env.WIKI_URL || 'https://commons.wikimedia.org', hunt = []; let hunting = false;
const AGENT = { 'user-agent': `Udane/1.0 (https://${process.env.RAILWAY_PUBLIC_DOMAIN || 'udane-claude-production.up.railway.app'}; ${MAIL || 'grocery pilot, Kerala'})` }, ask = (u, x = {}) => fetch(u, { headers: AGENT, signal: AbortSignal.timeout(12000), ...x });
const photoHost = u => { try { const x = new URL(u); return process.env.OFF_URL ? x.hostname === '127.0.0.1' : x.protocol === 'https:' && /^(images\.open(food|beauty|products|petfood)facts\.org|upload\.wikimedia\.org|thumb\.wikimedia\.org)$/.test(x.hostname); } catch { return false; } };
const plain = h => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&(amp|quot|#0?39|nbsp);/g, (m, k) => ({ amp: '&', quot: '"', nbsp: ' ' }[k] || "'")).replace(/\s+/g, ' ').trim().slice(0, 90);
const offShot = (p, code) => { const u = p?.image_front_url || p?.image_front_small_url; return u && photoHost(u) ? { u, name: plain(Array.isArray(p.product_name) ? p.product_name[0] : p.product_name), by: { who: 'Open Food Facts contributors', lic: 'CC BY-SA 3.0', link: `https://world.openfoodfacts.org/product/${String(code || p.code || '').replace(/\D/g, '')}` } } : null; };
async function wiki(q) {
  const r = await ask(`${WIKI}/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url%7Cextmetadata%7Cmime&iiurlwidth=500&iiextmetadatafilter=LicenseShortName%7CArtist&${q}`); if (!r.ok) throw Error('wiki ' + r.status);
  return Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0)).map(p => { const i = p.imageinfo?.[0], u = i?.thumburl; return u && /^image\/(jpeg|png|webp)$/.test(i.mime) && photoHost(u) ? { u, name: plain(p.title.replace(/^File:|\.\w+$/g, '')), by: { who: plain(i.extmetadata?.Artist?.value) || 'Unknown', lic: plain(i.extmetadata?.LicenseShortName?.value), link: String(i.descriptionurl || '').startsWith('https://commons.wikimedia.org/') ? i.descriptionurl : 'https://commons.wikimedia.org/' } } : null; }).filter(Boolean);
}
async function grab(iid, shot, force) { const g = await ask(shot.u, { redirect: 'error' }); if (!g.ok) throw Error('photo ' + g.status); const b = Buffer.from(await g.arrayBuffer()), i = one('SELECT photo p FROM items WHERE id=? AND gone=0', iid); if (i && (force || !i.p)) savePhoto(iid, b, shot.by); }
async function findPhotos() {
  if (hunting) return; hunting = true;
  try { while (hunt.length) { const h = hunt.shift(); hunt.now = 1; let answered = false;
    try {
      if (h.shot) await grab(h.id, h.shot, true);
      else {
        if (h.barcode.length >= 8) { const r = await ask(`${OFF}/api/v2/product/${h.barcode}.json?product_type=all&fields=product_name,image_front_small_url,image_front_url`); answered = r.ok || r.status === 404; const s = r.ok ? offShot((await r.json()).product, h.barcode) : null; if (s) await grab(h.id, s); }
        const f = one('SELECT photo p FROM items WHERE id=?', h.id)?.p ? '' : knownPhoto(h.name, h.ml); if (f) { const [s] = await wiki('titles=' + encodeURIComponent('File:' + f)); answered = true; if (s) await grab(h.id, s); }
      }
    } catch (e) { console.error('photo', h.name, e.message); }
    if (answered) run('UPDATE items SET photo_try=? WHERE id=?', now(), h.id); hunt.now = 0; changed(); if (hunt.length) await new Promise(r => setTimeout(r, +process.env.OFF_WAIT || 1200)); } } finally { hunt.now = 0; hunting = false; }
}
/* Items that can be looked up without asking anyone: a barcode not tried this week, or common goods we know a photo of. */
const lookup = (shop, auto) => { const ls = all("SELECT id,name,ml,barcode,photo_try t FROM items WHERE shop=? AND gone=0 AND photo=''", shop).filter(i => !hunt.some(h => h.id === i.id) && (auto ? !i.t && (i.barcode.length >= 8 || knownPhoto(i.name, i.ml)) : (i.barcode.length >= 8 && i.t < now() - 7 * DAY) || (knownPhoto(i.name, i.ml) && i.t < now() - 6e4))); hunt.push(...ls); if (ls.length) setTimeout(findPhotos, 0); return ls.length; };
/* The shop searches by name and taps the photo it wants. Only photos from that search can be used. */
const seeks = new Map();
async function seek(u, q) {
  q = plain(q).slice(0, 60); if (q.length < 2) throw new Bad('Type the item name.'); const was = seeks.get(u.id) || { n: 0, at: now() }; if (now() - was.at > 6e5) { was.n = 0; was.at = now(); } if (++was.n > 40) throw new Bad('Too many searches. Wait a few minutes.', 429); seeks.set(u.id, was);
  const words = searchWords(q) || q, packs = async w => { const r = await ask(`${FIND}/search?q=${encodeURIComponent(w.replace(/[^\p{L}\p{M}\p{N} ]/gu, ' '))}&page_size=16&fields=code,product_name,image_front_url`); if (!r.ok) throw Error('off ' + r.status); return ((await r.json()).hits || []).map(p => offShot(p)).filter(Boolean).slice(0, 8); };
  const [a, b] = await Promise.allSettled([packs(words), wiki('generator=search&gsrnamespace=6&gsrlimit=10&gsrsearch=' + encodeURIComponent(words + ' filetype:bitmap'))]); if (a.reason) console.error('seek', a.reason.message); if (b.reason) console.error('seek', b.reason.message);
  if (a.reason && b.reason) throw new Bad('Photos could not be searched now. Try again in a minute.', 503); was.key = randomBytes(6).toString('hex'); was.list = [...(a.value || []), ...(b.value || []).slice(0, 8)]; return { key: was.key, list: was.list.map(x => ({ u: x.u, name: x.name })) };
}
const withPhoto = ls => ls.map(l => ({ ...l, photo: l.item ? one('SELECT photo p FROM items WHERE id=?', l.item)?.p || '' : '' }));
const upiLink = (upi, name, amt, note) => `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(name)}&am=${Number(amt).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;

/* ---------- orders ---------- */
const HELD = ['packing', 'ready', 'out', 'returning', 'done'], OPEN = ['placed', 'changed', 'packing', 'ready', 'out', 'returning'];
const load = oid => { const o = one('SELECT * FROM orders WHERE id=?', String(oid)); if (!o) throw new Bad('This order is not here any more.', 404); return full(o); };
const full = o => ({ ...o, lines: JSON.parse(o.lines), events: JSON.parse(o.events), tried: JSON.parse(o.tried) });
const shopOf = sid => one('SELECT * FROM shops WHERE id=?', sid), userOf = uid => uid ? one('SELECT * FROM users WHERE id=?', uid) : null;
function save(o, by, who, text, patch) {
  const was = HELD.includes(o.status), n = { ...o, ...patch }, is = HELD.includes(n.status);
  if (was && (!is || n.shop !== o.shop)) for (const l of o.lines) if (l.qty) moveStock(l.item, l.qty, 'Order cancelled', o.id, who);
  if (is && (!was || n.shop !== o.shop)) for (const l of n.lines) if (l.qty) { const i = one('SELECT * FROM items WHERE id=?', l.item), have = i && !i.gone ? stock(i.id) : 0; if (have < l.qty) throw new Bad(`Only ${Math.max(0, have)} of ${l.name} left. Mark it as missing.`); moveStock(l.item, -l.qty, 'Online order', o.id, who); }
  n.events = [...o.events, { t: now(), by, who: who || '', text }]; n.changed = now();
  run('UPDATE orders SET shop=?,lines=?,total=?,fee=?,status=?,pay=?,pcode=?,rider=?,tried=?,cash_back=?,fee_back=?,shop_paid=?,failed=?,changed=?,events=? WHERE id=?', n.shop, JSON.stringify(n.lines), n.total, n.fee, n.status, n.pay, n.pcode, n.rider, JSON.stringify(n.tried), n.cash_back, n.fee_back, n.shop_paid, n.failed, n.changed, JSON.stringify(n.events), o.id);
  return n;
}
const must = (o, ...st) => { if (!st.includes(o.status)) throw new Bad('This order has already changed. See its new status.', 409); return o; };
const tellCustomer = (o, title, body) => alertTo([{ id: o.customer }], title, body, '/order/');
const tellShop = o => alertTo(staff(o.shop), 'New order ' + o.no, `₹${o.total}. Open Udane to accept it.`, '/shop/');
function insertOrder(o) { run('INSERT INTO orders(id,g,no,shop,customer,name,phone,place,lat,lng,lines,total,fee,status,pcode,ccode,tried,at,changed,events,want) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', o.id, o.g, o.no, o.shop, o.customer, o.name, o.phone, o.place, o.lat, o.lng, JSON.stringify(o.lines), sum(o.lines), o.fee, 'placed', code4(), o.ccode, JSON.stringify(o.tried || []), now(), now(), JSON.stringify([o.event]), o.want === 'upi' ? 'upi' : 'cash'); tellShop({ ...o, total: sum(o.lines) }); }
/* A shop cannot supply it: try the next nearest shop before telling the customer. */
function passOn(o, by, who, why, end, keepIfNone) {
  const tried = [...o.tried, o.shop], ls = o.lines.filter(l => l.qty), r = assign(ls.map(l => ({ prod: l.prod, qty: l.qty, price: l.price })), o, tried);
  if (r.parts.length !== 1 || r.missing.length) { if (keepIfNone) throw new Bad('No other open shop has everything. The order stays where it is.'); const n = save(o, by, who, `${why}. No other shop has everything`, { status: end, tried, rider: null }); tellCustomer(o, `Order ${o.no} could not be supplied`, 'No shop near you has everything now. You have paid nothing.'); return n; }
  const p = r.parts[0], n = save(o, by, who, `${why}. Sent to ${p.name}${kmT(p.d)}`, { status: 'placed', shop: p.shop, lines: p.lines, total: sum(p.lines), tried, rider: null, pcode: code4() }); tellShop(n); return n;
}
const shopName = s => shopOf(s)?.name || 'Shop';
function tidy() {
  let any = false;
  for (const raw of all("SELECT * FROM orders WHERE status IN('placed','changed')")) { const o = full(raw), m = (now() - o.changed) / 6e4;
    try { if (o.status === 'placed' && m > LIMIT.placed) { any = true; tx(() => passOn(o, 'System', '', `${shopName(o.shop)} did not reply in ${LIMIT.placed} minutes`, 'expired')); alertTo(admins(), 'Shop did not reply', `Order ${o.no}, ${shopName(o.shop)}`, '/admin/'); }
      else if (o.status === 'changed' && m > LIMIT.changed) { any = true; tx(() => save(o, 'System', '', `The change was not approved in ${LIMIT.changed} minutes`, { status: 'expired' })); tellCustomer(o, `Order ${o.no} closed`, 'The change was not approved in time.'); } } catch (e) { console.error('tidy', e.message); } }
  if (any) changed();
}
const LIMIT = { placed: +process.env.PLACED_MIN || 10, changed: 15 };
setInterval(tidy, +process.env.TIDY_MS || 15000).unref();

/* ---------- what each app may ask for ---------- */
const mineShop = u => { const s = shopOf(u.shop); if (!s) throw new Bad('Shop not found.', 404); return s; };
const shopOrder = (u, oid) => { const o = load(oid); if (o.shop !== u.shop) throw new Bad('This order has moved to another shop.', 409); return o; };
const myItem = (u, iid) => { const i = one('SELECT * FROM items WHERE id=? AND shop=? AND gone=0', String(iid), u.shop); if (!i) throw new Bad('Item not found.', 404); return i; };
const riderOrder = (u, oid) => { const o = load(oid); if (o.rider !== u.id) throw new Bad('This job is not yours.', 403); return o; };
const active = u => { if (u.state) throw new Bad('Udane has not approved this account.', 403); };
const checkCode = (o, kind, given, want) => { const g = guard(kind + o.id, 5, 10), v = String(given ?? '').trim(); if (!v) throw new Bad('Enter the 4-digit code first.'); if (v !== want) { g.miss(); throw new Bad('That code does not match.'); } g.ok(); };
const OUT = ['Damaged', 'Expired', 'Used at home', 'Missing', 'Count correction'], IN = ['New stock', 'Count correction'], VOID = ['Wrong item or amount', 'Customer returned it', 'Made by mistake', 'Undone right after billing'], STOP = ['Item damaged or missing', 'Shop is closing', 'Too busy'], FAIL = ['Nobody home', 'Could not find the house', 'Phone not answered', 'Customer refused'];
const pick = (list, v) => { if (!list.includes(v)) throw new Bad('Choose a reason.'); return v; };
const upiOk = v => { const s = String(v ?? '').trim(); if (s && !/^[A-Za-z0-9._-]{2,80}@[A-Za-z0-9.-]{2,40}$/.test(s)) throw new Bad('That UPI ID does not look right. Example: name@okbank'); return s; };
const hour = v => { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) throw new Bad('Choose the opening and closing time.'); return v; };
function saveItem(u, d) {
  const price = r2(num(d.price, 'Enter the price.', 0.01, 1e6)), barcode = String(d.barcode || '').replace(/\D/g, '').slice(0, 14), low = d.low === '' || d.low == null ? 0 : num(d.low, 'Check the low stock number.', 0, 1e5);
  if (barcode) { const b = one('SELECT name FROM items WHERE shop=? AND barcode=? AND gone=0 AND id<>?', u.shop, barcode, d.id || ''); if (b) throw new Bad(`This barcode is already on ${b.name}.`); }
  if (d.id) { const i = myItem(u, d.id), name = txt(d.name, 'Enter the item name.'); run('UPDATE items SET name=?,ml=?,price=?,barcode=?,low=? WHERE id=?', name, txt(d.ml, '', 60, 0), price, barcode, low, i.id); if (i.price !== price) log('Shop', u.name, `${name} at ${shopName(u.shop)}: price ₹${i.price} to ₹${price}`); return i.id; }
  const c = d.prod ? one('SELECT * FROM products WHERE id=?', String(d.prod)) : null, name = c ? c.name : txt(d.name, 'Enter the item name.'), unit = c ? c.unit : d.unit === 'kg' ? 'kg' : 'pc', open = d.open === '' || d.open == null ? NaN : r3(num(d.open, 'Enter how many you have.', 0, 1e5));
  if (Number.isNaN(open)) throw new Bad('Enter how many you have.'); if (unit !== 'kg' && !Number.isInteger(open)) throw new Bad('This item is sold in whole numbers.');
  const same = c || (barcode && one('SELECT p.* FROM items i JOIN products p ON p.id=i.prod WHERE i.barcode=? LIMIT 1', barcode)) || one('SELECT * FROM products WHERE lower(name)=lower(?) AND unit=?', name, unit);
  let prod = same?.id; if (!prod) { prod = id('p'); run('INSERT INTO products(id,name,ml,find,unit,price) VALUES(?,?,?,?,?,NULL)', prod, name, txt(d.ml, '', 60, 0), '', unit); }
  if (one('SELECT 1 x FROM items WHERE shop=? AND prod=? AND gone=0', u.shop, prod)) throw new Bad(`${name} is already in your shop.`);
  const iid = id('i'); run('INSERT INTO items(id,shop,prod,name,ml,unit,price,barcode,low,at) VALUES(?,?,?,?,?,?,?,?,?,?)', iid, u.shop, prod, name, c ? c.ml : txt(d.ml, '', 60, 0), unit, price, barcode, low, now()); if (open) moveStock(iid, open, 'Opening stock', '', u.name); return iid;
}
function newBill(u, d) {
  const bid = txt(d.id, 'Bill has no number.', 60), was = one('SELECT shop FROM bills WHERE id=?', bid); if (was) { if (was.shop !== u.shop) throw new Bad('Bill number is taken.', 409); return { again: true }; }
  if (!['cash', 'upi', 'credit', 'repay'].includes(d.method)) throw new Bad('Choose how it was paid.');
  const name = ['credit', 'repay'].includes(d.method) ? txt(d.name, 'Enter the customer’s name.', 50) : '', lines = []; let total;
  if (d.method === 'repay') { total = r2(num(d.total, 'Enter the amount.', 0.01, 1e6)); }
  else { if (!Array.isArray(d.lines) || !d.lines.length || d.lines.length > 200) throw new Bad('The bill is empty.');
    for (const l of d.lines) { const price = r2(num(l.price, 'Check the price.', 0, 1e6)); if (!l.item) { lines.push({ item: '', name: txt(l.name || 'Other item', '', 60), unit: 'pc', price, qty: 1 }); continue; } const i = one('SELECT * FROM items WHERE id=? AND shop=?', String(l.item), u.shop); if (!i) throw new Bad('Item not found.', 404); lines.push({ item: i.id, name: i.name, ml: i.ml, unit: i.unit, price, qty: qtyOk(l.qty, i.unit) }); } total = sum(lines); }
  const at = Math.min(now(), Math.max(now() - 30 * 864e5, Number(d.at) || now())), v = d.void ? 1 : 0;
  run('INSERT INTO bills(id,shop,method,name,total,lines,at,saved,who,offline,void,void_why,void_by,void_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', bid, u.shop, d.method, name, total, JSON.stringify(lines), at, now(), u.name, d.offline ? 1 : 0, v, v ? VOID[3] : null, v ? u.name : null, v ? now() : null);
  if (!v) for (const l of lines) if (l.item) moveStock(l.item, -l.qty, 'Bill', bid, u.name);
  return {};
}
const owes = shop => all("SELECT name, ROUND(SUM(CASE method WHEN 'credit' THEN total ELSE -total END),2) owe, MAX(at) at FROM bills WHERE shop=? AND void=0 AND method IN('credit','repay') GROUP BY lower(name) HAVING owe<>0 ORDER BY at DESC", shop);

const DO = {
  any: {
    push(u, d) { const s = d.sub; if (!s?.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) throw new Bad('Alerts could not be turned on.'); const h = new URL(s.endpoint).hostname; if (!/(^|\.)(googleapis\.com|mozilla\.com|windows\.com|apple\.com)$/.test(h)) throw new Bad('Alerts could not be turned on.'); run('INSERT INTO push VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user=excluded.user,sub=excluded.sub', s.endpoint, u.id, JSON.stringify(s)); },
    pushtest(u) { alertTo([u], 'Udane alerts are on', 'You will get a message like this when something needs you.', `/${{ shop: 'shop', customer: 'order', rider: 'ride', admin: 'admin' }[u.role]}/`); },
    pin(u, d) { const g = guard('pin' + u.id); if (!pinSame(String(d.old ?? ''), u.pin)) { g.miss(); throw new Bad('The old PIN is not right.'); } run('UPDATE users SET pin=? WHERE id=?', pinHash(pinOk(d.pin, u.role)), u.id); run('DELETE FROM sessions WHERE user=? AND token<>?', u.id, d.token); g.ok(); },
  },
  customer: {
    quote(u, d) { return quote(u, d); },
    place(u, d) {
      const g = txt(d.id, 'Try again.', 60), again = one('SELECT customer FROM orders WHERE g=?', g); if (again) { if (again.customer !== u.id) throw new Bad('Try again.', 409); return { g }; }
      if (one(`SELECT COUNT(*) n FROM orders WHERE customer=? AND status IN('placed','changed','packing','ready','out')`, u.id).n >= 6) throw new Bad('You already have several open orders. Wait for one to finish.');
      const name = txt(d.name, 'Enter your name.', 50), place = txt(d.place, 'Enter your house name and a landmark, so the rider can find you.', 160, 8), [lat, lng] = loc(d.lat, d.lng); if (!place.includes(' ')) throw new Bad('Enter your house name and a landmark, so the rider can find you.');
      const q = quote(u, d); if (!q.parts.length) throw new Bad('Your cart is empty.'); if (q.missing.length) throw new Bad('Something just finished nearby. Check your cart.', 409);
      if (d.total != null && Math.abs(q.total - Number(d.total)) > .001) throw new Bad('The price just changed. Check the new total.', 409);
      const no = 1000 + setting('orders', 0) + 1; setSetting('orders', no - 1000); const cc = code4();
      q.parts.forEach((p, n) => insertOrder({ id: g + (n ? '-' + (n + 1) : ''), g, no: no + (n ? '-' + (n + 1) : ''), shop: p.shop, customer: u.id, name, phone: u.phone, place, lat, lng, lines: p.lines, fee: p.fee, ccode: cc, want: d.want === 'upi' && S().upi ? 'upi' : 'cash', event: { t: now(), by: 'Customer', who: name, text: `Placed, ₹${sum(p.lines)}. Sent to ${p.name}${kmT(p.d)}` } }));
      return { g };
    },
    okchange(u, d) { const o = must(load(d.id), 'changed'); if (o.customer !== u.id) throw new Bad('Not your order.', 403); save(o, 'Customer', u.name, 'Accepted the change, items held in stock', { status: 'packing' }); alertTo(staff(o.shop), `Order ${o.no}: pack it`, 'The customer accepted the change.', '/shop/'); },
    cancel(u, d) { const os = all('SELECT * FROM orders WHERE g=? AND customer=?', String(d.g), u.id).map(full).filter(o => ['placed', 'changed', 'packing'].includes(o.status)); if (!os.length) throw new Bad('It is too late to cancel in the app. Call the shop or the delivery partner.', 409); for (const o of os) { save(o, 'Customer', u.name, 'Cancelled by the customer', { status: 'cancelled' }); alertTo(staff(o.shop), `Order ${o.no} cancelled`, 'The customer cancelled. Stock is put back.', '/shop/'); } },
  },
  shop: {
    bill: newBill,
    voidbill(u, d) { const b = one('SELECT * FROM bills WHERE id=? AND shop=?', String(d.id), u.shop); if (!b) throw new Bad('Bill not found.', 404); if (b.void) throw new Bad('This bill is already cancelled.', 409); const why = pick(VOID, d.why); run('UPDATE bills SET void=1,void_why=?,void_by=?,void_at=? WHERE id=?', why, u.name, now(), b.id); for (const l of JSON.parse(b.lines)) if (l.item) moveStock(l.item, l.qty, 'Bill cancelled', b.id, u.name); log('Shop', u.name, `${b.method} bill ₹${b.total} at ${shopName(u.shop)} cancelled: ${why}`); },
    item(u, d) { const iid = saveItem(u, d); if (!d.id && !d.own) lookup(u.shop, true); return { id: iid }; },
    items(u, d) { if (!Array.isArray(d.list) || !d.list.length || d.list.length > 300) throw new Bad('Enter a price and count for at least one item.'); let n = 0; for (const x of d.list) { try { saveItem(u, x); n++; } catch (e) { throw e instanceof Bad ? new Bad(`${one('SELECT name FROM products WHERE id=?', String(x.prod))?.name || x.name || 'Item'}: ${e.message}`) : e; } } lookup(u.shop, true); return { n }; },
    photo(u, d) { const i = myItem(u, d.id), b = Buffer.from(String(d.data || ''), 'base64'); savePhoto(i.id, b); },
    nophoto(u, d) { const i = myItem(u, d.id); if (i.photo) fs.rm(path.join(PHOTOS, i.photo), { force: true }, () => { }); run(`UPDATE items SET photo='',photo_by='',photo_try=${now()} WHERE id=?`, i.id); },
    findphotos(u) { const n = lookup(u.shop); if (!n) throw new Bad(one("SELECT 1 x FROM items WHERE shop=? AND gone=0 AND photo=''", u.shop) ? 'Open an item and press Search photos, or take your own.' : 'Every item has a photo.'); return { n }; },
    usephoto(u, d) { const i = myItem(u, d.id), s = seeks.get(u.id), shot = s?.key && s.key === d.key ? s.list[Number(d.n)] : null; if (!shot) throw new Bad('Search again and choose a photo.'); for (let n = hunt.length; n--;) if (hunt[n].id === i.id) hunt.splice(n, 1); hunt.unshift({ id: i.id, name: i.name, shot }); setTimeout(findPhotos, 0); },
    import(u, d) {
      if (!Array.isArray(d.list) || !d.list.length || d.list.length > 250) throw new Bad('No items were found in this file.'); let added = 0, updated = 0; const bad = [];
      for (const x of d.list) { db.exec('SAVEPOINT r'); try {
        const name = txt(x.name, 'Enter the item name.'), code = String(x.barcode || '').replace(/\D/g, '').slice(0, 14), i = (code && one('SELECT * FROM items WHERE shop=? AND barcode=? AND gone=0', u.shop, code)) || one('SELECT * FROM items WHERE shop=? AND lower(name)=lower(?) AND gone=0', u.shop, name);
        if (i) { saveItem(u, { id: i.id, name: i.name, ml: i.ml || x.ml, price: x.price, barcode: code || i.barcode, low: x.low === '' || x.low == null ? i.low : x.low }); if (d.counts && x.count !== '' && x.count != null) { const c = r3(num(x.count, 'Enter how many you have.', 0, 1e5)); if (i.unit !== 'kg' && !Number.isInteger(c)) throw new Bad('This item is sold in whole numbers.'); const diff = r3(c - stock(i.id)); if (diff) moveStock(i.id, diff, 'Count correction', 'Excel', u.name); } updated++; }
        else { saveItem(u, { name, ml: x.ml, unit: x.unit, price: x.price, open: x.count === '' || x.count == null ? 0 : x.count, barcode: code, low: x.low }); added++; }
        db.exec('RELEASE r'); } catch (e) { db.exec('ROLLBACK TO r'); db.exec('RELEASE r'); if (!(e instanceof Bad)) throw e; bad.push({ row: Number(x.row) || 0, name: String(x.name || '').slice(0, 60), why: e.message }); } }
      log('Shop', u.name, `${shopName(u.shop)}: Excel list, ${added} added, ${updated} updated`); lookup(u.shop, true); return { added, updated, bad };
    },
    gone(u, d) { const i = myItem(u, d.id); if (one(`SELECT COUNT(*) n FROM orders WHERE shop=? AND status IN('placed','changed','packing','ready') AND lines LIKE ?`, u.shop, `%"${i.id}"%`).n) throw new Bad('This item is in an open order. Finish that order first.'); run('UPDATE items SET gone=1 WHERE id=?', i.id); log('Shop', u.name, `${i.name} at ${shopName(u.shop)}: removed`); },
    adj(u, d) { const i = myItem(u, d.id), n = qtyOk(d.qty, i.unit), out = d.dir < 0, why = pick(out ? OUT : IN, d.why), have = stock(i.id); if (out && n > Math.max(0, have)) throw new Bad(`Only ${Math.max(0, have)} left.`); moveStock(i.id, out ? -n : n, why, '', u.name); if (!out && i.off) run('UPDATE items SET off=0 WHERE id=?', i.id); if (why !== 'New stock') log('Shop', u.name, `${i.name} at ${shopName(u.shop)}: ${out ? '−' : '+'}${n}, ${why.toLowerCase()}`); },
    /* Counting the shelf: many items at once. Each difference becomes one stock movement. All or nothing. */
    count(u, d) {
      if (!Array.isArray(d.list) || !d.list.length || d.list.length > 1000) throw new Bad('Type a count or a price first.'); let n = 0, p = 0; const has = v => v !== '' && v != null;
      for (const x of d.list) { const i = myItem(u, x.id); try {
        if (has(x.price)) { const v = r2(num(x.price, 'Enter the price.', 0.01, 1e6)); if (v !== i.price) { run('UPDATE items SET price=? WHERE id=?', v, i.id); log('Shop', u.name, `${i.name} at ${shopName(u.shop)}: price ₹${i.price} to ₹${v}`); p++; } }
        if (has(x.count)) { const c = r3(num(x.count, 'Enter how many you have.', 0, 1e5)); if (i.unit !== 'kg' && !Number.isInteger(c)) throw new Bad('This item is sold in whole numbers.'); const diff = r3(c - stock(i.id)); if (diff) moveStock(i.id, diff, 'Count correction', '', u.name); if (c > 0 && i.off) run('UPDATE items SET off=0 WHERE id=?', i.id); if (diff || (c > 0 && i.off)) n++; }
      } catch (e) { throw e instanceof Bad ? new Bad(`${i.name}: ${e.message}`) : e; } }
      if (n) log('Shop', u.name, `${shopName(u.shop)}: shelf counted, ${n} items corrected`); return { n, p };
    },
    off(u, d) { const i = myItem(u, d.id); run('UPDATE items SET off=? WHERE id=?', d.off ? 1 : 0, i.id); },
    pause(u, d) { run('UPDATE shops SET closed=? WHERE id=?', d.on ? 1 : 0, u.shop); log('Shop', u.name, `${shopName(u.shop)} ${d.on ? 'paused' : 'restarted'} online orders`); },
    shop(u, d) { const s = mineShop(u), [lat, lng] = loc(d.lat, d.lng); run('UPDATE shops SET name=?,place=?,upi=?,opens=?,closes=?,lat=?,lng=? WHERE id=?', txt(d.name, 'Enter the shop name.', 60), txt(d.place, 'Enter where the shop is.', 120), upiOk(d.upi), hour(d.opens), hour(d.closes), lat ?? s.lat, lng ?? s.lng, s.id); if (s.upi !== upiOk(d.upi)) log('Shop', u.name, `${s.name}: shop UPI ID changed`); },
    accept(u, d) { const o = must(shopOrder(u, d.id), 'placed'); save(o, 'Shop', u.name, 'Accepted, items held in stock', { status: 'packing' }); tellCustomer(o, `Order ${o.no} accepted`, 'The shop is packing it.'); },
    change(u, d) {
      const o = must(shopOrder(u, d.id), 'placed'), bad = o.lines.filter(l => (d.bad || []).includes(l.item)), rest = o.lines.filter(l => !bad.includes(l)); if (!bad.length) throw new Bad('Choose the missing item first.');
      for (const l of bad) run('UPDATE items SET off=1 WHERE id=?', l.item); const names = bad.map(l => l.name).join(', '); log('Shop', u.name, `${names}: marked finished at ${shopName(u.shop)}, missing from order ${o.no}`);
      if (!rest.length) { passOn(o, 'Shop', u.name, `${shopName(o.shop)} does not have it`, 'rejected'); return; }
      const tried = [...o.tried, o.shop], r = assign(bad.map(l => ({ prod: l.prod, qty: l.qty, price: l.price })), o, tried);
      if (r.parts.length === 1 && !r.missing.length) { const p = r.parts[0], k = one('SELECT COUNT(*) n FROM orders WHERE g=?', o.g).n + 1; insertOrder({ id: `${o.g}-${k}`, g: o.g, no: `${o.no.split('-')[0]}-${k}`, shop: p.shop, customer: o.customer, name: o.name, phone: o.phone, place: o.place, lat: o.lat, lng: o.lng, lines: p.lines, fee: 0, ccode: o.ccode, want: o.want, tried, event: { t: now(), by: 'System', who: '', text: `Missing at ${shopName(o.shop)}. Sent to ${p.name}${kmT(p.d)}` } }); save(o, 'Shop', u.name, 'Accepted the rest, items held in stock', { status: 'packing', lines: rest, total: sum(rest) }); tellCustomer(o, `Order ${o.no} accepted`, 'One part comes from another shop.'); return; }
      save(o, 'Shop', u.name, `${names} missing and no other shop has it`, { status: 'changed', lines: o.lines.map(l => bad.includes(l) ? { ...l, qty: 0 } : l), total: sum(rest) }); tellCustomer(o, `Order ${o.no}: please check`, `${names} is not available. Accept the rest or cancel.`);
    },
    decline(u, d) { const o = must(shopOrder(u, d.id), 'placed'); passOn(o, 'Shop', u.name, `${shopName(o.shop)} declined`, 'rejected'); },
    ready(u, d) { const o = must(shopOrder(u, d.id), 'packing'); save(o, 'Shop', u.name, 'Packed and ready', { status: 'ready' }); alertTo(freeRiders(), 'New delivery job', `Collect from ${shopName(o.shop)}`, '/ride/'); },
    stop(u, d) { const o = must(shopOrder(u, d.id), 'packing', 'ready'), why = pick(STOP, d.why); let extra = ''; const bad = why === STOP[0] ? o.lines.filter(l => (d.bad || []).includes(l.item)) : []; if (why === STOP[0]) { if (!bad.length) throw new Bad('Choose the item first.'); extra = ': ' + bad.map(l => l.name).join(', '); } passOn(o, 'Shop', u.name, `${shopName(o.shop)} cancelled, ${why.toLowerCase()}${extra}`, 'cancelled'); for (const l of bad) run('UPDATE items SET off=1 WHERE id=?', l.item); if (why === STOP[1]) run('UPDATE shops SET closed=1 WHERE id=?', u.shop); },
    bagback(u, d) { save(must(shopOrder(u, d.id), 'returning'), 'Shop', u.name, 'Got the bag back, stock put back', { status: 'failed' }); },
    cashback(u, d) { const o = must(shopOrder(u, d.id), 'done'); if (o.pay !== 'cash' || o.cash_back) throw new Bad('Already done.', 409); save(o, 'Shop', u.name, 'Received the cash from the delivery partner', { cash_back: 1 }); },
  },
  rider: {
    duty(u, d) { active(u); run('UPDATE users SET off=? WHERE id=?', d.on ? 0 : 1, u.id); },
    take(u, d) { active(u); const o = must(load(d.id), 'ready'); if (o.rider && o.rider !== u.id) throw new Bad('Another partner took this job.', 409); if (one("SELECT COUNT(*) n FROM orders WHERE rider=? AND status IN('ready','out','returning')", u.id).n >= 5) throw new Bad('Finish some of your jobs first.'); save(o, 'Delivery', u.name, `${u.name} took the job`, { rider: u.id }); },
    back(u, d) { save(must(riderOrder(u, d.id), 'ready'), 'Delivery', u.name, `${u.name} gave the job back`, { rider: null }); alertTo(freeRiders().filter(r => r.id !== u.id), 'New delivery job', 'A job is waiting for a partner.', '/ride/'); },
    pick(u, d) { const o = must(riderOrder(u, d.id), 'ready'); checkCode(o, 'p', d.code, o.pcode); save(o, 'Delivery', u.name, 'Collected the bag from the shop', { status: 'out' }); tellCustomer(o, `Order ${o.no} is on the way`, `Keep ₹${r2(o.total + o.fee)} and your 4-digit code ready.`); },
    give(u, d) { const o = must(riderOrder(u, d.id), 'out'); checkCode(o, 'c', d.code, o.ccode); if (!['cash', 'upi'].includes(d.how)) throw new Bad('Choose cash or UPI.'); if (d.how === 'upi' && !S().upi) throw new Bad('UPI is not set up. Take cash.'); save(o, 'Delivery', u.name, `Delivered, ₹${r2(o.total + o.fee)} taken by ${d.how === 'upi' ? 'UPI' : 'cash'}`, { status: 'done', pay: d.how }); tellCustomer(o, `Order ${o.no} delivered`, 'Thank you for ordering on Udane.'); },
    fail(u, d) { const o = must(riderOrder(u, d.id), 'out'), why = pick(FAIL, d.why); save(o, 'Delivery', u.name, `Could not deliver: ${why}. Bringing the bag back`, { status: 'returning', failed: why }); alertTo(staff(o.shop), `Order ${o.no} is coming back`, why, '/shop/'); },
  },
  admin: {
    setshop(u, d) { const s = shopOf(String(d.id)); if (!s) throw new Bad('Shop not found.', 404); const st = d.state === 'blocked' ? 'blocked' : ''; run('UPDATE shops SET state=? WHERE id=?', st, s.id); log('Udane', u.name, `${s.name} ${st ? 'stopped' : s.state === 'pending' ? 'approved' : 'allowed again'}`); alertTo(staff(s.id), st ? 'Online orders stopped' : 'Your shop is approved', st ? 'Contact Udane.' : 'You can now get online orders.', '/shop/'); },
    setrider(u, d) { const r = userOf(String(d.id)); if (r?.role !== 'rider') throw new Bad('Partner not found.', 404); const st = d.state === 'blocked' ? 'blocked' : ''; run('UPDATE users SET state=? WHERE id=?', st, r.id); log('Udane', u.name, `${r.name} ${st ? 'stopped' : r.state === 'pending' ? 'approved' : 'allowed again'}`); alertTo([r], st ? 'Your account is stopped' : 'You are approved', st ? 'Contact Udane.' : 'You can now take delivery jobs.', '/ride/'); },
    resetpin(u, d) { const x = userOf(String(d.id)); if (!x || x.role === 'admin') throw new Bad('Account not found.', 404); const p = String(randomInt(100000, 1000000)); run('UPDATE users SET pin=? WHERE id=?', pinHash(p), x.id); run('DELETE FROM sessions WHERE user=?', x.id); run('DELETE FROM push WHERE user=?', x.id); tries.delete('in' + x.role + x.phone); log('Udane', u.name, `New PIN made for ${x.name}`); return { pin: p, name: x.name }; },
    forget(u, d) { const x = userOf(String(d.id)); if (x?.role !== 'customer') throw new Bad('Customer not found.', 404); if (one(`SELECT COUNT(*) n FROM orders WHERE customer=? AND status IN('placed','changed','packing','ready','out','returning')`, x.id).n) throw new Bad('This customer has an open order. Finish it first.'); for (const o of all('SELECT id,events FROM orders WHERE customer=?', x.id)) run("UPDATE orders SET name='Deleted',phone='',place='',lat=NULL,lng=NULL,customer='',events=? WHERE id=?", JSON.stringify(JSON.parse(o.events).map(e => e.by === 'Customer' ? { ...e, who: '' } : e)), o.id); run('DELETE FROM push WHERE user=?', x.id); run('DELETE FROM sessions WHERE user=?', x.id); run('DELETE FROM users WHERE id=?', x.id); log('Udane', u.name, 'A customer’s details were deleted'); },
    next(u, d) { passOn(must(load(d.id), 'placed', 'packing', 'ready'), 'Udane', u.name, 'Udane moved the order', 'cancelled', true); },
    cancel(u, d) { const o = must(load(d.id), 'placed', 'changed', 'packing', 'ready'); save(o, 'Udane', u.name, 'Cancelled by Udane', { status: 'cancelled', rider: null }); tellCustomer(o, `Order ${o.no} cancelled`, 'Udane cancelled this order. You have paid nothing.'); alertTo(staff(o.shop), `Order ${o.no} cancelled`, 'Udane cancelled it. Stock is put back.', '/shop/'); },
    give(u, d) { const o = must(load(d.id), 'ready'), r = userOf(String(d.rider)); if (o.rider) throw new Bad('A partner already has this job.', 409); if (r?.role !== 'rider' || r.state) throw new Bad('Partner not found.', 404); save(o, 'Udane', u.name, `Job given to ${r.name}`, { rider: r.id }); alertTo([r], 'Udane gave you a job', `Collect from ${shopName(o.shop)}`, '/ride/'); },
    unrider(u, d) { const o = must(load(d.id), 'ready'); save(o, 'Udane', u.name, 'Job taken back, waiting for a partner', { rider: null }); },
    done(u, d) { const o = must(load(d.id), 'out'); save(o, 'Udane', u.name, 'Marked delivered by Udane without the code, cash taken', { status: 'done', pay: 'cash' }); },
    callback(u, d) { const o = must(load(d.id), 'out'); save(o, 'Udane', u.name, 'Udane called the bag back to the shop', { status: 'returning', failed: 'Called back by Udane' }); alertTo([{ id: o.rider }], `Take order ${o.no} back`, 'Udane called this bag back to the shop.', '/ride/'); },
    bagback(u, d) { save(must(load(d.id), 'returning'), 'Udane', u.name, 'Bag is back at the shop, stock put back', { status: 'failed' }); },
    cashback(u, d) { const o = must(load(d.id), 'done'); if (o.pay !== 'cash' || o.cash_back) throw new Bad('Already done.', 409); save(o, 'Udane', u.name, 'Shop received the cash from the delivery partner', { cash_back: 1 }); },
    charge(u, d) { const os = all("SELECT * FROM orders WHERE rider=? AND status='done' AND pay='cash' AND fee>0 AND fee_back=0", String(d.rider)).map(full), t = r2(os.reduce((a, o) => a + o.fee, 0)); if (!os.length || t !== Number(d.total)) throw new Bad('The amount just changed. Check it again.', 409); for (const o of os) save(o, 'Udane', u.name, `Delivery charge ₹${o.fee} received`, { fee_back: 1 }); },
    paid(u, d) { const os = all("SELECT * FROM orders WHERE shop=? AND status='done' AND pay='upi' AND shop_paid=0", String(d.shop)).map(full), t = r2(os.reduce((a, o) => a + o.total, 0)); if (!os.length || t !== Number(d.total)) throw new Bad('The amount just changed. Check it again.', 409); for (const o of os) save(o, 'Udane', u.name, `Shop was paid ₹${o.total}`, { shop_paid: 1 }); log('Udane', u.name, `Paid ${shopName(String(d.shop))} ₹${t}`); },
    price(u, d) { const p = one('SELECT * FROM products WHERE id=?', String(d.prod)); if (!p) throw new Bad('Product not found.', 404); const v = d.price === '' || d.price == null ? null : r2(num(d.price, 'Enter the price.', 0.01, 1e6)); run('UPDATE products SET price=? WHERE id=?', v, p.id); log('Udane', u.name, `${p.name}: online price ${v == null ? 'follows the shop' : '₹' + v}`); },
    settings(u, d) { const s = S(), n = { base: num(d.base, 'Check the delivery charge.', 0, 1000), upto: num(d.upto, 'Check the normal weight.', 1, 1000), step: num(d.step, 'Check the extra weight.', 1, 1000), extra: num(d.extra, 'Check the extra charge.', 0, 1000), reach: num(d.reach, 'Check the distance.', .5, 100), upi: upiOk(d.upi), help: d.help === undefined ? s.help : String(d.help).trim() ? phoneOk(d.help) : '' }; setSetting('udane', n); log('Udane', u.name, 'Settings changed' + (s.upi !== n.upi ? ', Udane UPI ID changed' : '')); },
    itemon(u, d) { const i = one('SELECT * FROM items WHERE id=?', String(d.id)); if (!i) throw new Bad('Item not found.', 404); run('UPDATE items SET off=0 WHERE id=?', i.id); log('Udane', u.name, `${i.name} at ${shopName(i.shop)}: marked available`); },
  },
};
function quote(u, d) {
  const [lat, lng] = loc(d.lat, d.lng), m = new Map(); if (!Array.isArray(d.lines) || d.lines.length > 60) throw new Bad('Your cart is empty.');
  for (const l of d.lines) { const p = one('SELECT * FROM products WHERE id=?', String(l.prod)); if (p) m.set(p.id, { prod: p.id, name: p.name, qty: qtyOk(l.qty, p.unit) }); }
  const r = assign([...m.values()].map(({ prod, qty }) => ({ prod, qty })), { lat, lng }), parts = r.parts.map(p => ({ ...p, fee: feeFor(p.lines), total: sum(p.lines), kg: r3(weight(p.lines)) }));
  return { parts, missing: r.missing.map(w => m.get(w.prod)), total: r2(parts.reduce((t, p) => t + p.total + p.fee, 0)) };
}

/* ---------- what each app may see ---------- */
const DAY = 864e5, dayStart = () => { const t = now() + 198e5; return t - t % DAY - 198e5; };
const mid = l => l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] : null, mins = (o, re) => { const e = o.events.find(e => re.test(e.text)); return e ? (e.t - o.at) / 6e4 : null; };
/* Is the trial working? Fourteen days, newest first. */
function report() {
  const t0 = dayStart() - 13 * DAY, os = all('SELECT * FROM orders WHERE at>=?', t0).map(full), bs = all("SELECT at,total FROM bills WHERE at>=? AND void=0 AND method<>'repay'", t0), LOST = ['rejected', 'cancelled', 'expired', 'failed'];
  const row = (o, b) => { const done = o.filter(x => x.status === 'done'); return { n: o.length, done: done.length, lost: o.filter(x => LOST.includes(x.status)).length, online: r2(done.reduce((t, x) => t + x.total, 0)), answer: mid(o.map(x => mins(x, /^Accepted/)).filter(x => x != null)), door: mid(done.map(x => mins(x, /^(Delivered,|Marked delivered)/)).filter(x => x != null)), bills: b.length, counter: r2(b.reduce((t, x) => t + x.total, 0)) }; };
  const per = new Map(); for (const o of os) per.set(o.customer, (per.get(o.customer) || 0) + (o.status === 'done' ? 1 : 0));
  return { all: row(os, bs), buyers: [...per.values()].filter(n => n).length, again: [...per.values()].filter(n => n > 1).length, lost: os.filter(o => LOST.includes(o.status)).sort((a, b) => b.at - a.at).slice(0, 8).map(o => ({ no: o.no, at: o.at, why: o.events.at(-1).text })), days: Array.from({ length: 14 }, (_, k) => { const a = dayStart() - k * DAY, z = a + DAY; return { at: a, ...row(os.filter(o => o.at >= a && o.at < z), bs.filter(b => b.at >= a && b.at < z)) }; }).filter(d => d.n || d.bills) };
}
const SEE = {
  customer(u, q) {
    const c = { lat: q.lat, lng: q.lng }; [c.lat, c.lng] = loc(c.lat === '' ? null : c.lat, c.lng === '' ? null : c.lng); const shops = near(c), m = new Map();
    for (const s of shops) for (const i of all('SELECT i.*, p.find, (SELECT COALESCE(SUM(qty),0) FROM moves WHERE item=i.id) n FROM items i JOIN products p ON p.id=i.prod WHERE i.shop=? AND i.gone=0', s.id)) { const n = i.off ? 0 : Math.max(0, r3(i.n)), e = m.get(i.prod); if (!e) m.set(i.prod, { prod: i.prod, name: i.name, ml: i.ml, find: i.find, unit: i.unit, left: n, photo: i.photo || '' }); else { e.left = Math.max(e.left, n); e.photo ||= i.photo || ''; } }
    const all_ = all("SELECT COUNT(*) n FROM shops WHERE state=''")[0].n;
    return { catalog: [...m.values()].map(e => ({ ...e, left: Math.min(e.left, 50), price: online(e.prod) })), shops: shops.length, known: all_, orders: all('SELECT * FROM orders WHERE customer=? ORDER BY at DESC LIMIT 40', u.id).map(full).map(o => { const s = shopOf(o.shop), r = userOf(o.rider); return { id: o.id, g: o.g, no: o.no, at: o.at, lines: withPhoto(o.lines), total: o.total, fee: o.fee, status: o.status, pay: o.pay, want: o.want, link: o.status === 'out' && S().upi ? upiLink(S().upi, 'Udane', r2(o.total + o.fee), 'Order ' + o.no) : '', place: o.place, last: o.events.at(-1).text, code: ['packing', 'ready', 'out'].includes(o.status) ? o.ccode : '', shop: HELD.includes(o.status) ? s?.name : '', shopPhone: OPEN.includes(o.status) && HELD.includes(o.status) ? s?.phone : '', rider: o.status === 'out' ? r?.name : '', riderPhone: o.status === 'out' ? r?.phone : '' }; }), fee: (({ base, upto, step, extra }) => ({ base, upto, step, extra }))(S()), upi: !!S().upi };
  },
  shop(u) {
    const s = mineShop(u), since = now() - 2 * DAY, t0 = dayStart();
    const days = []; for (let k = 0; k < 7; k++) { const a = t0 - k * DAY, b = a + DAY, r = Object.fromEntries(all('SELECT method m, SUM(total) t, COUNT(*) n FROM bills WHERE shop=? AND void=0 AND at>=? AND at<? GROUP BY method', s.id, a, b).map(x => [x.m, r2(x.t)])), o = one("SELECT COALESCE(SUM(total),0) t, COUNT(*) n FROM orders WHERE shop=? AND status='done' AND changed>=? AND changed<?", s.id, a, b); days.push({ at: a, ...r, online: r2(o.t), orders: o.n }); }
    return { shop: { id: s.id, name: s.name, place: s.place, upi: s.upi, opens: s.opens, closes: s.closes, state: s.state, closed: s.closed, open: openNow(s), located: s.lat != null }, days, owes: owes(s.id), dupi: !!S().upi,
      items: all('SELECT i.id,i.prod,i.name,i.ml,i.unit,i.price,i.barcode,i.low,i.off,i.photo,p.find,(SELECT COALESCE(SUM(qty),0) FROM moves WHERE item=i.id) n,(SELECT COUNT(*) FROM moves WHERE item=i.id AND why=\'Bill\' AND at>?) hot FROM items i JOIN products p ON p.id=i.prod WHERE i.shop=? AND i.gone=0 ORDER BY hot DESC,i.at', now() - 30 * DAY, s.id).map(({ hot, ...i }) => ({ ...i, n: r3(i.n) })),
      bills: all('SELECT * FROM bills WHERE shop=? AND at>? ORDER BY at DESC LIMIT 150', s.id, since).map(b => ({ id: b.id, method: b.method, name: b.name, total: b.total, lines: JSON.parse(b.lines), at: b.at, who: b.who, void: b.void, why: b.void_why, by: b.void_by })),
      orders: all("SELECT * FROM orders WHERE shop=? AND (status IN('placed','changed','packing','ready','out','returning') OR changed>? OR (status='done' AND pay='cash' AND cash_back=0)) ORDER BY at DESC LIMIT 100", s.id, now() - 7 * DAY).map(full).map(o => ({ id: o.id, no: o.no, at: o.at, changed: o.changed, name: o.name, phone: OPEN.includes(o.status) ? o.phone : '', place: o.place, lines: withPhoto(o.lines), total: o.total, status: o.status, pay: o.pay, pcode: o.status === 'ready' ? o.pcode : '', rider: userOf(o.rider)?.name || '', cash_back: o.cash_back, paid: o.shop_paid, last: o.events.at(-1).text, fresh: !one("SELECT 1 x FROM orders WHERE customer=? AND status='done'", o.customer), limit: o.status === 'placed' ? o.changed + LIMIT.placed * 6e4 : 0 })),
      have: all('SELECT prod FROM items WHERE shop=? AND gone=0', s.id).length, finding: hunt.length + (hunt.now || 0) };
  },
  rider(u) {
    const view = o => { const s = shopOf(o.shop), mine = o.rider === u.id; return { id: o.id, no: o.no, status: o.status, shop: s.name, splace: s.place, slat: s.lat, slng: s.lng, sphone: mine ? s.phone : '', km: dist(s, o), total: o.total, fee: o.fee, want: o.want, n: o.lines.filter(l => l.qty).length, ...(mine && ['ready', 'out', 'returning'].includes(o.status) ? { name: o.name, phone: o.phone, place: o.place, lat: o.lat, lng: o.lng } : {}) }; };
    const done = all("SELECT * FROM orders WHERE rider=? AND status='done'", u.id), cash = done.filter(o => o.pay === 'cash');
    return { state: u.state, off: u.off, upi: !!S().upi, now: all("SELECT * FROM orders WHERE rider=? AND status IN('ready','out','returning') ORDER BY at", u.id).map(full).map(view), jobs: u.state || u.off ? [] : all("SELECT * FROM orders WHERE status='ready' AND rider IS NULL ORDER BY changed").map(full).map(view), today: done.filter(o => o.changed >= dayStart()).length, done: done.length, cash: cash.filter(o => !o.cash_back).map(o => ({ no: o.no, total: o.total, shop: shopName(o.shop) })), fees: r2(cash.filter(o => !o.fee_back).reduce((t, o) => t + o.fee, 0)) };
  },
  admin() {
    const os = [...all("SELECT * FROM orders WHERE status IN('placed','changed','packing','ready','out','returning') ORDER BY changed"), ...all("SELECT * FROM orders WHERE status NOT IN('placed','changed','packing','ready','out','returning') ORDER BY at DESC LIMIT 100")].map(full);
    return { set: S(), copy: setting('copied', 0), alerts: one("SELECT COUNT(*) n FROM push p JOIN users u ON u.id=p.user WHERE u.role='admin'").n, report: report(), today: one("SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM orders WHERE status='done' AND changed>=?", dayStart()), customers: one("SELECT COUNT(*) n FROM users WHERE role='customer'").n,
      orders: os.map(({ pcode, ccode, ...o }) => ({ ...o, shopName: shopName(o.shop), riderName: userOf(o.rider)?.name || '' })),
      shops: all('SELECT * FROM shops ORDER BY at').map(s => { const w = one("SELECT id,name,phone FROM users WHERE role='shop' AND shop=?", s.id); return { ...s, owner: w, open: openNow(s), items: one('SELECT COUNT(*) n FROM items WHERE shop=? AND gone=0', s.id).n, stocked: one('SELECT COUNT(*) n FROM items i WHERE shop=? AND gone=0 AND off=0 AND (SELECT COALESCE(SUM(qty),0) FROM moves WHERE item=i.id)>0', s.id).n, alerts: one('SELECT COUNT(*) n FROM push p JOIN users u ON u.id=p.user WHERE u.shop=?', s.id).n, done: one("SELECT COUNT(*) n FROM orders WHERE shop=? AND status='done'", s.id).n, passed: one('SELECT COUNT(*) n FROM orders WHERE tried LIKE ?', `%"${s.id}"%`).n, owed: r2(one("SELECT COALESCE(SUM(total),0) t FROM orders WHERE shop=? AND status='done' AND pay='upi' AND shop_paid=0", s.id).t), cash: r2(one("SELECT COALESCE(SUM(total),0) t FROM orders WHERE shop=? AND status='done' AND pay='cash' AND cash_back=0", s.id).t), voids: all('SELECT total,method,void_why why,void_by who,void_at at FROM bills WHERE shop=? AND void=1 ORDER BY void_at DESC LIMIT 5', s.id) }; }),
      riders: all("SELECT id,name,phone,state,off FROM users WHERE role='rider' ORDER BY at").map(r => ({ ...r, alerts: one('SELECT COUNT(*) n FROM push WHERE user=?', r.id).n, busy: one("SELECT COUNT(*) n FROM orders WHERE rider=? AND status IN('ready','out','returning')", r.id).n, done: one("SELECT COUNT(*) n FROM orders WHERE rider=? AND status='done'", r.id).n, cash: r2(one("SELECT COALESCE(SUM(total),0) t FROM orders WHERE rider=? AND status='done' AND pay='cash' AND cash_back=0", r.id).t), fees: r2(one("SELECT COALESCE(SUM(fee),0) t FROM orders WHERE rider=? AND status='done' AND pay='cash' AND fee_back=0", r.id).t) })),
      people: all("SELECT id,name,phone FROM users WHERE role='customer' ORDER BY at DESC LIMIT 200"), fees: r2(one("SELECT COALESCE(SUM(fee),0) t FROM orders WHERE status='done'").t),
      cash: all("SELECT id,no,total,rider,shop FROM orders WHERE status='done' AND pay='cash' AND cash_back=0").map(o => ({ ...o, riderName: userOf(o.rider)?.name, shopName: shopName(o.shop) })),
      odd: all("SELECT i.id,i.name,s.name shop,(SELECT COALESCE(SUM(qty),0) FROM moves WHERE item=i.id) n FROM items i JOIN shops s ON s.id=i.shop WHERE i.gone=0 AND ((i.off=1 AND n>0) OR n<0)").map(i => ({ ...i, n: r3(i.n) })),
      prices: all('SELECT p.id,p.name,p.unit,p.price,MIN(i.price) low,MAX(i.price) high FROM products p JOIN items i ON i.prod=p.id AND i.gone=0 GROUP BY p.id ORDER BY p.name'), log: all('SELECT t,by,who,text FROM log ORDER BY id DESC LIMIT 60'), limit: LIMIT.placed };
  },
};

/* ---------- web ---------- */
const ROLES = { shop: 'shop', order: 'customer', ride: 'rider', admin: 'admin' }, MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const PUB = path.join(HERE, 'public'), cookieOf = (req, app) => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(`ud_${app}=`))?.slice(4 + app.length);
const who = (req, app) => { const t = cookieOf(req, app); if (!t || !ROLES[app]) return null; const u = one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user WHERE s.token=? AND s.at>?', sha(t), now() - 90 * DAY); return u?.role === ROLES[app] ? { ...u, token: sha(t) } : null; };
const body = req => new Promise((ok, no) => { let s = '', n = 0; req.on('data', c => { n += c.length; if (n > 4e5) { no(new Bad('Too much data.', 413)); req.destroy(); } else s += c; }); req.on('end', () => { try { const v = JSON.parse(s || '{}'); ok(v && typeof v === 'object' ? v : {}); } catch { no(new Bad('Bad request.')); } }); req.on('error', no); });
const send = (res, code, data, h = {}) => { const s = JSON.stringify(data); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...h }); res.end(s); };
const signIn = (req, res, app, u) => { const t = randomBytes(32).toString('base64url'), safe = req.headers['x-forwarded-proto'] === 'https'; run('INSERT INTO sessions VALUES(?,?,?)', sha(t), u.id, now()); send(res, 200, { me: pub(u) }, { 'set-cookie': `ud_${app}=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${90 * 86400}${safe ? '; Secure' : ''}` }); };
const pub = u => ({ id: u.id, name: u.name, phone: u.phone, role: u.role, shop: u.shop || '' }), csvCell = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
const DUMMY = pinHash('0000');
async function api(req, res, url) {
  const p = url.pathname.slice(5), app = String(req.headers['x-app'] || url.searchParams.get('app') || ''); if (!ROLES[app]) throw new Bad('Bad request.');
  if (req.method === 'POST' && !req.headers['x-app']) throw new Bad('Bad request.', 403);
  if (p === 'hello') return send(res, 200, { setup: app === 'admin' && !admins().length, push: vapid.publicKey, help: S().help });
  if (p === 'in' && req.method === 'POST') { const d = await body(req), phone = phoneOk(d.phone), g = guard('in' + ROLES[app] + phone), gi = guard('ip' + ipOf(req), 30), u = one('SELECT * FROM users WHERE role=? AND phone=?', ROLES[app], phone); if (!pinSame(String(d.pin ?? '').slice(0, 20), u ? u.pin : DUMMY) || !u) { g.miss(); gi.miss(); throw new Bad('The number or PIN is not right.', 401); } g.ok(); return signIn(req, res, app, u); }
  /* The owner of the server can always get back in: the setup key proves it. */
  if (p === 'adminpin' && req.method === 'POST') {
    if (app !== 'admin') throw new Bad('Not found.', 404); const d = await body(req), g = guard('setup', 10, 60), k = process.env.SETUP_KEY || ''; if (k.length < 8 || sha(String(d.key ?? '').trim()) !== sha(k)) { g.miss(); throw new Bad('The setup key is not right.', 403); }
    const u = one("SELECT * FROM users WHERE role='admin' AND phone=?", phoneOk(d.phone)); if (!u) throw new Bad('No admin account has this number.', 404); run('UPDATE users SET pin=? WHERE id=?', pinHash(pinOk(d.pin, 'admin')), u.id); run('DELETE FROM sessions WHERE user=?', u.id); tries.delete('inadmin' + u.phone); g.ok(); log('Udane', u.name, 'Admin PIN changed with the setup key'); return signIn(req, res, app, u);
  }
  if (p === 'join' && req.method === 'POST') {
    const d = await body(req), role = ROLES[app], gi = guard('join' + ipOf(req), 20, 60); gi.miss(); const phone = phoneOk(d.phone), name = txt(d.name, 'Enter your name.', 50), pin = pinOk(d.pin, role);
    if (role === 'admin') { if (admins().length) throw new Bad('Admin is already set up.', 403); const k = process.env.SETUP_KEY || ''; const g = guard('setup', 10, 60); if (k.length < 8 || sha(String(d.key ?? '').trim()) !== sha(k)) { g.miss(); throw new Bad('The setup key is not right.', 403); } }
    if (one('SELECT 1 x FROM users WHERE role=? AND phone=?', role, phone)) throw new Bad('This number already has an account. Sign in instead.', 409);
    const u = tx(() => { let shop = null; if (role === 'shop') { shop = id('s'); const [lat, lng] = loc(d.lat, d.lng); run("INSERT INTO shops(id,name,place,phone,lat,lng,state,at) VALUES(?,?,?,?,?,?,'pending',?)", shop, txt(d.shop, 'Enter the shop name.', 60), txt(d.place, 'Enter where the shop is.', 120), phone, lat, lng, now()); } const uid = id('u'); run('INSERT INTO users(id,role,phone,name,pin,shop,state,at) VALUES(?,?,?,?,?,?,?,?)', uid, role, phone, name, pinHash(pin), shop, role === 'rider' ? 'pending' : '', now()); if (role !== 'customer') log(role === 'shop' ? 'Shop' : role === 'rider' ? 'Delivery' : 'Udane', name, role === 'shop' ? `${d.shop} asked to join` : role === 'rider' ? 'Asked to join' : 'Admin set up'); return one('SELECT * FROM users WHERE id=?', uid); });
    if (['shop', 'rider'].includes(role)) alertTo(admins(), role === 'shop' ? 'New shop to approve' : 'New delivery partner to approve', name, '/admin/'); changed(); return signIn(req, res, app, u);
  }
  const u = who(req, app); if (!u) throw new Bad('Sign in again.', 401);
  if (p === 'out' && req.method === 'POST') { const d = await body(req); run('DELETE FROM sessions WHERE token=?', u.token); if (d.endpoint) run('DELETE FROM push WHERE endpoint=? AND user=?', String(d.endpoint), u.id); return send(res, 200, {}, { 'set-cookie': `ud_${app}=; Path=/; Max-Age=0` }); }
  if (p === 'state') { const s = JSON.stringify({ me: pub(u), now: 0, help: S().help, ...SEE[u.role](u, Object.fromEntries(url.searchParams)) }), tag = `"${sha(s).slice(0, 20)}"`; if (req.headers['if-none-match'] === tag) { res.writeHead(304, { etag: tag, 'x-time': now() }); return res.end(); } res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', etag: tag, 'x-time': now() }); return res.end(s); }
  if (p === 'events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('retry: 3000\ndata: x\n\n'); live.add(res); req.on('close', () => live.delete(res)); return; }
  if (p === 'catalogue' && u.role === 'shop') return send(res, 200, all('SELECT id,name,ml,find,unit FROM products WHERE id NOT IN(SELECT prod FROM items WHERE shop=? AND gone=0) ORDER BY rowid', u.shop));
  if (p === 'seek' && u.role === 'shop') return send(res, 200, await seek(u, url.searchParams.get('q')));
  if (p === 'moves' && u.role === 'shop') return send(res, 200, all('SELECT qty,why,who,at FROM moves WHERE item=? ORDER BY id DESC LIMIT 30', myItem(u, url.searchParams.get('id')).id));
  if (p === 'qr') { const o = url.searchParams.get('order'); let upi, name, amt, note; if (u.role === 'shop' && !o) { const s = mineShop(u); upi = s.upi; name = s.name; amt = num(url.searchParams.get('amt'), 'Enter the amount.', .01, 1e6); note = 'Bill'; } else if (u.role === 'rider' && o) { const x = must(riderOrder(u, o), 'out'); upi = S().upi; name = 'Udane'; amt = r2(x.total + x.fee); note = 'Order ' + x.no; } else if (u.role === 'customer' && o) { const x = must(load(o), 'out'); if (x.customer !== u.id) throw new Bad('Not your order.', 403); upi = S().upi; name = 'Udane'; amt = r2(x.total + x.fee); note = 'Order ' + x.no; } if (!upi) throw new Bad('Add the UPI ID first.'); const svg = await QR.toString(upiLink(upi, name, amt, note), { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }); res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }); return res.end(svg); }
  if (p === 'sales.csv' && u.role === 'shop') { const rows = [['Date', 'Bill', 'Paid by', 'Credit name', 'Items', 'Total', 'Made by', 'Cancelled']]; for (const b of all('SELECT * FROM bills WHERE shop=? ORDER BY at', u.shop)) rows.push([new Date(b.at + 198e5).toISOString().slice(0, 16).replace('T', ' '), b.id, b.method, b.name, JSON.parse(b.lines).map(l => `${l.qty} ${l.name}`).join('; '), b.total, b.who, b.void ? b.void_why : '']); res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="udane-sales.csv"', 'cache-control': 'no-store' }); return res.end('\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n')); }
  if (p === 'backup' && u.role === 'admin') { const f = backup('download'); setSetting('copied', now()); changed(); res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="udane-backup-${new Date(now() + 198e5).toISOString().slice(0, 10)}.db"`, 'cache-control': 'no-store' }); return fs.createReadStream(f).pipe(res).on('finish', () => fs.rm(f, () => { })); }
  if (p === 'do' && req.method === 'POST') { const d = await body(req), set = DO[u.role], a = String(d.act), fn = Object.hasOwn(set, a) ? set[a] : Object.hasOwn(DO.any, a) ? DO.any[a] : null; if (!fn) throw new Bad('Unknown action.', 404); const r = tx(() => fn(u, a === 'pin' ? { ...d, token: u.token } : d)); if (a !== 'quote') changed(); return send(res, 200, (await r) || {}); }
  throw new Bad('Not found.', 404);
}
const backup = name => { const f = path.join(DATA, 'backups', `${name}-${randomBytes(3).toString('hex')}.db`); db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); return f; };
const daily = () => { const d = path.join(DATA, 'backups'), day = new Date(now() + 198e5).toISOString().slice(0, 10), have = fs.readdirSync(d).filter(f => f.startsWith('day-')).sort(); if (!have.some(f => f.startsWith('day-' + day))) { backup('day-' + day); for (const f of have.slice(0, Math.max(0, have.length - 6))) fs.rmSync(path.join(d, f)); } run('DELETE FROM sessions WHERE at<?', now() - 90 * DAY); };
const html = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), credits = () => { const m = new Map(); for (const i of all("SELECT name,photo_by b FROM items WHERE gone=0 AND photo<>'' AND photo_by<>'' ORDER BY name")) { const b = JSON.parse(i.b); if (!m.has(b.link + i.name)) m.set(b.link + i.name, `<li>${html(i.name)}: <a href="${html(b.link)}" rel="noopener">photo</a> by ${html(b.who)}${b.lic ? ', ' + html(b.lic) : ''}</li>`); } return m.size ? `<ul>${[...m.values()].join('')}</ul>` : '<p>No photos from free libraries are in use now.</p>'; };
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(self), geolocation=(self)', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://upload.wikimedia.org https://thumb.wikimedia.org https://images.openfoodfacts.org; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" };
const server = http.createServer(async (req, res) => {
  for (const k in SAFE) res.setHeader(k, SAFE[k]); if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('strict-transport-security', 'max-age=31536000');
  try {
    const url = new URL(req.url, 'http://x'); if (url.pathname === '/health') { one('SELECT 1'); return send(res, 200, { ok: true }); }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const ph = /^\/photo\/([0-9a-f]{24}\.(jpg|png|webp))$/.exec(url.pathname); if (ph) { const f = path.join(PHOTOS, ph[1]); if (!fs.existsSync(f)) throw new Bad('Not found.', 404); res.writeHead(200, { 'content-type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ph[2]], 'cache-control': 'public, max-age=31536000, immutable' }); return fs.createReadStream(f).pipe(res); }
    if (!['GET', 'HEAD'].includes(req.method)) throw new Bad('Not found.', 404);
    let f = decodeURIComponent(url.pathname), m = /^\/(shop|order|ride|admin)(\/?)$/.exec(f); if (m && !m[2]) { res.writeHead(301, { location: f + '/' }); return res.end(); }
    f = m ? `/${m[1]}.html` : f === '/' ? '/index.html' : f === '/privacy' ? '/privacy.html' : f === '/credits' ? '/credits.html' : f; const full_ = path.join(PUB, path.normalize(f)); if (!full_.startsWith(PUB + path.sep) || !fs.existsSync(full_) || !fs.statSync(full_).isFile()) throw new Bad('Not found.', 404);
    let buf = fs.readFileSync(full_); if (full_.endsWith('.html') && /<!--(contact|credits)-->/.test(buf)) buf = Buffer.from(buf.toString().replaceAll('<!--credits-->', full_.endsWith('credits.html') ? credits() : '').replaceAll('<!--contact-->', MAIL ? `<a href="mailto:${MAIL}">${MAIL}</a>` : S().help ? `Udane on <a href="tel:${S().help}">${S().help}</a>` : 'the person who runs Udane in your area')); const tag = `"${sha(buf).slice(0, 16)}"`; if (req.headers['if-none-match'] === tag) { res.writeHead(304, { etag: tag }); return res.end(); } res.writeHead(200, { 'content-type': MIME[path.extname(full_)] || 'application/octet-stream', 'cache-control': 'no-cache', etag: tag }); res.end(req.method === 'HEAD' ? undefined : buf);
  } catch (e) { const ok = e instanceof Bad; if (!ok) console.error(e); if (res.headersSent) return res.end(); send(res, ok ? e.code : e instanceof URIError ? 400 : 500, { error: ok ? e.message : 'Something went wrong. Try again.' }); }
});
daily(); setInterval(() => { try { daily(); } catch (e) { console.error('backup', e.message); } }, 36e5).unref();
server.listen(PORT, () => console.log(`Udane is running on port ${PORT}`));
const stopServer = () => { for (const r of live) r.end(); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stopServer); process.on('SIGINT', stopServer);
