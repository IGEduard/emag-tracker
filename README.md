# eMAG Tracker

Ține minte prețurile de pe eMAG pentru căutările tale (orice link de listare cu filtre) și îți arată
istoricul lor. Are și un configurator de PC care verifică dacă piesele alese merg împreună.

## Ce face

- **Build PC** – lista de piese (procesor, cooler, placă de bază, RAM, stocare, placă video, carcasă, sursă)
  plus opționale: ventilatoare, monitor, mouse, tastatură. La stocare, ventilatoare și monitor poți pune
  mai multe produse și mai multe bucăți din același produs.
  Apeși pe „Alege…" la o piesă și ajungi pe o pagină cu filtre (marcă, socket, model, capacitate, preț…);
  alegi una cu „Adaugă" și te întorci la listă. Implicit vezi doar piesele compatibile cu ce ai ales deja.
  Pagina arată totalul, consumul estimat și verificările: socket procesor ↔ placă de bază, DDR4/DDR5,
  socket cooler, format placă de bază ↔ carcasă, puterea sursei. Build-ul se poate trimite ca link.
- **Prețuri** – toate produsele urmărite, pe categorii, cu aceleași filtre: preț curent, ultima schimbare,
  minim și maxim istoric, grafic de evoluție (click pe rând).
- **Vândut de** – fiecare produs arată cine vinde oferta afișată, iar filtrul „Vândut de” (eMAG primul)
  e disponibil în toate listele.
- **Preț eMAG** – pe lângă cea mai ieftină ofertă, se ține separat și prețul ofertei eMAG (cu istoricul
  ei). Comutatorul „doar oferte eMAG” folosește peste tot prețul eMAG și ascunde produsele fără ofertă eMAG.
- **Exemple** – build-uri generate automat doar din produse vândute de eMAG, la prețurile curente (AMD + AMD și Intel + nVidia la 5.000,
  10.000 și 15.000 lei), care se pot pune în build cu un click. Bugetele, scorurile și mărcile acceptate
  sunt în tabelele din secțiunea „build-uri exemplu” din `app.js`.
- **Recomandări** – modele recomandate în ghiduri publice (Tom's Hardware, PC Gamer, Hardware Busters etc.),
  pe categorii, cu cea mai ieftină ofertă și oferta eMAG din datele citite. Lista e în `recommendations.json`
  (model, expresii de căutat în nume, motiv, surse) și se editează de mână.
- **Favorite** – apeși ★ pe orice produs și îl găsești în pagina Favorite; „doar favorite" merge și ca filtru.
  Favoritele, build-ul și filtrele se țin minte în browserul în care le-ai setat.
  Butoanele „Exportă datele” / „Importă” din josul paginii le mută între browsere sau dispozitive.

Verificările sunt deduse din titlul și specificațiile de pe eMAG, deci sunt orientative.

## Ce produse urmărește

[config.json](config.json) are câte o intrare pentru fiecare categorie: toate plăcile video în stoc și
primele 4–6 pagini (cele mai populare) din celelalte: procesoare, plăci de bază, memorii, SSD-uri,
hard disk-uri, surse, carcase, coolere, ventilatoare, monitoare, mouse-uri, tastaturi. Poți mări
`max_pages` sau adăuga orice alt link de listare de pe emag.ro:

```json
{ "id": "casti", "name": "Căști", "url": "https://www.emag.ro/<categorie>/stoc/c", "max_pages": 5 }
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

Pus în Task Scheduler o dată sau de două ori pe zi, istoricul se construiește singur.
Workflow-ul din [.github/workflows/update.yml](.github/workflows/update.yml) a rămas doar cu pornire manuală.

Scraperul face o cerere la ~2 secunde și se oprește dacă eMAG răspunde cu blocare; nu încearcă să o ocolească.

## Altex

Altex refuză citirea automată (HTTP 403), așa că nu îi citim prețurile. Lângă fiecare produs există doar un link „Caută pe Altex ↗”, care deschide căutarea lor cu numele modelului.

## Actualizare prețuri

Dublu-click pe `actualizeaza.cmd` (rulează `scripts/update.ps1`): citește prețurile de pe eMAG și urcă istoricul pe GitHub.

Actualizare zilnică: sarcina Windows „eMAG Tracker - actualizare zilnica” pornește `scripts/daily.ps1` la 15 minute după logare sau deblocare; scriptul rulează cel mult o dată pe zi și scrie în `logs/update.log`.

Build-ul ține minte prețul din ziua în care ai ales fiecare piesă și arată diferența față de acum, plus minimul și maximul istoric. Exemplele preferă modelele din `recommendations.json` când sunt vândute de eMAG și încap în buget. `recommendations.json` se editează manual.
