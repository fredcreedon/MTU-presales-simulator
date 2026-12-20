# INFO8019 Pre-Sales Discovery Simulator (v3.0 — Public Student Site)

Hosted at **`https://fredcreedon.github.io/`**.

## What Lives in This Public Repo
- `index.html`, `css/styles.css`, `js/app.js`, `js/scoring.js`, `js/crypto.js`, `js/storage.js`, `js/speech.js` — Student Pre-Sales Discovery Workbench (Tutorial, Week 4 Guided Practice, Week 5 Exam Practice, Week 6 Summative Exam).
- `admin.html` & `js/admin.js` — Lecturer Admin Portal (contains **zero secrets**; authenticates via your GitHub Fine-Grained Token directly against your private `info8019-private` repo).
- `printable-canvas.html` & `INFO8019-Discovery-Canvas-FullPage.pdf` — Full-page double-sided B&W A4 Discovery & Planning Worksheet.
- `scenarios/tutorial-pos.json` — Open 5-minute Guided Tutorial (*Harbour Bakehouse*, no password).
- `scenarios/active-manifest.json` + `scenarios/active-week4/5/6.{json|enc}` — Published automatically whenever you click **Save & Publish** in `https://fredcreedon.github.io/admin.html`.

## One-Time Setup
1. Unzip `public-repo-fredcreedon.github.io.zip` into your `fredcreedon.github.io` repo and push to `main`.
2. Create a **private** GitHub repository named **`info8019-private`**, unzip `private-repo-info8019-private.zip` into it, and push to `main`.
3. Create a GitHub **Fine-Grained Personal Access Token** scoped ONLY to `fredcreedon.github.io` and `info8019-private` with **Contents: Read and write**.
4. Open **`https://fredcreedon.github.io/admin.html`**, paste your token, pick 1 of the 6 business types, set your software product and passwords, and click **Save & Publish to GitHub Pages**.
