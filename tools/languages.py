#!/usr/bin/env python3
"""Builds the website in every language DuoBook speaks.

The English pages (index.html, mac/, web/, support/, router/, privacy/) are the source: edit those.
tools/i18n/<language>.json has each language's words, by the English text. Then run

    python3 tools/languages.py            # writes fr/, de/, ja/ … and sitemap.xml
    python3 tools/languages.py --missing  # only lists English text a language doesn't have yet

In the texts, markup is short: *bold*, _italic_, `code`, {link}, ~color~ and | for a new line. A link
or bold word keeps the address or tag it has in English, in the same order.
"""
import html, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://getduobook.com/"
PAGES = {"": ("1.0", "2026-12-17"), "mac/": ("0.9", "2026-12-19"), "web/": ("0.8", "2026-12-17"),
         "support/": ("0.7", "2026-12-17"), "router/": ("0.5", "2026-12-15"), "privacy/": ("0.3", "2026-12-17")}
# folder: (language tag, its own name)
LANGUAGES = {"": ("en", "English"), "fr/": ("fr", "Français"), "fr-ca/": ("fr-CA", "Français (Canada)"), "es/": ("es", "Español"),
             "de/": ("de", "Deutsch"), "it/": ("it", "Italiano"), "pt-br/": ("pt-BR", "Português (Brasil)"), "nl/": ("nl", "Nederlands"),
             "sv/": ("sv", "Svenska"), "pl/": ("pl", "Polski"), "tr/": ("tr", "Türkçe"), "ru/": ("ru", "Русский"),
             "ar/": ("ar", "العربية"), "he/": ("he", "עברית"), "ja/": ("ja", "日本語"), "ko/": ("ko", "한국어"),
             "zh-hans/": ("zh-Hans", "简体中文"), "zh-hant/": ("zh-Hant", "繁體中文")}
RTL = {"ar", "he"}
MARK = {"strong": "*", "b": "*", "em": "_", "code": "`", "span": "~"}
TOKEN = re.compile(r"(<!--.*?-->|<script\b.*?</script>|<[^>]+>)", re.S)
ATTR = re.compile(r'\b(alt|aria-label|placeholder|title|data-year)="([^"]*)"')
META = re.compile(r'<meta (?:name|property)="(?:description|og:title|og:description)" content="([^"]*)"')


def words(text):
    return re.search(r"[^\W\d_]", text) is not None


def is_inline(token):
    m = re.match(r"</?(\w+)", token)
    if not m: return False
    name = m.group(1)
    if name == "span": return token == "</span>" or 'class="grad"' in token
    return name in ("a", "strong", "b", "em", "code", "br")


def balanced(run):
    """Drops tags at the ends whose partner is outside the run, and tags that wrap all of it."""
    run = list(run)
    while True:
        while run and not run[0].strip(): run.pop(0)
        while run and not run[-1].strip(): run.pop()
        if not run: return run, 0
        stack, pairs = [], {}
        for i, token in enumerate(run):
            if token.startswith("</"):
                if stack: j = stack.pop(); pairs[j] = i; pairs[i] = j
            elif token.startswith("<") and not token.startswith("<br"): stack.append(i)
        if run[0].startswith("<") and not run[0].startswith("<br") and pairs.get(0) in (None, len(run) - 1):
            if pairs.get(0) is not None: run.pop()
            run.pop(0); continue
        if run[-1].startswith("</") and pairs.get(len(run) - 1) is None: run.pop(); continue
        return run, 1


def split_links(run):
    """Links side by side (a footer, buttons) are texts of their own."""
    depth, outside = 0, ""
    for token in run:
        if re.match(r"<a\b", token): depth += 1
        elif token == "</a>": depth -= 1
        elif depth == 0 and not token.startswith("<"): outside += token
    if words(outside) or sum(bool(re.match(r"<a\b", x)) for x in run) < 2: return [run]
    parts, part = [], []
    for token in run:
        part.append(token)
        if token == "</a>": parts.append(part); part = []
    if part: parts.append(part)  # what closes after the last link
    return parts


def to_text(run):
    out, tags, stack = "", [], []
    for token in run:
        m = re.match(r"<(/?)(\w+)", token)
        if not m: out += html.unescape(token); continue
        if m.group(2) == "br": out += "|"; continue
        if m.group(2) == "span" and not m.group(1) and 'class="grad"' not in token: continue
        if m.group(2) == "a": out += "}" if m.group(1) else "{"
        else: out += MARK[m.group(2)]
        if not m.group(1): tags.append((("{" if m.group(2) == "a" else MARK[m.group(2)]), token, m.group(2)))
    return re.sub(r"\s*\|\s*", "|", re.sub(r"\s+", " ", out)).strip(), tags


