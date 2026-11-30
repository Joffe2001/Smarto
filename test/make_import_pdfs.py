# Prints the PDF fixtures for the bulk-import tests with Chromium (Playwright). Original synthetic text only.
# Usage: python test/make_import_pdfs.py   (writes into test/fixtures/import/). The PDFs are committed, so tests do not need Playwright.
import pathlib
from playwright.sync_api import sync_playwright

OUT = pathlib.Path(__file__).parent / "fixtures" / "import"
CSS = "body{font:15px Arial,sans-serif;margin:40px} h1{font-size:22px}"
DOCS = {
    "שיעורים/מטלה 1 - תנאים.pdf": "<h1>מטלה 1: תנאים</h1><p>מועד הגשה: שבועיים מפרסום המטלה. המטלה מהווה 10% מהציון.</p><p>כתבו פונקציה שמקבלת ציון ומחזירה עובר או נכשל בעזרת if ו-else.</p><p>הסבירו מתי משתמשים ב-=== ולא ב-==.</p>",
    "הורדות/סטטיסטיקה - ממוצע וסטיית תקן.pdf": "<h1>ממוצע וסטיית תקן</h1><p>הממוצע הוא סכום הערכים חלקי מספר הערכים. ממוצע רגיש לערכים קיצוניים.</p><p>סטיית התקן מודדת עד כמה הערכים מפוזרים סביב הממוצע. סטיית תקן קטנה פירושה שהערכים קרובים לממוצע.</p><p>בסטטיסטיקה תיאורית משתמשים בממוצע ובסטיית תקן כדי לתאר מדגם.</p>",
}
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page()
    for name, body in DOCS.items():
        pg.set_content(f'<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><style>{CSS}</style><body>{body}</body></html>')
        pg.pdf(path=str(OUT / name), format="A4")
    # A "scan": the page is a picture of text, so the PDF has no text layer.
    pg.set_content('<!doctype html><canvas id=c width=700 height=300></canvas><script>const x=document.getElementById("c").getContext("2d");x.font="28px Arial";x.fillText("Scanned page: lecture 5 notes",20,80);</script>')
    pg.pdf(path=str(OUT / "הורדות" / "סריקה - שיעור 5.pdf"), format="A4")
    b.close()
print("pdf fixtures written to", OUT)
