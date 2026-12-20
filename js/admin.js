// js/admin.js
// Private Lecturer Setup, Publishing, Batch Grading & Printable Crib-Sheet Portal (v3.0)
// Uses GitHub Two-Repo Architecture:
//   - Private Repo (info8019-private): stores all 6 business packs + semester-config.json (passwords & audit salts)
//   - Public Repo (MTU-presales-simulator): receives ONLY active-manifest.json + encrypted/published student scenarios

import { evaluateSession } from "./scoring.js";
import {
  base64ToBytes,
  buildCanonicalAuditString,
  bytesToBase64,
  bytesToHex,
  encryptScenarioEnvelope,
} from "./crypto.js";
import { escapeHtml } from "./storage.js";

const rootEl = document.getElementById("admin-app");
const AUTH_STORAGE_KEY = "info8019_admin_gh_auth_v3";

function detectGitHubPagesRepo() {
  let owner = "fredcreedon";
  let publicRepo = "MTU-presales-simulator";
  try {
    const host = window.location.hostname || "";
    const segs = (window.location.pathname || "").split("/").filter(Boolean);
    if (host.endsWith(".github.io")) {
      owner = host.replace(/\.github\.io$/i, "") || owner;
      // Project site (e.g. /MTU-presales-simulator/admin.html) vs user site (/admin.html)
      if (segs.length >= 1 && !segs[0].endsWith(".html")) {
        publicRepo = segs[0];
      } else {
        publicRepo = `${owner}.github.io`;
      }
    }
  } catch {
    // fallback to defaults
  }
  return { owner, publicRepo };
}

function getLiveStudentSiteUrl(owner, publicRepo) {
  if (publicRepo.toLowerCase() === `${owner}.github.io`.toLowerCase()) {
    return `https://${owner}.github.io/`;
  }
  return `https://${owner}.github.io/${publicRepo}/`;
}

const detected = detectGitHubPagesRepo();

const state = {
  connected: false,
  connecting: false,
  authError: "",
  owner: detected.owner,
  publicRepo: detected.publicRepo,
  privateRepo: "info8019-private",
  token: "",
  rememberToken: false,

  activeTab: "setup", // "setup" | "grade" | "crib" | "validator"
  catalog: [],
  packsCache: {}, // packId -> full pack json
  savedConfig: null, // persisted semester-config.json from private repo
  draftConfig: null, // editable copy in Tab 1
  showPasswords: false,
  publishing: false,
  publishLog: [],
  publishError: "",
  publishSuccessMsg: "",

  // Tab 2: Batch grading
  gradePackId: "",
  gradedRows: [],
  inspectIdx: null,
  showModelInInspector: true,

  // Tab 3: Printable crib sheets
  cribPackId: "",
  cribWeek: "week6",

  // Tab 4: Validator
  validatorResult: null,
  validatorScenario: null,
  validatorTargetPack: "crm",
  validatorTargetWeek: "week6",
  validatorSaving: false,

  toast: "",
};

// Restore saved repo/token prefs if user ticked "Remember on this laptop"
try {
  const savedAuth = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) || "null");
  if (savedAuth) {
    state.owner = savedAuth.owner || state.owner;
    // Prefer auto-detected project repo if previously cached default doesn't match hosted path
    state.publicRepo =
      savedAuth.publicRepo && savedAuth.publicRepo !== `${state.owner}.github.io`
        ? savedAuth.publicRepo
        : detected.publicRepo;
    state.privateRepo = savedAuth.privateRepo || state.privateRepo;
    state.token = savedAuth.token || "";
    state.rememberToken = Boolean(savedAuth.token);
  }
} catch {
  // ignore
}

function showToast(msg) {
  state.toast = msg;
  render();
  setTimeout(() => {
    if (state.toast === msg) {
      state.toast = "";
      render();
    }
  }, 3400);
}

function generateReadableCode(prefix = "BIS") {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // avoids 0/O and 1/I confusion on whiteboards
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `${prefix.toUpperCase()}-${suffix.slice(0, 3)}${suffix.slice(3)}`;
}

function generateRandomSalt() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}

function formatElapsed(startedIso, submittedIso, allowanceMins) {
  const startMs = new Date(startedIso).getTime();
  const submitMs = new Date(submittedIso).getTime();
  const usedSec = Math.max(0, Math.round((submitMs - startMs) / 1000));
  const m = Math.floor(usedSec / 60);
  const s = usedSec % 60;
  const usedLabel = `${m}m ${String(s).padStart(2, "0")}s`;
  const allowedSec = (Number(allowanceMins) || 40) * 60;
  const overSec = usedSec - allowedSec;
  if (overSec > 30) {
    const om = Math.floor(overSec / 60);
    const os = overSec % 60;
    return { usedSec, usedLabel, isOvertime: true, statusLabel: `OVERTIME (+${om}m ${String(os).padStart(2, "0")}s)` };
  }
  return { usedSec, usedLabel, isOvertime: false, statusLabel: "ON TIME" };
}

// =========================================================
// GITHUB REST API CLIENT (UTF-8 SAFE)
// =========================================================
function ghHeaders() {
  return {
    Authorization: `Bearer ${state.token.trim()}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };
}

async function ghGetFile(owner, repo, path) {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}?ts=${Date.now()}`;
  const res = await fetch(url, { headers: ghHeaders(), cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`GitHub GET ${repo}/${path} failed (${res.status}): ${body.message || res.statusText}`);
  }
  const meta = await res.json();
  const rawB64 = String(meta.content || "").replace(/\s+/g, "");
  const text = new TextDecoder().decode(base64ToBytes(rawB64));
  return { sha: meta.sha, text, json: JSON.parse(text) };
}

async function ghPutJson(owner, repo, path, obj, commitMessage) {
  let existingSha = null;
  const existing = await ghGetFile(owner, repo, path).catch(() => null);
  if (existing?.sha) existingSha = existing.sha;

  const text = JSON.stringify(obj, null, 2) + "\n";
  const contentB64 = bytesToBase64(new TextEncoder().encode(text));

  const payload = {
    message: commitMessage,
    content: contentB64,
    ...(existingSha ? { sha: existingSha } : {}),
  };

  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: ghHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`GitHub PUT ${repo}/${path} failed (${res.status}): ${body.message || res.statusText}`);
  }
  return res.json();
}

async function loadPack(packId) {
  if (state.packsCache[packId]) return state.packsCache[packId];
  const file = await ghGetFile(state.owner, state.privateRepo, `packs/${packId}.json`);
  if (!file?.json) throw new Error(`Could not find packs/${packId}.json in ${state.privateRepo}.`);
  state.packsCache[packId] = file.json;
  return file.json;
}

// =========================================================
// LOGIN & CONNECTION
// =========================================================
async function handleConnect(e) {
  if (e) e.preventDefault();
  if (!state.token.trim()) {
    state.authError = "Please paste your GitHub Fine-Grained Personal Access Token.";
    render();
    return;
  }

  state.connecting = true;
  state.authError = "";
  render();

  try {
    // 1. Verify private repo catalog + semester-config.json
    const catFile = await ghGetFile(state.owner, state.privateRepo, "packs/catalog.json");
    if (!catFile?.json) {
      throw new Error(`Connected to GitHub, but packs/catalog.json was not found in ${state.owner}/${state.privateRepo}. Make sure you pushed the private repo ZIP contents first.`);
    }
    state.catalog = catFile.json;

    const cfgFile = await ghGetFile(state.owner, state.privateRepo, "semester-config.json");
    const firstPack = state.catalog[0];
    const loadedCfg = cfgFile?.json || {
      version: "3.0",
      semesterLabel: "2026/27",
      activePackId: firstPack.packId,
      systemCategory: firstPack.systemCategory,
      assignedProduct: firstPack.defaultProduct,
      publishedAtIso: null,
      modes: {
        formative: { enabled: true, passwordRequired: false, password: generateReadableCode("W4"), auditSalt: generateRandomSalt() },
        exam_practice: { enabled: true, passwordRequired: true, password: generateReadableCode("W5"), auditSalt: generateRandomSalt() },
        summative: { enabled: true, passwordRequired: true, password: generateReadableCode("W6"), auditSalt: generateRandomSalt() },
      },
    };

    // 2. Verify public repo access
    const pubCheck = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(state.owner)}/${encodeURIComponent(state.publicRepo)}`,
      { headers: ghHeaders(), cache: "no-store" }
    );
    if (!pubCheck.ok) {
      throw new Error(`Could not access public repo ${state.owner}/${state.publicRepo} (${pubCheck.status}). Check your token's repository permissions.`);
    }

    // 3. Pre-load active pack
    await loadPack(loadedCfg.activePackId);

    state.savedConfig = JSON.parse(JSON.stringify(loadedCfg));
    state.draftConfig = JSON.parse(JSON.stringify(loadedCfg));
    state.gradePackId = loadedCfg.activePackId;
    state.cribPackId = loadedCfg.activePackId;
    state.validatorTargetPack = loadedCfg.activePackId;
    state.connected = true;
    state.connecting = false;

    if (state.rememberToken) {
      localStorage.setItem(
        AUTH_STORAGE_KEY,
        JSON.stringify({
          owner: state.owner,
          publicRepo: state.publicRepo,
          privateRepo: state.privateRepo,
          token: state.token.trim(),
        })
      );
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }

    render();
  } catch (err) {
    state.connecting = false;
    state.authError = err?.message || "Failed to connect to GitHub.";
    render();
  }
}

