// Spoken countdown + gong cues for gym timers.
// The phone is usually out of sight, so every cue must be audible through headphones:
// numbers are spoken with the Web Speech API (Turkish or English voice), the finish is a synthesized gong.
//
// iOS rules this module works around:
//  - AudioContext and speechSynthesis only start from inside a user gesture, so call
//    unlockAudio() from the click that starts a timer.
//  - navigator.audioSession (Safari 17+) is set to 'transient' so cues duck the user's
//    music briefly instead of stopping it.

import { PHRASES } from './phrases.js';

const STORAGE_KEY = 'zek-voice-cues';

let ctx = null;
let voiceLang = 'tr';
const voiceFor = { tr: null, en: null };
let voicesLoaded = false;
let primed = false;

function loadVoice() {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  const pick = () => {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return;
    voicesLoaded = true;
    for (const [lang, tag] of [['tr', 'tr-TR'], ['en', 'en-US']]) {
      voiceFor[lang] =
        voices.find((v) => v.lang === tag && v.localService) ||
        voices.find((v) => v.lang?.toLowerCase().startsWith(lang)) ||
        null;
    }
  };
  pick();
  if (!voicesLoaded) {
    window.speechSynthesis.addEventListener?.('voiceschanged', pick, { once: true });
  }
}
loadVoice();

/** Language of the spoken cues: 'tr' (default) or 'en'. Set by the app with the UI language. */
export function setVoiceLang(lang) {
  voiceLang = Object.hasOwn(PHRASES, lang) ? lang : 'tr';
}

export function getVoiceLang() {
  return voiceLang;
}

/** A cue line in the current voice language. */
export function phrase(id, vars = {}) {
  const p = PHRASES[voiceLang][id] ?? PHRASES.tr[id];
  return typeof p === 'function' ? p(vars) : p;
}

// Cue modes:
//  'voice' - spoken Turkish (Web Speech). On iOS speech pauses the user's music app
//            and the system does not resume it afterwards; a web page can't either.
//  'music' - no speech at all: distinct tones + gong through Web Audio, which mixes
//            with the music instead of stopping it.
//  'off'   - silent (vibration only where supported).
export const CUE_MODES = ['voice', 'music', 'off'];

export function getCueMode() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'off') return 'off';
    if (v === 'music') return 'music';
    return 'voice'; // 'on' (old value) or unset
  } catch {
    return 'voice';
  }
}

export function setCueMode(mode) {
  const m = CUE_MODES.includes(mode) ? mode : 'voice';
  try {
    localStorage.setItem(STORAGE_KEY, m === 'voice' ? 'on' : m);
  } catch {
    // private mode: keep default
  }
  if (m !== 'voice') window.speechSynthesis?.cancel();
  return m;
}

/** voice -> music -> off -> voice */
export function nextCueMode(mode) {
  return CUE_MODES[(CUE_MODES.indexOf(mode) + 1) % CUE_MODES.length];
}

export function isVoiceEnabled() {
  return getCueMode() !== 'off';
}

export function setVoiceEnabled(on) {
  setCueMode(on ? 'voice' : 'off');
}

function getCtx() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!ctx) ctx = new AudioCtx();
  return ctx;
}

/**
 * Call synchronously inside a tap. Cheap enough to run on every pointerdown:
 * the first call primes iOS audio + speech, later calls only resume a context
 * that iOS suspended (e.g. after the app was backgrounded).
 */
export function unlockAudio() {
  try {
    const c = getCtx();
    if (c && c.state !== 'running') c.resume();
  } catch {
    // ignore
  }
  if (primed) return;
  primed = true;
  try {
    if (navigator.audioSession && navigator.audioSession.type !== 'transient') {
      navigator.audioSession.type = 'transient';
    }
  } catch {
    // unsupported
  }
  try {
    const c = getCtx();
    if (c) {
      // A silent buffer fully unlocks output on older iOS
      const src = c.createBufferSource();
      src.buffer = c.createBuffer(1, 1, 22050);
      src.connect(c.destination);
      src.start(0);
    }
  } catch {
    // ignore
  }
  try {
    if (window.speechSynthesis && !window.speechSynthesis.speaking) {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
  } catch {
    // ignore
  }
}

function beep(freq = 880, durationSec = 0.12, volume = 0.25, delaySec = 0) {
  const c = getCtx();
  if (!c) return;
  if (c.state !== 'running') c.resume?.();
  const t = c.currentTime + delaySec;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + durationSec);
  osc.connect(gain).connect(c.destination);
  osc.start(t);
  osc.stop(t + durationSec + 0.02);
}

/**
 * Which tone stands in for a spoken line in music mode. Pure for tests.
 * Countdown numbers are short ticks (the last one higher), "Başla" a long high
 * tone, warnings a double tick, "what's next" lines a rising two-note chime.
 */
export function toneFor(text) {
  const t = String(text).trim().toLowerCase();
  if (/^[1-5]$/.test(t)) return t === '1' ? 'tick-high' : 'tick';
  if (t.startsWith('başla')) return 'go';
  if (t.startsWith('hazırlan') || t.startsWith('on saniye')) return 'double';
  if (t.startsWith('dinlen')) return 'down';
  if (t.startsWith('go') || t.startsWith('start')) return 'go';
  if (t.startsWith('get ready') || t.startsWith('ten seconds')) return 'double';
  if (t.startsWith('rest')) return 'down';
  return 'up';
}

