"""Tracker de preturi eMAG.

Citeste cautarile din config.json, descarca paginile de listare, tine istoricul
preturilor in data/<id>.json si extrage atributele de compatibilitate
(socket, DDR, format, putere...) din titlu + specificatiile produsului.

Foloseste doar biblioteca standard. Rulare:  python tracker/scrape.py
"""
from __future__ import annotations

import argparse
import html
import json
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
RO_TZ = timezone(timedelta(hours=2))


class Blocked(Exception):
    """eMAG a refuzat cererea (403 / captcha). Nu incercam sa ocolim."""


# --------------------------------------------------------------------------- HTTP

def fetch(url: str) -> str:
    req = urllib.request.Request(
        url, headers={"User-Agent": UA, "Accept-Language": "ro-RO,ro;q=0.9"}
    )
    try:
        with urllib.request.urlopen(req, timeout=40) as resp:
            return resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 511):
            raise Blocked(f"HTTP {e.code} la {url}") from e
        raise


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


def scrape_search(search: dict, delay: float) -> list[dict]:
    items: dict[str, dict] = {}
    for n in range(1, int(search.get("max_pages", 5)) + 1):
        url = page_url(search["url"], n)
        page = fetch(url)
        found = parse_listing(page)
        if not found:
            if n == 1 and "captcha" in page.lower():
                raise Blocked(f"captcha / pagina fara produse la {url}")
            break
        new = [p for p in found if p["pnk"] not in items]
        for p in new:
            items[p["pnk"]] = p
        print(f"  pagina {n}: {len(found)} produse ({len(new)} noi)")
        if not new or f'data-page="{n + 1}"' not in page:
            break
        time.sleep(delay)
    return list(items.values())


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


def norm_sockets(text: str) -> list[str]:
    t = text.upper()
    found = set(re.findall(r"\bAM[45]\b", t))
    for num in re.findall(r"(?:LGA|SOCKET|FCLGA|\b)\s*(1150|1151|1155|1156|1200|1700|1851|2011|2066)\b", t):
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
    if re.search(r"CORE\s+ULTRA\s+\d\s+2\d\d", n):
        return "LGA1851"
    m = re.search(r"I[3579]-(\d{2})\d{3}", n)
    if m:
        gen = int(m.group(1))
        if gen in (12, 13, 14):
            return "LGA1700"
        if gen in (10, 11):
            return "LGA1200"
    return None


def first_num(text: str | None) -> float | None:
    if not text:
        return None
    m = re.search(r"(\d+(?:[.,]\d+)?)", text)
    return float(m.group(1).replace(",", ".")) if m else None


