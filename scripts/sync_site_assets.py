"""Keep core headers and the shared styles/script cache keys in sync. Pass --write to refresh sources."""
import argparse
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
NAV = re.compile(r'<nav class="site-header(?: site-nav)?".*?</nav>', re.S)
ASSET = re.compile(r'((?:href|src)="/(assets/[\w./-]+\.(?:js|css)))\?v=[^"]+"')


@lru_cache(None)
def digest(asset):
    return sha256((ROOT / asset).read_bytes()).hexdigest()[:12]


def header_for(path, template):
    if path == "index.html":
        return template
    header = template.replace(' aria-current="page"', '')
    # The logo and menu control are shared. Secondary pages link to the full
    # catalog rather than using the homepage's in-page story and app anchors.
    begin = header.index('    <a class="quick-practice"')
    end = header.rindex('  </div>')
    header = header[:begin] + (ROOT / "scripts/section-links.inc").read_text() + header[end:]
    active = path.split('/')[0]
    if active in {"vitals", "walk-through-the-gospels", "illuminating-the-word", "the-missing-logbook-collection"}:
        active = 'apps-books'
    elif active == 'ppl-oral-exam-scenarios':
        active = 'aviation-workbooks'
    link = f'href="/{active}/"'
    state = 'page' if path == active + '/index.html' else 'location'
    return header.replace(link, f'{link} aria-current="{state}"')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true')
    write = parser.parse_args().write
    home = (ROOT / 'index.html').read_text()
    template = NAV.search(home).group()
    # A workbook can open its own excerpt offline. Keep its content and the
    # shared dialog in sync with the shelf without fetching another page.
    dialog = re.search(r'<dialog id="reader".*?</dialog>', home, re.S).group()
    excerpts = {}
    for item in re.findall(r'<li class="volume".*?</li>', home, re.S):
        path, label = re.search(r'<a class="book" href="/([^"]+)"[^>]*>([^<]+)</a>', item).groups()
        excerpt = re.search(r'<template>(.*?)</template>', item, re.S).group(1)
        excerpt = excerpt.replace("home-reader-", "workbook-reader-").replace(f'href="/{path}#night-flight"', 'href="#night-flight"')
        excerpts[path + 'index.html'] = f'<template id="workbook-excerpt" data-label="{label}">{excerpt}</template>'
    marker = re.compile(r'<!-- Workbook preview -->.*?<!-- End workbook preview -->', re.S)
    files = subprocess.check_output(['git', 'ls-files', '-z', '*.html'], cwd=ROOT).decode().split('\0')[:-1]
    differences = []
    for path in files:
        file = ROOT / path
        original = file.read_text()
        text = NAV.sub(lambda _: header_for(path, template), original)
        if path in excerpts:
            block = "\n".join(["<!-- Workbook preview -->", excerpts[path],
                               dialog.replace("home-reader-", "workbook-reader-"),
                               "<!-- End workbook preview -->"])
            if len(marker.findall(text)) != 1:
                raise SystemExit(f"Missing or duplicate workbook preview markers in {path}")
            text = marker.sub(lambda _: block, text)
        text = ASSET.sub(lambda m: f'{m[1]}?v={digest(m[2])}"', text)
        if original != text:
            differences.append(path)
            if write:
                file.write_text(text)
    if differences and not write:
        raise SystemExit("Stale header, workbook preview or asset version. Run python3 scripts/sync_site_assets.py --write\n"
                         + "\n".join(differences))
    print(f"Shared headers and cache keys verified in {len(files)} HTML sources. Refreshed {len(differences)}.")


if __name__ == '__main__':
    main()
