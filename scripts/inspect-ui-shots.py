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
  FLAT   more than 85% of the picture is one colour: an empty, unloaded or covered page.
  TINY   shorter than 40px: the selector matched something collapsed.
"""
import json, os, re, subprocess, sys

try:
    from PIL import Image
except ImportError:
    sys.exit('Pillow is missing: python3 -m pip install pillow')

repo, pr = sys.argv[1], sys.argv[2]
out = sys.argv[3] if len(sys.argv) > 3 else f'/tmp/ui-shots-{repo.replace("/", "-")}-{pr}'
os.makedirs(out, exist_ok=True)

body = subprocess.run(['gh', 'api', f'repos/{repo}/pulls/{pr}', '--jq', '.body'],
                      check=True, capture_output=True, text=True).stdout
section = re.search(r'<!-- ui-screenshots:start -->([\s\S]*?)<!-- ui-screenshots:end -->', body)
if not section:
    sys.exit(f'PR {pr} has no UI screenshots section yet.')
refs = sorted(set(re.findall(rf'github\.com/{re.escape(repo)}/blob/([0-9a-f]{{7,40}})/([^?"\s)]+\.png)', section.group(1), re.I)))
refs = [(c, p) for c, p in refs if not p.endswith('__diff.png')]
if not refs:
    sys.exit(f'PR {pr}: the screenshots section shows no pictures.')

flagged = 0
for commit, path in refs:
    local = os.path.join(out, path.replace('/', '__'))
    with open(local, 'wb') as f:
        subprocess.run(['gh', 'api', '-H', 'Accept: application/vnd.github.raw',
                        f'repos/{repo}/contents/{path}?ref={commit}'], check=True, stdout=f)
    im = Image.open(local).convert('RGB')
    w, h = im.size
    counts = {colour: n for n, colour in im.getcolors(w * h)}
    mask = counts.get((255, 0, 255), 0) / (w * h)
    top = max(counts.values()) / (w * h)
    flags = []
    if mask > 0.01: flags.append(f'MASK {mask:.0%}')
    if top > 0.85: flags.append(f'FLAT {top:.0%}')
    if h < 40: flags.append(f'TINY {h}px')
    flagged += bool(flags)
    print(f'{" ".join(flags) or "ok":<16} {w}x{h:<6} {local}')

print(f'\n{len(refs)} pictures, {flagged} flagged. Now open and look at every one of them.')
sys.exit(1 if flagged else 0)