def to_html(text, tags, where):
    """Puts the English tags back around a translation."""
    left = {}
    for mark, token, name in tags: left.setdefault(mark, []).append((token, name))
    out, opened = "", {}
    for ch in text:
        mark = "{" if ch == "}" else ch
        if ch == "|": out += "<br>" if out[-1:] in "、。，：" else " <br>"  # a space, for where the pages don't break the line
        elif mark in "*_`~{" and (mark in left or mark in opened):
            if mark in opened: out += f"</{opened.pop(mark)}>"
            else:
                assert left[mark], f"{where}: too many {mark} in {text!r}"
                token, name = left[mark].pop(0); opened[mark] = name; out += token
        else: out += html.escape(ch, quote=False)
    assert not opened and not any(left.values()), f"{where}: markup doesn't match in {text!r}"
    return out


def pieces(source):
    """The page as a list: plain strings, and (tokens) for each text to translate."""
    out, run = [], []
    def flush():
        nonlocal run
        if words("".join(x for x in run if not x.startswith("<"))):
            for part in split_links(run):
                inner, ok = balanced(part)
                if inner and words("".join(x for x in inner if not x.startswith("<"))):
                    i = next(k for k in range(len(part)) if part[k:k + len(inner)] == inner)
                    out.extend(part[:i]); out.append(tuple(inner)); out.extend(part[i + len(inner):])
                else: out.extend(part)
        else: out.extend(run)
        run = []
    for token in TOKEN.split(source):
        if not token: continue
        if not token.startswith("<") or is_inline(token): run.append(token)
        else: flush(); out.append(token)
    flush()
    return out


def english(page):
    source = (ROOT / page / "index.html").read_text()
    return re.sub(r"\n?[ \t]*<!-- languages -->.*?<!-- /languages -->", "", source, flags=re.S)


def messages():
    """The browser page's own messages: every t("…") in its scripts."""
    found = []
    for f in ("web/app.js", "web/duobook.js"):
        found += [json.loads(m) for m in re.findall(r'\bt\(("(?:[^"\\]|\\.)*")', (ROOT / f).read_text())]
    return list(dict.fromkeys(found))


def without_english_only(source):
    return re.sub(r"<!-- english only: (.*?) -->.*?<!-- /english only -->", r"\1", source, flags=re.S)


def texts():
    """Every English text, in the order the pages show them."""
    found = []
    for page in PAGES:
        source = without_english_only(english(page))
        found += [html.unescape(x) for x in META.findall(source)]
        for piece in pieces(source):
            if isinstance(piece, tuple): found.append(to_text(piece)[0])
            elif piece.startswith("<") and not piece.startswith(("<script", "<!--", "<meta")):
                found += [html.unescape(v) for _, v in ATTR.findall(piece) if words(v)]
        found += re.findall(r'"description": "(.*?)"', source)
    return list(dict.fromkeys(found + messages()))


# The same in every language.
SAME = {"DuoBook", "DuoBook Host.", "Instagram", "support@getduobook.com", "© 2026 Mehdi Chitsaz", "MacBook Pro", "MacBook Neo", "iMac G4", "iBook", "iMac G3",
        "PowerBook", "Macintosh", "Apple IIe", "DuoBook Anywhere", "DuoBook: MacBook Pro", "Apple AirPort", "eero", "Google Nest Wifi, Google Wifi",
        "NETGEAR (Nighthawk, Orbi)", "TP-Link (Archer, Deco)", "ASUS", "Linksys", "FRITZ!Box", "Xfinity, Rogers Ignite, Vidéotron Helix, Shaw", "Bell Home Hub",
        "Ubiquiti UniFi (Dream Machine, Dream Router, Cloud Gateway)", "esc", "tab", "⌘ tab", "⌘ space", "60 fps", "30 fps"}


def head(page, folder, up):
    lines = [f'  <link rel="alternate" hreflang="{tag}" href="{SITE}{f}{page}">' for f, (tag, _) in LANGUAGES.items()]
    lines.append(f'  <link rel="alternate" hreflang="x-default" href="{SITE}{page}">')
    lines.append(f'  <script src="{up}lang.js" data-page="{page}"{"" if folder else " data-choose"}></script>')
    return "\n  <!-- languages -->\n" + "\n".join(lines) + "\n  <!-- /languages -->"


def picker(page, folder, up):
    links = "".join(f'<a href="{up}{f}{page}" lang="{tag}" hreflang="{tag}" data-language="{f.rstrip("/") or "en"}"{" aria-current=" + chr(34) + "true" + chr(34) if f == folder else ""}>{name}</a>'
                    for f, (tag, name) in LANGUAGES.items()).replace('href=""', 'href="./"')
    return f'\n    <!-- languages --><p class="languages">{links}</p><!-- /languages -->'