def form_factors(text: str) -> list[str]:
    t = text.upper().replace("MICRO ATX", "MATX").replace("MICRO-ATX", "MATX")
    t = t.replace("MICROATX", "MATX").replace("M-ATX", "MATX").replace("ΜATX", "MATX")
    t = t.replace("MINI ITX", "ITX").replace("MINI-ITX", "ITX")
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
        r"\b(RTX|GTX|RX|ARC)\s*([AB])?\s?(\d{3,4})(\s*TI)?(\s*SUPER)?(\s*XTX|\s*XT)?",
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
        socks = norm_sockets(s.get("Socket", "")) or norm_sockets(name)
        sock = socks[0] if socks else cpu_socket_from_model(name)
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
        if "FARA VIDEO" in n or re.search(r"I[3579]-\d{4,5}K?F\b", n):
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
        ddr = re.findall(r"DDR\s?([345])", name.upper()) or re.findall(
            r"DDR\s?([345])", " ".join(v for k, v in s.items() if "memorie" in k.lower()).upper()
        )
        if ddr:
            a["ddr"] = int(ddr[0])
        elif sock in ("AM5", "LGA1851"):
            a["ddr"] = 5
        elif sock in ("AM4", "LGA1200"):
            a["ddr"] = 4
        ff = form_factors(s.get("Format", "")) or form_factors(name)
        if ff:
            a["form"] = ff[0]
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
        ddr = re.findall(r"DDR\s?([2345])", (s.get("Tip memorie", "") + " " + name).upper()) \
            or re.findall(r"\bPC([2345])L?-?\d", name.upper())
        if ddr:
            a["ddr"] = int(ddr[0])
        gbs = [int(x) for x in re.findall(r"(\d+)\s*GB", name, re.I)]
        kit = re.search(r"(\d)\s*x\s*(\d+)\s*GB", name, re.I)
        if kit:
            gbs.append(int(kit.group(1)) * int(kit.group(2)))
            a["kit"] = f"{kit.group(1)} x {kit.group(2)} GB"
        if gbs:
            a["gb"] = max(gbs)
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
        mem = re.search(r"(\d+)\s*GB", name, re.I)
        if mem:
            a["gb"] = int(mem.group(1))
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
    elif category == "psu":
        w = first_num(s.get("Putere sursa (W)"))
        if not w:
            m = re.search(r"(\d{3,4})\s*W(?:att)?\b", name, re.I)
            w = float(m.group(1)) if m else None
        if w:
            a["watts"] = int(w)
        cert = re.search(r"(?:80\s*PLUS|80\+|Cybenetics)\s*(Bronze|Silver|Gold|Platinum|Titanium|White|Standard)", both, re.I)
        if cert:
            a["cert"] = cert.group(1).title()
        if s.get("Sursa modulara", "").lower().startswith("da") or re.search(r"modular", name, re.I):
            a["modular"] = True
        ff = form_factors(s.get("Format", ""))
        if "SFX" in (s.get("Format", "") + name).upper():
            a["form"] = "SFX"
        elif ff:
            a["form"] = ff[-1]
    elif category == "case":
        ff = form_factors(s.get("Format", "") + " " + name)
        if ff:
            a["forms"] = ff
        for k, v in s.items():
            kl = k.lower()
            if "placa video" in kl and ("lungime" in kl or "maxim" in kl):
                w = first_num(v)
                if w and 150 <= w <= 600:
                    a["gpu_max"] = int(w)
        if "cu sursa" in name.lower():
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
            dims = [float(x.replace(",", ".")) for x in re.findall(r"\d+(?:[.,]\d+)?", s.get("Dimensiuni (W x D x H mm)", ""))]
            if len(dims) >= 3 and 20 <= dims[2] <= 200:
                a["height"] = round(dims[2])
                h = a["height"]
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
        m = re.search(r"(\d+(?:[.,]\d+)?)\s*(TB|GB)\b", name, re.I)
        if m:
            v = float(m.group(1).replace(",", "."))
            a["gb"] = int(v * 1000) if m.group(2).upper() == "TB" else int(v)
    elif category == "fan":
        m = re.search(r"\b(80|92|120|140|200)\s*mm", name, re.I) or re.search(r"(?<!\d)(120|140)(?!\d)", name)
        if m:
            a["size"] = int(m.group(1))
        m = re.search(r"(?:set|kit|pachet)\s*(?:de\s*)?(\d)|(\d)\s*(?:x\s*1[24]0|buc|in\s*1|-?pack|ventilatoare)", name, re.I)
        n = int(next(g for g in m.groups() if g)) if m else 1
        a["pack"] = n if 1 <= n <= 9 else 1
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
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {}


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
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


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


def update_emag(doc: dict, emag_set: set[str], emag_prices: dict[str, float], checked: set[str], today: str) -> None:
    """Istoric separat pentru oferta eMAG: p["emag"] = [[data, pret]], p["emag_listed"] = are oferta acum.

    emag_set = produse livrate de eMAG (unele sunt vandute de altii si doar livrate de eMAG);
    checked = produse a caror pagina a fost citita azi; fara pret gasit => nu au oferta eMAG (p["emag_no"]).
    """
    for pnk, p in doc.get("products", {}).items():
        if pnk in emag_prices:
            add_point(p.setdefault("emag", []), today, emag_prices[pnk])
            p.pop("emag_no", None)
            p["emag_listed"] = True
            continue
        if pnk in checked:
            p["emag_no"] = today
        # necitit azi (limita de cereri sau verificat recent): pastram ce stiam
        keep = pnk in emag_set and pnk not in checked and "emag_no" not in p and bool(p.get("emag"))
        if keep:
            p["emag_listed"] = True
        else:
            p.pop("emag_listed", None)


def update_history(doc: dict, items: list[dict], today: str) -> tuple[int, int]:
    products = doc.setdefault("products", {})
    changed = added = 0
    seen = set()
    for it in items:
        seen.add(it["pnk"])
        p = products.get(it["pnk"])
        if p is None:
            p = products[it["pnk"]] = {"first_seen": today, "history": []}
            added += 1
        p.update(name=it["name"], url=it["url"], img=it["img"], last_seen=today, listed=True)
        if it.get("seller"):
            p["seller"] = it["seller"]   # cine vinde oferta afisata (pretul e al acestui vanzator)
        if add_point(p["history"], today, it["price"]):
            changed += 1
    for pnk, p in products.items():
        if pnk not in seen:
            p["listed"] = False
    return added, changed


