#!/usr/bin/env python3
"""Offline checks for nickrae.net. Run: python3 scripts/check_site.py

Uses only Python's standard library. Checks source integrity, not remote HTTP,
retailer availability, rendering, accessibility behavior, or email delivery.
Keep product identity in data/workbooks.json and intentional route exceptions
below explicit; do not silence missing files with a broad allowlist.
"""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import date
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urljoin, urlsplit
import xml.etree.ElementTree as ET

ORIGIN = "https://nickrae.net"
LOCAL_HOSTS = {"nickrae.net", "www.nickrae.net"}
INTERNAL_DIRS = {"scripts", "data", "sketches", "node_modules", "_site"}
VERIFICATION_FILES = {"google4fe268415010cf4b.html"}
REDIRECTS = {
    "blog/blog-trajectory-learning.html": ORIGIN + "/blog/self-improving-ai-agents.html",
    "blog/openclaw-setup.html": ORIGIN + "/blog/blog-openclaw-setup.html",
    "inflection/index.html": ORIGIN + "/inflection-point/",
    "ir-tt/index.html": "https://www.amazon.com/dp/B0GQLQYLDN?maas=maas_adg_4DA638ACC3FBFCB365161D7A5E7EA9B6_afap_abs&ref_=aa_maas&tag=maas",
    "ir-x/index.html": "https://www.amazon.com/dp/B0GQLQYLDN?maas=maas_adg_D01D66933CF6DE5D2B76D519FB9A4869_afap_abs&ref_=aa_maas&tag=maas",
}
# Local copies of policies maintained on the product's own site.
EXTERNAL_CANONICALS = {
    "feedfare/privacy.html": "https://feedfare.app/privacy-policy.html",
    "feedfare/terms.html": "https://feedfare.app/terms.html",
}
KIT_UID = "899d974875"
KIT_FORM = f"https://nick-rae.kit.com/{KIT_UID}"
KIT_SCRIPT = KIT_FORM + "/index.js"
KIT_HTML_SCRIPT = "https://f.convertkit.com/ckjs/ck.5.js"
KIT_ACTION = "https://app.kit.com/forms/10042240/subscriptions"
KIT_PAGES = {
    "index.html", "aviation-workbooks/index.html",
    "aviation-workbooks/private-pilot/index.html",
    "blog/checkride-prep-guide.html", "blog/student-pilot-apps-2026.html",
}
FLIGHT_STORIES_STORE = "https://apps.apple.com/us/app/flight-stories/id6818369140"
WORKBOOK_IDS = {"ppl", "instrument", "commercial", "multi-engine", "vfr-radio"}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
CSS_URL = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.I | re.S)
CSS_IMPORT = re.compile(r"@import\s+['\"]([^'\"]+)['\"]", re.I)


@dataclass
class Element:
    tag: str
    attrs: dict
    line: int
    text: str = ""
    inside_signup: bool = False
    article_id: str = ""
    section_id: str = ""


class Page(HTMLParser):
    def __init__(self, path: Path, relative: str):
        super().__init__(convert_charrefs=True)
        self.path, self.relative = path, relative
        self.elements: list[Element] = []
        self.stack: list[Element] = []
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        signup = any("ppl-signup" in x.attrs.get("class", "").split() for x in self.stack)
        node = Element(tag, attrs, self.getpos()[0], inside_signup=signup)
        if tag in {"a", "h3", "article", "button", "form"}:
            node.article_id = next((x.attrs.get("id", "") for x in reversed(self.stack) if x.tag == "article"), "")
            node.section_id = next((x.attrs.get("id", "") for x in reversed(self.stack) if x.tag == "section"), "")
        self.elements.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        for node in self.stack:
            node.text += data

    def tags(self, tag):
        return [x for x in self.elements if x.tag == tag]

    def metas(self, name):
        return [x.attrs.get("content", "") for x in self.tags("meta") if x.attrs.get("name", "").lower() == name]

    @property
    def canonical(self):
        return [x.attrs.get("href", "") for x in self.tags("link") if "canonical" in x.attrs.get("rel", "").split()]

    @property
    def noindex(self):
        return any("noindex" in re.split(r"[\s,]+", s.lower()) for s in self.metas("robots"))

    @property
    def ids(self):
        return [x.attrs["id"] for x in self.elements if x.attrs.get("id")]

    @property
    def anchors(self):
        return self.tags("a")

    @property
    def refreshes(self):
        return [x for x in self.tags("meta") if x.attrs.get("http-equiv", "").lower() == "refresh"]

    @property
    def url(self):
        return page_url(self.relative)


def page_url(relative):
    return ORIGIN + "/" + (relative[:-10] if relative.endswith("index.html") else relative)


def public_path(path: Path, root: Path):
    parts = path.relative_to(root).parts
    return not any(p.startswith(".") or p in INTERNAL_DIRS for p in parts)


def srcset_urls(value):
    # Candidate URL plus optional width/density descriptors. Data URIs are
    # self-contained, so consume their comma as part of the first URL token.
    position = 0
    while position < len(value):
        while position < len(value) and (value[position].isspace() or value[position] == ","):
            position += 1
        start = position
        while position < len(value) and not value[position].isspace():
            position += 1
        url = value[start:position].rstrip(",")
        if url:
            yield url
        if position and value[position - 1] == ",":
            continue
        while position < len(value) and value[position] != ",":
            position += 1


