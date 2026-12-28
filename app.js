'use strict';

/* ------------------------------------------------------------------ utilitare */

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lei = n => n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' lei';
const leiShort = n => Math.round(n).toLocaleString('ro-RO') + ' lei';
const dfmt = d => { const [y, m, day] = d.split('-'); return `${day}.${m}.${y}`; };
const today = () => new Date().toISOString().slice(0, 10);
const safeUrl = u => (/^https:\/\/([a-z0-9-]+\.)*(emag\.ro|akamaized\.net)\//i.test(u || '') ? u : '');
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fără stocare */ } },
};

/* ------------------------------------------------------- categorii și filtre */

// [cheie, nume la singular (slot în build), nume la plural (listă)]
const CATS = [
  ['cpu', 'Procesor', 'Procesoare'], ['cooler', 'Cooler procesor', 'Coolere'],
  ['motherboard', 'Placă de bază', 'Plăci de bază'], ['ram', 'Memorie RAM', 'Memorii RAM'],
  ['storage', 'Stocare', 'Stocare (SSD / HDD)', { multi: true }], ['gpu', 'Placă video', 'Plăci video'],
  ['case', 'Carcasă', 'Carcase'], ['psu', 'Sursă', 'Surse'],
  ['fan', 'Ventilator carcasă', 'Ventilatoare', { multi: true, optional: true }],
  ['monitor', 'Monitor', 'Monitoare', { multi: true, optional: true }],
  ['mouse', 'Mouse', 'Mouse-uri', { optional: true }], ['keyboard', 'Tastatură', 'Tastaturi', { optional: true }],
];
// multi = poți pune mai multe bucăți / produse diferite; optional = nu intră la "build complet"
const CAT = Object.fromEntries(CATS.map(([k, one, many, o]) => [k, { one, many, ...(o || {}) }]));

const low = s => s[0].toLowerCase() + s.slice(1);   // „Memorie RAM” -> „memorie RAM”
const gbFmt = v => (v >= 1000 ? (v / 1000) + ' TB' : v + ' GB');
const modern = v => /AM[45]|LGA1(700|851)/.test(v);
const F = (key, label, fmt = v => v, chip = true) => ({ key, label, fmt, chip });
const BRAND = F('brand', 'Marcă', v => v, false);
const FACETS = {
  cpu: [BRAND, F('socket', 'Socket'), F('series', 'Serie'), F('cores', 'Nuclee', v => v + ' nuclee')],
  motherboard: [BRAND, F('socket', 'Socket'), F('chipset', 'Chipset'), F('ddr', 'Tip memorie', v => 'DDR' + v),
    F('form', 'Format'), F('wifi', 'Wi-Fi'), F('m2', 'Sloturi M.2', v => v + ' x M.2'),
    F('lan', 'Rețea pe cablu'), F('dimm', 'Sloturi RAM', v => v + ' sloturi RAM')],
  ram: [BRAND, F('ddr', 'Tip', v => 'DDR' + v), F('gb', 'Capacitate totală', v => v + ' GB'),
    F('mhz', 'Frecvență', v => v + ' MHz'), F('kit', 'Kit')],
  gpu: [F('maker', 'Chipset', v => v, false), F('model', 'Model'), F('gb', 'Memorie', v => v + ' GB'), BRAND],
  storage: [F('kind', 'Tip'), BRAND, F('iface', 'Interfață'), F('gb', 'Capacitate', gbFmt), F('form', 'Format')],
  fan: [BRAND, F('size', 'Dimensiune', v => v + ' mm'), F('pack', 'Bucăți în pachet', v => (v === 1 ? '1 buc' : 'set de ' + v)), F('rgb', 'Iluminare', () => 'RGB')],
  monitor: [BRAND, F('diag', 'Diagonală', v => v + '"'), F('res', 'Rezoluție'), F('hz', 'Rată de refresh', v => v + ' Hz'),
    F('panel', 'Panou'), F('curved', 'Curbat', () => 'curbat')],
  mouse: [BRAND, F('conn', 'Conectare'), F('gaming', 'Gaming', () => 'gaming')],
  keyboard: [BRAND, F('conn', 'Conectare'), F('mech', 'Mecanică', () => 'mecanică'), F('gaming', 'Gaming', () => 'gaming')],
  psu: [BRAND, F('watts', 'Putere', v => v + ' W'), F('cert', 'Certificare', v => '80+ ' + v), F('modular', 'Modulară', () => 'modulară')],
  case: [BRAND, F('type', 'Tip'), F('forms', 'Format placă de bază')],
  cooler: [BRAND, F('kind', 'Răcire'), F('tower', 'Tip'), F('rad', 'Radiator', v => v + ' mm'), F('fan', 'Ventilator', v => v + ' mm'),
    F('hclass', 'Înălțime', v => v, false), F('height', 'Înălțime exactă', v => v + ' mm înălțime'), F('sockets', 'Socket'),
    F('only', 'Platformă', v => 'doar ' + v)],
};
// vânzătorul e pe produs (se poate schimba de la o citire la alta), restul filtrelor vin din atribute
// Preferință globală: „doar eMAG” = folosește peste tot prețul ofertei eMAG și ascunde produsele fără ea.
const pref = store.get('emag-pref', { emagOnly: false });
const hasEmag = p => !!(p.emag_listed && p.emag?.length);
const useEmag = p => pref.emagOnly && hasEmag(p);
const priceHist = p => (useEmag(p) ? p.emag : p.history);     // istoricul de preț afișat
const sellerOf = p => (useEmag(p) ? 'eMAG' : p.seller);
const emagPrice = p => (hasEmag(p) ? p.emag[p.emag.length - 1][1] : null);
const SELLER = F('seller', 'Vândut de', v => v, false);
for (const k of Object.keys(FACETS)) FACETS[k].unshift(SELLER);
const facetsFor = cat => FACETS[cat] || [SELLER];
// Altex nu permite citirea automată, deci doar un link de căutare pe care îl deschide utilizatorul
const altexQuery = name => String(name || '').split(',')[0].replace(/[()\[\]"]/g, ' ').trim().split(/\s+/).slice(0, 9).join(' ');
const altexLink = name => `<a class="shop-link" href="https://altex.ro/cauta/?q=${encodeURIComponent(altexQuery(name))}" target="_blank" rel="noopener noreferrer" title="Deschide căutarea pe altex.ro pentru acest model">Caută pe Altex ↗</a>`;
function sellerTag(p) {
  const who = sellerOf(p);
  let out = who ? `<span class="seller${who === 'eMAG' ? ' emag' : ''}">vândut de ${esc(who)}</span>` : '';
  if (who !== 'eMAG' && hasEmag(p)) {            // cel mai ieftin e alt vânzător, dar există și ofertă eMAG
    const diff = emagPrice(p) - cur(p);
    out += `<span class="seller emag">la eMAG: ${esc(lei(emagPrice(p)))}${diff > 0 ? ` (+${esc(leiShort(diff))})` : ''}</span>`;
  } else if (pref.emagOnly && who !== 'eMAG') {
    out += '<span class="seller noemag">fără ofertă eMAG</span>';
  }
  return out;
}
const vals = (p, f) => {
  if (f.key === 'wifi') return [p.attrs?.wifi === true ? (p.attrs.wifi_gen ? 'Wi-Fi ' + p.attrs.wifi_gen : 'Wi-Fi (versiune necunoscută)') : p.attrs?.wifi === false ? 'fără Wi-Fi' : 'Wi-Fi neconfirmat'];
  const a = f.key === 'seller' ? sellerOf(p) : p.attrs?.[f.key];
  if (a == null || a === false) return [];
  return Array.isArray(a) ? a : [a];
};
const chips = (p, cat) => (FACETS[cat] || []).filter(f => f.chip).map(f => {
  let v = vals(p, f);
  if (f.key === 'sockets') v = v.filter(modern);
  const cls = f.key === 'wifi' ? (v[0] === 'fără Wi-Fi' ? ' no' : v[0] === 'Wi-Fi neconfirmat' ? ' unsure' : ' yes') : '';
  return v.length ? `<span class="chip${cls}">${esc(v.map(f.fmt).join(' / '))}</span>` : '';
}).join('');

/* --------------------------------------------------------------------- stare */

const groups = [];            // { key, label, cat, items: {pnk: p}, updated, url }
const G = {};                 // key -> group
const favs = new Set(store.get('emag-fav', []));
const build = store.get('emag-build', {});   // categorie -> [{ pnk, q }]
for (const k of Object.keys(build)) {         // formatul vechi era categorie -> pnk
  const v = build[k];
  build[k] = (Array.isArray(v) ? v : [v]).map(e => (typeof e === 'string' ? { pnk: e, q: 1 } : e)).filter(e => e && e.pnk);
}
const inBuild = (cat, pnk) => (build[cat] || []).some(e => e.pnk === pnk);
// Fiecare piesă din build ține minte prețul din ziua în care a fost aleasă: at = { l: cel mai mic preț, e: prețul eMAG }.
const pickPrice = (cat, pnk) => {
  const p = G[cat]?.items[pnk];
  return p ? { at: { l: p.history.at(-1)[1], e: hasEmag(p) ? emagPrice(p) : null }, on: today() } : {};
};
function addToBuild(cat, pnk) {
  const list = build[cat] ||= [];
  const e = list.find(x => x.pnk === pnk);
  if (!CAT[cat].multi) { build[cat] = [e || { pnk, q: 1, ...pickPrice(cat, pnk) }]; return; }
  if (e) e.q++; else list.push({ pnk, q: 1, ...pickPrice(cat, pnk) });
}
/** Piesele alese înainte să existe această evidență (sau venite dintr-un link / import) pornesc de la prețul de azi. */
function stampBuild() {
  let changed = false;
  for (const [cat, list] of Object.entries(build)) for (const e of list) {
    if (!e.at && G[cat]?.items[e.pnk]) { Object.assign(e, pickPrice(cat, e.pnk)); changed = true; }
  }
  if (changed) saveBuild();
}
/** Prețul dintr-o anumită zi, după istoric: ultimul punct de până atunci (sau primul, dacă istoricul începe mai târziu). */
const priceOn = (h, day) => { let v = h[0][1]; for (const [d, price] of h) { if (d <= day) v = price; else break; } return v; };
/** Mută „ziua alegerii” pentru toate piesele din build la o zi dată și ia prețurile din istoric. */
function restampBuild(day) {
  for (const [cat, list] of Object.entries(build)) for (const e of list) {
    const p = G[cat]?.items[e.pnk];
    if (!p) continue;
    e.at = { l: priceOn(p.history, day), e: p.emag?.length ? priceOn(p.emag, day) : null };
    e.on = day;
  }
  saveBuild();
}
/** Diferența față de prețul din ziua alegerii, în același fel de preț ca cel afișat acum (eMAG sau cel mai mic). */
function sincePick(e, p, cur) {
  const was = e.at && (useEmag(p) ? e.at.e : e.at.l);
  if (was == null) return '';
  const d = cur - was;
  if (Math.abs(d) < 0.005) return `<span class="sub">neschimbat din ${dfmt(e.on)}, când l-ai ales</span>`;
  return `<span class="sub ${d < 0 ? 'down' : 'up'}">${d < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(d)))} (${(Math.abs(d) / was * 100).toFixed(1)}%) față de ${dfmt(e.on)}, când l-ai ales (${esc(lei(was))})</span>`;
}
const listState = store.get('emag-filters', {});
const open = new Set();
let current = null;           // pagina de listă afișată acum
let filtersOpen = false;      // pe ecrane înguste filtrele stau ascunse până apeși „Filtre”

const saveFavs = () => { store.set('emag-fav', [...favs]); $('#fav-count').textContent = favs.size ? `(${favs.size})` : ''; };
const saveBuild = () => store.set('emag-build', build);

/** Citește un JSON; la o eroare de rețea mai încearcă de două ori (conexiuni slabe pe telefon, server local ocupat). */
async function getJson(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      return await r.json();
    } catch (e) {
      if (e.status || i >= 2) throw e;
      await new Promise(done => setTimeout(done, 400 * (i + 1)));
    }
  }
}
async function loadAll() {
  let index;
  try { index = await getJson('data/index.json'); }
  catch (e) { throw new Error(e.status ? 'Nu există încă date. Rulează: python tracker/scrape.py' : 'Nu am putut încărca datele. Verifică internetul și reîncarcă pagina.'); }
  $('#generated').textContent = 'Ultima citire: ' + index.generated;
  let docs;
  try { docs = await Promise.all(index.searches.map(s => getJson(`data/${s.id}.json`))); }
  catch { throw new Error('Nu am putut încărca toate datele. Verifică internetul și reîncarcă pagina.'); }
  for (const doc of docs) {
    const key = doc.category || doc.id;
    let g = G[key];
    if (!g) {
      g = G[key] = { key, cat: doc.category || null, label: CAT[doc.category]?.many || doc.name, items: {}, updated: doc.updated, url: doc.url };
      groups.push(g);
    }
    for (const [pnk, p] of Object.entries(doc.products)) if (p.listed || !g.items[pnk]) g.items[pnk] = p;
  }
  const order = CATS.map(c => c[0]);
  const rank = g => { const i = order.indexOf(g.key); return i < 0 ? 99 : i; };
  groups.sort((a, b) => rank(a) - rank(b));
}

