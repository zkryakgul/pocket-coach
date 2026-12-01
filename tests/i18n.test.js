import test from 'node:test';
import assert from 'node:assert/strict';
import tr from '../src/i18n/tr.js';
import en from '../src/i18n/en.js';
import { initialLang, translate, makeLangValue } from '../src/i18n/core.js';

test('Turkish and English dictionaries have exactly the same keys', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(tr).sort());
  for (const k of Object.keys(tr)) {
    assert.equal(typeof en[k], typeof tr[k], `type mismatch for ${k}`);
  }
});

test('initialLang prefers the cached choice, then a Turkish browser, then English', () => {
  assert.equal(initialLang({ cached: 'tr', navigatorLang: 'en-US' }), 'tr');
  assert.equal(initialLang({ cached: 'en', navigatorLang: 'tr-TR' }), 'en');
  assert.equal(initialLang({ cached: null, navigatorLang: 'tr-TR' }), 'tr');
  assert.equal(initialLang({ cached: 'xx', navigatorLang: 'de-DE' }), 'en');
  assert.equal(initialLang({}), 'en');
});

test('translate interpolates function entries and falls back to the key', () => {
  const dict = { hi: 'Merhaba', sets: ({ n }) => `${n} set` };
  assert.equal(translate(dict, 'hi'), 'Merhaba');
  assert.equal(translate(dict, 'sets', { n: 3 }), '3 set');
  assert.equal(translate(dict, 'missing.key'), 'missing.key');
});

test('number and date formatting follow the language', () => {
  const trv = makeLangValue('tr');
  const env = makeLangValue('en');
  assert.equal(trv.fmtNum(12500.5), (12500.5).toLocaleString('tr-TR'));
  assert.equal(env.fmtNum(12500.5), '12,500.5');
  const d = new Date('2026-12-01T12:00:00Z');
  assert.equal(env.fmtDate(d, { weekday: 'short', timeZone: 'UTC' }), 'Tue');
  assert.equal(trv.fmtDate(d, { weekday: 'short', timeZone: 'UTC' }), 'Sal');
  assert.equal(trv.t('lang.switchTo'), tr['lang.switchTo']);
});

test('initialLang uses the language the server wrote into the page when the device has no choice yet', () => {
  assert.equal(initialLang({ cached: null, pageLang: 'tr', navigatorLang: 'en-US' }), 'tr');
  assert.equal(initialLang({ cached: 'en', pageLang: 'tr', navigatorLang: 'tr-TR' }), 'en');
  assert.equal(initialLang({ cached: null, pageLang: '', navigatorLang: 'tr-TR' }), 'tr');
});

test('the active-language accessors follow setActiveLang', async () => {
  const core = await import('../src/i18n/core.js');
  core.setActiveLang('tr');
  assert.equal(core.getLang(), 'tr');
  assert.equal(core.t('app.loading'), tr['app.loading']);
  core.setActiveLang('en');
  assert.equal(core.t('app.loading'), en['app.loading']);
});
