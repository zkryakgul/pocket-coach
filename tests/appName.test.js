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

test('the served page carries the server language for the first paint', async () => {
  const { injectLang } = await import('../server/app.js');
  const html = '<!doctype html><html lang="tr"><head></head></html>';
  assert.ok(injectLang(html, 'en').includes('<html lang="en" data-lang="en">'));
  assert.ok(injectLang(html, 'tr').includes('<html lang="tr" data-lang="tr">'));
});
