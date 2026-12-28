"""Tracker de preturi eMAG.

Citeste cautarile din config.json, descarca paginile de listare, tine istoricul
preturilor in data/<id>.json si extrage atributele de compatibilitate
(socket, DDR, format, putere...) din titlu + specificatiile produsului.

Cu "emag_only": true in config.json se citeste doar listarea filtrata "Livrat de eMAG", pana la capatul ei:
un produs care nu mai apare in ea nu mai e in stoc la eMAG. Produsele disparute se sterg din fisier abia dupa
prune_days zile (prune_days_emag daca au avut vreodata pret eMAG).
eMAG repeta uneori produse intre paginile unei listari, iar altele lipsesc atunci din citire: numarul de produse
diferite citite se compara cu totalul pe care il declara pagina (listing_total); o citire prea scurta e socotita
incompleta si nu scoate niciun produs din listare (vezi scrape_search).
Cu "emag_offer_checks": false pe o cautare nu se mai deschid paginile de produs ale cardurilor vandute de altii
(vezi offer_checks).

Foloseste doar biblioteca standard. Rulare:  python tracker/scrape.py
Cod de iesire: 0 = toate cautarile citite si salvate; 1 = cel putin una a esuat (restul sunt salvate);
2 = eMAG a blocat cererile (nu mai incercam azi).
"""
from __future__ import annotations

import argparse
import copy
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
MISS_LIMIT = 3          # dupa cate rulari la rand in care nu l-am vazut (listare taiata) socotim un produs disparut
TOTAL_SLACK_MIN = 2     # cu cate produse poate ramane citirea sub totalul declarat de site fara sa fie socotita incompleta
TOTAL_SLACK_DIV = 200   # ... sau cu 1 / 200 din total (0,5%, rotunjit in jos), daca e mai mult; vezi scrape_search
                        # (toleranta e doar pentru citirile fara niciun card repetat: cu repetari, orice lipsa conteaza)
OFFER_STALE_DAYS = 7    # fara verificari (emag_offer_checks false), doua treceri: cat mai e crezuta o oferta eMAG secundara
SPEC_RETRY_DAYS = 7     # dupa cate zile reincercam o pagina care n-a avut tabel de specificatii
SPEC_EMPTY = "_empty"   # cheie rezervata in data/specs/<id>.json: {pnk: ziua ultimei incercari fara rezultat}

try:                    # fusul orar real; pe Windows zoneinfo are nevoie de pachetul tzdata, care nu e in biblioteca standard
    from zoneinfo import ZoneInfo
    RO_ZONE = ZoneInfo("Europe/Bucharest")
except Exception:
    RO_ZONE = None


def _last_sunday(year: int, month: int) -> datetime:
    """Ultima duminica din martie / octombrie, ora 01:00 UTC (momentul schimbarii orei in UE)."""
    d = datetime(year, month, 31, 1, tzinfo=timezone.utc)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def ro_time(utc: datetime, zone=None) -> datetime:
    """Ora Romaniei pentru un moment UTC. Fara baza de fusuri orare: regula UE (UTC+3 vara, UTC+2 iarna)."""
    if zone is not None:
        return utc.astimezone(zone)
    summer = _last_sunday(utc.year, 3) <= utc < _last_sunday(utc.year, 10)
    return utc.astimezone(timezone(timedelta(hours=3 if summer else 2)))


def ro_now() -> datetime:
    return ro_time(datetime.now(timezone.utc), RO_ZONE)


class Blocked(Exception):
    """eMAG a refuzat cererea (403 / captcha). Nu incercam sa ocolim."""


# --------------------------------------------------------------------------- HTTP

def fetch(url: str) -> str:
    req = urllib.request.Request(
        url, headers={"User-Agent": UA, "Accept-Language": "ro-RO,ro;q=0.9"}
    )
    try:
        with urllib.request.urlopen(req, timeout=40) as resp:
            if "captcha" in resp.geturl().lower():
                raise Blocked(f"redirectionat spre verificare la {url}")
            return resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 511):
            raise Blocked(f"HTTP {e.code} la {url}") from e
        raise


# cuvantul "captcha" apare si in paginile normale, doar in aceste chei de configurare
# ("datadome" apare in orice pagina, in lista de cookie-uri, deci nu e un semn)
CAPTCHA_OK = re.compile(r"google_recaptcha_keys|recaptcha_key|captcha_enabled|invisible_recaptcha")
CHALLENGE = re.compile(
    r"captcha|perimeterx|cf-chl|challenge-platform|cf-turnstile|just a moment|attention required"
    r"|are you a (?:human|robot)|nu e.ti (?:un )?robot|verificare de securitate|access denied|acces(?:ul)? (?:interzis|restric)"
    r"|too many requests|unusual traffic|trafic neobi.nuit|request blocked"
)


def looks_blocked(page: str) -> bool:
    """Pagina arata a verificare anti-robot: corp foarte mic sau cuvinte de tip captcha / verificare."""
    if len(page) < 20000:
        return True
    return bool(CHALLENGE.search(CAPTCHA_OK.sub("", page.lower())))


def is_product_page(page: str) -> bool:
    return "viewproduct" in page or "productPageView" in page or 'property="og:type" content="product"' in page


# ------------------------------------------------------------------------ listare

def page_url(url: str, page: int) -> str:
    parts = urlsplit(url)
    path = re.sub(r"/p\d+/c$", "/c", parts.path.rstrip("/"))
    if not path.endswith("/c"):
        path += "/c"
    if page > 1:
        path = path[:-2] + f"/p{page}/c"
    return urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def emag_url(url: str) -> str | None:
    """Aceeasi listare, filtrata la produsele care au si oferta eMAG ("Livrat de eMAG")."""
    parts = urlsplit(url)
    path = re.sub(r"/p\d+/c$", "/c", parts.path.rstrip("/"))
    if "/vendor/" in path or "/seller/" in path or not path.endswith("/c"):
        return None
    segs = path.split("/")[:-1]                     # fara "c"
    tail = []
    if segs and segs[-1].startswith("sort-"):
        tail.insert(0, segs.pop())
    if "search" in segs and "filter" in segs and len(segs) > 1:
        tail.insert(0, segs.pop())                  # la cautari, categoria sta dupa filtre
    path = "/".join(segs + ["vendor", "emag"] + tail + ["c"])
    return urlunsplit((parts.scheme, parts.netloc, path, "", ""))


def parse_emag_offer(page: str) -> float | None:
    """Pretul ofertei eMAG de pe pagina unui produs al carui pret afisat e al altui vanzator."""
    marker = '"secondary_offers":'
    i = page.find(marker)
    if i < 0:
        return None
    try:
        offers, _ = json.JSONDecoder().raw_decode(page, i + len(marker) + (page[i + len(marker)] == " "))
    except (json.JSONDecodeError, IndexError):
        return None
    prices = [float(o["price"]) for o in offers if isinstance(o, dict) and o.get("vendor") == "eMAG" and o.get("price")]
    return min(prices) if prices else None


def parse_price(text: str) -> float | None:
    # "3.400<sup>,00</sup> Lei" -> 3400.00
    t = html.unescape(re.sub(r"<[^>]+>", "", text))
    m = re.search(r"(\d[\d.]*)(?:,(\d{2}))?", t)
    if not m:
        return None
    return float(m.group(1).replace(".", "") + "." + (m.group(2) or "00"))


def parse_sellers(page: str) -> dict[int, str]:
    """Vanzatorul fiecarui produs, din lista JSON inclusa in pagina (id produs -> nume)."""
    marker = "EM.listingGlobals.items = "
    i = page.find(marker)
    if i < 0:
        return {}
    try:
        items, _ = json.JSONDecoder().raw_decode(page, i + len(marker))
    except json.JSONDecodeError:
        return {}
    out = {}
    for it in items if isinstance(items, list) else []:
        try:
            out[int(it["id"])] = clean(it["offer"]["vendor"]["name"]["default"])
        except (KeyError, TypeError, ValueError):
            continue
    return out


def parse_listing(page: str) -> list[dict]:
    out = []
    sellers = parse_sellers(page)
    for chunk in page.split('<div class="card-item ')[1:]:
        m = re.search(r'data-product="([^"]+)"', chunk)
        if not m:
            continue
        try:
            dp = json.loads(html.unescape(m.group(1)))
        except json.JSONDecodeError:
            continue
        pnk = dp.get("pnk")
        if not pnk:
            continue
        price = None
        pm = re.search(r'<p class="product-new-price[^>]*>(.*?)</p>', chunk, re.S)
        if pm:
            price = parse_price(pm.group(1))
        if price is None and dp.get("price") is not None:
            price = float(dp["price"])
        if price is None:
            continue
        um = re.search(r'data-url="([^"]+)"', chunk)
        im = re.search(r'<img[^>]+src="(https://[^"]+)"', chunk)
        img = html.unescape(im.group(1)) if im else ""
        img = re.sub(r"width=\d+&height=\d+", "width=200&height=200", img)
        out.append(
            {
                "pnk": pnk,
                "name": clean(dp.get("product_name", "")),
                "price": price,
                "url": html.unescape(um.group(1)) if um else "",
                "img": img,
                "seller": sellers.get(dp.get("productid")),
            }
        )
    return out


def clean(s: str) -> str:
    s = s.replace("\u2122", "").replace("\u00ae", "").replace("\ufffd", "")
    return re.sub(r"\s+", " ", s).strip()


# totalul declarat de o pagina de listare: "992 de produse", "716 produse" ("de" doar dupa 00 si 20..99)
TOTAL_TEXT = re.compile(r"\s*([0-9]{1,3}([. \u00a0\u202f])[0-9]{3}(?:\2[0-9]{3})*|[0-9]+)\s+(?:de\s+)?produse\s*", re.I)
TOTAL_SIDE = re.compile(r'<div\b[^<>]*\sclass="[^"]*(?<![\w-])sidebar-total-products-info(?![\w-])[^"]*"[^<>]*>([^<]*)<(/div>)?')
TOTAL_HEAD = re.compile(r'<h1\b[^<>]*\sclass="[^"]*(?<![\w-])title-phrasing(?![\w-])[^"]*"[^<>]*>[^<]*</h1>\s*'
                        r'<span\b[^<>]*\sclass="[^"]*(?<![\w-])title-phrasing-sm(?![\w-])[^"]*"[^<>]*>([^<]*)</span>')
RAW_TOKEN = re.compile(r"<!--|-->|<(/?)(script|template|textarea)\b", re.I)


def shown_markup(page: str) -> str:
    """Pagina fara ce nu e continut afisat: comentariile HTML si interiorul blocurilor <script>, <template> si
    <textarea> (acolo un marcaj scris ca atare e text, nu un element al paginii). Un bloc neinchis tine pana la
    sfarsitul paginii. In locul fiecarei bucati scoase ramane un spatiu."""
    out, last, close, depth = [], 0, None, 0
    for m in RAW_TOKEN.finditer(page):
        tok = m.group(0).lower()
        if close is None:
            if tok == "<!--" or (m.group(2) and not m.group(1)):
                out.append(page[last:m.start()])
                close, depth = "-->" if tok == "<!--" else "</" + tok[1:], 1
        elif tok == close:
            depth -= 1
            if not depth:
                close = None
                last = m.end() if tok == "-->" else page.find(">", m.end()) + 1 or len(page)
        elif tok == "<template" and close == "</template":
            depth += 1                  # <template> poate contine alt <template>
    if close is None:
        out.append(page[last:])
    return " ".join(out)