def json_nodes(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from json_nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from json_nodes(child)


class Audit:
    def __init__(self, root):
        self.root = root.resolve()
        self.errors = []
        self.stats = Counter()
        self.pages = {}
        self.structured = {}
        self.ignored = []

    def error(self, source, message, line=None):
        location = f"{source}:{line}" if line else source
        self.errors.append(f"{location}: {message}")

    def target(self, absolute):
        path = unquote(urlsplit(absolute).path).lstrip("/")
        target = (self.root / path).resolve()
        if not target.is_relative_to(self.root) or not public_path(target, self.root):
            return None
        if target.is_dir():
            target /= "index.html"
        return target

    def check_url(self, raw, base, source, line=None, fragments=True):
        if not raw or raw.startswith(("data:", "mailto:", "tel:", "javascript:")):
            return
        try:
            absolute = urljoin(base, raw)
            parsed = urlsplit(absolute)
        except ValueError as exc:
            self.error(source, f"invalid URL {raw!r}: {exc}", line)
            return
        if parsed.hostname in ("ecfr.gov", "www.ecfr.gov") and parsed.path.startswith("/current/") and "/section-" in parsed.path:
            # Short section routes returned 503 in the normal browser even
            # when a cached web reader resolved them. Use the official full
            # hierarchy; source checks do not establish live HTTP availability.
            hierarchy = r"/current/title-[^/]+/chapter-[^/]+/subchapter-[^/]+/part-[^/]+/subpart-[^/]+/(?:subject-group-[^/]+/)?section-[^/]+"
            if not re.fullmatch(hierarchy, parsed.path):
                self.error(source, f"eCFR section link must use the verified full hierarchy: {raw!r}", line)
            self.stats["ecfr_section_links"] += 1
        if parsed.scheme not in ("http", "https") or parsed.hostname not in LOCAL_HOSTS:
            return
        self.stats["local_references"] += 1
        target = self.target(absolute)
        if target is None or not target.is_file():
            self.error(source, f"missing or non-public local target {raw!r}", line)
            return
        if parsed.fragment and fragments and target.suffix == ".html":
            page = self.pages.get(target)
            if page:
                fragment = unquote(parsed.fragment)
                names = [x.attrs.get("name") for x in page.anchors]
                if fragment not in page.ids and fragment not in names:
                    self.error(source, f"missing fragment in {raw!r}", line)
                self.stats["fragment_references"] += 1

    def check_css(self, text, base, source, line=None):
        for match in CSS_URL.finditer(text):
            self.check_url(match.group(2).strip(), base, source, line)
        for match in CSS_IMPORT.finditer(text):
            self.check_url(match.group(1), base, source, line)

    def load_pages(self):
        for path in sorted(self.root.rglob("*.html")):
            if not public_path(path, self.root):
                continue
            relative = path.relative_to(self.root).as_posix()
            if relative in VERIFICATION_FILES:
                expected = "google-site-verification: " + relative
                if path.read_text().strip() != expected:
                    self.error(relative, "verification file no longer matches its expected token")
                self.ignored.append(relative)
                continue
            try:
                self.pages[path.resolve()] = Page(path, relative)
            except (OSError, UnicodeError, ValueError) as exc:
                self.error(relative, f"HTML parse/read error: {exc}")
        self.stats["html_pages"] = len(self.pages)

    def check_pages(self):
        for page in self.pages.values():
            source = page.relative
            duplicate_ids = [name for name, count in Counter(page.ids).items() if count > 1]
            for name in duplicate_ids:
                self.error(source, f"duplicate id {name!r}")
            if page.tags("base"):
                self.error(source, "base elements require an explicit URL-resolution review")
            if source in REDIRECTS:
                destination = REDIRECTS[source]
                refresh = page.refreshes
                refresh_destination = None
                if len(refresh) == 1:
                    match = re.fullmatch(r"\s*0\s*;\s*url\s*=\s*(.+?)\s*", refresh[0].attrs.get("content", ""), re.I)
                    if match:
                        refresh_destination = urljoin(page.url, match.group(1).strip("\"'"))
                if refresh_destination != destination:
                    self.error(source, f"expected redirect to {destination}")
                if not page.noindex or page.canonical != [destination]:
                    self.error(source, "redirect must be noindex with its destination canonical")
                self.stats["intentional_redirects"] += 1
            elif page.refreshes:
                self.error(source, "undeclared refresh redirect; register its intentional destination")
            elif not page.noindex:
                expected = EXTERNAL_CANONICALS.get(source, page.url)
                if page.canonical != [expected]:
                    self.error(source, f"expected exactly one canonical {expected}")
                for tag in ("title", "h1", "main"):
                    elements = page.tags(tag)
                    if len(elements) != 1 or not elements[0].text.strip():
                        self.error(source, f"indexable page needs one nonempty {tag}")
                if len(page.metas("description")) != 1 or not page.metas("description")[0].strip():
                    self.error(source, "indexable page needs one nonempty meta description")
                for heading in [x for x in page.elements if re.fullmatch(r"h[1-6]", x.tag)]:
                    if not heading.text.strip():
                        self.error(source, f"empty {heading.tag}", heading.line)
                self.stats["indexable_pages"] += 1
            else:
                self.stats["noindex_pages"] += 1
            self.structured[source] = []
            for node in page.elements:
                for attribute in ("href", "src", "poster", "action", "formaction"):
                    if attribute in node.attrs:
                        self.check_url(node.attrs[attribute], page.url, source, node.line)
                if "srcset" in node.attrs:
                    for url in srcset_urls(node.attrs["srcset"]):
                        self.check_url(url, page.url, source, node.line)
                        self.stats["srcset_candidates"] += 1
                if "style" in node.attrs:
                    self.check_css(node.attrs["style"], page.url, source, node.line)
                if node.tag == "style":
                    self.check_css(node.text, page.url, source, node.line)
                if node.tag == "script" and not node.attrs.get("src"):
                    if re.search(r"addEventListener\(\s*['\"]click['\"]", node.text) and re.search(r"\bgtag\s*\(", node.text):
                        self.error(source, "inline analytics click handler duplicates shared assets/site.js tracking", node.line)
                if node.tag == "meta" and node.attrs.get("property", node.attrs.get("name", "")) in ("og:image", "twitter:image", "og:url"):
                    self.check_url(node.attrs.get("content"), page.url, source, node.line, fragments=False)
                if node.tag == "script" and node.attrs.get("type") == "application/ld+json":
                    try:
                        data = json.loads(node.text)
                    except json.JSONDecodeError as exc:
                        self.error(source, f"invalid JSON-LD: {exc}", node.line)
                        continue
                    if not isinstance(data, (dict, list)):
                        self.error(source, "JSON-LD must be an object or array", node.line)
                        continue
                    self.structured[source].extend(json_nodes(data))
                    self.stats["json_ld_blocks"] += 1
                    for record in json_nodes(data):
                        for key in ("@id", "url", "image", "contentUrl", "logo"):
                            values = record.get(key, [])
                            if isinstance(values, str):
                                values = [values]
                            if isinstance(values, list):
                                for value in values:
                                    if isinstance(value, str):
                                        self.check_url(value, page.url, source, node.line, fragments=False)
        for path in sorted(self.root.rglob("*.css")):
            if public_path(path, self.root):
                relative = path.relative_to(self.root).as_posix()
                self.check_css(path.read_text(), ORIGIN + "/" + relative, relative)
                self.stats["css_files"] += 1

    def check_sitemap(self):
        try:
            document = ET.parse(self.root / "sitemap.xml")
        except (OSError, ET.ParseError) as exc:
            self.error("sitemap.xml", str(exc))
            return
        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        urls = [node.text.strip() if node.text else "" for node in document.findall("s:url/s:loc", ns)]
        self.stats["sitemap_urls"] = len(urls)
        if not urls:
            self.error("sitemap.xml", "no sitemap URLs found")
        for url, count in Counter(urls).items():
            if count > 1:
                self.error("sitemap.xml", f"duplicate URL {url}")
            parsed = urlsplit(url)
            if parsed.scheme != "https" or parsed.netloc != "nickrae.net" or parsed.query or parsed.fragment:
                self.error("sitemap.xml", f"expected an absolute canonical URL, got {url!r}")
                continue
            target = self.target(url)
            if target is None or not target.is_file():
                self.error("sitemap.xml", f"missing/non-public target {url}")
                continue
            page = self.pages.get(target)
            if page:
                if page.noindex or page.relative in REDIRECTS or page.canonical != [url]:
                    self.error("sitemap.xml", f"non-canonical, noindex or redirect page listed: {url}")
            elif target.relative_to(self.root).as_posix() in VERIFICATION_FILES:
                self.error("sitemap.xml", "verification files do not belong in the sitemap")
        for page in self.pages.values():
            if not page.noindex and page.relative not in REDIRECTS and page.relative not in EXTERNAL_CANONICALS and page.url not in urls:
                self.error("sitemap.xml", f"indexable page absent: {page.url}")

    def check_home_excerpts(self, home, products):
        """Each cover works as a direct sample link without the optional reader."""
        volumes = [x for x in home.tags("li") if "volume" in x.attrs.get("class", "").split()]
        if len(volumes) != len(products):
            self.error(home.relative, "expected one reader entry per workbook")
            return
        def check_reader(page):
            scripts = [x.attrs.get("src", "").split("?")[0] for x in page.tags("script")]
            styles = [x.attrs.get("href", "").split("?")[0] for x in page.tags("link")]
            if (scripts.count("/assets/workbook-browser.js") != 1
                    or styles.count("/assets/css/workbook-reader.css") != 1
                    or sum(x.attrs.get("id") == "reader" for x in page.tags("dialog")) != 1
                    or sum("data-turn" in x.attrs for x in page.tags("button")) != 1):
                self.error(page.relative, "missing or duplicate workbook reader assets or controls")

        check_reader(home)
        # The dialog reuses the no-script shelf destinations for each paperback.
        # Refuse a missing, duplicated or cross-wired book before a local release.
        for product in products:
            links = [a.attrs.get("href") for a in home.anchors
                     if a.attrs.get("data-placement") == "home-finder-direct"
                     and a.attrs.get("data-product") == product.get("product")]
            if links != [f"https://www.amazon.com/dp/{product.get('pb')}"]:
                self.error(home.relative, f"incorrect shelf paperback for {product.get('slug')}")
            kindle = [a.attrs.get("href") for a in home.anchors
                      if a.attrs.get("data-placement") == "home-finder-kindle"
                      and a.attrs.get("data-product") == product.get("product") + "_kindle"]
            if kindle != [f"https://www.amazon.com/dp/{product.get('kindle')}"]:
                self.error(home.relative, f"incorrect shelf Kindle edition for {product.get('slug')}")
            detail = self.pages.get(self.root / "aviation-workbooks" / product.get("slug", "") / "index.html")
            if detail:
                check_reader(detail)
                covers = [a for a in detail.anchors if "look-inside" in a.attrs.get("class", "").split()]
                if (len(covers) != 1 or covers[0].attrs.get("href") != "#preview"
                        or covers[0].attrs.get("data-product") != product.get("product")
                        or not any(e.attrs.get("id") == "workbook-excerpt" for e in detail.tags("template"))):
                    self.error(detail.relative, "workbook cover must open its matching excerpt or fall back to #preview")
            if not detail or not any(a.section_id == "preview" and a.attrs.get("href") == "#formats"
                                     for a in detail.anchors):
                self.error(home.relative, f"missing sample to format jump for {product.get('slug')}")
        for i, (volume, product) in enumerate(zip(volumes, products)):
            start = home.elements.index(volume)
            end = home.elements.index(volumes[i + 1]) if i + 1 < len(volumes) else len(home.elements)
            contents = home.elements[start:end]
            sample = next((e for e in contents if "peek" in e.attrs.get("class", "").split()), None)
            title = next((e for e in contents if "book" in e.attrs.get("class", "").split()), None)
            image = next((e for e in contents if e.tag == "img"), None)
            quote = next((e for e in contents if e.tag == "blockquote"), None)
            url = f"/aviation-workbooks/{product.get('slug')}/"
            if (not sample or sample.attrs.get("href") != url + "#preview"
                    or sample.attrs.get("data-product") != product.get("product")
                    or not title or title.attrs.get("href") != url
                    or not image or image.attrs.get("src") != f"/assets/workbooks/{product.get('cover')}-cover-240.webp"):
                self.error(home.relative, f"mismatched cover, sample or title for {url}", volume.line)
            answers = [e for e in contents if e.tag == "details" and e.attrs.get("class") == "sample-answer"]
            facts = [e for e in contents if e.tag == "p" and e.attrs.get("class") == "print-facts"]
            if len(answers) != 1 or not any(e.tag == "summary" and "Show answer" in e.text for e in contents):
                self.error(home.relative, f"missing in-place answer for {url}", volume.line)
            if len(facts) != 1 or not re.search(r"Paperback · \d+ pages · US \$\d+\.\d\d", facts[0].text):
                self.error(home.relative, f"missing paperback price or length for {url}", volume.line)
            page = self.pages.get(self.root / url.strip("/") / "index.html")
            preview = next((e for e in page.elements if e.attrs.get("id") == "preview"), None) if page else None
            if (not preview or not quote or not quote.text.strip()
                    or " ".join(quote.text.split()) not in " ".join(preview.text.split())):
                self.error(home.relative, f"reader excerpt must match {url}#preview", volume.line)
            else:
                self.stats["workbook_excerpts"] += 1

    def check_workbooks(self):
        source = "data/workbooks.json"
        try:
            data = json.loads((self.root / source).read_text())
            products = data["products"]
            if not isinstance(products, list):
                raise ValueError("products must be a list")
        except (OSError, ValueError, KeyError) as exc:
            self.error(source, f"invalid workbook registry: {exc}")
            return
        ids = [x.get("id") for x in products if isinstance(x, dict)]
        if len(products) != 5 or set(ids) != WORKBOOK_IDS or len(set(ids)) != len(ids):
            self.error(source, "expected exactly five unique known workbook IDs")
            return
        asins, product_keys = {}, {}
        home = self.pages.get(self.root / "index.html")
        if home:
            self.check_home_excerpts(home, products)
            shelf = [(a.attrs.get("href"), a.attrs.get("data-product")) for a in home.anchors
                     if "book" in a.attrs.get("class", "").split()]
            expected = [(f"/aviation-workbooks/{p.get('slug')}/", p.get("product")) for p in products]
            if Counter(shelf) != Counter(expected):
                self.error(home.relative, "homepage shelf must link each registered workbook with its product key")
        catalog = self.pages.get(self.root / "apps-books/index.html")
        if catalog:
            shelf = [(a.article_id, a.attrs.get("href")) for a in catalog.anchors
                     if a.section_id == "workbooks" and a.article_id]
            expected = [(p.get("slug"), f"/aviation-workbooks/{p.get('slug')}/") for p in products]
            if Counter(shelf) != Counter(expected):
                self.error(catalog.relative, "link each registered workbook to its own page once")
        unavailable_asins = set()
        for product in products:
            for key in ("slug", "product", "name", "pb", "kindle"):
                if not isinstance(product.get(key), str) or not product[key]:
                    self.error(source, f"{product['id']} missing {key}")
                    return
            for field_name, format_name in (("pb", "paperback"), ("kindle", "kindle")):
                asin = product[field_name]
                if not re.fullmatch(r"[A-Z0-9]{10}", asin) or asin in asins:
                    self.error(source, f"invalid or repeated ASIN {asin!r}")
                asins[asin] = (product["id"], format_name)
            kindle_link_enabled = product.get("kindle_link_enabled", True)
            if not isinstance(kindle_link_enabled, bool):
                self.error(source, f"{product['id']} kindle_link_enabled must be a boolean")
                return
            formats = (("pb", "Paperback"), ("kindle", "EBook"))
            if not kindle_link_enabled:
                unavailable_asins.add(product["kindle"])
                formats = formats[:1]
            product_keys[product["product"]] = product["pb"]
            product_keys[product["product"] + "_kindle"] = product["kindle"]
            paths = ["aviation-workbooks/index.html", f"aviation-workbooks/{product['slug']}/index.html"]
            for relative in paths:
                page = self.pages.get((self.root / relative).resolve())
                if not page:
                    self.error(source, f"missing workbook page {relative}")
                    continue
                for kind, schema_format in formats:
                    expected_asin = product[kind]
                    expected_key = product["product"] + ("_kindle" if kind == "kindle" else "")
                    matches = [a for a in page.anchors if a.attrs.get("data-product") == expected_key and urlsplit(a.attrs.get("href", "")).path == "/dp/" + expected_asin]
                    label = "kindle" if kind == "kindle" else "paperback"
                    if not any(label in (a.text + " " + a.attrs.get("aria-label", "")).lower() for a in matches):
                        self.error(relative, f"missing correctly labeled {product['id']} {label} link to {expected_asin}")
                    if relative != paths[0]:
                        books = [n for n in self.structured.get(relative, []) if n.get("@type") == "Book"]
                        if not any(n.get("url") == "https://www.amazon.com/dp/" + expected_asin and n.get("bookFormat", "").endswith("/" + schema_format) for n in books):
                            self.error(relative, f"Book JSON-LD lacks matching {kind} ASIN/format")
            self.stats["workbooks"] += 1
        for page in self.pages.values():
            for anchor in page.anchors:
                parsed = urlsplit(anchor.attrs.get("href", ""))
                if parsed.hostname not in ("amazon.com", "www.amazon.com"):
                    continue
                match = re.search(r"/(?:dp|gp/product)/([A-Z0-9]{10})(?:/|$)", parsed.path)
                if not match:
                    continue
                asin = match.group(1)
                if asin in unavailable_asins:
                    self.error(page.relative, f"purchase link for unavailable edition {asin}", anchor.line)
                product_key = anchor.attrs.get("data-product")
                if product_key in product_keys and asin != product_keys[product_key]:
                    self.error(page.relative, f"{product_key} points to {asin}, expected {product_keys[product_key]}", anchor.line)
                if asin in asins:
                    label = (anchor.text + " " + anchor.attrs.get("aria-label", "")).lower()
                    expected_format = asins[asin][1]
                    if "paperback" in label and expected_format != "paperback":
                        self.error(page.relative, f"paperback label points to Kindle ASIN {asin}", anchor.line)
                    if "kindle" in label and "paperback" not in label and expected_format != "kindle":
                        self.error(page.relative, f"Kindle label points to paperback ASIN {asin}", anchor.line)
                    self.stats["amazon_identity_links"] += 1
        unavailable_urls = {"https://www.amazon.com/dp/" + asin for asin in unavailable_asins}
        for relative, nodes in self.structured.items():
            for node in nodes:
                url = node.get("url")
                if isinstance(url, str) and url in unavailable_urls:
                    self.error(relative, f"JSON-LD links to an unavailable edition: {url}")

    def check_page_registry(self):
        source = "data/pages.json"
        try:
            records = json.loads((self.root / source).read_text())["pages"]
            if not isinstance(records, list):
                raise ValueError("pages must be a list")
            sitemap = ET.parse(self.root / "sitemap.xml")
        except (OSError, ValueError, KeyError, ET.ParseError) as exc:
            self.error(source, f"invalid page registry or sitemap: {exc}")
            return
        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        lastmods = {n.findtext("s:loc", namespaces=ns): n.findtext("s:lastmod", namespaces=ns)
                    for n in sitemap.findall("s:url", ns)}
        expected = {p.relative for p in self.pages.values()
                    if not p.noindex and p.relative not in REDIRECTS and p.relative not in EXTERNAL_CANONICALS}
        paths = [r.get("path") for r in records if isinstance(r, dict)]
        if len(paths) != len(records) or len(set(paths)) != len(paths) or set(paths) != expected:
            self.error(source, "registry must list each indexable primary HTML page exactly once")
        for record in records:
            if not isinstance(record, dict):
                continue
            relative = record.get("path", "")
            if not isinstance(relative, str):
                self.error(source, "page path must be a string")
                continue
            page = self.pages.get((self.root / relative).resolve())
            if not page:
                continue
            if record.get("url") != page.url:
                self.error(source, f"{relative} has the wrong canonical URL")
            changed = record.get("last_content_change", "")
            try:
                if date.fromisoformat(changed).isoformat() != changed:
                    raise ValueError("not normalized")
            except (ValueError, TypeError):
                self.error(source, f"{relative} needs a YYYY-MM-DD content revision date")
            if lastmods.get(page.url) != changed:
                self.error(source, f"{relative}: content revision date differs from sitemap lastmod")
            for node in self.structured.get(relative, []):
                # A Blog index can embed posts with their own editorial dates.
                # Compare only the posting for this page, preserving older posts.
                if (node.get("@type") == "BlogPosting"
                        and node.get("url", page.url) == page.url
                        and node.get("dateModified") != changed):
                    self.error(relative, "BlogPosting dateModified differs from the content registry")
            social = record.get("social_image")
            if social:
                self.check_url(social, page.url, source, fragments=False)
                images = [n.attrs.get("content") for n in page.tags("meta") if n.attrs.get("property") == "og:image"]
                if images != [social]:
                    self.error(relative, "og:image differs from the page registry")
        self.stats["registered_pages"] = len(records)
        config = (self.root / "_config.yml").read_text()
        exclusions = re.search(r"^exclude:\s*\n((?:[ \t]+.*\n?)*)", config, re.M)
        listed = re.findall(r"^\s+-\s+([a-zA-Z0-9_-]+)\s*$", exclusions.group(1), re.M) if exclusions else []
        if not {"scripts", "data"}.issubset(listed):
            self.error("_config.yml", "internal scripts and data registries must be excluded from the public Jekyll build")

    def check_home_and_catalog(self):
        home = self.pages.get(self.root / "index.html")
        catalog = self.pages.get(self.root / "apps-books/index.html")
        if not home or not catalog:
            self.error("Portfolio", "homepage and Apps & Books must both be available")
            return
        links = {a.attrs.get("href") for a in home.anchors}
        # Temporary hold while the paid PPL deck is under review.
        for page in (home, catalog, self.pages.get(self.root / "aviation-workbooks/private-pilot/index.html")):
            if not page:
                self.error("PPL deck", "missing private pilot page")
                continue
            notice = any("50-card deck is under review" in n.text for n in page.elements)
            if (page is home and notice) or (page is not home and not notice):
                self.error(page.relative, "keep the paid-deck notice on the catalog and PPL page only")
            elif any("/l/ppl-oral-flashcards" in n.attrs.get("href", "") for n in page.anchors):
                self.error(page.relative, "remove unpublished Gumroad deck links during the review")
            elif not any(n.attrs.get("href") in ("#free-ppl-cards", "/#free-ppl-cards") for n in page.anchors):
                self.error(page.relative, "keep the free PPL scenario alternative available")
        for target in ("#free-ppl-cards",
                       "/aviation-workbooks/#instrument-sample", "/blog/vfr-fuel-reserves.html",
                       "/apps-books/", "/apps-books/#projects"):
            if target not in links:
                self.error(home.relative, f"missing homepage link to {target}")

        # The free-card jump should explain delivery and reach email on the first Tab.
        signup = [n for n in home.elements if n.inside_signup]
        controls = [n for n in signup if n.tag in {"button", "summary", "a"}
                    or (n.tag == "input" and n.attrs.get("type") != "hidden")]
        if not controls or controls[0].attrs.get("name") != "email_address":
            self.error(home.relative, "email must precede the signup links and full-card preview")
        delivery = [n for n in signup if n.tag == "p" and "PDF opens" in n.text and "only if" in n.text]
        if not delivery or not controls or delivery[0].line >= controls[0].line:
            self.error(home.relative, "explain immediate PDF delivery and optional tips before the email field")
        if (len([n for n in signup if n.tag == "details" and n.attrs.get("class") == "ppl-card-preview"]) != 1
                or not any(n.attrs.get("class") == "ppl-card-text" and "14 CFR 91.151" in n.text for n in signup)):
            self.error(home.relative, "keep one full card preview with its sourced transcript")

        lists = [n for n in self.structured.get(catalog.relative, []) if n.get("@type") == "ItemList"]
        if len(lists) != 1:
            self.error(catalog.relative, "expected one apps and books ItemList")
            return
        items = lists[0].get("itemListElement", [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            self.error(catalog.relative, "invalid catalog list")
            return
        if (lists[0].get("numberOfItems") != len(items)
                or [i.get("position") for i in items] != list(range(1, len(items) + 1))):
            self.error(catalog.relative, "structured list count and positions must match its entries")
        entries = [i["item"] for i in items if isinstance(i.get("item"), dict)]
        apps = [item for item in entries if item.get("@type") in ("MobileApplication", "SoftwareApplication")]
        books = [item for item in entries if item.get("@type") == "Book"]
        app_cards = [n for n in catalog.tags("article") if "app-card" in n.attrs.get("class", "").split()]
        book_cards = [n for n in catalog.tags("article") if "book-card" in n.attrs.get("class", "").split()]
        if any(not card.attrs.get("id") or card.attrs.get("tabindex") != "-1"
               for card in app_cards + book_cards):
            self.error(catalog.relative, "every title needs a stable, focusable jump target")
        if not app_cards or len(app_cards) != len(apps):
            self.error(catalog.relative, "app count differs from the structured catalog")
        if not book_cards or len(book_cards) != len(books):
            self.error(catalog.relative, "book count differs from the structured catalog")
        if len(apps) + len(books) != len(items):
            self.error(catalog.relative, "every catalog entry must be an app or a book")
        # Keep the homepage, section counts, public links and structured list in sync.
        for section in ("apps", "workbooks", "word-searches", "resources", "projects"):
            count = sum(el.section_id == section for el in catalog.tags("article"))
            jump = [a for a in catalog.anchors if a.attrs.get("href") == "#" + section]
            if len(jump) != 1 or not count or not jump[0].text.strip().endswith(f"{count:02d}"):
                self.error(catalog.relative, f"incorrect catalog count for {section}")
        app_ids = [card.attrs.get("id") for card in app_cards]
        expected_apps = {"flight-stories", "feedfare", "vitals", "inflection-point", "seed-and-bloom",
                         "referee-play-clock", "stagerail", "lidlight", "ceilo"}
        if set(app_ids) != expected_apps or len(app_ids) != len(expected_apps):
            self.error(catalog.relative, "missing, duplicate or unexpected app in catalog")
        other_ids = [card.attrs.get("id") for card in book_cards if card.section_id == "word-searches"]
        expected_other = {"the-missing-logbook-collection", "walk-through-the-gospels", "illuminating-the-word",
                          "aviation-word-search", "alaska-word-search", "army-word-search", "bugs-word-search",
                          "openclaw-playbook"}
        if set(other_ids) != expected_other or len(other_ids) != len(expected_other):
            self.error(catalog.relative, "keep all seven puzzle books and the field guide in Apps & Books")

        # Check the app feature separately from the two puzzle books.
        featured = [(a.attrs.get("href"), a.attrs.get("data-product"), a.attrs.get("data-placement"))
                    for a in home.anchors if a.section_id == "labs"]
        if featured != [
            ("/the-missing-logbook-collection/", "missing_logbook_collection", "home-puzzles"),
            ("/apps-books/#aviation-word-search", "aviation_word_search", "home-puzzles"),
            ("/apps-books/", None, None),
        ]:
            self.error(home.relative, "check both puzzles, their tracking and the full catalog link")
        app_links = {(a.attrs.get("href"), a.attrs.get("data-placement")) for a in home.anchors
                     if a.section_id == "flight-stories" and a.attrs.get("data-product") == "flight_stories"}
        if app_links != {("/apps-books/#flight-stories", "home-apps"),
                         ("https://apps.apple.com/us/app/flight-stories/id6818369140", "home-app-store"),
                         ("https://flightstories.app/", "home-app-demo")}:
            self.error(home.relative, "check the Flight Stories catalog, App Store and demo links")
        journal = next((a.text for a in home.anchors if a.attrs.get("href") == "/apps-books/#flight-stories"), "")
        if not all(term in journal for term in ("Free", "Pro", "$4.99")) or "TestFlight" in journal:
            self.error(home.relative, "show Flight Stories free access and the Pro price on the homepage")
        photos = [img.attrs["src"] for img in home.tags("img") if img.attrs.get("src", "").startswith("/assets/home/")]
        if sorted(photos) != ["/assets/home/nick-in-flight-1120.webp", "/assets/home/nick-pensacola-1440.webp",
                             "/assets/home/over-water-1200.webp"]:
            self.error(home.relative, "each personal flight photo must appear once")
        if [" ".join(n.text.split()) for n in home.tags("h1")] != ["I finally started flying at 44."]:
            self.error(home.relative, "keep a single flying-at-44 headline")
        if not any(a.attrs.get("href") == "#practice" and a.attrs.get("data-placement") == "home-practice"
                   and "free question" in a.text.lower() for a in home.anchors):
            self.error(home.relative, "keep the tracked free question link")
        videos = [a for a in home.anchors if a.attrs.get("href", "").startswith("https://www.youtube.com/shorts/")]
        if len(videos) != 3 or not all(a.attrs.get("data-placement") == "watch-learn" for a in videos):
            self.error(home.relative, "keep all three tracked video questions")
        # Check the flight path against the log shown in the hero.
        log = next((a.text for a in home.anchors if "flight-log" in a.attrs.get("class", "").split()), "")
        hours = re.search(r"(\d+(?:\.\d+)?) of (\d+) hours", log)
        meters = [n for n in home.tags("div") if n.attrs.get("role") == "meter"]
        if not hours or len(meters) != 1:
            self.error(home.relative, "the flight log needs one matching progress meter")
        else:
            logged, goal = hours.groups()
            meter = meters[0]
            line = next((n for n in home.tags("div") if "flown" in n.attrs.get("class", "").split()), None)
            remaining = f"{int(goal) - float(logged):.1f} hours"
            heading = next((n.text for n in home.tags("h2") if n.attrs.get("id") == "proof-heading"), "")
            if (meter.attrs.get("aria-valuenow") != logged or meter.attrs.get("aria-valuemax") != goal
                    or meter.attrs.get("aria-valuetext") != f"{logged} of {goal} hours logged"
                    or f"{logged} hours logged" not in meter.text or f"Goal {goal}" not in meter.text
                    or remaining not in heading or not line
                    or line.attrs.get("style") != f"width:calc({logged} / {goal} * 100%)"):
                self.error(home.relative, "the flight path, labels and accessible values must match the log")
        profile_links = {a.attrs.get("href") for a in home.anchors if a.section_id == "credentials"}
        if not {"mailto:nick@nickrae.net", "/Nicholas_Rae_Flight_Resume.pdf"} <= profile_links:
            self.error(home.relative, "provide direct pilot email and flight résumé links alongside ratings")

        targets = {a.attrs.get("href") for a in catalog.anchors}
        if not any(app.get("@type") == "SoftwareApplication" and app.get("url") == ORIGIN + "/vitals/" for app in apps):
            self.error(catalog.relative, "missing Vitals desktop entry in structured catalog")
        for item, card in zip(entries, app_cards + book_cards):
            slug = card.attrs.get("id")
            names = [n.text.strip() for n in catalog.tags("h3") if n.article_id == slug]
            name = item.get("name", "")
            if not slug or len(names) != 1 or (name != names[0] and not name.startswith(names[0] + ": ")):
                self.error(catalog.relative, f"visible title or order differs from catalog entry {name}", card.line)
            # A link in an unrelated card must never satisfy a product's destination check.
            urls = {urljoin(catalog.url, a.attrs["href"]) for a in catalog.anchors
                    if a.article_id == slug and a.attrs.get("href")}
            if slug == "ceilo":
                controls = [n for n in catalog.elements if n.article_id == slug and n.tag in {"a", "form", "button"}]
                if (controls or item.get("url") != catalog.url + "#ceilo" or {"downloadUrl", "installUrl", "sameAs"} & item.keys()
                        or "Instructor-only preview" not in card.text or "No public enrollment" not in card.text):
                    self.error(catalog.relative, "Ceilo must stay instructor-only with no public invite or download")
                continue
            if slug == "flight-stories":
                offer = item.get("offers") or {}
                if (item.get("downloadUrl") != FLIGHT_STORIES_STORE or item.get("url") != "https://flightstories.app/"
                        or offer.get("url") != FLIGHT_STORIES_STORE or offer.get("price") != "0.00"
                        or offer.get("priceCurrency") != "USD" or offer.get("eligibleRegion") != "US"):
                    self.error(catalog.relative, "Flight Stories must link to its free U.S. App Store download and website")
                primary = [a for a in catalog.anchors if a.article_id == slug
                           and "catalog-primary" in a.attrs.get("class", "").split()]
                if (len(primary) != 1 or primary[0].attrs.get("href") != FLIGHT_STORIES_STORE
                        or primary[0].attrs.get("data-product") != "flight_stories"
                        or not all(term in card.text for term in ("Free", "Pro", "one-time", "$4.99"))):
                    self.error(catalog.relative, "keep the tracked App Store action and one-time Pro price on Flight Stories")
            for key in ("url", "downloadUrl", "sameAs"):
                if (key == "url" or key in item) and item.get(key) not in urls:
                    self.error(catalog.relative, f"missing {key} on {name}", card.line)
        # Check public pages and the text index, including article copy and metadata.
        # The unlinked, noindex policy records stay available to existing readers.
        paths = [p.path for p in self.pages.values() if not p.noindex]
        for path in [*paths, self.root / "llms.txt"]:
            contents = path.read_text()
            if re.search(r"\b(?:PetFace|SleepGate|SpendSlap)\b", contents, re.I):
                self.error(path.name, "archived prototypes must stay out of public pages")
            invites = re.findall(r"(?:https?:)?//testflight\.apple\.com/join/[a-zA-Z0-9]+", contents, re.I)
            if invites:
                self.error(path.name, "unexpected TestFlight invitation on a public page")
            if path.name == "llms.txt" and FLIGHT_STORIES_STORE not in contents:
                self.error(path.name, "missing Flight Stories U.S. App Store link")
        for target in ("/#free-ppl-cards", "/flight-funded/", "https://pilotaitools.com/", "https://stagerail.app/",
                       "https://github.com/nicholasrae/Lidlight-macOS", "/openclaw-playbook/",
                       "/blog/kalshi-weather-bot.html", "/blog/openclaw-personal-ai-operations-system.html",
                       "https://nicholasrae.github.io/runways-rescues/"):
            if target not in targets:
                self.error(catalog.relative, f"missing project link to {target}")
        referrals = [a for a in catalog.anchors if a.attrs.get("href") == "https://tesla.com/get-app/referral?code=nicholas204866"]
        if len(referrals) != 1 or "sponsored" not in referrals[0].attrs.get("rel", "").split():
            self.error(catalog.relative, "expected one labeled Tesla referral link with Nick’s code")
        self.stats["catalog_apps"] = len(apps)
        self.stats["catalog_books"] = len(books)
        self.stats["catalog_items"] = len(items)

    def check_kit(self):
        actual_pages = set()
        expected_pages = set(KIT_PAGES)
        for page in self.pages.values():
            scripts = [x for x in page.tags("script") if x.attrs.get("src") == KIT_HTML_SCRIPT or "data-uid" in x.attrs or "nick-rae.kit.com/" in x.attrs.get("src", "")]
            forms = [x for x in page.tags("form") if x.attrs.get("data-uid") == KIT_UID or x.attrs.get("data-sv-form") == "10042240"]
            if not scripts and not forms:
                continue
            actual_pages.add(page.relative)
            if len(scripts) != 1 or len(forms) != 1:
                self.error(page.relative, "expected one official Kit HTML form and one loader")
            for script in scripts:
                if script.attrs.get("src") != KIT_HTML_SCRIPT:
                    self.error(page.relative, "Kit loader differs from the current official HTML embed", script.line)
                if not script.inside_signup:
                    self.error(page.relative, "Kit script must be inside .ppl-signup", script.line)
            for form in forms:
                if (form.attrs.get("data-uid") != KIT_UID or form.attrs.get("data-sv-form") != "10042240"
                        or form.attrs.get("method", "").lower() != "post" or form.attrs.get("action") != KIT_ACTION):
                    self.error(page.relative, "Kit form identity or native POST destination changed", form.line)
                if not form.inside_signup:
                    self.error(page.relative, "Kit form must be inside .ppl-signup", form.line)
                try:
                    options = json.loads(form.attrs.get("data-options", ""))
                    destination = options.get("settings", {}).get("after_subscribe", {})
                    if (destination.get("action") != "redirect" or
                            destination.get("redirect_url") != ORIGIN + "/assets/free-ppl-oral-scenario-cards.pdf"):
                        self.error(page.relative, "signup must open the free PDF directly", form.line)
                    if options.get("settings", {}).get("return_visitor", {}).get("action") != "show":
                        self.error(page.relative, "Kit returning visitors must continue to see the form", form.line)
                except (ValueError, TypeError):
                    self.error(page.relative, "Kit HTML embed options must be valid JSON", form.line)
            signup = [el for el in page.elements if el.inside_signup]
            email = [el for el in signup if el.tag == "input" and el.attrs.get("name") == "email_address"]
            buttons = [el.text.strip() for el in signup if el.tag == "button" and el.attrs.get("data-element") == "submit"]
            if (len(email) != 1 or email[0].attrs.get("type") != "email" or "required" not in email[0].attrs
                    or not email[0].attrs.get("id") or email[0].attrs.get("autocomplete") != "email"
                    or not any(el.tag == "label" and el.text.strip() and el.attrs.get("for") == email[0].attrs["id"]
                               for el in signup)):
                self.error(page.relative, "expected one labeled email field with autofill")
            if buttons != ["Get my free PDF"]:
                self.error(page.relative, "expected the same immediate PDF action on all Kit forms")
            # The homepage uses a separate visible introduction beside the Kit form.
            copy_class = "ppl-offer-copy" if page.relative == "index.html" else "formkit-subheader"
            pitch = " ".join(el.text for el in signup if copy_class in el.attrs.get("class", "").split())
            if not any(el.tag == "h2" and "5 PPL scenarios. 10 follow-up questions." in el.text
                       and (page.relative != "index.html" or el.attrs.get("id") == "ppl-offer-heading") for el in signup):
                self.error(page.relative, "missing the five scenarios and ten follow-up questions offer")
            if not all(text in pitch for text in ("PDF opens right after signup", "only if", "study tips")):
                self.error(page.relative, "explain immediate access and optional study tips")
            if "free-ppl-cards" not in page.ids:
                self.error(page.relative, "missing free-ppl-cards anchor")
            if not any(a.attrs.get("href", "").startswith("mailto:nick@nickrae.net") and a.inside_signup for a in page.anchors):
                self.error(page.relative, "missing signup-help contact within .ppl-signup")
            privacy = "/privacy/#email-signup" if page.relative == "index.html" else "/privacy/"
            if not any(urljoin(page.url, a.attrs.get("href", "")) == ORIGIN + privacy and a.inside_signup for a in page.anchors):
                self.error(page.relative, "missing privacy link within .ppl-signup")
        if actual_pages != expected_pages:
            self.error("Kit placements", f"missing={sorted(expected_pages - actual_pages)}, unexpected={sorted(actual_pages - expected_pages)}")
        self.stats["kit_placements"] = len(actual_pages)

    def check_ppl_cards(self):
        for page in self.pages.values():
            for link in page.anchors:
                href = link.attrs.get("href", "")
                if href.endswith("#free-ppl-cards") and href not in ("#free-ppl-cards", "/#free-ppl-cards"):
                    self.error(page.relative, "free-card link must jump to this form or the homepage form", link.line)
        cards = json.loads((self.root / "data/ppl-cards.json").read_text())
        if len(cards) != 5 or any(len(c["followups"]) != 2 for c in cards):
            self.error("PPL cards", "expected five scenarios with two follow-ups each")
            return
        home = self.pages[self.root / "index.html"]
        topics = ["fuel", "weather", "class-d", "inspections", "night-currency"]
        practice = [n for n in home.tags("article") if "data-topic" in n.attrs]
        if [n.attrs["data-topic"] for n in practice] != topics:
            self.error("Practice", "keep the five questions in printable order")
        for i, (record, question) in enumerate(zip(cards, practice)):
            if ("hidden" in question.attrs) != bool(i):
                self.error("Practice", "show only the fuel question before enhancement")
            if i and any(record[k] not in question.text for k in ("prompt", "rule")):
                self.error("Practice", "verify online copy against the reviewed card", question.line)
            if not any(a.attrs.get("href") == record["url"] and "CFR §" in a.text for a in home.anchors):
                self.error("Practice", "provide a direct regulation link", question.line)
        next_links = [(a.attrs["data-next"], a.attrs["href"]) for a in home.anchors if "data-next" in a.attrs]
        if next_links != [(t, "/ppl-oral-exam-scenarios/#" + t) for t in topics[1:]]:
            self.error("Practice", "each continuation needs a distinct working no-script destination")
        if sum(a.attrs.get("href") == "/aviation-workbooks/private-pilot/#preview" for a in home.anchors) < 5:
            self.error("Practice", "keep a direct workbook sample path on every answer")
        first = cards[0]
        sample = [first[key] for key in ("prompt", "rule", "risk", "action", "trap", "ref")]
        sample.extend(text for pair in first["followups"] for text in pair)
        for name in ("index.html", "aviation-workbooks/private-pilot/index.html"):
            page = self.pages.get(self.root / name)
            if not page or not any(all(part in el.text for part in sample)
                                   for el in page.elements if el.attrs.get("class") in ("fuel-planning-card", "ppl-card-text")):
                self.error(name, "fuel card must match the printable source and both follow-ups")
            if not page or not any(a.attrs.get("href") == first["url"] and a.text == first["ref"] for a in page.anchors):
                self.error(name, "fuel card must link to its cited regulation")

    def run(self):
        self.load_pages()
        self.check_pages()
        self.check_sitemap()
        self.check_workbooks()
        self.check_home_and_catalog()
        self.check_kit()
        self.check_ppl_cards()
        self.check_page_registry()
        return {"ok": not self.errors, "counts": dict(self.stats), "intentional_verification_files": self.ignored, "errors": self.errors}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--json", type=Path, help="optionally save the machine-readable check result")
    args = parser.parse_args()
    result = Audit(args.root).run()
    if args.json:
        args.json.write_text(json.dumps(result, indent=2) + "\n")
    for error in result["errors"]:
        print("ERROR " + error)
    print(("PASS" if result["ok"] else "FAIL") + ": " + ", ".join(f"{k}={v}" for k, v in result["counts"].items()))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
