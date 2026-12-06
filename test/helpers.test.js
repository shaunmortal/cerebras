import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampNumber, cleanField, fitWithin, modifierMask, normalizeUrl, parseChord } from '../src/helpers.js';

test('parseChord maps named keys to CDP fields', () => {
  assert.deepEqual(parseChord('Enter', false), { key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0, text: '\r' });
  assert.equal(parseChord('Backspace', false).keyCode, 8);
  assert.equal(parseChord('f5', false).key, 'F5');
});

test('parseChord suppresses text for shortcuts and adds macOS edit commands', () => {
  const mac = parseChord('ctrl+a', true);
  assert.equal(mac.modifiers, 2);
  assert.equal(mac.text, undefined);
  assert.deepEqual(mac.commands, ['selectAll']);
  assert.equal(parseChord('ctrl+a', false).commands, undefined);
  assert.deepEqual(parseChord('cmd+v', true).commands, ['paste']);
});

test('parseChord uppercases shifted letters and handles the plus key', () => {
  assert.deepEqual(parseChord('shift+a', false), { key: 'A', code: 'KeyA', keyCode: 65, modifiers: 8, text: 'A' });
  assert.equal(parseChord('ctrl++', false).key, '+');
});

test('parseChord rejects unknown keys and modifiers', () => {
  assert.throws(() => parseChord('bogus', false), /Unknown key/);
  assert.throws(() => parseChord('hyper+a', false), /Unknown modifier/);
});

test('modifierMask combines chord modifiers', () => {
  assert.equal(modifierMask('ctrl+shift'), 10);
  assert.equal(modifierMask(undefined), 0);
});

test('normalizeUrl adds https and refuses non-web schemes', () => {
  assert.equal(normalizeUrl('example.com/docs'), 'https://example.com/docs');
  assert.equal(normalizeUrl('http://localhost:3000/x'), 'http://localhost:3000/x');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'chrome://settings', '']) {
    assert.throws(() => normalizeUrl(bad), bad);
  }
});

test('fitWithin only scales down, keeping aspect ratio', () => {
  assert.deepEqual(fitWithin(1280, 800, 1568), { width: 1280, height: 800, scale: 1 });
  const big = fitWithin(3136, 1600, 1568);
  assert.equal(big.width, 1568);
  assert.equal(big.height, 800);
  assert.equal(big.scale, 0.5);
});

test('clampNumber clamps and validates', () => {
  assert.equal(clampNumber(50, 0, 30, 'd'), 30);
  assert.equal(clampNumber('2.5', 0, 30, 'd'), 2.5);
  assert.throws(() => clampNumber('x', 0, 30, 'd'), /d must be a number/);
});

test('cleanField strips control and separator characters and caps length', () => {
  assert.equal(cleanField('a\nb\u2028c'), 'a b c');
  assert.equal(cleanField('x'.repeat(5000)).length, 4096);
  assert.equal(cleanField(undefined), '');
});
