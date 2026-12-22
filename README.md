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

Istoricul se construiește din momentul primei rulări – eMAG nu publică prețurile din trecut.

## Actualizare automată

- [.github/workflows/update.yml](.github/workflows/update.yml) rulează de două ori pe zi pe GitHub Actions
  și salvează prețurile noi în `data/`.
- Dacă eMAG refuză cererile venite de pe serverele GitHub, rulează
  [scripts/update.ps1](scripts/update.ps1) de pe PC-ul tău (manual sau din Task Scheduler) – face același
  lucru și urcă rezultatul pe GitHub.

Scraperul face o cerere la ~2 secunde și se oprește dacă eMAG răspunde cu blocare; nu încearcă să o ocolească.
