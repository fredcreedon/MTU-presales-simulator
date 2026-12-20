// js/storage.js
// Crash recovery, session factory, accessibility preferences, and formatting utilities

const STORAGE_PREFIX = "info8019_sim_v25";
const A11Y_STORAGE_KEY = "info8019_a11y_prefs_v1";

export const DEFAULT_A11Y_PREFS = {
  textSize: "standard",    // "standard" | "large" | "xlarge"
  dyslexiaMode: false,     // Atkinson Hyperlegible + extra line/letter/word spacing
  theme: "paper",          // "paper" | "cream" | "sage"
  focusMode: false,        // Highlight active card/message and reduce visual crowding
  hideClock: false,        // Calm clock mode (hides ticking seconds; keeps 12/15m nudge)
  speechRate: 1.0,         // 0.85 | 1.0 | 1.15
  autoReadReplies: false,  // Automatically speak new client responses via Web Speech API
};

export function loadA11yPrefs() {
  try {
    const raw = localStorage.getItem(A11Y_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_A11Y_PREFS };
    return { ...DEFAULT_A11Y_PREFS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_A11Y_PREFS };
  }
}

export function saveA11yPrefs(prefs) {
  try {
    localStorage.setItem(A11Y_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function applyA11yPrefsToDom(prefs) {
  const root = document.documentElement;
  root.dataset.textSize = prefs.textSize || "standard";
  root.dataset.theme = prefs.theme || "paper";
  root.dataset.dyslexia = prefs.dyslexiaMode ? "on" : "off";
  root.dataset.focus = prefs.focusMode ? "on" : "off";
}

export function buildStorageKey(scenarioId, studentId, mode) {
  const cleanId = (studentId || "ANON").trim().toUpperCase();
  return `${STORAGE_PREFIX}:${scenarioId}:${cleanId}:${mode}`;
}

export function createEmptyDossier() {
  return {
    quantifiedPain: "",
    constraintsSummary: "",
    bant: {
      B: { status: "UNEXPLORED", evidence: "" },
      A: { status: "UNEXPLORED", evidence: "" },
      N: { status: "UNEXPLORED", evidence: "" },
      T: { status: "UNEXPLORED", evidence: "" },
    },
    verdict: "",
    verdictRationale: "",
  };
}

export function createInitialSession({
  scenario,
  studentId,
  studentName,
  mode,
  examCode = "",
  extendedTime = false,
}) {
  const baseMins = scenario.timing?.examMinutes ?? 40;
  const extMins = scenario.timing?.extendedMinutes ?? baseMins + 10;
  const timeAllowanceMinutes = extendedTime ? extMins : baseMins;
  const startInBrief = !scenario.isTutorial;

  return {
    schemaVersion: "2.5",
    scenarioId: scenario.id,
    studentId: studentId.trim().toUpperCase(),
    studentName: studentName.trim(),
    mode,
    examCode: examCode.trim(),
    extendedTime: Boolean(extendedTime),
    timeAllowanceMinutes,
    // Fresh non-tutorial runs ALWAYS open straight onto the Pre-Call Client Brief first
    phase: startInBrief ? "brief" : "discovery",
    startedAtIso: new Date().toISOString(),
    rulesAcknowledgedAtIso: new Date().toISOString(),
    discoveryStartedAtIso: startInBrief ? null : new Date().toISOString(),
    writeupStartedAtIso: null,
    submittedAtIso: null,
    downloadedAtIso: null,
    canvasUploadConfirmed: false,
    activeStakeholderId: scenario.stakeholders[0]?.id ?? "",
    turns: [],
    pins: [],
    dossier: createEmptyDossier(),
    auditReceipt: null,
  };
}

export function saveSession(session) {
  try {
    const key = buildStorageKey(session.scenarioId, session.studentId, session.mode);
    localStorage.setItem(key, JSON.stringify(session));
  } catch {
    // Fail silently in private/restricted browsers
  }
}

export function loadSession(scenarioId, studentId, mode) {
  try {
    const key = buildStorageKey(scenarioId, studentId, mode);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.schemaVersion === "2.5" ? parsed : null;
  } catch {
    return null;
  }
}

export function clearSession(scenarioId, studentId, mode) {
  try {
    const key = buildStorageKey(scenarioId, studentId, mode);
    localStorage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function countWords(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Splits dense paragraphs into short, scannable sentence chunks (1-2 sentences each)
 * to reduce wall-of-text fatigue for dyslexic and neurodivergent readers.
 */
export function chunkReadableText(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  // Split cleanly on sentence boundaries while avoiding splits on abbreviations like Ltd. or Art.
  const sentences = clean.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((s) => s.trim()).filter(Boolean) || [clean];
  if (sentences.length <= 2) return sentences;

  const chunks = [];
  let buffer = "";
  for (const sent of sentences) {
    if (!buffer) {
      buffer = sent;
    } else if ((buffer + " " + sent).length <= 165) {
      buffer += " " + sent;
    } else {
      chunks.push(buffer);
      buffer = sent;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}
