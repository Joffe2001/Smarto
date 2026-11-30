# Screenshots for docs/GOOGLE_SETUP.he.md, against test/visual_server.mjs (temp data, MOCK providers). Only dummy credentials are typed.
# Usage: node test/visual_server.mjs & python test/google_screens.py docs/images/google
import sys, pathlib
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4391"
OUT = pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
DUMMY = "AIza-DUMMY-KEY-FOR-SCREENSHOTS-0000"

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 1000}, locale="he-IL")
    pg = ctx.new_page()
    shot = lambda n, sel=None: (pg.wait_for_timeout(300), (pg.locator(sel).screenshot if sel else pg.screenshot)(path=str(OUT / f"{n}.png")))
    pg.add_init_script("addEventListener('DOMContentLoaded', () => document.head.insertAdjacentHTML('beforeend', '<style>.topbar{position:static!important}</style>'))")
    pg.goto(f"{BASE}/#/settings"); pg.wait_for_selector(".settings-links"); shot("01-settings-link", ".settings-links")
    pg.goto(f"{BASE}/#/settings/google"); pg.wait_for_selector(".gcard")
    shot("02-gemini-empty", ".gcard >> nth=0")
    pg.fill("#g-key", DUMMY); shot("03-gemini-key-masked", ".gcard >> nth=0")
    pg.click("[data-act=reveal]"); shot("04-gemini-key-revealed", ".gcard >> nth=0")
    pg.click("#g-form button.btn-primary"); pg.wait_for_selector(".ok-line")
    pg.evaluate("document.querySelectorAll('.gcard details').forEach(d => d.open = true)")
    shot("05-gemini-connected", ".gcard >> nth=0")
    shot("06-notebook-not-configured", ".gcard >> nth=1")
    b.close()
print("google screenshots ->", OUT)
