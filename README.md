# eMAG Tracker

Ține minte prețurile produselor vândute de eMAG, pentru căutările tale (orice link de listare cu filtre), și
îți arată istoricul lor. Are și un configurator de PC care verifică dacă piesele alese merg împreună.

## Ce face

- **Build PC** – lista de piese (procesor, cooler, placă de bază, RAM, stocare, placă video, carcasă, sursă)
  plus opționale: ventilatoare, monitor, mouse, tastatură. La stocare, ventilatoare și monitor poți pune
  mai multe produse și mai multe bucăți din același produs.
  Apeși pe „Alege…" la o piesă și ajungi pe o pagină cu filtre (marcă, socket, model, capacitate, preț…);
  alegi una cu „Adaugă" și te întorci la listă. Implicit vezi doar piesele compatibile cu ce ai ales deja.
  Pagina arată totalul, consumul estimat și verificările: socket procesor ↔ placă de bază, DDR4/DDR5,
  socket cooler, format placă de bază ↔ carcasă, puterea sursei. Build-ul se poate trimite ca link.
  **Orice produs eMAG, din link:** lângă „Alege…” fiecare categorie are și „din link eMAG”. Lipești linkul
  produsului (de exemplu o tastatură care nu e urmărită), scrii prețul și, dacă vrei, schimbi numele propus din link.
  Pagina nu poate citi emag.ro (un browser nu lasă o pagină să citească alt site, iar eMAG refuză citirile
  automate), deci prețul e cel scris de tine. Piesa apare cu eticheta „adăugat din link – preț neactualizat
  (din ziua …)”: **preț neactualizat** înseamnă că prețul rămâne cel introdus de mână până îl schimbi tu
  („schimbă prețul”, care pune ziua de azi). Intră în total, dar nu are istoric, minim / maxim sau grafic, nu
  intră în verificările de compatibilitate și nici în consumul estimat (un procesor din link e socotit de
  95 W, ca un loc de procesor gol, iar textele despre sursă o spun). La „față de ziua alegerii” e socotită
  neschimbată. Dacă linkul e al unui produs urmărit care poate fi ales, e adăugat ca piesă obișnuită, cu
  prețul din date. Piesele din link se păstrează în linkul de build și la export / import.
- **Prețuri** – toate produsele urmărite, pe categorii, cu aceleași filtre: preț curent, ultima schimbare,
  minim și maxim istoric, grafic de evoluție (click pe rând).
- **Doar eMAG** – listele, exemplele și recomandările arată doar produse pe care le vinde eMAG, la prețul
  eMAG (vezi „Ce produse urmărește”). Filtrul „Vândut de” și bifa „doar oferte eMAG” nu mai apar; revin
  singure dacă datele sunt citite din nou cu `"emag_only": false`.
- **Exemple** – build-uri generate automat doar din produse vândute de eMAG, la prețurile curente (AMD + AMD și Intel + nVidia la 5.000,
  10.000 și 15.000 lei), care se pot pune în build cu un click. Bugetele, scorurile și mărcile acceptate
  sunt în tabelele din secțiunea „build-uri exemplu” din `app.js`.
