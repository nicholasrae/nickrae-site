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
    header = header.replace('href="#workbooks" data-product="aviation_workbooks" data-placement="home-nav"',
                            'href="/aviation-workbooks/"')
    header = header.replace('href="#connect"', 'href="/#connect"')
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
    template = NAV.search((ROOT / 'index.html').read_text()).group()
    files = subprocess.check_output(['git', 'ls-files', '-z', '*.html'], cwd=ROOT).decode().split('\0')[:-1]
    differences = []
    for path in files:
        file = ROOT / path
        original = file.read_text()
        text = NAV.sub(lambda _: header_for(path, template), original)
        text = ASSET.sub(lambda m: f'{m[1]}?v={digest(m[2])}"', text)
        if original != text:
            differences.append(path)
            if write:
                file.write_text(text)
    if differences and not write:
        raise SystemExit("Stale header or asset version. Run python3 scripts/sync_site_assets.py --write\n"
                         + "\n".join(differences))
    print(f"Shared headers and cache keys verified in {len(files)} HTML sources. Refreshed {len(differences)}.")


if __name__ == '__main__':
    main()
