# Browser check of the core journey against test/visual_server.mjs (temp data, MOCK provider): open Smarto, tick material,
# press "למד אותי", get an explanation and one question, answer, ask a follow-up, then resume from the home screen.
# Usage: SMARTO_PORT=4392 node test/visual_server.mjs & python test/e2e_study.py http://127.0.0.1:4392 [screenshot-dir]
import sys, pathlib
from playwright.sync_api import sync_playwright

BASE = sys.argv[1]
OUT = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else None
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1280, "height": 900}, locale="he-IL")
    errors = []; pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(f"{BASE}/#/"); pg.wait_for_selector(".study-head")
    assert pg.get_by_role("heading", name="מה לומדים?").is_visible()
    pg.click("[data-act=go][data-mode=learn]")
    assert "קודם מסמנים" in pg.inner_text("#bar-msg"), "nothing selected must explain itself"
    pg.locator(".library input[data-key^='r:']:not([disabled])").first.check()
    assert "נבחרו 1" in pg.inner_text(".study-bar")
    if OUT: OUT.mkdir(parents=True, exist_ok=True); pg.screenshot(path=str(OUT / "study-home.png"))
    pg.click("[data-act=go][data-mode=learn]")
    pg.wait_for_selector(".question", timeout=20000)
    assert pg.locator(".msg-explain").count() >= 1, "lesson starts with an explanation"
    pg.fill("#answer-box", "let אפשר לשנות, const לא") if pg.locator("#answer-box").count() else pg.locator(".choices input").first.check()
    pg.click("#ans button.btn-primary"); pg.wait_for_selector("[class*=msg-feedback]", timeout=20000)
    before = pg.locator(".msg-tutor").count()
    pg.fill("#say-box", "מה ההבדל בין let ל-const?"); pg.click("#say button:not([type])")
    for _ in range(100):  # the page CSP forbids wait_for_function's string eval, so poll from here
        if pg.locator(".msg-tutor").count() > before: break
        pg.wait_for_timeout(200)
    assert pg.locator(".msg-tutor").count() > before, "follow-up answered"
    if OUT: pg.screenshot(path=str(OUT / "study-lesson.png"), full_page=True)
    pg.goto(f"{BASE}/#/"); pg.wait_for_selector(".resume-card")
    assert pg.locator(".resume-card").is_visible(), "continue my last lesson"
    assert not errors, errors
    b.close()
print("e2e study journey: ok")