function handleSignOut() {
  localStorage.removeItem(AUTH_STORAGE_KEY);
  state.connected = false;
  state.token = "";
  state.rememberToken = false;
  state.packsCache = {};
  state.gradedRows = [];
  state.inspectIdx = null;
  render();
}

// =========================================================
// TAB 1: SAVE & PUBLISH SEMESTER TO GITHUB PAGES
// =========================================================
async function handlePublishSemester() {
  const cfg = JSON.parse(JSON.stringify(state.draftConfig));
  const catItem = state.catalog.find((c) => c.packId === cfg.activePackId);
  if (!catItem) return;

  cfg.systemCategory = catItem.systemCategory;
  cfg.assignedProduct = (cfg.assignedProduct || "").trim() || catItem.defaultProduct;
  cfg.semesterLabel = (cfg.semesterLabel || "").trim() || "2026/27";

  for (const mk of ["formative", "exam_practice", "summative"]) {
    const m = cfg.modes[mk];
    if (m.enabled && m.passwordRequired && !(m.password || "").trim()) {
      state.publishError = `Please enter or auto-generate a password for ${mk} (or untick Require Password).`;
      render();
      return;
    }
    if (!m.auditSalt) m.auditSalt = generateRandomSalt();
  }

  state.publishing = true;
  state.publishError = "";
  state.publishSuccessMsg = "";
  state.publishLog = ["Loading full business pack from private repository…"];
  render();

  try {
    const pack = await loadPack(cfg.activePackId);
    const nowIso = new Date().toISOString();
    cfg.publishedAtIso = nowIso;

    const manifest = {
      version: "3.0",
      semesterLabel: cfg.semesterLabel,
      packId: cfg.activePackId,
      systemCategory: cfg.systemCategory,
      assignedProduct: cfg.assignedProduct,
      publishedAtIso: nowIso,
      modes: {},
    };

    const slots = [
      ["formative", "week4", "Week 4 (Guided Practice)"],
      ["exam_practice", "week5", "Week 5 (Exam Practice)"],
      ["summative", "week6", "Week 6 (Summative Exam)"],
    ];

    for (const [modeKey, weekKey, label] of slots) {
      const mCfg = cfg.modes[modeKey];
      const masterSc = pack.scenarios[weekKey];
      const studentCopy = JSON.parse(JSON.stringify(masterSc));
      studentCopy.assignedProduct = cfg.assignedProduct;
      studentCopy.systemCategory = cfg.systemCategory;
      studentCopy.auditSalt = mCfg.auditSalt;
      delete studentCopy.modelDossier;
      delete studentCopy.benchmarkPaths;
      if (studentCopy.dossierConfig) delete studentCopy.dossierConfig.expectedVerdict;

      if (mCfg.passwordRequired) {
        const fname = `active-${weekKey}.enc`;
        state.publishLog.push(`Encrypting ${label} with AES-256-GCM…`);
        render();
        const envelope = await encryptScenarioEnvelope(studentCopy, mCfg.password.trim());
        state.publishLog.push(`Publishing scenarios/${fname} to ${state.publicRepo}…`);
        render();
        await ghPutJson(
          state.owner,
          state.publicRepo,
          `scenarios/${fname}`,
          envelope,
          `Publish encrypted ${label} (${cfg.activePackId})`
        );
        manifest.modes[modeKey] = {
          enabled: Boolean(mCfg.enabled),
          passwordRequired: true,
          file: `./scenarios/${fname}`,
          scenarioId: studentCopy.id,
        };
      } else {
        const fname = `active-${weekKey}.json`;
        state.publishLog.push(`Publishing open scenarios/${fname} to ${state.publicRepo}…`);
        render();
        await ghPutJson(
          state.owner,
          state.publicRepo,
          `scenarios/${fname}`,
          studentCopy,
          `Publish open ${label} (${cfg.activePackId})`
        );
        manifest.modes[modeKey] = {
          enabled: Boolean(mCfg.enabled),
          passwordRequired: false,
          file: `./scenarios/${fname}`,
          scenarioId: studentCopy.id,
        };
      }
    }

    state.publishLog.push(`Updating scenarios/active-manifest.json on ${state.publicRepo}…`);
    render();
    await ghPutJson(
      state.owner,
      state.publicRepo,
      "scenarios/active-manifest.json",
      manifest,
      `Set active semester: ${cfg.systemCategory} (${cfg.assignedProduct})`
    );

    state.publishLog.push(`Saving semester-config.json (passwords & audit salts) to ${state.privateRepo}…`);
    render();
    await ghPutJson(
      state.owner,
      state.privateRepo,
      "semester-config.json",
      cfg,
      `Save semester config: ${cfg.systemCategory} (${cfg.assignedProduct})`
    );

    state.savedConfig = JSON.parse(JSON.stringify(cfg));
    state.draftConfig = JSON.parse(JSON.stringify(cfg));
    state.gradePackId = cfg.activePackId;
    state.cribPackId = cfg.activePackId;
    state.publishing = false;
    const liveUrl = getLiveStudentSiteUrl(state.owner, state.publicRepo);
    state.publishSuccessMsg = `Published successfully! Live student site ${liveUrl} will reflect "${cfg.systemCategory} — ${cfg.assignedProduct}" within ~45–60 seconds.`;
    render();
  } catch (err) {
    state.publishing = false;
    state.publishError = err?.message || "Publishing failed.";
    render();
  }
}

// =========================================================
// TAB 2: BATCH VERIFY & GRADE (CANVAS .HTML SUBMISSIONS)
// =========================================================
async function handleGradeFiles(files) {
  if (!files?.length) return;
  try {
    const pack = await loadPack(state.gradePackId || state.savedConfig.activePackId);
    const cfg = state.savedConfig;
    const rows = [];

    for (const f of files) {
      try {
        const text = await f.text();
        const doc = new DOMParser().parseFromString(text, "text/html");
        const scriptEl = doc.getElementById("info8019-audit-receipt");
        if (!scriptEl) throw new Error("Missing embedded audit receipt.");
        const packet = JSON.parse(scriptEl.textContent);
        const payload = packet.audit.payload;
        const claimedHash = packet.audit.sha256;

        // Match scenario automatically from the pack (by scenarioId first, then by mode)
        const modeToWeek = { formative: "week4", exam_practice: "week5", summative: "week6" };
        let matchedScenario =
          Object.values(pack.scenarios).find((s) => s.id === payload.scenarioId) ||
          pack.scenarios[modeToWeek[payload.mode] || "week6"];

        const mCfg = cfg.modes[payload.mode] || { passwordRequired: false, password: "", auditSalt: "" };
        const usedPassword = mCfg.passwordRequired ? (mCfg.password || "") : "";
        const usedSalt = mCfg.auditSalt || "";

        // Check hash with active password/salt (and fallback to blank password in case mode was open)
        const checkHash = async (pw, salt) => {
          const canon = buildCanonicalAuditString(payload, pw, salt);
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canon));
          return bytesToHex(new Uint8Array(digest)) === claimedHash;
        };

        const hashOk =
          (await checkHash(usedPassword, usedSalt)) ||
          (await checkHash("", usedSalt)) ||
          (await checkHash("", ""));

        const evalRes = evaluateSession(matchedScenario, payload.turnSequence || []);
        const scoreMatches = Math.abs(evalRes.totalAuto - payload.scores.total) < 0.05 && evalRes.sequenceIntegrityValid;

        const allowance = payload.timeAllowanceMinutes ?? packet.timeAllowanceMinutes ?? 40;
        const timing = formatElapsed(payload.startedAt, payload.submittedAt, allowance);

        rows.push({
          fileName: f.name,
          studentId: packet.studentId || payload.studentId,
          studentName: packet.studentName || payload.studentName || "",
          mode: payload.mode,
          scenario: matchedScenario,
          hashOk,
          scoreMatches,
          status: hashOk && scoreMatches ? "VERIFIED" : !hashOk ? "HASH MISMATCH" : "SCORE TAMPERED",
          replay: evalRes,
          allowance,
          extendedTime: Boolean(payload.extendedTime ?? packet.extendedTime),
          timing,
          startedAt: payload.startedAt,
          submittedAt: payload.submittedAt,
          packet,
          manualPain: "",
          manualConstraints: "",
          manualVerdict: "",
        });
      } catch (err) {
        rows.push({
          fileName: f.name,
          studentId: f.name,
          studentName: "Parse Error",
          mode: "",
          scenario: null,
          hashOk: false,
          scoreMatches: false,
          status: "INVALID FILE",
          replay: { discoveryDepth: 0, qualification: 0, discipline: 0, totalAuto: 0 },
          allowance: 40,
          extendedTime: false,
          timing: { usedLabel: "—", statusLabel: "—", isOvertime: false },
          startedAt: "",
          submittedAt: "",
          packet: null,
          manualPain: "",
          manualConstraints: "",
          manualVerdict: "",
        });
      }
    }

    state.gradedRows = rows;
    state.inspectIdx = null;
    render();
  } catch (err) {
    showToast("Error verifying submissions: " + err.message);
  }
}

