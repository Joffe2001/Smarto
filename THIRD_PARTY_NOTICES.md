# Third-party notices

Smarto has no runtime npm dependencies. It ships one third-party component, copied into the repository:

## KaTeX 0.16.47

- Location: `public/vendor/katex/` (`katex.min.js`, `katex.min.css`, `fonts/*.woff2`)
- Project: https://katex.org · https://github.com/KaTeX/KaTeX
- Code (`katex.min.js`, `katex.min.css`): MIT. Copyright (c) 2013-2020 Khan Academy and other contributors. The full license text is in `public/vendor/katex/LICENSE`.
- Fonts (`fonts/*.woff2`, unmodified from the official KaTeX 0.16.47 distribution): SIL Open Font License 1.1. Copyright (c) 2009-2010 Design Science, Inc.; Copyright (c) 2014-2018 Khan Academy, with Reserved Font Names `KaTeX_*`. This is the license recorded inside each font file. The full license text is in `public/vendor/katex/fonts/OFL.txt`.
- Both license files must stay next to the files when Smarto is redistributed. The fonts may be bundled with Smarto but not sold by themselves, and a modified font may not keep the `KaTeX_*` name.

## Development-only tools (not shipped, not required to run Smarto)

- Playwright for Python: used by `test/e2e_walkthrough.py` and `test/e2e_smarto.py` for the browser walkthroughs. Apache-2.0.

## External services (optional, chosen by the learner)

Smarto can call the OpenAI, Anthropic and Google Gemini APIs with the learner's own key. Their terms of service and pricing apply to that use. No code from these vendors is included.

## Optional local tools (not shipped)

If they are installed, Smarto runs `pdftotext` / `pdftoppm` (Poppler, GPL), `tesseract` (Apache-2.0) and `ffmpeg` (LGPL/GPL) as separate programs. They are not bundled or linked.
- Node.js built-in test runner and `node:sqlite`: part of Node.js itself.