function stats(p) {
  const h = priceHist(p);
  const cur = h[h.length - 1][1];
  let min = h[0], max = h[0];
  for (const pt of h) { if (pt[1] < min[1]) min = pt; if (pt[1] > max[1]) max = pt; }
  const prev = h.length > 1 ? h[h.length - 2][1] : null;
  return {
    cur, min: min[1], minDate: min[0], max: max[1], maxDate: max[0], prev,
    delta: prev == null ? 0 : cur - prev,
    pct: prev == null ? 0 : (cur - prev) / prev * 100,
    since: h[h.length - 1][0],
    atMin: h.length > 1 && cur <= min[1],
  };
}
const cur = p => { const h = priceHist(p); return h[h.length - 1][1]; };

/* ------------------------------------------------------------------ grafice */

const narrow = () => matchMedia('(max-width: 900px)').matches;   // același prag ca în style.css

let lastRoute = null;

function chart(p, w, h, detailed) {
  const hist = priceHist(p);
  const end = p.listed ? today() : p.last_seen;
  const t = d => Date.parse(d + 'T00:00:00Z');
  const t0 = t(hist[0][0]);
  const t1 = Math.max(t(end), t0 + 864e5);
  const prices = hist.map(x => x[1]);
  let lo = Math.min(...prices), hi = Math.max(...prices);
  if (lo === hi) { lo -= 1; hi += 1; }
  const padL = detailed ? 64 : 2, padR = detailed ? 12 : 2, padT = detailed ? 12 : 3, padB = detailed ? 22 : 3;
  const x = d => padL + (t(d) - t0) / (t1 - t0) * (w - padL - padR);
  const y = v => padT + (hi - v) / (hi - lo) * (h - padT - padB);
  let d = '';
  hist.forEach((pt, i) => {
    d += i ? `H${x(pt[0]).toFixed(1)}V${y(pt[1]).toFixed(1)}` : `M${x(pt[0]).toFixed(1)},${y(pt[1]).toFixed(1)}`;
  });
  d += `H${(w - padR).toFixed(1)}`;
  let out = `<svg class="${detailed ? 'big' : 'spark'}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Evoluția prețului">`;
  if (detailed) {
    for (const v of [hi, (hi + lo) / 2, lo]) {
      out += `<line class="grid" x1="${padL}" x2="${w - padR}" y1="${y(v)}" y2="${y(v)}"/>` +
        `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${esc(leiShort(v))}</text>`;
    }
    out += `<text x="${padL}" y="${h - 5}">${dfmt(hist[0][0])}</text>` +
      `<text x="${w - padR}" y="${h - 5}" text-anchor="end">${dfmt(end)}</text>`;
    out += `<path class="area" d="${d}V${h - padB}H${padL}Z"/>`;
  }
  out += `<path class="line" d="${d}"/>`;
  if (detailed) {
    for (const pt of hist) {
      out += `<circle class="dot" cx="${x(pt[0])}" cy="${y(pt[1])}" r="3.5"><title>${dfmt(pt[0])}: ${esc(lei(pt[1]))}</title></circle>`;
    }
  }
  return out + '</svg>';
}

function detailRow(p, cols) {
  const pts = [...priceHist(p)].reverse().map((pt, i, arr) => {
    const older = arr[i + 1];
    const d = older ? pt[1] - older[1] : 0;
    return `<tr><td>${dfmt(pt[0])}</td><td class="num">${esc(lei(pt[1]))}</td>` +
      `<td class="num ${d < 0 ? 'down' : d > 0 ? 'up' : ''}">${older ? (d > 0 ? '+' : '') + esc(lei(d)) : ''}</td></tr>`;
  }).join('');
  return `<tr class="detail"><td colspan="${cols}"><div class="detail-grid">${narrow() ? chart(p, 380, 200, true) : chart(p, 900, 240, true)}
    <table><thead><tr><th>Data</th><th class="num">Preț</th><th class="num">Diferență</th></tr></thead><tbody>${pts}</tbody></table>
    </div></td></tr>`;
}

/* ------------------------------------------------------------ compatibilitate */
const SAME_MOUNT = { LGA1851: 'LGA1700', AM5: 'AM4' };

// [consum tipic W, sursă recomandată W]
const GPU_POWER = {
  'RTX 5090': [575, 1000], 'RTX 5080': [360, 850], 'RTX 5070 Ti': [300, 750], 'RTX 5070': [250, 650],
  'RTX 5060 Ti': [180, 600], 'RTX 5060': [145, 550], 'RTX 5050': [130, 550],
  'RTX 4090': [450, 850], 'RTX 4080 SUPER': [320, 750], 'RTX 4080': [320, 750], 'RTX 4070 Ti SUPER': [285, 700],
  'RTX 4070 Ti': [285, 700], 'RTX 4070 SUPER': [220, 650], 'RTX 4070': [200, 650], 'RTX 4060 Ti': [160, 550],
  'RTX 4060': [115, 550], 'RTX 3060': [170, 550], 'RTX 3050': [130, 550],
  'RX 9070 XT': [304, 750], 'RX 9070': [220, 650], 'RX 9060 XT': [160, 550], 'RX 7900 XTX': [355, 800],
  'RX 7900 XT': [315, 750], 'RX 7800 XT': [263, 700], 'RX 7700 XT': [245, 700], 'RX 7600 XT': [190, 600],
  'RX 7600': [165, 550], 'RX 6600': [132, 450], 'Arc B580': [190, 600], 'Arc B570': [150, 600],
};
const CASE_FITS = { 'E-ATX': ['E-ATX', 'ATX', 'mATX', 'ITX'], 'ATX': ['ATX', 'mATX', 'ITX'], 'mATX': ['mATX', 'ITX'], 'ITX': ['ITX'] };

// prima piesă din fiecare categorie – pe ea se fac verificările de compatibilitate
const picked = (b = build) => Object.fromEntries(
  CATS.map(([k]) => [k, b[k]?.[0] && G[k]?.items[b[k][0].pnk]]).filter(([, v]) => v));
