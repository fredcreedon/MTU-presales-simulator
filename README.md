# INFO8019 Pre-Sales Discovery Simulator (v2.6)

A 100% static, zero-build pre-sales discovery workbench built for **Year 4 BIS** (**INFO8019: Technology Pre-Sales Practice**). Runs directly on **GitHub Pages** with zero backend servers, zero recurring API costs, built-in dyslexia/voice accessibility, and a clear Canvas submission flow.

## What's New in v2.6

1. **Exact Date/Start/Submit/Elapsed-Time & Overtime Audit Stamps:** Every exported `.html` Dossier header, SHA-256 tamper-evident receipt, and `lecturer-tools.html` CSV now records exact local **Date & Start Time**, **Date & Submission Time**, **Allotted Time (`40m` / `50m +10m DSS`)**, **Actual Time Used**, and **Compliance Status (`ON TIME` / `OVERTIME`)**.
2. **6 Generic BIS-Familiar System Categories & `assignedProduct` Metadata:** Decouples discovery from vendor lock-in so you can swap the named software product year to year (CRM, Cloud ERP, POS, ITSM, BI/Analytics, or Managed Cybersecurity).
3. **Standalone Instructor Scenario-Authoring Guide (`INSTRUCTOR-SCENARIO-GUIDE.md`):** Includes an 8-line Case-Design Worksheet and a locked Master Prompt to generate new v2.6 `.json` scenarios without touching HTML or JS.
4. **Upgraded `private-tools/lecturer-tools.html` (Kept Offline & Gitignored):**
   - **Tab 1:** AES-256-GCM Exam Encryptor (with optional `assignedProduct` override).
   - **Tab 2:** Batch Verifier & 60/40 Grader with `Allotted`, `Used`, and `ON TIME / OVERTIME` columns + CSV export.
   - **Tab 3:** Built-in JSON Scenario Validator (checks orphaned flags, layer balance, and 60-mark calibration).
   - **Tab 4:** Printable B&W 3-page A4 **Instructor Pack Generator** synced directly to any scenario JSON.

## Publishing to GitHub Pages

1. Copy all files into your local repository clone (overwriting v2.5 files).
2. Confirm `git status` keeps `private-tools/` excluded via `.gitignore`.
3. Commit and push to `main`. (`index.html` uses `?v=2.6` cache-busting.)
