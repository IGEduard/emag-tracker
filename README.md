# eMAG Tracker

Ține minte prețurile de pe eMAG pentru căutările tale (orice link de listare cu filtre) și îți arată
istoricul lor. Are și un configurator de PC care verifică dacă piesele alese merg împreună.

## Ce face

- **Prețuri** – pentru fiecare căutare urmărită: preț curent, ultima schimbare, minim și maxim istoric,
  grafic de evoluție, filtre după nume și interval de preț, sortare după cea mai mare scădere.
- **Build PC** – alegi procesor, placă de bază, RAM, placă video, stocare, sursă, carcasă, cooler din
  produsele urmărite și vezi totalul plus verificările:
  socket procesor ↔ placă de bază, DDR4/DDR5, socket cooler, format placă de bază ↔ carcasă,
  puterea sursei față de consumul estimat. Build-ul se poate trimite ca link.

Verificările sunt deduse din titlul și specificațiile de pe eMAG, deci sunt orientative.

## Adaugă o căutare

Pune filtrele dorite pe emag.ro, copiază linkul și adaugă-l în [config.json](config.json):

```json
{
  "id": "gpu-nvidia-16gb",
  "name": "Plăci video nVidia 16 GB (în stoc)",
  "category": "gpu",
  "url": "https://www.emag.ro/search/placi_video/stoc/filter/.../c",
  "max_pages": 10
}
```

`category` e opțional și spune în ce loc din configurator apar produsele:
`cpu`, `motherboard`, `ram`, `gpu`, `storage`, `psu`, `case`, `cooler`.
Fără `category`, căutarea apare doar la prețuri (merge pentru orice produs de pe eMAG, nu doar PC).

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