// toate piesele din build care încă există în date
const lines = k => (build[k] || []).map(e => ({ ...e, p: G[k]?.items[e.pnk] })).filter(e => e.p);

function check(b) {
  const x = picked(b), out = [];
  const A = k => x[k]?.attrs || {};
  const add = (level, slots, text) => out.push({ level, slots, text });

  if (x.cpu && x.motherboard) {
    const a = A('cpu').socket, m = A('motherboard').socket;
    if (!a || !m) add('info', ['cpu', 'motherboard'], 'Nu am putut determina socket-ul procesorului sau al plăcii de bază – verifică manual.');
    else if (a !== m) add('error', ['cpu', 'motherboard'], `Socket diferit: procesorul e ${a}, placa de bază e ${m}.`);
    else add('ok', ['cpu', 'motherboard'], `Procesor și placă de bază pe același socket (${a}).`);
  }
  if (x.cpu && A('cpu').bundle) add('warn', ['cpu'], 'Produsul ales la procesor pare un pachet (set cu alte componente).');
  if (x.ram && x.motherboard) {
    const r = A('ram').ddr, m = A('motherboard').ddr;
    if (!r || !m) add('info', ['ram', 'motherboard'], 'Nu am putut determina tipul de memorie (DDR4/DDR5) – verifică manual.');
    else if (r !== m) add('error', ['ram', 'motherboard'], `Memoria e DDR${r}, dar placa de bază acceptă DDR${m}.`);
    else add('ok', ['ram', 'motherboard'], `Memorie DDR${r}, potrivită cu placa de bază.`);
  }
  if (x.ram && A('ram').sodimm) add('error', ['ram'], 'Memoria aleasă e SO-DIMM (de laptop), nu intră într-o placă de bază de desktop.');
  if (x.cooler && x.cpu) {
    const cs = A('cooler').sockets, only = A('cooler').only, a = A('cpu').socket, brand = A('cpu').brand;
    const same = SAME_MOUNT[a];                              // socket mai vechi cu aceleași găuri de montaj
    if (A('cooler').kind === 'Accesoriu') add('error', ['cooler'], 'Produsul ales la cooler e un accesoriu (kit de montare, fiting etc.), nu un cooler.');
    else if (cs && a) {
      if (cs.includes(a)) add('ok', ['cooler', 'cpu'], `Cooler-ul suportă ${a}.`);
      else if (same && cs.includes(same)) add('ok', ['cooler', 'cpu'], `Cooler-ul listează ${same}, care are același montaj ca ${a}.`);
      else add('error', ['cooler', 'cpu'], `Cooler-ul nu listează socket-ul ${a} (suportă: ${cs.join(', ')}).`);
    }
    else if (only && brand && only !== brand) add('error', ['cooler', 'cpu'], `Cooler-ul e doar pentru ${only}, iar procesorul e ${brand}.`);
    else add('info', ['cooler', 'cpu'], 'Nu am putut verifica dacă cooler-ul suportă socket-ul procesorului.');
  }
  if (x.case && x.motherboard) {
    const forms = A('case').forms, f = A('motherboard').form;
    if (!forms || !f) add('info', ['case', 'motherboard'], 'Nu am putut verifica formatul plăcii de bază față de carcasă.');
    else {
      const fits = new Set(forms.flatMap(c => CASE_FITS[c] || [c]));
      if (!fits.has(f)) add('error', ['case', 'motherboard'], `Placa de bază e ${f}, carcasa acceptă ${forms.join(' / ')}.`);
      else add('ok', ['case', 'motherboard'], `Placa de bază ${f} intră în carcasă.`);
    }
  }
  if (x.case && x.gpu && A('case').gpu_max && A('gpu').length) {
    if (A('gpu').length > A('case').gpu_max) add('error', ['case', 'gpu'], `Placa video are ${A('gpu').length} mm, carcasa acceptă maxim ${A('case').gpu_max} mm.`);
    else add('ok', ['case', 'gpu'], `Placa video (${A('gpu').length} mm) încape în carcasă (max ${A('case').gpu_max} mm).`);
  } else if (x.case && x.gpu) {
    add('info', ['case', 'gpu'], 'Verifică manual lungimea plăcii video față de spațiul din carcasă.');
  }
  const pw = power(x);
  if (x.psu) {
    const w = A('psu').watts;
    if (!w) add('info', ['psu'], 'Nu am putut determina puterea sursei.');
    else if (pw.known && w < pw.load) add('error', ['psu', 'gpu', 'cpu'], `Sursa de ${w} W e sub consumul estimat (~${pw.load} W).`);
    else if (pw.known && w < pw.rec) add('warn', ['psu', 'gpu'], `Sursa de ${w} W e sub recomandarea de ${pw.rec} W pentru acest build.`);
    else if (pw.known) add('ok', ['psu'], `Sursa de ${w} W acoperă recomandarea de ${pw.rec} W.`);
    if (x.case && A('case').has_psu) add('warn', ['psu', 'case'], 'Carcasa pare să vină deja cu sursă inclusă.');
  }
  if (x.cpu && !x.gpu && A('cpu').igpu === false) add('warn', ['cpu', 'gpu'], 'Procesorul nu are grafică integrată – ai nevoie de o placă video.');
  if (x.cpu && !x.cooler) add('info', ['cooler'], 'Nu ai ales cooler – verifică dacă procesorul vine cu unul în cutie.');
  return out;
}

function power(x) {
  const gm = x.gpu?.attrs?.model;
  const g = gm && GPU_POWER[gm];
  const cpuTdp = x.cpu?.attrs?.tdp;
  if (!x.gpu && !x.cpu) return { known: false };
  const gpuW = x.gpu ? (g ? g[0] : null) : 0;
  if (gpuW == null) return { known: false };
  const cpuW = Math.round((cpuTdp || 95) * 1.5);
  const extra = lines('fan').reduce((s, e) => s + e.q * (e.p.attrs?.pack || 1) * 4, 0) + lines('storage').reduce((s, e) => s + e.q * 8, 0);
  const load = gpuW + cpuW + 80 + extra;
  const rec = Math.max(x.gpu?.attrs?.psu_rec || 0, g ? g[1] : 0, Math.ceil(load * 1.35 / 50) * 50);
  return { known: true, load, rec, cpuGuess: x.cpu && !cpuTdp };
}

/* ------------------------------------------------------------- pagina Build */

function renderBuild() {
  current = null;
  const x = picked();
  let total = 0;
  const rows = CATS.map(([k, one]) => {
    const c = CAT[k], list = lines(k), has = G[k] && Object.keys(G[k].items).length;
    const label = `${one}${c.optional ? '<span class="sub">opțional</span>' : ''}`;
    if (!list.length) {
      return `<tr class="slot-empty"><td class="cat">${label}</td><td colspan="4">` +
        (has ? `<a class="btn${c.optional ? '' : ' primary'}" href="#/alege/${k}">+ Alege ${low(one)}</a>` : '<span class="muted">nicio căutare urmărită pentru categoria asta</span>') +
        '</td><td></td></tr>';
    }
    let html = list.map(({ pnk, q, p }, i) => {
      const s = stats(p), entry = (build[k] || []).find(e => e.pnk === pnk) || {};
      total += s.cur * q;
      const qty = c.multi
        ? `<span class="qty"><button data-act="qty" data-d="-1" data-slot="${k}" data-pnk="${esc(pnk)}" title="Mai puține">−</button><b>${q}</b><button data-act="qty" data-d="1" data-slot="${k}" data-pnk="${esc(pnk)}" title="Mai multe">+</button></span>`
        : `<a class="btn" href="#/alege/${k}">Schimbă</a>`;
      return `<tr class="slot"><td class="cat">${i ? '' : label}</td>
        <td class="c-sel"><div class="sel"><img alt="" src="${esc(safeUrl(p.img))}"><div><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a>
          <div>${chips(p, k)}${sellerTag(p)}${altexLink(p.name)}</div></div></div></td>
        <td class="num c-price"><span class="price">${esc(lei(s.cur * q))}</span>${q > 1 ? `<span class="sub">${q} × ${esc(lei(s.cur))}</span>` : ''}${s.atMin ? '<span class="sub down">minim istoric</span>' : ''}${s.prev == null ? '' : `<span class="sub ${s.delta < 0 ? 'down' : 'up'}">${s.delta < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(s.delta)))} (${s.pct.toFixed(1)}%) din ${dfmt(s.since)}</span>`}${sincePick(entry, p, s.cur)}</td>
        <td class="num nowrap c-hist"><span class="sub">minim ${dfmt(s.minDate)}</span>${esc(lei(s.min))}<span class="sub">maxim ${dfmt(s.maxDate)}</span>${esc(lei(s.max))}</td>
        <td class="c-chart">${chart(p, 120, 36, false)}</td>
        <td class="num nowrap c-act">${qty} <button data-act="remove" data-slot="${k}" data-pnk="${esc(pnk)}" title="Scoate din build">✕</button></td></tr>`;
    }).join('');
    if (c.multi) html += `<tr class="addmore"><td></td><td colspan="5"><a class="btn" href="#/alege/${k}">+ Mai adaugă ${low(one)}</a></td></tr>`;
    return html;
  }).join('');

  const pw = power(x);
  const issues = check(build);
  const all = CATS.flatMap(([k]) => lines(k));
  const noEmag = all.filter(e => !hasEmag(e.p)).length;
  if (pref.emagOnly && noEmag) issues.push({ level: 'warn', text: `${noEmag} ${noEmag === 1 ? 'piesă nu are' : 'piese nu au'} ofertă eMAG – la ${noEmag === 1 ? 'ea' : 'ele'} e afișat prețul altui vânzător.` });
  else if (!pref.emagOnly && all.length) {
    const other = all.filter(e => e.p.seller && e.p.seller !== 'eMAG').length;
    if (other) issues.push({ level: 'info', text: `${other} ${other === 1 ? 'piesă e vândută' : 'piese sunt vândute'} de alt vânzător decât eMAG (prețul cel mai mic). Bifează „doar oferte eMAG” ca să vezi prețurile eMAG.` });
  }
  const order = { error: 0, warn: 1, info: 2, ok: 3 };
  issues.sort((a, b) => order[a.level] - order[b.level]);

  $('#view').innerHTML = `<div class="build-grid"><div>
      <div class="table-wrap"><table class="build"><thead><tr><th>Componentă</th><th>Alegere</th><th class="num">Preț</th><th class="num">Minim / maxim</th><th>Evoluție</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="toolbar"><button data-act="share">Copiază link build</button><button data-act="clear">Golește build-ul</button>
        <label class="check"><input id="b-emag" type="checkbox" ${pref.emagOnly ? 'checked' : ''}> doar oferte eMAG (preț eMAG)</label></div>
    </div><aside>
      <div class="card total-card"><div class="total-label">Total build (${CATS.filter(([k]) => !CAT[k].optional && lines(k).length).length}/${CATS.filter(([k]) => !CAT[k].optional).length} piese de bază)</div>
        <div class="total">${esc(lei(total))}</div>
        ${(() => {
          const was = all.reduce((sum, e) => { const w = e.at && (useEmag(e.p) ? e.at.e : e.at.l); return w == null ? sum : sum + w * e.q; }, 0);
          const now = all.reduce((sum, e) => ((e.at && (useEmag(e.p) ? e.at.e : e.at.l)) == null ? sum : sum + stats(e.p).cur * e.q), 0);
          const d = now - was;
          return was && Math.abs(d) >= 0.005 ? `<div class="${d < 0 ? 'down' : 'up'}">${d < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(d)))} (${(Math.abs(d) / was * 100).toFixed(1)}%) față de ziua alegerii</div>` : '';
        })()}
        <div class="muted">${pw.known ? `Consum estimat ~${pw.load} W · sursă recomandată ≥ ${pw.rec} W${pw.cpuGuess ? ' (TDP procesor necunoscut, presupus 95 W)' : ''}` : ''}</div></div>
      ${all.length ? `<div class="card"><h2>Compară prețurile cu ziua</h2>
        <div class="toolbar"><input id="b-since" type="date" max="${today()}" value="${esc(all.map(e => e.on).filter(Boolean).sort()[0] || today())}">
          <button data-act="restamp">Aplică la toate</button></div>
        <div class="muted">Setează ziua de la care se măsoară scumpirea sau ieftinirea fiecărei piese. Prețul din acea zi e luat din istoric.</div></div>` : ''}
      <div class="card"><h2>Compatibilitate</h2><ul id="issues">${
        issues.map(i => `<li class="${i.level}">${esc(i.text)}</li>`).join('') ||
        '<li class="info">Alege cel puțin două componente ca să verific compatibilitatea.</li>'}</ul></div>
    </aside></div>`;
}

