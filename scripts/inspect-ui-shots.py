#!/usr/bin/env python3
"""Download every before/after picture the UI screenshots check posted on a PR, and flag
the ones that can't be right, so they are looked at before anyone calls the PR ready.

Usage: python3 scripts/inspect-ui-shots.py <owner/repo> <pr-number> [out-dir]
Needs: the gh CLI signed in, and Pillow (python3 -m pip install pillow).

It prints one line per picture with its local path. Open every one of them (a Claude
session reads them with its file-reading tool) and look: a clean report from this
script is not a substitute for looking. Exit code 1 when anything is flagged.

Flags:
  MASK   more than 1% of the picture is the mask colour (#FF00FF): a mask hides part of
         the page. Over 25% the check itself refuses the shot; between 1% and 25%, say in
         the PR what is masked and why, or make the content steady instead (the check
         seeds Math.random, so random content usually needs no mask).
  FLAT   more than 98% of the picture is one colour: an empty, unloaded or covered page.
  TINY   shorter than 40px: the selector matched something collapsed.
"""
import json, os, re, subprocess, sys, urllib.request

try:
    from PIL import Image
except ImportError:
    sys.exit('Pillow is missing: python3 -m pip install pillow')

repo, pr = sys.argv[1], sys.argv[2]
out = sys.argv[3] if len(sys.argv) > 3 else f'/tmp/ui-shots-{repo.replace("/", "-")}-{pr}'
os.makedirs(out, exist_ok=True)

def fetch(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read()

# Read the PR straight, or through search when this session isn't attached to the repo.
got = subprocess.run(['gh', 'api', f'repos/{repo}/pulls/{pr}', '--jq', '.body'], capture_output=True, text=True)
if got.returncode != 0:
    got = subprocess.run(['gh', 'api', '-X', 'GET', 'search/issues', '-f', f'q=repo:{repo} is:pr {pr}',
                          '--jq', f'.items[] | select(.number == {pr}) | .body'], capture_output=True, text=True)
if got.returncode != 0:
    sys.exit(f'Could not read PR {pr} of {repo}: {got.stderr.strip()}')
body = got.stdout
section = re.search(r'<!-- ui-screenshots:start -->([\s\S]*?)<!-- ui-screenshots:end -->', body)
if not section:
    sys.exit(f'PR {pr} has no UI screenshots section yet.')
# The check has linked pictures as github.com/<repo>/blob/<commit>/<path> and as
# raw.githubusercontent.com/<repo>/<commit>/<path>; read both.
r = re.escape(repo)
refs = sorted(set(re.findall(rf'(?:github\.com/{r}/blob|raw\.githubusercontent\.com/{r})/([0-9a-f]{{7,40}})/([^?"\s)]+\.png)', section.group(1), re.I)))
refs = [(c, p) for c, p in refs if not p.endswith('__diff.png')]
if not refs:
    sys.exit(f'PR {pr}: the screenshots section shows no pictures.')
# The description shows at most 30 pairs; the rest sit in the same folder. Check them all.
commit, folder = refs[0][0], os.path.dirname(refs[0][1])
listed = subprocess.run(['gh', 'api', f'repos/{repo}/contents/{folder}?ref={commit}', '--jq', '.[].path'],
                        capture_output=True, text=True)
if listed.returncode == 0:
    refs = sorted(set(refs) | {(commit, p) for p in listed.stdout.split() if p.endswith('.png') and not p.endswith('__diff.png')})
else:
    print(f'(Could not list {folder}; checking only the pairs in the description.)')

flagged = 0
for commit, path in refs:
    local = os.path.join(out, path.replace('/', '__'))
    with open(local, 'wb') as f:
        got = subprocess.run(['gh', 'api', '-H', 'Accept: application/vnd.github.raw',
                              f'repos/{repo}/contents/{path}?ref={commit}'], stdout=f, stderr=subprocess.DEVNULL)
    if got.returncode != 0:
        with open(local, 'wb') as f:
            f.write(fetch(f'https://raw.githubusercontent.com/{repo}/{commit}/{path}'))
    im = Image.open(local).convert('RGB')
    w, h = im.size
    counts = {colour: n for n, colour in im.getcolors(w * h)}
    mask = counts.get((255, 0, 255), 0) / (w * h)
    top = max(counts.values()) / (w * h)
    flags = []
    if mask > 0.01: flags.append(f'MASK {mask:.0%}')
    if top > 0.98: flags.append(f'FLAT {top:.0%}')
    if h < 40: flags.append(f'TINY {h}px')
    flagged += bool(flags)
    print(f'{" ".join(flags) or "ok":<16} {w}x{h:<6} {local}')

# The pictures must render on the PR page, not just sit in the markdown: a description
# edited from a Claude session can turn the check's <img> tags into plain text.
html = subprocess.run(['gh', 'api', '-H', 'Accept: application/vnd.github.html+json', f'repos/{repo}/pulls/{pr}',
                       '--jq', '.body_html'], capture_output=True, text=True)
if html.returncode == 0:
    shown = html.stdout.count('<img')
    in_section = len(re.findall(r'<img\b', section.group(1)))
    if '&lt;img' in html.stdout or shown < in_section:
        flagged += 1
        print(f'NOT RENDERED     the PR page shows {shown} images for {in_section} in the screenshots section: '
              'the section was edited by hand. Add the needs-screenshots label so the check writes it again.')
    else:
        print(f'rendered         the PR page shows all {in_section} images in the screenshots section as pictures')
else:
    print('(Could not read the rendered PR page; open it and check the pictures show as images.)')

print(f'\n{len(refs)} pictures, {flagged} flagged. Now open and look at every one of them.')
sys.exit(1 if flagged else 0)
