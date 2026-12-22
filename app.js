'use strict';

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lei = n => n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' lei';
const leiShort = n => Math.round(n).toLocaleString('ro-RO') + ' lei';
const dfmt = d => { const [y, m, day] = d.split('-'); return `${day}.${m}.${y}`; };
const today = () => new Date().toISOString().slice(0, 10);
const safeUrl = u => (/^https:\/\/([a-z0-9-]+\.)*(emag\.ro|akamaized\.net)\//i.test(u || '') ? u : '');

const state = { index: null, docs: {}, open: new Set() };

async function getDoc(id) {
  if (!state.docs[id]) {
    const r = await fetch(`data/${id}.json`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`Nu pot citi data/${id}.json`);
    state.docs[id] = await r.json();
  }
  return state.docs[id];
}

function stats(p) {
  const h = p.history;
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

/* ------------------------------------------------------------------ grafice */

function chart(p, w, h, detailed) {
  const hist = p.history;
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

/* ------------------------------------------------------------------ prețuri */

const ATTR_LABEL = {
  socket: v => v, ddr: v => 'DDR' + v, form: v => v, forms: v => v.join(' / '), watts: v => v + ' W',
  model: v => v, gb: v => v + ' GB', tdp: v => 'TDP ' + v + ' W', iface: v => v, length: v => v + ' mm',
  sockets: v => v.filter(s => /AM[45]|LGA1(700|851)/.test(s)).join(' '), liquid: () => 'AIO', bundle: () => 'pachet', sodimm: () => 'SO-DIMM',
};
const chips = a => Object.entries(a || {}).filter(([k]) => ATTR_LABEL[k])
  .map(([k, v]) => `<span class="chip">${esc(ATTR_LABEL[k](v))}</span>`).join('');

async function renderPrices() {
  const id = $('#search-select').value;
  if (!id) return;
  const doc = await getDoc(id);
  const q = $('#q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const pmin = parseFloat($('#pmin').value), pmax = parseFloat($('#pmax').value);
  const showGone = $('#show-gone').checked, onlyDrops = $('#only-drops').checked;
  let rows = Object.entries(doc.products).map(([pnk, p]) => ({ pnk, p, s: stats(p) }));
  const listed = rows.filter(r => r.p.listed);
  rows = rows.filter(r => {
    if (!showGone && !r.p.listed) return false;
    if (onlyDrops && !(r.s.delta < 0)) return false;
    if (!isNaN(pmin) && r.s.cur < pmin) return false;
    if (!isNaN(pmax) && r.s.cur > pmax) return false;
    const n = r.p.name.toLowerCase();
    return q.every(w => n.includes(w));
  });
  const sort = $('#sort').value;
  const cmp = {
    'price': (a, b) => a.s.cur - b.s.cur,
    '-price': (a, b) => b.s.cur - a.s.cur,
    'drop': (a, b) => a.s.pct - b.s.pct,
    'vsmin': (a, b) => (a.s.cur / a.s.min) - (b.s.cur / b.s.min) || a.s.cur - b.s.cur,
    'name': (a, b) => a.p.name.localeCompare(b.p.name, 'ro'),
  }[sort];
  rows.sort(cmp);

  const drops = listed.filter(r => r.s.delta < 0).length, ups = listed.filter(r => r.s.delta > 0).length;
  const cheapest = listed.length ? Math.min(...listed.map(r => r.s.cur)) : 0;
  $('#summary').innerHTML =
    `${rows.length} afișate din ${listed.length} în listă · cel mai ieftin: <b>${esc(lei(cheapest))}</b> · ` +
    `<span class="down">${drops} scăderi</span> · <span class="up">${ups} scumpiri</span> · ` +
    `actualizat ${esc(doc.updated || '?')} · <a href="${esc(safeUrl(doc.url))}" target="_blank" rel="noopener">deschide pe eMAG</a>`;

  const tb = $('#products tbody');
  tb.innerHTML = rows.map(({ pnk, p, s }) => {
    const change = s.prev == null
      ? `<span class="sub">urmărit din ${dfmt(p.first_seen)}</span>`
      : `<span class="${s.delta < 0 ? 'down' : 'up'}">${s.delta < 0 ? '▼' : '▲'} ${esc(lei(Math.abs(s.delta)))} (${s.pct.toFixed(1)}%)</span>` +
        `<span class="sub">din ${dfmt(s.since)}</span>`;
    let html = `<tr class="row${p.listed ? '' : ' gone'}" data-pnk="${esc(pnk)}">
      <td><img loading="lazy" alt="" src="${esc(safeUrl(p.img))}"></td>
      <td><a class="name" href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a>
        ${s.atMin ? '<span class="badge">minim istoric</span>' : ''}${p.listed ? '' : `<span class="badge off">dispărut din ${dfmt(p.last_seen)}</span>`}
        <div>${chips(p.attrs)}</div></td>
      <td class="num"><span class="price">${esc(lei(s.cur))}</span></td>
      <td class="num">${change}</td>
      <td class="num">${esc(lei(s.min))}<span class="sub">${dfmt(s.minDate)}</span></td>
      <td class="num">${esc(lei(s.max))}<span class="sub">${dfmt(s.maxDate)}</span></td>
      <td>${chart(p, 140, 36, false)}</td></tr>`;
    if (state.open.has(pnk)) html += detailRow(p);
    return html;
  }).join('') || '<tr><td colspan="7">Niciun produs nu se potrivește cu filtrele.</td></tr>';
}

function detailRow(p) {
  const pts = [...p.history].reverse().map((pt, i, arr) => {
    const older = arr[i + 1];
    const d = older ? pt[1] - older[1] : 0;
    return `<tr><td>${dfmt(pt[0])}</td><td class="num">${esc(lei(pt[1]))}</td>` +
      `<td class="num ${d < 0 ? 'down' : d > 0 ? 'up' : ''}">${older ? (d > 0 ? '+' : '') + esc(lei(d)) : ''}</td></tr>`;
  }).join('');
  return `<tr class="detail"><td colspan="7"><div class="detail-grid">${chart(p, 900, 240, true)}
    <table><thead><tr><th>Data</th><th class="num">Preț</th><th class="num">Diferență</th></tr></thead><tbody>${pts}</tbody></table>
    </div></td></tr>`;
}

/* ----------------------------------------------------------------- build PC */

const SLOTS = [
  ['cpu', 'Procesor'], ['motherboard', 'Placă de bază'], ['ram', 'Memorie RAM'], ['gpu', 'Placă video'],
  ['storage', 'Stocare'], ['psu', 'Sursă'], ['case', 'Carcasă'], ['cooler', 'Cooler'],
];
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

const build = {};          // slot -> pnk
const parts = {};          // slot -> { pnk -> product }
let openSlot = null;

async function loadParts() {
  for (const s of state.index.searches) {
    if (!s.category) continue;
    const doc = await getDoc(s.id);
    const bucket = parts[s.category] ||= {};
    for (const [pnk, p] of Object.entries(doc.products)) {
      if (p.listed || !bucket[pnk]) bucket[pnk] = p;
    }
  }
}

const cur = p => p.history[p.history.length - 1][1];
const picked = (b = build) => Object.fromEntries(SLOTS.map(([k]) => [k, b[k] && parts[k]?.[b[k]]]).filter(([, v]) => v));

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
    const cs = A('cooler').sockets, a = A('cpu').socket;
    if (!cs || !a) add('info', ['cooler', 'cpu'], 'Nu am putut verifica dacă cooler-ul suportă socket-ul procesorului.');
    else if (!cs.includes(a)) add('error', ['cooler', 'cpu'], `Cooler-ul nu listează socket-ul ${a} (suportă: ${cs.join(', ')}).`);
    else add('ok', ['cooler', 'cpu'], `Cooler-ul suportă ${a}.`);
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
    else if (pw.known && w < pw.load) add('error', ['psu', 'gpu'], `Sursa de ${w} W e sub consumul estimat (~${pw.load} W).`);
    else if (pw.known && w < pw.rec) add('warn', ['psu', 'gpu'], `Sursa de ${w} W e sub recomandarea de ${pw.rec} W pentru acest build.`);
    else if (pw.known) add('ok', ['psu'], `Sursa de ${w} W acoperă recomandarea de ${pw.rec} W.`);
    if (x.case && A('case').has_psu) add('warn', ['psu', 'case'], 'Carcasa pare să vină deja cu sursă inclusă.');
  }
  if (x.cpu && !x.gpu && A('cpu').igpu === false) add('warn', ['cpu', 'gpu'], 'Procesorul nu are grafică integrată – ai nevoie de o placă video.');
  if (x.cpu && !x.cooler && A('cpu').socket) add('info', ['cooler'], 'Nu ai ales cooler – verifică dacă procesorul vine cu unul în cutie.');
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
  const load = gpuW + cpuW + 80;
  const rec = Math.max(x.gpu?.attrs?.psu_rec || 0, g ? g[1] : 0, Math.ceil(load * 1.35 / 50) * 50);
  return { known: true, load, rec, cpuGuess: x.cpu && !cpuTdp };
}

function renderBuild() {
  const x = picked();
  const onlyCompat = $('#only-compat').checked;
  $('#slots').innerHTML = SLOTS.map(([k, label]) => {
    const p = x[k];
    const n = Object.keys(parts[k] || {}).length;
    let html = `<div class="slot" data-slot="${k}"><div class="slot-head"><span class="cat">${label}</span><div class="picked">` +
      (p ? `<img alt="" src="${esc(safeUrl(p.img))}"><div><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener">${esc(p.name)}</a><div>${chips(p.attrs)}</div></div>`
         : `<span class="empty">${n ? 'nimic ales' : 'nicio căutare urmărită pentru categoria asta'}</span>`) +
      `</div>${p ? `<span class="p">${esc(lei(cur(p)))}</span>` : ''}` +
      `<button data-act="pick" ${n ? '' : 'disabled'}>${openSlot === k ? 'Închide' : p ? 'Schimbă' : 'Alege'}</button>` +
      (p ? '<button data-act="remove" title="Scoate">✕</button>' : '') + '</div>';
    if (openSlot === k) html += '<div class="picker"><input type="search" placeholder="caută după nume…"><ul></ul></div>';
    return html + '</div>';
  }).join('');
  if (openSlot) fillPicker(onlyCompat);

  const total = Object.values(x).reduce((s, p) => s + cur(p), 0);
  $('#total').textContent = lei(total);
  const pw = power(x);
  $('#power').textContent = pw.known
    ? `Consum estimat ~${pw.load} W · sursă recomandată ≥ ${pw.rec} W${pw.cpuGuess ? ' (TDP procesor necunoscut, presupus 95 W)' : ''}`
    : '';
  const issues = check(build);
  const order = { error: 0, warn: 1, info: 2, ok: 3 };
  issues.sort((a, b) => order[a.level] - order[b.level]);
  $('#issues').innerHTML = issues.map(i => `<li class="${i.level}">${esc(i.text)}</li>`).join('') ||
    '<li class="info">Alege cel puțin două componente ca să verific compatibilitatea.</li>';
  const hash = SLOTS.filter(([k]) => build[k]).map(([k]) => `${k}:${build[k]}`).join(',');
  history.replaceState(null, '', hash ? '#build=' + hash : location.pathname + location.search);
  try { localStorage.setItem('emag-build', hash); } catch { /* fără stocare */ }
}

function fillPicker(onlyCompat) {
  const slotEl = $(`.slot[data-slot="${openSlot}"]`);
  const input = $('input', slotEl), ul = $('ul', slotEl);
  const draw = () => {
    const q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = Object.entries(parts[openSlot]).filter(([, p]) => p.listed)
      .filter(([, p]) => q.every(w => p.name.toLowerCase().includes(w)))
      .map(([pnk, p]) => ({
        pnk, p,
        bad: check({ ...build, [openSlot]: pnk }).some(i => i.level === 'error' && i.slots.includes(openSlot)),
      }));
    if (onlyCompat) list = list.filter(r => !r.bad);
    list.sort((a, b) => cur(a.p) - cur(b.p));
    const shown = list.slice(0, 150);
    ul.innerHTML = shown.map(r =>
      `<li data-pnk="${esc(r.pnk)}" class="${r.bad ? 'bad' : ''}"><span class="n">${esc(r.p.name)} ${chips(r.p.attrs)}</span>` +
      `<span class="pp">${esc(lei(cur(r.p)))}</span></li>`).join('') +
      (list.length > shown.length ? `<li class="bad">… încă ${list.length - shown.length}; restrânge căutarea</li>` : '') ||
      '<li class="bad">Nimic compatibil / potrivit.</li>';
  };
  input.addEventListener('input', draw);
  draw();
  input.focus();
}

function restoreBuild() {
  let raw = (location.hash.match(/#build=(.*)/) || [])[1];
  if (raw == null) { try { raw = localStorage.getItem('emag-build') || ''; } catch { raw = ''; } }
  for (const pair of decodeURIComponent(raw).split(',')) {
    const [k, pnk] = pair.split(':');
    if (parts[k]?.[pnk]) build[k] = pnk;
  }
}

/* --------------------------------------------------------------------- init */

async function init() {
  if (location.protocol === 'file:') throw new Error('Pagina nu poate citi datele dacă e deschisă direct din fișier. Pornește-o cu dublu-click pe start.cmd (se deschide la http://localhost:8765).');
  const r = await fetch('data/index.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('Nu există încă date. Rulează: python tracker/scrape.py');
  state.index = await r.json();
  $('#generated').textContent = 'Ultima citire: ' + state.index.generated;
  $('#search-select').innerHTML = state.index.searches
    .map(s => `<option value="${esc(s.id)}">${esc(s.name)} (${s.count})</option>`).join('');

  for (const id of ['search-select', 'sort', 'only-drops', 'show-gone']) $('#' + id).addEventListener('change', renderPrices);
  for (const id of ['q', 'pmin', 'pmax']) $('#' + id).addEventListener('input', renderPrices);
  $('#products tbody').addEventListener('click', e => {
    if (e.target.closest('a')) return;
    const row = e.target.closest('tr.row');
    if (!row) return;
    const pnk = row.dataset.pnk;
    state.open.has(pnk) ? state.open.delete(pnk) : state.open.add(pnk);
    renderPrices();
  });

  let partsReady = null;
  const showTab = async name => {
    document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $('#prices').hidden = name !== 'prices';
    $('#build').hidden = name !== 'build';
    if (name === 'build') {
      partsReady ||= loadParts().then(restoreBuild);
      await partsReady;
      renderBuild();
    }
  };
  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

  $('#slots').addEventListener('click', e => {
    const slot = e.target.closest('.slot')?.dataset.slot;
    if (!slot) return;
    const act = e.target.closest('button')?.dataset.act;
    const li = e.target.closest('.picker li[data-pnk]');
    if (act === 'pick') openSlot = openSlot === slot ? null : slot;
    else if (act === 'remove') delete build[slot];
    else if (li) { build[slot] = li.dataset.pnk; openSlot = null; }
    else return;
    renderBuild();
  });
  $('#only-compat').addEventListener('change', renderBuild);
  $('#clear').addEventListener('click', () => { for (const k of Object.keys(build)) delete build[k]; openSlot = null; renderBuild(); });
  $('#share').addEventListener('click', async e => {
    try { await navigator.clipboard.writeText(location.href); e.target.textContent = 'Link copiat'; }
    catch { e.target.textContent = 'Copiază din bara de adrese'; }
    setTimeout(() => { e.target.textContent = 'Copiază link build'; }, 2000);
  });

  await renderPrices();
  if (location.hash.startsWith('#build=')) showTab('build');
}

init().catch(err => {
  $('main').innerHTML = `<p class="summary">${esc(err.message)}</p>`;
});