def listing_total(page: str) -> int | None:
    """Cate produse declara pagina ca are listarea, sau None cand nu declara ori textul nu poate fi citit sigur.

    Doar din cele doua locuri in care eMAG scrie totalul: caseta de filtre
    (<div class="... sidebar-total-products-info ...">992 de produse</div>) si, la categorii, langa titlu
    (<h1 class="title-phrasing ...">...</h1> <span class="title-phrasing title-phrasing-sm">992 de produse</span>).
    Niciun alt "N produse" din pagina nu conteaza ("Ultimele 3 produse", "(89 produse)" la categorii, descrierile
    de cookie-uri), nici un marcaj asemanator scris intr-un comentariu, <script>, <template> sau <textarea>
    (shown_markup) ori cu numele clasei in alt atribut decat class.
    Textul trebuie sa fie exact "N produse" / "N de produse", cu N de cel mult 7 cifre, fara zerouri in fata
    (se accepta si miile despartite, "1.191" / "1 191").
    None si cand caseta are alt text sau cand cele doua locuri (ori doua casete) spun numere diferite.
    """
    def number(text: str) -> int | None:
        t = TOTAL_TEXT.fullmatch(html.unescape(text))
        digits = re.sub(r"[^0-9]", "", t.group(1)) if t else ""
        return int(digits) if 0 < len(digits) <= 7 and (digits == "0" or digits[0] != "0") else None

    page = shown_markup(page)
    found = set()
    for m in TOTAL_SIDE.finditer(page):
        n = number(m.group(1)) if m.group(2) else None
        if n is None:
            return None                 # caseta totalului exista, dar nu spune "N produse": format schimbat
        found.add(n)
    for m in TOTAL_HEAD.finditer(page):
        n = number(m.group(1))
        if n is not None:               # la cautari (/search/) acelasi loc spune "89 de rezultate pentru:"
            found.add(n)
    return found.pop() if len(found) == 1 else None


