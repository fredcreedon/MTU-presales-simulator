# INFO8019 — Instructor Scenario-Authoring Guide & Master Prompt (v2.6)

Because the Pre-Sales Discovery Simulator is 100% data-driven, you **do not need to edit HTML or JavaScript** to create new scenarios. Any valid `.json` file matching the v2.6 schema can be validated and encrypted inside `private-tools/lecturer-tools.html` and dropped straight into `scenarios/`.

---

## Step 1: Choose a System Category & Assigned Software for the Year

Keep your 4 generic client archetypes focused on **one** of these 6 BIS-familiar system categories per semester so students carry the same software product cleanly from Week 6 discovery into their **Week 9 Solution Presentation (40%)**:

1. **CRM & Sales Platform** *(e.g. Salesforce Sales Cloud, HubSpot CRM, Dynamics 365 Sales, Zoho CRM)*
2. **Cloud ERP & Inventory** *(e.g. Odoo, Oracle NetSuite, Dynamics 365 Business Central, SAP Business One)*
3. **Omnichannel POS & Retail** *(e.g. Shopify POS, Square for Retail, Lightspeed, Toast)*
4. **IT Service Management (ITSM) & Workflow** *(e.g. ServiceNow, Jira Service Management, Freshservice, Zendesk)*
5. **BI & Enterprise Analytics** *(e.g. Microsoft Power BI, Tableau, Qlik Sense, Looker)*
6. **Managed Cybersecurity & Compliance** *(e.g. Trend Micro Vision One, CrowdStrike Falcon, Microsoft Defender + Entra, Sophos MDR)*

---

## Step 2: Fill In This 8-Line Instructor Brief

Before prompting an AI assistant, fill out these 8 lines:

```text
1. System Category (1–6): 
2. Assigned Software Product (Vendor/Tier): 
3. Client Company Name, Sector & Staff Size: 
4. Three Stakeholder Roles (Ops/Sales, IT/Security, Finance/CFO): 
5. Core Operational Pain & Rough Annual € Cost: 
6. Hidden Technical Blocker (Layer 2): 
7. Hidden GDPR / Compliance Blocker (Layer 2): 
8. Sustainability / Accessibility Constraint & Expected Verdict (GO / CONDITIONAL / NO_GO): 
```

---

## Step 3: Paste This Master Prompt Into Gemini / Claude

Copy the block below, attach your filled 8-line brief, and save the returned JSON to `private-tools/`:

```text
You are an academic assessment designer generating a JSON scenario file for the
INFO8019 Pre-Sales Discovery Simulator (v2.6 schema). Output ONLY valid JSON —
no markdown fences, no commentary.

STRICT BLUEPRINT REQUIREMENTS:
1. Top-level fields: id, title, version ("2.6"), systemCategory, assignedProduct,
   timing ({ examMinutes: 40, extendedMinutes: 50, warningMinutesLeft: 12,
   maxTurns: 14, minutesPerTurn: 2 }), brief ({ companyName, sector, snapshot,
   publicDrivers: [3 items] }), scoring ({ maxDiscoveryDepth: 25,
   maxQualification: 20, maxDiscipline: 15, situationSoftCap: 3,
   minQuestionsPerStakeholder: 2 }), dossierConfig ({ wordLimits:
   { quantifiedPain: 110, constraints: 85, bantEvidence: 45,
   verdictRationale: 130 }, expectedVerdict }), stakeholders (3), questions (23).
2. Stakeholders: 3 distinct realistic Irish B2B roles (Ops/Sales, IT/Security,
   Finance/CFO) with id, name, role, department, initials, accentColor,
   initialRapport (45–55), openingGreeting.
3. Questions (EXACTLY 23):
   - Ops/Sales: 6 Layer 1 (incl. 1 premature-pitch trap & 1 low-value S fact) + 2 Layer 2.
   - IT/Security: 6 Layer 1 (incl. 1 role-mismatch trap & 1 closed yes/no trap) + 2 Layer 2.
   - Finance/CFO: 5 Layer 1 (incl. 1 early-budget trap & 1 tech-jargon trap) + 2 Layer 2.
4. Cross-Stakeholder Layer 2 Flag Chains:
   - Every requiresFlags string MUST appear in unlocksFlags of another question.
   - At least 2 Layer 2 questions MUST unlock from a DIFFERENT stakeholder's clue
     (e.g. Ops pain unlocks IT GDPR probe & CFO real budget; IT constraint unlocks
     Ops accessibility probe & CFO revenue-at-risk probe).
5. Scoring Calibration:
   - Strong 14-turn consultative path hits 60.0 / 60.0 (25 Depth + 20 Qual + 15 Disc).
   - Mediocre surface path lands around 30–40 / 60.
   - Trap-heavy path lands under 15 / 60.
6. Client replies: 40–85 words, plain natural Irish B2B English, no corporate jargon.
   Include pinnableQuotes with suggestedBox ("pain" | "constraints" | "bant").
7. Tag values strictly limited to:
   - topic: "operations" | "tech_compliance" | "commercials"
   - spin: "S" | "P" | "I" | "N" | "NONE"
   - bant: "B" | "A" | "N" | "T" | "NONE"
   - constraint: "TECH" | "GDPR" | "SUSTAINABILITY" | "NONE"

INSTRUCTOR BRIEF:
[PASTE YOUR 8-LINE BRIEF HERE]
```

---

## Step 4: Validate, Print Instructor Pack & Encrypt

Open `private-tools/lecturer-tools.html` offline in your browser:
1. **Tab 3 (Validate JSON):** Load your generated `.json` to catch any orphaned `requiresFlags`, missing fields, or scoring imbalances.
2. **Tab 4 (Printable Instructor Pack):** Enter your semester's assigned software product and print a clean B&W 3-page A4 crib sheet (Cheat Sheet & Unlock Map, Question & Marking Key, and 40% Dossier Rubric).
3. **Tab 1 (Encrypt Exam Scenario):** Set your whiteboard Exam Code to generate `week6-exam.enc` (upload to GitHub Pages `scenarios/`) and `week6-master-key.json` (keep privately on your laptop).
