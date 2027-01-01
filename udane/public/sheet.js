/* Reads an Excel (.xlsx) or CSV file on the phone itself. Only the rows are sent to the server, never the file. */
const inflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
async function unzip(buf) {
  const v = new DataView(buf), u = new Uint8Array(buf), files = new Map(); let e = buf.byteLength - 22; while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw Error('bad');
  let p = v.getUint32(e + 16, true); for (let n = v.getUint16(e + 10, true); n--;) { if (v.getUint32(p, true) !== 0x02014b50) throw Error('bad'); const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), name = new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl)), at = v.getUint32(p + 42, true); files.set(name, { method, size, full, at }); p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true); }
  return async name => { const f = files.get(name); if (!f) return ''; if (f.full > 6e7) throw Error('big'); const s = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), d = u.subarray(s, s + f.size); return new TextDecoder().decode(f.method ? await inflate(d) : d); };
}
const xml = s => new DOMParser().parseFromString(s, 'application/xml'), tags = (d, n) => [...d.getElementsByTagNameNS('*', n)], text = e => tags(e, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
async function xlsx(buf) {
  const get = await unzip(buf), wb = xml(await get('xl/workbook.xml')), rel = xml(await get('xl/_rels/workbook.xml.rels')), sh = tags(wb, 'sheet').find(s => !s.getAttribute('state')) || tags(wb, 'sheet')[0]; if (!sh) throw Error('bad');
  const rid = [...sh.attributes].find(a => a.localName === 'id' && a.name.includes(':'))?.value, tgt = tags(rel, 'Relationship').find(r => r.getAttribute('Id') === rid)?.getAttribute('Target') || 'worksheets/sheet1.xml', shared = await get('xl/sharedStrings.xml'), ss = shared ? tags(xml(shared), 'si').map(text) : [], d = xml(await get(tgt.startsWith('/') ? tgt.slice(1) : 'xl/' + tgt)), rows = [];
  for (const r of tags(d, 'row')) { const row = []; let n = 0; for (const c of tags(r, 'c')) { const ref = /^[A-Z]+/.exec(c.getAttribute('r') || ''); if (ref) n = [...ref[0]].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0) - 1; const t = c.getAttribute('t'), val = tags(c, 'v')[0]?.textContent ?? ''; if (n < 60) row[n] = t === 's' ? ss[+val] ?? '' : t === 'inlineStr' ? text(c) : t === 'e' ? '' : val; n++; } rows.push(Array.from(row, x => x ?? '')); if (rows.length > 6000) break; }
  return rows;
}
function csv(buf) {
  const b = new Uint8Array(buf), s = new TextDecoder(b[0] === 255 && b[1] === 254 ? 'utf-16le' : b[0] === 254 && b[1] === 255 ? 'utf-16be' : 'utf-8').decode(buf), l = s.split(/\r?\n/).find(x => x.trim()) || '', sep = [',', ';', '\t', '|'].map(c => [c, l.split(c).length]).sort((a, b) => b[1] - a[1])[0][0], rows = []; let row = [], v = '', q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === '"') { if (s[i + 1] === '"') { v += '"'; i++; } else q = false; } else v += c; } else if (c === '"' && !v) q = true; else if (c === sep) { row.push(v); v = ''; } else if (c === '\n') { row.push(v.replace(/\r$/, '')); rows.push(row); row = []; v = ''; if (rows.length > 6000) break; } else v += c; } if (v || row.length) { row.push(v); rows.push(row); } return rows;
}
export const FIELDS = [['name', 'Item name'], ['price', 'Price'], ['count', 'Count'], ['unit', 'Sold by (kg or piece)'], ['barcode', 'Barcode'], ['ml', 'Malayalam name'], ['low', 'Warn at']];
const KNOW = { ml: [/malayalam|മലയാളം/], barcode: [/bar\s*code|\bean\b|\bupc\b|\bgtin\b/], low: [/warn|re-?order|minimum|min\.? ?(stock|qty)|\blow\b/], price: [/sell|sale|retail/, /^(unit )?(price|rate|amount)\b/, /\bmrp\b/, /price|rate/, /വില/], count: [/closing|current stock|in ?stock|on hand|available/, /^(count|qty|quantity|stock|balance)\b/, /qty|quantity|stock|count/, /എണ്ണം/], unit: [/sold by|\bunit\b|\buom\b|\bper\b/], name: [/(item|product|goods).*(name|desc)|^name$|particular/, /^(item|product|description|goods)s?$/, /name|item|product|സാധന/] };
function guess(h) { const m = {}, used = new Set(); for (const k of ['ml', 'barcode', 'low', 'price', 'count', 'unit', 'name']) for (const re of KNOW[k]) { const i = h.findIndex((x, n) => !used.has(n) && re.test(x) && !(k === 'price' && /purchase|cost|buy|total|value/.test(x)) && !(k === 'count' && /value|amount/.test(x)) && !(k === 'name' && /code|id\b|group|category|supplier|brand|no\.?$/.test(x))); if (i >= 0) { m[k] = i; used.add(i); break; } } return m; }
export async function readSheet(file) {
  if (file.size > 8e6) throw Error('This file is too big. Keep only the item list in it.'); if (/\.xls$/i.test(file.name)) throw Error('This is an old Excel file. Open it in Excel, choose Save As, and pick .xlsx.');
  const buf = await file.arrayBuffer(), zip = new DataView(buf).byteLength > 4 && new DataView(buf).getUint32(0, true) === 0x04034b50; let rows; try { rows = zip ? await xlsx(buf) : csv(buf); } catch { throw Error('This file could not be read. Save it again as .xlsx or .csv.'); }
  rows = rows.map(r => r.map(x => String(x).trim())); let at = -1, best = 1; rows.slice(0, 20).forEach((r, i) => { const n = Object.keys(guess(r.map(x => x.toLowerCase()))).length; if (n > best) { best = n; at = i; } }); if (at < 0) at = rows.findIndex(r => r.filter(Boolean).length > 1); if (at < 0) throw Error('No items were found in this file.');
  const head = rows[at], map = guess(head.map(x => x.toLowerCase())), body = rows.slice(at + 1).map((r, i) => ({ r, n: at + 2 + i })).filter(x => x.r.some(Boolean)); if (!body.length) throw Error('No items were found in this file.'); return { file: file.name, head, map, body };
}
const num = s => { const t = String(s ?? '').replace(/₹|rs\.?|inr|,|\/-|\s/gi, ''); if (t === '') return ''; const m = /^-?[\d.]+(e[+-]?\d+)?/i.exec(t); return m && Number.isFinite(+m[0]) ? +m[0] : NaN; };
/* Turns the chosen columns into items. Rows with no name or no price are left out and counted. */
export function toItems({ body, map }) {
  const list = [], skip = { name: 0, price: 0 }, seen = new Set(); let twice = 0;
  for (const { r, n } of body) { const g = k => map[k] == null ? '' : r[map[k]] ?? '', name = g('name').replace(/\s+/g, ' ').slice(0, 80); if (!name) { skip.name++; continue; } const price = num(g('price')); if (!(price > 0)) { skip.price++; continue; } const k = name.toLowerCase(); if (seen.has(k)) { twice++; continue; } seen.add(k);
    const bc = num(g('barcode')), c = num(g('count')), low = num(g('low')); list.push({ row: n, name, ml: g('ml').slice(0, 60), unit: /^(kgs?|kilo.*|loose.*|by weight)\.?$/i.test(g('unit')) ? 'kg' : 'pc', price: Math.round(price * 100) / 100, count: c === '' || Number.isNaN(c) || c < 0 ? '' : Math.round(c * 1000) / 1000, barcode: Number.isFinite(bc) && bc > 1e5 ? (/^\d+$/.test(g('barcode').trim()) ? g('barcode').trim() : bc.toFixed(0)) : '', low: Number.isFinite(low) && low > 0 ? low : '' }); }
  return { list, skip, twice };
}
/* A phone photo is several MB. Make it small before sending. */
export async function shrink(file) {
  let b; try { b = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw Error('This photo could not be opened. Take a new one, or choose a JPG.'); }
  const k = Math.min(1, 480 / Math.max(b.width, b.height)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(b.width * k)); c.height = Math.max(1, Math.round(b.height * k)); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(b, 0, 0, c.width, c.height); b.close(); return c.toDataURL('image/jpeg', .82).split(',')[1];
}