function getManualSum(r) {
  const vals = [r.manualPain, r.manualConstraints, r.manualVerdict].filter((v) => v !== "" && !isNaN(Number(v)));
  if (!vals.length) return null;
  return Math.round(vals.reduce((a, b) => a + Number(b), 0) * 10) / 10;
}

function handleExportGradingCsv() {
  const headers = [
    "StudentID", "StudentName", "Mode", "IntegrityStatus",
    "StartedAt", "SubmittedAt", "AllottedMins", "ExtendedTimeDSS", "ActualTimeUsed", "TimingStatus",
    "Auto_Depth_25", "Auto_Qual_20", "Auto_Disc_15", "Auto_Total_60",
    "Manual_Pain_15", "Manual_Constraints_10", "Manual_Verdict_15", "Manual_Total_40",
    "Grand_Total_100", "Scaled_30pct", "Verdict", "PinCount", "AuditShortCode"
  ];
  const csvEsc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [headers.join(",")];
  for (const r of state.gradedRows) {
    const mSum = getManualSum(r);
    const grand = mSum !== null ? (r.replay.totalAuto + mSum).toFixed(1) : "";
    const scaled = mSum !== null ? ((r.replay.totalAuto + mSum) * 0.3).toFixed(2) : "";
    lines.push([
      r.studentId, r.studentName, r.mode, r.status,
      r.startedAt ? new Date(r.startedAt).toLocaleString() : "",
      r.submittedAt ? new Date(r.submittedAt).toLocaleString() : "",
      r.allowance, r.extendedTime ? "YES" : "NO", r.timing.usedLabel, r.timing.statusLabel,
      r.replay.discoveryDepth, r.replay.qualification, r.replay.discipline, r.replay.totalAuto,
      r.manualPain, r.manualConstraints, r.manualVerdict, mSum ?? "",
      grand, scaled, r.packet?.dossier?.verdict || "", r.packet?.pins?.length ?? 0, r.packet?.audit?.shortCode || ""
    ].map(csvEsc).join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `INFO8019_${state.gradePackId || "Week6"}_Grades.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// =========================================================
// TAB 3: PRINTABLE 3-PAGE A4 INSTRUCTOR CRIB SHEET
// =========================================================
async function handleOpenInstructorCribSheet() {
  try {
    const pack = await loadPack(state.cribPackId);
    const sc = pack.scenarios[state.cribWeek];
    const weekLabelMap = { week4: "Week 4 — Guided Practice", week5: "Week 5 — Exam Practice", week6: "Week 6 — Summative Exam" };
    const modeKeyMap = { week4: "formative", week5: "exam_practice", week6: "summative" };
    const isActivePack = state.savedConfig?.activePackId === pack.packId;
    const assignedProduct = isActivePack ? state.savedConfig.assignedProduct : pack.defaultProduct;
    const modeCfg = isActivePack ? state.savedConfig.modes[modeKeyMap[state.cribWeek]] : null;
    const passwordDisplay = modeCfg
      ? modeCfg.passwordRequired
        ? modeCfg.password
        : "Open (No Password)"
      : "Not currently active semester pack";

    const stById = Object.fromEntries(sc.stakeholders.map((s) => [s.id, s]));
    const qByFlag = {};
    for (const q of sc.questions) {
      for (const fl of q.unlocksFlags || []) {
        qByFlag[fl] = q;
      }
    }

    const l2Rows = sc.questions
      .filter((q) => q.layer === 2)
      .map((q) => {
        const sources = (q.requiresFlags || []).map((f) => {
          const src = qByFlag[f];
          return src ? `${stById[src.stakeholderId]?.name} (${src.id})` : f;
        });
        return `<tr>
          <td><strong>${escapeHtml(stById[q.stakeholderId]?.name)}</strong><br/><span class="muted">${escapeHtml(q.id)}</span></td>
          <td>${escapeHtml(sources.join(" + "))}</td>
          <td>${escapeHtml(q.text)}</td>
          <td><strong>${escapeHtml(q.evaluation.spin)}/${escapeHtml(q.evaluation.bant)}/${escapeHtml(q.evaluation.constraint)}</strong></td>
        </tr>`;
      })
      .join("");

    const trapRows = sc.questions
      .filter((q) => q.evaluation.isTrap)
      .map((q) => `<tr>
        <td><strong>${escapeHtml(stById[q.stakeholderId]?.name)}</strong> (${escapeHtml(q.id)})</td>
        <td>${escapeHtml(q.text)}</td>
        <td>Rapport ${q.evaluation.rapportDelta}, Disc ${q.evaluation.points.discipline}</td>
      </tr>`)
      .join("");

    const allQRows = sc.questions
      .map((q) => `<tr>
        <td><strong>${escapeHtml(q.id)}</strong><br/>L${q.layer} • ${escapeHtml(stById[q.stakeholderId]?.initials || q.stakeholderId)}</td>
        <td>${escapeHtml(q.text)}<br/><span class="muted">${escapeHtml((q.pinnableQuotes?.[0]?.text || q.response).slice(0, 125))}${q.response.length > 125 ? "…" : ""}</span></td>
        <td>${escapeHtml(q.evaluation.spin)} / ${escapeHtml(q.evaluation.bant)} / ${escapeHtml(q.evaluation.constraint)}${q.evaluation.isTrap ? " <strong>[TRAP]</strong>" : ""}</td>
        <td style="text-align:center">${q.evaluation.rapportDelta >= 0 ? "+" : ""}${q.evaluation.rapportDelta}</td>
        <td style="text-align:center">${q.evaluation.points.discoveryDepth}/${q.evaluation.points.qualification}/${q.evaluation.points.discipline}</td>
      </tr>`)
      .join("");

    const md = sc.modelDossier || {};
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Instructor Pack — ${escapeHtml(sc.title)}</title>
<style>
  @page { size: A4 portrait; margin: 9mm 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Verdana, Arial, sans-serif; color: #111; background: #e5e5e5; font-size: 8.6pt; line-height: 1.38; }
  .bar { position: sticky; top: 0; background: #1e293b; color: #fff; padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
  .bar button { background: #0f766e; color: #fff; border: none; padding: 6px 14px; border-radius: 5px; font-weight: 700; cursor: pointer; }
  .page { width: 210mm; min-height: 297mm; margin: 14px auto; padding: 9mm 10mm; background: #fff; box-shadow: 0 2px 10px rgba(0,0,0,0.12); page-break-after: always; }
  .page:last-of-type { page-break-after: auto; }
  .hdr { border: 1.5px solid #111; background: #f3f4f6; padding: 7px 10px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; }
  .hdr h1 { margin: 0; font-size: 12pt; }
  .hdr .sub { font-size: 8pt; color: #333; margin-top: 2px; }
  h2 { font-size: 9.2pt; margin: 10px 0 5px 0; border-bottom: 1.2px solid #111; padding-bottom: 2px; }
  .grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 7px; }
  .box { border: 1px solid #333; padding: 6px 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 7.7pt; margin-bottom: 8px; }
  th, td { border: 1px solid #555; padding: 3.5px 5px; text-align: left; vertical-align: top; }
  th { background: #f3f4f6; font-weight: 700; }
  .muted { color: #555; font-size: 7.2pt; }
  .card { border: 1.2px solid #222; padding: 7px 9px; margin-bottom: 7px; }
  .meta-strip { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 8px; font-size: 7.8pt; }
  .meta-strip div { border: 1px solid #444; padding: 4px 6px; background: #fafafa; }
  @media print { body { background: #fff; } .bar { display: none; } .page { width: auto; min-height: auto; margin: 0; padding: 0; box-shadow: none; } }
</style>
</head>
<body>
  <div class="bar">
    <span><strong>CONFIDENTIAL INSTRUCTOR RESOURCE</strong> — ${escapeHtml(sc.title)} (3-Page A4 Pack)</span>
    <button onclick="window.print()">Print / Save PDF</button>
  </div>

  <!-- PAGE 1: CHEAT SHEET & UNLOCK MAP -->
  <section class="page">
    <div class="hdr">
      <div>
        <h1>INFO8019 Instructor Pack: ${escapeHtml(sc.brief.companyName)}</h1>
        <div class="sub">${escapeHtml(pack.systemCategory)} • ${escapeHtml(weekLabelMap[state.cribWeek])} • CONFIDENTIAL — DO NOT SHARE WITH STUDENTS</div>
      </div>
      <div style="font-weight:700;font-size:8.2pt">Page 1 of 3</div>
    </div>

    <div class="meta-strip">
      <div><strong>Assigned Product:</strong><br/>${escapeHtml(assignedProduct)}</div>
      <div><strong>Session Password:</strong><br/><span style="font-family:monospace;font-weight:700">${escapeHtml(passwordDisplay)}</span></div>
      <div><strong>Timing / Turns:</strong><br/>40m Std / 50m DSS • 14 Q</div>
      <div><strong>Expected Verdict:</strong><br/><strong>${escapeHtml(sc.dossierConfig.expectedVerdict || "CONDITIONAL")}</strong></div>
    </div>

    <h2>1. Client Brief Summary</h2>
    <p style="margin:0 0 6px 0">${escapeHtml(sc.brief.snapshot)}</p>
    <ul style="margin:0 0 8px 18px;padding:0">${sc.brief.publicDrivers.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>

    <h2>2. Buying Committee Profiles</h2>
    <div class="grid-3">
      ${sc.stakeholders.map((s) => `<div class="box">
        <strong>${escapeHtml(s.name)}</strong><br/>
        <span class="muted">${escapeHtml(s.role)} (${escapeHtml(s.department)}) • Start Rapport: ${s.initialRapport}</span>
        <p style="margin:4px 0 0 0;font-size:7.6pt">“${escapeHtml(s.openingGreeting)}”</p>
      </div>`).join("")}
    </div>

    <h2>3. Cross-Stakeholder Layer 2 Unlock Map (6 Deep Probes)</h2>
    <table>
      <thead><tr><th style="width:18%">Unlocked On</th><th style="width:24%">Triggered By (Layer 1)</th><th>Layer 2 Follow-Up Question</th><th style="width:15%">SPIN/BANT/Risk</th></tr></thead>
      <tbody>${l2Rows}</tbody>
    </table>

    <h2>4. Traps &amp; Credibility Penalties</h2>
    <table>
      <thead><tr><th style="width:22%">Stakeholder &amp; ID</th><th>Trap Question</th><th style="width:20%">Penalty</th></tr></thead>
      <tbody>${trapRows}</tbody>
    </table>
  </section>

  <!-- PAGE 2: FULL 23-QUESTION AUTOMATED MARKING KEY -->
  <section class="page">
    <div class="hdr">
      <div>
        <h1>Automated 60-Mark Question Key — ${escapeHtml(sc.brief.companyName)}</h1>
        <div class="sub">Depth /25 + Qualification /20 + Discipline /15 = 60 Auto Marks • Situation Soft Cap = ${sc.scoring.situationSoftCap}</div>
      </div>
      <div style="font-weight:700;font-size:8.2pt">Page 2 of 3</div>
    </div>

    <div class="card" style="background:#fafafa;font-size:7.8pt">
      <strong>Benchmark Score Calibration:</strong>
      Strong 14-turn path = <strong>${sc.benchmarkPaths?.strongScore ?? 60}/60</strong> (${escapeHtml((sc.benchmarkPaths?.strong || []).join(" → "))}) &nbsp;|&nbsp;
      Surface path = <strong>${sc.benchmarkPaths?.mediocreScore ?? "~35"}/60</strong> &nbsp;|&nbsp;
      Trap-heavy path = <strong>${sc.benchmarkPaths?.poorScore ?? "<15"}/60</strong>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:10%">ID / Role</th>
          <th>Question &amp; Core Fact Revealed</th>
          <th style="width:15%">Tags</th>
          <th style="width:7%">Rapp.</th>
          <th style="width:11%">D / Q / C</th>
        </tr>
      </thead>
      <tbody>${allQRows}</tbody>
    </table>
  </section>

  <!-- PAGE 3: 40% WRITTEN DOSSIER MODEL ANSWER & WEEK 9 BRIDGE -->
  <section class="page">
    <div class="hdr">
      <div>
        <h1>40% Written Dossier Rubric, Model Answer &amp; Week 9 Bridge</h1>
        <div class="sub">${escapeHtml(sc.brief.companyName)} • Assigned Product: ${escapeHtml(assignedProduct)}</div>
      </div>
      <div style="font-weight:700;font-size:8.2pt">Page 3 of 3</div>
    </div>

    <div class="card">
      <strong>Box 1: Quantified Business Pain &amp; Impact (Manual Rubric: /15 marks)</strong>
      <div class="muted" style="margin:2px 0 4px 0">Look for: cross-stakeholder synthesis + exact € annual pain + revenue/margin at risk + pinned verbatim quotes.</div>
      <p style="margin:0">${escapeHtml(md.quantifiedPain || "Refer to Layer 2 Ops and Finance replies.")}</p>
    </div>

    <div class="card">
      <strong>Box 2: Technical, GDPR &amp; Sustainability Constraints (Manual Rubric: /10 marks)</strong>
      <div class="muted" style="margin:2px 0 4px 0">Look for: all three dimensions—legacy tech/integration gate, specific GDPR exposure, and accessibility/ESG mandate.</div>
      <p style="margin:0">${escapeHtml(md.constraints || "Refer to IT and Ops Layer 2 replies.")}</p>
    </div>

    <div class="card">
      <strong>Box 3: BANT Commercial Qualification Matrix (Part of Boxes 3 &amp; 4: /15 marks)</strong>
      <table style="margin-top:4px;margin-bottom:0">
        <tbody>
          <tr><td style="width:14%"><strong>Budget</strong></td><td>${escapeHtml(md.bant?.B || "—")}</td></tr>
          <tr><td><strong>Authority</strong></td><td>${escapeHtml(md.bant?.A || "—")}</td></tr>
          <tr><td><strong>Need</strong></td><td>${escapeHtml(md.bant?.N || "—")}</td></tr>
          <tr><td><strong>Timeline</strong></td><td>${escapeHtml(md.bant?.T || "—")}</td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <strong>Box 4: Expected Commercial Verdict &amp; Next-Step Rationale (Part of Boxes 3 &amp; 4: /15 marks)</strong>
      <p style="margin:4px 0"><strong>Expected Verdict: ${escapeHtml(md.verdict || sc.dossierConfig.expectedVerdict || "CONDITIONAL")}</strong> (Note: if ${escapeHtml(assignedProduct)} lacks a mandatory client gate discovered above, a well-evidenced NO-GO or Conditional workaround also earns full marks.)</p>
      <p style="margin:0">${escapeHtml(md.verdictRationale || "")}</p>
    </div>

    <div class="card" style="background:#f3f4f6">
      <strong>Post-Lab Debrief &amp; Week 9 Solution Presentation (40%) Bridge</strong>
      <p style="margin:4px 0 0 0">${escapeHtml(md.week9Bridge || "")}</p>
    </div>
  </section>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank");
  } catch (err) {
    showToast("Could not build instructor pack: " + err.message);
  }
}

// =========================================================
// TAB 4: SCENARIO JSON VALIDATOR & PACK UPDATER
// =========================================================
function validateScenarioObject(sc) {
  const errors = [];
  const warnings = [];
  if (!sc || typeof sc !== "object") return { ok: false, errors: ["File is not a JSON object."], warnings };
  for (const field of ["id", "title", "brief", "timing", "scoring", "stakeholders", "questions", "dossierConfig"]) {
    if (!sc[field]) errors.push(`Missing top-level field: ${field}`);
  }
  if (errors.length) return { ok: false, errors, warnings };

  if (sc.stakeholders.length !== 3) warnings.push(`Expected 3 stakeholders, found ${sc.stakeholders.length}.`);
  if (sc.questions.length < 18) warnings.push(`Only ${sc.questions.length} questions found (23 recommended).`);

  const stIds = new Set(sc.stakeholders.map((s) => s.id));
  const unlockedAll = new Set();
  for (const q of sc.questions) {
    for (const fl of q.unlocksFlags || []) unlockedAll.add(fl);
  }
  const seenQIds = new Set();
  for (const q of sc.questions) {
    if (seenQIds.has(q.id)) errors.push(`Duplicate question id: ${q.id}`);
    seenQIds.add(q.id);
    if (!stIds.has(q.stakeholderId)) errors.push(`Question ${q.id} references unknown stakeholderId "${q.stakeholderId}".`);
    for (const rf of q.requiresFlags || []) {
      if (!unlockedAll.has(rf)) errors.push(`Orphaned prerequisite flag "${rf}" on ${q.id} (no question unlocks it).`);
    }
  }

  // Greedy max-score check over 14 turns
  let simBest = 0;
  if (!errors.length) {
    const picked = [];
    const flags = new Set();
    const used = new Set();
    for (let step = 0; step < (sc.timing.maxTurns || 14); step++) {
      let bestQ = null;
      let bestGain = -999;
      const baseScore = evaluateSession(sc, picked).totalAuto;
      for (const q of sc.questions) {
        if (used.has(q.id)) continue;
        if (q.layer === 2 && !(q.requiresFlags || []).every((f) => flags.has(f))) continue;
        const nextScore = evaluateSession(sc, [...picked, q.id]).totalAuto;
        const gain = nextScore - baseScore + (q.unlocksFlags?.length ? 0.25 : 0);
        if (gain > bestGain) {
          bestGain = gain;
          bestQ = q;
        }
      }
      if (!bestQ) break;
      picked.push(bestQ.id);
      used.add(bestQ.id);
      for (const f of bestQ.unlocksFlags || []) flags.add(f);
    }
    simBest = evaluateSession(sc, picked).totalAuto;
    if (simBest < 55) warnings.push(`Highest reachable 14-turn score is only ${simBest}/60 (aim for 58–60).`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      questions: sc.questions.length,
      layer2: sc.questions.filter((q) => q.layer === 2).length,
      traps: sc.questions.filter((q) => q.evaluation?.isTrap).length,
      maxReachableScore: simBest,
    },
  };
}

async function handleSaveValidatedScenarioToPack() {
  if (!state.validatorScenario || !state.validatorResult?.ok) return;
  state.validatorSaving = true;
  render();
  try {
    const pack = await loadPack(state.validatorTargetPack);
    const updatedPack = JSON.parse(JSON.stringify(pack));
    const scCopy = JSON.parse(JSON.stringify(state.validatorScenario));
    scCopy.version = "3.0";
    scCopy.systemCategory = updatedPack.systemCategory;
    scCopy.weekSlot = state.validatorTargetWeek;
    updatedPack.scenarios[state.validatorTargetWeek] = scCopy;

    await ghPutJson(
      state.owner,
      state.privateRepo,
      `packs/${state.validatorTargetPack}.json`,
      updatedPack,
      `Update ${state.validatorTargetPack} ${state.validatorTargetWeek} scenario (${scCopy.id})`
    );
    state.packsCache[state.validatorTargetPack] = updatedPack;
    state.validatorSaving = false;
    showToast(`Saved "${scCopy.brief.companyName}" into ${updatedPack.systemCategory} (${state.validatorTargetWeek}). Go to Tab 1 to Publish!`);
  } catch (err) {
    state.validatorSaving = false;
    showToast("Save failed: " + err.message);
  }
}

// =========================================================
// RENDERING VIEWS
// =========================================================
function renderLoginScreen() {
  return `
  <div class="flex-1 flex items-center justify-center p-4 sm:p-8">
    <div class="w-full max-w-xl bg-white border border-stone-200 rounded-xl shadow-sm overflow-hidden">
      <div class="px-6 py-5 bg-slate-900 text-white">
        <div class="text-xs font-bold uppercase tracking-wider text-teal-300">INFO8019 Lecturer Portal • Two-Repo Architecture</div>
        <h1 class="text-xl font-bold mt-1">Lecturer Setup, Passwords &amp; Grading</h1>
        <p class="text-xs text-slate-300 mt-1">Sign in with your GitHub Fine-Grained Token to manage your private scenarios, publish semester passwords, print instructor packs, and batch-grade Canvas submissions.</p>
      </div>

      <form id="login-form" class="p-6 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label class="block font-semibold text-slate-700 mb-1">GitHub Owner</label>
            <input type="text" data-auth-field="owner" value="${escapeHtml(state.owner)}" required class="w-full rounded-lg border border-stone-300 px-2.5 py-2 font-mono" />
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Public Site Repo</label>
            <input type="text" data-auth-field="publicRepo" value="${escapeHtml(state.publicRepo)}" required class="w-full rounded-lg border border-stone-300 px-2.5 py-2 font-mono" />
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Private Packs Repo</label>
            <input type="text" data-auth-field="privateRepo" value="${escapeHtml(state.privateRepo)}" required class="w-full rounded-lg border border-stone-300 px-2.5 py-2 font-mono" />
          </div>
        </div>

        <div>
          <label class="block text-xs font-semibold text-slate-700 mb-1">GitHub Fine-Grained Personal Access Token</label>
          <input type="password" data-auth-field="token" value="${escapeHtml(state.token)}" required autocomplete="off"
            placeholder="github_pat_…"
            class="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono" />
        </div>

        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input type="checkbox" data-action="toggle-remember" ${state.rememberToken ? "checked" : ""} class="w-4 h-4 accent-teal-700" />
          <span>Remember token on <strong>my own laptop</strong> (uncheck on shared classroom PCs)</span>
        </label>

        ${
          state.authError
            ? `<div class="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">${escapeHtml(state.authError)}</div>`
            : ""
        }

        <button type="submit" ${state.connecting ? "disabled" : ""}
          class="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-bold transition">
          ${state.connecting ? "Connecting to GitHub Repositories…" : "Sign In to Lecturer Portal →"}
        </button>

        <details class="p-3 rounded-lg bg-stone-50 border border-stone-200 text-xs text-slate-700 space-y-1.5">
          <summary class="font-bold text-slate-900 cursor-pointer">First-Time Setup: How to create your token (60 seconds)</summary>
          <ol class="list-decimal pl-4 space-y-1 mt-2 leading-relaxed">
            <li>Create a <strong>private</strong> GitHub repository named <code>info8019-private</code> and push the contents of <code>private-repo-info8019-private.zip</code> to it.</li>
            <li>On GitHub, go to <strong>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</strong>.</li>
            <li>Under <strong>Repository access</strong>, select <strong>Only select repositories</strong> and pick ONLY <code>${escapeHtml(state.publicRepo)}</code> and <code>${escapeHtml(state.privateRepo)}</code>.</li>
            <li>Under <strong>Repository permissions → Contents</strong>, choose <strong>Read and write</strong>, then generate and paste the token above (save a copy in your password manager).</li>
          </ol>
        </details>

        <div class="pt-2 border-t border-stone-200 text-center">
          <a href="./index.html" class="text-xs text-teal-800 hover:underline font-medium">← Return to Student Workbench</a>
        </div>
      </form>
    </div>
  </div>`;
}

function renderTopHeader() {
  const tabs = [
    ["setup", "1. Semester Setup & Passwords"],
    ["grade", "2. Batch Verify & Grade"],
    ["crib", "3. Printable Instructor Packs"],
    ["validator", "4. Custom JSON Validator"],
  ];
  return `
  <header class="bg-slate-900 text-white px-5 py-3.5">
    <div class="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="text-[11px] font-bold uppercase tracking-wider text-teal-300">INFO8019 Lecturer Portal • Connected to ${escapeHtml(state.owner)}</div>
        <h1 class="text-base sm:text-lg font-bold">Semester Config, Whiteboard Passwords &amp; Grading</h1>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <a href="./index.html" target="_blank" class="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200">Student Site ↗</a>
        <button type="button" data-action="sign-out" class="px-3 py-1.5 rounded-md bg-rose-900/70 hover:bg-rose-800 text-xs font-semibold text-rose-100">Sign Out</button>
      </div>
    </div>
    <div class="max-w-6xl mx-auto mt-3 flex flex-wrap gap-1.5">
      ${tabs
        .map(
          ([k, lbl]) => `
        <button type="button" data-action="set-tab" data-tab="${k}"
          class="px-3.5 py-1.5 rounded-md text-xs font-semibold transition ${
            state.activeTab === k ? "bg-teal-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"
          }">${lbl}</button>`
        )
        .join("")}
    </div>
  </header>`;
}

function renderTabSetup() {
  const saved = state.savedConfig;
  const draft = state.draftConfig;
  const activeCat = state.catalog.find((c) => c.packId === draft.activePackId) || state.catalog[0];

  const modeRows = [
    ["formative", "Week 4 — Guided Practice", "Training wheels on (coaching + rapport + Layer 2 badges)"],
    ["exam_practice", "Week 5 — Exam Practice", "Zero-hint dress rehearsal + full post-submission Debrief"],
    ["summative", "Week 6 — Summative Exam", "Locked zero-hint exam; automated score hidden from student"],
  ];

  return `
  <div class="space-y-6">
    <!-- QUICK-RETRIEVE WHITEBOARD PASSWORDS CARD -->
    <section class="bg-white border-2 border-teal-700 rounded-xl overflow-hidden shadow-xs">
      <div class="px-5 py-3.5 bg-teal-900 text-white flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="text-[11px] font-semibold text-teal-200">Currently Saved &amp; Active Semester (${escapeHtml(saved.semesterLabel || "2026/27")})</div>
          <div class="text-base font-bold">${escapeHtml(saved.systemCategory)} — ${escapeHtml(saved.assignedProduct)}</div>
        </div>
        <button type="button" data-action="toggle-show-pw" class="px-3 py-1.5 rounded-md bg-teal-800 hover:bg-teal-700 text-xs font-semibold">
          ${state.showPasswords ? "Hide Passwords" : "Reveal All Passwords"}
        </button>
      </div>
      <div class="p-4 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
        <div class="p-3 rounded-lg bg-indigo-50/70 border border-indigo-200 space-y-1">
          <div class="font-bold text-indigo-950">Guided Tutorial</div>
          <div class="text-indigo-800">Always Open — No Password</div>
          <div class="text-[11px] text-indigo-700">Harbour Bakehouse (Cloud POS)</div>
        </div>
        ${modeRows
          .map(([mk, title]) => {
            const m = saved.modes[mk];
            const pw = m.password || "";
            return `<div class="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
              <div class="flex items-center justify-between gap-1">
                <span class="font-bold text-slate-900">${title}</span>
                <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${!m.enabled ? "bg-stone-200 text-slate-500" : m.passwordRequired ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"}">
                  ${!m.enabled ? "OFF" : m.passwordRequired ? "LOCKED" : "OPEN"}
                </span>
              </div>
              ${
                m.enabled && m.passwordRequired
                  ? `<div class="flex items-center justify-between gap-2 bg-white border border-stone-300 rounded px-2 py-1">
                      <span class="font-mono font-bold text-slate-900">${state.showPasswords ? escapeHtml(pw) : "••••••••••"}</span>
                      <button type="button" data-action="copy-text" data-copy="${escapeHtml(pw)}" class="text-[11px] text-teal-800 font-bold hover:underline">Copy</button>
                    </div>`
                  : `<div class="text-slate-500">${m.enabled ? "Open without password" : "Disabled on student site"}</div>`
              }
            </div>`;
          })
          .join("")}
      </div>
    </section>

    <!-- STEP 1: PICK 1 OF 6 GENERIC BUSINESS TYPES -->
    <section class="bg-white border border-stone-200 rounded-xl p-5 space-y-4 shadow-xs">
      <div>
        <h2 class="text-sm font-bold text-slate-900">Step 1: Choose 1 of the 6 Generic Business / System Types for This Semester</h2>
        <p class="text-xs text-slate-600 mt-0.5">Each pack includes 3 distinct Irish B2B client scripts (Week 4 Guided Practice, Week 5 Exam Practice, and Week 6 Unseen Exam).</p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        ${state.catalog
          .map((cat) => {
            const selected = draft.activePackId === cat.packId;
            return `<button type="button" data-action="pick-pack" data-pack-id="${escapeHtml(cat.packId)}"
              class="text-left p-3.5 rounded-xl border transition space-y-1.5 ${
                selected ? "bg-teal-50 border-teal-600 ring-2 ring-teal-600/30" : "bg-white border-stone-200 hover:border-slate-400 hover:bg-stone-50"
              }">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-bold text-teal-800">Option ${cat.order}</span>
                ${selected ? `<span class="px-2 py-0.5 rounded-full bg-teal-700 text-white text-[10px] font-bold">Selected</span>` : ""}
              </div>
              <div class="text-sm font-bold text-slate-900">${escapeHtml(cat.systemCategory)}</div>
              <p class="text-[11.5px] text-slate-600 leading-snug">${escapeHtml(cat.summary)}</p>
              <div class="pt-1.5 border-t border-stone-200 text-[10.5px] text-slate-500 space-y-0.5">
                <div><strong>W4:</strong> ${escapeHtml(cat.scenarioTitles.week4)}</div>
                <div><strong>W5:</strong> ${escapeHtml(cat.scenarioTitles.week5)}</div>
                <div><strong>W6:</strong> ${escapeHtml(cat.scenarioTitles.week6)}</div>
              </div>
            </button>`;
          })
          .join("")}
      </div>
    </section>

    <!-- STEP 2: SOFTWARE OF CHOICE & SEMESTER LABEL -->
    <section class="bg-white border border-stone-200 rounded-xl p-5 space-y-4 shadow-xs">
      <h2 class="text-sm font-bold text-slate-900">Step 2: Set Software Product Students Are Selling This Year</h2>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div class="md:col-span-2 space-y-2">
          <label class="block font-semibold text-slate-700">Assigned Software Product (shown on Student Home, Client Brief &amp; Dossier)</label>
          <input type="text" data-draft-cfg="assignedProduct" value="${escapeHtml(draft.assignedProduct)}"
            placeholder="e.g. Salesforce Sales Cloud"
            class="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-semibold text-slate-900" />
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] text-slate-500">Quick-pick:</span>
            ${(activeCat?.suggestedProducts || [])
              .map(
                (prod) => `<button type="button" data-action="quick-product" data-product="${escapeHtml(prod)}"
                  class="px-2.5 py-1 rounded-full border border-stone-300 bg-stone-50 hover:bg-teal-50 hover:border-teal-500 text-[11px] font-medium text-slate-700">${escapeHtml(prod)}</button>`
              )
              .join("")}
          </div>
        </div>
        <div>
          <label class="block font-semibold text-slate-700 mb-2">Semester / Year Label</label>
          <input type="text" data-draft-cfg="semesterLabel" value="${escapeHtml(draft.semesterLabel)}"
            placeholder="e.g. Semester 1 2026/27"
            class="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-slate-900" />
        </div>
      </div>
    </section>

    <!-- STEP 3: ACCESS & PASSWORDS PER WEEK -->
    <section class="bg-white border border-stone-200 rounded-xl p-5 space-y-4 shadow-xs">
      <div>
        <h2 class="text-sm font-bold text-slate-900">Step 3: Configure Mode Access &amp; Whiteboard Passwords</h2>
        <p class="text-xs text-slate-600 mt-0.5">Any mode with <strong>Require Password</strong> ticked is AES-256-GCM encrypted in your browser before publishing so students cannot read the scenario in GitHub.</p>
      </div>

      <div class="space-y-3 text-xs">
        ${modeRows
          .map(([mk, title, sub]) => {
            const m = draft.modes[mk];
            return `<div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
              <div class="lg:col-span-4">
                <div class="font-bold text-slate-900 text-sm">${title}</div>
                <div class="text-[11px] text-slate-500">${sub}</div>
              </div>
              <div class="lg:col-span-3 flex flex-wrap gap-3">
                <label class="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer">
                  <input type="checkbox" data-mode-toggle="${mk}:enabled" ${m.enabled ? "checked" : ""} class="w-4 h-4 accent-teal-700" />
                  Enabled
                </label>
                <label class="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer">
                  <input type="checkbox" data-mode-toggle="${mk}:passwordRequired" ${m.passwordRequired ? "checked" : ""} class="w-4 h-4 accent-teal-700" />
                  Require Password
                </label>
              </div>
              <div class="lg:col-span-5 flex items-center gap-2">
                <input type="text" data-mode-pw="${mk}" value="${escapeHtml(m.password || "")}" ${!m.passwordRequired ? "disabled" : ""}
                  placeholder="Enter whiteboard password"
                  class="flex-1 rounded-lg border border-stone-300 bg-white disabled:bg-stone-100 disabled:text-slate-400 px-3 py-1.5 font-mono text-xs" />
                <button type="button" data-action="gen-pw" data-mode="${mk}" ${!m.passwordRequired ? "disabled" : ""}
                  class="px-2.5 py-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-100 disabled:opacity-40 text-xs font-semibold">
                  🎲 Random
                </button>
              </div>
            </div>`;
          })
          .join("")}
      </div>

      ${state.publishError ? `<div class="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">${escapeHtml(state.publishError)}</div>` : ""}
      ${state.publishSuccessMsg ? `<div class="p-3.5 rounded-lg bg-emerald-50 border border-emerald-300 text-xs text-emerald-900 font-semibold">${escapeHtml(state.publishSuccessMsg)}</div>` : ""}
      ${
        state.publishLog.length
          ? `<div class="p-3 rounded-lg bg-slate-900 text-teal-200 font-mono text-[11px] space-y-1">
              ${state.publishLog.map((l) => `<div>› ${escapeHtml(l)}</div>`).join("")}
            </div>`
          : ""
      }

      <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-stone-200">
        <span class="text-xs text-slate-500">Publishes encrypted files to <code>${escapeHtml(state.publicRepo)}</code> and saves passwords to <code>${escapeHtml(state.privateRepo)}</code>.</span>
        <button type="button" data-action="publish-semester" ${state.publishing ? "disabled" : ""}
          class="px-6 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-bold shadow-sm">
          ${state.publishing ? "Encrypting & Publishing…" : "Save & Publish to GitHub Pages →"}
        </button>
      </div>
    </section>
  </div>`;
}

function renderTabGrade() {
  const rows = state.gradedRows;
  const verified = rows.filter((r) => r.status === "VERIFIED").length;
  const inspected = state.inspectIdx !== null ? rows[state.inspectIdx] : null;

  return `
  <div class="space-y-5">
    <section class="bg-white border border-stone-200 rounded-xl p-5 space-y-4 shadow-xs">
      <div>
        <h2 class="text-sm font-bold text-slate-900">Batch Verify &amp; Grade Canvas Submissions (Zero Master-Key Files Needed)</h2>
        <p class="text-xs text-slate-600 mt-0.5">Automatically uses your private pack and saved passwords/salts from <code>${escapeHtml(state.privateRepo)}</code>. Drop in all 30–40 student <code>.html</code> files downloaded from Canvas.</p>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4 items-end text-xs">
        <div>
          <label class="block font-semibold text-slate-700 mb-1">Business Pack to Grade Against</label>
          <select data-action="set-grade-pack" class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2">
            ${state.catalog
              .map((c) => `<option value="${escapeHtml(c.packId)}" ${state.gradePackId === c.packId ? "selected" : ""}>${c.order}. ${escapeHtml(c.systemCategory)}${state.savedConfig?.activePackId === c.packId ? " (Active)" : ""}</option>`)
              .join("")}
          </select>
        </div>
        <div>
          <label class="block font-semibold text-slate-700 mb-1">Select Student Submission Files (.html)</label>
          <input type="file" id="grade-files-input" accept=".html,.htm" multiple class="w-full rounded-lg border border-stone-300 bg-stone-50 p-1.5" />
        </div>
        <div class="flex justify-end">
          <button type="button" data-action="export-csv" ${rows.length === 0 ? "disabled" : ""}
            class="w-full md:w-auto px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-40 text-white text-xs font-bold">
            ⬇ Export Grading CSV (Excel / Canvas)
          </button>
        </div>
      </div>
    </section>

    ${
      rows.length > 0
        ? `<section class="bg-white border border-stone-200 rounded-xl overflow-hidden shadow-xs">
            <div class="px-5 py-3 bg-stone-50 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="font-bold text-slate-800">${rows.length} submissions loaded • ${verified} cryptographically verified</span>
              <span class="text-slate-500">Click <strong>Mark Dossier</strong> to inspect 4-Box answers beside the gold-standard model answer</span>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-xs text-left border-collapse">
                <thead class="bg-stone-100 text-slate-600 text-[11px]">
                  <tr>
                    <th class="p-3">Student</th>
                    <th class="p-3">Integrity</th>
                    <th class="p-3">Allotted / Used</th>
                    <th class="p-3">Auto /60</th>
                    <th class="p-3">Verdict</th>
                    <th class="p-3">Manual /40</th>
                    <th class="p-3">Total /100</th>
                    <th class="p-3">Action</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-stone-200">
                  ${rows
                    .map((r, idx) => {
                      const mSum = getManualSum(r);
                      const total = mSum !== null ? (r.replay.totalAuto + mSum).toFixed(1) : "—";
                      const intBadge =
                        r.status === "VERIFIED"
                          ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">VERIFIED</span>`
                          : `<span class="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold">${escapeHtml(r.status)}</span>`;
                      const timeBadge = r.timing.isOvertime
                        ? `<span class="text-rose-700 font-bold">${escapeHtml(r.timing.statusLabel)}</span>`
                        : `<span class="text-emerald-800 font-semibold">ON TIME</span>`;
                      return `<tr class="hover:bg-stone-50 ${state.inspectIdx === idx ? "bg-teal-50/50" : ""}">
                        <td class="p-3"><div class="font-bold text-slate-900">${escapeHtml(r.studentId)}</div><div class="text-[11px] text-slate-500">${escapeHtml(r.studentName)}</div></td>
                        <td class="p-3">${intBadge}</td>
                        <td class="p-3 font-mono text-[11px]">
                          <div>${r.allowance}m${r.extendedTime ? " (+10m)" : ""} • Used ${escapeHtml(r.timing.usedLabel)}</div>
                          <div>${timeBadge}</div>
                        </td>
                        <td class="p-3"><span class="font-bold text-teal-800">${r.replay.totalAuto.toFixed(1)}/60</span><div class="text-[10.5px] font-mono text-slate-500">${r.replay.discoveryDepth}/${r.replay.qualification}/${r.replay.discipline}</div></td>
                        <td class="p-3 font-semibold">${escapeHtml(r.packet?.dossier?.verdict || "—")}</td>
                        <td id="manual-cell-${idx}" class="p-3 font-semibold">${mSum !== null ? mSum.toFixed(1) + "/40" : "<span class='text-slate-400'>Pending</span>"}</td>
                        <td id="total-cell-${idx}" class="p-3 font-bold">${total}</td>
                        <td class="p-3"><button type="button" data-action="inspect-row" data-idx="${idx}" class="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold">Mark Dossier</button></td>
                      </tr>`;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
          </section>`
        : ""
    }

    ${
      inspected && inspected.packet
        ? (() => {
            const d = inspected.packet.dossier;
            const md = inspected.scenario?.modelDossier || {};
            const pinsFor = (box) => {
              const list = (inspected.packet.pins || []).filter((p) => p.assignedBox === box);
              if (!list.length) return `<p class="text-[11px] text-slate-400">No quotes attached.</p>`;
              return `<ul class="list-disc pl-4 text-[11.5px] text-slate-600 space-y-0.5">${list.map((p) => `<li>“${escapeHtml(p.text)}” — ${escapeHtml(p.stakeholderName)}</li>`).join("")}</ul>`;
            };
            return `
            <section class="bg-white border-2 border-teal-700 rounded-xl p-5 space-y-4 shadow-md">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-3">
                <div>
                  <h3 class="text-sm font-bold text-slate-900">${escapeHtml(inspected.studentName)} (${escapeHtml(inspected.studentId)}) — Qualitative Marking (/40)</h3>
                  <div class="text-xs text-slate-600">
                    Auto: <strong>${inspected.replay.totalAuto}/60</strong> • Allotted: ${inspected.allowance}m${inspected.extendedTime ? " (+10m DSS)" : ""} • Used: <strong>${escapeHtml(inspected.timing.usedLabel)} (${escapeHtml(inspected.timing.statusLabel)})</strong>
                  </div>
                </div>
                <button type="button" data-action="close-inspector" class="text-xs font-semibold text-slate-500 hover:text-slate-900">Close ✕</button>
              </div>

              <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
                <div class="lg:col-span-7 space-y-3">
                  <div class="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                    <div class="font-bold text-teal-800">Box 1: Quantified Pain (Max 15)</div>
                    <p class="whitespace-pre-wrap text-slate-800">${escapeHtml(d.quantifiedPain || "—")}</p>
                    ${pinsFor("pain")}
                  </div>
                  <div class="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                    <div class="font-bold text-teal-800">Box 2: Tech, GDPR &amp; Sustainability Constraints (Max 10)</div>
                    <p class="whitespace-pre-wrap text-slate-800">${escapeHtml(d.constraintsSummary || "—")}</p>
                    ${pinsFor("constraints")}
                  </div>
                  <div class="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                    <div class="font-bold text-teal-800">Boxes 3 &amp; 4: BANT &amp; Verdict (Max 15)</div>
                    <div class="grid grid-cols-2 gap-1.5 text-[11px]">
                      ${["B", "A", "N", "T"].map((k) => `<div class="p-1.5 bg-white border border-stone-200 rounded"><strong>${k} (${escapeHtml(d.bant[k].status)}):</strong> ${escapeHtml(d.bant[k].evidence || "—")}</div>`).join("")}
                    </div>
                    <div class="font-bold text-slate-900 pt-1">Student Verdict: ${escapeHtml(d.verdict)}</div>
                    <p class="whitespace-pre-wrap text-slate-800">${escapeHtml(d.verdictRationale || "—")}</p>
                    ${pinsFor("bant")}
                  </div>
                </div>

                <div class="lg:col-span-5 space-y-3">
                  <div class="bg-teal-50/70 border border-teal-200 rounded-xl p-4 space-y-3">
                    <div class="font-bold text-teal-950">Enter Manual Rubric Marks (/40)</div>
                    <div class="grid grid-cols-3 gap-2">
                      <div>
                        <label class="block text-[11px] font-semibold mb-1">Box 1 (/15)</label>
                        <input type="number" min="0" max="15" step="0.5" data-manual-field="manualPain" value="${escapeHtml(inspected.manualPain)}" class="w-full rounded border border-stone-300 bg-white px-2 py-1.5" />
                      </div>
                      <div>
                        <label class="block text-[11px] font-semibold mb-1">Box 2 (/10)</label>
                        <input type="number" min="0" max="10" step="0.5" data-manual-field="manualConstraints" value="${escapeHtml(inspected.manualConstraints)}" class="w-full rounded border border-stone-300 bg-white px-2 py-1.5" />
                      </div>
                      <div>
                        <label class="block text-[11px] font-semibold mb-1">Box 3–4 (/15)</label>
                        <input type="number" min="0" max="15" step="0.5" data-manual-field="manualVerdict" value="${escapeHtml(inspected.manualVerdict)}" class="w-full rounded border border-stone-300 bg-white px-2 py-1.5" />
                      </div>
                    </div>
                  </div>

                  <div class="bg-stone-50 border border-stone-300 rounded-xl p-4 space-y-2 text-[11.5px]">
                    <div class="font-bold text-slate-900">Gold-Standard Model Answer Reference (${escapeHtml(md.verdict || "CONDITIONAL")})</div>
                    <div><strong>Pain:</strong> ${escapeHtml(md.quantifiedPain || "—")}</div>
                    <div><strong>Constraints:</strong> ${escapeHtml(md.constraints || "—")}</div>
                    <div><strong>Verdict:</strong> ${escapeHtml(md.verdictRationale || "—")}</div>
                  </div>
                </div>
              </div>
            </section>`;
          })()
        : ""
    }
  </div>`;
}

function renderTabCrib() {
  const activeCat = state.catalog.find((c) => c.packId === state.cribPackId) || state.catalog[0];
  return `
  <section class="bg-white border border-stone-200 rounded-xl p-6 space-y-5 shadow-xs max-w-3xl">
    <div>
      <h2 class="text-base font-bold text-slate-900">Printable 3-Page A4 Instructor Crib Sheets</h2>
      <p class="text-xs text-slate-600 mt-1">Generates a clean, black-and-white laser-printable 3-page A4 instructor resource directly from your private scenario pack: <strong>Page 1</strong> (Cheat Sheet, Password &amp; Cross-Stakeholder Unlock Map), <strong>Page 2</strong> (Full 23-Question Marking Key &amp; 60/60 Path), and <strong>Page 3</strong> (40% Dossier Model Answer &amp; Week 9 Bridge).</p>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
      <div>
        <label class="block font-semibold text-slate-700 mb-1">1. Select Business / System Pack</label>
        <select data-action="set-crib-pack" class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2">
          ${state.catalog
            .map((c) => `<option value="${escapeHtml(c.packId)}" ${state.cribPackId === c.packId ? "selected" : ""}>${c.order}. ${escapeHtml(c.systemCategory)}${state.savedConfig?.activePackId === c.packId ? " (Active)" : ""}</option>`)
            .join("")}
        </select>
      </div>
      <div>
        <label class="block font-semibold text-slate-700 mb-1">2. Select Week Scenario</label>
        <select data-action="set-crib-week" class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2">
          <option value="week4" ${state.cribWeek === "week4" ? "selected" : ""}>Week 4 (Guided): ${escapeHtml(activeCat?.scenarioTitles?.week4 || "")}</option>
          <option value="week5" ${state.cribWeek === "week5" ? "selected" : ""}>Week 5 (Exam Practice): ${escapeHtml(activeCat?.scenarioTitles?.week5 || "")}</option>
          <option value="week6" ${state.cribWeek === "week6" ? "selected" : ""}>Week 6 (Summative Exam): ${escapeHtml(activeCat?.scenarioTitles?.week6 || "")}</option>
        </select>
      </div>
    </div>

    <button type="button" data-action="open-crib" class="px-5 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-bold shadow-sm">
      🖨 Open Printable 3-Page A4 Instructor Pack ↗
    </button>
  </section>`;
}

function renderTabValidator() {
  const res = state.validatorResult;
  return `
  <section class="bg-white border border-stone-200 rounded-xl p-6 space-y-5 shadow-xs max-w-3xl">
    <div>
      <h2 class="text-base font-bold text-slate-900">Custom Scenario JSON Validator &amp; Pack Updater</h2>
      <p class="text-xs text-slate-600 mt-1">If you author a brand-new scenario using <code>INSTRUCTOR-SCENARIO-GUIDE.md</code>, drop the <code>.json</code> file here to validate schema structure, check for orphaned Layer 2 flags, test 60-mark reachability, and optionally save it into your private repo.</p>
    </div>

    <div>
      <label class="block text-xs font-semibold text-slate-700 mb-1">Select Custom Scenario (.json)</label>
      <input type="file" id="validator-file-input" accept=".json" class="w-full text-xs border border-stone-300 rounded-lg p-2 bg-stone-50" />
    </div>

    ${
      res
        ? `<div class="p-4 rounded-xl border text-xs space-y-3 ${res.ok ? "bg-emerald-50 border-emerald-300 text-emerald-950" : "bg-rose-50 border-rose-300 text-rose-950"}">
            <div class="font-bold text-sm">${res.ok ? "✓ Valid Scenario JSON — Ready to Save" : "✗ Validation Errors Found"}</div>
            ${
              res.stats
                ? `<div>Questions: <strong>${res.stats.questions}</strong> • Layer 2: <strong>${res.stats.layer2}</strong> • Traps: <strong>${res.stats.traps}</strong> • Best 14-turn score: <strong>${res.stats.maxReachableScore}/60</strong></div>`
                : ""
            }
            ${res.errors.length ? `<ul class="list-disc pl-4 space-y-0.5 text-rose-800">${res.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : ""}
            ${res.warnings.length ? `<ul class="list-disc pl-4 space-y-0.5 text-amber-900">${res.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : ""}
            ${
              res.ok
                ? `<div class="pt-3 border-t border-emerald-200 grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                    <div>
                      <label class="block font-semibold mb-1">Target Pack</label>
                      <select data-action="set-val-pack" class="w-full rounded border border-stone-300 bg-white px-2 py-1.5">
                        ${state.catalog.map((c) => `<option value="${escapeHtml(c.packId)}" ${state.validatorTargetPack === c.packId ? "selected" : ""}>${escapeHtml(c.shortName)}</option>`).join("")}
                      </select>
                    </div>
                    <div>
                      <label class="block font-semibold mb-1">Target Slot</label>
                      <select data-action="set-val-week" class="w-full rounded border border-stone-300 bg-white px-2 py-1.5">
                        <option value="week4" ${state.validatorTargetWeek === "week4" ? "selected" : ""}>Week 4 (Guided)</option>
                        <option value="week5" ${state.validatorTargetWeek === "week5" ? "selected" : ""}>Week 5 (Exam Practice)</option>
                        <option value="week6" ${state.validatorTargetWeek === "week6" ? "selected" : ""}>Week 6 (Summative)</option>
                      </select>
                    </div>
                    <button type="button" data-action="save-validated" ${state.validatorSaving ? "disabled" : ""}
                      class="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-bold">
                      ${state.validatorSaving ? "Saving…" : "Save to Private Repo"}
                    </button>
                  </div>`
                : ""
            }
          </div>`
        : ""
    }
  </section>`;
}

function render() {
  let html = "";
  if (!state.connected) {
    html = renderLoginScreen();
  } else {
    html = renderTopHeader();
    html += `<main class="flex-1 max-w-6xl w-full mx-auto p-5">`;
    if (state.activeTab === "setup") html += renderTabSetup();
    else if (state.activeTab === "grade") html += renderTabGrade();
    else if (state.activeTab === "crib") html += renderTabCrib();
    else html += renderTabValidator();
    html += `</main>`;
  }

  if (state.toast) {
    html += `<div class="fixed bottom-4 right-4 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg max-w-md">${escapeHtml(state.toast)}</div>`;
  }

  rootEl.innerHTML = html;

  const loginForm = document.getElementById("login-form");
  if (loginForm) loginForm.addEventListener("submit", handleConnect);

  const gradeFiles = document.getElementById("grade-files-input");
  if (gradeFiles) gradeFiles.addEventListener("change", (e) => handleGradeFiles(Array.from(e.target.files || [])));

  const valFile = document.getElementById("validator-file-input");
  if (valFile) {
    valFile.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const sc = parsed.scenario || parsed;
        state.validatorScenario = sc;
        state.validatorResult = validateScenarioObject(sc);
      } catch (err) {
        state.validatorScenario = null;
        state.validatorResult = { ok: false, errors: ["Invalid JSON file: " + err.message], warnings: [] };
      }
      render();
    });
  }
}

