import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCoachImages, MAX_COACH_IMAGES } from '../server/coachAgent.js';

const img = (n) => `data:image/jpeg;base64,${Buffer.from(`photo-${n}`).toString('base64')}`;

test('accepts several photos and keeps legacy single-photo requests working', () => {
  assert.equal(parseCoachImages([img(1), img(2), img(3)]).length, 3);
  assert.equal(parseCoachImages(undefined, img(1)).length, 1);
  assert.equal(parseCoachImages(undefined, undefined).length, 0);
});

test('rejects more than the cap and ignores non-image payloads', () => {
  const tooMany = Array.from({ length: MAX_COACH_IMAGES + 1 }, (_, i) => img(i));
  assert.throws(() => parseCoachImages(tooMany), /en fazla/);
  assert.equal(parseCoachImages(['data:text/html;base64,PGgxPg==', 'not-a-data-url', img(1)]).length, 1);
});