const TONES = {
  tick: [[1046, 0.09, 0.45, 0]],
  'tick-high': [[1568, 0.12, 0.5, 0]],
  go: [[1568, 0.45, 0.55, 0]],
  double: [
    [1175, 0.08, 0.45, 0],
    [1175, 0.08, 0.45, 0.16],
  ],
  down: [
    [1175, 0.14, 0.45, 0],
    [784, 0.22, 0.45, 0.16],
  ],
  up: [
    [784, 0.14, 0.45, 0],
    [1175, 0.22, 0.5, 0.16],
  ],
};

function playTone(name) {
  for (const [f, d, v, delay] of TONES[name] || TONES.up) beep(f, d, v, delay);
}

/** Speak a short Turkish word/number (or its tone in music mode). */
export function say(text, { fallbackFreq = 880 } = {}) {
  const mode = getCueMode();
  if (mode === 'off') return;
  if (mode === 'music') {
    playTone(toneFor(text));
    return;
  }
  const synth = window.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
    beep(fallbackFreq);
    return;
  }
  try {
    synth.cancel(); // never let a late number pile up behind the next one
    const u = new SpeechSynthesisUtterance(String(text));
    u.lang = voiceLang === 'en' ? 'en-US' : 'tr-TR';
    if (voiceFor[voiceLang]) u.voice = voiceFor[voiceLang];
    u.rate = 1.15;
    u.volume = 1;
    synth.speak(u);
  } catch {
    beep(fallbackFreq);
  }
}

/** Bell/gong: inharmonic partials with long exponential decays plus a soft mallet strike. */
export function playGong() {
  if (navigator.vibrate) navigator.vibrate([300, 120, 300]);
  if (!isVoiceEnabled()) return;
  const c = getCtx();
  if (!c) return;
  if (c.state !== 'running') c.resume();
  const t = c.currentTime + 0.02;
  const base = 294; // D4: low enough to sound like a gong, high enough to cut through music
  const partials = [
    { ratio: 1, gain: 0.32, decay: 4.2 },
    { ratio: 2.32, gain: 0.18, decay: 2.8 },
    { ratio: 4.25, gain: 0.1, decay: 1.8 },
    { ratio: 6.63, gain: 0.06, decay: 1.1 },
    { ratio: 9.38, gain: 0.03, decay: 0.7 },
  ];
  const master = c.createGain();
  master.gain.value = 0.9;
  master.connect(c.destination);

  for (const p of partials) {
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base * p.ratio, t);
    // slight pitch sag like a struck metal plate
    osc.frequency.exponentialRampToValueAtTime(base * p.ratio * 0.995, t + p.decay);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(p.gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + p.decay);
    osc.connect(g).connect(master);
    osc.start(t);
    osc.stop(t + p.decay + 0.05);
  }

  // mallet strike: short filtered noise burst
  const len = Math.floor(c.sampleRate * 0.05);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const noise = c.createBufferSource();
  noise.buffer = buf;
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 1800;
  const ng = c.createGain();
  ng.gain.value = 0.25;
  noise.connect(lp).connect(ng).connect(master);
  noise.start(t);
}

/**
 * Decide which cue belongs to a whole-second boundary. Pure so it can be unit-tested.
 * phase: 'prep' (before the exercise starts) | 'go' (counting down an exercise) | 'rest' (between sets)
 * Returns null, { say: '3' }, { say: 'Başla' } or { gong: true }.
 */
export function cueForSecond(phase, secLeft, { prepTotalSec = 0, prepSay } = {}) {
  if (phase === 'prep') {
    if (secLeft === prepTotalSec && prepTotalSec > 3) return { say: prepSay || phrase('getReady') };
    if (secLeft >= 1 && secLeft <= 3) return { say: String(secLeft) };
    return null;
  }
  if (phase === 'start') return { say: phrase('start') };
  // rest: a heads-up at 10 s so there is time to pick the weight back up
  if (phase === 'rest' && secLeft === 10) return { say: phrase('tenSeconds') };
  if (secLeft >= 1 && secLeft <= 5) return { say: String(secLeft) };
  if (secLeft === 0) return { gong: true };
  return null;
}

/** Fire a cue at most once per (phase, second). Keep the returned tracker in a ref. */
export function createCueTracker() {
  let last = null;
  return function fire(phase, secLeft, opts) {
    const key = `${phase}:${secLeft}`;
    if (key === last) return;
    last = key;
    const cue = cueForSecond(phase, secLeft, opts);
    if (!cue) return;
    if (cue.gong) playGong();
    else say(cue.say);
  };
}

/** Spoken line for "what comes next" after a rest or when an exercise starts. Pure for tests. */
export function nextUpPhrase({ exerciseName, setNumber, totalSets, newExercise = false, side = null }) {
  if (newExercise) {
    return phrase('nextExercise', { name: exerciseName, sets: totalSets });
  }
  return setNumber === totalSets ? phrase('lastSet', { side }) : phrase('setN', { n: setNumber, side });
}

/** Spoken line when a rest starts. */
export function restStartPhrase(seconds) {
  if (seconds >= 60 && seconds % 60 === 0) return phrase('restMin', { n: seconds / 60 });
  return phrase('restSec', { n: seconds });
}

/** Short vibration where the platform allows it (Android; iOS ignores it). */
export function buzz(pattern = 40) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    // unsupported
  }
}