rootEl.addEventListener("click", (e) => {
  const target = e.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  if (action === "sign-out") {
    handleSignOut();
  } else if (action === "set-tab") {
    state.activeTab = target.dataset.tab;
    render();
  } else if (action === "toggle-show-pw") {
    state.showPasswords = !state.showPasswords;
    render();
  } else if (action === "copy-text") {
    navigator.clipboard?.writeText(target.dataset.copy || "").then(() => showToast("Password copied to clipboard!"));
  } else if (action === "pick-pack") {
    const pid = target.dataset.packId;
    const cat = state.catalog.find((c) => c.packId === pid);
    if (cat) {
      state.draftConfig.activePackId = pid;
      state.draftConfig.systemCategory = cat.systemCategory;
      state.draftConfig.assignedProduct = cat.defaultProduct;
      state.publishSuccessMsg = "";
      render();
    }
  } else if (action === "quick-product") {
    state.draftConfig.assignedProduct = target.dataset.product;
    render();
  } else if (action === "gen-pw") {
    const mk = target.dataset.mode;
    const prefix = mk === "formative" ? "W4" : mk === "exam_practice" ? "W5" : "W6";
    state.draftConfig.modes[mk].password = generateReadableCode(`${state.draftConfig.activePackId}-${prefix}`);
    render();
  } else if (action === "publish-semester") {
    handlePublishSemester();
  } else if (action === "export-csv") {
    handleExportGradingCsv();
  } else if (action === "inspect-row") {
    state.inspectIdx = Number(target.dataset.idx);
    render();
  } else if (action === "close-inspector") {
    state.inspectIdx = null;
    render();
  } else if (action === "open-crib") {
    handleOpenInstructorCribSheet();
  } else if (action === "save-validated") {
    handleSaveValidatedScenarioToPack();
  }
});