def build(page, folder, table, missing):
    tag, _ = LANGUAGES[folder]
    source = english(page)
    depth = page.count("/") + folder.count("/")
    up = "../" * depth
    def say(text):
        if text in table: return table[text]
        if folder and text not in SAME: missing.append(text)
        return text
    if folder:
        source = without_english_only(source)
        out = []
        for piece in pieces(source):
            if isinstance(piece, tuple):
                text, tags = to_text(piece)
                out.append(to_html(say(text), tags, f"{tag} {page}") if table.get(text, text) != text else "".join(piece))
            elif piece.startswith("<") and not piece.startswith(("<script", "<!--")):
                piece = META.sub(lambda m: m.group(0).replace(m.group(1), html.escape(say(html.unescape(m.group(1))))), piece)
                out.append(ATTR.sub(lambda m: f'{m.group(1)}="{html.escape(say(html.unescape(m.group(2))))}"' if words(m.group(2)) else m.group(0), piece))
            else: out.append(piece)
        source = "".join(out)
        source = re.sub(r'"description": "(.*?)"', lambda m: f'"description": {json.dumps(say(m.group(1)), ensure_ascii=False)}', source)
        source = source.replace('<html lang="en">', f'<html lang="{tag}"' + (' dir="rtl">' if tag in RTL else ">"))
        # Links between pages stay in this language; everything shared is at the root.
        was = "../" * page.count("/")
        shared = r"(?:assets/|downloads/|styles\.css|home\.css|site\.js|home\.js)"
        source = re.sub(rf'(href|src)="{re.escape(was)}({shared})', rf'\1="{up}\2', source)
        source = re.sub(r'(href|src)="(web\.css|app\.js)"', rf'\1="{up}{page}\2"', source)
        for kind in ('<link rel="canonical" href="', '<meta property="og:url" content="', '"url": "'):
            source = source.replace(f"{kind}{SITE}{page}\"", f"{kind}{SITE}{folder}{page}\"")
        if page == "web/":
            said = {m: say(m) for m in messages()}
            source = source.replace('  <script type="module"', f'  <script type="application/json" id="words">{json.dumps(said, ensure_ascii=False)}</script>\n  <script type="module"')
    if page == "support/": source = faq(source)
    source = source.replace('<link rel="stylesheet"', '<link rel="stylesheet"', 1)
    source = re.sub(r'(  <link rel="canonical"[^\n]*)', lambda m: m.group(1) + head(page, folder, up), source, count=1)
    if "<!-- language links -->" in source: source = source.replace("<!-- language links -->", "<!-- language links -->" + picker(page, folder, up))
    else: source = source.replace("\n  </footer>", picker(page, folder, up) + "\n  </footer>")
    target = ROOT / folder / page / "index.html"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(source)


def faq(source):
    """The questions for search engines, from the page's own questions."""
    def plain(x): return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", x))).strip().replace(" .", ".").replace(" ,", ",").replace(" )", ")").replace("( ", "(").replace(" ;", ";")
    items = [{"@type": "Question", "name": plain(q), "acceptedAnswer": {"@type": "Answer", "text": plain(a)}}
             for q, a in re.findall(r"<details[^>]*><summary>(.*?)</summary>(.*?)</details>", source, flags=re.S)]
    data = json.dumps({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": items}, ensure_ascii=False, indent=2)
    return re.sub(r'(<script type="application/ld\+json">).*?(</script>)', lambda m: f"{m.group(1)}\n{data}\n  {m.group(2)}", source, flags=re.S)


def sitemap():
    out = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">']
    for page, (priority, day) in PAGES.items():
        links = "".join(f'<xhtml:link rel="alternate" hreflang="{tag}" href="{SITE}{f}{page}"/>' for f, (tag, _) in LANGUAGES.items())
        links += f'<xhtml:link rel="alternate" hreflang="x-default" href="{SITE}{page}"/>'
        out += [f"  <url><loc>{SITE}{f}{page}</loc><lastmod>{day}</lastmod><priority>{priority}</priority>{links}</url>" for f in LANGUAGES]
    (ROOT / "sitemap.xml").write_text("\n".join(out + ["</urlset>", ""]))


if __name__ == "__main__":
    bad = False
    for folder, (tag, name) in LANGUAGES.items():
        file = ROOT / "tools/i18n" / f"{tag}.json"
        table = json.loads(file.read_text()) if file.exists() else {}
        missing = [x for x in texts() if x not in table and x not in SAME] if folder else []
        if missing:
            bad = True
            print(f"{name}: {len(missing)} texts missing, for example {missing[0][:70]!r}")
        if "--missing" in sys.argv: continue
        for page in PAGES: build(page, folder, table, [])
    if "--missing" not in sys.argv: sitemap()
    sys.exit(bad)
