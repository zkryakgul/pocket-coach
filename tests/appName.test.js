import test from 'node:test';
import assert from 'node:assert/strict';
import { renameHtml } from '../server/app.js';

const HTML =
  '<head><meta name="apple-mobile-web-app-title" content="Pocket Coach" /><title>Pocket Coach</title></head>';

test('APP_NAME renames the tab title and the home-screen title', () => {
  const out = renameHtml(HTML, 'Gym & "Me"');
  assert.ok(out.includes('<title>Gym &amp; &quot;Me&quot;</title>'));
  assert.ok(out.includes('content="Gym &amp; &quot;Me&quot;"'));
});

test('without APP_NAME the html is untouched', () => {
  assert.equal(renameHtml(HTML, ''), HTML);
});