const buildLink = () => {
  const b = CATS.filter(([k]) => build[k]?.length)
    .map(([k]) => `${k}:` + build[k].map(e => e.pnk + (e.q > 1 ? '*' + e.q : '')).join('~')).join(',');
  return location.href.split('#')[0] + '#/build' + (b ? '?b=' + b : '');
};

/* ------------------------------------------------- pagini de listă cu filtre */

function getState(id) {
  const s = listState[id] ||= {};
  s.q ??= ''; s.pmin ??= ''; s.pmax ??= ''; s.sort ??= 'price'; s.sel ??= {};
  s.fav ??= false; s.compat ??= true; s.gone ??= false;
  return s;
}

const FACET_SHOWN = 8;   // câte valori arată un filtru înainte de „arată toate”

/** mode: 'pick' (alegi pentru build) | 'prices' | 'fav' */
function renderList({ id, mode, title, items, cat, facets, head }) {
  const st = getState(id);
  if (current?.id !== id) filtersOpen = false;
  current = { id, mode, items, cat, facets, st, limit: 100 };
  if (mode === 'pick') {
    for (const it of items) {
      it.bad = check({ ...build, [cat]: [{ pnk: it.pnk, q: 1 }] }).filter(i => i.level === 'error' && i.slots.includes(cat)).map(i => i.text);
    }
  }
  const listed = items.filter(it => it.p.listed);
  const facetHtml = facets.map(f => {
    const counts = new Map();
    for (const it of listed) for (const v of vals(it.p, f)) counts.set(v, (counts.get(v) || 0) + 1);
    if (counts.size < 2 && !(st.sel[f.key] || []).length) return '';
    const entries = [...counts];
    const numeric = entries.every(([v]) => typeof v === 'number');
    entries.sort(numeric ? (a, b) => a[0] - b[0] : (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    if (f.key === 'seller') entries.sort((a, b) => (b[0] === 'eMAG') - (a[0] === 'eMAG'));   // eMAG mereu primul
    const sel = new Set(st.sel[f.key] || []);
    return `<details class="facet" open><summary>${esc(f.label)}</summary><div class="facet-list">` +
      entries.map(([v, n], i) => `<label class="${i >= FACET_SHOWN && !sel.has(String(v)) ? 'extra' : ''}"><input type="checkbox" data-facet="${esc(f.key)}" value="${esc(v)}" ${sel.has(String(v)) ? 'checked' : ''}> ` +
        `<span>${esc(f.fmt(v))}</span><span class="cnt">${n}</span></label>`).join('') + '</div>' +
      (entries.length > FACET_SHOWN ? `<button class="link" data-act="facet-more" data-n="${entries.length}">arată toate (${entries.length})</button>` : '') + '</details>';
  }).join('');

  $('#view').innerHTML = `${head || ''}
    <div class="list-grid${filtersOpen ? ' show-filters' : ''}">
      <aside class="filters card">
        <div class="filter-head"><h2>Filtre</h2><button data-act="reset" class="link">resetează</button></div>
        <label class="field">Caută în nume<input id="f-q" type="search" value="${esc(st.q)}" placeholder="ex: 5070 Ti, alb"></label>
        <div class="field">Preț (lei)<div class="range"><input id="f-pmin" type="number" min="0" step="50" placeholder="min" value="${esc(st.pmin)}">
          <span>–</span><input id="f-pmax" type="number" min="0" step="50" placeholder="max" value="${esc(st.pmax)}"></div></div>
        <label class="check"><input id="f-emag" type="checkbox" ${pref.emagOnly ? 'checked' : ''}> doar oferte eMAG (preț eMAG)</label>
        ${mode === 'pick' ? `<label class="check"><input id="f-compat" type="checkbox" ${st.compat ? 'checked' : ''}> doar compatibile cu build-ul</label>` : ''}
        ${mode !== 'fav' ? `<label class="check"><input id="f-fav" type="checkbox" ${st.fav ? 'checked' : ''}> doar favorite ★</label>` : ''}
        ${mode !== 'pick' ? `<label class="check"><input id="f-gone" type="checkbox" ${st.gone ? 'checked' : ''}> și cele dispărute din listă</label>` : ''}
        ${facetHtml}
        <button class="primary filters-close" data-act="filters" id="f-apply">Arată produsele</button>
      </aside>
      <div>
        <div class="toolbar"><h2>${esc(title)}</h2><span id="summary" class="summary"></span>
          <button class="filters-toggle" data-act="filters" aria-expanded="${filtersOpen}">Filtre <span id="f-count" class="cnt"></span></button>
          <label class="sort">Sortare <select id="f-sort">
            ${[['price', 'Preț crescător'], ['-price', 'Preț descrescător'], ['drop', 'Cea mai mare scădere (%)'], ['dropabs', 'Cea mai mare scădere (lei)'], ['rise', 'Cea mai mare creștere (%)'], ['riseabs', 'Cea mai mare creștere (lei)'], ['vsmin', 'Cel mai aproape de minimul istoric'], ['name', 'Nume']]
              .map(([v, l]) => `<option value="${v}" ${st.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label></div>
        <div class="table-wrap"><table id="products"><thead><tr><th></th><th></th><th>Produs</th><th class="num">Preț acum</th>
          <th class="num">Minim</th><th class="num">Maxim</th><th>Evoluție</th><th></th></tr></thead><tbody></tbody></table></div>
        <div id="more"></div>
      </div>
    </div>`;
  drawRows();
}

function drawRows() {
  const { mode, items, facets, st, cat } = current;
  const q = st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const pmin = parseFloat(st.pmin), pmax = parseFloat(st.pmax);
  const active = facets.map(f => [f, new Set(st.sel[f.key] || [])]).filter(([, s]) => s.size);
  const rows = items.filter(it => {
    const p = it.p;
    if (!p.listed && (mode === 'pick' || (mode === 'prices' && !st.gone))) return false;
    if (mode === 'pick' && st.compat && it.bad.length) return false;
    if (mode !== 'fav' && st.fav && !favs.has(it.pnk)) return false;
    if (pref.emagOnly && mode !== 'fav' && !hasEmag(p)) return false;
    const c = cur(p);
    if (!isNaN(pmin) && c < pmin) return false;
    if (!isNaN(pmax) && c > pmax) return false;
    const n = p.name.toLowerCase();
    if (!q.every(w => n.includes(w))) return false;
    return active.every(([f, sel]) => vals(p, f).some(v => sel.has(String(v))));
  }).map(it => ({ ...it, s: stats(it.p) }));
  rows.sort({
    'price': (a, b) => a.s.cur - b.s.cur,
    '-price': (a, b) => b.s.cur - a.s.cur,
    'drop': (a, b) => a.s.pct - b.s.pct || a.s.cur - b.s.cur,
    'dropabs': (a, b) => a.s.delta - b.s.delta || a.s.cur - b.s.cur,
    'rise': (a, b) => b.s.pct - a.s.pct || a.s.cur - b.s.cur,
    'riseabs': (a, b) => b.s.delta - a.s.delta || a.s.cur - b.s.cur,
    'vsmin': (a, b) => (a.s.cur / a.s.min) - (b.s.cur / b.s.min) || a.s.cur - b.s.cur,
    'name': (a, b) => a.p.name.localeCompare(b.p.name, 'ro'),
  }[st.sort]);

  const drops = rows.filter(r => r.s.delta < 0).length, ups = rows.filter(r => r.s.delta > 0).length;
  $('#summary').innerHTML = `${rows.length} produse` +
    (rows.length ? ` · de la <b>${esc(lei(Math.min(...rows.map(r => r.s.cur))))}</b>` : '') +
    (drops ? ` · <span class="down">${drops} ieftiniri</span>` : '') + (ups ? ` · <span class="up">${ups} scumpiri</span>` : '');

  const nActive = active.reduce((n, [, sel]) => n + sel.size, 0) + (q.length ? 1 : 0) + (!isNaN(pmin) ? 1 : 0) + (!isNaN(pmax) ? 1 : 0) + (st.fav ? 1 : 0);
  if ($('#f-count')) $('#f-count').textContent = nActive ? `(${nActive})` : '';
  if ($('#f-apply')) $('#f-apply').textContent = `Arată ${rows.length} ${rows.length === 1 ? 'produs' : 'produse'}`;
  const shown = rows.slice(0, current.limit);
  $('#products tbody').innerHTML = shown.map(({ pnk, p, s, bad, gcat, glabel }) => {
    const c = gcat ?? cat;
    const change = s.prev == null ? ''
      : `<span class="sub ${s.delta < 0 ? 'down' : 'up'}">${s.delta < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(s.delta)))} (${s.pct.toFixed(1)}%) din ${dfmt(s.since)}</span>`;
    let action = '';
    if (mode === 'pick') action = `<button class="primary" data-act="add">${inBuild(cat, pnk) ? (CAT[cat].multi ? 'În build ✓ (+1)' : 'Ales ✓') : 'Adaugă'}</button>`;
    else if (c && CAT[c]) action = `<button data-act="add" data-cat="${c}" title="Pune în build la ${esc(CAT[c].one)}">${inBuild(c, pnk) ? 'în build ✓' : '+ build'}</button>`;
    let html = `<tr class="row${p.listed ? '' : ' gone'}${bad?.length ? ' bad' : ''}" data-pnk="${esc(pnk)}">
      <td class="c-star"><button class="star${favs.has(pnk) ? ' on' : ''}" data-act="fav" title="Favorite" aria-label="Favorite" aria-pressed="${favs.has(pnk)}">★</button></td>
      <td class="c-img"><img loading="lazy" alt="" src="${esc(safeUrl(p.img))}"></td>
      <td class="c-name"><a class="name" href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a>
        ${s.atMin ? '<span class="badge">minim istoric</span>' : ''}${p.listed ? '' : `<span class="badge off">dispărut din ${dfmt(p.last_seen)}</span>`}
        <div>${glabel ? `<span class="chip cat">${esc(glabel)}</span>` : ''}${chips(p, c)}${sellerTag(p)}${altexLink(p.name)}</div>
        ${bad?.length ? `<div class="reason">${esc(bad.join(' '))}</div>` : ''}</td>
      <td class="num c-price"><span class="price">${esc(lei(s.cur))}</span>${change}</td>
      <td class="num c-min" data-label="Minim">${esc(lei(s.min))}<span class="sub">${dfmt(s.minDate)}</span></td>
      <td class="num c-max" data-label="Maxim">${esc(lei(s.max))}<span class="sub">${dfmt(s.maxDate)}</span></td>
      <td class="c-chart">${chart(p, 120, 36, false)}</td>
      <td class="num c-act">${action}</td></tr>`;
    if (open.has(pnk)) html += detailRow(p, 8);
    return html;
  }).join('') || `<tr><td colspan="8" class="empty">${
    mode === 'fav' ? 'Nu ai încă favorite. Apasă pe ★ lângă un produs din pagina de prețuri.' : 'Niciun produs nu se potrivește cu filtrele.'}</td></tr>`;
  $('#more').innerHTML = rows.length > shown.length
    ? `<button data-act="more">Arată încă 100 (${rows.length - shown.length} rămase)</button>` : '';
}

const entries = g => Object.entries(g.items).map(([pnk, p]) => ({ pnk, p }));

function renderPick(cat) {
  const g = G[cat];
  if (!g || !CAT[cat]) return go('#/build');
  renderList({
    id: 'pick-' + cat, mode: 'pick', cat, items: entries(g), facets: facetsFor(cat),
    title: 'Alege ' + low(CAT[cat].one),
    head: '<div class="page-head"><a class="btn" href="#/build">← Înapoi la build</a></div>',
  });
}

function renderPrices(key) {
  const g = G[key] || G[store.get('emag-last', '')] || groups[0];
  if (!g) throw new Error('Nu există încă date.');
  store.set('emag-last', g.key);
  const head = '<div class="page-head cats">' + groups.map(x =>
    `<a class="pill${x === g ? ' active' : ''}" href="#/preturi/${esc(x.key)}">${esc(x.label)} <span class="cnt">${Object.values(x.items).filter(p => p.listed).length}</span></a>`).join('') + '</div>';
  renderList({
    id: 'prices-' + g.key, mode: 'prices', cat: g.cat, items: entries(g), facets: facetsFor(g.cat),
    title: g.label, head,
  });
  const cats = $('.page-head.cats'), on = cats?.querySelector('.pill.active');
  if (on) cats.scrollLeft = on.offsetLeft - cats.offsetLeft - (cats.clientWidth - on.offsetWidth) / 2;
}

function renderFavs() {
  const items = [];
  for (const g of groups) for (const [pnk, p] of Object.entries(g.items)) {
    if (favs.has(pnk)) items.push({ pnk, p, gcat: g.cat, glabel: g.label });
  }
  renderList({ id: 'fav', mode: 'fav', cat: null, items, facets: [SELLER], title: 'Favorite' });
}

/* ------------------------------------------------------------ build-uri exemplu */
// Exemplele se calculează în browser din prețurile curente: pentru fiecare buget se alege perechea
// procesor + placă video cu cel mai bun scor care încape în buget, cu restul pieselor cele mai ieftine
// de la mărci cunoscute. Tabelele de mai jos sunt orientative și se pot ajusta liber.

const EXAMPLE_BUDGETS = [5000, 10000, 15000];
const EXAMPLE_PLATFORMS = [
  { id: 'amd', label: 'AMD + AMD', cpu: 'AMD', gpu: 'AMD' },
  { id: 'intel', label: 'Intel + nVidia', cpu: 'Intel', gpu: 'nVidia' },
];
// scor relativ de performanță în jocuri (mai mare = mai rapid)
const GPU_SCORE = {
  'RTX 5090': 200, 'RTX 5080': 150, 'RTX 5070 Ti': 125, 'RTX 5070': 100, 'RTX 5060 Ti': 78, 'RTX 5060': 62, 'RTX 5050': 48,
  'RTX 4060': 52, 'RTX 3060': 42, 'RTX 3050': 32,
  'RX 9070 XT': 120, 'RX 9070': 105, 'RX 9060 XT': 75, 'RX 7900 XTX': 135, 'RX 7900 XT': 110, 'RX 7800 XT': 90,
  'RX 7700 XT': 78, 'RX 7600 XT': 55, 'RX 7600': 50, 'RX 6600': 40,
};
const CPU_SCORE = {
  '5500': 44, '5600': 50, '5600X': 52, '5700X': 58, '5700X3D': 68, '5800X': 60, '5800X3D': 74, '5900X': 66, '5950X': 70,
  '7500F': 62, '7600': 64, '7600X': 66, '7700': 70, '7700X': 72, '7800X3D': 90, '7900': 76, '7900X': 78, '7950X': 82, '7950X3D': 92,
  '8400F': 54, '8700F': 62, '9600': 70, '9600X': 72, '9700X': 78, '9800X3D': 100, '9900X': 84, '9900X3D': 96, '9950X': 88, '9950X3D': 100,
  '12100': 36, '12400': 48, '12600K': 58, '12700': 64, '12700K': 68, '12900K': 74, '13100': 38, '13400': 54, '13500': 58,
  '13600K': 70, '13700': 74, '13700K': 78, '13900K': 86, '14100': 40, '14400': 56, '14500': 60, '14600K': 72, '14700': 78,
  '14700K': 82, '14900K': 88, 'U225': 60, 'U235': 64, 'U245K': 72, 'U250K': 75, 'U265': 78, 'U265K': 82, 'U270K': 85, 'U285K': 90,
};
// mărci acceptate pentru piesele „de umplutură” (ca exemplele să nu aleagă produse no-name)
const GOOD = {
  motherboard: ['ASUS', 'MSI', 'Gigabyte', 'ASRock', 'Biostar'],
  ram: ['Kingston', 'Corsair', 'G.Skill', 'Crucial', 'ADATA', 'XPG', 'Patriot', 'TeamGroup', 'Lexar', 'Goodram', 'PNY', 'Samsung', 'Silicon Power'],
  storage: ['Samsung', 'Kingston', 'Crucial', 'WD', 'ADATA', 'XPG', 'Lexar', 'Kioxia', 'Seagate', 'SK Hynix', 'Patriot', 'PNY', 'Goodram', 'Silicon Power', 'Corsair', 'TeamGroup', 'Transcend'],
  psu: ['Corsair', 'Seasonic', 'be quiet!', 'Cooler Master', 'Thermaltake', 'DeepCool', 'MSI', 'ASUS', 'Gigabyte', 'FSP', 'Chieftec', 'Enermax', 'NZXT', 'Antec', 'Endorfy', 'Montech', 'SilverStone', 'Super Flower', 'XPG', 'Sharkoon', 'Zalman'],
  cooler: ['Arctic', 'Thermalright', 'DeepCool', 'Noctua', 'be quiet!', 'Cooler Master', 'Endorfy', 'ID-Cooling', 'Corsair', 'Zalman', 'Thermaltake', 'Montech'],
};
const GOLD_PSU_FROM = 9000;   // de la ce buget sursa trebuie să fie cel puțin 80+ Gold
const GOLD = /Gold|Platinum|Titanium/;
const NEW_SOCKETS = ['AM5', 'LGA1851'];   // platforme actuale: la performanță apropiată sunt preferate celor vechi
const NEW_SOCKET_BONUS = 3;
const DDR5_FROM = 14000;   // de la ce buget exemplele cer obligatoriu memorie DDR5
const ENTRY_CHIPSET = /^(A320|A520|A620|H410|H510|H610|H810)$/;
const JUNK = /resigilat|refurbished|second[\s-]?hand|reconditionat|laptop|server|\bECC\b|RDIMM|registered|\bset\b|\bkit placa/i;

function cpuKey(name) {
  let m = name.match(/Ryzen\s+\d\s+(?:PRO\s+)?(\d{4}(?:X3D|X|F)?)/i);
  if (m) return m[1].toUpperCase();
  m = name.match(/i[3579][- ](\d{5})([A-Z]*)/i);
  if (m) return m[1] + (/K/i.test(m[2]) ? 'K' : '');
  m = name.match(/Ultra\s+\d\s+(\d{3})([A-Z]*)/i);
  return m ? 'U' + m[1] + (/K/i.test(m[2]) ? 'K' : '') : null;
}

let exRec = {};             // categorie -> Map(pnk -> eticheta recomandării); umplut de renderExamples
const REC_BONUS = 2;        // cât cântărește o recomandare la alegerea procesorului și a plăcii video
/** Produsele dintr-o categorie vândute de eMAG care trec un test, sortate după prețul eMAG. */
function pool(cat, test) {
  return Object.entries(G[cat]?.items || {})
    .filter(([, p]) => p.listed && hasEmag(p) && !JUNK.test(p.name) && test(p, p.attrs || {}))
    .map(([pnk, p]) => ({ pnk, p, a: p.attrs || {}, price: emagPrice(p), rec: exRec[cat]?.get(pnk) || null }))
    .sort((x, y) => x.price - y.price);
}
/** Păstrează doar cea mai ieftină ofertă pentru fiecare cheie (model). */
function cheapestBy(list, key) {
  const best = new Map();
  for (const it of list) { const k = key(it); if (k && !best.has(k)) best.set(k, it); }
  return [...best.values()];
}

function makeExample(platform, budget) {
  const big = budget >= 9000;
  const brandOk = cat => (p, a) => GOOD[cat].includes(a.brand);
  const cpus = cheapestBy(pool('cpu', (p, a) => a.brand === platform.cpu && !a.bundle && a.socket && CPU_SCORE[cpuKey(p.name)] && emagPrice(p) >= 250),
    it => cpuKey(it.p.name)).map(it => ({ ...it, score: CPU_SCORE[cpuKey(it.p.name)] }));
  const gpus = cheapestBy(pool('gpu', (p, a) => a.maker === platform.gpu && a.brand && GPU_SCORE[a.model]),
    it => it.a.model + '/' + (it.a.gb || '')).map(it => ({ ...it, score: GPU_SCORE[it.a.model] / 2 * (it.a.gb && it.a.gb <= 8 && it.a.model.includes('60 Ti') ? 0.92 : 1) }));
  const mobos = pool('motherboard', (p, a) => brandOk('motherboard')(p, a) && a.socket && a.ddr);
  const rams = pool('ram', (p, a) => brandOk('ram')(p, a) && a.ddr && !a.sodimm && (a.gb || 0) >= (big ? 32 : 16) && (a.ddr < 5 || !a.mhz || a.mhz >= 5200));
  const ssds = pool('storage', (p, a) => brandOk('storage')(p, a) && a.kind === 'SSD' && a.iface === 'NVMe' && (a.gb || 0) >= 480);
  const ssd = ssds.find(x => x.a.gb >= (big ? 960 : 480));
  const ddrChoices = budget >= DDR5_FROM ? [5] : [4, 5];        // la bugete mari, doar platforme DDR5
  const psus = pool('psu', (p, a) => brandOk('psu')(p, a) && a.watts && a.cert);
  const cases = pool('case', (p, a) => a.brand && a.forms && !a.has_psu && emagPrice(p) >= 150);
  const coolers = pool('cooler', (p, a) => brandOk('cooler')(p, a) && a.kind === 'Aer' && emagPrice(p) >= (big ? 120 : 70));
  if (!ssd || !cases.length) return null;

  // partea fixă pentru un socket: placă de bază + RAM + carcasă + cooler, varianta cea mai ieftină.
  // Procesoarele de vârf (hi) cer placă de bază peste chipseturile de intrare și un cooler mai serios.
  const caseFloor = budget >= 14000 ? 350 : big ? 250 : 150;
  const memo = {};
  const baseFor = (socket, hi) => {
    const key = socket + (hi ? '+' : '');
    if (key in memo) return memo[key];
    let best = null;
    for (const ddr of ddrChoices) {
      const mb = mobos.find(m => m.a.socket === socket && m.a.ddr === ddr && !(hi && ENTRY_CHIPSET.test(m.a.chipset || '')));
      const ram = rams.find(r => r.a.ddr === ddr);
      if (!mb || !ram) continue;
      const pc = cases.find(c => c.price >= caseFloor && (!mb.a.form || c.a.forms.flatMap(f => CASE_FITS[f] || [f]).includes(mb.a.form)));
      const ok = c => c.price >= (hi ? 180 : 0);
      const cool = coolers.find(c => ok(c) && c.a.sockets?.includes(socket));
      if (!pc || !cool) continue;
      const cost = mb.price + ram.price + pc.price + cool.price;
      if (!best || cost < best.cost) best = { motherboard: mb, ram, case: pc, cooler: cool, cost };
    }
    return (memo[key] = best);
  };

  let pick = null, cheapest = null;
  for (const cpu of cpus) {
    const base = baseFor(cpu.a.socket, cpu.score >= 72);
    if (!base) continue;
    for (const gpu of gpus) {
      if (cpu.score < 40 + 0.4 * gpu.score) continue;               // procesor prea slab pentru placa video
      if (cpu.score > 50 + 0.85 * gpu.score) continue;              // procesor mult prea scump pentru placa video
      const need = power({ cpu: cpu.p, gpu: gpu.p }).rec;
      const psu = psus.find(x => x.a.watts >= need && (budget < GOLD_PSU_FROM || GOLD.test(x.a.cert)));
      if (!psu) continue;
      const total = base.cost + ssd.price + cpu.price + gpu.price + psu.price;
      // placa video contează cel mai mult în jocuri; procesorul doar departajează
      const cand = { total, score: gpu.score + cpu.score * 0.25 + (NEW_SOCKETS.includes(cpu.a.socket) ? NEW_SOCKET_BONUS : 0) + (gpu.rec ? REC_BONUS : 0) + (cpu.rec ? REC_BONUS : 0), parts: { cpu, cooler: base.cooler, motherboard: base.motherboard, ram: base.ram, storage: ssd, gpu, case: base.case, psu } };
      if (!cheapest || total < cheapest.total) cheapest = cand;
      if (total <= budget && (!pick || cand.score > pick.score || (cand.score === pick.score && total < pick.total))) pick = cand;
    }
  }
  if (pick) {
    // Ce rămâne din buget se cheltuie pe upgrade-uri, în ordinea de mai jos; fiecare se aplică doar dacă încape.
    const P = pick.parts, socket = P.cpu.a.socket, hi = P.cpu.score >= 72;
    const entry = m => ENTRY_CHIPSET.test(m.a.chipset || '');
    const fits = (mb, c) => !mb.a.form || c.a.forms.flatMap(f => CASE_FITS[f] || [f]).includes(mb.a.form);
    const swap = (changes, anyPrice) => {
      if (Object.values(changes).some(it => !it)) return false;
      const delta = Object.entries(changes).reduce((sum, [k, it]) => sum + it.price - P[k].price, 0);
      if ((delta <= 0 && !anyPrice) || pick.total + delta > budget) return false;
      Object.assign(P, changes);
      pick.total += delta;
      return true;
    };
    // încearcă, de la cea mai ieftină, variantele recomandate în ghiduri care respectă aceleași condiții
    const toRec = (k, list, ok, wrap = it => ({ [k]: it })) => {
      if (P[k].rec) return;
      for (const it of list) if (it.rec && ok(it) && swap(wrap(it), true)) return;
    };
    const withBoard = mb => (fits(mb, P.case) ? { motherboard: mb } : { motherboard: mb, case: cases.find(c => c.price >= caseFloor && fits(mb, c)) });
    const need = power({ cpu: P.cpu.p, gpu: P.gpu.p }).rec;
    [
      () => {                                                     // 1. platformă DDR5
        if (P.ram.a.ddr === 5) return;
        const mb = mobos.find(m => m.a.socket === socket && m.a.ddr === 5 && !(hi && entry(m)));
        if (mb) swap({ ...withBoard(mb), ram: rams.find(r => r.a.ddr === 5 && r.a.gb >= P.ram.a.gb) });
      },
      () => { if (P.ram.a.gb < 32) swap({ ram: rams.find(r => r.a.ddr === P.ram.a.ddr && r.a.gb >= 32) }); },   // 2. 32 GB RAM
      // 2b. unde există o variantă recomandată în ghiduri care încape în buget, o preferă
      () => toRec('cooler', coolers, c => c.a.sockets?.includes(socket)),
      () => toRec('psu', psus, x => x.a.watts >= need && (budget < GOLD_PSU_FROM || GOLD.test(x.a.cert))),
      () => toRec('motherboard', mobos, m => m.a.socket === socket && m.a.ddr === P.ram.a.ddr && !(hi && entry(m)), withBoard),
      () => toRec('ram', rams, r => r.a.ddr === P.ram.a.ddr && r.a.gb >= P.ram.a.gb),
      () => toRec('storage', ssds, x => x.a.gb >= P.storage.a.gb),
      () => toRec('case', cases, c => fits(P.motherboard, c)),
      () => {                                                     // 3. placă de bază peste chipseturile de intrare
        if (!entry(P.motherboard)) return;
        const mb = mobos.find(m => m.a.socket === socket && m.a.ddr === P.ram.a.ddr && m.a.chipset && !entry(m));
        if (mb) swap(withBoard(mb));
      },
      () => { if (P.storage.a.gb < 960) swap({ storage: ssds.find(x => x.rec && x.a.gb >= 960) }) || swap({ storage: ssds.find(x => x.a.gb >= 960) }); },                     // 4. SSD de 1 TB
      () => { if (!GOLD.test(P.psu.a.cert)) swap({ psu: psus.find(x => x.a.watts >= need && GOLD.test(x.a.cert)) }); },   // 5. sursă Gold
      () => { if (!P.cooler.rec && P.cooler.price < 180) swap({ cooler: coolers.find(c => c.price >= 180 && c.a.sockets?.includes(socket)) }); },   // 6. cooler mai bun
      () => { if (big && P.storage.a.gb < 1900) swap({ storage: ssds.find(x => x.rec && x.a.gb >= 1900) }) || swap({ storage: ssds.find(x => x.a.gb >= 1900) }); },            // 7. SSD de 2 TB
      () => { if (!P.case.rec && P.case.price < 350) swap({ case: cases.find(c => c.price >= 350 && fits(P.motherboard, c)) }); },   // 8. carcasă mai bună
    ].forEach(step => step());
  }
  const res = pick || cheapest;
  if (!res) return null;
  res.over = !pick;
  res.build = Object.fromEntries(Object.entries(res.parts).map(([k, it]) => [k, [{ pnk: it.pnk, q: 1 }]]));
  res.issues = check(res.build).filter(i => i.level === 'error');
  return res;
}

let examples = [];
async function renderExamples() {
  current = null;
  examples = [];
  try { await loadRecs(); } catch { /* fără recomandări: exemplele se fac doar după preț */ }
  if (!location.hash.startsWith('#/exemple')) return;
  exRec = Object.fromEntries(CATS.map(([k]) => [k, recMap(k)]));
  const cards = EXAMPLE_BUDGETS.map(budget => `<h2 class="ex-budget">Buget ${esc(leiShort(budget))}</h2><div class="ex-grid">` +
    EXAMPLE_PLATFORMS.map(pl => {
      const ex = makeExample(pl, budget);
      if (!ex) return `<div class="card"><h2>${esc(pl.label)}</h2><p class="muted">Nu am găsit destule piese potrivite în datele curente.</p></div>`;
      const i = examples.push(ex) - 1;
      const pw = power({ cpu: ex.parts.cpu.p, gpu: ex.parts.gpu.p });
      return `<div class="card ex"><div class="ex-head"><h2>${esc(pl.label)}</h2><span class="total">${esc(lei(ex.total))}</span></div>
        <div class="muted">${ex.over ? `<span class="up">Nu încape în ${esc(leiShort(budget))} – acesta e cel mai ieftin build posibil.</span>` : `rămân ${esc(leiShort(budget - ex.total))} din buget`}
          · consum ~${pw.load} W${ex.issues.length ? ` · <span class="up">${ex.issues.length} probleme de compatibilitate</span>` : ''}</div>
        <table>${CATS.filter(([k]) => ex.parts[k]).map(([k, one]) => { const it = ex.parts[k]; return `<tr><td class="cat">${one}</td>
          <td><a href="${esc(safeUrl(it.p.url))}" target="_blank" rel="noopener">${esc(it.p.name)}</a><div>${chips(it.p, k)}<span class="seller emag">vândut de eMAG</span>${it.rec ? `<span class="badge" title="Apare în pagina Recomandări: ${esc(it.rec)}">recomandat</span>` : ''}</div></td>
          <td class="num">${esc(lei(it.price))}</td></tr>`; }).join('')}</table>
        <button class="primary" data-act="use-example" data-i="${i}">Pune în build</button></div>`;
    }).join('') + '</div>').join('');
  $('#view').innerHTML = `<p class="summary">Build-uri generate automat din prețurile de acum, <b>doar din produse vândute de eMAG</b>
    (la prețul eMAG): perechea procesor + placă video cu cel mai bun raport care încape în buget, iar restul pieselor cele mai ieftine
    de la mărci cunoscute. Unde un model din pagina <a href="#/recomandari">Recomandări</a> e vândut de eMAG și încape în buget, e preferat și marcat „recomandat”. Sunt puncte de plecare – apasă „Pune în build” și schimbă ce vrei.</p>${cards}`;
}

/* --------------------------------------------------------------- recomandări */
// Lista vine din recommendations.json (modele recomandate în ghiduri publice, cu surse). Aici doar se caută
// fiecare model printre produsele urmărite și se arată cea mai ieftină ofertă și cea mai ieftină ofertă eMAG.

let recs = null;
async function loadRecs() {
  if (!recs) recs = await fetch('recommendations.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw 0; return r.json(); });
  return recs;
}
/** pnk -> eticheta recomandării, pentru toate produsele dintr-o categorie care apar în recommendations.json */
function recMap(cat) {
  const out = new Map();
  for (const pick of recs?.cats?.[cat]?.picks || []) for (const o of recOffers(cat, pick)) if (!out.has(o.pnk)) out.set(o.pnk, pick.label);
  return out;
}
function recOffers(cat, pick) {
  let res, not;
  try { res = pick.match.map(m => new RegExp(m, 'i')); not = pick.not ? new RegExp(pick.not, 'i') : null; } catch { return []; }
  return Object.entries(G[cat]?.items || {})
    .filter(([, p]) => p.listed && !JUNK.test(p.name) && p.attrs?.kind !== 'Accesoriu' && res.every(r => r.test(p.name)) && !(not && not.test(p.name)))
    .map(([pnk, p]) => ({ pnk, p }));
}
function recOfferRow(cat, o, price, tag) {
  return `<div class="rec-offer"><a href="${esc(safeUrl(o.p.url))}" target="_blank" rel="noopener">${esc(o.p.name)}</a>
    <span class="num">${esc(lei(price))}</span>${tag}
    <button data-act="add" data-cat="${cat}" data-pnk="${esc(o.pnk)}">${inBuild(cat, o.pnk) ? 'în build ✓' : '+ build'}</button></div>`;
}
async function renderRecs() {
  current = null;
  if (!recs) {
    $('#view').innerHTML = '<p class="summary">Se încarcă recomandările…</p>';
    try { await loadRecs(); }
    catch { $('#view').innerHTML = '<p class="summary">Nu am putut încărca recommendations.json.</p>'; return; }
    if (!location.hash.startsWith('#/recomandari')) return;
  }
  const cards = CATS.filter(([k]) => recs.cats?.[k]).map(([k, , many]) => {
    const c = recs.cats[k];
    const picks = (c.picks || []).map(pick => {
      const offers = recOffers(k, pick);
      const cheapest = offers.slice().sort((a, b) => a.p.history.at(-1)[1] - b.p.history.at(-1)[1])[0];
      const emag = offers.filter(o => hasEmag(o.p)).sort((a, b) => emagPrice(a.p) - emagPrice(b.p))[0];
      let rows = '<div class="muted">Nu apare acum în produsele citite de pe eMAG.</div>';
      if (cheapest) {
        const cp = cheapest.p.history.at(-1)[1];
        const sameAsEmag = emag && emag.pnk === cheapest.pnk && emagPrice(emag.p) === cp;
        rows = sameAsEmag ? recOfferRow(k, emag, cp, '<span class="seller emag">vândut de eMAG</span>')
          : recOfferRow(k, cheapest, cp, `<span class="seller">${esc(sellerOf(cheapest.p) ? 'vândut de ' + sellerOf(cheapest.p) : 'cel mai ieftin')}</span>`)
            + (emag ? recOfferRow(k, emag, emagPrice(emag.p), '<span class="seller emag">vândut de eMAG</span>') : '<div class="muted">Fără ofertă eMAG acum.</div>');
        rows += `<div class="muted">${offers.length} ${offers.length === 1 ? 'ofertă' : 'oferte'} pentru acest model</div>`;
      }
      return `<div class="rec"><div class="rec-head"><b>${esc(pick.label)}</b><span class="badge">${esc(pick.tier || '')}</span>${altexLink(pick.label)}</div>
        <div class="rec-why">${esc(pick.why || '')}</div>${rows}</div>`;
    }).join('');
    const src = (c.sources || []).map(x => `<a href="${esc(/^https:\/\//.test(x.url || '') ? x.url : '')}" target="_blank" rel="noopener noreferrer">${esc(x.name)}</a>`).join(' · ');
    return `<div class="card"><h2>${esc(many)}</h2>${picks}<div class="rec-src muted">Surse: ${src}</div></div>`;
  }).join('');
  $('#view').innerHTML = `<p class="summary">${esc(recs.note || '')} Actualizate la ${esc(recs.updated || '?')}.
    Verificările de compatibilitate nu se aplică aici – după ce adaugi o piesă, uită-te la pagina Build PC.</p><div class="rec-grid">${cards}</div>`;
}

/* ---------------------------------------------------------- rutare și evenimente */

const go = hash => { if (location.hash === hash) route(); else location.hash = hash; };

function route() {
  const [path, query] = (location.hash.replace(/^#\/?/, '') || 'build').split('?');
  const [page, arg] = path.split('/');
  const b = new URLSearchParams(query || '').get('b');
  if (b != null) {
    const old = Object.fromEntries(Object.entries(build).flatMap(([k, l]) => l.map(e => [k + '/' + e.pnk, e])));   // păstrează ziua alegerii
    for (const k of Object.keys(build)) delete build[k];
    for (const pair of b.split(',')) {
      const [k, list] = pair.split(':');
      if (!CAT[k] || !list) continue;
      const items = list.split('~').map(x => { const [pnk, q] = x.split('*'); const o = old[k + '/' + pnk]; return { pnk, q: Math.max(1, Math.min(20, parseInt(q) || 1)), ...(o?.at ? { at: o.at, on: o.on } : {}) }; })
        .filter(e => G[k]?.items[e.pnk]);
      if (items.length) build[k] = CAT[k].multi ? items : items.slice(0, 1);
    }
    saveBuild();
    history.replaceState(null, '', '#/build');
  }
  stampBuild();
  const tab = page === 'alege' ? 'build' : page;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  const where = location.hash.split('?')[0];
  if (where !== lastRoute) window.scrollTo(0, 0);   // o bifă care doar redesenează pagina nu te mai aruncă sus
  lastRoute = where;
  if (page === 'alege') renderPick(arg);
  else if (page === 'preturi') renderPrices(decodeURIComponent(arg || ''));
  else if (page === 'favorite') renderFavs();
  else if (page === 'exemple') renderExamples();
  else if (page === 'recomandari') renderRecs();
  else renderBuild();
}

function readFilters() {
  const st = current.st;
  if ($('#f-emag').checked !== pref.emagOnly) {      // schimbă sursa de preț: redesenează tot, cu filtrele recalculate
    pref.emagOnly = $('#f-emag').checked;
    store.set('emag-pref', pref);
    return route();
  }
  st.q = $('#f-q').value; st.pmin = $('#f-pmin').value; st.pmax = $('#f-pmax').value; st.sort = $('#f-sort').value;
  if ($('#f-compat')) st.compat = $('#f-compat').checked;
  if ($('#f-fav')) st.fav = $('#f-fav').checked;
  if ($('#f-gone')) st.gone = $('#f-gone').checked;
  st.sel = {};
  document.querySelectorAll('[data-facet]:checked').forEach(c => (st.sel[c.dataset.facet] ||= []).push(c.value));
  store.set('emag-filters', listState);
  current.limit = 100;
  drawRows();
}

function onClick(e) {
  const btn = e.target.closest('[data-act]');
  const act = btn?.dataset.act;
  const row = e.target.closest('tr.row');
  const pnk = row?.dataset.pnk || btn?.dataset.pnk;
  if (act === 'remove') {
    build[btn.dataset.slot] = (build[btn.dataset.slot] || []).filter(e => e.pnk !== btn.dataset.pnk);
    saveBuild(); renderBuild();
  }
  else if (act === 'qty') {
    const e = (build[btn.dataset.slot] || []).find(x => x.pnk === btn.dataset.pnk);
    if (e) e.q = Math.max(1, Math.min(20, e.q + Number(btn.dataset.d)));
    saveBuild(); renderBuild();
  }
  else if (act === 'restamp') { const d = $('#b-since').value; if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today()) { restampBuild(d); renderBuild(); } }
  else if (act === 'clear') { for (const k of Object.keys(build)) delete build[k]; saveBuild(); renderBuild(); }
  else if (act === 'share') {
    navigator.clipboard.writeText(buildLink()).then(
      () => { btn.textContent = 'Link copiat'; }, () => { prompt('Copiază linkul:', buildLink()); });
  }
  else if (act === 'use-example') {
    const ex = examples[Number(btn.dataset.i)];
    const mine = CATS.some(([k]) => !CAT[k].optional && lines(k).length);
    if (ex && (!mine || confirm('Înlocuiesc piesele de bază din build-ul tău cu acest exemplu?'))) {
      Object.assign(build, JSON.parse(JSON.stringify(ex.build)));
      stampBuild();
      pref.emagOnly = true;                      // exemplele sunt la prețuri eMAG; build-ul le arată la fel
      store.set('emag-pref', pref);
      saveBuild(); go('#/build');
    }
  }
  else if (act === 'filters') {
    filtersOpen = !filtersOpen;
    const grid = $('.list-grid');
    grid.classList.toggle('show-filters', filtersOpen);
    $('.filters-toggle').setAttribute('aria-expanded', filtersOpen);
    (filtersOpen ? grid : $('.toolbar')).scrollIntoView({ block: 'start' });
  }
  else if (act === 'reset') { listState[current.id] = {}; store.set('emag-filters', listState); route(); }
  else if (act === 'facet-more') {
    const all = btn.closest('.facet').classList.toggle('all');
    btn.textContent = all ? 'arată mai puține' : `arată toate (${btn.dataset.n})`;
  }
  else if (act === 'more') { current.limit += 100; drawRows(); }
  else if (act === 'fav' && pnk) {
    favs.has(pnk) ? favs.delete(pnk) : favs.add(pnk);
    saveFavs();
    if (current.mode === 'fav') renderFavs(); else drawRows();
  }
  else if (act === 'add' && pnk) {
    const cat = btn.dataset.cat || current.cat;
    addToBuild(cat, pnk); saveBuild();
    go('#/build');
  }
  else if (row && !e.target.closest('a, button')) { open.has(pnk) ? open.delete(pnk) : open.add(pnk); drawRows(); }
}

/* ------------------------------------------------------------ export / import */

function exportData() {
  const data = { app: 'emag-tracker', version: 1, exported: new Date().toISOString(), build, favs: [...favs], filters: listState };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = `emag-tracker-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $('#backup-msg').textContent = 'Fișier descărcat.';
}

/** Validează un fișier exportat; întoarce datele curățate sau aruncă o eroare cu mesaj. */
function parseBackup(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error('Fișierul nu e un export valid.'); }
  if (d?.app !== 'emag-tracker' || typeof d.build !== 'object' || !Array.isArray(d.favs)) throw new Error('Fișierul nu e un export eMAG Tracker.');
  const b = {};
  for (const [k, list] of Object.entries(d.build || {})) {
    if (!CAT[k] || !Array.isArray(list)) continue;
    const items = list.filter(e => e && typeof e.pnk === 'string')
      .map(e => ({ pnk: e.pnk, q: Math.max(1, Math.min(20, parseInt(e.q) || 1)) }));
    if (items.length) b[k] = CAT[k].multi ? items : items.slice(0, 1);
  }
  return {
    build: b,
    favs: d.favs.filter(x => typeof x === 'string'),
    filters: d.filters && typeof d.filters === 'object' && !Array.isArray(d.filters) ? d.filters : {},
  };
}

