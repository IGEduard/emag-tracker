'use strict';

/* ------------------------------------------------------------------ utilitare */

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lei = n => n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' lei';
const leiShort = n => Math.round(n).toLocaleString('ro-RO') + ' lei';
const dfmt = d => { const [y, m, day] = d.split('-'); return `${day}.${m}.${y}`; };
// „azi” e ziua din România (ca în datele scrise de tracker/scrape.py), nu ziua UTC
let roDay = null;   // formatul „sv-SE” dă direct AAAA-LL-ZZ; creat o singură dată, fiindcă e folosit la fiecare rând
try { roDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { /* browser fără fusuri orare */ }
const today = () => {
  const now = new Date(), d = roDay ? roDay.format(now) : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : now.toISOString().slice(0, 10);
};
/** O zi „AAAA-LL-ZZ” reală, care nu e în viitor (pentru date venite din linkuri sau fișiere importate). */
const validDay = d => {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === d && d <= today();
};
const dshort = d => (d.slice(0, 4) === today().slice(0, 4) ? `${d.slice(8, 10)}.${d.slice(5, 7)}` : dfmt(d));   // „25.12”; cu an doar dacă e alt an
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
// 1920 -> „1,92 TB”; capacitățile scrise binar (1024, 2048, 4096, 8192 GB) sunt 1, 2, 4, 8 TB
const gbFmt = v => {
  v = Number(v);
  if (!(v >= 1000)) return v + ' GB';
  return (Number.isInteger(Math.log2(v)) ? v / 1024 : v / 1000).toLocaleString('ro-RO', { maximumFractionDigits: 2 }) + ' TB';
};
const modern = v => /AM[45]|LGA1(700|851)/.test(v);
const tbSnap = v => (v >= 1024 && Number.isInteger(Math.log2(v)) ? v / 1024 * 1000 : v);   // 1024 GB și 1000 GB sunt aceeași capacitate: o singură valoare în filtru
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
  storage: [F('kind', 'Tip'), BRAND, F('iface', 'Interfață'), { ...F('gb', 'Capacitate', gbFmt), norm: tbSnap }, F('form', 'Format')],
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
// Date „doar eMAG”: de când data/index.json are "emag_only": true, tracker-ul citește doar listarea produselor vândute de eMAG.
// Atunci pagina arată peste tot prețul eMAG, fără bifa „doar oferte eMAG” și fără comparații cu alți vânzători.
// Preferința salvată de utilizator nu se schimbă: e folosită din nou dacă datele revin la felul vechi.
let emagData = false;          // pus de loadAll
const emagOnly = () => emagData || !!pref.emagOnly;   // „doar eMAG” e în vigoare: din date sau din preferință
const hasEmag = p => !!(p.emag_listed && p.emag?.length);
const hadEmag = p => !!p.emag?.length;                // a avut vreodată preț eMAG
// în datele „doar eMAG”, un produs ieșit din listare (nu mai apare ca vândut de eMAG) rămâne cu ultimul lui preț eMAG
const useEmag = p => emagOnly() && (hasEmag(p) || (emagData && !p.listed && hadEmag(p)));
const priceHist = p => (useEmag(p) ? p.emag : p.history);     // istoricul de preț afișat
const sellerOf = p => (useEmag(p) ? 'eMAG' : p.seller);
const emagPrice = p => (hasEmag(p) ? p.emag[p.emag.length - 1][1] : null);
// emag_seen (opțional, scris de tracker) = ziua în care prețul eMAG a fost citit ultima dată. Dacă e mai veche decât
// ultima zi în care produsul a fost văzut în listă, prețul eMAG e vechi. Când câmpul lipsește nu se schimbă nimic.
const emagStale = p => !!(p.emag_seen && p.last_seen && p.emag_seen < p.last_seen);
const emagNote = p => (hasEmag(p) && emagStale(p) ? ` (preț eMAG verificat la ${dshort(p.emag_seen)})` : '');
const SELLER = F('seller', 'Vândut de', v => v, false);
for (const k of Object.keys(FACETS)) FACETS[k].unshift(SELLER);
const facetsFor = cat => (FACETS[cat] || [SELLER]).filter(f => !(emagData && f === SELLER));   // în datele „doar eMAG” vânzătorul e mereu eMAG
// Altex nu permite citirea automată, deci doar un link de căutare pe care îl deschide utilizatorul
const altexQuery = name => String(name || '').split(',')[0].replace(/[()\[\]"]/g, ' ').trim().split(/\s+/).slice(0, 9).join(' ');
const altexLink = name => `<a class="shop-link" href="https://altex.ro/cauta/?q=${encodeURIComponent(altexQuery(name))}" target="_blank" rel="noopener noreferrer" title="Deschide căutarea pe altex.ro pentru acest model">Caută pe Altex ↗</a>`;
const leiDiff = n => (n >= 1 ? leiShort(n) : lei(n));   // diferențele sub un leu se arată cu bani
function sellerTag(p) {
  const who = sellerOf(p);
  const seen = esc(emagNote(p));   // prețul eMAG nu a mai fost citit la ultima actualizare: se spune de când e
  let out = who ? `<span class="seller${who === 'eMAG' ? ' emag' : ''}${useEmag(p) && seen ? ' wrap' : ''}">vândut de ${esc(who)}${useEmag(p) ? seen : ''}</span>` : '';
  if (who !== 'eMAG' && hasEmag(p)) {            // oferta afișată prima pe eMAG.ro e a altui vânzător, dar există și ofertă eMAG
    const diff = emagPrice(p) - cur(p);
    const cmp = diff >= 0.005 ? ` (+${esc(leiDiff(diff))})` : diff <= -0.005 ? `, mai ieftin cu ${esc(leiDiff(-diff))}` : '';
    out += `<span class="seller emag${diff <= -0.005 || seen ? ' wrap' : ''}">la eMAG: ${esc(lei(emagPrice(p)))}${cmp}${seen}</span>`;
  } else if (emagOnly() && who !== 'eMAG') {
    out += '<span class="seller noemag">fără ofertă eMAG</span>';
  }
  return out;
}
const vals = (p, f) => {
  if (f.key === 'wifi') return [p.attrs?.wifi === true ? (p.attrs.wifi_gen ? 'Wi-Fi ' + p.attrs.wifi_gen : 'Wi-Fi (versiune necunoscută)') : p.attrs?.wifi === false ? 'fără Wi-Fi' : 'Wi-Fi neconfirmat'];
  const a = f.key === 'seller' ? sellerOf(p) : p.attrs?.[f.key];
  if (a == null || a === false) return [];
  const list = Array.isArray(a) ? a : [a];
  return f.norm ? list.map(f.norm) : list;
};
const chips = (p, cat) => (FACETS[cat] || []).filter(f => f.chip).map(f => {
  let v = vals(p, f);
  if (f.key === 'sockets') v = v.filter(modern);
  const cls = f.key === 'wifi' ? (v[0] === 'fără Wi-Fi' ? ' no' : v[0] === 'Wi-Fi neconfirmat' ? ' unsure' : ' yes') : '';
  return v.length ? `<span class="chip${cls}">${esc(v.map(f.fmt).join(' / '))}</span>` : '';
}).join('');

/* ------------------------------------------------ piese adăugate din link eMAG */
// O piesă pusă în build dintr-un link eMAG, fără să fie urmărită: { custom: true, id, url, name, price, on, q }.
// id = codul produsului din link (segmentul de după /pd/), on = ziua în care a fost scris prețul.
// Pagina nu poate citi emag.ro (un browser nu lasă o pagină să citească alt site, iar eMAG refuză citirile automate),
// deci prețul e scris de utilizator și nu se actualizează. Pentru aceste piese pagina nu face nicio cerere.
const PRICE_MAX = 1e6, NAME_MAX = 200;
const LINK_HINT = 'Pagina nu poate citi prețul de pe eMAG: scrie-l tu. Nu va fi actualizat.';

/** Verifică un link de produs eMAG: doar emag.ro / www.emag.ro, pe https (un link fără schemă sau cu http e trecut pe https).
    Întoarce { id, slug, url } cu linkul refăcut din bucăți verificate, fără parametri și fără ancoră, sau { err } cu mesajul. */
function parseEmagLink(raw) {
  let s = String(raw ?? '').trim();
  const bad = { err: 'Linkul nu e de pe emag.ro. Lipește linkul unui produs, de forma https://www.emag.ro/…/pd/…/' };
  if (!s) return { err: 'Lipește linkul produsului de pe eMAG.' };
  if (s.length > 2000 || /[\s\\]/.test(s)) return bad;
  if (/^https?:\/\//i.test(s)) s = s.replace(/^https?:\/\//i, 'https://');
  else if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return bad;            // javascript:, data:, ftp: și orice altă schemă
  else s = 'https://' + s.replace(/^\/+/, '');
  let u;
  try { u = new URL(s); } catch { return bad; }
  if (u.protocol !== 'https:' || !/^(www\.)?emag\.ro$/.test(u.hostname) || u.username || u.password || u.port) return bad;
  const seg = u.pathname.split('/').filter(Boolean), i = seg.indexOf('pd');
  const id = i < 0 ? '' : (seg[i + 1] || '').toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(id)) return { err: 'Acesta nu e linkul unui produs: linkul unui produs eMAG conține „/pd/” urmat de codul produsului.' };
  const slug = (i > 0 ? seg[i - 1] : '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 200);
  return { id, slug, url: `https://www.emag.ro/${slug ? slug + '/' : ''}pd/${id}/` };
}
/** „1.234,56”, „1234,56”, „1234.56”, „1 234” (și cu „lei” la sfârșit) -> număr cu două zecimale; null dacă nu e un preț
    mai mare ca 0 și cel mult PRICE_MAX. Punctul e separator de mii doar în forma „1.234” / „1.234,56”. */
function parsePrice(raw) {
  const s = String(raw ?? '').replace(/\s/g, '').replace(/(lei|ron)$/i, '');
  let n = NaN;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) n = Number(s.replace(/\./g, '').replace(',', '.'));
  else if (/^\d+([.,]\d{1,2})?$/.test(s)) n = Number(s.replace(',', '.'));
  n = Math.round(n * 100) / 100;
  return n > 0 && n <= PRICE_MAX ? n : null;
}
// Din nume ies și caracterele invizibile care schimbă direcția textului sau nu ocupă loc (un nume primit într-un link de build
// nu trebuie să poată arăta altfel decât e scris); ZWJ / ZWNJ rămân, fiindcă țin laolaltă emoji și litere din alte scrieri.
const cleanName = s => Array.from(String(s ?? '').replace(/\p{Cs}/gu, '').replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
  .replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()).slice(0, NAME_MAX).join('').trim();
/** Numele pus dinainte în formular: cuvintele din link („tastatura-mecanica-x” -> „Tastatura mecanica x”). */
const slugName = link => { const s = link.slug.replace(/[-_]+/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : 'Produs eMAG ' + link.id; };
/** Curăță o piesă adăugată din link venită din afară (stocarea browserului, un link de build, un fișier importat): linkul
    trece din nou prin parseEmagLink, prețul și bucățile devin numere în limite, numele e scurtat. null = date invalide. */
function cleanCustom(e, cat) {
  if (!e || typeof e !== 'object') return null;
  const link = parseEmagLink(typeof e.url === 'string' ? e.url : '');
  const price = typeof e.price === 'string' ? parsePrice(e.price) : typeof e.price === 'number' ? Math.round(e.price * 100) / 100 : NaN;
  if (link.err || !(price > 0 && price <= PRICE_MAX)) return null;
  // numele e luat doar dacă e text (sau un număr): un obiect sau o listă ar apărea ca „[object Object]” / „a,b”
  const name = typeof e.name === 'string' || (typeof e.name === 'number' && Number.isFinite(e.name)) ? cleanName(e.name) : '';
  return { custom: true, id: link.id, url: link.url, name: name || slugName(link), price,
    on: validDay(e.on) ? e.on : today(), q: CAT[cat]?.multi ? Math.max(1, Math.min(20, parseInt(e.q) || 1)) : 1 };
}

/* --------------------------------------------------------------------- stare */

const groups = [];            // { key, label, cat, items: {pnk: p}, updated, url }
const G = {};                 // key -> group
const srcDay = new WeakMap(); // produs -> ziua ultimei citiri a fișierului din care vine (stocarea are două: SSD și HDD)
/** Prețul unui produs e vechi? null = citit la ultima actualizare; gone = scos din listă; old = încă în listă,
    dar la ultima citire nu a apărut în paginile citite. since = ultima zi în care a fost văzut. */
function stale(p) {
  if (!p.listed) return { gone: true, since: p.last_seen };
  const day = srcDay.get(p);
  return day && p.last_seen && p.last_seen < day ? { old: true, since: p.last_seen } : null;
}
/** Date „doar eMAG”: ce se spune despre un produs care nu mai e în listarea eMAG. Dacă a avut preț eMAG, nu mai e în stoc
    la eMAG (ziua e cea în care prețul eMAG a fost citit ultima dată); dacă nu, era doar al altor vânzători și nu mai e urmărit. */
function goneText(p) {
  const day = d => (d ? dshort(d) : '?');
  return hadEmag(p) ? `nu mai apare ca vândut de eMAG din ${day(p.emag_seen || p.last_seen)} – preț vechi`
    : `nu e vândut de eMAG – nu mai e urmărit (preț din ${day(p.last_seen)})`;
}
/** Eticheta pentru un preț vechi; long = varianta cu explicație (pagina Build). */
function staleBadge(p, long) {
  const s = stale(p);
  if (!s) return '';
  const when = s.since ? dshort(s.since) : '?';
  if (s.gone && emagData) return `<span class="badge ${long ? 'stale' : 'off'}">${esc(goneText(p))}</span>`;
  if (s.gone) return long ? `<span class="badge stale">dispărut din listă din ${when} – preț vechi</span>` : `<span class="badge off">dispărut din ${s.since ? dfmt(s.since) : '?'}</span>`;
  return long ? `<span class="badge stale">preț din ${when} – nu a apărut în paginile citite la ultima actualizare</span>`
    : `<span class="badge stale" title="La ultima actualizare produsul nu a apărut în paginile citite, deci prețul e cel din ${when}.">preț din ${when}</span>`;
}
const favs = new Set(store.get('emag-fav', []));
const build = {};             // categorie -> [{ pnk, q }]; o piesă adăugată din link e { custom: true, id, … } și nu are pnk
{
  // Din ce e salvat se iau doar categoriile cunoscute: o cheie ca „constructor” sau „__proto__” (stocare modificată de mână)
  // ar fi căutată apoi în G și ar opri pagina. La fel, un build salvat care nu e un obiect e ca un build gol.
  const saved = store.get('emag-build', {});
  for (const [k, v] of Object.entries(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {})) {
    if (!Object.hasOwn(CAT, k)) continue;
    // formatul vechi era categorie -> pnk
    build[k] = (Array.isArray(v) ? v : [v]).map(e => (typeof e === 'string' ? { pnk: e, q: 1 } : e?.custom ? cleanCustom(e, k) : e)).filter(e => e && (e.custom || e.pnk));
  }
}
const inBuild = (cat, pnk) => (build[cat] || []).some(e => e.pnk === pnk);
const customs = (k, b = build) => (b[k] || []).filter(e => e.custom);   // piesele adăugate din link dintr-o categorie
// Fiecare piesă din build ține minte prețul din ziua în care a fost aleasă:
// at = { l: prețul ofertei pe care eMAG.ro o afișează prima, e: prețul ofertei eMAG }, on = ziua.
// e urmează aceeași regulă ca prețul afișat: în datele „doar eMAG”, și ultimul preț eMAG al unui produs ieșit din stoc.
const pickPrice = (cat, pnk) => {
  const p = G[cat]?.items[pnk];
  return p ? { at: { l: p.history.at(-1)[1], e: useEmag(p) ? p.emag.at(-1)[1] : emagPrice(p) }, on: today() } : {};
};
function addToBuild(cat, pnk) {
  const list = build[cat] ||= [];
  const e = list.find(x => x.pnk === pnk);
  if (!CAT[cat].multi) { build[cat] = [e || { pnk, q: 1, ...pickPrice(cat, pnk) }]; return; }
  if (e) e.q++; else list.push({ pnk, q: 1, ...pickPrice(cat, pnk) });
}
/** Pune în build o piesă din link (link = rezultatul parseEmagLink), cu prețul scris de mână și ziua de azi. La categoriile
    cu o singură piesă o înlocuiește pe cea aleasă; la celelalte, același produs pus din nou înseamnă încă o bucată. */
function addCustom(cat, link, name, price) {
  const list = build[cat] ||= [];
  const part = { custom: true, id: link.id, url: link.url, name: cleanName(name) || slugName(link), price, on: today(), q: 1 };
  const e = list.find(x => x.custom && x.id === link.id);
  if (!CAT[cat].multi) build[cat] = [part];
  else if (e) Object.assign(e, part, { q: Math.min(20, e.q + 1) });
  else list.push(part);
}
/** Produsul cu acest cod, dacă e urmărit într-o categorie de build și poate fi ales acum (aceeași regulă ca în listele „Alege…”). */
function trackedFor(id) {
  for (const g of groups) {
    if (g.cat && Object.hasOwn(CAT, g.cat) && Object.hasOwn(g.items, id) && canShow(g.items[id], 'pick')) return { cat: g.cat, p: g.items[id] };
  }
  return null;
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
/** Prețul unei piese într-o zi dată, în forma ținută în build: { at, on, first }.
    O piesă urmărită abia mai târziu pornește de la prima ei zi cu preț (first = true), nu de la o zi fără date. */
function pickOn(p, day) {
  const start = p.history[0][0], on = day < start ? start : day;
  return { at: { l: priceOn(p.history, on), e: p.emag?.length ? priceOn(p.emag, on) : null }, on, first: day < start };
}
/** Mută „ziua alegerii” pentru toate piesele din build la o zi dată și ia prețurile din istoric. */
function restampBuild(day) {
  for (const [cat, list] of Object.entries(build)) for (const e of list) {
    const p = G[cat]?.items[e.pnk];
    if (!p) continue;
    const s = pickOn(p, day);
    e.at = s.at;
    e.on = s.on;
    if (s.first) e.first = true; else delete e.first;
  }
  saveBuild();
}
/** Diferența față de prețul din ziua alegerii, în același fel de preț ca cel afișat acum (oferta eMAG sau oferta afișată prima). */
function sincePick(e, p, cur) {
  const was = e.at && (useEmag(p) ? e.at.e : e.at.l);
  if (was == null) return '';
  const start = priceHist(p)[0][0];                     // prima zi cu preț în seria afișată (oferta eMAG poate începe mai târziu)
  const late = !e.on || e.on < start;
  const since = dfmt(late ? start : e.on);
  const how = late || (e.first && e.on === p.history[0][0]) ? 'prima zi cu preț urmărit' : 'când l-ai ales';
  const d = cur - was;
  if (Math.abs(d) < 0.005) return `<span class="sub">neschimbat din ${since}, ${how}</span>`;
  return `<span class="sub ${d < 0 ? 'down' : 'up'}">${d < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(d)))} (${(Math.abs(d) / was * 100).toFixed(1)}%) față de ${since}, ${how} (${esc(lei(was))})</span>`;
}
const listState = store.get('emag-filters', {});
const open = new Set();
let current = null;           // pagina de listă afișată acum
let filtersOpen = false;      // pe ecrane înguste filtrele stau ascunse până apeși „Filtre”

// Un favorit al cărui produs a fost șters din date rămâne salvat (reapare dacă produsul revine la eMAG), dar nu se listează;
// în datele „doar eMAG” (singurele din care tracker-ul șterge produse) nici nu se numără.
const saveFavs = () => {
  store.set('emag-fav', [...favs]);
  const n = emagData ? [...favs].filter(pnk => groups.some(g => Object.hasOwn(g.items, pnk))).length : favs.size;
  $('#fav-count').textContent = n ? `(${n})` : '';
};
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
  emagData = index.emag_only === true;
  const src = $('#src-note');
  if (emagData && src) src.textContent = 'Prețuri citite de pe emag.ro – doar produse vândute de eMAG.';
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
    const day = String(doc.updated || '').slice(0, 10);
    for (const [pnk, p] of Object.entries(doc.products)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) srcDay.set(p, day);
      if (p.listed || !g.items[pnk]) g.items[pnk] = p;
    }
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
  let end = (p.listed ? today() : p.last_seen) || today();
  if (hist[hist.length - 1][0] > end) end = hist[hist.length - 1][0];   // ultimul punct nu iese niciodată din grafic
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
// socket-uri cu aceleași găuri de montaj pentru cooler (în ambele sensuri)
const MOUNT_GROUPS = [['AM4', 'AM5'], ['LGA1700', 'LGA1851'], ['LGA1150', 'LGA1151', 'LGA1155', 'LGA1156', 'LGA1200']];
const sameMount = socket => MOUNT_GROUPS.find(g => g.includes(socket)) || [];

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
  // Generații mai vechi care încă apar în listă – valori aproximative, după plăcile de referință ale producătorilor.
  'RTX 3090 Ti': [450, 850], 'RTX 3090': [350, 750], 'RTX 3080 Ti': [350, 750], 'RTX 3080': [320, 750],
  'RTX 3070 Ti': [290, 750], 'RTX 3070': [220, 650], 'RTX 3060 Ti': [200, 600],
  'RTX 2080 Ti': [250, 650], 'RTX 2080 SUPER': [250, 650], 'RTX 2080': [215, 650], 'RTX 2070 SUPER': [215, 650],
  'RTX 2070': [175, 550], 'RTX 2060 SUPER': [175, 550], 'RTX 2060': [160, 500],
  'GTX 1660 Ti': [120, 450], 'GTX 1660 SUPER': [125, 450], 'GTX 1660': [120, 450], 'GTX 1650 SUPER': [100, 350], 'GTX 1650': [75, 300],
  'GTX 1080 Ti': [250, 600], 'GTX 1080': [180, 500], 'GTX 1070 Ti': [180, 500], 'GTX 1070': [150, 500], 'GTX 1060': [120, 400],
  'GTX 1050 Ti': [75, 300], 'GTX 1050': [75, 300], 'GTX 960': [120, 400], 'GTX 750 Ti': [60, 300], 'GTX 750': [55, 300],
  'GTX 650': [64, 400], 'GTX 550 Ti': [116, 400],
  'GT 1030': [30, 300], 'GT 730': [49, 300], 'GT 710': [19, 300], 'GT 610': [29, 300], 'GT 240': [69, 300], 'GT 220': [58, 300], 'GT 210': [31, 300],
  'RX 9060': [132, 450], 'RX 7900 GRE': [260, 700],
  'RX 6950 XT': [335, 850], 'RX 6900 XT': [300, 850], 'RX 6800 XT': [300, 750], 'RX 6800': [250, 650], 'RX 6750 XT': [250, 650],
  'RX 6700 XT': [230, 650], 'RX 6650 XT': [180, 500], 'RX 6600 XT': [160, 500], 'RX 6500 XT': [107, 400], 'RX 6400': [53, 350],
  'RX 5700 XT': [225, 600], 'RX 5700': [180, 600], 'RX 5600 XT': [150, 450], 'RX 5500 XT': [130, 450], 'RX 5500': [130, 450],
  'RX 590': [225, 500], 'RX 580': [185, 500], 'RX 570': [150, 450], 'RX 560': [80, 400], 'RX 550': [50, 400],
  'RX 480': [150, 500], 'RX 470': [120, 450], 'RX 460': [75, 400],
  'Arc A770': [225, 600], 'Arc A750': [225, 600], 'Arc A580': [185, 600], 'Arc A380': [75, 450], 'Arc A310': [75, 400],
  // plăci de stație de lucru: producătorul nu dă o sursă recomandată (0) – se calculează doar din consum
  'RTX A6000': [300, 0], 'RTX A5000': [230, 0], 'RTX A4500': [200, 0], 'RTX A4000': [140, 0], 'RTX A2000': [70, 0],
  'RTX A1000': [50, 0], 'RTX A400': [50, 0],
};
const CASE_FITS = { 'E-ATX': ['E-ATX', 'ATX', 'mATX', 'ITX'], 'ATX': ['ATX', 'mATX', 'ITX'], 'mATX': ['mATX', 'ITX'], 'ITX': ['ITX'] };

// prima piesă din fiecare categorie – pe ea se fac verificările de compatibilitate
const picked = (b = build) => Object.fromEntries(
  CATS.map(([k]) => [k, b[k]?.[0] && G[k]?.items[b[k][0].pnk]]).filter(([, v]) => v));
// toate piesele din build care încă există în date
const lines = (k, b = build) => (b[k] || []).map(e => ({ ...e, p: G[k]?.items[e.pnk] })).filter(e => e.p);
// ventilatoarele și unitățile de stocare dintr-un build: intră în consumul estimat (vezi power)
const extrasOf = b => ({ fans: lines('fan', b), drives: lines('storage', b) });
// O piesă adăugată din link nu are atribute, deci nu intră în nicio verificare. Categoriile verificate, cu numele articulat
// și genul lui (1 = feminin), pentru mesajele despre astfel de piese.
const THE = { cpu: ['procesorul', 0], cooler: ['cooler-ul', 0], motherboard: ['placa de bază', 1], ram: ['memoria RAM', 1],
  gpu: ['placa video', 1], case: ['carcasa', 1], psu: ['sursa', 1] };
const manualIn = (b, keys = Object.keys(THE)) => keys.filter(k => b[k]?.[0]?.custom);
const manualNames = ks => { const n = ks.map(k => THE[k][0]); return n.length > 1 ? `${n.slice(0, -1).join(', ')} și ${n.at(-1)}` : n[0]; };
/** „procesorul e adăugat din link” / „placa video e adăugată din link” / „procesorul și placa video sunt adăugate din link” */
const manualText = ks => `${manualNames(ks)} ${ks.length > 1 ? 'sunt adăugate' : THE[ks[0]][1] ? 'e adăugată' : 'e adăugat'} din link`;

function check(b) {
  const x = picked(b), out = [];
  const A = k => x[k]?.attrs || {};
  const add = (level, slots, text) => out.push({ level, slots, text });
  const manual = manualIn(b || build);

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
    const same = cs && sameMount(a).find(s => cs.includes(s));   // alt socket din listă cu aceleași găuri de montaj
    if (A('cooler').kind === 'Accesoriu') add('error', ['cooler'], 'Produsul ales la cooler e un accesoriu (kit de montare, fiting etc.), nu un cooler.');
    else if (cs && a) {
      if (cs.includes(a)) add('ok', ['cooler', 'cpu'], `Cooler-ul suportă ${a}.`);
      else if (same) add('ok', ['cooler', 'cpu'], `Cooler-ul listează ${same}, care are același montaj ca ${a}.`);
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
  if (x.case && x.gpu) {
    const len = A('gpu').length, max = A('case').gpu_max;
    if (!(len > 0) || !(max > 0)) add('info', ['case', 'gpu'], 'Verifică manual lungimea plăcii video față de spațiul din carcasă.');
    else if (len > max) add('error', ['case', 'gpu'], `Placa video are ${len} mm, carcasa acceptă maxim ${max} mm.`);
    else add('ok', ['case', 'gpu'], `Placa video (${len} mm) încape în carcasă (max ${max} mm).`);
  }
  if (x.case && x.cooler && A('cooler').kind !== 'Accesoriu') {
    const h = A('cooler').height, max = A('case').cooler_max;
    if (A('cooler').liquid || /Lichid/.test(A('cooler').kind || '')) add('info', ['case', 'cooler'], 'Verifică manual dacă radiatorul cooler-ului cu lichid are loc în carcasă.');
    else if (!(h > 0) || !(max > 0)) add('info', ['case', 'cooler'], 'Verifică manual înălțimea cooler-ului față de spațiul din carcasă.');
    else if (h > max) add('error', ['case', 'cooler'], `Cooler-ul are ${h} mm înălțime, carcasa acceptă maxim ${max} mm.`);
    else add('ok', ['case', 'cooler'], `Cooler-ul (${h} mm) încape în carcasă (max ${max} mm).`);
  }
  const pw = power(x, extrasOf(b || build));
  const blind = manual.filter(k => k === 'cpu' || k === 'gpu');
  // un procesor din link intră în estimare ca un loc de procesor gol, adică socotit de 95 W: textele care se sprijină pe cifră o spun
  const guess = blind.includes('cpu');
  if (x.psu) {
    const w = A('psu').watts;
    if (!w) add('info', ['psu'], 'Nu am putut determina puterea sursei.');
    else if (!pw.known) { if (x.gpu) add('info', ['psu', 'gpu'], 'Nu pot estima consumul plăcii video – verifică manual sursa.'); }
    else if (w < pw.load) add('error', ['psu', 'gpu', 'cpu'], `Sursa de ${w} W e sub consumul estimat (~${pw.load} W${guess ? ', cu procesorul din link presupus de 95 W' : ''}).`);
    else if (w < pw.rec) add('warn', ['psu', 'gpu'], `Sursa de ${w} W e sub recomandarea de ${pw.rec} W pentru acest build${guess ? ' (cu procesorul din link presupus de 95 W)' : ''}.`);
    // consumul unui procesor sau al unei plăci video din link nu e cunoscut: estimarea e doar o parte din consum, deci nu se poate spune „acoperă”
    else if (blind.length) add('info', ['psu', ...blind], `Sursa de ${w} W: consumul estimat (~${pw.load} W) e incomplet, fiindcă ${manualText(blind)}${guess ? ' (presupus 95 W)' : ''} – verifică manual sursa.`);
    else add('ok', ['psu'], `Sursa de ${w} W acoperă recomandarea de ${pw.rec} W.`);
    if (x.case && A('case').has_psu) add('warn', ['psu', 'case'], 'Carcasa pare să vină deja cu sursă inclusă.');
  }
  if (x.cpu && !x.gpu && !manual.includes('gpu') && A('cpu').igpu === false) add('warn', ['cpu', 'gpu'], 'Procesorul nu are grafică integrată – ai nevoie de o placă video.');
  if (x.cpu && !x.cooler && !manual.includes('cooler')) add('info', ['cooler'], 'Nu ai ales cooler – verifică dacă procesorul vine cu unul în cutie.');
  if (manual.length) {
    const names = manualNames(manual), how = manual.length > 1 ? 'nu pot fi verificate: sunt adăugate' : THE[manual[0]][1] ? 'nu poate fi verificată: e adăugată' : 'nu poate fi verificat: e adăugat';
    add('info', manual, `${names[0].toUpperCase()}${names.slice(1)} ${how} din link.`);
  }
  return out;
}

/** Consumul estimat și sursa recomandată. known = false când nu se poate estima (gpuUnknown: din cauza plăcii video).
    gpuGuess = modelul plăcii nu e în tabel, consumul ei e dedus din sursa recomandată de producător (attrs.psu_rec).
    Funcția nu citește build-ul utilizatorului: ventilatoarele și unitățile de stocare se dau explicit ({ fans, drives },
    rânduri ca din lines()), ca un exemplu să iasă la fel orice ar avea utilizatorul în build. */
function power(x, { fans = [], drives = [] } = {}) {
  const gm = x.gpu?.attrs?.model;
  const g = gm && GPU_POWER[gm];
  const cpuTdp = x.cpu?.attrs?.tdp;
  if (!x.gpu && !x.cpu) return { known: false };
  const r = Number(x.gpu?.attrs?.psu_rec), psuRec = r >= 200 && r <= 2000 ? r : 0;   // din specificații, dacă e o valoare plauzibilă
  // model necunoscut: consumul plăcii se aproximează din sursa recomandată (aceeași proporție ca la modelele din tabel)
  const gpuW = !x.gpu ? 0 : g ? g[0] : psuRec ? Math.max(30, Math.round(psuRec * 0.75 - 260)) : null;
  if (gpuW == null) return { known: false, gpuUnknown: true };
  const cpuW = Math.round((cpuTdp || 95) * 1.5);
  const extra = fans.reduce((s, e) => s + e.q * (e.p.attrs?.pack || 1) * 4, 0) + drives.reduce((s, e) => s + e.q * 8, 0);
  const load = gpuW + cpuW + 80 + extra;
  const rec = Math.max(psuRec, g ? g[1] : 0, Math.ceil(load * 1.35 / 50) * 50);
  return { known: true, load, rec, cpuGuess: x.cpu && !cpuTdp, gpuGuess: !!(x.gpu && !g) };
}

/* ------------------------------------------------------------- pagina Build */

const lostParts = {};         // categorie -> câte piese salvate în build au fost scoase la această deschidere a paginii, fiindcă nu mai există în date

let linkForm = null;          // formularul „din link eMAG” deschis pe pagina Build: { slot, url, price, name, auto, errUrl, errPrice }
let priceEdit = null;         // prețul unei piese adăugate din link, în curs de schimbare: { slot, id, value, err }
let flash = null;             // { slot, text }: un rând de informare arătat o singură dată sub categoria lui
let linkLost = 0;             // piese adăugate din link, venite într-un link de build cu date invalide și ignorate (se spune o dată)

const linkBtn = k => ` <button class="link" data-act="link-open" data-slot="${k}">din link eMAG</button>`;
/** Ce se întâmplă dacă linkul din formular e al unui produs urmărit: se adaugă piesa obișnuită, cu prețul din date. */
const trackedHint = (hit, slot) => `Produsul e urmărit${hit.cat === slot ? '' : ` la ${CAT[hit.cat].one}`}: se adaugă cu prețul din date (${lei(cur(hit.p))}), care se actualizează – nu trebuie să scrii prețul.`;

/** Formularul „din link eMAG”, pe un rând sub categoria lui. Valorile și erorile vin din linkForm, ca să rămână la redesenare. */
function linkFormRow(k) {
  const f = linkForm, link = parseEmagLink(f.url), hit = link.err ? null : trackedFor(link.id);
  const swaps = !CAT[k].multi && (build[k] || []).length > 0;
  const err = (id, text) => (text ? `<span class="reason" id="${id}">${esc(text)}</span>` : '');
  const invalid = (id, text) => (text ? ` aria-invalid="true" aria-describedby="${id}"` : '');
  return `<tr class="linkform"><td></td><td colspan="5"><form id="b-link-form" class="link-form" novalidate>
      <b class="wide">${CAT[k].one} din link eMAG${swaps ? ' – înlocuiește piesa aleasă acum' : ''}</b>
      <label class="field wide">Link de produs eMAG<input id="b-link-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://www.emag.ro/…/pd/…/" value="${esc(f.url)}"${invalid('b-link-url-err', f.errUrl)}>${err('b-link-url-err', f.errUrl)}</label>
      <label class="field">Preț (lei)<input id="b-link-price" type="text" inputmode="decimal" autocomplete="off" placeholder="ex: 349,99" value="${esc(f.price)}"${invalid('b-link-price-err', f.errPrice)}>${err('b-link-price-err', f.errPrice)}</label>
      <label class="field">Nume<input id="b-link-name" type="text" maxlength="${NAME_MAX}" autocomplete="off" placeholder="se completează din link" value="${esc(f.name)}"></label>
      <div class="link-form-actions wide"><button class="primary" type="submit">Adaugă</button><button type="button" data-act="link-close">Renunță</button></div>
      <div class="muted wide" id="b-link-info">${esc(hit ? trackedHint(hit, k) : LINK_HINT)}</div>
    </form></td></tr>`;
}
/** Rândul unei piese adăugate din link: numele duce la linkul salvat, prețul e cel scris de mână, fără istoric și fără grafic. */
function customRow(k, e, label, has) {
  const key = `data-slot="${k}" data-id="${esc(e.id)}"`;
  const qty = CAT[k].multi
    ? `<span class="qty"><button data-act="qty" data-d="-1" ${key} title="Mai puține">−</button><b>${e.q}</b><button data-act="qty" data-d="1" ${key} title="Mai multe">+</button></span>`
    : has ? `<a class="btn" href="#/alege/${k}">Schimbă</a>` : '';
  const edit = priceEdit && priceEdit.slot === k && priceEdit.id === e.id
    ? `<form id="b-price-form" class="price-form" novalidate><input id="b-price" type="text" inputmode="decimal" autocomplete="off" aria-label="Preț nou (lei)" value="${esc(priceEdit.value ?? e.price.toFixed(2).replace('.', ','))}"${priceEdit.err ? ' aria-invalid="true" aria-describedby="b-price-err"' : ''}>` +
      `<button class="primary" type="submit">Salvează</button><button type="button" data-act="price-close">Renunță</button>${priceEdit.err ? `<span class="reason" id="b-price-err">${esc(priceEdit.err)}</span>` : ''}</form>`
    : `<button class="link" data-act="price-edit" ${key}>schimbă prețul</button>`;
  return `<tr class="slot custom"><td class="cat">${label}</td>
        <td class="c-sel"><div class="sel"><span class="nothumb" aria-hidden="true">link</span><div><a href="${esc(safeUrl(e.url))}" target="_blank" rel="noopener noreferrer">${esc(e.name)}</a><span class="badge stale">adăugat din link – preț neactualizat (din ${esc(dshort(e.on))})</span></div></div></td>
        <td class="num c-price"><span class="price">${esc(lei(e.price * e.q))}</span>${e.q > 1 ? `<span class="sub">${e.q} × ${esc(lei(e.price))}</span>` : ''}${edit}</td>
        <td class="num nowrap c-hist"><span class="muted">–</span></td>
        <td class="c-chart"></td>
        <td class="num nowrap c-act">${qty} <button data-act="remove" ${key} title="Scoate din build">✕</button>${CAT[k].multi ? '' : linkBtn(k)}</td></tr>`;
}
const PRICE_ERR = 'Prețul nu e valid: scrie suma în lei, de exemplu 349,99 sau 1.234,56 (cel mult 1.000.000).';

/** „Adaugă” din formularul de link. Un produs urmărit care poate fi ales acum intră ca piesă obișnuită, în categoria lui,
    cu prețul din date; orice alt produs intră cu prețul scris de mână, în categoria de pe rândul formularului. */
function linkSubmit() {
  const f = linkForm;
  if (!f || !$('#b-link-url')) return;
  Object.assign(f, { url: $('#b-link-url').value, price: $('#b-link-price').value, name: $('#b-link-name').value, errUrl: '', errPrice: '' });
  const link = parseEmagLink(f.url), hit = link.err ? null : trackedFor(link.id), price = parsePrice(f.price);
  if (link.err) f.errUrl = link.err;
  if (!hit && price == null) f.errPrice = f.price.trim() ? PRICE_ERR : 'Scrie prețul în lei, de exemplu 349,99.';
  if (f.errUrl || f.errPrice) { renderBuild(); $(f.errUrl ? '#b-link-url' : '#b-link-price')?.focus(); return; }
  if (hit) {
    const was = build[hit.cat] || [], had = inBuild(hit.cat, link.id), multi = CAT[hit.cat].multi;
    const swapped = !multi && !had && was.length > 0;
    const full = multi && was.some(e => e.pnk === link.id && e.q >= 20);   // 20 de bucăți e maximul, ca la butoanele − / +
    if (!full) addToBuild(hit.cat, link.id);
    flash = { slot: f.slot, text: `Produsul e urmărit${hit.cat === f.slot ? '' : ` la ${CAT[hit.cat].one}`}: ` +
      (full ? 'era deja în build, la maximul de 20 de bucăți' : had && !multi ? 'era deja în build' : `l-am ${had ? 'mai adăugat o dată' : 'adăugat'}${hit.cat === f.slot ? '' : ` acolo, nu la ${CAT[f.slot].one}`}`) +
      `, cu prețul din date (${lei(cur(hit.p))}), care se actualizează.${swapped ? ' A înlocuit piesa aleasă înainte.' : ''}` };
  } else addCustom(f.slot, link, f.name, price);
  linkForm = null;
  saveBuild(); renderBuild();
}
/** La fiecare schimbare a linkului din formular: numele se completează din link (dacă nu a fost scris altul de mână)
    și rândul de sub butoane spune dacă produsul e urmărit. */
function linkTyped() {
  const f = linkForm, url = $('#b-link-url'), name = $('#b-link-name'), info = $('#b-link-info');
  if (!f || !url || !name) return;
  const link = parseEmagLink(url.value), hit = link.err ? null : trackedFor(link.id);
  if (!link.err && (!name.value.trim() || name.value === f.auto)) name.value = f.auto = slugName(link);
  if (info) info.textContent = hit ? trackedHint(hit, f.slot) : LINK_HINT;
}
/** „Salvează” la schimbarea prețului unei piese adăugate din link: prețul nou e de azi. */
function priceSubmit() {
  const pe = priceEdit, input = $('#b-price');
  const e = pe && (build[pe.slot] || []).find(x => x.custom && x.id === pe.id);
  if (!e || !input) { priceEdit = null; return renderBuild(); }
  const price = parsePrice(input.value);
  if (price == null) { pe.value = input.value; pe.err = PRICE_ERR; renderBuild(); $('#b-price')?.focus(); return; }
  e.price = price;
  e.on = today();
  priceEdit = null;
  saveBuild(); renderBuild();
}
/** Închide formularul de link sau pe cel de preț (Renunță / Escape) și pune focusul înapoi pe butonul care l-a deschis. */
function closeForm(id) {
  if (id === 'b-link-form') {
    const slot = linkForm?.slot;
    linkForm = null;
    renderBuild();
    $(`[data-act="link-open"][data-slot="${slot}"]`)?.focus();
  } else {
    const pe = priceEdit;
    priceEdit = null;
    renderBuild();
    if (pe) $(`[data-act="price-edit"][data-slot="${pe.slot}"][data-id="${pe.id}"]`)?.focus();
  }
}

function renderBuild() {
  current = null;
  // formularul de preț ține de o piesă anume: dacă ea nu mai e în build (scoasă, build golit, importat sau înlocuit de un link),
  // nu rămâne „deschis” ca să reapară singur când aceeași piesă e adăugată din nou
  if (priceEdit && !(Object.hasOwn(CAT, priceEdit.slot) && customs(priceEdit.slot).some(e => e.id === priceEdit.id))) priceEdit = null;
  // ce e scris în formularele deschise rămâne la redesenare (de exemplu după un click pe alt rând)
  if (linkForm && $('#b-link-url')) Object.assign(linkForm, { url: $('#b-link-url').value, price: $('#b-link-price').value, name: $('#b-link-name').value });
  const note = flash, nBadLinks = linkLost;
  flash = null;
  linkLost = 0;
  // Piese salvate în build pe care tracker-ul le-a șters între timp din date: nu au nume și nici preț, deci nu intră în total.
  // Se spune o dată (cât stă pagina deschisă), câte și din ce categorie, apoi sunt scoase din build-ul salvat.
  // Piesele adăugate din link nu sunt în date și nici nu trebuie să fie: rămân.
  let dropped = false;
  for (const [k] of CATS) {
    const keep = (build[k] || []).filter(e => e.custom || G[k]?.items[e.pnk]);
    if (keep.length === (build[k] || []).length) continue;
    lostParts[k] = (lostParts[k] || 0) + build[k].length - keep.length;
    build[k] = keep;
    dropped = true;
  }
  const nLost = Object.values(lostParts).reduce((a, b) => a + b, 0);
  const lostNote = !nLost ? '' : `<p class="stale-note">${nLost === 1 ? 'O piesă din build nu mai e urmărită și a fost scoasă' : `${nLost} piese din build nu mai sunt urmărite și au fost scoase`}: ` +
    esc(CATS.filter(([k]) => lostParts[k]).map(([k, one]) => one + (lostParts[k] > 1 ? ` (${lostParts[k]})` : '')).join(', ')) +
    '. Produsele pe care eMAG nu le mai are sunt șterse din date după un timp.</p>';
  const badNote = !nBadLinks ? '' : `<p class="stale-note">${nBadLinks === 1 ? 'O piesă adăugată din link avea date invalide în linkul primit și a fost ignorată' : `${nBadLinks} piese adăugate din link aveau date invalide în linkul primit și au fost ignorate`}.</p>`;
  const x = picked();
  let total = 0;
  const rows = CATS.map(([k, one]) => {
    const c = CAT[k], has = G[k] && Object.keys(G[k].items).length;
    // piesele categoriei, în ordinea din build: cele urmărite care încă există în date (ca în lines) și cele adăugate din link
    const list = (build[k] || []).map(e => (e.custom ? e : { ...e, p: G[k]?.items[e.pnk] })).filter(e => e.custom || e.p);
    const label = `${one}${c.optional ? '<span class="sub">opțional</span>' : ''}`;
    // sub rândurile categoriei: rândul de informare (o singură dată) și formularul „din link eMAG”, dacă e deschis aici
    const tail = (note?.slot === k ? `<tr class="linkmsg"><td></td><td colspan="5">${esc(note.text)}</td></tr>` : '') + (linkForm?.slot === k ? linkFormRow(k) : '');
    if (!list.length) {
      return `<tr class="slot-empty"><td class="cat">${label}</td><td colspan="4">` +
        (has ? `<a class="btn${c.optional ? '' : ' primary'}" href="#/alege/${k}">+ Alege ${low(one)}</a>` : '<span class="muted">nicio căutare urmărită pentru categoria asta</span>') +
        linkBtn(k) + '</td><td></td></tr>' + tail;
    }
    let html = list.map((e, i) => {
      if (e.custom) { total += e.price * e.q; return customRow(k, e, i ? '' : label, has); }
      const { pnk, q, p } = e;
      const s = stats(p), entry = (build[k] || []).find(e => e.pnk === pnk) || {};
      total += s.cur * q;
      const qty = c.multi
        ? `<span class="qty"><button data-act="qty" data-d="-1" data-slot="${k}" data-pnk="${esc(pnk)}" title="Mai puține">−</button><b>${q}</b><button data-act="qty" data-d="1" data-slot="${k}" data-pnk="${esc(pnk)}" title="Mai multe">+</button></span>`
        : `<a class="btn" href="#/alege/${k}">Schimbă</a>`;
      return `<tr class="slot"><td class="cat">${i ? '' : label}</td>
        <td class="c-sel"><div class="sel"><img alt="" src="${esc(safeUrl(p.img))}"><div><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a>${staleBadge(p, true)}
          <div>${chips(p, k)}${sellerTag(p)}${altexLink(p.name)}</div></div></div></td>
        <td class="num c-price"><span class="price">${esc(lei(s.cur * q))}</span>${q > 1 ? `<span class="sub">${q} × ${esc(lei(s.cur))}</span>` : ''}${s.atMin ? '<span class="sub down">minim istoric</span>' : ''}${s.prev == null ? '' : `<span class="sub ${s.delta < 0 ? 'down' : 'up'}">${s.delta < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(s.delta)))} (${s.pct.toFixed(1)}%) din ${dfmt(s.since)}</span>`}${sincePick(entry, p, s.cur)}</td>
        <td class="num nowrap c-hist"><span class="sub">minim ${dfmt(s.minDate)}</span>${esc(lei(s.min))}<span class="sub">maxim ${dfmt(s.maxDate)}</span>${esc(lei(s.max))}</td>
        <td class="c-chart">${chart(p, 120, 36, false)}</td>
        <td class="num nowrap c-act">${qty} <button data-act="remove" data-slot="${k}" data-pnk="${esc(pnk)}" title="Scoate din build">✕</button>${c.multi ? '' : linkBtn(k)}</td></tr>`;
    }).join('');
    if (c.multi) html += `<tr class="addmore"><td></td><td colspan="5">${has ? `<a class="btn" href="#/alege/${k}">+ Mai adaugă ${low(one)}</a>` : ''}${linkBtn(k)}</td></tr>`;
    return html + tail;
  }).join('');
  const nCustom = CATS.reduce((n, [k]) => n + customs(k).length, 0);
  const blind = manualIn(build, ['cpu', 'gpu']);   // procesor / placă video din link: consumul lor nu e cunoscut

  const pw = power(x, extrasOf(build));
  const issues = check(build);
  const all = CATS.flatMap(([k]) => lines(k));
  // piesele cu preț vechi: dispărute din listă sau necitite la ultima actualizare
  let nStale = 0;
  const kinds = { out: 0, untracked: 0, old: 0 };  // date „doar eMAG”: de ce e vechi fiecare preț (pentru nota de sub total)
  for (const [k, one] of CATS) for (const e of lines(k)) {
    const s = stale(e.p);
    if (!s) continue;
    nStale++;
    kinds[!s.gone ? 'old' : hadEmag(e.p) ? 'out' : 'untracked']++;
    const when = s.since ? dshort(s.since) : '?';
    issues.push({ level: 'warn', text: s.gone && emagData ? `${one}: ${goneText(e.p)}.` : s.gone
      ? `${one}: produsul a dispărut din lista eMAG din ${when} – prețul afișat e ultimul cunoscut, nu unul de azi.`
      : `${one}: preț din ${when} – la ultima actualizare produsul nu a apărut în paginile citite.` });
  }
  const some = n => (n === 1 ? 'un produs' : `${n} produse`);
  const staleWhy = !emagData ? `(${nStale === 1 ? 'produs dispărut din listă sau necitit' : 'produse dispărute din listă sau necitite'} la ultima actualizare).`
    : [kinds.out && `${some(kinds.out)} nu mai ${kinds.out === 1 ? 'apare ca vândut' : 'apar ca vândute'} de eMAG`,
      kinds.untracked && `${some(kinds.untracked)} nu ${kinds.untracked === 1 ? 'e vândut' : 'sunt vândute'} de eMAG și nu mai ${kinds.untracked === 1 ? 'e urmărit' : 'sunt urmărite'}`,
      kinds.old && `${some(kinds.old)} nu ${kinds.old === 1 ? 'a' : 'au'} apărut în paginile citite la ultima actualizare`].filter(Boolean).join(', ') + '.';
  const fresh = all.filter(e => !stale(e.p));      // la cele cu preț vechi mesajele despre vânzător ar fi greșite
  const noEmag = fresh.filter(e => !hasEmag(e.p)).length;
  if (emagOnly() && noEmag) issues.push({ level: 'warn', text: `${noEmag} ${noEmag === 1 ? 'piesă nu are' : 'piese nu au'} ofertă eMAG – la ${noEmag === 1 ? 'ea' : 'ele'} e afișat prețul altui vânzător.` });
  else if (!emagOnly() && fresh.length) {
    const others = fresh.filter(e => e.p.seller && e.p.seller !== 'eMAG');
    const other = others.length, cheaper = others.filter(e => hasEmag(e.p) && emagPrice(e.p) < cur(e.p) - 0.005).length;
    if (other) issues.push({ level: 'info', text: `${other} ${other === 1 ? 'piesă e vândută' : 'piese sunt vândute'} de alt vânzător decât eMAG: prețul afișat e al ofertei pe care eMAG.ro o arată prima, nu neapărat cel mai mic.` +
      (!cheaper ? '' : other === 1 ? ' Oferta eMAG e mai ieftină.' : ` La ${cheaper === 1 ? 'una' : cheaper} dintre ele oferta eMAG e mai ieftină.`) + ' Bifează „doar oferte eMAG” ca să vezi prețurile eMAG.' });
  }
  const order = { error: 0, warn: 1, info: 2, ok: 3 };
  issues.sort((a, b) => order[a.level] - order[b.level]);

  $('#view').innerHTML = `<div class="build-grid"><div>${lostNote}${badNote}
      <div class="table-wrap"><table class="build"><thead><tr><th>Componentă</th><th>Alegere</th><th class="num">Preț</th><th class="num">Minim / maxim</th><th>Evoluție</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="toolbar"><button data-act="share">Copiază link build</button><button data-act="clear">Golește build-ul</button>
        ${emagData ? '' : `<label class="check"><input id="b-emag" type="checkbox" ${pref.emagOnly ? 'checked' : ''}> doar oferte eMAG (preț eMAG)</label>`}</div>
    </div><aside>
      <div class="card total-card"><div class="total-label">Total build (${CATS.filter(([k]) => !CAT[k].optional && (lines(k).length || customs(k).length)).length}/${CATS.filter(([k]) => !CAT[k].optional).length} piese de bază)</div>
        <div class="total">${esc(lei(total))}</div>
        ${nStale ? `<div class="stale-note">${nStale === 1 ? 'Un preț din total e vechi' : `${nStale} prețuri din total sunt vechi`}${emagData ? ':' : ''} ${staleWhy}</div>` : ''}${nCustom ? `<div class="stale-note">${nCustom === 1 ? 'O piesă are' : `${nCustom} piese au`} preț introdus de mână, neactualizat.</div>` : ''}
        ${(() => {
          const was = all.reduce((sum, e) => { const w = e.at && (useEmag(e.p) ? e.at.e : e.at.l); return w == null ? sum : sum + w * e.q; }, 0);
          const now = all.reduce((sum, e) => ((e.at && (useEmag(e.p) ? e.at.e : e.at.l)) == null ? sum : sum + stats(e.p).cur * e.q), 0);
          const d = now - was;
          // piesele adăugate din link nu au preț urmărit: intră ca neschimbate, deci diferența e cea a pieselor urmărite,
          // iar procentul se raportează la tot ce costa build-ul atunci, cu ele cu tot
          const fixed = CATS.reduce((sum, [k]) => sum + customs(k).reduce((s, e) => s + e.price * e.q, 0), 0);
          return was && Math.abs(d) >= 0.005 ? `<div class="${d < 0 ? 'down' : 'up'}">${d < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(d)))} (${(Math.abs(d) / (was + fixed) * 100).toFixed(1)}%) față de ziua alegerii${nCustom ? `; ${nCustom === 1 ? 'piesa cu preț introdus de mână e socotită neschimbată' : 'piesele cu preț introdus de mână sunt socotite neschimbate'}` : ''}</div>` : '';
        })()}
        <div class="muted">${pw.known ? `Consum estimat ~${pw.load} W · sursă recomandată ≥ ${pw.rec} W${pw.cpuGuess ? ' (TDP procesor necunoscut, presupus 95 W)' : ''}${pw.gpuGuess ? ' (consumul plăcii video e aproximat din sursa recomandată de producător)' : ''}${blind.length ? ` – estimare incompletă: ${manualText(blind)}, fără date de consum${blind.includes('cpu') ? ' (presupus 95 W)' : ''}. Verifică manual sursa.` : ''}`
          : pw.gpuUnknown ? 'Consum: nu pot estima consumul plăcii video (model necunoscut) – verifică manual sursa.'
            : blind.length ? `Consum: nu pot estima – ${manualText(blind)}, fără date de consum. Verifică manual sursa.`
              : 'Consumul se estimează după ce alegi procesorul sau placa video.'}</div></div>
      ${all.length ? `<div class="card"><h2>Compară prețurile cu ziua</h2>
        <div class="toolbar"><input id="b-since" type="date" min="${esc(all.map(e => e.p.history[0][0]).sort()[0])}" max="${today()}" value="${esc(all.map(e => e.on).filter(Boolean).sort()[0] || today())}">
          <button data-act="restamp">Aplică la toate</button></div>
        <div class="muted">Setează ziua de la care se măsoară scumpirea sau ieftinirea fiecărei piese. Prețul din acea zi e luat din istoric; la o piesă urmărită abia mai târziu se pornește de la prima ei zi cu preț.${nCustom ? ` ${nCustom === 1 ? 'Piesa adăugată din link nu are istoric: rămâne' : 'Piesele adăugate din link nu au istoric: rămân'} la prețul introdus de mână.` : ''}</div></div>` : ''}
      <div class="card"><h2>Compatibilitate</h2><ul id="issues">${
        issues.map(i => `<li class="${i.level}">${esc(i.text)}</li>`).join('') ||
        '<li class="info">Alege cel puțin două componente ca să verific compatibilitatea.</li>'}</ul></div>
    </aside></div>`;
  if (dropped) saveBuild();   // abia după ce nota de mai sus e pe ecran
}