# --------------------------------------------------------------------------- main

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
    now = datetime.now(RO_TZ)
    today = now.strftime("%Y-%m-%d")
    DATA.mkdir(exist_ok=True)

    index = []
    failed = 0
    blocked = False
    for s in cfg["searches"]:
        path = DATA / f"{s['id']}.json"
        doc = load(path)
        doc.update(id=s["id"], name=s["name"], category=s.get("category"), url=s["url"])
        run = not args.only or args.only == s["id"]
        pending_specs: dict[str, dict] = {}
        if run and not args.no_listing and not blocked:
            print(f"[{s['id']}] {s['name']}")
            try:
                items = scrape_search(s, delay)
                if not items:
                    raise RuntimeError("niciun produs gasit")
                # a doua trecere: produsele care au si oferta eMAG
                emag_set, emag_prices, eurl = set(), {}, emag_url(s["url"])
                if eurl:
                    time.sleep(delay)
                    eitems = scrape_search({**s, "url": eurl}, delay)
                    share = sum(1 for it in eitems if it["seller"] == "eMAG") / max(1, len(eitems))
                    if eitems and share < 0.5:
                        print("  filtrul eMAG pare ignorat de site; sar peste preturile eMAG", file=sys.stderr)
                    else:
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
                added, changed = update_history(doc, items, today)
                # pretul eMAG cand oferta afisata e a altui vanzator: din pagina produsului
                # cele fara oferta eMAG la ultima verificare se recitesc doar o data pe saptamana
                recent = (now - timedelta(days=7)).strftime("%Y-%m-%d")
                prods = doc.get("products", {})
                todo = [it for it in items if it["pnk"] in emag_set and it["pnk"] not in emag_prices
                        and prods.get(it["pnk"], {}).get("emag_no", "") < recent]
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
                    checked.add(it["pnk"])
                    price = parse_emag_offer(page)
                    if price:
                        emag_prices[it["pnk"]] = price
                    if s.get("category") in SPEC_CATS:
                        pending_specs[it["pnk"]] = parse_specs(page)   # tot am pagina, iau si specificatiile
                if todo:
                    print(f"  vandute de altii, verificate pentru oferta eMAG: {len(checked)} (gasite {sum(1 for it in todo if it['pnk'] in emag_prices)}, ramase {len(todo) - len(checked)})")
                update_emag(doc, emag_set, emag_prices, checked, today)
                doc["updated"] = now.strftime("%Y-%m-%d %H:%M")
                print(f"  total {len(items)} | noi {added} | pret schimbat {changed}")
            except Blocked as e:
                print(f"  BLOCAT: {e}", file=sys.stderr)
                blocked = True
                failed += 1
            except Exception as e:  # o cautare stricata nu le opreste pe celelalte
                print(f"  EROARE: {e}", file=sys.stderr)
                failed += 1
            time.sleep(delay)

        # specificatii pentru produsele noi (o singura data per produs)
        cat = s.get("category")
        spec_path = DATA / "specs" / f"{s['id']}.json"
        cache = load(spec_path) if cat in SPEC_CATS else {}
        fresh = {k: v for k, v in pending_specs.items() if k not in cache}
        cache.update(fresh)
        if run and cat in SPEC_CATS and not blocked:
            todo = [
                (pnk, p) for pnk, p in doc.get("products", {}).items()
                if p.get("listed") and pnk not in cache and p.get("url")
            ]
            done = len(fresh)
            for pnk, p in todo[:spec_budget]:
                try:
                    cache[pnk] = parse_specs(fetch(p["url"]))
                    done += 1
                except Blocked as e:
                    print(f"  BLOCAT la specificatii: {e}", file=sys.stderr)
                    blocked = True
                    break
                except Exception as e:
                    print(f"  specificatii esuate pentru {p['name'][:50]}: {e}", file=sys.stderr)
                    cache[pnk] = {}
                time.sleep(delay)
            if todo:
                print(f"  specificatii: {done} descarcate, {len(todo) - done} ramase")
            if done:
                spec_path.parent.mkdir(exist_ok=True)
                spec_path.write_text(
                    "{\n" + ",\n".join(
                        f" {json.dumps(k)}: " + json.dumps(cache[k], ensure_ascii=False, separators=(",", ":"))
                        for k in sorted(cache)
                    ) + "\n}\n", encoding="utf-8", newline="\n")
        for pnk, p in doc.get("products", {}).items():
            p.pop("specs_ok", None)
            if cat:
                p["attrs"] = derive_attrs(cat, p["name"], cache.get(pnk, {}))

        if doc.get("products"):
            dump(path, doc)
            index.append(
                {
                    "id": s["id"],
                    "name": s["name"],
                    "category": s.get("category"),
                    "url": s["url"],
                    "updated": doc.get("updated"),
                    "count": sum(1 for p in doc["products"].values() if p.get("listed")),
                }
            )

    if blocked and not any(i.get("updated", "").startswith(today) for i in index):
        print("eMAG a blocat cererile de pe aceasta adresa. Nimic de actualizat.", file=sys.stderr)
        return 2
    (DATA / "index.json").write_text(
        json.dumps({"generated": now.strftime("%Y-%m-%d %H:%M"), "searches": index},
                   ensure_ascii=False, indent=1) + "\n",
        encoding="utf-8", newline="\n",
    )
    if blocked:
        print("eMAG a blocat cererile de pe aceasta adresa. Datele existente au ramas neschimbate.", file=sys.stderr)
        return 2
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