function applyBackup(d) {
  for (const k of Object.keys(build)) delete build[k];
  Object.assign(build, d.build);
  favs.clear();
  d.favs.forEach(x => favs.add(x));
  for (const k of Object.keys(listState)) delete listState[k];
  Object.assign(listState, d.filters);
  saveBuild(); saveFavs(); store.set('emag-filters', listState);
  route();
}

async function importData(file) {
  const msg = $('#backup-msg');
  try {
    const d = parseBackup(await file.text());
    const parts = Object.values(d.build).reduce((n, l) => n + l.length, 0);
    if (!confirm(`Fișierul conține ${parts} piese în build și ${d.favs.length} favorite.\nÎnlocuiesc datele din acest browser cu ele?`)) return;
    applyBackup(d);
    msg.textContent = `Importat: ${parts} piese în build, ${d.favs.length} favorite.`;
  } catch (err) {
    msg.textContent = err.message;
  }
}

async function init() {
  if (location.protocol === 'file:') throw new Error('Pagina nu poate citi datele dacă e deschisă direct din fișier. Pornește-o cu dublu-click pe start.cmd (se deschide la http://localhost:8765).');
  await loadAll();
  saveFavs();
  const view = $('#view');
  view.addEventListener('click', onClick);
  view.addEventListener('input', e => { if (current && e.target.closest('.filters')) readFilters(); });
  view.addEventListener('change', e => {
    if (current && e.target.id === 'f-sort') readFilters();
    if (e.target.id === 'b-emag') { pref.emagOnly = e.target.checked; store.set('emag-pref', pref); route(); }
  });
  window.addEventListener('hashchange', route);
  $('#export').addEventListener('click', exportData);
  $('#import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importData(f); });
  route();
}

init().catch(err => { $('#view').innerHTML = `<p class="summary">${esc(err.message)}</p>`; });