// Linkul de build: „cpu:PNK*20261223,storage:PNK*2*20261223~PNK”. După PNK pot urma numărul de bucăți (dacă e peste 1)
// și ziua alegerii (AAAALLZZ), ca diferența „față de ziua alegerii” să rămână aceeași și pe alt dispozitiv.
// O piesă adăugată din link e „link-COD*p<prețul în bani>*s<cuvintele din link>*n<numele>”, tot cu bucăți și zi; numele apare doar
// dacă e altul decât cel dedus din link și e scris doar cu litere, cifre, „-” și „_XX” (octeți în hexa), ca să nu se
// încurce cu separatorii linkului și să rămână întreg prin aplicațiile de mesaje.
const nameEnc = s => encodeURIComponent(s).replace(/[_.~*'()!]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%/g, '_');
const linkPart = e => {
  if (!e.custom) return e.pnk;
  const link = parseEmagLink(e.url);
  if (link.err) return '';
  return `link-${link.id}*p${Math.round(e.price * 100)}` + (link.slug ? '*s' + link.slug : '') + (e.name === slugName(link) ? '' : '*n' + nameEnc(e.name));
};
const buildLink = () => {
  const b = CATS.filter(([k]) => build[k]?.length)
    .map(([k]) => `${k}:` + build[k].map(e => linkPart(e) + (e.q > 1 ? '*' + e.q : '') + (validDay(e.on) ? '*' + e.on.replace(/-/g, '') : '')).join('~')).join(',');
  return location.href.split('#')[0] + '#/build' + (b ? '?b=' + b : '');
};
/** O piesă adăugată din link, citită dintr-un link de build: tot ce vine e verificat din nou (cleanCustom). null = date invalide. */
function customFromLink(k, code, more) {
  const e = { q: 1 };
  let slug = '';
  for (const t of more) {
    if (/^\d{8}$/.test(t)) e.on = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6)}`;
    else if (/^\d{1,2}$/.test(t)) e.q = Number(t);
    else if (/^p\d{1,9}$/.test(t)) e.price = Number(t.slice(1)) / 100;
    else if (/^s[A-Za-z0-9_-]{1,200}$/.test(t)) slug = t.slice(1);
    else if (/^n[A-Za-z0-9_-]*$/.test(t)) { try { e.name = decodeURIComponent(t.slice(1).replace(/_/g, '%')); } catch { /* nume stricat: rămâne cel dedus din link */ } }
  }
  if (!/^[A-Za-z0-9]{4,20}$/.test(code)) return null;
  e.url = `https://www.emag.ro/${slug ? slug + '/' : ''}pd/${code}/`;
  return cleanCustom(e, k);
}
/** Citește parametrul b al unui link de build (cu sau fără zi, linkurile vechi nu o au). Întoarce categorie -> [{ pnk, q, on }]
    doar cu piesele care există în date, plus piesele adăugate din link (întregi, verificate); categoriile necunoscute și
    dublurile sunt ignorate. stats.bad numără piesele adăugate din link care au fost ignorate fiindcă aveau date invalide. */
function parseBuildLink(b, stats = { bad: 0 }) {
  const out = {};
  for (const pair of b.split(',')) {
    const [k, list] = pair.split(':');
    if (!Object.hasOwn(CAT, k) || !list || out[k]) continue;
    const items = [];
    for (const x of list.split('~')) {
      const [pnk, ...more] = x.split('*');
      if (pnk.startsWith('link-')) {
        const c = customFromLink(k, pnk.slice(5), more);
        if (!c) stats.bad++;
        else if (!items.some(e => e.custom && e.id === c.id)) items.push(c);
        continue;
      }
      if (!G[k] || !Object.hasOwn(G[k].items, pnk) || items.some(e => e.pnk === pnk)) continue;
      const e = { pnk, q: 1 };
      for (const t of more) {
        if (/^\d{8}$/.test(t)) { const d = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6)}`; if (validDay(d)) e.on = d; }
        else if (/^\d{1,2}$/.test(t) && CAT[k].multi) e.q = Math.max(1, Math.min(20, Number(t)));
      }
      items.push(e);
    }
    if (items.length) out[k] = CAT[k].multi ? items : items.slice(0, 1);
  }
  return out;
}
/** Înlocuiește build-ul cu piesele dintr-un link. Piesele care erau deja în build își păstrează ziua și prețul alegerii;
    la cele noi venite cu zi, prețul de pornire se ia din istoric pentru ziua aceea (cele fără zi sunt ștampilate azi de stampBuild). */
function applyBuildLink(linked) {
  const old = Object.fromEntries(Object.entries(build).flatMap(([k, l]) => l.filter(e => !e.custom).map(e => [k + '/' + e.pnk, e])));
  for (const k of Object.keys(build)) delete build[k];
  for (const [k, items] of Object.entries(linked)) {
    build[k] = items.map(it => {
      if (it.custom) return it;          // vine întreagă din link: nume, preț scris de mână și ziua lui
      const { pnk, q, on } = it;
      const o = old[k + '/' + pnk];
      const s = o?.at ? o : on ? pickOn(G[k].items[pnk], on) : null;
      return s ? { pnk, q, at: s.at, on: s.on, ...(s.first ? { first: true } : {}) } : { pnk, q };
    });
  }
  saveBuild();
}

/* ------------------------------------------------- pagini de listă cu filtre */

function getState(id) {
  const s = listState[id] ||= {};
  s.q ??= ''; s.pmin ??= ''; s.pmax ??= ''; s.sort ??= 'price'; s.sel ??= {};
  s.fav ??= false; s.compat ??= true; s.gone ??= false;
  return s;
}

const FACET_SHOWN = 8;   // câte valori arată un filtru înainte de „arată toate”

/** Produsele pe care o listă le poate arăta înainte de filtrele alese de utilizator. Aceeași regulă pentru rânduri,
    pentru numărătorile din filtre și pentru cele de pe categorii, ca cifrele să se potrivească cu ce se vede. */
function canShow(p, mode, st) {
  // cele dispărute nu mai au ofertă eMAG, deci bifa lor le arată oricum; cu date doar-eMAG, doar pe cele care au avut preț eMAG
  // (produsele altor vânzători rămân în date 14 zile, dar nu au ce căuta în listele de prețuri)
  if (!p.listed) return mode === 'fav' || (mode === 'prices' && !!st?.gone && (!emagData || hadEmag(p)));
  return !(emagOnly() && mode !== 'fav' && !hasEmag(p));
}

/** mode: 'pick' (alegi pentru build) | 'prices' | 'fav' */
function renderList({ id, mode, title, items, cat, facets, head }) {
  const st = getState(id);
  if (current?.id !== id) filtersOpen = false;
  current = { id, mode, items, cat, facets, st, limit: 100 };
  // o bifă salvată înainte ca filtrul să-și unifice valorile (1024 GB -> 1000 GB) trece prin aceeași regulă, altfel n-ar mai găsi nimic
  let moved = false;
  for (const f of facets) {
    const old = st.sel[f.key];
    if (!f.norm || !Array.isArray(old)) continue;
    const now = [...new Set(old.map(v => (v === '' || isNaN(Number(v)) ? v : String(f.norm(Number(v))))))];
    if (now.join('|') !== old.join('|')) { st.sel[f.key] = now; moved = true; }
  }
  if (moved) store.set('emag-filters', listState);
  if (mode === 'pick') {
    for (const it of items) {
      it.bad = check({ ...build, [cat]: [{ pnk: it.pnk, q: 1 }] }).filter(i => i.level === 'error' && i.slots.includes(cat)).map(i => i.text);
    }
  }
  const base = items.filter(it => canShow(it.p, mode, st));
  const facetHtml = facets.map(f => {
    const counts = new Map();
    for (const it of base) for (const v of vals(it.p, f)) counts.set(v, (counts.get(v) || 0) + 1);
    const sel = new Set(st.sel[f.key] || []);
    // un filtru se ascunde doar dacă nu poate împărți lista: nicio valoare sau una singură pe care o au toate produsele
    if (!sel.size && (!counts.size || (counts.size === 1 && [...counts.values()][0] === base.length))) return '';
    const entries = [...counts];
    const numeric = entries.every(([v]) => typeof v === 'number');
    // o valoare bifată care nu mai există azi rămâne vizibilă (cu 0 produse), ca să poată fi debifată
    const have = new Set(entries.map(([v]) => String(v)));
    for (const v of sel) if (!have.has(v)) entries.push([numeric && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v === 'true' ? true : v, 0]);
    entries.sort(numeric ? (a, b) => a[0] - b[0] : (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    if (f.key === 'seller') entries.sort((a, b) => (b[0] === 'eMAG') - (a[0] === 'eMAG'));   // eMAG mereu primul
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
        ${emagData ? '' : `<label class="check"><input id="f-emag" type="checkbox" ${pref.emagOnly ? 'checked' : ''}> doar oferte eMAG (preț eMAG)</label>`}
        ${mode === 'pick' ? `<label class="check"><input id="f-compat" type="checkbox" ${st.compat ? 'checked' : ''}> doar compatibile cu build-ul</label>` : ''}
        ${mode !== 'fav' ? `<label class="check"><input id="f-fav" type="checkbox" ${st.fav ? 'checked' : ''}> doar favorite ★</label>` : ''}
        ${mode === 'prices' ? `<label class="check"><input id="f-gone" type="checkbox" ${st.gone ? 'checked' : ''}> ${emagData ? 'și cele care nu mai apar ca vândute de eMAG' : 'și cele dispărute din listă'}</label>` : ''}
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
    if (!canShow(p, mode, st)) return false;
    if (mode === 'pick' && st.compat && it.bad.length) return false;
    if (mode !== 'fav' && st.fav && !favs.has(it.pnk)) return false;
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
        ${s.atMin ? '<span class="badge">minim istoric</span>' : ''}${staleBadge(p)}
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
    `<a class="pill${x === g ? ' active' : ''}" href="#/preturi/${esc(x.key)}">${esc(x.label)} <span class="cnt">${Object.values(x.items).filter(p => p.listed && canShow(p, 'prices')).length}</span></a>`).join('') + '</div>';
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
  renderList({ id: 'fav', mode: 'fav', cat: null, items, facets: facetsFor(null), title: 'Favorite' });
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
  '7500F': 62, '7600': 64, '7600X': 66, '7700': 70, '7700X': 72, '7500X3D': 80, '7700X3D': 85, '7800X3D': 90, '7900': 76, '7900X': 78, '7950X': 82, '7950X3D': 92,
  '8400F': 54, '8700F': 62, '9600': 70, '9600X': 72, '9700X': 78, '9800X3D': 100, '9850X3D': 101, '9900X': 84, '9900X3D': 96, '9950X': 88, '9950X3D': 100,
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
const JUNK = /resigilat|refurbished|second[\s-]?hand|reconditionat|server|\bECC\b|RDIMM|registered|\bset\b|\bkit placa/i;
/** Produse care nu intră în exemple și recomandări. „NON ECC” / „Non-ECC” e memorie obișnuită de desktop, deci nu se
    exclude (memoria ECC, registered sau de server rămâne exclusă); „laptop” exclude doar dacă numele nu spune și „desktop”. */
const junk = name => JUNK.test(name.replace(/\bnon[\s-]?ECC\b/gi, ' ')) || (/laptop/i.test(name) && !/desktop/i.test(name));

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
/** Produsele dintr-o categorie vândute de eMAG care trec un test, sortate după prețul eMAG.
    Exemplele sunt „la prețurile de acum”: nu intră produsele necitite la ultima actualizare și nici cele cu preț eMAG vechi. */
function pool(cat, test) {
  return Object.entries(G[cat]?.items || {})
    .filter(([, p]) => p.listed && !stale(p) && hasEmag(p) && !emagStale(p) && !junk(p.name) && test(p, p.attrs || {}))
    .map(([pnk, p]) => ({ pnk, p, a: p.attrs || {}, price: emagPrice(p), rec: exRec[cat]?.get(pnk) || null }))
    .sort((x, y) => x.price - y.price);
}
/** Păstrează doar cea mai ieftină ofertă pentru fiecare cheie (model). */
function cheapestBy(list, key) {
  const best = new Map();
  for (const it of list) { const k = key(it); if (k && !best.has(k)) best.set(k, it); }
  return [...best.values()];
}

const EX_EXTRA = { drives: [{ q: 1 }] };   // la consum, exemplele numără doar ce au ele: un SSD, fără ventilatoare în plus
/** Memoria unei plăci video în GB: din atribute sau, dacă lipsesc, din nume („8G”, „16G”, „6GB”). 0 = necunoscută. */
function gpuGb(it) {
  if (it.a.gb) return it.a.gb;
  const n = Number(it.p.name.match(/\b(\d{1,2})\s?GB?\b/i)?.[1] || 0);
  return n >= 2 && n <= 48 ? n : 0;
}
// carcasă care vine cu sursă: după atribut sau, dacă lipsește, după nume („sursa 650W inclusa”, dar nu „fara sursa”)
const caseHasPsu = (p, a) => !!a.has_psu || (/surs[aă]/i.test(p.name) && !/f[aă]r[aă]\s+surs[aă]/i.test(p.name));

function makeExample(platform, budget) {
  const big = budget >= 9000;
  const brandOk = cat => (p, a) => GOOD[cat].includes(a.brand);
  const cpus = cheapestBy(pool('cpu', (p, a) => a.brand === platform.cpu && !a.bundle && a.socket && CPU_SCORE[cpuKey(p.name)] && emagPrice(p) >= 250),
    it => cpuKey(it.p.name)).map(it => ({ ...it, score: CPU_SCORE[cpuKey(it.p.name)] }));
  const gpus = cheapestBy(pool('gpu', (p, a) => a.maker === platform.gpu && a.brand && GPU_SCORE[a.model]),
    it => it.a.model + '/' + (gpuGb(it) || '')).map(it => ({ ...it, score: GPU_SCORE[it.a.model] / 2 * (gpuGb(it) && gpuGb(it) <= 8 && it.a.model.includes('60 Ti') ? 0.92 : 1) }));
  const mobos = pool('motherboard', (p, a) => brandOk('motherboard')(p, a) && a.socket && a.ddr);
  const rams = pool('ram', (p, a) => brandOk('ram')(p, a) && a.ddr && !a.sodimm && (a.gb || 0) >= (big ? 32 : 16) && (a.ddr < 5 || !a.mhz || a.mhz >= 5200));
  const ssds = pool('storage', (p, a) => brandOk('storage')(p, a) && a.kind === 'SSD' && a.iface === 'NVMe' && (a.gb || 0) >= 480);
  const ssd = ssds.find(x => x.a.gb >= (big ? 960 : 480));
  const ddrChoices = budget >= DDR5_FROM ? [5] : [4, 5];        // la bugete mari, doar platforme DDR5
  const psus = pool('psu', (p, a) => brandOk('psu')(p, a) && a.watts && a.cert);
  const cases = pool('case', (p, a) => a.brand && a.forms && !caseHasPsu(p, a) && emagPrice(p) >= 150);   // sursa se alege separat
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
      const need = power({ cpu: cpu.p, gpu: gpu.p }, EX_EXTRA).rec;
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
    // încearcă, de la cea mai ieftină, variantele recomandate în ghiduri; testul (ok) trebuie să cuprindă toate
    // condițiile cu care a fost ales slotul la început (baseFor), altfel o piesă recomandată mai ieftină le-ar anula
    const toRec = (k, list, ok, wrap = it => ({ [k]: it })) => {
      if (P[k].rec) return;
      for (const it of list) if (it.rec && ok(it) && swap(wrap(it), true)) return;
    };
    const withBoard = mb => (fits(mb, P.case) ? { motherboard: mb } : { motherboard: mb, case: cases.find(c => c.price >= caseFloor && fits(mb, c)) });
    const need = power({ cpu: P.cpu.p, gpu: P.gpu.p }, EX_EXTRA).rec;
    [
      () => {                                                     // 1. platformă DDR5
        if (P.ram.a.ddr === 5) return;
        const mb = mobos.find(m => m.a.socket === socket && m.a.ddr === 5 && !(hi && entry(m)));
        if (mb) swap({ ...withBoard(mb), ram: rams.find(r => r.a.ddr === 5 && r.a.gb >= P.ram.a.gb) });
      },
      () => { if (P.ram.a.gb < 32) swap({ ram: rams.find(r => r.a.ddr === P.ram.a.ddr && r.a.gb >= 32) }); },   // 2. 32 GB RAM
      // 2b. unde există o variantă recomandată în ghiduri care încape în buget, o preferă
      () => toRec('psu', psus, x => x.a.watts >= need && (budget < GOLD_PSU_FROM || GOLD.test(x.a.cert))),
      () => toRec('motherboard', mobos, m => m.a.socket === socket && m.a.ddr === P.ram.a.ddr && !(hi && entry(m)), withBoard),
      () => toRec('ram', rams, r => r.a.ddr === P.ram.a.ddr && r.a.gb >= P.ram.a.gb),
      () => toRec('storage', ssds, x => x.a.gb >= P.storage.a.gb),
      () => toRec('case', cases, c => c.price >= caseFloor && fits(P.motherboard, c)),
      // coolerul recomandat vine ultimul din grup: la procesoarele de vârf pragul de 180 lei lasă doar variante recomandate
      // scumpe, care nu trebuie să ia banii plăcii de bază sau ai sursei recomandate
      () => toRec('cooler', coolers, c => c.a.sockets?.includes(socket) && c.price >= (hi ? 180 : 0)),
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
      const pw = power({ cpu: ex.parts.cpu.p, gpu: ex.parts.gpu.p }, EX_EXTRA);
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
// fiecare model printre produsele urmărite și se arată cea mai ieftină ofertă și cea mai ieftină ofertă eMAG
// (în datele „doar eMAG”: doar produsele cu ofertă eMAG, la prețul eMAG).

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
    .filter(([, p]) => p.listed && (!emagData || hasEmag(p)) && !junk(p.name) && p.attrs?.kind !== 'Accesoriu' && res.every(r => r.test(p.name)) && !(not && not.test(p.name)))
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
      // cel mai mic preț al fiecărui produs și al cui e: oferta pe care eMAG.ro o afișează prima sau oferta eMAG, dacă e mai ieftină
      const best = o => {
        const shown = o.p.history.at(-1)[1], e = emagPrice(o.p);
        return e != null && (emagData || e <= shown) ? { o, price: e, who: 'eMAG' } : { o, price: shown, who: o.p.seller };   // date „doar eMAG”: mereu prețul eMAG
      };
      const cheapest = offers.map(best).sort((a, b) => a.price - b.price)[0];
      const emag = offers.filter(o => hasEmag(o.p)).sort((a, b) => emagPrice(a.p) - emagPrice(b.p))[0];
      const emagTag = o => `<span class="seller emag${emagNote(o.p) ? ' wrap' : ''}">vândut de eMAG${esc(emagNote(o.p))}</span>`;
      let rows = `<div class="muted">${emagData ? 'Nu apare acum ca vândut de eMAG.' : 'Nu apare acum în produsele citite de pe eMAG.'}</div>`;
      if (cheapest) {
        // primul rând: cea mai ieftină ofertă, cu vânzătorul prețului arătat; al doilea, doar dacă aceea nu e a eMAG: cea mai ieftină ofertă eMAG
        rows = cheapest.who === 'eMAG' ? recOfferRow(k, cheapest.o, cheapest.price, emagTag(cheapest.o))
          : recOfferRow(k, cheapest.o, cheapest.price, `<span class="seller">${esc(cheapest.who ? 'vândut de ' + cheapest.who : 'cel mai ieftin')}</span>`)
            + (emag ? recOfferRow(k, emag, emagPrice(emag.p), emagTag(emag)) : '<div class="muted">Fără ofertă eMAG acum.</div>');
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
  let [page, arg] = path.split('/');
  const b = new URLSearchParams(query || '').get('b');
  if (b != null) {
    // Link de build primit. Build-ul salvat nu se înlocuiește niciodată pe tăcute: un link fără nicio piesă cunoscută e
    // ignorat, iar dacă există deja alt build se întreabă întâi (cel vechi rămâne salvat în „emag-build-prev”).
    const seen = { bad: 0 };
    const linked = parseBuildLink(b, seen);
    const sig = x => CATS.map(([k]) => (x[k] || []).map(e => (e.custom ? `link-${e.id}*${e.q}*${e.price}` : e.pnk + '*' + e.q)).sort().join('~')).join(',');
    let use = Object.keys(linked).length > 0;
    if (use && Object.values(build).some(l => l.length) && sig(linked) !== sig(build)) {
      use = confirm('Linkul conține alt build. Înlocuiesc build-ul salvat în acest browser?');
      if (use) store.set('emag-build-prev', build);
    }
    // Pagina Build spune o dată câte piese adăugate din link au fost ignorate, dar numai dacă linkul a fost folosit sau nu
    // avea nimic de folosit. La un link refuzat build-ul a rămas cel vechi: nu e nimic de spus despre piesele din link.
    if (use || !Object.keys(linked).length) linkLost = seen.bad;
    if (use) { applyBuildLink(linked); page = 'build'; arg = undefined; }
    history.replaceState(null, '', use ? '#/build' : '#/' + path);   // în ambele cazuri linkul dispare din adresă
  }
  stampBuild();
  // formularele de pe Build nu rămân deschise după ce pleci de pe pagină, iar nota despre un link primit nu apare mai târziu, la altă vizită
  if (['alege', 'preturi', 'favorite', 'exemple', 'recomandari'].includes(page)) { linkForm = priceEdit = null; linkLost = 0; }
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
  const fe = emagData ? null : $('#f-emag');         // în datele „doar eMAG” bifa nu există și preferința salvată nu se atinge
  if (fe && fe.checked !== pref.emagOnly) {          // schimbă sursa de preț: redesenează tot, cu filtrele recalculate
    pref.emagOnly = fe.checked;
    store.set('emag-pref', pref);
    return route();
  }
  st.q = $('#f-q').value; st.pmin = $('#f-pmin').value; st.pmax = $('#f-pmax').value; st.sort = $('#f-sort').value;
  if ($('#f-compat')) st.compat = $('#f-compat').checked;
  if ($('#f-fav')) st.fav = $('#f-fav').checked;
  const goneWas = st.gone;
  if ($('#f-gone')) st.gone = $('#f-gone').checked;
  st.sel = {};
  document.querySelectorAll('[data-facet]:checked').forEach(c => (st.sel[c.dataset.facet] ||= []).push(c.value));
  store.set('emag-filters', listState);
  if (st.gone !== goneWas) { route(); $('#f-gone')?.focus(); return; }   // se schimbă produsele numărate în filtre: redesenează-le
  current.limit = 100;
  drawRows();
}

function onClick(e) {
  const btn = e.target.closest('[data-act]');
  const act = btn?.dataset.act;
  const row = e.target.closest('tr.row');
  const pnk = row?.dataset.pnk || btn?.dataset.pnk;
  // o piesă urmărită e recunoscută după data-pnk, una adăugată din link după data-id
  const hit = x => (x.custom ? x.id === btn.dataset.id : x.pnk === btn.dataset.pnk);
  if (act === 'remove') {
    build[btn.dataset.slot] = (build[btn.dataset.slot] || []).filter(e => !hit(e));
    saveBuild(); renderBuild();
  }
  else if (act === 'qty') {
    const e = (build[btn.dataset.slot] || []).find(hit);
    if (e) e.q = Math.max(1, Math.min(20, e.q + Number(btn.dataset.d)));
    saveBuild(); renderBuild();
  }
  else if (act === 'link-open' && Object.hasOwn(CAT, btn.dataset.slot)) {
    // al doilea click pe același buton închide formularul; deschis de pe alt rând, păstrează ce era scris
    linkForm = linkForm?.slot === btn.dataset.slot ? null : { url: '', price: '', name: '', auto: '', ...linkForm, slot: btn.dataset.slot, errUrl: '', errPrice: '' };
    renderBuild();
    $('#b-link-url')?.focus();
  }
  else if (act === 'link-close') closeForm('b-link-form');
  else if (act === 'price-edit') {
    priceEdit = { slot: btn.dataset.slot, id: btn.dataset.id };
    renderBuild();
    const input = $('#b-price');
    input?.focus(); input?.select?.();
  }
  else if (act === 'price-close') closeForm('b-price-form');
  else if (act === 'restamp') { const d = $('#b-since').value; if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today()) { restampBuild(d); renderBuild(); } }
  else if (act === 'clear') { for (const k of Object.keys(build)) delete build[k]; saveBuild(); renderBuild(); }
  else if (act === 'share') {
    navigator.clipboard.writeText(buildLink()).then(
      () => { btn.textContent = 'Link copiat'; }, () => { prompt('Copiază linkul:', buildLink()); });
  }
  else if (act === 'use-example') {
    const ex = examples[Number(btn.dataset.i)];
    const mine = CATS.some(([k]) => !CAT[k].optional && (lines(k).length || customs(k).length));
    // se spune dinainte tot ce se schimbă: piesele de bază (cu toată stocarea) sunt înlocuite și se bifează „doar oferte eMAG”
    // (în datele „doar eMAG” bifa nu există: prețurile sunt oricum cele eMAG și preferința salvată rămâne cum era)
    const what = [];
    if (mine) what.push('• Piesele de bază din build-ul tău sunt înlocuite cu cele din exemplu' + (lines('storage').length || customs('storage').length ? ', inclusiv toată stocarea: SSD-urile / HDD-urile alese acum sunt scoase și rămâne doar SSD-ul din exemplu' : '') + '. Piesele opționale (ventilatoare, monitor, mouse, tastatură) rămân.');
    if (!emagOnly()) what.push('• Se bifează „doar oferte eMAG”, fiindcă exemplele sunt calculate la prețuri eMAG: toate paginile vor arăta doar produsele cu ofertă eMAG, la prețul eMAG. O poți debifa oricând din pagina Build.');
    if (ex && (!what.length || confirm('Pun acest exemplu în build?\n\n' + what.join('\n\n')))) {
      Object.assign(build, JSON.parse(JSON.stringify(ex.build)));
      stampBuild();
      if (!emagData) {
        pref.emagOnly = true;                    // exemplele sunt la prețuri eMAG; build-ul le arată la fel
        store.set('emag-pref', pref);
      }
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
  const data = { app: 'emag-tracker', version: 1, exported: new Date().toISOString(), build, favs: [...favs], filters: listState, pref: { emagOnly: !!pref.emagOnly } };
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
  let badLinks = 0;                      // piese adăugate din link cu date invalide (link de pe alt site, preț imposibil): ignorate și numărate
  const num = v => typeof v === 'number' && Number.isFinite(v);
  const obj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const [k, list] of Object.entries(d.build || {})) {
    if (!Object.hasOwn(CAT, k) || !Array.isArray(list)) continue;
    const seen = new Set();
    const items = list.filter(e => e && (e.custom || typeof e.pnk === 'string')).map(e => {
      if (e.custom) {                    // nimic din fișier nu e luat de bun: linkul, prețul, bucățile și numele trec prin cleanCustom
        const c = cleanCustom(e, k);
        if (!c) badLinks++;
        if (!c || seen.has(c.id)) return null;
        seen.add(c.id);
        return c;
      }
      const out = { pnk: e.pnk, q: Math.max(1, Math.min(20, parseInt(e.q) || 1)) };
      // ziua și prețul alegerii se păstrează doar dacă sunt valide; altfel (și la exporturile vechi, care nu le au)
      // piesa pornește de la prețul de azi, prin stampBuild
      if (obj(e.at) && num(e.at.l) && (e.at.e == null || num(e.at.e)) && validDay(e.on)) {
        out.at = { l: e.at.l, e: e.at.e ?? null };
        out.on = e.on;
        if (e.first === true) out.first = true;
      }
      return out;
    }).filter(Boolean);
    if (items.length) b[k] = CAT[k].multi ? items : items.slice(0, 1);
  }
  // filtrele: doar câmpurile cunoscute, de tipul așteptat (un fișier stricat nu trebuie să blocheze paginile de listă)
  const filters = {};
  for (const [id, f] of Object.entries(obj(d.filters) ? d.filters : {})) {
    if (!obj(f)) continue;
    const st = filters[id] = {};
    for (const key of ['q', 'pmin', 'pmax', 'sort']) if (typeof f[key] === 'string') st[key] = f[key];
    for (const key of ['fav', 'compat', 'gone']) if (typeof f[key] === 'boolean') st[key] = f[key];
    if (obj(f.sel)) st.sel = Object.fromEntries(Object.entries(f.sel).filter(([, v]) => Array.isArray(v)).map(([key, v]) => [key, v.filter(x => typeof x === 'string')]));
  }
  return {
    build: b, badLinks,
    favs: d.favs.filter(x => typeof x === 'string'),
    filters,
    pref: typeof d.pref?.emagOnly === 'boolean' ? { emagOnly: d.pref.emagOnly } : null,   // exporturile vechi nu au preferința: rămâne cea curentă
  };
}

function applyBackup(d) {
  for (const k of Object.keys(build)) delete build[k];
  Object.assign(build, d.build);
  favs.clear();
  d.favs.forEach(x => favs.add(x));
  for (const k of Object.keys(listState)) delete listState[k];
  Object.assign(listState, d.filters);
  if (d.pref) { pref.emagOnly = d.pref.emagOnly; store.set('emag-pref', pref); }
  saveBuild(); saveFavs(); store.set('emag-filters', listState);
  route();
}

async function importData(file) {
  const msg = $('#backup-msg');
  try {
    const d = parseBackup(await file.text());
    const parts = Object.values(d.build).reduce((n, l) => n + l.length, 0);
    const lost = !d.badLinks ? '' : d.badLinks === 1 ? 'O piesă adăugată din link are date invalide și e ignorată.' : `${d.badLinks} piese adăugate din link au date invalide și sunt ignorate.`;
    if (!confirm(`Fișierul conține ${parts} piese în build și ${d.favs.length} favorite.${lost && '\n' + lost}\nÎnlocuiesc datele din acest browser cu ele?`)) return;
    applyBackup(d);
    msg.textContent = `Importat: ${parts} piese în build, ${d.favs.length} favorite.${lost && ' ' + lost}`;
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
  view.addEventListener('input', e => { if (current && e.target.closest('.filters')) readFilters(); if (e.target.id === 'b-link-url') linkTyped(); });
  // formularele de pe pagina Build: Enter trimite (submit), Escape închide
  view.addEventListener('submit', e => {
    e.preventDefault();
    if (e.target.id === 'b-link-form') linkSubmit(); else if (e.target.id === 'b-price-form') priceSubmit();
  });
  view.addEventListener('keydown', e => {
    const form = e.key === 'Escape' && e.target.closest?.('#b-link-form, #b-price-form');
    if (form) closeForm(form.id);
  });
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
