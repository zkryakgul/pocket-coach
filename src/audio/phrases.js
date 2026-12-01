// Spoken cue text per language. The Turkish lines are the original wording.
const TR_NUM = ['sıfır', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz', 'on'];

/** "Set üç" style word; numbers above ten stay digits (TTS reads them fine). */
const trNum = (n) => TR_NUM[n] || String(n);
const trSide = (side) => (side === 'left' ? ', sol taraf' : side === 'right' ? ', sağ taraf' : '');
const enSide = (side) => (side === 'left' ? ', left side' : side === 'right' ? ', right side' : '');
const plural = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;

export const PHRASES = {
  tr: {
    getReady: 'Hazırlan',
    start: 'Başla',
    tenSeconds: 'On saniye',
    workoutDone: 'Antrenman tamam. Eline sağlık.',
    voiceMode: 'Sesli komut',
    musicMode: 'Müzik modu',
    upNext: ({ name }) => `Sıradaki: ${name}.`,
    switchSide: ({ side }) => `Taraf değiştir. ${side} taraf.`,
    setGetInPosition: ({ n }) => `Set ${n}. Pozisyon al.`,
    nextExercise: ({ name, sets }) => `Sıradaki hareket: ${name}. ${trNum(sets)} set.`,
    setN: ({ n, side }) => `Set ${trNum(n)}${trSide(side)}.`,
    lastSet: ({ side }) => `Son set${trSide(side)}.`,
    restSec: ({ n }) => `Dinlen. ${n} saniye.`,
    restMin: ({ n }) => `Dinlen. ${trNum(n)} dakika.`,
  },
  en: {
    getReady: 'Get ready',
    start: 'Go',
    tenSeconds: 'Ten seconds',
    workoutDone: 'Workout done. Great work.',
    voiceMode: 'Voice cues',
    musicMode: 'Music mode',
    upNext: ({ name }) => `Up next: ${name}.`,
    switchSide: ({ side }) => `Switch sides. ${side} side.`,
    setGetInPosition: ({ n }) => `Set ${n}. Get in position.`,
    nextExercise: ({ name, sets }) => `Next exercise: ${name}. ${plural(sets, 'set')}.`,
    setN: ({ n, side }) => `Set ${n}${enSide(side)}.`,
    lastSet: ({ side }) => `Last set${enSide(side)}.`,
    restSec: ({ n }) => `Rest. ${n} seconds.`,
    restMin: ({ n }) => `Rest. ${plural(n, 'minute')}.`,
  },
};