def scrape_search(search: dict, delay: float, stop_if=None, on_page=None) -> tuple[list[dict], bool, str | None]:
    """Citeste listarea pagina cu pagina. Intoarce (produse, complet, scurt).

    complet = True doar cand am ajuns la ultima pagina reala (pagina nu mai anunta una urmatoare);
    False cand ne-am oprit la max_pages, la o pagina repetata sau la cererea lui stop_if(produse, pagina).

    eMAG repeta uneori produse intre paginile aceleiasi listari, iar altele lipsesc atunci din citire, desi
    listarea se termina normal. De aceea produsele diferite citite se compara cu totalul declarat de pagini
    (listing_total). Paginile pot declara numere diferite (listarea se schimba in timp ce e citita): conteaza cel
    mai mic, adica citirea e pusa la indoiala doar cand toate paginile spun ca listarea e mai mare decat ce am
    citit, iar o listare care a scazut intre timp nu e luata drept citire scurta. Cand lipsesc mai mult de
    max(TOTAL_SLACK_MIN, total // TOTAL_SLACK_DIV) produse (toleranta pentru carduri fara pret si pentru schimbari
    in timpul citirii), citirea nu e completa: complet = False, iar scurt = textul constatarii, pentru avertismentul
    apelantului. Toleranta e doar pentru citirile fara niciun card repetat: cand au fost carduri repetate (mai multe
    carduri citite decat produse diferite), produsele care lipsesc sunt cel mai probabil cele carora repetarile
    le-au luat locul, deci orice lipsa fata de total face citirea incompleta (masurat: 1193 de carduri, 1188
    produse diferite, 1191 declarate). Pretul: intr-o astfel de zi un produs chiar disparut mai ramane listat, cel
    mult pana la MISS_LIMIT rulari la rand. Altfel scurt = None; la fel cand nicio pagina nu declara un total sau
    cand citirea era oricum incompleta. Nu se face nicio cerere in plus si nimic nu se reciteste.
    """
    items: dict[str, dict] = {}
    complete = False
    total = None        # cel mai mic total declarat de paginile citite
    cards = 0           # carduri citite, cu tot cu cele repetate
    across = 0          # din ele, carduri ale unor produse vazute deja pe o pagina anterioara
    for n in range(1, int(search.get("max_pages", 5)) + 1):
        url = page_url(search["url"], n)
        page = fetch(url)
        if on_page:
            on_page(n, page)
        found = parse_listing(page)
        if not found:
            if n == 1:
                if "captcha" in page.lower() or looks_blocked(page):
                    raise Blocked(f"captcha / pagina fara produse la {url}")
                break
            # pagina anterioara a anuntat-o pe aceasta, deci nu e un sfarsit normal de listare
            if looks_blocked(page):
                raise Blocked(f"pagina {n} fara produse, arata a verificare anti-robot: {url}")
            raise RuntimeError(f"pagina {n} a venit fara produse: {url}")
        said = listing_total(page)
        if said is not None:
            total = said if total is None else min(total, said)
        new = [p for p in found if p["pnk"] not in items]
        cards += len(found)
        across += len(found) - len(new)
        for p in new:
            items[p["pnk"]] = p
        print(f"  pagina {n}: {len(found)} produse ({len(new)} noi)")
        if f'data-page="{n + 1}"' not in page:
            complete = True
            break
        if not new or (stop_if and stop_if(list(items.values()), n)):
            break
        time.sleep(delay)
    short = None
    if total is not None:
        print(f"  declarate de site: {total} | citite: {len(items)} diferite")
        repeated = cards - len(items)       # cu tot cu un produs aratat de doua ori pe aceeasi pagina
        slack = 0 if repeated else max(TOTAL_SLACK_MIN, total // TOTAL_SLACK_DIV)
        if complete and total - len(items) > slack:
            complete = False
            short = f"site-ul declara {total} produse, am citit {len(items)} diferite" \
                + (f" ({repeated} carduri repetate" + (" intre pagini)" if repeated == across else ")") if repeated else "")
    return list(items.values()), complete, short


def filter_marker(page: str) -> bool | None:
    """Spune pagina insasi ca filtrul "Livrat de eMAG" e aplicat? True / False, sau None cand nu se poate sti.

    La tastaturi, mouse-uri si monitoare majoritatea cardurilor din listarea filtrata sunt ale altor vanzatori
    (livrate de eMAG), deci ponderea vanzatorului eMAG nu poate decide singura daca filtrul a fost respectat.

    1. Semnul sigur: eMAG scrie in pagina filtrele pe care serverul le-a aplicat,
       EM.listingGlobals.conditions = {"filters": {"vendor": [1], "stock": ["stock"], ...}} (vendor 1 = eMAG).
       E prezent pe fiecare pagina a listarii, si la adresele /search/.
    2. Daca acel bloc lipseste (structura schimbata): adresa canonica (/vendor/emag/) si titlul sau h1
       ("... Livrat de: eMAG"). Amandoua -> True; niciuna -> False; doar una, sau fara adresa canonica -> None,
       adica decide regula veche (ponderea cardurilor vandute de eMAG).
    """
    m = re.search(r"EM\.listingGlobals\.conditions\s*=\s*", page)
    if m:
        try:
            cond, _ = json.JSONDecoder().raw_decode(page, m.end())
            filters = cond.get("filters") if isinstance(cond, dict) else None
            if isinstance(filters, dict):
                vendor = filters.get("vendor")
                vendor = vendor if isinstance(vendor, list) else [vendor]
                return any(str(v) == "1" for v in vendor)
        except ValueError:
            pass
    canon = None
    for tag in re.findall(r"<link\b[^<>]{0,400}>", page[:200000], re.I):
        if re.search(r"""\brel\s*=\s*["']?canonical\b""", tag, re.I):
            href = re.search(r"""\bhref\s*=\s*["']?([^"'\s>]+)""", tag, re.I)
            canon = "/vendor/emag/" in href.group(1).lower() if href else None
            break
    if canon is None:
        return None
    head = ""
    for name in ("title", "h1"):
        t = re.search(rf"<{name}\b[^>]*>(.*?)</{name}>", page, re.S | re.I)
        if t:
            head += " " + html.unescape(re.sub(r"<[^>]+>", " ", t.group(1)))
    said = bool(re.search(r"\blivrat\w*\s+de:?\s*emag\b", head, re.I))
    if canon and said:
        return True
    return None if canon or said else False


def scrape_emag(s: dict, eurl: str, cap: int, delay: float) -> tuple[list[dict], bool, bool, str | None]:
    """Citeste listarea filtrata "Livrat de eMAG". Intoarce (produse, complet, filtru respectat, scurt);
    scurt = constatarea lui scrape_search cand citirea a ajuns la capat cu mai putine produse decat declara site-ul.

    Fiecare pagina e intrebata daca filtrul e aplicat (filter_marker). O pagina care spune ca nu e aplicat
    opreste citirea si da verdictul "nerespectat". Cand prima pagina spune ca e aplicat, citim pana la capat.
    Cand prima pagina nu poate spune (None), ramane regula veche: cel putin jumatate din cardurile primelor
    6 pagini sunt vandute de eMAG; daca nu, nu mai citim restul degeaba.
    """
    share = lambda its: sum(1 for it in its if it["seller"] == "eMAG") / max(1, len(its))
    head = {}               # "n" = cate produse erau adunate la sfarsitul paginii 6; "mark" = verdictul paginilor

    def check(n: int, page: str) -> None:
        mark = filter_marker(page)
        if n == 1 or mark is False:
            head["mark"] = mark

    def stop(its: list[dict], n: int) -> bool:
        if head.get("mark") is False:
            return True                      # o pagina spune ca filtrul nu e aplicat: nu citim mai departe
        if n != 6 or head.get("mark"):
            return False
        head["n"] = len(its)
        return share(its) < 0.5

    eitems, ecomplete, short = scrape_search({**s, "url": eurl, "max_pages": cap}, delay, stop_if=stop, on_page=check)
    if head.get("mark") is not None:
        return eitems, ecomplete and head["mark"], head["mark"], short
    return eitems, ecomplete, share(eitems[:head.get("n", len(eitems))]) >= 0.5, short


# ----------------------------------------------------------------- specificatii

def parse_specs(page: str) -> dict[str, str]:
    specs = {}
    for k, v in re.findall(
        r"<tr>\s*<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>\s*</tr>", page, re.S
    ):
        k = clean(html.unescape(re.sub(r"<[^>]+>", " ", k)))
        v = clean(html.unescape(re.sub(r"<[^>]+>", " ", v)))
        if k and v and len(k) < 60 and len(v) < 300:
            specs[k] = v
    return specs


def norm_sockets(text: str, bare: bool = True) -> list[str]:
    """bare=False: un numar singur (ex. "1700") nu e socket decat cu LGA / Socket / FCLGA in fata."""
    t = text.upper()
    found = set(re.findall(r"\bAM[45]\b", t))
    prefix = r"(?:LGA|SOCKET|FCLGA|\b)\s*" if bare else r"(?:LGA|SOCKET|FCLGA)[\s-]*"
    for num in re.findall(prefix + r"(1150|1151|1155|1156|1200|1700|1851|2011|2066)\b", t):
        found.add("LGA" + num)
    return sorted(found)


CHIPSET_SOCKET = [
    (r"\b(A320|B350|X370|B450|X470|A520|B550|X570)", "AM4"),
    (r"\b(A620|B650|X670|B840|B850|X870)", "AM5"),
    (r"\b(H610|B660|H670|Z690|B760|H770|Z790)", "LGA1700"),
    (r"\b(H810|B810|B860|Q870|Z890)", "LGA1851"),
    (r"\b(H410|B460|H470|Z490|H510|B560|H570|Z590)", "LGA1200"),
]


def cpu_socket_from_model(name: str) -> str | None:
    n = name.upper()
    m = re.search(r"RYZEN\s+(?:THREADRIPPER)?\s*\d\s+(?:PRO\s+)?(\d)\d{3}", n)
    if m and "THREADRIPPER" not in n:
        return "AM5" if m.group(1) in "789" else "AM4"
    if re.search(r"ULTRA\s+U?\d[\s-]+2\d\d", n):
        return "LGA1851"
    m = re.search(r"\bI[3579][- ]?(\d{4,5})(?!\d)([A-Z]*)", n)       # "i5-12400F", "i3 14100F", "Core i9 14900KF"
    if m and not m.group(2).startswith("X"):                        # seriile X / XE sunt pe socketuri HEDT
        num = m.group(1)
        gen = int(num[:-3])
        if gen in (12, 13, 14):
            return "LGA1700"
        if gen in (10, 11):
            return "LGA1200"
        if gen in (7, 8, 9) or (gen == 6 and num[1] not in "89"):   # 68xx / 69xx sunt LGA2011-3
            return "LGA1151"
    return None


def first_num(text: str | None) -> float | None:
    if not text:
        return None
    m = re.search(r"(\d+(?:[.,]\d+)?)", text)
    return float(m.group(1).replace(",", ".")) if m else None


FORM_ORDER = ("E-ATX", "mATX", "ITX", "ATX")
MINI_ATX = re.compile(r"MINI[\s-]?ATX", re.I)


def form_factors(text: str, mini_atx: str | None = None) -> list[str]:
    """Formatele pomenite in text. "Mini ATX" e ambiguu pe eMAG (de obicei inseamna Mini-ITX, uneori doar
    numele carcasei): nu e niciodata ATX; conteaza ca mini_atx ("ITX") doar daca apelantul cere asta."""
    t = text.upper().replace("\u039c", "M")      # semnul micro devine M grecesc la upper()
    t = MINI_ATX.sub(" MINIATX " if mini_atx is None else " ITX ", t)
    t = re.sub(r"\b(?:MICRO|MICO|MIRCO)[\s-]?ATX\b|\bM-ATX\b|\bUATX\b", "MATX", t)   # si greselile de tipar de pe eMAG
    t = re.sub(r"\bMINI[\s-]?ITX\b|\bMITX\b", "ITX", t)
    t = t.replace("EXTENDED ATX", "EATX").replace("E-ATX", "EATX")
    out = []
    for token, label in (("EATX", "E-ATX"), ("MATX", "mATX"), ("ITX", "ITX")):
        if re.search(rf"\b{token}\b", t):
            out.append(label)
    if re.search(r"(?<![EM])\bATX\b", re.sub(r"ATX\s*3(\.\d)?", "", t)):
        out.append("ATX")
    return out


def gpu_model(name: str) -> str | None:
    m = re.search(
        # fara litera lipita dupa sufix: "XTREME" nu e XT, "TITAN" nu e Ti
        r"\b(RTX|GTX|RX|ARC)\s*([AB])?\s?(\d{3,4})(\s*TI(?![A-Z]))?(\s*SUPER(?![A-Z]))?(\s*XTX(?![A-Z])|\s*XT(?![A-Z]))?",
        name,
        re.I,
    )
    if not m:
        return None
    fam = m.group(1).upper()
    fam = "Arc" if fam == "ARC" else fam
    model = f"{fam} {(m.group(2) or '').upper()}{m.group(3)}"
    if m.group(4):
        model += " Ti"
    if m.group(5):
        model += " SUPER"
    if m.group(6):
        model += " " + m.group(6).strip().upper()
    return model


BRANDS = """ASUS MSI Gigabyte ASRock Palit Gainward Zotac PNY Sapphire PowerColor XFX Inno3D KFA2 Biostar
AMD Intel Kingston Corsair G.Skill Crucial ADATA A-Data XPG Patriot TeamGroup Team Samsung WD Western
Seagate Kioxia Lexar HIKSEMI Hikvision Verbatim Goodram Transcend Hynix Micron Seasonic be Cooler
Thermaltake DeepCool Arctic Noctua NZXT Fractal Lian AQIRYS Serioux Segotep Aerocool Genesis Gamdias
Zalman Chieftec FSP Enermax EVGA Montech Endorfy ID-Cooling Thermalright Antec Phanteks Inter-Tech Spacer
nJoy Redragon Marvo Floston Sharkoon Xilence SilverStone Akyga LC-Power Raidmax 1stPlayer Darkflash
Jonsbo Logic iBOX Natec Apacer Netac Intenso Mushkin Lenovo HP Dell Acer Biwin Sabrent SanDisk Toshiba
Gembird Tracer Cougar Silicon Super Yeston Maxsun Manli Leadtek Matrox AFOX Sparkle Acer Colorful ASUSTOR
Dahua Emtec Kingmax Integral Philips Platinet Maxtor Tacens Mars Rampage Inaza Frontier Segotep Scythe
Alphacool EKWB EK Valkyrie Ocypus Tryx Hyte Geometric APNX Okinos Zalman SAMA Qube Bitfenix Raijintek
Delock Supermicro Orico Addlink Nextorage Solidigm PNY Ediloca Fanxiang Twinmos
Logitech Razer SteelSeries HyperX Glorious Trust A4Tech Bloody Genius Microsoft Apple Keychron Royal
Hama Tellur LG AOC BenQ iiyama ViewSonic Xiaomi Huawei KOORUI Havit Rapoo Canyon Roccat Zowie Endgame
Pulsar Lamzu Ducky Akko Aula Womier Epomaker Delux Ugreen Kruger T-Dagger Onikuma Ajazz VGN Darmoshark
Logilink TCL White Dareu Motospeed Machenike Newmen Cherry Fantech Wesdar Krom Mad Savio Defender Sven
Synology Noctua Thermalright Fudisenn Upsiren Tecware EZDIY Uphere Novonest AGON Alienware Philips
Hisense Thomson Nilox Fujitsu Eizo NEC Sharp Lenovo Legion Titanwolf Speedlink Esperanza Omega""".split()
BRAND_FIX = {"be": "be quiet!", "Cooler": "Cooler Master", "Fractal": "Fractal Design", "Lian": "Lian Li",
             "Western": "WD", "A-Data": "ADATA", "Team": "TeamGroup", "Silicon": "Silicon Power",
             "Super": "Super Flower", "Hynix": "SK Hynix", "EK": "EKWB",
             "Royal": "Royal Kludge", "White": "White Shark", "Endgame": "Endgame Gear", "Mad": "Mad Catz", "AGON": "AOC"}
BRAND_NEXT = {"be": "quiet", "Cooler": "master", "Fractal": "design", "Lian": "li", "Western": "digital",
              "Silicon": "power", "Super": "flower", "Team": "group",
              "Royal": "kludge", "White": "shark", "Endgame": "gear", "Mad": "catz"}


def find_brand(name: str) -> str | None:
    words = re.findall(r"[\w.!-]+", name)
    low = [w.lower() for w in words]
    best = None
    for b in BRANDS:
        bl = b.lower()
        for i, w in enumerate(low[:8]):
            if w == bl or (bl in ("team", "sk") and w.startswith(bl)):
                if b in BRAND_NEXT and not (i + 1 < len(low) and low[i + 1].startswith(BRAND_NEXT[b])):
                    if b != "Team":
                        continue
                if best is None or i < best[0]:
                    best = (i, BRAND_FIX.get(b, b))
                break
    return best[1] if best else None


NUM = r"\d+(?:[.,]\d+)?"
# trei dimensiuni la rand: "282 x 115 x 50 mm", "228x123x50mm", "11.5CM*10CM*6.5CM"
TRIPLE = re.compile(rf"(?<![\d.,])({NUM})\s*(cm|mm)?\s*[x\u00d7*]\s*({NUM})\s*(cm|mm)?\s*[x\u00d7*]\s*({NUM})\s*(cm|mm)?", re.I)
FAN_SIZES = (80, 90, 92, 120, 135, 140)


def triples(text: str) -> list[tuple[tuple[float, float, float], int]]:
    """Toate tripletele de dimensiuni din text, in mm, cu pozitia la care incep."""
    out = []
    for m in TRIPLE.finditer(text):
        k = 10 if "cm" in [(u or "").lower() for u in m.group(2, 4, 6)] else 1
        out.append((tuple(float(m.group(i).replace(",", ".")) * k for i in (1, 3, 5)), m.start()))
    return out


def mb_form_hint(name: str) -> str | None:
    """Formatul dupa numele modelului: B760M / A620AM = mATX, H610I / X870I = Mini-ITX."""
    n = name.upper()
    m = re.search(r"\b[ABHXZQW]\d{3}[A-Z]?([MI])\b", n)
    if not m:
        return None
    return "ITX" if m.group(1) == "I" or "M-ITX" in n else "mATX"


def derive_attrs(category: str | None, name: str, specs: dict[str, str]) -> dict:
    """Atribute normalizate folosite de verificarea de compatibilitate."""
    a: dict = {}
    s = specs or {}
    both = name + " " + " ".join(f"{k} {v}" for k, v in s.items())
    brand = find_brand(name)
    if brand:
        a["brand"] = brand
    if category == "cpu":
        if re.match(r"\s*(set|kit|pachet)\b", name, re.I) or "placa de baza" in name.lower():
            a["bundle"] = True
        # modelul spune sigur socketul; apoi campul Socket; din titlu doar cu LGA / Socket in fata
        # ("Athlon XP 1700+" nu e LGA1700)
        sock = cpu_socket_from_model(name)
        if not sock:
            socks = norm_sockets(s.get("Socket", "")) or norm_sockets(name, bare=False)
            sock = socks[0] if socks else None
        if sock:
            a["socket"] = sock
        cores = first_num(s.get("Numar nuclee"))
        if not cores:
            m = re.search(r"(\d+)\s*(?:nuclee|cores?\b|-core|C\s*/)", name, re.I)
            cores = float(m.group(1)) if m else None
        if cores and cores <= 128:
            a["cores"] = int(cores)
        m = re.search(r"(Ryzen\s+(?:Threadripper|\d)|Core\s+Ultra\s+\d|Core\s+i\d|i[3579](?=-\d)|Athlon|Pentium|Celeron|Xeon|EPYC)", name, re.I)
        if m:
            ser = re.sub(r"\s+", " ", m.group(1)).title().replace("Epyc", "EPYC")
            a["series"] = re.sub(r"^I(\d)$", r"Core i\1", ser).replace("Core I", "Core i")
        if "brand" not in a or a["brand"] not in ("AMD", "Intel"):
            if re.search(r"ryzen|athlon|epyc|threadripper", name, re.I):
                a["brand"] = "AMD"
            elif re.search(r"core|pentium|celeron|xeon", name, re.I):
                a["brand"] = "Intel"
        tdp = first_num(s.get("Putere termica (W)"))
        if tdp:
            a["tdp"] = int(tdp)
        n = name.upper()
        # fara grafica integrata: spus in titlu, Intel "F" / "KF" (i5-12400F, i3 14100F, Ultra 7 265KF)
        # si AMD "F" din orice generatie (Ryzen 5 7500F, 8400F). X3D si G / GT / GE nu intra aici.
        if re.search(r"F[A\u0102]R[A\u0102]\s+(?:PLAC[A\u0102]\s+)?(?:GRAFIC|VIDEO)", n) \
                or re.search(r"\bI[3579][- ]?\d{4,5}K?F\b", n) \
                or re.search(r"ULTRA\s+U?\d[\s-]+\d{3}K?F\b", n) \
                or re.search(r"RYZEN\s+\d\s+(?:PRO\s+)?\d{4}F\b", n):
            a["igpu"] = False
        else:
            m = re.search(r"RYZEN\s+\d\s+([1-5]\d{3})([A-Z0-9]*)", n)
            if m and "G" not in m.group(2):
                a["igpu"] = False
    elif category == "motherboard":
        socks = norm_sockets(s.get("Socket", "")) or norm_sockets(name)
        sock = socks[0] if socks else None
        if not sock:
            for rx, val in CHIPSET_SOCKET:
                if re.search(rx, name.upper()):
                    sock = val
                    break
        if sock:
            a["socket"] = sock
        # DDR: titlul, apoi socketul cand platforma accepta un singur tip (campul de pe eMAG e uneori gresit),
        # abia apoi specificatiile
        ddr = re.findall(r"DDR\s?([345])", name.upper())
        if ddr:
            a["ddr"] = int(ddr[0])
        elif sock in ("AM5", "LGA1851"):
            a["ddr"] = 5
        elif sock in ("AM4", "LGA1200"):
            a["ddr"] = 4
        else:
            ddr = re.findall(r"DDR\s?([345])", " ".join(v for k, v in s.items() if "memorie" in k.lower()).upper())
            if ddr:
                a["ddr"] = int(ddr[0])
        # format: la placi de baza "Mini-ATX" inseamna Mini-ITX. Cand titlul si campul Format se contrazic,
        # decide numele modelului (B760M, X870I), altfel titlul.
        ft, fs = form_factors(name, "ITX"), form_factors(s.get("Format", ""), "ITX")
        if ft and fs and ft[0] != fs[0]:
            hint = mb_form_hint(name)
            a["form"] = hint if hint in (ft[0], fs[0]) else ft[0]
        elif fs or ft:
            a["form"] = (fs or ft)[0]
        m = re.search(r"\b([ABHXZQW]\d{3})[A-Z]{0,2}\b", name.upper())
        if m:
            a["chipset"] = m.group(1)
        # Wi-Fi: True = scris in titlu sau standardul apare in specificatii (802.11, Wi-Fi 6/7, modul Wi-Fi);
        # False = specificatiile exista si nu il pomenesc deloc; lipsa = neclar (doar slot M.2 pentru modul
        # Wi-Fi sau mufe de antena, ori nu avem inca specificatiile)
        spec_text = " ".join(map(str, s.values()))
        if re.search(r"wi-?fi|wireless|\bAX\b|\bAC\b|\bWF\d", name, re.I) or \
                re.search(r"802\.11|wi-?fi\s?[4-7]|wi-?fi module", spec_text, re.I):
            a["wifi"] = True
        elif s and not re.search(r"wi-?fi|wireless|wlan|anten", spec_text, re.I):
            a["wifi"] = False
        if a.get("wifi"):
            # versiunea: titlul are prioritate (WIFI7, WIFI6E, WF6E, AX = Wi-Fi 6), apoi specificatiile
            both = name + " | " + spec_text
            m = re.search(r"WI-?FI\s?(7|6E|6|5)\b|\bWF(7|6E|6)", name, re.I)
            if m:
                a["wifi_gen"] = (m.group(1) or m.group(2)).upper()
            elif re.search(r"wi-?fi\s?7|802\.11\s?be\b|/be\b", both, re.I):
                a["wifi_gen"] = "7"
            elif re.search(r"wi-?fi\s?6E", both, re.I):
                a["wifi_gen"] = "6E"
            elif re.search(r"wi-?fi\s?6|802\.11\s?ax\b|/ax\b|\bAX\b", both, re.I):
                a["wifi_gen"] = "6"
            elif re.search(r"wi-?fi\s?5|802\.11\s?ac\b|/ac\b|\bAC\b", both, re.I):
                a["wifi_gen"] = "5"
        m2 = sum(int(n) for n in re.findall(r"(\d)\s?x\s?(?:socket |slot |Hyper |Blazing |Ultra )*M\.2", s.get("Sloturi speciale", ""), re.I))
        if m2:
            a["m2"] = m2
        m = re.match(r"\s*(\d)\b", str(s.get("Sloturi memorie", "")))
        if m:
            a["dimm"] = int(m.group(1))
        m = re.search(r"\b(10|5|2\.5)\s?G", s.get("LAN integrat", ""), re.I)
        if m:
            a["lan"] = m.group(1) + " GbE"
        elif s.get("LAN integrat"):
            a["lan"] = "1 GbE"
        m = re.search(r"(\d)\s?x\s?SATA", s.get("Interfata Serial ATA", ""), re.I)
        if m:
            a["sata"] = int(m.group(1))
    elif category == "ram":
        ddr = re.findall(r"DDR\s?([2345])", name.upper()) \
            or re.findall(r"DDR\s?([2345])", s.get("Tip memorie", "").upper()) \
            or re.findall(r"\bPC([2345])L?-?\d", name.upper())      # titlul inaintea campului de pe eMAG
        if ddr:
            a["ddr"] = int(ddr[0])
        gbs = [int(x) for x in re.findall(r"(\d+)\s*GB", name, re.I)]
        kit = re.search(r"(\d)\s*x\s*(\d+)\s*GB", name, re.I) or re.search(r"\(\s*([2-8])\s*x\s*(\d+)\s*\)", name)
        if kit:
            gbs.append(int(kit.group(1)) * int(kit.group(2)))
            a["kit"] = f"{kit.group(1)} x {kit.group(2)} GB"
        if gbs:
            a["gb"] = max(gbs)
        if "kit" not in a and gbs:
            # "Dual Channel Kit" = 2 module, "Quad Channel Kit" = 4; capacitatea din titlu e a intregului kit
            m = re.search(r"\b(dual|quad)[\s-]*(?:channel(?:[\s-]*kit)?|kit)\b", name, re.I)
            n = {"dual": 2, "quad": 4}[m.group(1).lower()] if m else 0
            if n and a["gb"] % n == 0:
                a["kit"] = f"{n} x {a['gb'] // n} GB"
        mhz = re.search(r"(\d{4})\s*(?:MHz|MT)", name, re.I) or re.search(r"(\d{4})", s.get("Frecventa", ""))
        if mhz:
            a["mhz"] = int(mhz.group(1))
        if re.search(r"SO-?DIMM|laptop|notebook", both, re.I):
            a["sodimm"] = True
    elif category == "gpu":
        model = gpu_model(name) or gpu_model(s.get("Procesor Video", ""))
        if model:
            a["model"] = model
            a["maker"] = {"RTX": "nVidia", "GTX": "nVidia", "RX": "AMD", "Arc": "Intel"}[model.split()[0]]
        # memorie: "8GB" in titlu, apoi "16384MB", "8G" (doar la placi recunoscute), apoi campul Capacitate
        mem = re.search(r"(\d+)\s*GB", name, re.I)
        mb = re.search(r"(?<![\w.])(\d{4,5})\s*MB\b", name, re.I)
        g = re.search(r"(?<![\w.])(\d{1,2})\s?G\b", name) if gpu_model(name) or re.search(r"geforce|radeon", name, re.I) else None
        cap = re.match(r"\s*(\d{1,2})\s*GB", s.get("Capacitate", ""), re.I)
        if mem:
            a["gb"] = int(mem.group(1))
        elif mb and int(mb.group(1)) % 1024 == 0:
            a["gb"] = int(mb.group(1)) // 1024
        elif g and int(g.group(1)) in (1, 2, 3, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32, 48):
            a["gb"] = int(g.group(1))
        elif cap:
            a["gb"] = int(cap.group(1))
        for k, v in s.items():
            kl = k.lower()
            if "sursa" in kl and "recomand" in kl:
                w = first_num(v)
                if w:
                    a["psu_rec"] = int(w)
            if kl.startswith("lungime") or "dimensiuni" in kl:
                nums = [float(x.replace(",", ".")) for x in re.findall(r"\d+(?:[.,]\d+)?", v)]
                nums = [x for x in nums if 120 <= x <= 420]
                if nums:
                    a["length"] = int(max(nums))
        # pe eMAG datele astea stau de obicei in VALOAREA unui camp ca "Altele" / "Alimentare":
        # "Sursa recomandata - 550 W Dimensiuni: 282 x 115 x 50 mm"
        text = " | ".join(f"{k}: {v}" for k, v in s.items())
        if "psu_rec" not in a:
            m = re.search(r"(?:surs[a\u0103]|alimentare)\s+recomandat[a\u0103]\s*[-:]?\s*>?\s*(\d{3,4})\s*W"
                          r"|putere\s+minim[a\u0103]?\s+surs[a\u0103]\s*[-:]?\s*(\d{3,4})\s*W", text, re.I)
            if m and 200 <= int(m.group(1) or m.group(2)) <= 2000:
                a["psu_rec"] = int(m.group(1) or m.group(2))
        if "length" not in a:
            lm = re.search(r"\bL\s*=\s*(\d{3})\b", text)
            dims = [max(t) for t, _ in triples(text) + triples(name)] + ([float(lm.group(1))] if lm else [])
            dims = [x for x in dims if 120 <= x <= 420]         # lungimea e cea mai mare dintre cele trei
            if dims:
                a["length"] = int(dims[0])
    elif category == "psu":
        # puterea: cand titlul si campul de pe eMAG se contrazic, are dreptate titlul ("MAG A850GN ... 850W")
        w = first_num(s.get("Putere sursa (W)"))
        named = [int(x) for x in re.findall(r"(\d{3,4})\s*W(?:att)?\b", name, re.I)]
        if named and (not w or int(w) not in named):
            w = named[0]
        if w:
            a["watts"] = int(w)
        cert = re.search(r"(?:80\s*PLUS|80\+|Cybenetics)\s*(Bronze|Silver|Gold|Platinum|Titanium|White|Standard)", both, re.I)
        if cert:
            a["cert"] = cert.group(1).title()
        if re.search(r"\b(?:non|ne)[\s-]?modular", name, re.I):
            pass                                                # "non-modulara" contine si ea "modular"
        elif s.get("Sursa modulara", "").lower().startswith("da") or re.search(r"modular", name, re.I):
            a["modular"] = True
        ff = form_factors(s.get("Format", ""))
        if "SFX" in (s.get("Format", "") + name).upper():
            a["form"] = "SFX"
        elif ff:
            a["form"] = ff[-1]
    elif category == "case":
        # formatul sursei din pachet ("+ Sursa PC ATX 750W") nu e formatul placilor de baza acceptate
        nm = re.sub(r"surs[a\u0103](?:\s+(?:pc|de|alimentare))*\s+(?:ATX|SFX)\b|\b(?:ATX|SFX)\s+\d{3,4}\s*W\b", " ", name, flags=re.I)
        fmt = s.get("Format", "")
        ff = set(form_factors(fmt))
        if ff and MINI_ATX.search(fmt):
            ff.add("ITX")           # intr-o lista de formate ("ATX Micro ATX Mini ATX") eMAG scrie asa Mini-ITX
        ff.update(form_factors(nm))
        if ff:
            a["forms"] = [f for f in FORM_ORDER if f in ff]
        for k, v in s.items():
            kl = k.lower()
            w = first_num(v)
            if not w:
                continue
            if kl == "gpu" or ("placa video" in kl and ("lungime" in kl or "maxim" in kl)) \
                    or (re.search(r"lungime|length", kl) and re.search(r"video|gpu|vga|grafic", kl)):
                if 150 <= w <= 600:
                    a["gpu_max"] = int(w)
            elif re.search(r"cooler", kl) and re.search(r"[i\u00ee]n[a\u0103]l[t\u021b]ime|height", kl) and 30 <= w <= 250:
                a["cooler_max"] = int(w)
        # aceleasi limite scrise in text liber (titlu sau valoarea unui camp ca "Altele")
        text = name + " | " + " | ".join(f"{k}: {v}" for k, v in s.items())
        if "gpu_max" not in a:
            found = re.findall(r"(?:plac[a\u0103] video|gpu|vga(?: card)?)(?: length)?[^\d;,()|]{0,20}?(\d{3})\s*mm?\b", text, re.I) \
                + re.findall(r"(\d{3})\s*mm lungime plac[a\u0103] video", text, re.I)
            found = [int(x) for x in found if 150 <= int(x) <= 600]
            if found:
                a["gpu_max"] = max(found)       # valorile mai mici sunt cu radiator / ventilatoare montate in fata
        if "cooler_max" not in a:
            found = re.findall(r"(?:[i\u00ee]n[a\u0103]l[t\u021b]ime|height|compatibilitate|cpu)[^\d;,()|]{0,25}?cooler[^\d;,()|]{0,20}?(\d{2,3})\s*mm\b", text, re.I)
            found = [int(x) for x in found if 30 <= int(x) <= 250]
            if found:
                a["cooler_max"] = max(found)
        low = name.lower()
        if not re.search(r"f[a\u0103]r[a\u0103]\s+surs", low) and (
                re.search(r"cu\s+surs[a\u0103]|surs[a\u0103]\s+inclus|surs[a\u0103]\b[^,;+]{0,40}?\d{2,4}\s*w\b", low)
                or (first_num(s.get("Putere sursa (W)")) or 0) > 0):
            a["has_psu"] = True
        t = (s.get("Tip carcasa", "") + " " + name)
        for rx, label in ((r"full[\s-]*tower", "Full Tower"), (r"mid(dle)?[\s-]*tower", "Middle Tower"),
                          (r"mini[\s-]*tower", "Mini Tower"), (r"micro[\s-]*tower", "Micro Tower"),
                          (r"\bcube\b|\bSFF\b|mini[\s-]*itx", "Compactă")):
            if re.search(rx, t, re.I):
                a["type"] = label
                break
    elif category == "cooler":
        up = name.upper()
        socks = set(norm_sockets(s.get("Socket", "")))
        socks.update("AM" + n for n in re.findall(r"\bS?AM([45])\b", up))
        if re.search(r"LGA|SOCKET|SKT|INTEL", up):          # numere "goale" doar daca titlul vorbeste de socketuri
            socks.update("LGA" + n for n in re.findall(
                r"\b(1150|1151|1155|1156|1200|1700|1851|2011|2066)\b(?!\s?(?:RPM|MM|W|CFM)\b)", up))
        if socks:
            a["sockets"] = sorted(socks)
        # "only": cand nu stim socketurile, dar titlul numeste o singura platforma (ex. "compatibil AMD")
        intel = "INTEL" in up or any(x.startswith("LGA") for x in socks)
        amd = "AMD" in up or any(x.startswith("AM") for x in socks)
        if re.search(r"\bSERVER\b|LGA\s?(?:4926|4677|4189|3647)|\bSP[356]\b|\bS?TR[45X]\b|THREADRIPPER|XEON|EPYC", up) and not socks:
            a["only"] = "server"
        elif intel != amd:
            a["only"] = "Intel" if intel else "AMD"
        if re.search(r"\bkit de montare|mounting kit|bending|contact frame|\bcadru\b|conector pentru|\bfiting|pasta termo|bloc de racire|waterblock|\bbracket\b", name, re.I):
            a["kind"] = "Accesoriu"
        else:
            if re.search(r"lichid|\bAIO\b|liquid|water|all-in-one", both, re.I):
                a["liquid"] = True
                m = re.search(r"\b(120|240|280|360|420)\b", name)
                if m:
                    a["rad"] = int(m.group(1))
            a["kind"] = "Lichid (AIO)" if a.get("liquid") else "Aer"
        if a["kind"] == "Aer":
            # inaltimea = a treia valoare din tripletul coolerului. Campul incepe uneori cu ventilatorul
            # ("120 x 120 x 25 mm 110 x 125 x 154"): acel triplet nu conteaza, iar sub 30 mm nu credem
            # decat daca titlul spune low profile.
            field = s.get("Dimensiuni (W x D x H mm)", "")
            low_profile = bool(re.search(r"low[\s-]?profile", name, re.I))
            h = None
            for (w, d, t), pos in triples(field):
                fan = (w == d and round(w) in FAN_SIZES and t <= 38) or re.search(r"(?:ventilator|fan)[^\d]{0,12}$", field[:pos], re.I)
                if not fan and (30 if not low_profile else 15) <= t <= 200:
                    h = t
                    break
            if h is None:
                m = re.search(r"(\d{2,3})\s?mm\s+[i\u00ee]n[a\u0103]l[t\u021b]ime|[i\u00ee]n[a\u0103]l[t\u021b]ime\s*:?\s*(\d{2,3})\s?mm", name, re.I)
                if m and 30 <= int(m.group(1) or m.group(2)) <= 200:
                    h = int(m.group(1) or m.group(2))
            if h is not None:
                a["height"] = h = round(h)
                a["hclass"] = "pana la 100 mm (low-profile)" if h <= 100 else "101-150 mm" if h <= 150 \
                    else "151-160 mm" if h <= 160 else "peste 160 mm"
            if re.search(r"dual[\s-]?tower|turn dublu|double tower|twin[\s-]?tower", both, re.I):
                a["tower"] = "Turn dublu"
            elif re.search(r"single[\s-]?tower|turn simplu", both, re.I):
                a["tower"] = "Turn simplu"
            elif re.search(r"low[\s-]?profile|top[\s-]?flow", both, re.I) or a.get("height", 999) <= 100:
                a["tower"] = "Low-profile"
            m = re.search(r"\b(80|92|100|120|130|135|140)\s?mm", name, re.I)
            if m:
                a["fan"] = int(m.group(1))
    elif category == "storage":
        t = (s.get("Interfata", "") + " " + s.get("Form Factor", "") + " " + name).upper()
        if "NVME" in t or "PCIE" in t or "PCI EXPRESS" in t or "PCI-E" in t:
            a["iface"] = "NVMe"
        elif "SATA" in t:
            a["iface"] = "SATA"
        if "M.2" in t or "M2 " in t:
            a["m2"] = True
            a["form"] = "M.2"
        elif "2.5" in t or "2,5" in t:
            a["form"] = '2.5"'
        elif "3.5" in t or "3,5" in t:
            a["form"] = '3.5"'
        nu = name.upper()
        a["kind"] = "SSD" if ("SSD" in nu or "SOLID" in nu or "NVME" in nu) else ("HDD" if re.search(r"HDD|HARD", nu) else "SSD")
        if re.search(r"\bUSB|EXTERN|PORTABIL", nu):
            a["kind"] += " extern"
        # capacitatea: numarul nu e lipit de codul modelului ("SA510,2TB", "AG4732TB") si nu e o viteza ("6Gb/s")
        m = re.search(r"(?<!\w)(\d+(?:[.,]\d+)?)\s*(TB|GB)\b(?!\s*/\s*s)", name, re.I)
        if m:
            v = float(m.group(1).replace(",", "."))
            a["gb"] = int(v * 1000) if m.group(2).upper() == "TB" else int(v)
    elif category == "fan":
        m = re.search(r"\b(80|92|120|140|200)\s*mm", name, re.I) or re.search(r"(?<!\d)(120|140)(?!\d)", name)
        if m:
            a["size"] = int(m.group(1))
        # cate ventilatoare sunt in pachet: "set 3 buc", "3 x 120", "Triple Pack", "dual pack", "3-Fan Kit".
        # "120x120x25mm" e o dimensiune, nu "0 x 120".
        n = 1
        for m in re.finditer(r"(?:set|kit|pachet)\s*(?:de\s*)?(\d)(?!\d)|(?<![\dx.])(\d)\s*(?:x\s*1[24]0(?!\s*x)|buc|in\s*1|-?pack|ventilatoare|[\s-]*fan[\s-]*(?:pack|kit))", name, re.I):
            k = int(next(g for g in m.groups() if g))
            if 1 <= k <= 9:
                n = k
                break
        else:
            m = re.search(r"\b(triple|triplu|three|dual|twin|double)[\s-]*(?:fan[\s-]*)?(?:pack|pachet)\b", name, re.I)
            if m:
                n = 3 if m.group(1).lower() in ("triple", "triplu", "three") else 2
        a["pack"] = n
        if re.search(r"RGB", name, re.I):
            a["rgb"] = True
    elif category == "monitor":
        m = re.search(r"(\d{2}(?:[.,]\d{1,2})?)\s*(?:''|\"|\u201d|\u2033|inch|inci|-inch)", name, re.I)
        if m:
            d = float(m.group(1).replace(",", "."))
            if 15 <= d <= 65:
                a["diag"] = round(d) if abs(d - round(d)) < 0.26 else d
        n = name.upper().replace("\u00d7", "X").replace(" X ", "X")
        for rx, label in ((r"5120X1440|DQHD", "DQHD 5120x1440"), (r"3440X1440|UWQHD", "UWQHD 3440x1440"),
                          (r"3840X2160|\b4K\b|\bUHD\b", "4K"), (r"2560X1440|QHD|\b2K\b|1440P", "QHD 1440p"),
                          (r"2560X1080", "UWFHD 2560x1080"), (r"1920X1200|WUXGA", "WUXGA 1920x1200"),
                          (r"1920X1080|FULL\s*HD|\bFHD\b|1080P", "Full HD")):
            if re.search(rx, n):
                a["res"] = label
                break
        hz = [int(x) for x in re.findall(r"(\d{2,3})\s*Hz", name, re.I)]
        if hz:
            a["hz"] = max(hz)
        m = re.search(r"\b(QD-OLED|OLED|IPS|VA|TN)\b", name, re.I)
        if m:
            a["panel"] = m.group(1).upper()
        if re.search(r"curbat|curved", name, re.I):
            a["curved"] = True
    elif category in ("mouse", "keyboard"):
        wl = re.search(r"wireless|fara fir|f\u0103r\u0103 fir|bluetooth|2[.,]4\s*g", name, re.I)
        a["conn"] = "Wireless" if wl else "Cu fir"
        if re.search(r"gaming", name, re.I):
            a["gaming"] = True
        if category == "keyboard" and re.search(r"mecanic", name, re.I):
            a["mech"] = True
    return a


SPEC_CATS = {"cpu", "motherboard", "ram", "gpu", "storage", "psu", "case", "cooler"}


# ----------------------------------------------------------------------- stocare

def load(path: Path) -> dict:
    """Fisier lipsa = document gol. Fisier care nu poate fi citit = ValueError (nu il inlocuim cu unul gol)."""
    if not path.exists():
        return {}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:          # JSON trunchiat, octeti stricati, fisier blocat
        raise ValueError(f"{path} nu poate fi citit: {e}") from e
    if not isinstance(doc, dict):
        raise ValueError(f"{path} nu contine un obiect JSON")
    return doc


def write_atomic(path: Path, text: str) -> None:
    """Scrie intr-un fisier temporar din acelasi director si il muta peste cel vechi: o oprire la mijloc
    nu lasa un JSON trunchiat. Nu rescrie fisierul cand continutul e acelasi."""
    data = text.encode("utf-8")
    try:
        if path.read_bytes() == data:
            return
    except OSError:
        pass
    tmp = path.with_name(path.name + ".tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        for attempt in range(5):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:             # Windows: fisierul e deschis o clipa de alt program
                if attempt == 4:
                    raise
                time.sleep(0.5)
    finally:
        # scriere esuata sau intrerupta: nu lasam temporarul in data/ (dupa un os.replace reusit nu mai exista)
        try:
            tmp.unlink()
        except OSError:
            pass


def clean_tmp(folder: Path) -> None:
    """Sterge temporarele ramase de la o rulare oprita brusc in timpul scrierii (altfel ar ajunge in git)."""
    for stale in folder.rglob("*.json.tmp"):
        try:
            stale.unlink()
        except OSError:
            pass


def dump(path: Path, doc: dict) -> None:
    """Un produs pe linie, ca diff-urile din git sa fie lizibile."""
    products = doc.get("products", {})
    head = {k: v for k, v in doc.items() if k != "products"}
    lines = [json.dumps(head, ensure_ascii=False)[:-1] + ', "products": {']
    keys = sorted(products)
    for i, k in enumerate(keys):
        comma = "," if i < len(keys) - 1 else ""
        lines.append(
            f" {json.dumps(k)}: "
            + json.dumps(products[k], ensure_ascii=False, separators=(",", ":"))
            + comma
        )
    lines.append("}}")
    write_atomic(path, "\n".join(lines) + "\n")


def load_specs(path: Path) -> tuple[dict, dict]:
    """Specificatiile din cache si, separat, zilele in care am gasit pagini fara tabel (cheia SPEC_EMPTY).
    Fisierele vechi nu au cheia: intrarile goale din ele se reincearca la prima ocazie."""
    cache = load(path)
    tried = cache.pop(SPEC_EMPTY, {})
    return cache, tried if isinstance(tried, dict) else {}


def dump_specs(path: Path, cache: dict, tried: dict) -> None:
    rows = [f" {json.dumps(k)}: " + json.dumps(cache[k], ensure_ascii=False, separators=(",", ":")) for k in sorted(cache)]
    tried = {k: tried[k] for k in sorted(tried) if cache.get(k) == {}}
    if tried:
        rows.append(f" {json.dumps(SPEC_EMPTY)}: " + json.dumps(tried, separators=(",", ":")))
    path.parent.mkdir(exist_ok=True)
    write_atomic(path, "{\n" + ",\n".join(rows) + "\n}\n")


def add_point(hist: list, today: str, price: float) -> bool:
    """Adauga un punct doar cand pretul se schimba. Intoarce True daca e o schimbare fata de alta zi."""
    if hist and hist[-1][1] == price:
        return False
    if hist and hist[-1][0] == today:
        hist[-1][1] = price
        if len(hist) > 1 and hist[-2][1] == price:
            hist.pop()
        return False
    hist.append([today, price])
    return len(hist) > 1


def update_emag(doc: dict, emag_set: set[str], emag_prices: dict[str, float], checked: set[str], today: str,
                known: bool = True) -> None:
    """Istoric separat pentru oferta eMAG: p["emag"] = [[data, pret]], p["emag_listed"] = are oferta acum,
    p["emag_seen"] = ziua in care pretul eMAG a fost citit ultima oara.

    emag_set = produse livrate de eMAG (unele sunt vandute de altii si doar livrate de eMAG);
    checked = produse a caror pagina a fost citita azi; fara pret gasit => nu au oferta eMAG (p["emag_no"]);
    known = listarea eMAG a fost citita pana la capat. Cand nu e (taiata de max_pages_emag, filtru ignorat, citita
    cu mai putine produse decat declara site-ul), lipsa unui produs din emag_set nu dovedeste nimic si lasam ce
    stiam despre el (daca mai e listat).
    """
    for pnk, p in doc.get("products", {}).items():
        if pnk in emag_prices:
            add_point(p.setdefault("emag", []), today, emag_prices[pnk])
            p.pop("emag_no", None)
            p["emag_listed"] = True
            p["emag_seen"] = today
        elif pnk in checked:
            p["emag_no"] = today
            p.pop("emag_listed", None)
        elif pnk in emag_set:
            # necitit azi (limita de cereri sau verificat recent): pastram ce stiam
            if "emag_no" not in p and p.get("emag"):
                p["emag_listed"] = True
            else:
                p.pop("emag_listed", None)
        elif known or not p.get("listed"):
            p.pop("emag_listed", None)


def update_history(doc: dict, items: list[dict], today: str, complete: bool = True) -> tuple[int, int, int, int]:
    """Intoarce (noi, pret schimbat, nevazute dar pastrate, disparute acum).

    complete = listarea principala a fost citita pana la capat: ce nu apare in ea a disparut.
    Altfel (taiata de max_pages, sau citita cu mai putine produse decat declara site-ul: vezi scrape_search)
    un produs nevazut ramane listat si i se numara rularile ratate in p["miss"];
    devine disparut abia la MISS_LIMIT rulari la rand. Doua rulari in aceeasi zi se numara o singura data.
    """
    products = doc.setdefault("products", {})
    same_day = str(doc.get("updated") or "")[:10] == today
    changed = added = kept = gone = 0
    seen = set()
    for it in items:
        seen.add(it["pnk"])
        p = products.get(it["pnk"])
        if p is None:
            p = products[it["pnk"]] = {"first_seen": today, "history": []}
            added += 1
        p.update(name=it["name"], url=it["url"], img=it["img"], last_seen=today, listed=True)
        p.pop("miss", None)
        if it.get("seller"):
            p["seller"] = it["seller"]   # cine vinde oferta afisata (pretul e al acestui vanzator)
        if add_point(p["history"], today, it["price"]):
            changed += 1
    for pnk, p in products.items():
        if pnk in seen:
            continue
        if not p.get("listed"):
            p.pop("miss", None)
            continue
        miss = int(p.get("miss", 0))
        if not complete and not (same_day and (miss or p.get("last_seen") == today)):
            miss += 1
        if complete or miss >= MISS_LIMIT:
            p["listed"] = False
            p.pop("miss", None)
            gone += 1
        else:
            if miss:
                p["miss"] = miss
            kept += 1
    return added, changed, kept, gone


# --------------------------------------------------------------------------- main

def offer_checks(s: dict) -> bool:
    """Se deschid paginile de produs ale cardurilor vandute de altii, ca sa gasim o oferta eMAG secundara?
    Da, in afara de cautarile cu "emag_offer_checks": false in config.json (mouse-uri, tastaturi, monitoare:
    sute de carduri ale altor vanzatori, deci zeci de pagini de produs pe zi, la nesfarsit).

    Fara verificari, in modul emag_only un card al carui vanzator nu e exact eMAG e ca si cum n-ar fi in listare:
    nu e listat, nu primeste punct in istoric. Un produs listat care ajunge sa apara doar asa iese din listare
    dupa regulile obisnuite (update_history, update_emag) si e sters mai tarziu de prune.
    In modul cu doua treceri se sare doar peste paginile de produs. O oferta eMAG secundara (card vandut de altul)
    nu mai poate fi reconfirmata: ramane cum era cel mult OFFER_STALE_DAYS zile de la ultima citire a pretului
    (emag_seen), apoi nu mai e socotita oferta curenta (emag_listed scos; seria "emag" ramane) - vezi read_search.

    Doar un false scris ca atare opreste verificarile. Orice altceva le lasa pornite (alegerea fara risc pentru
    date); pentru o valoare care nu e true / false / null, read_search da un avertisment."""
    return s.get("emag_offer_checks") is not False


def read_emag_only(s: dict, prods: dict, cfg: dict, delay: float) -> tuple[list[dict], bool]:
    """Modul emag_only: listarea filtrata "Livrat de eMAG" ESTE listarea; cea generala nu se citeste deloc.
    Intoarce (produse, complet). Nu ia niciodata o listare generala drept listarea eMAG: fara adresa filtrata
    sau fara dovada ca filtrul e respectat, cautarea esueaza (RuntimeError) si documentul ei ramane cum era.
    Intoarce toate cardurile citite, si la cautarile fara verificari (offer_checks): pe cele ale altor vanzatori
    le arunca read_search, dupa ce verificarile de aici s-au facut pe listarea intreaga."""
    eurl = emag_url(s["url"])
    if not eurl:
        raise RuntimeError("adresa cautarii nu poate fi filtrata la produsele livrate de eMAG (emag_only)")
    cap = int(s.get("max_pages_emag", cfg.get("max_pages_emag", 20)))
    items, complete, filtered, short = scrape_emag(s, eurl, cap, delay)
    if not items:
        raise RuntimeError("niciun produs gasit in listarea eMAG")
    if not any(it["seller"] for it in items):
        raise RuntimeError("vanzatorii lipsesc din listare (structura paginii s-a schimbat?): nu pot verifica filtrul eMAG")
    if not filtered:
        raise RuntimeError("filtrul eMAG pare ignorat de site")
    # fara verificari (offer_checks) raman doar cardurile vandute de eMAG: daca nu e niciunul, nu scoatem tot
    sold = None if offer_checks(s) else sum(1 for it in items if it["seller"] == "eMAG")
    if sold == 0:
        raise RuntimeError(f"niciun card vandut de eMAG printre cele {len(items)} citite (numele vanzatorului s-a schimbat?)")
    # comparam cu produsele care aveau oferta eMAG, nu cu toate cele listate: la prima rulare dupa trecerea
    # la emag_only cele listate vin si din vechea listare generala
    was_emag = sum(1 for p in prods.values() if p.get("listed") and p.get("emag_listed"))
    if sold is not None:
        # fara verificari comparam cardurile vandute de eMAG cu produsele al caror card era vandut de eMAG (sau cu
        # vanzator nestiut), nu si cu cele care aveau doar oferta eMAG secundara: acelea ies oricum la prima rulare
        # dupa oprirea verificarilor si altfel ar face dintr-o listare completa una "incompleta" trei rulari la rand
        was_emag = sum(1 for p in prods.values() if p.get("listed") and p.get("emag_listed")
                       and (p.get("seller") or "eMAG") == "eMAG")
    if short:
        # capatul listarii a fost atins (nu plafonul de pagini), dar cu mai putine produse decat declara site-ul:
        # scrape_search a socotit deja citirea incompleta, deci nimic nu e scos azi din listare pe baza ei
        print(f"  ATENTIE: {short}: tratez listarea ca incompleta; "
              f"produsele nevazute raman listate pana la {MISS_LIMIT} rulari la rand", file=sys.stderr)
    elif not complete:
        print(f"  ATENTIE: listarea eMAG nu s-a terminat in {cap} pagini (max_pages_emag): citita partial; "
              f"produsele nevazute raman listate pana la {MISS_LIMIT} rulari la rand", file=sys.stderr)
    elif was_emag >= 40 and (len(items) if sold is None else sold) < was_emag / 2:
        # "capat" atins suspect de devreme (paginare schimbata?): nu scoatem jumatate din produse pe baza lui
        # (fara verificari raman doar cardurile vandute de eMAG, deci pe ele le comparam cu cele care aveau oferta eMAG)
        print(f"  ATENTIE: listarea eMAG s-a terminat dupa doar {len(items)} produse"
              + ("" if sold is None else f", din care {sold} vandute de eMAG") + f" (cu oferta eMAG erau {was_emag}); "
              "o tratez ca incompleta", file=sys.stderr)
        complete = False
    if sold is not None and complete:
        # card fara vanzator: nu stim al cui e pretul, deci nu il luam drept pret eMAG; dar nici nu scoatem pe baza
        # lui un produs pe care il stiam cu oferta eMAG. Rularea conteaza ca incompleta (regula rularilor ratate).
        unsure = sum(1 for it in items if not it["seller"] and prods.get(it["pnk"], {}).get("listed")
                     and prods[it["pnk"]].get("emag_listed"))
        if unsure:
            print((f"  ATENTIE: {unsure} produse cu oferta eMAG au acum cardul fara vanzator; nu le scot pe baza lui: "
                   if unsure > 1 else
                   "  ATENTIE: 1 produs cu oferta eMAG are acum cardul fara vanzator; nu il scot pe baza lui: ")
                  + "tratez listarea ca incompleta", file=sys.stderr)
            complete = False
    return items, complete


def prune(doc: dict, was_gone: set[str], cfg: dict, now: datetime) -> list[str]:
    """Sterge din document produsele disparute de mult: last_seen mai vechi de prune_days zile daca n-au avut
    niciodata pret eMAG (fara seria "emag"), de prune_days_emag zile daca au avut. Intoarce codurile sterse.

    was_gone = produsele care erau deja disparute inainte de rularea aceasta: un produs nu se sterge niciodata
    in rularea in care dispare, oricat de veche i-ar fi ultima vedere (ex. dupa o pauza lunga a citirilor).
    """
    days, days_emag = int(cfg.get("prune_days", 14)), int(cfg.get("prune_days_emag", 120))
    products = doc.get("products", {})
    out = []
    for pnk in sorted(was_gone):
        p = products.get(pnk)
        if p is None or p.get("listed"):
            continue
        try:
            seen = datetime.strptime(str(p.get("last_seen")), "%Y-%m-%d").date()
        except ValueError:
            continue            # fara o data citibila nu stim cat de vechi e: ramane
        if (now.date() - seen).days > (days_emag if p.get("emag") else days):
            del products[pnk]
            out.append(pnk)
    return out


def read_search(s: dict, doc: dict, cfg: dict, delay: float, offer_budget: int, pending_specs: dict, now: datetime) -> list[str]:
    """Citeste listarea unei cautari si aduce documentul la zi. Orice exceptie = documentul nu trebuie pastrat
    (apelantul lucreaza pe o copie). Intoarce codurile produselor sterse din document (doar in modul emag_only)."""
    today = now.strftime("%Y-%m-%d")
    emag_only = bool(cfg.get("emag_only"))
    prods = doc.get("products", {})
    was_gone = {pnk for pnk, p in prods.items() if not p.get("listed")}
    checks = offer_checks(s)    # False = fara pagini de produs pentru cardurile vandute de altii
    others = 0                  # cate carduri vandute de altii raman neverificate (doar cand checks e False)
    nameless = 0                # la fel, carduri fara vanzator
    opt = s.get("emag_offer_checks")
    if opt is not None and not isinstance(opt, bool):
        print(f'  ATENTIE: "emag_offer_checks" trebuie sa fie true sau false in config.json, nu '
              f"{json.dumps(opt, ensure_ascii=False)}; verificarile raman pornite pentru aceasta cautare", file=sys.stderr)
    if emag_only:
        items, complete = read_emag_only(s, prods, cfg, delay)
        if not checks:
            others = sum(1 for it in items if it["seller"] and it["seller"] != "eMAG")
            nameless = sum(1 for it in items if not it["seller"])
            items = [it for it in items if it["seller"] == "eMAG"]     # restul: ca si cum n-ar fi fost in listare
    else:
        items, complete, short = scrape_search(s, delay)
    if not items:
        raise RuntimeError("niciun produs gasit")
    was_listed = sum(1 for p in prods.values() if p.get("listed"))
    if emag_only:
        pass                    # avertismentele au fost date in read_emag_only
    elif short:
        # capat atins cu mai putine produse decat declara site-ul (vezi scrape_search): nu e plafonul max_pages
        print(f"  ATENTIE: {short}: tratez listarea ca incompleta; "
              f"produsele nevazute raman listate pana la {MISS_LIMIT} rulari la rand", file=sys.stderr)
    elif not complete:
        print(f"  listarea are mai mult de {int(s.get('max_pages', 5))} pagini (max_pages): citita partial")
    elif was_listed >= 40 and len(items) < was_listed / 2:
        # "capat" atins suspect de devreme (paginare schimbata?): nu scoatem jumatate din produse pe baza lui
        print(f"  ATENTIE: listarea s-a terminat dupa doar {len(items)} produse (erau {was_listed}); o tratez ca incompleta",
              file=sys.stderr)
        complete = False

    # a doua trecere: produsele care au si oferta eMAG (plafon propriu: max_pages_emag)
    # (in modul emag_only nu exista: listarea citita mai sus e chiar cea eMAG)
    emag_set, emag_prices, emag_known, eurl = set(), {}, False, None if emag_only else emag_url(s["url"])
    have_sellers = any(it["seller"] for it in items)
    if emag_only:
        emag_known = complete
        emag_set = {it["pnk"] for it in items}
    if eurl:
        time.sleep(delay)
        cap = int(s.get("max_pages_emag", cfg.get("max_pages_emag", 20)))
        eitems, ecomplete, filtered, eshort = scrape_emag(s, eurl, cap, delay)
        if not eitems:
            print("  listarea eMAG a venit goala; las ofertele eMAG cum erau", file=sys.stderr)
        elif not any(it["seller"] for it in eitems):
            have_sellers = False
        elif not filtered:
            print("  filtrul eMAG pare ignorat de site; sar peste preturile eMAG", file=sys.stderr)
        else:
            emag_known = ecomplete
            # eshort: listarea eMAG a ajuns la capat cu mai putine produse decat declara site-ul, deci ecomplete e
            # False si azi nu e de incredere (ca atunci cand e taiata de max_pages_emag). Ca si acolo, mai jos se
            # verifica pe pagina lor produsele care aveau oferta eMAG si acum apar doar la alt vanzator: cateva pagini
            # de produs in plus fata de o zi cu listarea crezuta completa, in limita max_emag_offer_fetches_per_search
            # si cu pauza obisnuita. Fara ele, o oferta eMAG incheiata ar ramane "curenta" cat timp listarea e scurta.
            if eshort:
                print(f"  ATENTIE: listarea eMAG: {eshort}: o tratez ca incompleta; "
                      "ofertele eMAG nevazute raman cum erau", file=sys.stderr)
            elif not ecomplete:
                print(f"  ATENTIE: listarea eMAG nu s-a terminat in {cap} pagini (max_pages_emag); "
                      "ofertele eMAG nevazute raman cum erau", file=sys.stderr)
            known = {it["pnk"] for it in items}
            for it in eitems:
                emag_set.add(it["pnk"])
                if it["pnk"] not in known:
                    items.append(it)
            print(f"  livrate de eMAG: {len(emag_set)}")
    for it in items:
        if it["seller"] == "eMAG":
            emag_set.add(it["pnk"])
            emag_prices[it["pnk"]] = it["price"]
    added, changed, kept, gone = update_history(doc, items, today, complete)

    if not have_sellers:
        # fara vanzatori nu stim care oferta e a eMAG: nu atingem emag / emag_listed / emag_no
        print("  ATENTIE: vanzatorii lipsesc din listare (structura paginii s-a schimbat?); "
              "ofertele eMAG raman cum erau", file=sys.stderr)
    else:
        # pretul eMAG cand oferta afisata e a altui vanzator: din pagina produsului
        # cele fara oferta eMAG la ultima verificare se recitesc doar o data pe saptamana
        recent = (now - timedelta(days=7)).strftime("%Y-%m-%d")
        prods = doc.get("products", {})
        todo = [it for it in items if it["pnk"] in emag_set and it["pnk"] not in emag_prices
                and prods.get(it["pnk"], {}).get("emag_no", "") < recent]
        if not emag_known:
            # listarea eMAG nu e de incredere azi: produsele care aveau oferta eMAG si acum sunt afisate
            # la alt vanzator se verifica direct pe pagina lor, ca sa nu ramana cu un pret eMAG vechi
            todo += [it for it in items if it["pnk"] not in emag_set and it["pnk"] not in emag_prices
                     and prods.get(it["pnk"], {}).get("emag_listed")]
        if not checks:
            # verificarea e oprita pentru aceasta cautare: nicio pagina de produs (in modul emag_only nici nu mai e
            # ce verifica, cardurile altor vanzatori au fost aruncate mai sus)
            if not emag_only:
                skipped = [it for it in items if it["pnk"] in emag_set and it["pnk"] not in emag_prices]
                others = sum(1 for it in skipped if it["seller"])
                nameless = len(skipped) - others
            todo = []
        # cele mai vechi verificari intai, ca limita de cereri sa nu lase mereu aceleasi produse pe dinafara
        todo.sort(key=lambda it: prods.get(it["pnk"], {}).get("emag_seen", ""))
        checked: set[str] = set()
        for it in todo[:offer_budget]:
            time.sleep(delay)
            try:
                page = fetch(it["url"])
            except Blocked:
                raise
            except Exception as e:
                print(f"  oferta eMAG necitita pentru {it['name'][:50]}: {e}", file=sys.stderr)
                continue
            if not is_product_page(page):
                if looks_blocked(page):
                    raise Blocked(f"pagina de produs arata a verificare anti-robot: {it['url']}")
                print(f"  oferta eMAG necitita pentru {it['name'][:50]}: nu e o pagina de produs", file=sys.stderr)
                continue
            checked.add(it["pnk"])
            price = parse_emag_offer(page)
            if price:
                emag_prices[it["pnk"]] = price
            if s.get("category") in SPEC_CATS:
                pending_specs[it["pnk"]] = parse_specs(page)   # tot am pagina, iau si specificatiile
        if todo:
            print(f"  vandute de altii, verificate pentru oferta eMAG: {len(checked)} (gasite {sum(1 for it in todo if it['pnk'] in emag_prices)}, ramase {len(todo) - len(checked)})")
        if not checks:
            print(f"  vandute de altii, neverificate (verificarea e oprita pentru aceasta cautare): {others}")
            if nameless:
                print(f"  carduri fara vanzator, neverificate: {nameless}")
        update_emag(doc, emag_set, emag_prices, checked, today, emag_known)
        if not checks and not emag_only:
            # fara pagina produsului, oferta eMAG a unui produs afisat la alt vanzator nu mai poate fi reconfirmata:
            # pretul ei vechi nu ramane "oferta de acum" la nesfarsit, ci cel mult OFFER_STALE_DAYS zile de la ultima
            # citire. Seria "emag", emag_seen si emag_no raman neatinse; un card vandut de eMAG o readuce.
            stale = (now - timedelta(days=OFFER_STALE_DAYS)).strftime("%Y-%m-%d")
            dropped = 0
            for it in items:
                p = prods.get(it["pnk"], {})
                if it["pnk"] not in emag_prices and p.get("emag_listed") and str(p.get("emag_seen") or "") < stale:
                    del p["emag_listed"]
                    dropped += 1
            if dropped:
                print(f"  oferte eMAG secundare neconfirmate de peste {OFFER_STALE_DAYS} zile, nu mai sunt socotite curente: {dropped}")
    doc["updated"] = now.strftime("%Y-%m-%d %H:%M")
    doc["complete"] = complete
    # stergerea vine ultima: doar dupa ce toata cautarea a fost citita cu succes
    pruned = prune(doc, was_gone, cfg, now) if emag_only else []
    offers = sum(1 for p in doc["products"].values() if p.get("listed") and p.get("emag_listed"))
    print(f"  total {len(items)} | noi {added} | pret schimbat {changed} | nevazute, pastrate {kept} | disparute {gone}"
          + (f" | sterse {len(pruned)} | cu oferta eMAG {offers}" if emag_only else "")
          + ("" if complete else " | listare partiala"))
    return pruned


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
        except Exception:
            pass
    ap = argparse.ArgumentParser(description="Tracker de preturi eMAG")
    ap.add_argument("--only", help="ruleaza doar cautarea cu acest id")
    ap.add_argument("--specs", type=int, help="cate pagini de specificatii sa descarce per cautare (implicit din config)")
    ap.add_argument("--no-listing", action="store_true", help="nu reciti listarile, doar specificatii")
    args = ap.parse_args()

    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    delay = float(cfg.get("delay_seconds", 2))
    spec_budget = args.specs if args.specs is not None else int(cfg.get("max_spec_fetches_per_search", 40))
    offer_budget = int(cfg.get("max_emag_offer_fetches_per_search", 60))
    emag_only = bool(cfg.get("emag_only"))      # doar produsele pe care le vinde eMAG (vezi read_emag_only)
    DATA.mkdir(exist_ok=True)
    clean_tmp(DATA)
    try:
        old_index = load(DATA / "index.json")
    except ValueError as e:
        print(f"ATENTIE: {e}; il refac din fisierele de date", file=sys.stderr)
        old_index = {}
    old_entries = {e.get("id"): e for e in old_index.get("searches", []) if isinstance(e, dict)}

    index = []
    counts: dict[str, tuple[int, int]] = {}     # per cautare: (produse listate, din ele cu oferta eMAG)
    failed = 0
    blocked = False
    stamps = []                 # "updated" al cautarilor citite cu succes in aceasta rulare
    for s in cfg["searches"]:
        path = DATA / f"{s['id']}.json"
        try:
            doc = load(path)
        except ValueError as e:
            # nu il suprascriem cu un document gol: ramane cum e pana il repara cineva (ex. git checkout)
            print(f"[{s['id']}] FISIER STRICAT, sar peste aceasta cautare: {e}", file=sys.stderr)
            failed += 1
            if s["id"] in old_entries:
                index.append(old_entries[s["id"]])
            continue
        doc.update(id=s["id"], name=s["name"], category=s.get("category"), url=s["url"])
        run = not args.only or args.only == s["id"]
        now = ro_now()          # ziua se ia pe fiecare cautare: o rulare care trece de miezul noptii nu stampileaza gresit
        today = now.strftime("%Y-%m-%d")
        pending_specs: dict[str, dict] = {}
        pruned: list[str] = []  # produse sterse din document in aceasta rulare (emag_only)
        broken = False          # cautarea a esuat in aceasta rulare: fisierul ei ramane exact cum era
        if run and not args.no_listing and not blocked:
            print(f"[{s['id']}] {s['name']}")
            work = copy.deepcopy(doc)       # documentul se inlocuieste doar daca toata cautarea a reusit
            try:
                pruned = read_search(s, work, cfg, delay, offer_budget, pending_specs, now)
                doc = work
                stamps.append(doc["updated"])
            except Blocked as e:
                print(f"  BLOCAT: {e}", file=sys.stderr)
                blocked = broken = True
                failed += 1
            except Exception as e:  # o cautare stricata nu le opreste pe celelalte
                print(f"  EROARE: {e} (datele acestei cautari raman cum erau)", file=sys.stderr)
                broken = True
                failed += 1
            time.sleep(delay)

        # specificatii pentru produsele noi (o singura data per produs; paginile fara tabel se reincearca rar)
        cat = s.get("category")
        spec_path = DATA / "specs" / f"{s['id']}.json"
        cache: dict | None = {}
        tried: dict = {}
        if cat in SPEC_CATS:
            try:
                cache, tried = load_specs(spec_path)
            except ValueError as e:
                print(f"[{s['id']}] FISIER STRICAT, nu citesc si nu scriu specificatii: {e}", file=sys.stderr)
                failed += 1
                cache = None
        if cache is not None and cat in SPEC_CATS:
            before = (json.dumps(cache, sort_keys=True), json.dumps(tried, sort_keys=True))
            for pnk, specs in pending_specs.items():        # pagini de produs valide, citite pentru oferta eMAG
                if pnk not in cache or (specs and not cache[pnk]):
                    cache[pnk] = specs
                    if not specs:
                        tried[pnk] = today
            for pnk in pruned:                              # produsul a fost sters: nu-i mai tinem nici specificatiile
                cache.pop(pnk, None)
                tried.pop(pnk, None)
            if run and not blocked:
                retry = (now - timedelta(days=SPEC_RETRY_DAYS)).strftime("%Y-%m-%d")
                # emag_only: specificatii doar pentru produsele care au oferta eMAG acum
                listed = [(pnk, p) for pnk, p in doc.get("products", {}).items() if p.get("listed") and p.get("url")
                          and (p.get("emag_listed") or not emag_only)]
                todo = [x for x in listed if x[0] not in cache] \
                    + [x for x in listed if cache.get(x[0]) == {} and tried.get(x[0], "") < retry]
                done = 0
                for pnk, p in todo[:spec_budget]:
                    try:
                        page = fetch(p["url"])
                        if not is_product_page(page):
                            if looks_blocked(page):
                                raise Blocked(f"pagina de produs arata a verificare anti-robot: {p['url']}")
                            raise RuntimeError("nu e o pagina de produs")
                        cache[pnk] = parse_specs(page)
                        if not cache[pnk]:
                            tried[pnk] = today              # pagina buna, dar fara tabel: reincercam peste cateva zile
                        done += 1
                    except Blocked as e:
                        print(f"  BLOCAT la specificatii: {e}", file=sys.stderr)
                        blocked = True
                        break
                    except Exception as e:
                        print(f"  specificatii esuate pentru {p['name'][:50]}: {e}", file=sys.stderr)
                        if isinstance(e, urllib.error.HTTPError) and e.code in (404, 410):
                            cache[pnk], tried[pnk] = {}, today      # pagina nu mai exista: raspuns clar, nu o eroare de retea
                        # altfel (retea, timeout, pagina ciudata) nu tinem minte nimic: se reincearca la rularea urmatoare
                    time.sleep(delay)
                if todo:
                    print(f"  specificatii: {done} descarcate, {len(todo) - done} ramase")
            if before != (json.dumps(cache, sort_keys=True), json.dumps(tried, sort_keys=True)):
                dump_specs(spec_path, cache, tried)
        for pnk, p in doc.get("products", {}).items() if not broken else ():
            p.pop("specs_ok", None)
            if cat and (cache is not None or "attrs" not in p):     # fara cache citibil pastram atributele existente
                p["attrs"] = derive_attrs(cat, p["name"], (cache or {}).get(pnk, {}))

        if doc.get("products"):
            if not broken:
                dump(path, doc)
            entry = {
                "id": s["id"],
                "name": s["name"],
                "category": s.get("category"),
                "url": s["url"],
                "updated": doc.get("updated"),
                "count": 0,     # pus mai jos, cand se stie in ce fel sunt datele (vezi index_emag)
            }
            shown = [p for p in doc["products"].values() if p.get("listed")]
            counts[s["id"]] = (len(shown), sum(1 for p in shown if p.get("emag_listed")))
            if "complete" in doc:
                entry["complete"] = doc["complete"]
            index.append(entry)

    # "generated" = ultima citire reusita de preturi; nu se schimba cand nu s-a citit nicio listare
    # (--no-listing, totul blocat sau fara retea)
    generated = max(stamps) if stamps else old_index.get("generated") \
        or max((i.get("updated") or "" for i in index), default="")
    # la fel si felul datelor: "emag_only" si ce numara "count" se schimba doar cand rularea a citit macar o listare;
    # altfel index.json ramane in felul ultimei citiri (fara index vechi citibil: felul din config)
    index_emag = emag_only if stamps or not old_index else old_index.get("emag_only") is True
    for entry in index:
        if entry.get("id") in counts:
            # cate produse arata aplicatia: in modul emag_only doar cele listate care au oferta eMAG
            entry["count"] = counts[entry["id"]][index_emag]
    if index:
        write_atomic(DATA / "index.json",
                     json.dumps({"generated": generated, **({"emag_only": True} if index_emag else {}), "searches": index},
                                ensure_ascii=False, indent=1) + "\n")
    if blocked:
        print("eMAG a blocat cererile de pe aceasta adresa. "
              + (f"{len(stamps)} cautari au fost salvate inainte de blocare; restul au ramas neschimbate."
                 if stamps else "Nimic de actualizat."), file=sys.stderr)
        return 2
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
