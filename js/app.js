// js/app.js
// Zero-build UI controller for INFO8019 Pre-Sales Discovery Workbench (v2.5)
// Features: Viewport-Locked Discovery Layout (works seamlessly at 100%/115%/130% text size),
// Pre-Start Rules Acknowledgement & Student Check-In Pop-Up, Immediate Timer Start (incl. Brief),
// 40-min Standard / 50-min (+10m DSS) Timing, 4 Modes, Zero-Telegraphing Exam Mode,
// Web Speech API Text-to-Speech, Dyslexia Controls, & 3-Step Canvas Submission Checklist.

import {
  evaluateSession,
  getAvailableQuestions,
  getNewlyUnlockedQuestions,
  getUnlockedFlags,
  isQuestionUnlocked,
} from "./scoring.js";
import { decryptScenarioEnvelope, generateAuditReceipt } from "./crypto.js";
import {
  applyA11yPrefsToDom,
  chunkReadableText,
  clearSession,
  countWords,
  createInitialSession,
  escapeHtml,
  formatDuration,
  loadA11yPrefs,
  loadSession,
  saveA11yPrefs,
  saveSession,
} from "./storage.js";
import {
  getCurrentSpeechId,
  isSpeechSupported,
  setSpeechStateListener,
  speakText,
  stopSpeaking,
} from "./speech.js";

const appEl = document.getElementById("app");

const state = {
  manifest: null,
  manifestLoading: true,
  manifestError: "",
  scenario: null,
  session: null,
  a11y: loadA11yPrefs(),
  setupMode: "tutorial", // "tutorial" | "formative" | "exam_practice" | "summative"
  // Pre-start Rules & Student Check-In modal state
  showCheckInModal: false,
  draftStudentId: "",
  draftStudentName: "",
  draftExamCode: "",
  extendedTimeSelected: false, // false = 40 mins standard, true = 50 mins (+10m DSS accommodation)
  rulesAcknowledged: false,
  setupError: "",
  setupLoading: false,
  topicFilter: "all",
  unseenUnlockStakeholders: new Set(),
  lastCoachingTurn: null,
  showBriefModal: false,
  showTranscriptModal: false,
  showRulesModal: false,
  showA11yModal: false,
  clockPeekVisible: false,
  writeupNudgeShown: false,
  toastMessage: "",
  timerIntervalId: null,
};

// Apply persisted accessibility preferences immediately before first paint
applyA11yPrefsToDom(state.a11y);

const TOPIC_LABELS = {
  all: "All",
  operations: "Workflow & Ops",
  tech_compliance: "Tech & Compliance",
  commercials: "Commercials",
};

const BOX_LABELS = {
  unassigned: "Select Dossier Box…",
  pain: "Box 1: Business Pain",
  constraints: "Box 2: Constraints",
  bant: "Box 3: BANT",
};

const BANT_META = [
  { key: "B", label: "Budget", placeholder: "e.g., €50k Y1 envelope (€6k pilot + €44k rollout) if <12m payback" },
  { key: "A", label: "Authority", placeholder: "e.g., Finance & MD approve >€12k; IT holds GDPR/integration veto" },
  { key: "N", label: "Need", placeholder: "e.g., €85k/yr lost renewals & admin + €950k pharma audit margin at risk" },
  { key: "T", label: "Timeline", placeholder: "e.g., Q2 budget review in 5 weeks; live before Q3/September peak" },
];

const VERDICT_META = {
  GO: { label: "GO — Proceed to Full Proposal", tone: "emerald" },
  CONDITIONAL: { label: "CONDITIONAL — Scoped Pilot / Clarify First", tone: "amber" },
  NO_GO: { label: "NO-GO — Qualify Out", tone: "rose" },
};

let speechTextRegistry = new Map();

function registerSpeech(id, text) {
  speechTextRegistry.set(id, String(text || ""));
  return id;
}

function renderListenButton(speechId, label = "Listen", compact = false) {
  if (!isSpeechSupported()) return "";
  const isPlaying = getCurrentSpeechId() === speechId;
  if (compact) {
    return `<button type="button" data-action="speak-id" data-speech-id="${escapeHtml(speechId)}"
      aria-label="${isPlaying ? "Stop reading aloud" : escapeHtml(label)}"
      title="${isPlaying ? "Stop reading aloud" : escapeHtml(label)}"
      class="shrink-0 w-9 self-stretch flex items-center justify-center rounded-r-lg border-l border-stone-200 text-xs transition ${
        isPlaying ? "bg-teal-700 text-white" : "bg-stone-50 text-slate-600 hover:bg-teal-50 hover:text-teal-800"
      }">
      ${isPlaying ? "⏹" : "🔊"}
    </button>`;
  }
  return `<button type="button" data-action="speak-id" data-speech-id="${escapeHtml(speechId)}"
    aria-label="${isPlaying ? "Stop reading aloud" : escapeHtml(label)}"
    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-semibold transition ${
      isPlaying
        ? "bg-teal-700 border-teal-700 text-white"
        : "bg-white border-stone-300 text-slate-700 hover:border-teal-600 hover:text-teal-800"
    }">
    <span>${isPlaying ? "⏹ Stop" : "🔊 " + escapeHtml(label)}</span>
  </button>`;
}

setSpeechStateListener(() => {
  if (state.session?.phase !== "writeup" && !state.showCheckInModal) {
    render();
  }
});

function renderChunkedProse(text, extraClass = "") {
  const chunks = chunkReadableText(text);
  if (chunks.length <= 1) {
    return `<p class="readable-prose ${extraClass}">${escapeHtml(text)}</p>`;
  }
  return `<div class="space-y-2 readable-prose ${extraClass}">
    ${chunks.map((c) => `<p>${escapeHtml(c)}</p>`).join("")}
  </div>`;
}

function isGuidedMode(session) {
  return session?.mode === "formative";
}

function isExamStyleMode(session) {
  return session?.mode === "exam_practice" || session?.mode === "summative";
}

function showPostSubmitDebrief(scenario, session) {
  if (scenario?.isTutorial) return false;
  return session?.mode === "formative" || session?.mode === "exam_practice";
}

function getModeDisplayLabel(scenario, session) {
  if (scenario?.isTutorial) return "Guided Tutorial";
  if (session?.mode === "formative") return "Guided Practice";
  if (session?.mode === "exam_practice") return "Exam Practice";
  return "Summative Exam";
}

function getSetupModeLabel(mode) {
  if (mode === "tutorial") return "Guided Tutorial";
  if (mode === "formative") return "Guided Practice";
  if (mode === "exam_practice") return "Exam Practice";
  return "Summative Exam";
}

function getResponseQuotes(question, examStyle) {
  if (question.pinnableQuotes && question.pinnableQuotes.length > 0) {
    return question.pinnableQuotes;
  }
  if (examStyle) {
    return [
      {
        id: `pq_raw_${question.id}`,
        text: question.response,
        suggestedBox: "unassigned",
      },
    ];
  }
  return [];
}

function showToast(msg) {
  state.toastMessage = msg;
  render();
  setTimeout(() => {
    if (state.toastMessage === msg) {
      state.toastMessage = "";
      render();
    }
  }, 3800);
}

function stopTimer() {
  if (state.timerIntervalId) {
    clearInterval(state.timerIntervalId);
    state.timerIntervalId = null;
  }
}

function getWarningThresholdSeconds() {
  const { scenario, session } = state;
  if (!scenario || !session) return 12 * 60;
  const baseWarn = scenario.timing?.warningMinutesLeft ?? 12;
  return (session.extendedTime ? baseWarn + 3 : baseWarn) * 60;
}

/**
 * Timer starts IMMEDIATELY when the student opens the simulator (including Client Brief time).
 */
function getRemainingExamSeconds() {
  if (!state.scenario || !state.session) return 0;
  const totalMins = state.session.timeAllowanceMinutes ?? (state.scenario.timing?.examMinutes ?? 40);
  const totalSec = totalMins * 60;
  const anchorIso = state.session.startedAtIso;
  if (!anchorIso) return totalSec;
  const elapsedSec = (Date.now() - new Date(anchorIso).getTime()) / 1000;
  return Math.max(0, Math.floor(totalSec - elapsedSec));
}

function startTimerLoop() {
  stopTimer();
  if (!state.scenario || state.scenario.isTutorial) return;
  if (!state.session || state.session.phase === "submitted") return;

  state.timerIntervalId = setInterval(() => {
    if (!state.session || state.session.phase === "submitted") {
      stopTimer();
      return;
    }
    const rem = getRemainingExamSeconds();
    const warnSec = getWarningThresholdSeconds();

    if (
      rem <= warnSec &&
      !state.writeupNudgeShown &&
      (state.session.phase === "discovery" || state.session.phase === "brief")
    ) {
      state.writeupNudgeShown = true;
      const minsLeft = Math.ceil(rem / 60);
      showToast(`Time check: ~${minsLeft} minutes left. Consider moving to your 4-Box Discovery Dossier soon.`);
    }

    const timerEl = document.getElementById("exam-timer-pill");
    if (!timerEl) return;
    timerEl.textContent = formatDuration(rem);
    const pillWrap = document.getElementById("exam-timer-wrap");
    if (rem <= warnSec && pillWrap) {
      pillWrap.classList.remove("bg-slate-100", "text-slate-700", "border-slate-200");
      pillWrap.classList.add("bg-amber-100", "text-amber-900", "border-amber-300", "font-semibold");
    }
  }, 1000);
}

function getActiveTutorialStep() {
  const { scenario, session } = state;
  if (!scenario?.isTutorial || !scenario.tutorialSteps || !session) return null;
  const asked = new Set(session.turns.map((t) => t.questionId));
  const pinned = new Set(session.pins.map((p) => p.quoteId));

  for (const step of scenario.tutorialSteps) {
    if (step.completionType === "ask_question" && !asked.has(step.highlightQuestionId)) {
      return step;
    }
    if (step.completionType === "pin_quote" && !pinned.has(step.highlightQuoteId)) {
      return step;
    }
    if (step.completionType === "move_to_writeup" && session.phase === "discovery") {
      return step;
    }
  }
  return null;
}

function closeTopModal() {
  stopSpeaking();
  if (state.showA11yModal) {
    state.showA11yModal = false;
  } else {
    state.showBriefModal = false;
    state.showTranscriptModal = false;
    state.showRulesModal = false;
    state.showCheckInModal = false;
  }
  render();
}

function updateA11yPref(key, value) {
  state.a11y = { ...state.a11y, [key]: value };
  saveA11yPrefs(state.a11y);
  applyA11yPrefsToDom(state.a11y);
  if (key === "hideClock" && !value) {
    state.clockPeekVisible = false;
  }
  render();
}

// =========================================================
// SETUP, RULES CHECK-IN & SCENARIO LOADING
// =========================================================

