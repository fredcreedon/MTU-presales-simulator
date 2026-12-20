// js/speech.js
// Native browser Web Speech API helper (zero cost, works offline)

let currentSpeechId = null;
let onChangeCallback = null;

export function isSpeechSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

export function getCurrentSpeechId() {
  return currentSpeechId;
}

export function setSpeechStateListener(cb) {
  onChangeCallback = cb;
}

function notify() {
  if (typeof onChangeCallback === "function") {
    onChangeCallback(currentSpeechId);
  }
}

export function stopSpeaking() {
  if (isSpeechSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis errors
    }
  }
  if (currentSpeechId !== null) {
    currentSpeechId = null;
    notify();
  }
}

function pickPreferredVoice() {
  if (!isSpeechSupported()) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (!voices.length) return null;
  // Prefer Irish or UK English natural voices if installed, otherwise any English voice
  return (
    voices.find((v) => /en-IE/i.test(v.lang)) ||
    voices.find((v) => /en-GB/i.test(v.lang) && /natural|neural|google|siri|serena|daniel/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices[0]
  );
}

/**
 * Speaks `text` under identifier `speechId`. Clicking the same active ID toggles stop.
 */
export function speakText(speechId, text, rate = 1.0) {
  if (!isSpeechSupported() || !text) return false;

  if (currentSpeechId === speechId) {
    stopSpeaking();
    return false;
  }

  try {
    window.speechSynthesis.cancel();
    const clean = String(text).replace(/\s+/g, " ").trim();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.rate = Number(rate) || 1.0;
    utter.pitch = 1.0;
    const voice = pickPreferredVoice();
    if (voice) utter.voice = voice;

    currentSpeechId = speechId;
    notify();

    utter.onend = () => {
      if (currentSpeechId === speechId) {
        currentSpeechId = null;
        notify();
      }
    };
    utter.onerror = () => {
      if (currentSpeechId === speechId) {
        currentSpeechId = null;
        notify();
      }
    };

    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    currentSpeechId = null;
    notify();
    return false;
  }
}
