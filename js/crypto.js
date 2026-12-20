// js/crypto.js
// Native Web Crypto API utilities: AES-256-GCM exam decryption + SHA-256 audit receipts (v2.3)

export function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const binary = atob(b64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function deriveAesKey(examCode, salt, iterations, usages) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(examCode.trim()),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

export async function encryptScenarioEnvelope(scenario, examCode, iterations = 250000) {
  const normalizedCode = examCode.trim();
  if (!normalizedCode) throw new Error("Exam code is required.");

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(normalizedCode, salt, iterations, ["encrypt"]);

  const plaintext = new TextEncoder().encode(JSON.stringify(scenario));
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    plaintext
  );

  return {
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptScenarioEnvelope(envelope, examCode) {
  if (envelope.alg !== "AES-256-GCM" || envelope.kdf !== "PBKDF2-SHA256") {
    throw new Error("Unsupported encrypted scenario format.");
  }

  const normalizedCode = examCode.trim();
  if (!normalizedCode) {
    throw new Error("Please enter the Exam Code provided by your lecturer.");
  }

  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const key = await deriveAesKey(normalizedCode, salt, envelope.iterations, ["decrypt"]);

  try {
    const plaintextBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext
    );
    const jsonText = new TextDecoder().decode(plaintextBuffer);
    return JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid Exam Code. Check the code on the board and try again.");
  }
}

export function buildCanonicalAuditString(payload, examCode, auditSalt = "") {
  const parts = [
    payload.v,
    payload.scenarioId,
    payload.studentId.trim().toUpperCase(),
    payload.mode,
    payload.startedAt,
    payload.submittedAt,
    payload.turnSequence.join(","),
    Number(payload.scores.depth).toFixed(1),
    Number(payload.scores.qual).toFixed(1),
    Number(payload.scores.disc).toFixed(1),
    Number(payload.scores.total).toFixed(1),
    payload.verdict || "",
    String(payload.pinCount ?? 0),
  ];
  // v2.3+ includes timeAllowanceMinutes (40 or 50) transparently in the signed hash
  if (payload.v !== "2.0") {
    parts.push(String(payload.timeAllowanceMinutes ?? 40));
  }
  // v2.6+ also signs actualSecondsUsed so elapsed duration cannot be altered
  if (payload.v === "2.6" && typeof payload.actualSecondsUsed === "number") {
    parts.push(String(payload.actualSecondsUsed));
  }
  parts.push(examCode.trim(), auditSalt);
  return parts.join("|");
}

export async function generateAuditReceipt(session, scenario, score, submittedAtIso) {
  const startMs = new Date(session.startedAtIso).getTime();
  const submitMs = new Date(submittedAtIso).getTime();
  const actualSecondsUsed = Math.max(0, Math.round((submitMs - startMs) / 1000));
  const payload = {
    v: "2.6",
    scenarioId: scenario.id,
    studentId: session.studentId.trim().toUpperCase(),
    studentName: session.studentName.trim(),
    mode: session.mode,
    timeAllowanceMinutes: session.timeAllowanceMinutes ?? (scenario.timing?.examMinutes ?? 40),
    extendedTime: Boolean(session.extendedTime),
    actualSecondsUsed,
    startedAt: session.startedAtIso,
    submittedAt: submittedAtIso,
    turnSequence: session.turns.map((t) => t.questionId),
    scores: {
      depth: score.discoveryDepth,
      qual: score.qualification,
      disc: score.discipline,
      total: score.totalAuto,
    },
    verdict: session.dossier.verdict,
    pinCount: session.pins.length,
  };

  const canonical = buildCanonicalAuditString(
    payload,
    session.examCode || "",
    scenario.auditSalt || ""
  );
  const digestBuffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  const sha256 = bytesToHex(new Uint8Array(digestBuffer));
  const shortCode = sha256.slice(0, 12).toUpperCase();

  const encodedBlock = bytesToBase64(
    new TextEncoder().encode(JSON.stringify({ payload, sha256 }))
  );

  return { payload, sha256, shortCode, encodedBlock };
}