async function loadActiveManifest() {
  state.manifestLoading = true;
  state.manifestError = "";
  try {
    const res = await fetch(`./scenarios/active-manifest.json?ts=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("Could not load scenarios/active-manifest.json. Ensure the app is served over HTTP(S) or GitHub Pages.");
    state.manifest = await res.json();
    state.manifestLoading = false;
  } catch (err) {
    state.manifestLoading = false;
    state.manifestError = err?.message || "Could not load active semester configuration.";
  }
  render();
}

function getModeConfig(mode) {
  if (mode === "tutorial") {
    return { enabled: true, passwordRequired: false, file: "./scenarios/tutorial-pos.json" };
  }
  const m = state.manifest?.modes?.[mode];
  if (!m) {
    return { enabled: false, passwordRequired: true, file: "" };
  }
  return m;
}

function handleOpenCheckIn() {
  if (state.setupMode === "tutorial") {
    launchSessionFromSetup();
    return;
  }
  const modeCfg = getModeConfig(state.setupMode);
  if (!modeCfg.enabled) {
    state.setupError = "This mode is currently locked by your lecturer. Please check back when scheduled.";
    render();
    return;
  }
  state.setupError = "";
  state.draftExamCode = "";
  state.rulesAcknowledged = false;
  state.showCheckInModal = true;
  render();
}

async function launchSessionFromSetup(e) {
  if (e) e.preventDefault();
  stopSpeaking();

  const isTutorial = state.setupMode === "tutorial";
  const modeCfg = getModeConfig(state.setupMode);
  const needsPassword = !isTutorial && Boolean(modeCfg.passwordRequired);
  const studentId = isTutorial ? "TUTORIAL" : state.draftStudentId.trim().toUpperCase();
  const studentName = isTutorial ? "Tutorial Walkthrough" : state.draftStudentName.trim();
  const examCode = needsPassword ? state.draftExamCode.trim() : "";

  if (!isTutorial) {
    if (!modeCfg.enabled) {
      state.setupError = "This session mode is currently disabled by your lecturer.";
      render();
      return;
    }
    if (!state.rulesAcknowledged) {
      state.setupError = "Please tick the box confirming you understand the Rules of Engagement before starting.";
      render();
      return;
    }
    if (!studentId || !studentName) {
      state.setupError = "Please enter both your Student ID and Full Name.";
      render();
      return;
    }
    if (needsPassword && !examCode) {
      state.setupError = "Please enter the Session Password provided by your lecturer.";
      render();
      return;
    }
  }

  state.setupLoading = true;
  state.setupError = "";
  render();

  try {
    let scenario;
    const simMode = isTutorial ? "formative" : state.setupMode;

    if (isTutorial) {
      const res = await fetch("./scenarios/tutorial-pos.json", { cache: "no-store" });
      if (!res.ok) throw new Error("Could not load scenarios/tutorial-pos.json. Ensure the app is served over HTTP(S) or GitHub Pages.");
      scenario = await res.json();
    } else {
      const fetchUrl = `${modeCfg.file}?ts=${Date.now()}`;
      const res = await fetch(fetchUrl, { cache: "no-store" });
      if (!res.ok) throw new Error(`Could not load ${modeCfg.file}. Ask your lecturer to check the published semester pack.`);
      const rawJson = await res.json();
      if (needsPassword || rawJson.alg === "AES-256-GCM") {
        scenario = await decryptScenarioEnvelope(rawJson, examCode);
      } else {
        scenario = rawJson;
      }
      if (state.manifest?.assignedProduct && !scenario.assignedProduct) {
        scenario.assignedProduct = state.manifest.assignedProduct;
      }
      if (state.manifest?.systemCategory && !scenario.systemCategory) {
        scenario.systemCategory = state.manifest.systemCategory;
      }
    }

    let session;
    if (isTutorial) {
      session = createInitialSession({ scenario, studentId, studentName, mode: "formative" });
    } else {
      const existing = loadSession(scenario.id, studentId, simMode);
      if (existing) {
        existing.examCode = examCode || existing.examCode || "";
        session = existing;
        showToast("Recovered your in-progress session automatically.");
      } else {
        session = createInitialSession({
          scenario,
          studentId,
          studentName,
          mode: simMode,
          examCode,
          extendedTime: state.extendedTimeSelected,
        });
        saveSession(session);
      }
    }

    state.scenario = scenario;
    state.session = session;
    state.topicFilter = "all";
    state.unseenUnlockStakeholders = new Set();
    state.lastCoachingTurn = null;
    state.writeupNudgeShown = false;
    state.setupLoading = false;
    state.showCheckInModal = false;
    state.showBriefModal = false;
    state.showRulesModal = false;
    state.showTranscriptModal = false;

    // Timer starts immediately here (including while reading the Client Brief)
    startTimerLoop();
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (err) {
    state.setupLoading = false;
    state.setupError = err?.message || "Failed to start simulation.";
    render();
  }
}

function handleBeginDiscoveryFromBrief() {
  const { scenario, session } = state;
  if (!scenario || !session) return;
  stopSpeaking();
  session.phase = "discovery";
  if (!session.discoveryStartedAtIso) {
    session.discoveryStartedAtIso = new Date().toISOString();
  }
  if (!scenario.isTutorial) saveSession(session);
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function handleReturnToHome(targetMode = "formative") {
  stopTimer();
  stopSpeaking();
  state.scenario = null;
  state.session = null;
  state.setupMode = targetMode;
  state.setupError = "";
  state.showCheckInModal = false;
  state.showBriefModal = false;
  state.showTranscriptModal = false;
  state.showRulesModal = false;
  state.showA11yModal = false;
  render();
}

// =========================================================
// DISCOVERY ACTIONS
// =========================================================
function handleAskQuestion(questionId) {
  const { scenario, session } = state;
  if (!scenario || !session || session.phase !== "discovery") return;

  const maxTurns = scenario.timing.maxTurns;
  if (session.turns.length >= maxTurns) {
    showToast("Discovery meeting window complete. Move to your 4-Box Discovery Dossier.");
    return;
  }

  const prevAsked = session.turns.map((t) => t.questionId);
  if (prevAsked.includes(questionId)) return;

  const question = scenario.questions.find((q) => q.id === questionId);
  if (!question) return;

  stopSpeaking();

  const newlyUnlocked = getNewlyUnlockedQuestions(scenario, prevAsked, questionId);
  const priorSituationCount = prevAsked
    .map((id) => scenario.questions.find((q) => q.id === id))
    .filter((q) => q && q.evaluation.spin === "S").length;
  const diminishedSituation =
    question.evaluation.spin === "S" && priorSituationCount >= scenario.scoring.situationSoftCap;

  const turnRecord = {
    turnNumber: session.turns.length + 1,
    questionId,
    stakeholderId: question.stakeholderId,
    timestampIso: new Date().toISOString(),
    newlyUnlockedQuestionIds: newlyUnlocked.map((q) => q.id),
    diminishedSituation,
  };

  session.turns.push(turnRecord);
  state.lastCoachingTurn = turnRecord;

  if (isGuidedMode(session)) {
    for (const unlocked of newlyUnlocked) {
      if (unlocked.stakeholderId !== session.activeStakeholderId) {
        state.unseenUnlockStakeholders.add(unlocked.stakeholderId);
      }
    }
  }

  if (!scenario.isTutorial) saveSession(session);
  render();

  const thread = document.getElementById("chat-thread");
  if (thread) thread.scrollTop = thread.scrollHeight;

  if (state.a11y.autoReadReplies && isSpeechSupported()) {
    const st = scenario.stakeholders.find((s) => s.id === question.stakeholderId);
    const speechId = `reply_${turnRecord.turnNumber}`;
    const fullSpeech = `${st ? st.name + " says: " : ""}${question.response}`;
    registerSpeech(speechId, fullSpeech);
    speakText(speechId, fullSpeech, state.a11y.speechRate);
  }
}

function handleTogglePin(quoteId, questionId, stakeholderId) {
  const { scenario, session } = state;
  if (!scenario || !session) return;

  const existingIdx = session.pins.findIndex((p) => p.quoteId === quoteId);
  if (existingIdx >= 0) {
    session.pins.splice(existingIdx, 1);
    if (!scenario.isTutorial) saveSession(session);
    render();
    return;
  }

  const question = scenario.questions.find((q) => q.id === questionId);
  const examStyle = isExamStyleMode(session);
  const quotes = question ? getResponseQuotes(question, examStyle) : [];
  const quote = quotes.find((pq) => pq.id === quoteId);
  const stakeholder = scenario.stakeholders.find((s) => s.id === stakeholderId);
  if (!quote || !stakeholder) return;

  session.pins.push({
    quoteId: quote.id,
    questionId,
    stakeholderId,
    stakeholderName: `${stakeholder.name} (${stakeholder.role})`,
    text: quote.text,
    assignedBox: examStyle ? "unassigned" : (quote.suggestedBox || "pain"),
  });
  if (!scenario.isTutorial) saveSession(session);
  showToast(
    examStyle
      ? "Quote pinned! Assign it to Box 1, 2, or 3 in your Notebook."
      : "Evidence pinned to Discovery Dossier."
  );
}

function handleReassignPin(quoteId, newBox) {
  const pin = state.session?.pins.find((p) => p.quoteId === quoteId);
  if (!pin) return;
  pin.assignedBox = newBox;
  if (!state.scenario?.isTutorial) saveSession(state.session);
  render();
}

function handleRemovePin(quoteId) {
  if (!state.session) return;
  state.session.pins = state.session.pins.filter((p) => p.quoteId !== quoteId);
  if (!state.scenario?.isTutorial) saveSession(state.session);
  render();
}

function handleMoveToWriteup() {
  const { scenario, session } = state;
  if (!scenario || !session) return;
  const remaining = scenario.timing.maxTurns - session.turns.length;
  if (!scenario.isTutorial && remaining > 0) {
    const ok = window.confirm(
      `You still have ${remaining} discovery question${remaining === 1 ? "" : "s"} remaining. Moving to the 4-Box Dossier will lock the interview chat. Continue?`
    );
    if (!ok) return;
  }
  stopSpeaking();
  session.phase = "writeup";
  session.writeupStartedAtIso = new Date().toISOString();
  if (!scenario.isTutorial) saveSession(session);
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function handleFinalizeSubmission() {
  const { scenario, session } = state;
  if (!scenario || !session) return;

  if (scenario.isTutorial) {
    handleReturnToHome("formative");
    showToast("Tutorial complete! Select Guided Practice or Exam Practice to check in and begin.");
    return;
  }

  if (!session.dossier.verdict) {
    showToast("Please select a Commercial Verdict (Go / Conditional / No-Go) in Box 4 before submitting.");
    return;
  }

  const unassignedCount = session.pins.filter((p) => !p.assignedBox || p.assignedBox === "unassigned").length;
  const warnings = [];
  if (!session.dossier.quantifiedPain.trim()) warnings.push("Box 1 (Quantified Pain) is blank");
  if (!session.dossier.constraintsSummary.trim()) warnings.push("Box 2 (Constraints) is blank");
  if (!session.dossier.verdictRationale.trim()) warnings.push("Box 4 (Verdict Rationale) is blank");
  if (unassignedCount > 0) {
    warnings.push(`${unassignedCount} pinned quote${unassignedCount === 1 ? " is" : "s are"} still Unassigned to a Dossier box`);
  }

  if (warnings.length > 0) {
    const ok = window.confirm(`Before locking:\n• ${warnings.join("\n• ")}\n\nLock and finalize anyway?`);
    if (!ok) return;
  } else {
    const ok = window.confirm(
      "Lock your Discovery Dossier and generate your submission file? You will not be able to edit after locking."
    );
    if (!ok) return;
  }

  stopSpeaking();
  const submittedAtIso = new Date().toISOString();
  const score = evaluateSession(scenario, session.turns.map((t) => t.questionId));
  const receipt = await generateAuditReceipt(session, scenario, score, submittedAtIso);

  session.phase = "submitted";
  session.submittedAtIso = submittedAtIso;
  session.auditReceipt = receipt;
  saveSession(session);
  stopTimer();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function handleResetPractice() {
  if (!state.scenario || !state.session || state.session.mode === "summative") return;
  const ok = window.confirm("Reset this practice run and restart the timer from the Client Brief?");
  if (!ok) return;
  stopSpeaking();
  stopTimer();
  if (!state.scenario.isTutorial) {
    clearSession(state.scenario.id, state.session.studentId, state.session.mode);
  }
  state.session = createInitialSession({
    scenario: state.scenario,
    studentId: state.session.studentId,
    studentName: state.session.studentName,
    mode: state.session.mode,
    extendedTime: state.session.extendedTime,
  });
  state.lastCoachingTurn = null;
  state.unseenUnlockStakeholders = new Set();
  state.writeupNudgeShown = false;
  if (!state.scenario.isTutorial) saveSession(state.session);
  startTimerLoop();
  render();
}

// =========================================================
// STANDALONE HTML DOSSIER GENERATOR (CANVAS SUBMISSION FILE)
// =========================================================

function formatElapsedTiming(startedIso, submittedIso, allowanceMins) {
  const startMs = new Date(startedIso).getTime();
  const submitMs = new Date(submittedIso).getTime();
  const usedSec = Math.max(0, Math.round((submitMs - startMs) / 1000));
  const usedMins = Math.floor(usedSec / 60);
  const usedRem = usedSec % 60;
  const usedLabel = `${usedMins}m ${String(usedRem).padStart(2, "0")}s`;
  const allowedSec = (Number(allowanceMins) || 40) * 60;
  const overSec = usedSec - allowedSec;
  if (overSec > 30) {
    const om = Math.floor(overSec / 60);
    const os = overSec % 60;
    return { usedSec, usedLabel, isOvertime: true, statusLabel: `OVERTIME (+${om}m ${String(os).padStart(2, "0")}s)` };
  }
  return { usedSec, usedLabel, isOvertime: false, statusLabel: "ON TIME" };
}

function getSubmissionFilename() {
  const safeId = (state.session?.studentId || "STUDENT").replace(/[^A-Z0-9_-]/gi, "");
  return `INFO8019_${safeId}_DiscoveryDossier.html`;
}

function buildStandaloneSubmissionHtml() {
  const { scenario, session } = state;
  const score = evaluateSession(scenario, session.turns.map((t) => t.questionId));
  const receipt = session.auditReceipt;
  const includePracticeScore = showPostSubmitDebrief(scenario, session);
  const modeLabel = getModeDisplayLabel(scenario, session);
  const timeLabel = session.extendedTime
    ? `${session.timeAllowanceMinutes} mins (+10m DSS)`
    : `${session.timeAllowanceMinutes} mins (Standard)`;
  const timingInfo = formatElapsedTiming(session.startedAtIso, session.submittedAtIso, session.timeAllowanceMinutes);
  const startedLabel = new Date(session.startedAtIso).toLocaleString();
  const submittedLabel = new Date(session.submittedAtIso).toLocaleString();

  const renderPinsFor = (boxKey) => {
    const list = session.pins.filter((p) => p.assignedBox === boxKey);
    if (!list.length) return `<p class="muted">No verbatim quotes pinned to this section.</p>`;
    return `<ul class="quote-list">${list
      .map((p) => `<li>“${escapeHtml(p.text)}” <span class="quote-src">— ${escapeHtml(p.stakeholderName)}</span></li>`)
      .join("")}</ul>`;
  };

  const bantRows = BANT_META.map((item) => {
    const entry = session.dossier.bant[item.key];
    return `<tr>
      <td><strong>${item.label}</strong></td>
      <td><span class="pill pill-${entry.status.toLowerCase()}">${entry.status}</span></td>
      <td>${escapeHtml(entry.evidence || "—")}</td>
    </tr>`;
  }).join("");

  const verdictInfo = VERDICT_META[session.dossier.verdict] || { label: "Not Selected" };

  const submissionPacket = {
    schemaVersion: "2.6",
    systemCategory: scenario.systemCategory || "",
    assignedProduct: scenario.assignedProduct || "",
    actualSecondsUsed: timingInfo.usedSec,
    actualTimeUsedLabel: timingInfo.usedLabel,
    timingStatus: timingInfo.statusLabel,
    studentId: session.studentId,
    studentName: session.studentName,
    scenarioId: scenario.id,
    scenarioTitle: scenario.title,
    mode: session.mode,
    timeAllowanceMinutes: session.timeAllowanceMinutes,
    extendedTime: Boolean(session.extendedTime),
    rulesAcknowledgedAtIso: session.rulesAcknowledgedAtIso || session.startedAtIso,
    startedAtIso: session.startedAtIso,
    submittedAtIso: session.submittedAtIso,
    dossier: session.dossier,
    pins: session.pins,
    audit: {
      payload: receipt.payload,
      sha256: receipt.sha256,
      shortCode: receipt.shortCode,
    },
  };

  const practiceBlock = includePracticeScore
    ? `<section class="card">
        <h2>${escapeHtml(modeLabel)} Automated Score Summary (Practice Only)</h2>
        <p><strong>Total Automated Score:</strong> ${score.totalAuto} / ${score.maxTotalAuto}
          &nbsp;|&nbsp; Discovery Depth: ${score.discoveryDepth}/${score.maxDiscoveryDepth}
          &nbsp;|&nbsp; Qualification & Constraints: ${score.qualification}/${score.maxQualification}
          &nbsp;|&nbsp; Stakeholder Discipline: ${score.discipline}/${score.maxDiscipline}</p>
        <p class="muted">SPIN Counts: S=${score.spinCounts.S}, P=${score.spinCounts.P}, I=${score.spinCounts.I}, N=${score.spinCounts.N}
          &nbsp;|&nbsp; Layer 2 Probes Asked: ${score.layer2AskedCount}/${score.layer2UnlockedCount} unlocked
          &nbsp;|&nbsp; Traps Triggered: ${score.trapCount}</p>
      </section>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>INFO8019 Discovery Dossier — ${escapeHtml(session.studentId)}</title>
<style>
  body { font-family: Verdana, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1e293b; background: #fff; max-width: 820px; margin: 24px auto; padding: 0 20px; line-height: 1.55; font-size: 13px; }
  header { border-bottom: 2px solid #0f766e; padding-bottom: 12px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
  h1 { margin: 0; font-size: 19px; color: #0f172a; }
  h2 { margin: 0 0 8px 0; font-size: 13.5px; font-weight: 700; color: #0f766e; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
  .meta { font-size: 11.5px; color: #475569; margin-top: 4px; }
  .badge { display: inline-block; padding: 3px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; background: #f1f5f9; color: #334155; }
  .card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 14px 16px; margin-bottom: 14px; break-inside: avoid; }
  .prose { white-space: pre-wrap; margin: 0 0 10px 0; }
  .quote-label { font-size: 11px; font-weight: 700; color: #475569; margin: 8px 0 4px 0; }
  .quote-list { margin: 0; padding-left: 18px; color: #334155; font-size: 12px; }
  .quote-list li { margin-bottom: 4px; }
  .quote-src { color: #64748b; }
  .muted { color: #64748b; font-size: 11.5px; margin: 4px 0 0 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f8fafc; font-weight: 700; }
  .pill { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: 700; }
  .pill-confirmed { background: #dcfce7; color: #166534; }
  .pill-partial { background: #fef3c7; color: #92400e; }
  .pill-unexplored { background: #f1f5f9; color: #475569; }
  .verdict { font-size: 14.5px; font-weight: 700; color: #0f172a; margin-bottom: 8px; }
  .audit { background: #f8fafc; border: 1px dashed #94a3b8; border-radius: 6px; padding: 10px 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: #334155; word-break: break-all; margin-top: 18px; }
  @media print { body { margin: 0; padding: 8px; } }
</style>
</head>
<body>
  <header>
    <div>
      <h1>INFO8019 Pre-Sales Discovery Dossier</h1>
      <div class="meta"><strong>Scenario:</strong> ${escapeHtml(scenario.title)}</div>
      ${scenario.assignedProduct ? `<div class="meta"><strong>Software Evaluated:</strong> ${escapeHtml(scenario.assignedProduct)}${scenario.systemCategory ? " (" + escapeHtml(scenario.systemCategory) + ")" : ""}</div>` : ""}
      <div class="meta"><strong>Student:</strong> ${escapeHtml(session.studentName)} (${escapeHtml(session.studentId)})</div>
      <div class="meta"><strong>Started:</strong> ${escapeHtml(startedLabel)} &nbsp;|&nbsp; <strong>Submitted:</strong> ${escapeHtml(submittedLabel)}</div>
    </div>
    <div style="text-align:right">
      <div class="badge">${escapeHtml(modeLabel)}</div>
      <div class="meta"><strong>Allotted:</strong> ${escapeHtml(timeLabel)}</div>
      <div class="meta"><strong>Used:</strong> ${escapeHtml(timingInfo.usedLabel)} (${escapeHtml(timingInfo.statusLabel)})</div>
      <div class="meta">Turns: ${session.turns.length}/${scenario.timing.maxTurns} &nbsp;|&nbsp; Pins: ${session.pins.length}</div>
    </div>
  </header>

  <section class="card">
    <h2>1. Quantified Business Pain &amp; Impact</h2>
    <p class="prose">${escapeHtml(session.dossier.quantifiedPain || "No response entered.")}</p>
    <div class="quote-label">Pinned Stakeholder Evidence</div>
    ${renderPinsFor("pain")}
  </section>

  <section class="card">
    <h2>2. Technical, GDPR &amp; Sustainability Constraints</h2>
    <p class="prose">${escapeHtml(session.dossier.constraintsSummary || "No response entered.")}</p>
    <div class="quote-label">Pinned Stakeholder Evidence</div>
    ${renderPinsFor("constraints")}
  </section>

  <section class="card">
    <h2>3. BANT Commercial Qualification Matrix</h2>
    <table>
      <thead><tr><th style="width:16%">Dimension</th><th style="width:18%">Status</th><th>Supporting Evidence</th></tr></thead>
      <tbody>${bantRows}</tbody>
    </table>
    <div class="quote-label">Pinned Commercial Evidence</div>
    ${renderPinsFor("bant")}
  </section>

  <section class="card">
    <h2>4. Commercial Verdict &amp; Next-Step Rationale</h2>
    <div class="verdict">${escapeHtml(verdictInfo.label)}</div>
    <p class="prose">${escapeHtml(session.dossier.verdictRationale || "No rationale entered.")}</p>
  </section>

  ${practiceBlock}

  <footer class="audit">
    <div><strong>Tamper-Evident Audit Receipt</strong> &nbsp;|&nbsp; Verification Code: <strong>${escapeHtml(receipt.shortCode)}</strong> &nbsp;|&nbsp; Mode: ${escapeHtml(modeLabel)} &nbsp;|&nbsp; Allotted: ${escapeHtml(timeLabel)} &nbsp;|&nbsp; Used: ${escapeHtml(timingInfo.usedLabel)} (${escapeHtml(timingInfo.statusLabel)})</div>
    <div>SHA-256: ${escapeHtml(receipt.sha256)}</div>
    <div style="margin-top:4px;color:#64748b">Upload this exact .html file to the Canvas assignment your lecturer has created for Week 6 grading, and keep a copy as your Week 9 Solution Presentation baseline.</div>
  </footer>

  <script type="application/json" id="info8019-audit-receipt">${JSON.stringify(submissionPacket).replace(/</g, "\\u003c")}</scr` + `ipt>
</body>
</html>`;
}

function handleDownloadSubmission() {
  const html = buildStandaloneSubmissionHtml();
  const filename = getSubmissionFilename();
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  if (state.session) {
    state.session.downloadedAtIso = new Date().toISOString();
    if (!state.scenario?.isTutorial) saveSession(state.session);
  }
  showToast(`Downloaded ${filename} — now upload it to the Canvas assignment created by your lecturer.`);
}

// =========================================================
// RULES OF ENGAGEMENT CARDS
// =========================================================
function renderRulesCardsHtml() {
  return `
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
    <div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 space-y-1">
      <div class="font-bold text-slate-900">1. Immediate Clock &amp; Call Budget (40 Mins / 14 Turns)</div>
      <p class="text-slate-600 leading-relaxed">Standard sessions run <strong>40 minutes</strong> (or <strong>50 minutes</strong> with +10m DSS accommodation) across 14 total questions. <strong>Your timer starts as soon as the Client Brief opens</strong>, including brief reading time.</p>
    </div>
    <div class="p-3.5 rounded-lg bg-teal-50/60 border border-teal-200 space-y-1">
      <div class="font-bold text-teal-950">2. Cross-Stakeholder Unlocks (Layer 2)</div>
      <p class="text-teal-900 leading-relaxed">Uncovering root problems with one stakeholder unlocks deeper follow-up questions with others. In <strong>Guided Practice</strong> these unlocks are highlighted; in <strong>Exam Practice &amp; Summative</strong> they blend silently with no hints.</p>
    </div>
    <div class="p-3.5 rounded-lg bg-amber-50/60 border border-amber-200 space-y-1">
      <div class="font-bold text-amber-950">3. Credibility, Traps &amp; Diminishing Returns</div>
      <p class="text-amber-900 leading-relaxed">Questions are grouped neutrally—never by SPIN/BANT label. Asking more than 3 basic Situation questions yields diminishing returns. Premature pitching, jargon with Finance, or asking the wrong role lowers Rapport.</p>
    </div>
    <div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 space-y-1">
      <div class="font-bold text-slate-900">4. 60 / 40 Split &amp; Canvas Upload</div>
      <p class="text-slate-600 leading-relaxed"><strong>60% Automated:</strong> SPIN/Layer 2 depth (25), BANT &amp; Tech/GDPR/ESG constraints (20), Discipline (15). <strong>40% Written Dossier:</strong> Pin quotes, complete the 4-Box Write-Up, then <strong>download &amp; upload your .html file to Canvas</strong>.</p>
    </div>
  </div>`;
}

// =========================================================
// RENDERING VIEWS
// =========================================================
function renderSetupGate() {
  const mode = state.setupMode;
  const isTutorial = mode === "tutorial";
  const isGuided = mode === "formative";
  const isExamPractice = mode === "exam_practice";
  const isSummative = mode === "summative";
  const m = state.manifest;
  const activeModeCfg = getModeConfig(mode);

  const modeDescriptions = {
    tutorial: {
      boxClass: "bg-indigo-50/70 border-indigo-200 text-indigo-950",
      title: "Harbour Bakehouse — Cloud POS Upgrade (5-Step Interactive Walkthrough)",
      body: "No password, no timer, and no marks recorded. An on-screen coach walks you through asking a Problem question, pinning verbatim quotes, spotting cross-stakeholder Layer 2 unlocks, experiencing a premature-pitch trap, and comparing a Weak vs. Strong 4-Box Dossier.",
    },
    formative: {
      boxClass: "bg-teal-50/60 border-teal-200 text-teal-950",
      title: "Week 4 — Guided Lab Practice (Training Wheels On)",
      body: "Includes live post-turn coaching cards, stakeholder rapport meters, SPIN/BANT coverage tracker, pulsing Layer 2 unlock badges, auto-routed quote pins, and a full post-submission Debrief.",
    },
    exam_practice: {
      boxClass: "bg-slate-100 border-slate-300 text-slate-900",
      title: "Week 5 — Exam Practice Mode (40-Min Zero-Hint Dress Rehearsal)",
      body: "Replicates exact Week 6 exam conditions: NO live coaching, NO rapport meters, NO Layer 2 badges or highlights (follow-ups blend silently into the list), and manual quote-box assignment. Still unlocks the full Automated Score & Layer 2 Debrief after submitting.",
    },
    summative: {
      boxClass: "bg-amber-50/80 border-amber-300 text-amber-950",
      title: "Week 6 — Summative Lab Exam (40 Mins Standard / 50 Mins +10m DSS)",
      body: "Zero live hints, silent blended follow-ups, manual pin assignment, and automated scores remain hidden after submission. Enter your Student ID and whiteboard password at check-in, then upload your downloaded .html dossier to Canvas.",
    },
  };
  const desc = modeDescriptions[mode];

  const badgeFor = (k) => {
    if (k === "tutorial") return `<span class="block text-[10px] font-medium text-indigo-700 mt-0.5">Open • No Password</span>`;
    const cfg = getModeConfig(k);
    if (!cfg.enabled) return `<span class="block text-[10px] font-medium text-slate-400 mt-0.5">Unavailable</span>`;
    return cfg.passwordRequired
      ? `<span class="block text-[10px] font-medium text-amber-800 mt-0.5">🔒 Password</span>`
      : `<span class="block text-[10px] font-medium text-teal-700 mt-0.5">Open</span>`;
  };

  return `
  <div class="flex-1 flex items-center justify-center p-4 sm:p-8">
    <div class="w-full max-w-3xl space-y-5">
      <div class="bg-white border border-stone-200 rounded-xl shadow-sm overflow-hidden">
        <div class="px-6 py-5 border-b border-stone-200 bg-stone-50/70 flex flex-wrap items-start justify-between gap-3">
          <div>
            <span class="text-xs font-bold text-teal-800 bg-teal-50 border border-teal-200 px-2.5 py-0.5 rounded">INFO8019 • Technology Pre-Sales Practice</span>
            <h1 class="mt-2 text-xl sm:text-2xl font-bold text-slate-900">Pre-Sales Discovery Workbench</h1>
            <p class="mt-1 text-sm text-slate-600 readable-prose">Select your weekly session below. Before any timed run begins, a check-in pop-up reviews the Rules of Engagement and confirms your student details.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-action="toggle-a11y"
              class="px-3 py-1.5 rounded-lg border border-teal-600 bg-teal-50 hover:bg-teal-100 text-xs font-bold text-teal-900">
              Aa Reading &amp; Voice
            </button>
            <a href="./printable-canvas.html" target="_blank" class="px-3 py-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-slate-700">
              🖨 Printable A4 Canvas ↗
            </a>
          </div>
        </div>

        <div class="p-6 space-y-5">
          <!-- Active Semester Focus Banner (driven by Lecturer Admin Portal) -->
          ${
            state.manifestLoading
              ? `<div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 text-xs text-slate-500">Loading active semester configuration…</div>`
              : state.manifestError
              ? `<div class="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">${escapeHtml(state.manifestError)}</div>`
              : `<div class="p-4 rounded-xl bg-teal-950 text-white flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div class="text-[11px] font-semibold text-teal-300">Active Semester Focus ${m.semesterLabel ? "• " + escapeHtml(m.semesterLabel) : ""}</div>
                    <div class="text-base font-bold mt-0.5">${escapeHtml(m.systemCategory)}</div>
                    <div class="text-xs text-teal-100 mt-0.5">Assigned Software Product: <strong class="text-white">${escapeHtml(m.assignedProduct)}</strong></div>
                  </div>
                  <div class="text-right text-[11px] text-teal-200">
                    <div>40-Min Standard / 50-Min DSS</div>
                    <div>14 Turns • 60% Auto / 40% Dossier</div>
                  </div>
                </div>`
          }

          <div class="space-y-2">
            <div class="text-xs font-bold text-slate-700">Select Your Session Mode</div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1.5 bg-stone-100 rounded-lg" role="tablist">
              <button type="button" data-action="set-mode" data-mode="tutorial"
                class="py-2.5 px-2 rounded-md text-xs font-semibold transition text-center ${isTutorial ? "bg-white text-indigo-900 shadow-sm ring-1 ring-indigo-200" : "text-slate-600 hover:text-slate-900"}">
                1. Tutorial
                ${badgeFor("tutorial")}
              </button>
              <button type="button" data-action="set-mode" data-mode="formative"
                class="py-2.5 px-2 rounded-md text-xs font-semibold transition text-center ${isGuided ? "bg-white text-teal-900 shadow-sm ring-1 ring-teal-200" : "text-slate-600 hover:text-slate-900"}">
                2. Guided Practice
                ${badgeFor("formative")}
              </button>
              <button type="button" data-action="set-mode" data-mode="exam_practice"
                class="py-2.5 px-2 rounded-md text-xs font-semibold transition text-center ${isExamPractice ? "bg-white text-slate-900 shadow-sm ring-1 ring-slate-300" : "text-slate-600 hover:text-slate-900"}">
                3. Exam Practice
                ${badgeFor("exam_practice")}
              </button>
              <button type="button" data-action="set-mode" data-mode="summative"
                class="py-2.5 px-2 rounded-md text-xs font-semibold transition text-center ${isSummative ? "bg-white text-amber-950 shadow-sm ring-1 ring-amber-300" : "text-slate-600 hover:text-slate-900"}">
                4. Summative Exam
                ${badgeFor("summative")}
              </button>
            </div>
          </div>

          <div class="p-4 rounded-lg border text-xs space-y-1.5 ${desc.boxClass}">
            <div class="font-bold text-sm">${escapeHtml(desc.title)}</div>
            <p class="leading-relaxed readable-prose">${escapeHtml(desc.body)}</p>
          </div>

          ${
            !isTutorial && !activeModeCfg.enabled && !state.manifestLoading
              ? `<div class="p-3 rounded-lg bg-stone-100 border border-stone-300 text-xs text-slate-700 font-medium">
                  This mode has not been opened by your lecturer yet.
                </div>`
              : ""
          }

          ${
            state.setupError && !state.showCheckInModal
              ? `<div class="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">${escapeHtml(state.setupError)}</div>`
              : ""
          }

          <button type="button" data-action="open-checkin" ${state.setupLoading || (!isTutorial && (!activeModeCfg.enabled || state.manifestLoading)) ? "disabled" : ""}
            class="w-full py-3 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold shadow-sm transition">
            ${
              state.setupLoading
                ? "Loading Tutorial…"
                : isTutorial
                ? "Start 5-Minute Guided Tutorial →"
                : `Continue to Rules & Student Check-In (${getSetupModeLabel(mode)}) →`
            }
          </button>

          <div class="pt-3 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>Path: Tutorial → Week 4 Guided → Week 5 Exam Practice → Week 6 Exam</span>
            <div class="flex items-center gap-3">
              <button type="button" data-action="toggle-rules" class="text-teal-800 hover:underline font-semibold">Preview Rules</button>
              <a href="./admin.html" class="text-slate-400 hover:text-slate-700">Lecturer Admin</a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

function renderTopBar(score) {
  const { scenario, session } = state;
  const isTutorial = Boolean(scenario.isTutorial);
  const isGuided = isGuidedMode(session);
  const isExamPractice = session.mode === "exam_practice";
  const isBriefPhase = session.phase === "brief";
  const isDiscovery = session.phase === "discovery";
  const maxTurns = scenario.timing.maxTurns;
  const turnsUsed = session.turns.length;
  const minsRemaining = Math.max(0, (maxTurns - turnsUsed) * scenario.timing.minutesPerTurn);
  const examRemSec = getRemainingExamSeconds();
  const isWarning = examRemSec <= getWarningThresholdSeconds();
  const tutStep = getActiveTutorialStep();
  const highlightWriteupBtn = isTutorial && tutStep?.completionType === "move_to_writeup";

  const pillStyle = isTutorial
    ? "bg-indigo-50 text-indigo-800 border border-indigo-200"
    : isGuided
    ? "bg-teal-50 text-teal-800 border border-teal-200"
    : isExamPractice
    ? "bg-slate-100 text-slate-800 border border-slate-300"
    : "bg-amber-50 text-amber-900 border border-amber-300";

  // Timer is LIVE immediately from brief phase onward
  let clockHtml = "";
  if (!isTutorial && session.phase !== "submitted") {
    if (state.a11y.hideClock && !state.clockPeekVisible) {
      clockHtml = `<button type="button" data-action="toggle-clock-peek"
        class="px-2.5 py-1 rounded-md border border-stone-300 bg-stone-50 hover:bg-stone-100 text-xs text-slate-700 font-medium"
        title="Calm Clock Mode active — click to peek at remaining time">
        Clock Hidden (Peek)
      </button>`;
    } else {
      clockHtml = `<div id="exam-timer-wrap" class="flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs ${isWarning ? "bg-amber-100 text-amber-900 border-amber-300 font-semibold" : "bg-slate-100 text-slate-700 border-slate-200"}" title="Session timer (${session.timeAllowanceMinutes} min allowance, running since simulator opened)">
        <span class="opacity-80">Time</span>
        <span id="exam-timer-pill" class="font-mono font-semibold">${formatDuration(examRemSec)}</span>
        ${state.a11y.hideClock ? `<button type="button" data-action="toggle-clock-peek" class="ml-1 underline text-[10px]">Hide</button>` : ""}
      </div>`;
    }
  }

  return `
  <header class="no-print shrink-0 bg-white border-b border-stone-200 px-3 py-2">
    <div class="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="px-2 py-0.5 rounded text-xs font-bold shrink-0 ${pillStyle}">
          ${escapeHtml(getModeDisplayLabel(scenario, session))}
        </span>
        <div class="truncate">
          <div class="text-sm font-bold text-slate-900 truncate">${escapeHtml(scenario.brief.companyName)}</div>
          <div class="text-xs text-slate-500 truncate">${escapeHtml(session.studentName)}${isTutorial ? "" : ` (${escapeHtml(session.studentId)})`}</div>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        ${clockHtml}

        ${
          !isBriefPhase
            ? `<div class="flex items-center gap-1 px-2 py-1 rounded-md bg-stone-100 border border-stone-200 text-xs text-slate-700">
                <span class="font-semibold">${turnsUsed}/${maxTurns} Q</span>
                <span class="text-slate-500 hidden sm:inline">(${minsRemaining}m)</span>
              </div>`
            : ""
        }

        <button type="button" data-action="toggle-a11y"
          class="px-2.5 py-1 rounded-md border border-teal-600 bg-teal-50 hover:bg-teal-100 text-xs font-bold text-teal-900">
          Aa Voice
        </button>

        <button type="button" data-action="toggle-rules"
          class="px-2 py-1 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-xs font-medium text-slate-700">
          Rules
        </button>

        ${
          !isBriefPhase
            ? `<button type="button" data-action="toggle-brief"
                class="px-2 py-1 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-xs font-medium text-slate-700">
                Brief
              </button>`
            : ""
        }

        ${
          isTutorial
            ? `<button type="button" data-action="exit-to-home"
                class="px-2 py-1 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-xs font-medium text-slate-600">
                Exit
              </button>`
            : session.mode !== "summative" && session.phase !== "submitted"
            ? `<button type="button" data-action="reset-practice"
                class="px-2 py-1 rounded-md border border-stone-300 bg-white hover:bg-rose-50 hover:text-rose-700 text-xs font-medium text-slate-600">
                Reset
              </button>`
            : ""
        }

        ${
          isDiscovery
            ? `<button type="button" data-action="move-to-writeup"
                class="px-3 py-1 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold shadow-sm ${highlightWriteupBtn ? "tutorial-spotlight" : ""}">
                4-Box Write-Up →
              </button>`
            : session.phase === "writeup"
            ? `<button type="button" data-action="toggle-transcript"
                class="px-2.5 py-1 rounded-md border border-stone-300 bg-white hover:bg-stone-50 text-xs font-medium text-slate-700">
                Transcripts
              </button>`
            : ""
        }
      </div>
    </div>
  </header>`;
}

// =========================================================
// DEDICATED FIRST-SCREEN PRE-CALL CLIENT BRIEF (phase === "brief")
// =========================================================
function renderClientBriefScreen() {
  const { scenario, session } = state;
  const examStyle = isExamStyleMode(session);
  const fullBriefSpeech = [
    `Pre-call client brief for ${scenario.brief.companyName}. Sector: ${scenario.brief.sector}.`,
    scenario.brief.snapshot,
    "Public business drivers: " + scenario.brief.publicDrivers.join(". ") + ".",
    "Buying committee stakeholders: " +
      scenario.stakeholders.map((s) => `${s.name}, ${s.role} in ${s.department}`).join("; ") + ".",
  ].join(" ");
  const briefSpeechId = registerSpeech("screen_client_brief", fullBriefSpeech);

  return `
  <main class="flex-1 max-w-4xl w-full mx-auto p-4 sm:p-6 flex items-center justify-center">
    <div class="w-full bg-white border border-stone-200 rounded-xl shadow-sm overflow-hidden">
      <div class="px-6 py-4 border-b border-stone-200 bg-stone-50 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs font-bold text-teal-800">Step 1 — Pre-Call Client Brief (Timer Running)</span>
            ${scenario.systemCategory ? `<span class="px-2 py-0.5 rounded bg-stone-200 text-slate-800 text-[11px] font-semibold">${escapeHtml(scenario.systemCategory)}</span>` : ""}
          </div>
          <h1 class="mt-1 text-xl sm:text-2xl font-bold text-slate-900">${escapeHtml(scenario.brief.companyName)}</h1>
          <p class="text-sm text-slate-600 mt-0.5">${escapeHtml(scenario.brief.sector)}</p>
          ${scenario.assignedProduct ? `<p class="text-xs font-semibold text-teal-900 mt-1">Representing / Evaluating: ${escapeHtml(scenario.assignedProduct)}</p>` : ""}
        </div>
        <div class="flex items-center gap-2">
          ${renderListenButton(briefSpeechId, "Listen to Brief")}
        </div>
      </div>

      <div class="p-6 space-y-5">
        <section class="space-y-2">
          <h2 class="text-sm font-bold text-slate-900">Company Overview</h2>
          <div class="text-sm text-slate-800 leading-relaxed">
            ${renderChunkedProse(scenario.brief.snapshot)}
          </div>
        </section>

        <section class="space-y-2">
          <h2 class="text-sm font-bold text-slate-900">Public Business Drivers</h2>
          <ul class="list-disc pl-5 space-y-1.5 text-sm text-slate-800 readable-prose">
            ${scenario.brief.publicDrivers.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}
          </ul>
        </section>

        <section class="space-y-2.5">
          <h2 class="text-sm font-bold text-slate-900">Your Buying Committee (${scenario.stakeholders.length} Stakeholders)</h2>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            ${scenario.stakeholders
              .map(
                (s) => `<div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 flex items-start gap-2.5">
                  <div class="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0" style="background:${escapeHtml(s.accentColor)}">
                    ${escapeHtml(s.initials)}
                  </div>
                  <div>
                    <div class="text-sm font-bold text-slate-900">${escapeHtml(s.name)}</div>
                    <div class="text-xs font-medium text-slate-700">${escapeHtml(s.role)}</div>
                    <div class="text-xs text-slate-500 mt-0.5">${escapeHtml(s.department)}</div>
                  </div>
                </div>`
              )
              .join("")}
          </div>
        </section>

        <div class="p-3.5 rounded-lg border text-xs leading-relaxed space-y-1 ${examStyle ? "bg-amber-50 border-amber-200 text-amber-950" : "bg-teal-50/70 border-teal-200 text-teal-950"}">
          <div class="font-bold text-sm">Session Clock Is Running (${session.timeAllowanceMinutes} Minutes${session.extendedTime ? " — +10m DSS" : ""})</div>
          <p class="readable-prose">
            Take 2–3 minutes to note your opening questions and <strong>why</strong> you are choosing them on Side 1 of your printed A4 Discovery Canvas (avoid wasting turns asking facts already written above), then click <strong>Begin Discovery Calls →</strong>.
          </p>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-stone-200">
          <button type="button" data-action="begin-discovery"
            class="px-6 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-bold shadow-sm transition">
            I've Read the Brief — Begin Discovery Calls →
          </button>
        </div>
      </div>
    </div>
  </main>`;
}

function renderTutorialBanner() {
  const step = getActiveTutorialStep();
  if (!state.scenario?.isTutorial) return "";
  if (!step && state.session.phase === "discovery") {
    return `<div class="no-print shrink-0 bg-indigo-900 text-white px-4 py-2 text-xs">
      <div class="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
        <span><strong>Tutorial Discovery Complete!</strong> Click <strong>4-Box Write-Up →</strong> above to preview Weak vs. Strong Dossier examples.</span>
      </div>
    </div>`;
  }
  if (!step) return "";
  const tutSpeechId = registerSpeech(`tut_step_${step.step}`, `${step.title}. ${step.instruction}`);
  return `
  <div class="no-print shrink-0 bg-indigo-900 text-white px-4 py-2.5 border-b border-indigo-700">
    <div class="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
      <div class="flex items-start sm:items-center gap-2.5">
        <span class="px-2 py-0.5 rounded bg-indigo-500/40 border border-indigo-400 text-xs font-bold shrink-0">${escapeHtml(step.title)}</span>
        <span class="text-xs sm:text-sm text-indigo-50">${escapeHtml(step.instruction)}</span>
      </div>
      ${
        isSpeechSupported()
          ? `<button type="button" data-action="speak-id" data-speech-id="${escapeHtml(tutSpeechId)}"
              class="px-2.5 py-1 rounded bg-indigo-700 hover:bg-indigo-600 border border-indigo-400 text-white text-xs font-semibold shrink-0">
              ${getCurrentSpeechId() === tutSpeechId ? "⏹ Stop" : "🔊 Read Step"}
            </button>`
          : ""
      }
    </div>
  </div>`;
}

// =========================================================
// VIEWPORT-LOCKED DISCOVERY WORKBENCH (Scales cleanly at 100%/115%/130%)
// =========================================================
function renderDiscoveryWorkbench(score) {
  const { scenario, session } = state;
  const isGuided = isGuidedMode(session);
  const examStyle = isExamStyleMode(session);
  const isTutorial = Boolean(scenario.isTutorial);
  const tutStep = getActiveTutorialStep();
  const askedIds = session.turns.map((t) => t.questionId);
  const activeStakeholder =
    scenario.stakeholders.find((s) => s.id === session.activeStakeholderId) ||
    scenario.stakeholders[0];
  const turnsExhausted = session.turns.length >= scenario.timing.maxTurns;

  const stakeholderCards = scenario.stakeholders
    .map((s) => {
      const isActive = s.id === activeStakeholder.id;
      const turnsForS = score.turnsByStakeholder[s.id] ?? 0;
      const rapport = score.rapportByStakeholder[s.id] ?? s.initialRapport;
      const available = getAvailableQuestions(scenario, s.id, askedIds, isGuided);
      const hasLayer2Ready = available.some((q) => q.layer === 2);
      const showNewBadge =
        isGuided && (state.unseenUnlockStakeholders.has(s.id) || (hasLayer2Ready && !isActive));
      const spotlightStakeholder =
        isTutorial && tutStep?.targetStakeholderId === s.id && !isActive;

      return `
      <button type="button" data-action="select-stakeholder" data-stakeholder-id="${escapeHtml(s.id)}"
        class="w-full text-left p-2.5 rounded-lg border transition ${
          spotlightStakeholder
            ? "bg-teal-50 border-teal-600 tutorial-spotlight"
            : isActive
            ? "bg-teal-50/70 border-teal-500 ring-1 ring-teal-500/30"
            : "bg-white border-stone-200 hover:border-stone-300 hover:bg-stone-50"
        }">
        <div class="flex items-start gap-2.5">
          <div class="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0" style="background:${escapeHtml(s.accentColor)}">
            ${escapeHtml(s.initials)}
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-1">
              <div class="text-sm font-semibold text-slate-900 truncate">${escapeHtml(s.name)}</div>
              <span class="text-xs text-slate-500 shrink-0">${turnsForS} Q</span>
            </div>
            <div class="text-xs text-slate-600 truncate">${escapeHtml(s.role)}</div>
            ${
              showNewBadge
                ? `<div class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-700 text-white text-[11px] font-semibold badge-unlock-pulse">
                    ★ Follow-Up Unlocked
                  </div>`
                : ""
            }
            ${
              isGuided
                ? `<div class="mt-1.5">
                    <div class="flex justify-between text-[11px] text-slate-500 mb-0.5">
                      <span>Rapport</span>
                      <span class="${rapport < 35 ? "text-rose-700 font-semibold" : ""}">${rapport}/100</span>
                    </div>
                    <div class="w-full h-1.5 bg-stone-200 rounded-full overflow-hidden">
                      <div class="h-full rounded-full transition-all ${rapport >= 65 ? "bg-teal-600" : rapport >= 35 ? "bg-amber-500" : "bg-rose-600"}" style="width:${rapport}%"></div>
                    </div>
                  </div>`
                : ""
            }
          </div>
        </div>
      </button>`;
    })
    .join("");

  const activeTurns = session.turns.filter((t) => t.stakeholderId === activeStakeholder.id);
  const pinnedIds = new Set(session.pins.map((p) => p.quoteId));
  const openSpeechId = registerSpeech(
    `open_${activeStakeholder.id}`,
    `${activeStakeholder.name} says: ${activeStakeholder.openingGreeting}`
  );

  const messagesHtml = `
    <div class="flex gap-2.5 items-start">
      <div class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0 mt-0.5" style="background:${escapeHtml(activeStakeholder.accentColor)}">
        ${escapeHtml(activeStakeholder.initials)}
      </div>
      <div class="chat-bubble-card bg-stone-100 border border-stone-200 rounded-xl rounded-tl-none px-3.5 py-2.5 text-sm text-slate-800 max-w-2xl space-y-1.5">
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs font-semibold text-slate-600">${escapeHtml(activeStakeholder.name)} • Opening</div>
          ${renderListenButton(openSpeechId, "Listen")}
        </div>
        ${renderChunkedProse(activeStakeholder.openingGreeting)}
      </div>
    </div>
    ${activeTurns
      .map((turn) => {
        const q = scenario.questions.find((item) => item.id === turn.questionId);
        if (!q) return "";
        const replySpeechId = registerSpeech(
          `reply_${turn.turnNumber}`,
          `${activeStakeholder.name} says: ${q.response}`
        );
        const quotes = getResponseQuotes(q, examStyle);
        const pinButtons = quotes
          .map((pq) => {
            const isPinned = pinnedIds.has(pq.id);
            const spotlightPin = isTutorial && tutStep?.highlightQuoteId === pq.id && !isPinned;
            return `
            <button type="button" data-action="toggle-pin" data-quote-id="${escapeHtml(pq.id)}" data-question-id="${escapeHtml(q.id)}" data-stakeholder-id="${escapeHtml(activeStakeholder.id)}"
              class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition ${
                isPinned
                  ? "bg-teal-700 border-teal-700 text-white"
                  : spotlightPin
                  ? "bg-teal-50 border-teal-600 text-teal-900 font-semibold tutorial-spotlight"
                  : "bg-white border-stone-300 text-slate-700 hover:border-teal-500 hover:text-teal-800"
              }">
              <span>${isPinned ? "✓ Pinned to Notebook" : "📌 Pin Quote:"}</span>
              <span class="max-w-[240px] truncate opacity-90">“${escapeHtml(pq.text)}”</span>
            </button>`;
          })
          .join("");

        return `
        <div class="flex justify-end">
          <div class="bg-slate-800 text-white rounded-xl rounded-tr-none px-3.5 py-2.5 text-sm max-w-xl">
            <div class="text-xs text-slate-300 font-semibold mb-1">Turn ${turn.turnNumber} • You</div>
            <p class="readable-prose">${escapeHtml(q.text)}</p>
          </div>
        </div>
        <div class="flex gap-2.5 items-start">
          <div class="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0 mt-0.5" style="background:${escapeHtml(activeStakeholder.accentColor)}">
            ${escapeHtml(activeStakeholder.initials)}
          </div>
          <div class="max-w-2xl space-y-2">
            <div class="chat-bubble-card bg-white border border-stone-200 rounded-xl rounded-tl-none px-3.5 py-2.5 text-sm text-slate-800 shadow-xs space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-semibold text-slate-500">${escapeHtml(activeStakeholder.name)}</span>
                ${renderListenButton(replySpeechId, "Listen")}
              </div>
              ${renderChunkedProse(q.response)}
            </div>
            ${pinButtons ? `<div class="flex flex-wrap gap-1.5">${pinButtons}</div>` : ""}
          </div>
        </div>`;
      })
      .join("")}
  `;

  let coachingHtml = "";
  if (isGuided && state.lastCoachingTurn) {
    const cq = scenario.questions.find((q) => q.id === state.lastCoachingTurn.questionId);
    if (cq) {
      const ev = cq.evaluation;
      const unlockedNames = (state.lastCoachingTurn.newlyUnlockedQuestionIds || [])
        .map((id) => {
          const uq = scenario.questions.find((item) => item.id === id);
          const st = scenario.stakeholders.find((s) => s.id === uq?.stakeholderId);
          return st ? st.name : null;
        })
        .filter(Boolean);
      const coachSpeechId = registerSpeech(`coach_${state.lastCoachingTurn.turnNumber}`, ev.coachingFeedback);

      coachingHtml = `
      <div class="shrink-0 discovery-coaching-box overflow-y-auto workbench-scroll mx-3 mb-2 p-3 rounded-lg border text-xs ${ev.isTrap ? "bg-rose-50 border-rose-200 text-rose-900" : "bg-teal-50/80 border-teal-200 text-teal-950"} space-y-1">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-bold">Coaching (Turn ${state.lastCoachingTurn.turnNumber})</span>
            ${ev.spin !== "NONE" ? `<span class="px-1.5 py-0.5 rounded bg-white/90 border border-stone-300 font-semibold">SPIN: ${ev.spin}</span>` : ""}
            ${ev.bant !== "NONE" ? `<span class="px-1.5 py-0.5 rounded bg-white/90 border border-stone-300 font-semibold">BANT: ${ev.bant}</span>` : ""}
            ${ev.constraint !== "NONE" ? `<span class="px-1.5 py-0.5 rounded bg-white/90 border border-stone-300 font-semibold">Risk: ${ev.constraint}</span>` : ""}
            <span class="px-1.5 py-0.5 rounded bg-white/90 border border-stone-300 font-semibold">Rapport: ${ev.rapportDelta >= 0 ? "+" : ""}${ev.rapportDelta}</span>
            ${state.lastCoachingTurn.diminishedSituation ? `<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">Diminishing Returns</span>` : ""}
          </div>
          ${renderListenButton(coachSpeechId, "Listen")}
        </div>
        <p class="readable-prose">${escapeHtml(ev.coachingFeedback)}</p>
        ${
          unlockedNames.length
            ? `<p class="font-semibold text-teal-800">★ Unlocked deeper Layer 2 follow-up with: ${escapeHtml([...new Set(unlockedNames)].join(", "))}</p>`
            : ""
        }
      </div>`;
    }
  }

  const availableForStakeholder = getAvailableQuestions(scenario, activeStakeholder.id, askedIds, isGuided);
  const filteredQuestions =
    state.topicFilter === "all"
      ? availableForStakeholder
      : availableForStakeholder.filter((q) => q.topic === state.topicFilter);

  const topicTabs = Object.entries(TOPIC_LABELS)
    .map(([key, label]) => {
      const count =
        key === "all"
          ? availableForStakeholder.length
          : availableForStakeholder.filter((q) => q.topic === key).length;
      const active = state.topicFilter === key;
      return `
      <button type="button" data-action="set-topic" data-topic="${key}"
        class="px-2 py-0.5 rounded-md text-xs font-medium transition ${
          active ? "bg-slate-800 text-white" : "bg-stone-100 text-slate-600 hover:bg-stone-200"
        }">
        ${label} <span class="opacity-75">(${count})</span>
      </button>`;
    })
    .join("");

  const questionCardsHtml = turnsExhausted
    ? `<div class="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-center space-y-2">
        <p class="text-sm font-semibold text-amber-900">Discovery Meeting Window Complete (${scenario.timing.maxTurns}/${scenario.timing.maxTurns} turns used)</p>
        <p class="text-xs text-amber-800">Proceed to your 4-Box Discovery Dossier to synthesise pinned evidence and document your recommendation.</p>
        <button type="button" data-action="move-to-writeup" class="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold">
          Open 4-Box Discovery Dossier →
        </button>
      </div>`
    : filteredQuestions.length === 0
    ? `<div class="p-3.5 text-center text-xs text-slate-500 border border-dashed border-stone-300 rounded-lg">
        No remaining questions in this topic for ${escapeHtml(activeStakeholder.name)}. Switch topic tabs or interview another stakeholder.
      </div>`
    : filteredQuestions
        .map((q) => {
          const spotlightQ = isTutorial && tutStep?.highlightQuestionId === q.id;
          const highlightLayer2 = isGuided && q.layer === 2;
          const qSpeechId = registerSpeech(`q_${q.id}`, q.text);
          return `
          <div class="question-card-row flex items-stretch rounded-lg border transition ${
            spotlightQ
              ? "bg-teal-50 border-teal-600 tutorial-spotlight"
              : highlightLayer2
              ? "bg-teal-50/50 border-teal-300 hover:bg-teal-50 hover:border-teal-500"
              : "bg-white border-stone-200 hover:border-slate-400 hover:bg-stone-50"
          }">
            <button type="button" data-action="ask-question" data-question-id="${escapeHtml(q.id)}"
              class="flex-1 text-left p-2.5 rounded-l-lg group">
              <div class="flex items-start justify-between gap-2">
                <span class="text-xs sm:text-sm text-slate-800 group-hover:text-slate-950 leading-snug readable-prose">${escapeHtml(q.text)}</span>
                ${
                  spotlightQ
                    ? `<span class="shrink-0 px-2 py-0.5 rounded bg-indigo-700 text-white text-[11px] font-semibold">Click Next</span>`
                    : highlightLayer2
                    ? `<span class="shrink-0 px-2 py-0.5 rounded bg-teal-700 text-white text-[11px] font-semibold">Follow-Up</span>`
                    : ""
                }
              </div>
            </button>
            ${renderListenButton(qSpeechId, "Listen to question before asking", true)}
          </div>`;
        })
        .join("");

  const trackerHtml = isGuided
    ? `<div class="shrink-0 p-3 border-b border-stone-200 bg-stone-50/70 space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold text-slate-700">${isTutorial ? "Tutorial Tracker" : "Guided Tracker"}</span>
          <span class="text-xs font-bold text-teal-800">${score.totalAuto}/${score.maxTotalAuto} auto</span>
        </div>
        <div class="grid grid-cols-4 gap-1 text-center text-xs">
          ${["S", "P", "I", "N"]
            .map(
              (k) => `<div class="p-1 rounded bg-white border border-stone-200">
                <div class="text-[11px] text-slate-500 font-semibold">${k}</div>
                <div class="font-bold text-slate-800">${score.spinCounts[k]}</div>
              </div>`
            )
            .join("")}
        </div>
        <div class="flex flex-wrap gap-1 text-[11px]">
          ${["B", "A", "N", "T"]
            .map((b) => {
              const hit = score.bantCovered.includes(b);
              return `<span class="px-1.5 py-0.5 rounded border font-semibold ${hit ? "bg-teal-100 border-teal-300 text-teal-900" : "bg-white border-stone-200 text-slate-400"}">BANT: ${b}</span>`;
            })
            .join("")}
          ${["TECH", "GDPR", "SUSTAINABILITY"]
            .map((c) => {
              const hit = score.constraintsCovered.includes(c);
              return `<span class="px-1.5 py-0.5 rounded border font-semibold ${hit ? "bg-emerald-100 border-emerald-300 text-emerald-900" : "bg-white border-stone-200 text-slate-400"}">${c === "SUSTAINABILITY" ? "ESG/A11y" : c}</span>`;
            })
            .join("")}
        </div>
      </div>`
    : `<div class="shrink-0 p-3 border-b border-stone-200 ${session.mode === "exam_practice" ? "bg-slate-50" : "bg-amber-50/40"} text-xs text-slate-700 space-y-1">
        <div class="font-bold text-slate-900">${session.mode === "exam_practice" ? "Exam Practice Notebook (No Hints)" : "Exam Discovery Notebook"}</div>
        <p class="leading-relaxed">Note why you chose each question on your printed A4 Canvas, pin key quotes here, and assign them to Boxes 1–3.</p>
      </div>`;

  const pinsListHtml =
    session.pins.length === 0
      ? `<div class="p-3.5 text-center text-xs text-slate-500 border border-dashed border-stone-300 rounded-lg">
          No quotes pinned yet. Click <strong>Pin Quote</strong> under any client reply to save verbatim evidence for your Dossier.
        </div>`
      : session.pins
          .map((pin) => {
            const isUnassigned = !pin.assignedBox || pin.assignedBox === "unassigned";
            return `
          <div class="p-2.5 rounded-lg bg-white border ${isUnassigned ? "border-amber-300" : "border-stone-200"} space-y-1.5">
            <p class="text-xs text-slate-800 leading-relaxed">“${escapeHtml(pin.text)}”</p>
            <div class="text-[11px] text-slate-500 font-medium">— ${escapeHtml(pin.stakeholderName)}</div>
            <div class="flex items-center justify-between gap-2 pt-1">
              <select data-action="reassign-pin" data-quote-id="${escapeHtml(pin.quoteId)}"
                class="text-xs rounded border ${isUnassigned ? "border-amber-400 bg-amber-50 text-amber-900 font-semibold" : "border-stone-300 bg-stone-50 text-slate-700"} px-1.5 py-0.5">
                ${Object.entries(BOX_LABELS)
                  .map(([k, lbl]) => `<option value="${k}" ${(pin.assignedBox || "unassigned") === k ? "selected" : ""}>${lbl}</option>`)
                  .join("")}
              </select>
              <button type="button" data-action="remove-pin" data-quote-id="${escapeHtml(pin.quoteId)}"
                class="text-xs text-slate-500 hover:text-rose-600">Remove</button>
            </div>
          </div>`;
          })
          .join("");

  return `
  ${renderTutorialBanner()}
  <main class="flex-1 min-h-0 max-w-[1440px] w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 lg:overflow-hidden">
    <!-- Left Rail: Independently scrollable on desktop -->
    <aside class="lg:col-span-3 flex flex-col gap-3 lg:min-h-0 lg:overflow-y-auto workbench-scroll pr-0.5">
      <div class="bg-white border border-stone-200 rounded-xl p-3 space-y-2">
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-bold text-slate-700">Buying Committee</h2>
          <span class="text-xs text-slate-500">${scenario.stakeholders.length} Roles</span>
        </div>
        <div class="space-y-2">${stakeholderCards}</div>
      </div>

      <div class="bg-white border border-stone-200 rounded-xl p-3 text-xs text-slate-600 space-y-1.5">
        <div class="font-bold text-slate-800">Discovery Reminders</div>
        <ul class="list-disc pl-4 space-y-1 leading-relaxed">
          <li>Interview every stakeholder to uncover competing priorities.</li>
          <li>${isGuided ? "Clues from one role unlock highlighted <strong>Follow-Up</strong> questions with others." : "Return to other stakeholders after uncovering major clues—new follow-ups blend silently into their lists."}</li>
          <li>Leave ~12 minutes at the end for your 4-Box Write-Up.</li>
        </ul>
      </div>
    </aside>

    <!-- Centre Stage: Flex-locked to exact remaining viewport height so Chat + Select Next Question ALWAYS fit on screen -->
    <section class="lg:col-span-6 bg-white border border-stone-200 rounded-xl flex flex-col overflow-hidden min-h-[600px] lg:min-h-0 lg:h-full">
      <div class="shrink-0 px-4 py-2.5 border-b border-stone-200 flex items-center justify-between bg-stone-50/60">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0" style="background:${escapeHtml(activeStakeholder.accentColor)}">
            ${escapeHtml(activeStakeholder.initials)}
          </div>
          <div class="min-w-0">
            <div class="text-sm font-bold text-slate-900 truncate">${escapeHtml(activeStakeholder.name)}</div>
            <div class="text-xs text-slate-500 truncate">${escapeHtml(activeStakeholder.role)} • ${escapeHtml(activeStakeholder.department)}</div>
          </div>
        </div>
        <span class="text-xs text-slate-500 shrink-0">${activeTurns.length} Q</span>
      </div>

      <div id="chat-thread" class="flex-1 min-h-[110px] overflow-y-auto workbench-scroll p-3.5 space-y-3.5 bg-[#fbfaf8]">
        ${messagesHtml}
      </div>

      ${coachingHtml}

      <div class="shrink-0 discovery-question-deck border-t border-stone-200 p-3 bg-white flex flex-col gap-2">
        <div class="shrink-0 flex flex-wrap items-center justify-between gap-1.5">
          <span class="text-xs font-bold text-slate-700">Select Next Question ${isSpeechSupported() ? "(🔊 previews aloud)" : ""}</span>
          <div class="flex flex-wrap gap-1">${topicTabs}</div>
        </div>
        <div class="flex-1 min-h-0 overflow-y-auto workbench-scroll space-y-1.5 pr-1">
          ${questionCardsHtml}
        </div>
      </div>
    </section>

    <!-- Right Rail: Independently scrollable pinned notebook -->
    <aside class="lg:col-span-3 bg-white border border-stone-200 rounded-xl flex flex-col overflow-hidden lg:min-h-0 lg:h-full">
      ${trackerHtml}
      <div class="p-3 flex-1 min-h-0 overflow-y-auto workbench-scroll space-y-2 bg-stone-50/30">
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-bold text-slate-700">Pinned Evidence</h2>
          <span class="text-xs font-semibold text-teal-800">${session.pins.length} pinned</span>
        </div>
        ${pinsListHtml}
      </div>
    </aside>
  </main>`;
}

function renderDossierBuilder() {
  const { scenario, session } = state;
  const isTutorial = Boolean(scenario.isTutorial);
  const limits = scenario.dossierConfig.wordLimits;
  const d = session.dossier;

  const painWords = countWords(d.quantifiedPain);
  const constWords = countWords(d.constraintsSummary);
  const ratWords = countWords(d.verdictRationale);
  const unassignedCount = session.pins.filter((p) => !p.assignedBox || p.assignedBox === "unassigned").length;

  const attachedPreview = (boxKey) => {
    const items = session.pins.filter((p) => p.assignedBox === boxKey);
    if (!items.length) {
      return `<div class="text-xs text-slate-500 mt-1.5">No quotes assigned to this box yet (assign from the left column).</div>`;
    }
    return `<div class="mt-2.5 space-y-1.5">
      <div class="text-xs font-bold text-teal-800">Auto-Attached Verbatim Evidence (${items.length})</div>
      ${items
        .map(
          (p) =>
            `<div class="text-xs bg-teal-50/60 border border-teal-200 rounded px-3 py-2 text-slate-800 leading-relaxed">“${escapeHtml(p.text)}” <span class="text-slate-600 font-medium">— ${escapeHtml(p.stakeholderName)}</span></div>`
        )
        .join("")}
    </div>`;
  };

  const bankHtml =
    session.pins.length === 0
      ? `<p class="text-xs text-slate-500">You did not pin any quotes during discovery. You can still review the full interview transcripts using the button in the top bar.</p>`
      : session.pins
          .map((p) => {
            const isUnassigned = !p.assignedBox || p.assignedBox === "unassigned";
            return `
          <div class="p-3 rounded-lg bg-stone-50 border ${isUnassigned ? "border-amber-400 bg-amber-50/40" : "border-stone-200"} space-y-1.5">
            <p class="text-xs text-slate-800 leading-relaxed">“${escapeHtml(p.text)}”</p>
            <div class="text-[11px] text-slate-600 font-medium">— ${escapeHtml(p.stakeholderName)}</div>
            <select data-action="reassign-pin" data-quote-id="${escapeHtml(p.quoteId)}"
              class="w-full text-xs rounded border ${isUnassigned ? "border-amber-400 bg-white text-amber-900 font-semibold" : "border-stone-300 bg-white text-slate-700"} px-2 py-1">
              ${Object.entries(BOX_LABELS)
                .map(([k, lbl]) => `<option value="${k}" ${(p.assignedBox || "unassigned") === k ? "selected" : ""}>${k === "unassigned" ? lbl : "Attach to " + lbl}</option>`)
                .join("")}
            </select>
          </div>`;
          })
          .join("");

  const tutorialComparisonCard = isTutorial
    ? `<div class="bg-indigo-50 border-2 border-indigo-300 rounded-xl p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="text-xs font-bold text-indigo-800">Tutorial Step 5 — How the 40% Qualitative Dossier Is Graded</span>
            <h2 class="text-sm font-bold text-indigo-950">Weak vs. Strong Box 1 Example (Harbour Bakehouse)</h2>
          </div>
          <button type="button" data-action="finalize-submission"
            class="px-4 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-semibold">
            Finish Tutorial &amp; Launch Real Scenario →
          </button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div class="p-3 rounded-lg bg-white border border-rose-200 space-y-1.5">
            <div class="font-bold text-rose-800">✗ Weak Answer (5/15 marks)</div>
            <p class="text-slate-700 leading-relaxed">“Their tills are old and slow and queues get long at lunch. They should buy our cloud POS system to speed up the cafés.”</p>
            <div class="text-xs text-rose-800 font-medium pt-1">Why it loses marks: No quantified euro cost, no cross-stakeholder synthesis, and jumps straight to pitching.</div>
          </div>
          <div class="p-3 rounded-lg bg-white border border-emerald-300 space-y-1.5">
            <div class="font-bold text-emerald-800">✓ Strong Answer (14/15 marks)</div>
            <p class="text-slate-800 leading-relaxed">“Disconnected card terminals and manual menu updates create 6-minute lunch queues and till mis-keys (Aoife), driving ~€14,000/yr in cash-up discrepancies, lost trade, and 5 hrs/wk of Sunday Xero re-typing (Mark). Against an €8k budget, payback sits inside 7 months.”</p>
            <div class="text-xs text-emerald-800 font-medium pt-1">Why it scores high: Synthesises both stakeholders, cites exact pinned numbers, and links directly to ROI.</div>
          </div>
        </div>
      </div>`
    : "";

  return `
  <main class="flex-1 max-w-[1320px] w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-12 gap-5">
    <aside class="lg:col-span-4 space-y-3">
      <div class="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-950 space-y-1 leading-relaxed">
        <div><strong>Interview Chat Locked</strong> — Use your pinned quotes, printed A4 canvas, and the <strong>Transcripts</strong> button to complete your 4-Box Discovery Dossier.</div>
        <div class="text-amber-900">Voice typing tip: Press <strong>Win + H</strong> (Windows) or <strong>Dictation</strong> (Mac) inside any box below.</div>
      </div>
      <div class="bg-white border border-stone-200 rounded-xl p-4 space-y-3 lg:sticky lg:top-4">
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-bold text-slate-700">Pinned Evidence Bank</h2>
          <span class="text-xs text-teal-800 font-semibold">${session.pins.length} quotes</span>
        </div>
        ${
          unassignedCount > 0
            ? `<div class="p-2.5 rounded bg-amber-50 border border-amber-300 text-xs text-amber-900 font-medium">
                ${unassignedCount} pinned quote${unassignedCount === 1 ? " needs" : "s need"} to be assigned to Box 1, 2, or 3 below.
              </div>`
            : ""
        }
        <div class="space-y-2 max-h-[65vh] overflow-y-auto workbench-scroll pr-1">${bankHtml}</div>
      </div>
    </aside>

    <section class="lg:col-span-8 space-y-4">
      ${tutorialComparisonCard}

      <div class="bg-white border border-stone-200 rounded-xl p-5">
        <div class="flex items-center justify-between mb-1.5">
          <h2 class="text-sm font-bold text-slate-900">Box 1: Quantified Business Pain &amp; Impact</h2>
          <span id="wc-pain" class="text-xs font-mono ${painWords > limits.quantifiedPain ? "text-rose-600 font-bold" : "text-slate-500"}">${painWords} / ${limits.quantifiedPain} words</span>
        </div>
        <p class="text-xs text-slate-600 mb-2.5">Synthesise operational friction and quantify financial/commercial impact across stakeholders.</p>
        <textarea data-dossier-field="quantifiedPain" rows="4" spellcheck="true"
          placeholder="Connect operational bottlenecks to measurable financial cost, SLA risk, or strategic opportunity…"
          class="w-full rounded-lg border border-stone-300 bg-white p-3 text-sm text-slate-900">${escapeHtml(d.quantifiedPain)}</textarea>
        ${attachedPreview("pain")}
      </div>

      <div class="bg-white border border-stone-200 rounded-xl p-5">
        <div class="flex items-center justify-between mb-1.5">
          <h2 class="text-sm font-bold text-slate-900">Box 2: Technical, GDPR &amp; Sustainability Constraints</h2>
          <span id="wc-constraints" class="text-xs font-mono ${constWords > limits.constraints ? "text-rose-600 font-bold" : "text-slate-500"}">${constWords} / ${limits.constraints} words</span>
        </div>
        <p class="text-xs text-slate-600 mb-2.5">Document legacy architecture limits, data privacy/GDPR risks, accessibility needs, and ESG/compliance mandates.</p>
        <textarea data-dossier-field="constraintsSummary" rows="3" spellcheck="true"
          placeholder="Summarise the key technical integration, GDPR, accessibility, and sustainability blockers uncovered…"
          class="w-full rounded-lg border border-stone-300 bg-white p-3 text-sm text-slate-900">${escapeHtml(d.constraintsSummary)}</textarea>
        ${attachedPreview("constraints")}
      </div>

      <div class="bg-white border border-stone-200 rounded-xl p-5">
        <h2 class="text-sm font-bold text-slate-900 mb-1">Box 3: BANT Commercial Qualification Matrix</h2>
        <p class="text-xs text-slate-600 mb-3">Rate each dimension based strictly on confirmed evidence and add a concise supporting note.</p>
        <div class="space-y-3">
          ${BANT_META.map((item) => {
            const entry = d.bant[item.key];
            return `
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2.5 rounded-lg bg-stone-50 border border-stone-200">
              <div class="sm:col-span-2 text-xs font-bold text-slate-800">${item.label}</div>
              <div class="sm:col-span-4 flex gap-1">
                ${["UNEXPLORED", "PARTIAL", "CONFIRMED"]
                  .map(
                    (st) => `
                  <button type="button" data-action="set-bant-status" data-bant-key="${item.key}" data-status="${st}"
                    class="flex-1 py-1 px-1.5 rounded text-xs font-semibold border transition ${
                      entry.status === st
                        ? st === "CONFIRMED"
                          ? "bg-teal-700 text-white border-teal-700"
                          : st === "PARTIAL"
                          ? "bg-amber-600 text-white border-amber-600"
                          : "bg-slate-700 text-white border-slate-700"
                        : "bg-white text-slate-600 border-stone-300 hover:bg-stone-100"
                    }">
                    ${st === "UNEXPLORED" ? "Unexp." : st === "PARTIAL" ? "Partial" : "Confirmed"}
                  </button>`
                  )
                  .join("")}
              </div>
              <div class="sm:col-span-6">
                <input type="text" spellcheck="true" data-bant-evidence="${item.key}" value="${escapeHtml(entry.evidence)}" placeholder="${escapeHtml(item.placeholder)}"
                  class="w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-slate-900" />
              </div>
            </div>`;
          }).join("")}
        </div>
        ${attachedPreview("bant")}
      </div>

      <div class="bg-white border border-stone-200 rounded-xl p-5 space-y-3">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-bold text-slate-900">Box 4: Commercial Verdict &amp; Next-Step Rationale</h2>
          <span id="wc-rationale" class="text-xs font-mono ${ratWords > limits.verdictRationale ? "text-rose-600 font-bold" : "text-slate-500"}">${ratWords} / ${limits.verdictRationale} words</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          ${Object.entries(VERDICT_META)
            .map(([key, info]) => {
              const selected = d.verdict === key;
              return `
              <button type="button" data-action="set-verdict" data-verdict="${key}"
                class="p-3 rounded-lg border text-left transition ${
                  selected ? "bg-teal-50 border-teal-600 ring-1 ring-teal-600" : "bg-white border-stone-300 hover:bg-stone-50"
                }">
                <div class="text-xs font-bold text-slate-900">${escapeHtml(key.replace("_", "-"))}</div>
                <div class="text-xs text-slate-600 mt-0.5">${escapeHtml(info.label.split("—")[1]?.trim() || "")}</div>
              </button>`;
            })
            .join("")}
        </div>

        <textarea data-dossier-field="verdictRationale" rows="4" spellcheck="true"
          placeholder="Justify your Go / Conditional / No-Go verdict using BANT evidence, technical/GDPR gates, and your proposed immediate next step for Week 9…"
          class="w-full rounded-lg border border-stone-300 bg-white p-3 text-sm text-slate-900">${escapeHtml(d.verdictRationale)}</textarea>
      </div>

      <div class="bg-stone-50 border border-stone-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 mb-8">
        <div class="text-xs text-slate-700 max-w-xl leading-relaxed">
          ${
            isTutorial
              ? "<strong>Tutorial Complete:</strong> Click the button to return to the start screen and launch a full practice scenario."
              : "<strong>Important — How Submission Works:</strong> Clicking <strong>Lock &amp; Generate</strong> locks your answers and prepares your <code>.html</code> Dossier file. On the next screen, you must <strong>download that file and upload it to the Canvas assignment</strong> created by your lecturer."
          }
        </div>
        <button type="button" data-action="finalize-submission"
          class="px-5 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold shadow-sm shrink-0">
          ${isTutorial ? "Finish Tutorial & Go to Real Scenarios →" : "Lock & Generate Submission File →"}
        </button>
      </div>
    </section>
  </main>`;
}

function renderSubmittedView(score) {
  const { scenario, session } = state;
  const receipt = session.auditReceipt;
  const showDebrief = showPostSubmitDebrief(scenario, session);
  const modeLabel = getModeDisplayLabel(scenario, session);
  const askedSet = new Set(session.turns.map((t) => t.questionId));
  const unlockedFlags = getUnlockedFlags(scenario, session.turns.map((t) => t.questionId));
  const layer2Questions = scenario.questions.filter((q) => q.layer === 2);

  const renderPins = (boxKey) => {
    const items = session.pins.filter((p) => p.assignedBox === boxKey);
    if (!items.length) return `<p class="text-xs text-slate-500">No quotes pinned to this section.</p>`;
    return `<ul class="list-disc pl-4 space-y-1 text-xs text-slate-700">${items
      .map((p) => `<li>“${escapeHtml(p.text)}” <span class="text-slate-500 font-medium">— ${escapeHtml(p.stakeholderName)}</span></li>`)
      .join("")}</ul>`;
  };

  const filename = getSubmissionFilename();
  const isDownloaded = Boolean(session.downloadedAtIso);
  const isCanvasConfirmed = Boolean(session.canvasUploadConfirmed);
  const isSummative = session.mode === "summative";
  const submitSpeechId = registerSpeech(
    "submission_instructions",
    `Important submission instructions. Your dossier is locked, but closing this browser tab does not submit your assessment. Step 1: Click Download Submission File to save ${filename} to your computer's Downloads folder. Step 2: Open Canvas, go to the assignment created by your lecturer, and upload that exact HTML file without editing or renaming it. Step 3: Hand your printed A4 paper canvas to your lecturer before leaving the lab, and keep a copy for Week 9.`
  );

  return `
  <main class="flex-1 max-w-4xl w-full mx-auto p-4 sm:p-6 space-y-5">
    <!-- Unmistakable 3-Step Submission Checklist -->
    <section class="no-print bg-white border-2 ${isCanvasConfirmed ? "border-emerald-500" : "border-teal-700"} rounded-xl shadow-sm overflow-hidden">
      <div class="px-5 py-3.5 ${isCanvasConfirmed ? "bg-emerald-50 border-b border-emerald-200" : "bg-teal-800 text-white"} flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="text-xs font-bold ${isCanvasConfirmed ? "text-emerald-800" : "text-teal-200"}">
            ${isSummative ? "Assessment Locked — Action Required to Submit" : "Practice Run Locked — Submission Walkthrough"}
          </div>
          <h2 class="text-base font-bold ${isCanvasConfirmed ? "text-emerald-950" : "text-white"}">
            ${isCanvasConfirmed ? "✓ Ready to Finish — Submission Checklist Completed" : "How to Submit Your Work to Canvas (3 Steps)"}
          </h2>
        </div>
        <div class="flex items-center gap-2">
          ${renderListenButton(submitSpeechId, "Listen to Instructions")}
        </div>
      </div>

      ${
        !isCanvasConfirmed
          ? `<div class="px-5 py-2.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-950 font-semibold">
              ⚠ Closing this tab does NOT submit your work. Your assessment is only submitted once you upload the downloaded <code>.html</code> file to the Canvas assignment created by your lecturer.
            </div>`
          : ""
      }

      <div class="p-5 space-y-3.5 text-xs">
        <div class="p-3.5 rounded-lg border ${isDownloaded ? "bg-emerald-50/60 border-emerald-300" : "bg-teal-50/70 border-teal-400 ring-1 ring-teal-500/30"} flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-start gap-3 max-w-xl">
            <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${isDownloaded ? "bg-emerald-600 text-white" : "bg-teal-700 text-white"}">
              ${isDownloaded ? "✓" : "1"}
            </span>
            <div class="space-y-0.5">
              <div class="font-bold text-sm text-slate-900">Step 1: Download Your Submission File</div>
              <p class="text-slate-700 leading-relaxed">
                Saves <code class="font-mono font-semibold bg-white px-1.5 py-0.5 rounded border border-stone-200">${escapeHtml(filename)}</code> to your computer's <strong>Downloads</strong> folder (contains your 4-Box Dossier + signed Verification Code <strong class="font-mono">${escapeHtml(receipt.shortCode)}</strong>).
              </p>
              ${
                isDownloaded
                  ? `<div class="text-emerald-800 font-semibold pt-0.5">✓ Downloaded at ${escapeHtml(new Date(session.downloadedAtIso).toLocaleTimeString())} — check your Downloads folder.</div>`
                  : ""
              }
            </div>
          </div>
          <button type="button" data-action="download-submission"
            class="px-4 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold shadow-sm shrink-0">
            ${isDownloaded ? "⬇ Download File Again (.html)" : "⬇ Download Submission File (.html)"}
          </button>
        </div>

        <div class="p-3.5 rounded-lg border ${isCanvasConfirmed ? "bg-emerald-50/60 border-emerald-300" : isDownloaded ? "bg-amber-50/70 border-amber-400 ring-1 ring-amber-400/40" : "bg-stone-50 border-stone-200"} space-y-2.5">
          <div class="flex items-start gap-3">
            <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${isCanvasConfirmed ? "bg-emerald-600 text-white" : isDownloaded ? "bg-amber-600 text-white" : "bg-slate-400 text-white"}">
              ${isCanvasConfirmed ? "✓" : "2"}
            </span>
            <div class="space-y-1">
              <div class="font-bold text-sm text-slate-900">Step 2: Upload the File to Canvas</div>
              <p class="text-slate-700 leading-relaxed">
                Open <strong>Canvas</strong> in a new browser tab, go to the <strong>INFO8019 assignment created by your lecturer</strong>, and upload <code class="font-mono font-semibold bg-white px-1 py-0.5 rounded border border-stone-200">${escapeHtml(filename)}</code> from your Downloads folder.
              </p>
              <p class="text-slate-600">
                <strong>Do not open, edit, or re-save the HTML file</strong> before uploading—editing it invalidates your SHA-256 verification receipt.
              </p>
            </div>
          </div>
          <div class="pl-9">
            <label class="inline-flex items-center gap-2 cursor-pointer select-none font-semibold text-slate-800 bg-white border border-stone-300 rounded-md px-3 py-1.5 hover:bg-stone-50">
              <input type="checkbox" data-action="toggle-canvas-confirmed" ${isCanvasConfirmed ? "checked" : ""} class="w-4 h-4 accent-teal-700" />
              <span>${isSummative ? "I have uploaded my .html file to the Canvas assignment and seen the Canvas confirmation." : "Practice check: I understand I must upload this .html file to the Canvas assignment on exam day."}</span>
            </label>
          </div>
        </div>

        <div class="p-3.5 rounded-lg border border-stone-200 bg-stone-50 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-start gap-3 max-w-xl">
            <span class="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 bg-slate-700 text-white">3</span>
            <div class="space-y-0.5">
              <div class="font-bold text-sm text-slate-900">Step 3: Hand In Paper Canvas &amp; Keep Copy for Week 9</div>
              <p class="text-slate-700 leading-relaxed">
                ${isSummative ? "Hand your printed A4 Discovery Canvas to the lecturer before leaving the lab. " : ""}Optionally save a PDF copy below for your own records—your Discovery Dossier becomes your starting brief for the <strong>Week 9 Solution Presentation (40%)</strong>.
              </p>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-action="print-dossier"
              class="px-3.5 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-slate-700 text-xs font-semibold">
              🖨 Print / Save PDF Copy
            </button>
            ${
              showDebrief
                ? `<button type="button" data-action="exit-to-home"
                    class="px-3 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-slate-600 text-xs font-medium">
                    Switch Mode / Scenario
                  </button>`
                : ""
            }
          </div>
        </div>
      </div>
    </section>

    ${
      showDebrief
        ? `<section class="no-print bg-white border border-stone-200 rounded-xl p-5 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-3">
              <div>
                <h2 class="text-sm font-bold text-slate-900">${escapeHtml(modeLabel)} Debrief &amp; Automated Rubric Score</h2>
                <p class="text-xs text-slate-600">Shown after Guided Practice and Exam Practice runs (hidden during live Summative Exams).</p>
              </div>
              <div class="text-2xl font-bold text-teal-800">${score.totalAuto} <span class="text-sm font-normal text-slate-500">/ ${score.maxTotalAuto} auto</span></div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div class="p-3 rounded-lg bg-stone-50 border border-stone-200">
                <div class="text-slate-600">Discovery Depth (SPIN + L2)</div>
                <div class="text-lg font-bold text-slate-900 mt-0.5">${score.discoveryDepth} / ${score.maxDiscoveryDepth}</div>
              </div>
              <div class="p-3 rounded-lg bg-stone-50 border border-stone-200">
                <div class="text-slate-600">Qualification &amp; Constraints</div>
                <div class="text-lg font-bold text-slate-900 mt-0.5">${score.qualification} / ${score.maxQualification}</div>
              </div>
              <div class="p-3 rounded-lg bg-stone-50 border border-stone-200">
                <div class="text-slate-600">Stakeholder &amp; Time Discipline</div>
                <div class="text-lg font-bold text-slate-900 mt-0.5">${score.discipline} / ${score.maxDiscipline}</div>
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              ${scenario.stakeholders
                .map((s) => {
                  const r = score.rapportByStakeholder[s.id] ?? s.initialRapport;
                  const t = score.turnsByStakeholder[s.id] ?? 0;
                  return `<div class="p-2.5 rounded-lg border border-stone-200 flex items-center justify-between">
                    <span class="font-semibold text-slate-700">${escapeHtml(s.name)}</span>
                    <span class="font-mono text-xs ${r < 35 ? "text-rose-700 font-bold" : "text-slate-600"}">${t} Q • Rapport ${r}/100</span>
                  </div>`;
                })
                .join("")}
            </div>
            <div>
              <h3 class="text-xs font-bold text-slate-700 mb-2">Cross-Stakeholder Layer 2 Clues Audit</h3>
              <div class="space-y-1.5">
                ${layer2Questions
                  .map((q) => {
                    const st = scenario.stakeholders.find((s) => s.id === q.stakeholderId);
                    const asked = askedSet.has(q.id);
                    const unlocked = isQuestionUnlocked(q, unlockedFlags);
                    const badge = asked
                      ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">Asked ✓</span>`
                      : unlocked
                      ? `<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">Unlocked (Not Asked)</span>`
                      : `<span class="px-2 py-0.5 rounded bg-stone-100 text-slate-500 font-semibold">Missed (Locked)</span>`;
                    return `<div class="flex items-start justify-between gap-3 p-2.5 rounded-lg border border-stone-200 text-xs">
                      <div>
                        <span class="font-semibold text-slate-800">${escapeHtml(st?.name || q.stakeholderId)}:</span>
                        <span class="text-slate-700">${escapeHtml(q.text)}</span>
                      </div>
                      <div class="shrink-0">${badge}</div>
                    </div>`;
                  })
                  .join("")}
              </div>
            </div>
          </section>`
        : ""
    }

    <article class="print-clean bg-white border border-stone-200 rounded-xl p-6 space-y-5 shadow-xs">
      <div class="border-b-2 border-teal-700 pb-3 flex flex-wrap justify-between items-end gap-2">
        <div>
          <h1 class="text-lg font-bold text-slate-900">INFO8019 Pre-Sales Discovery Dossier</h1>
          <div class="text-xs text-slate-600 mt-0.5">${escapeHtml(scenario.title)}</div>
          <div class="text-xs text-slate-500 mt-0.5">
            <strong>${escapeHtml(session.studentName)}</strong> (${escapeHtml(session.studentId)}) • Submitted ${escapeHtml(new Date(session.submittedAtIso).toLocaleString())}
          </div>
        </div>
        <div class="text-right text-xs text-slate-600">
          <div class="font-bold text-slate-800">${escapeHtml(modeLabel)}</div>
          <div>Allowance: ${session.timeAllowanceMinutes}m${session.extendedTime ? " (+10m DSS)" : ""} • Turns: ${session.turns.length}/${scenario.timing.maxTurns}</div>
        </div>
      </div>

      <div class="print-break-avoid space-y-2">
        <h2 class="text-xs font-bold text-teal-800 border-b border-stone-200 pb-1">1. Quantified Business Pain &amp; Impact</h2>
        <p class="text-sm text-slate-800 whitespace-pre-wrap readable-prose">${escapeHtml(session.dossier.quantifiedPain || "—")}</p>
        ${renderPins("pain")}
      </div>

      <div class="print-break-avoid space-y-2">
        <h2 class="text-xs font-bold text-teal-800 border-b border-stone-200 pb-1">2. Technical, GDPR &amp; Sustainability Constraints</h2>
        <p class="text-sm text-slate-800 whitespace-pre-wrap readable-prose">${escapeHtml(session.dossier.constraintsSummary || "—")}</p>
        ${renderPins("constraints")}
      </div>

      <div class="print-break-avoid space-y-2">
        <h2 class="text-xs font-bold text-teal-800 border-b border-stone-200 pb-1">3. BANT Qualification Matrix</h2>
        <table class="w-full text-xs border-collapse border border-stone-300">
          <thead>
            <tr class="bg-stone-50">
              <th class="border border-stone-300 p-2 text-left w-28">Dimension</th>
              <th class="border border-stone-300 p-2 text-left w-28">Status</th>
              <th class="border border-stone-300 p-2 text-left">Supporting Evidence</th>
            </tr>
          </thead>
          <tbody>
            ${BANT_META.map((item) => {
              const entry = session.dossier.bant[item.key];
              return `<tr>
                <td class="border border-stone-300 p-2 font-semibold">${item.label}</td>
                <td class="border border-stone-300 p-2 font-mono">${entry.status}</td>
                <td class="border border-stone-300 p-2">${escapeHtml(entry.evidence || "—")}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
        ${renderPins("bant")}
      </div>

      <div class="print-break-avoid space-y-2">
        <h2 class="text-xs font-bold text-teal-800 border-b border-stone-200 pb-1">4. Commercial Verdict &amp; Next-Step Rationale</h2>
        <div class="text-sm font-bold text-slate-900">${escapeHtml(VERDICT_META[session.dossier.verdict]?.label || "—")}</div>
        <p class="text-sm text-slate-800 whitespace-pre-wrap readable-prose">${escapeHtml(session.dossier.verdictRationale || "—")}</p>
      </div>

      <footer class="print-break-avoid bg-stone-50 border border-dashed border-stone-300 rounded-lg p-3 font-mono text-xs text-slate-600 space-y-1">
        <div><strong>Audit Receipt</strong> • Verification Code: <strong class="text-slate-900">${escapeHtml(receipt.shortCode)}</strong> • Timing: ${session.timeAllowanceMinutes}m</div>
        <div class="break-all">SHA-256: ${escapeHtml(receipt.sha256)}</div>
      </footer>
    </article>
  </main>`;
}

// =========================================================
// MODALS (Pre-Start Rules & Check-In + Reading/Voice + Brief/Rules/Transcripts)
// =========================================================
function renderModals() {
  const { scenario, session, a11y } = state;
  let html = "";

  // 1. PRE-START RULES ACKNOWLEDGEMENT & STUDENT CHECK-IN MODAL
  if (state.showCheckInModal && !state.session) {
    const isSummative = state.setupMode === "summative";
    const modeTitle = getSetupModeLabel(state.setupMode);
    const rulesSpeechId = registerSpeech(
      "checkin_rules_speech",
      "Rules of engagement before you begin. Rule 1: Standard sessions run 40 minutes, or 50 minutes with a 10-minute DSS accommodation, across 14 total questions. Your timer starts immediately when the Client Brief opens. Rule 2: Uncovering root problems with one stakeholder unlocks deeper follow-up questions with others. In Exam Practice and Summative modes these blend silently with no hints. Rule 3: Asking more than 3 basic Situation questions triggers diminishing returns, and premature pitching or role mismatches drop rapport. Rule 4: 60 percent is automated discovery scoring and 40 percent is your written 4-Box Discovery Dossier. When finished, you must download your HTML file and upload it to the Canvas assignment created by your lecturer."
    );

    html += `
    <div class="fixed inset-0 z-40 bg-slate-900/60 flex items-center justify-center p-3 sm:p-4" data-action="close-backdrop">
      <div class="bg-white rounded-xl max-w-2xl w-full max-h-[92vh] overflow-y-auto workbench-scroll shadow-2xl border border-stone-200">
        <div class="px-5 py-4 border-b border-stone-200 bg-stone-50 flex flex-wrap items-start justify-between gap-2">
          <div>
            <span class="text-xs font-bold text-teal-800">${escapeHtml(modeTitle)} — Pre-Start Check-In</span>
            <h2 class="text-lg font-bold text-slate-900">Rules of Engagement &amp; Student Details</h2>
          </div>
          <div class="flex items-center gap-2">
            ${renderListenButton(rulesSpeechId, "Listen to Rules")}
            <button type="button" data-action="close-modals" aria-label="Close Check-In" class="w-8 h-8 rounded-md hover:bg-stone-200 text-slate-600 hover:text-slate-900 flex items-center justify-center text-base leading-none">✕</button>
          </div>
        </div>

        <form id="checkin-form" class="p-5 space-y-5">
          <!-- Rules Briefing -->
          <div class="space-y-2">
            <div class="text-xs font-bold text-slate-700">1. Read the Rules of Engagement</div>
            ${renderRulesCardsHtml()}
          </div>

          <div class="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 font-medium leading-relaxed">
            ⏱ <strong>Immediate Timer Start:</strong> Your <strong>${state.extendedTimeSelected ? "50-minute (+10m DSS)" : "40-minute"}</strong> countdown timer begins the instant you click <strong>Start Clock &amp; Open Client Brief</strong> below—including time spent reading the brief.
          </div>

          <!-- Student Check-In Inputs -->
          <div class="space-y-3 pt-1 border-t border-stone-200">
            <div class="text-xs font-bold text-slate-700">2. Enter Your Student Details</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="checkin-studentId" class="block text-xs font-semibold text-slate-700 mb-1">Student ID</label>
                <input id="checkin-studentId" name="studentId" data-draft-field="draftStudentId" type="text" required
                  value="${escapeHtml(state.draftStudentId)}" placeholder="e.g. R00123456"
                  class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400" />
              </div>
              <div>
                <label for="checkin-studentName" class="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input id="checkin-studentName" name="studentName" data-draft-field="draftStudentName" type="text" required
                  value="${escapeHtml(state.draftStudentName)}" placeholder="e.g. Aoife Murphy"
                  class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400" />
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="text-xs font-semibold text-slate-700">Session Timing Allowance</div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button type="button" data-action="set-time-allowance" data-extended="false"
                  class="p-2.5 rounded-lg border text-left text-xs transition ${!state.extendedTimeSelected ? "bg-teal-50/70 border-teal-600 ring-1 ring-teal-600 font-semibold text-slate-900" : "bg-stone-50 border-stone-300 text-slate-600 hover:bg-white"}">
                  <div>Standard — 40 Minutes</div>
                  <div class="text-[11px] font-normal text-slate-500 mt-0.5">Includes brief reading, calls &amp; write-up</div>
                </button>
                <button type="button" data-action="set-time-allowance" data-extended="true"
                  class="p-2.5 rounded-lg border text-left text-xs transition ${state.extendedTimeSelected ? "bg-teal-50/70 border-teal-600 ring-1 ring-teal-600 font-semibold text-slate-900" : "bg-stone-50 border-stone-300 text-slate-600 hover:bg-white"}">
                  <div>Extended (+10m DSS) — 50 Minutes</div>
                  <div class="text-[11px] font-normal text-slate-500 mt-0.5">For registered accommodations (logged on receipt)</div>
                </button>
              </div>
            </div>

            ${
              getModeConfig(state.setupMode).passwordRequired
                ? `<div>
                    <label for="checkin-examCode" class="block text-xs font-semibold text-slate-700 mb-1">Session Password (provided by lecturer)</label>
                    <input id="checkin-examCode" name="examCode" data-draft-field="draftExamCode" type="text" required autocomplete="off"
                      value="${escapeHtml(state.draftExamCode)}" placeholder="Enter the password on the whiteboard"
                      class="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 placeholder:text-slate-400" />
                  </div>`
                : ""
            }
          </div>

          <!-- Mandatory Rules Acknowledgement Checkbox -->
          <div class="p-3.5 rounded-lg border ${state.rulesAcknowledged ? "bg-emerald-50/60 border-emerald-400" : "bg-stone-50 border-stone-300"}">
            <label class="flex items-start gap-2.5 cursor-pointer select-none text-xs text-slate-800 leading-relaxed">
              <input type="checkbox" data-action="toggle-rules-ack" ${state.rulesAcknowledged ? "checked" : ""} class="w-4 h-4 mt-0.5 accent-teal-700 shrink-0" />
              <span><strong>I acknowledge and understand</strong> the Rules of Engagement, that my <strong>${state.extendedTimeSelected ? "50-minute" : "40-minute"}</strong> timer starts immediately when the Client Brief opens, and that I must download my <code>.html</code> file and upload it to the <strong>Canvas assignment created by my lecturer</strong> to submit.</span>
            </label>
          </div>

          ${
            state.setupError
              ? `<div class="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">${escapeHtml(state.setupError)}</div>`
              : ""
          }

          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-200">
            <button type="button" data-action="close-modals"
              class="px-4 py-2 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-slate-700">
              Cancel
            </button>
            <button type="submit" ${!state.rulesAcknowledged || state.setupLoading ? "disabled" : ""}
              class="px-5 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold shadow-sm transition">
              ${state.setupLoading ? "Loading & Decrypting…" : "I Understand — Start Clock & Open Client Brief →"}
            </button>
          </div>
        </form>
      </div>
    </div>`;
  }

  // 2. ACCESSIBILITY & VOICE MODAL (z-50 so it layers above Check-In if opened)
  if (state.showA11yModal) {
    html += `
    <div class="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" data-action="close-backdrop">
      <div class="bg-white rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto workbench-scroll p-6 shadow-xl space-y-5">
        <div class="flex items-start justify-between gap-2 border-b border-stone-200 pb-3">
          <div>
            <span class="text-xs font-bold text-teal-800">Saved Automatically • Available in Exams</span>
            <h2 class="text-lg font-bold text-slate-900">Reading, Dyslexia &amp; Voice Controls</h2>
          </div>
          <button type="button" data-action="close-modals" aria-label="Close Accessibility Controls" class="w-8 h-8 rounded-md hover:bg-stone-100 text-slate-600 hover:text-slate-900 flex items-center justify-center text-base leading-none">✕</button>
        </div>

        <div class="space-y-4 text-xs">
          <div class="space-y-1.5">
            <div class="font-bold text-slate-800">Text Size</div>
            <div class="grid grid-cols-3 gap-2">
              ${[
                ["standard", "Standard (100%)"],
                ["large", "Large (115%)"],
                ["xlarge", "Extra Large (130%)"],
              ]
                .map(
                  ([val, lbl]) => `
                <button type="button" data-action="set-a11y" data-key="textSize" data-value="${val}"
                  class="py-2 px-2 rounded-lg border font-semibold transition ${
                    a11y.textSize === val ? "bg-teal-700 text-white border-teal-700" : "bg-white text-slate-700 border-stone-300 hover:bg-stone-50"
                  }">${lbl}</button>`
                )
                .join("")}
            </div>
          </div>

          <div class="space-y-1.5">
            <div class="font-bold text-slate-800">Low-Glare Background Tint</div>
            <div class="grid grid-cols-3 gap-2">
              ${[
                ["paper", "Warm Paper", "#f8f7f4"],
                ["cream", "Soft Cream", "#f3e9d2"],
                ["sage", "Muted Sage", "#e5efe8"],
              ]
                .map(
                  ([val, lbl, swatch]) => `
                <button type="button" data-action="set-a11y" data-key="theme" data-value="${val}"
                  class="py-2 px-2 rounded-lg border font-semibold flex items-center justify-center gap-2 transition ${
                    a11y.theme === val ? "border-teal-700 ring-2 ring-teal-600/30 bg-teal-50 text-teal-950" : "border-stone-300 bg-white text-slate-700 hover:bg-stone-50"
                  }">
                  <span class="w-4 h-4 rounded-full border border-stone-400 shrink-0" style="background:${swatch}"></span>
                  <span>${lbl}</span>
                </button>`
                )
                .join("")}
            </div>
          </div>

          <div class="space-y-2">
            ${[
              ["dyslexiaMode", "Dyslexia-Friendly Font & Spacing", "Switches to Atkinson Hyperlegible with extra line/word spacing, no italics, and no all-caps."],
              ["focusMode", "Reading Focus Mode", "Highlights whichever question card or client reply you are reading to reduce line crowding."],
              ["hideClock", "Calm Clock (Hide Ticking Seconds)", "Hides the live countdown until you click Peek; keeps a calm nudge before write-up time."],
            ]
              .map(
                ([key, title, desc]) => `
              <button type="button" data-action="toggle-a11y" data-key="${key}"
                class="w-full p-3 rounded-lg border text-left flex items-center justify-between gap-3 transition ${
                  a11y[key] ? "bg-teal-50 border-teal-600" : "bg-stone-50 border-stone-200 hover:bg-white"
                }">
                <div>
                  <div class="font-bold text-slate-900">${title}</div>
                  <div class="text-slate-600 mt-0.5">${desc}</div>
                </div>
                <span class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold ${a11y[key] ? "bg-teal-700 text-white" : "bg-stone-200 text-slate-600"}">
                  ${a11y[key] ? "ON" : "OFF"}
                </span>
              </button>`
              )
              .join("")}
          </div>

          ${
            isSpeechSupported()
              ? `<div class="p-3.5 rounded-lg bg-stone-50 border border-stone-200 space-y-3">
                  <div class="font-bold text-slate-900">🔊 Built-In Text-to-Speech (Works Offline)</div>
                  <div class="space-y-1.5">
                    <div class="text-slate-600 font-medium">Reading Speed</div>
                    <div class="grid grid-cols-3 gap-2">
                      ${[
                        [0.85, "Slower (0.85x)"],
                        [1.0, "Normal (1.0x)"],
                        [1.15, "Faster (1.15x)"],
                      ]
                        .map(
                          ([rate, lbl]) => `
                        <button type="button" data-action="set-a11y-num" data-key="speechRate" data-value="${rate}"
                          class="py-1.5 px-2 rounded-md border font-semibold ${
                            Number(a11y.speechRate) === rate ? "bg-teal-700 text-white border-teal-700" : "bg-white text-slate-700 border-stone-300"
                          }">${lbl}</button>`
                        )
                        .join("")}
                    </div>
                  </div>
                  <button type="button" data-action="toggle-a11y" data-key="autoReadReplies"
                    class="w-full p-2.5 rounded-lg border text-left flex items-center justify-between gap-2 ${
                      a11y.autoReadReplies ? "bg-teal-50 border-teal-600" : "bg-white border-stone-300"
                    }">
                    <div>
                      <div class="font-bold text-slate-900">Auto-Read Client Replies</div>
                      <div class="text-slate-600">Automatically speaks each stakeholder reply aloud when you ask a question.</div>
                    </div>
                    <span class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold ${a11y.autoReadReplies ? "bg-teal-700 text-white" : "bg-stone-200 text-slate-600"}">
                      ${a11y.autoReadReplies ? "ON" : "OFF"}
                    </span>
                  </button>
                </div>`
              : `<div class="p-3 rounded-lg bg-stone-100 text-slate-600">Text-to-speech is not supported in this browser; try Edge, Chrome, or Safari for Listen buttons.</div>`
          }
        </div>

        <div class="flex justify-end pt-2 border-t border-stone-200">
          <button type="button" data-action="close-modals" class="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold">Done</button>
        </div>
      </div>
    </div>`;
  }

  if (state.showRulesModal) {
    html += `
    <div class="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4" data-action="close-backdrop">
      <div class="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto workbench-scroll p-6 shadow-xl space-y-4">
        <div class="flex items-start justify-between gap-2">
          <div>
            <span class="text-xs font-bold text-teal-800">INFO8019 Quick Reference</span>
            <h2 class="text-lg font-bold text-slate-900">Rules of Engagement &amp; Scoring</h2>
          </div>
          <button type="button" data-action="close-modals" aria-label="Close Rules" class="w-8 h-8 rounded-md hover:bg-stone-100 text-slate-500 hover:text-slate-900 flex items-center justify-center text-base leading-none">✕</button>
        </div>
        ${renderRulesCardsHtml()}
        <div class="flex justify-end pt-2">
          <button type="button" data-action="close-modals" class="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold">Close</button>
        </div>
      </div>
    </div>`;
  }

  if (state.showBriefModal && scenario) {
    const modalBriefSpeechId = registerSpeech(
      "modal_client_brief",
      `${scenario.brief.companyName}. ${scenario.brief.snapshot} Public drivers: ${scenario.brief.publicDrivers.join(". ")}`
    );
    html += `
    <div class="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4" data-action="close-backdrop">
      <div class="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto workbench-scroll p-6 shadow-xl space-y-4">
        <div class="flex items-start justify-between gap-2 border-b border-stone-200 pb-3">
          <div>
            <span class="text-xs font-bold text-teal-800">Pre-Call Client Brief</span>
            <h2 class="text-lg font-bold text-slate-900">${escapeHtml(scenario.brief.companyName)}</h2>
            <p class="text-xs text-slate-500">${escapeHtml(scenario.brief.sector)}</p>
          </div>
          <div class="flex items-center gap-2">
            ${renderListenButton(modalBriefSpeechId, "Listen")}
            <button type="button" data-action="close-modals" aria-label="Close Client Brief" class="w-8 h-8 rounded-md hover:bg-stone-100 text-slate-500 hover:text-slate-900 flex items-center justify-center text-base leading-none">✕</button>
          </div>
        </div>

        <div class="text-sm text-slate-800 leading-relaxed">
          ${renderChunkedProse(scenario.brief.snapshot)}
        </div>

        <div>
          <h3 class="text-xs font-bold text-slate-700 mb-1.5">Public Business Drivers</h3>
          <ul class="list-disc pl-4 space-y-1 text-xs text-slate-700 readable-prose">
            ${scenario.brief.publicDrivers.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}
          </ul>
        </div>

        <div>
          <h3 class="text-xs font-bold text-slate-700 mb-1.5">Buying Committee (${scenario.stakeholders.length} Stakeholders)</h3>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            ${scenario.stakeholders
              .map(
                (s) => `<div class="p-2.5 rounded-lg bg-stone-50 border border-stone-200">
                  <div class="text-xs font-bold text-slate-900">${escapeHtml(s.name)}</div>
                  <div class="text-xs text-slate-600">${escapeHtml(s.role)}</div>
                  <div class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(s.department)}</div>
                </div>`
              )
              .join("")}
          </div>
        </div>

        <div class="flex justify-end pt-2 border-t border-stone-200">
          <button type="button" data-action="close-modals" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold">
            Close Brief
          </button>
        </div>
      </div>
    </div>`;
  }

  if (state.showTranscriptModal && scenario && session) {
    html += `
    <div class="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4" data-action="close-backdrop">
      <div class="bg-white rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-xl overflow-hidden">
        <div class="px-5 py-3.5 border-b border-stone-200 flex items-center justify-between">
          <h2 class="text-sm font-bold text-slate-900">Read-Only Interview Transcript (${session.turns.length} Turns)</h2>
          <button type="button" data-action="close-modals" aria-label="Close Transcript" class="w-8 h-8 rounded-md hover:bg-stone-100 text-slate-500 hover:text-slate-900 flex items-center justify-center text-base leading-none">✕</button>
        </div>
        <div class="p-5 overflow-y-auto workbench-scroll space-y-4 text-xs">
          ${
            session.turns.length === 0
              ? `<p class="text-slate-500">No questions were asked during discovery.</p>`
              : session.turns
                  .map((t) => {
                    const q = scenario.questions.find((item) => item.id === t.questionId);
                    const st = scenario.stakeholders.find((s) => s.id === t.stakeholderId);
                    if (!q) return "";
                    return `<div class="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-1.5">
                      <div class="font-bold text-teal-800">Turn ${t.turnNumber} • ${escapeHtml(st?.name || "")} (${escapeHtml(st?.role || "")})</div>
                      <div class="text-slate-900 font-semibold">Q: ${escapeHtml(q.text)}</div>
                      <div class="text-slate-700 leading-relaxed">A: ${escapeHtml(q.response)}</div>
                    </div>`;
                  })
                  .join("")
          }
        </div>
      </div>
    </div>`;
  }

  return html;
}

function render() {
  speechTextRegistry = new Map();

  // Lock viewport height ONLY during active Discovery on desktop so Chat + Select Next Question never scroll off screen
  const isDiscoveryPhase = Boolean(state.session && state.session.phase === "discovery");
  document.body.classList.toggle("discovery-viewport-lock", isDiscoveryPhase);

  let content = "";
  if (!state.scenario || !state.session) {
    content = renderSetupGate() + renderModals();
  } else {
    const score = evaluateSession(state.scenario, state.session.turns.map((t) => t.questionId));
    content = renderTopBar(score);
    if (state.session.phase === "brief") {
      content += renderClientBriefScreen();
    } else if (state.session.phase === "discovery") {
      content += renderDiscoveryWorkbench(score);
    } else if (state.session.phase === "writeup") {
      content += renderDossierBuilder();
    } else {
      content += renderSubmittedView(score);
    }
    content += renderModals();
  }

  if (state.toastMessage) {
    content += `<div class="no-print fixed bottom-4 right-4 z-50 bg-slate-900 text-white text-xs px-4 py-2.5 rounded-lg shadow-lg max-w-md">${escapeHtml(state.toastMessage)}</div>`;
  }

  appEl.innerHTML = content;
  attachDynamicListeners();
}

// =========================================================
// EVENT DELEGATION
// =========================================================
function attachDynamicListeners() {
  const checkinForm = document.getElementById("checkin-form");
  if (checkinForm) checkinForm.addEventListener("submit", launchSessionFromSetup);
}

appEl.addEventListener("click", (e) => {
  const target = e.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  if (action === "close-backdrop") {
    if (e.target === target) closeTopModal();
    return;
  }
  if (action === "close-modals") {
    closeTopModal();
    return;
  }
  if (action === "open-checkin") {
    handleOpenCheckIn();
    return;
  }
  if (action === "speak-id") {
    const id = target.dataset.speechId;
    const text = speechTextRegistry.get(id);
    if (text) speakText(id, text, state.a11y.speechRate);
    return;
  }
  if (action === "toggle-a11y") {
    if (target.dataset.key) {
      updateA11yPref(target.dataset.key, !state.a11y[target.dataset.key]);
    } else {
      state.showA11yModal = !state.showA11yModal;
      render();
    }
    return;
  }
  if (action === "set-a11y") {
    updateA11yPref(target.dataset.key, target.dataset.value);
    return;
  }
  if (action === "set-a11y-num") {
    updateA11yPref(target.dataset.key, Number(target.dataset.value));
    return;
  }
  if (action === "toggle-clock-peek") {
    state.clockPeekVisible = !state.clockPeekVisible;
    render();
    return;
  }
  if (action === "set-time-allowance") {
    state.extendedTimeSelected = target.dataset.extended === "true";
    render();
    return;
  }
  if (action === "begin-discovery") {
    handleBeginDiscoveryFromBrief();
    return;
  }

  if (action === "set-mode") {
    state.setupMode = target.dataset.mode;
    state.setupError = "";
    render();
  } else if (action === "select-stakeholder") {
    stopSpeaking();
    const id = target.dataset.stakeholderId;
    state.session.activeStakeholderId = id;
    state.unseenUnlockStakeholders.delete(id);
    state.topicFilter = "all";
    if (!state.scenario?.isTutorial) saveSession(state.session);
    render();
  } else if (action === "set-topic") {
    state.topicFilter = target.dataset.topic;
    render();
  } else if (action === "ask-question") {
    handleAskQuestion(target.dataset.questionId);
  } else if (action === "toggle-pin") {
    handleTogglePin(target.dataset.quoteId, target.dataset.questionId, target.dataset.stakeholderId);
  } else if (action === "remove-pin") {
    handleRemovePin(target.dataset.quoteId);
  } else if (action === "toggle-brief") {
    state.showBriefModal = !state.showBriefModal;
    render();
  } else if (action === "toggle-rules") {
    state.showRulesModal = !state.showRulesModal;
    render();
  } else if (action === "toggle-transcript") {
    state.showTranscriptModal = !state.showTranscriptModal;
    render();
  } else if (action === "move-to-writeup") {
    handleMoveToWriteup();
  } else if (action === "set-bant-status") {
    state.session.dossier.bant[target.dataset.bantKey].status = target.dataset.status;
    if (!state.scenario?.isTutorial) saveSession(state.session);
    render();
  } else if (action === "set-verdict") {
    state.session.dossier.verdict = target.dataset.verdict;
    if (!state.scenario?.isTutorial) saveSession(state.session);
    render();
  } else if (action === "finalize-submission") {
    handleFinalizeSubmission();
  } else if (action === "download-submission") {
    handleDownloadSubmission();
  } else if (action === "print-dossier") {
    window.print();
  } else if (action === "reset-practice") {
    handleResetPractice();
  } else if (action === "exit-to-home") {
    handleReturnToHome("formative");
  }
});

document.addEventListener("keydown", (e) => {
  if (
    e.key === "Escape" &&
    (state.showA11yModal || state.showCheckInModal || state.showBriefModal || state.showRulesModal || state.showTranscriptModal)
  ) {
    closeTopModal();
  }
});

appEl.addEventListener("change", (e) => {
  const target = e.target;
  if (target.dataset.action === "reassign-pin") {
    handleReassignPin(target.dataset.quoteId, target.value);
  } else if (target.dataset.action === "select-practice-scenario") {
    state.selectedPracticeId = target.value;
  } else if (target.dataset.action === "toggle-rules-ack") {
    state.rulesAcknowledged = Boolean(target.checked);
    state.setupError = "";
    render();
  } else if (target.dataset.action === "toggle-canvas-confirmed") {
    if (state.session) {
      state.session.canvasUploadConfirmed = Boolean(target.checked);
      if (!state.scenario?.isTutorial) saveSession(state.session);
      render();
    }
  }
});

appEl.addEventListener("input", (e) => {
  const target = e.target;

  // Persist Check-In modal draft fields smoothly without re-rendering on keystroke
  if (target.dataset.draftField) {
    state[target.dataset.draftField] = target.value;
    return;
  }

  if (!state.session || !state.scenario) return;

  if (target.dataset.dossierField) {
    const field = target.dataset.dossierField;
    state.session.dossier[field] = target.value;
    if (!state.scenario.isTutorial) saveSession(state.session);

    const limits = state.scenario.dossierConfig.wordLimits;
    const wc = countWords(target.value);
    if (field === "quantifiedPain") {
      const el = document.getElementById("wc-pain");
      if (el) {
        el.textContent = `${wc} / ${limits.quantifiedPain} words`;
        el.className = `text-xs font-mono ${wc > limits.quantifiedPain ? "text-rose-600 font-bold" : "text-slate-500"}`;
      }
    } else if (field === "constraintsSummary") {
      const el = document.getElementById("wc-constraints");
      if (el) {
        el.textContent = `${wc} / ${limits.constraints} words`;
        el.className = `text-xs font-mono ${wc > limits.constraints ? "text-rose-600 font-bold" : "text-slate-500"}`;
      }
    } else if (field === "verdictRationale") {
      const el = document.getElementById("wc-rationale");
      if (el) {
        el.textContent = `${wc} / ${limits.verdictRationale} words`;
        el.className = `text-xs font-mono ${wc > limits.verdictRationale ? "text-rose-600 font-bold" : "text-slate-500"}`;
      }
    }
  } else if (target.dataset.bantEvidence) {
    state.session.dossier.bant[target.dataset.bantEvidence].evidence = target.value;
    if (!state.scenario.isTutorial) saveSession(state.session);
  }
});

// Prevent accidental tab close during Summative Exam or before downloading the submission file
window.addEventListener("beforeunload", (e) => {
  if (!state.session || state.scenario?.isTutorial) return;
  const needsDownload = state.session.phase === "submitted" && !state.session.downloadedAtIso;
  const activeExam = state.session.mode === "summative" && state.session.phase !== "submitted";
  if (needsDownload || activeExam) {
    e.preventDefault();
    e.returnValue = "";
  }
});

render();
loadActiveManifest();