- **Recomandări** – modele recomandate în ghiduri publice (Tom's Hardware, PC Gamer, Hardware Busters etc.),
  pe categorii, cu cel mai mic preț eMAG din datele citite. Lista e în `recommendations.json`
  (model, expresii de căutat în nume, motiv, surse) și se editează de mână.
- **Favorite** – apeși ★ pe orice produs și îl găsești în pagina Favorite; „doar favorite" merge și ca filtru.
  Favoritele, build-ul și filtrele se țin minte în browserul în care le-ai setat.
  Butoanele „Exportă datele” / „Importă” din josul paginii le mută între browsere sau dispozitive.

Verificările sunt deduse din titlul și specificațiile de pe eMAG, deci sunt orientative.

## Ce produse urmărește

Doar produsele pe care le vinde eMAG (`"emag_only": true` în [config.json](config.json)): cumpărăturile se
fac pe firmă și doar de la eMAG, deci ofertele altor vânzători nu ajută. `config.json` are câte o intrare
pentru fiecare categorie (plăci video, procesoare, plăci de bază, memorii, SSD-uri, hard disk-uri, surse,
carcase, coolere, ventilatoare, monitoare, mouse-uri, tastaturi). Din fiecare se citește doar listarea
filtrată „Livrat de eMAG”, până la capătul ei (`max_pages_emag` e doar o limită de siguranță). Câteva produse
din ea sunt vândute de alt vânzător și doar livrate de eMAG: la ele prețul eMAG se ia de pe pagina produsului,
iar cele fără ofertă eMAG nu apar în liste.

- **Dispărut** înseamnă acum „nu mai apare ca vândut de eMAG” (de obicei nu mai e în stoc): produsul iese din
  liste în ziua în care nu mai apare în listarea eMAG. În build și la favorite rămâne, marcat „nu mai apare ca
  vândut de eMAG din … – preț vechi”; în Prețuri îl vezi cu bifa „și cele care nu mai apar ca vândute de eMAG”.
- eMAG repetă uneori produse între paginile aceleiași listări, iar altele lipsesc atunci din citire. Scraperul
  compară câte produse diferite a citit cu totalul pe care îl declară pagina („992 de produse”). Dacă a citit mai
  puține și a văzut produse repetate (sau, fără repetări, îi lipsesc mai mult de 2 produse și mai mult de 0,5% din
  total), în ziua aceea niciun produs nu e scos din liste doar pentru că lipsește din citire: iese la prima citire
  întreagă în care nu apare sau, dacă citirile rămân scurte, abia după 3 zile la rând în care nu apare.
- Un produs care a avut preț eMAG se păstrează, cu istoricul lui, 120 de zile după ce a dispărut
  (`prune_days_emag`); dacă revine în stoc, istoricul continuă.
- Produsele altor vânzători (fără preț eMAG vreodată) nu apar în liste. Dacă erau deja în build sau la favorite,
  rămân acolo 14 zile (`prune_days`), marcate „nu e vândut de eMAG – nu mai e urmărit”, apoi sunt șterse din
  date. O piesă ștearsă care era în build e scoasă din build, iar pagina Build spune asta o dată.
- În listarea „Livrat de eMAG” intră și produse vândute de alți vânzători din depozitul eMAG (multe la mouse-uri
  și tastaturi). Pentru ele se verifică pagina produsului, cel mult 60 pe categorie la o rulare, deci ofertele
  eMAG ascunse sub alt vânzător apar în liste treptat, în câteva zile.
- La mouse-uri, tastaturi și monitoare verificarea aceasta e oprită (`"emag_offer_checks": false` pe căutare, în
  `config.json`): nu se deschide nicio pagină de produs, iar în liste apar doar produsele al căror card e vândut
  chiar de eMAG. Un produs la care eMAG e doar ofertă secundară nu apare; îl poți pune în build cu „din link eMAG”.
  Ca să repornești verificarea, șterge cheia sau pune `true`.

Poți adăuga orice alt link de listare de pe emag.ro; filtrul eMAG e adăugat automat la citire:

```json
{ "id": "casti", "name": "Căști", "url": "https://www.emag.ro/<categorie>/stoc/c" }
```

`category` (`cpu`, `motherboard`, `ram`, `gpu`, `storage`, `psu`, `case`, `cooler`, `fan`, `monitor`,
`mouse`, `keyboard`) pune produsele și în
configurator. Fără `category`, intrarea apare doar la prețuri.

## Rulare

Ai nevoie doar de Python 3.10+ (fără pachete suplimentare).

```powershell
python tracker/scrape.py
```

```powershell
python -m http.server 8765
```

Apoi deschide http://localhost:8765.

Mai simplu, pe Windows: dublu-click pe `start.cmd`. Deschis direct din fișier (`index.html`), browserul nu lasă pagina să citească datele.

Istoricul se construiește din momentul primei rulări – eMAG nu publică prețurile din trecut.

## Actualizare automată

eMAG refuză cererile venite de pe serverele GitHub Actions (HTTP 511), deci prețurile se citesc de pe
un PC obișnuit. [scripts/update.ps1](scripts/update.ps1) citește prețurile, salvează schimbările în
`data/` și le urcă pe GitHub:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\update.ps1
```

Pe acest PC îl pornește zilnic o sarcină din Task Scheduler (vezi „Actualizare prețuri”), deci istoricul
se construiește singur.
Workflow-ul din [.github/workflows/update.yml](.github/workflows/update.yml) a rămas doar cu pornire manuală.

Scraperul face o cerere la ~2 secunde și se oprește dacă eMAG răspunde cu blocare; nu încearcă să o ocolească.

## Altex

Altex refuză citirea automată (HTTP 403), așa că nu îi citim prețurile. Lângă fiecare produs există doar un link „Caută pe Altex ↗”, care deschide căutarea lor cu numele modelului.

## Actualizare prețuri

Dublu-click pe `actualizeaza.cmd` (rulează `scripts/update.ps1`): citește prețurile de pe eMAG și urcă istoricul pe GitHub. La sfârșit fereastra spune în cuvinte ce s-a întâmplat (REUSIT, PARTIAL, BLOCAT DE eMAG, NEPORNIT, EROARE GIT, EROARE) și codul întors.

Actualizare zilnică: sarcina Windows „eMAG Tracker - actualizare zilnica” pornește `scripts/daily.ps1` la 15 minute după logare sau deblocare. O actualizare reușită (sau parțială) pe zi e de ajuns. Dacă o încercare eșuează sau e întreruptă, scriptul reîncearcă la următoarea pornire (cel mult 3 încercări pe zi); dacă prețurile au fost citite, dar nu au ajuns pe GitHub, următoarele încercări doar le urcă, fără să mai citească eMAG. După o blocare de la eMAG nu mai încearcă în ziua aceea. Fiecare încercare e scrisă în `logs\update.log` (se păstrează ultimele rulări), iar starea zilei în `logs\last-run.txt`.

Build-ul ține minte prețul din ziua în care ai ales fiecare piesă și arată diferența față de acum, plus minimul și maximul istoric. Exemplele preferă modelele din `recommendations.json` când sunt vândute de eMAG și încap în buget. `recommendations.json` se editează manual.
