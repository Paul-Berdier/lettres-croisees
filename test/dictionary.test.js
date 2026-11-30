import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDictionary, loadDictionary, normalizeWord } from '../src/dictionary.js';

test('normalisation : majuscules, sans accents ni ligatures', () => {
  assert.equal(normalizeWord('Été'), 'ETE');
  assert.equal(normalizeWord('cœur'), 'COEUR');
  assert.equal(normalizeWord('garçon'), 'GARCON');
  assert.equal(normalizeWord('chef-lieu'), null);
  assert.equal(normalizeWord("aujourd'hui"), null);
  assert.equal(normalizeWord('a'), null);
});

test('ajouts et retraits', () => {
  const dict = buildDictionary(['chat', 'chien', 'km'], { additions: ['qi'], exclusions: ['chien'] });
  assert.equal(dict.has('CHAT'), true);
  assert.equal(dict.has('QI'), true);
  assert.equal(dict.has('CHIEN'), false);
  assert.equal(dict.has('KM'), false);
});

test('le dictionnaire français complet contient les formes conjuguées et les pluriels', () => {
  const dict = loadDictionary();
  assert.ok(dict.size > 300000, `taille ${dict.size}`);
  for (const w of ['MAISON', 'CHEVAUX', 'MANGERONS', 'ETE', 'COEUR', 'QI', 'KA', 'ZYTHUM']) {
    assert.equal(dict.has(w), true, w);
  }
  for (const w of ['XQZT', 'KG', 'CM']) assert.equal(dict.has(w), false, w);
});
