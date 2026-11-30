# Screenshots for the compact visual review, against test/visual_server.mjs (seeded temp data, mock AI provider).
# Usage: node test/visual_server.mjs & python test/visual_review.py <out-dir>
# Steps that change data go through the same HTTP API the UI uses; the screenshots show the real pages.
import json, sys, pathlib, urllib.request
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4391"
OUT = pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
def api(method, url, body=None):
    req = urllib.request.Request(BASE + url, method=method, data=None if body is None else json.dumps(body).encode(), headers={"x-smarto": "1", "Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req).read() or b"null")

state = api("GET", "/api/state")
cid = {c["name"]: c["id"] for c in state["courses"]}
tid = {t["name"]: t["id"] for t in state["topics"]}
imp = api("GET", "/api/imports")[0]["id"]
shots = []

def shot(page, name, note):
    page.wait_for_timeout(350)
    page.screenshot(path=str(OUT / f"{name}.png"), full_page=False)
    shots.append({"file": f"{name}.png", "note": note})

with sync_playwright() as p:
    b = p.chromium.launch()
    for scheme in ["light", "dark"]:
        ctx = b.new_context(viewport={"width": 1360, "height": 900}, color_scheme=scheme, locale="he-IL")
        pg = ctx.new_page()
        pg.goto(f"{BASE}/#/import/{imp}"); pg.wait_for_selector(".import-table")
        shot(pg, f"01-import-review-{scheme}", "Bulk import review: every file has one outcome; counts reconcile to the total.")
        if scheme == "light":
            pg.click("[data-act=evidence]"); shot(pg, "02-import-why-light", "'Why?' shows the evidence behind a proposal; filename clues are marked as clues.")
            pg.click("[data-act=filter][data-f=open]"); shot(pg, "03-import-open-only-light", "Only the files still waiting for a decision.")
        ctx.close()

    # Decisions through the API: accept the confident ones, correct the mixed article, start the future course.
    api("POST", f"/api/imports/{imp}/accept-confident")
    items = api("GET", f"/api/imports/{imp}")["items"]
    byname = {i["name"]: i for i in items}
    dec = [{"id": byname["מאמר - טכנולוגיה בארגון.html"]["id"], "action": "accept", "course_id": cid["מערכות מידע"], "material_type": "reading", "topic_ids": [tid["ERP"], tid["CRM"]], "new_topics": []},
           {"id": byname["רשימת קניות.txt"]["id"], "action": "skip"},
           {"id": byname["מבוא לתכנות - הערות.txt"]["id"], "action": "skip"}]
    for n in ["מצגת ישנה.ppt", "סריקה - שיעור 5.pdf"]: dec.append({"id": byname[n]["id"], "action": "accept", "course_id": cid["מבוא לתכנות"], "topic_ids": []})
    for n in ["פגום.docx"]: dec.append({"id": byname[n]["id"], "action": "skip"})
    api("POST", f"/api/imports/{imp}/apply", {"decisions": dec})

    ask = api("POST", "/api/ask", {"question": "מה ההבדל בין null ל-undefined?", "course_id": cid["מבוא לתכנות"]})
    s = api("POST", "/api/tutor/sessions", {"course_id": cid["מבוא לתכנות"], "topic_id": tid["let ו-const"], "mode": "practice"})
    api("POST", f"/api/tutor/sessions/{s['session']['id']}/answer", {"answer": "let אפשר לשנות, const לא"})

    for scheme in ["light", "dark"]:
        ctx = b.new_context(viewport={"width": 1360, "height": 900}, color_scheme=scheme, locale="he-IL")
        pg = ctx.new_page()
        pg.goto(f"{BASE}/#/import/{imp}"); pg.wait_for_selector(".import-table")
        if scheme == "light": shot(pg, "04-import-done-light", "After decisions: applied, skipped and kept-unsorted files, still one outcome each.")
        pg.goto(f"{BASE}/#/learn/{s['session']['id']}"); pg.wait_for_selector(".msg")
        shot(pg, f"05-practice-feedback-{scheme}", "Main tutor chat: practice question, answer, feedback with sources.")
        pg.goto(f"{BASE}/#/ask?s={ask['session']['id']}"); pg.wait_for_selector(".cite-list")
        shot(pg, f"06-ask-citations-{scheme}", "Ask my materials: answer with sources; the check line says whether the quote was found in the source.")
        if scheme == "light":
            pg.click(".cite-list .cite"); pg.wait_for_selector(".cite-card"); pg.locator(".cite-card").scroll_into_view_if_needed()
            shot(pg, "07-ask-source-open-light", "Clicking a source opens the exact slide text.")
        pg.goto(f"{BASE}/#/progress"); pg.wait_for_selector(".items")
        shot(pg, f"08-progress-nested-{scheme}", "Progress: nested topics, state + confidence + review shown separately; no evidence is not a low score.")
        if scheme == "light":
            pg.click(f"[data-act=evidence][data-id='{tid['let ו-const']}']"); pg.wait_for_selector("dialog[open] .regrade")
            shot(pg, "09-progress-evidence-light", "Evidence for a topic, with a way to correct a wrong grading.")
            pg.keyboard.press("Escape")
            pg.goto(f"{BASE}/#/course/{cid['מבוא לתכנות']}"); pg.wait_for_timeout(600)
            shot(pg, "10-course-materials-light", "Course page: imported materials in place.")
            pg.goto(f"{BASE}/#/settings/notebook"); pg.wait_for_timeout(500)
            shot(pg, "11-notebook-settings-light", "NotebookLM preview connector: optional, limits stated, no client configured here.")
        ctx.close()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, color_scheme="light", locale="he-IL", device_scale_factor=2)
    pg = ctx.new_page(); pg.goto(f"{BASE}/#/import/{imp}"); pg.wait_for_selector(".import-table")
    shot(pg, "12-import-mobile-light", "Import review on a phone-width screen.")
    b.close()
(OUT / "shots.json").write_text(json.dumps(shots, ensure_ascii=False, indent=1), encoding="utf-8")
print(len(shots), "screenshots ->", OUT)
