import test from 'node:test';
import assert from 'node:assert/strict';
import { cueForSecond, nextCueMode, nextUpPhrase, restStartPhrase, toneFor } from '../src/audio/voiceCues.js';

test('prep phase announces get-ready then counts 3-2-1', () => {
  assert.deepEqual(cueForSecond('prep', 5, { prepTotalSec: 5 }), { say: 'Hazırlan' });
  assert.equal(cueForSecond('prep', 4, { prepTotalSec: 5 }), null);
  assert.deepEqual(cueForSecond('prep', 3, { prepTotalSec: 5 }), { say: '3' });
  assert.deepEqual(cueForSecond('prep', 1, { prepTotalSec: 5 }), { say: '1' });
});

test('start cue says the Turkish word for "go"', () => {
  assert.deepEqual(cueForSecond('start', 30), { say: 'Başla' });
});

test('countdown speaks only the last five seconds and gongs at zero', () => {
  assert.equal(cueForSecond('go', 30), null);
  assert.equal(cueForSecond('go', 6), null);
  for (const s of [5, 4, 3, 2, 1]) {
    assert.deepEqual(cueForSecond('go', s), { say: String(s) });
  }
  assert.deepEqual(cueForSecond('go', 0), { gong: true });
});

test('rest countdown adds a ten-second heads-up, plain exercise countdown does not', () => {
  assert.deepEqual(cueForSecond('rest', 10), { say: 'On saniye' });
  assert.equal(cueForSecond('go', 10), null);
  assert.deepEqual(cueForSecond('rest', 3), { say: '3' });
  assert.deepEqual(cueForSecond('rest', 0), { gong: true });
});

test('next-up and rest phrases are short Turkish lines', () => {
  assert.equal(nextUpPhrase({ exerciseName: 'Lat Pulldown', setNumber: 1, totalSets: 3, newExercise: true }), 'Sıradaki hareket: Lat Pulldown. üç set.');
  assert.equal(nextUpPhrase({ exerciseName: 'X', setNumber: 2, totalSets: 3 }), 'Set iki.');
  assert.equal(nextUpPhrase({ exerciseName: 'X', setNumber: 3, totalSets: 3 }), 'Son set.');
  assert.equal(nextUpPhrase({ exerciseName: 'X', setNumber: 2, totalSets: 4, side: 'right' }), 'Set iki, sağ taraf.');
  assert.equal(restStartPhrase(120), 'Dinlen. iki dakika.');
  assert.equal(restStartPhrase(75), 'Dinlen. 75 saniye.');
});

test('music mode maps spoken lines to distinct tones', () => {
  assert.equal(toneFor('3'), 'tick');
  assert.equal(toneFor('1'), 'tick-high');
  assert.equal(toneFor('Başla'), 'go');
  assert.equal(toneFor('On saniye'), 'double');
  assert.equal(toneFor('Dinlen. 90 saniye.'), 'down');
  assert.equal(toneFor('Sıradaki hareket: Lat Pulldown. üç set.'), 'up');
});

test('cue mode cycles voice -> music -> off -> voice', () => {
  assert.equal(nextCueMode('voice'), 'music');
  assert.equal(nextCueMode('music'), 'off');
  assert.equal(nextCueMode('off'), 'voice');
});

test('prep lead-in can announce a custom line (side switch)', () => {
  assert.deepEqual(cueForSecond('prep', 10, { prepTotalSec: 10, prepSay: 'Taraf değiştir. Sağ taraf.' }), {
    say: 'Taraf değiştir. Sağ taraf.',
  });
  assert.deepEqual(cueForSecond('prep', 3, { prepTotalSec: 10 }), { say: '3' });
});

test('English cues', async (tt) => {
  const { setVoiceLang, getVoiceLang, phrase } = await import('../src/audio/voiceCues.js');
  tt.after(() => setVoiceLang('tr'));
  setVoiceLang('en');
  assert.equal(getVoiceLang(), 'en');
  assert.deepEqual(cueForSecond('start', 0), { say: 'Go' });
  assert.deepEqual(cueForSecond('prep', 10, { prepTotalSec: 10 }), { say: 'Get ready' });
  assert.deepEqual(cueForSecond('rest', 10), { say: 'Ten seconds' });
  assert.equal(nextUpPhrase({ setNumber: 3, totalSets: 3 }), 'Last set.');
  assert.equal(nextUpPhrase({ setNumber: 2, totalSets: 3, side: 'left' }), 'Set 2, left side.');
  assert.equal(nextUpPhrase({ exerciseName: 'Side Plank', setNumber: 1, totalSets: 2, newExercise: true }), 'Next exercise: Side Plank. 2 sets.');
  assert.equal(restStartPhrase(90), 'Rest. 90 seconds.');
  assert.equal(restStartPhrase(120), 'Rest. 2 minutes.');
  assert.equal(phrase('workoutDone'), 'Workout done. Great work.');
  assert.equal(toneFor('Get ready'), 'double');
  assert.equal(toneFor('Go'), 'go');
  assert.equal(toneFor('Rest. 90 seconds.'), 'down');
  assert.equal(toneFor('Ten seconds'), 'double');
});

test('Turkish stays the default voice language', async () => {
  const { getVoiceLang, phrase } = await import('../src/audio/voiceCues.js');
  assert.equal(getVoiceLang(), 'tr');
  assert.equal(phrase('workoutDone'), 'Antrenman tamam. Eline sağlık.');
  assert.equal(phrase('switchSide', { side: 'Sağ' }), 'Taraf değiştir. Sağ taraf.');
});