rootEl.addEventListener("change", (e) => {
  const target = e.target;
  if (target.dataset.action === "toggle-remember") {
    state.rememberToken = Boolean(target.checked);
  } else if (target.dataset.modeToggle) {
    const [mk, key] = target.dataset.modeToggle.split(":");
    state.draftConfig.modes[mk][key] = Boolean(target.checked);
    render();
  } else if (target.dataset.action === "set-grade-pack") {
    state.gradePackId = target.value;
    state.gradedRows = [];
    state.inspectIdx = null;
    render();
  } else if (target.dataset.action === "set-crib-pack") {
    state.cribPackId = target.value;
    render();
  } else if (target.dataset.action === "set-crib-week") {
    state.cribWeek = target.value;
    render();
  } else if (target.dataset.action === "set-val-pack") {
    state.validatorTargetPack = target.value;
  } else if (target.dataset.action === "set-val-week") {
    state.validatorTargetWeek = target.value;
  }
});

rootEl.addEventListener("input", (e) => {
  const target = e.target;
  if (target.dataset.authField) {
    state[target.dataset.authField] = target.value;
  } else if (target.dataset.draftCfg) {
    state.draftConfig[target.dataset.draftCfg] = target.value;
  } else if (target.dataset.modePw) {
    state.draftConfig.modes[target.dataset.modePw].password = target.value;
  } else if (target.dataset.manualField && state.inspectIdx !== null) {
    const idx = state.inspectIdx;
    const row = state.gradedRows[idx];
    row[target.dataset.manualField] = target.value;
    const mSum = getManualSum(row);
    const mEl = document.getElementById(`manual-cell-${idx}`);
    const tEl = document.getElementById(`total-cell-${idx}`);
    if (mEl) mEl.innerHTML = mSum !== null ? `${mSum.toFixed(1)}/40` : "<span class='text-slate-400'>Pending</span>";
    if (tEl) tEl.textContent = mSum !== null ? (row.replay.totalAuto + mSum).toFixed(1) : "—";
  }
});

render();
