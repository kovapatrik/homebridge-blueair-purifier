import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfig, defaultsDeep } from '../dist/platformUtils.js';

test('fills missing top-level keys from defaults', () => {
  const result = defaultsDeep({ username: 'me' }, { username: '', pollingInterval: 15000 });
  assert.deepEqual(result, { username: 'me', pollingInterval: 15000 });
});

test('mutates and returns the target', () => {
  const target = {};
  assert.equal(defaultsDeep(target, { a: 1 }), target);
  assert.equal(target.a, 1);
});

test('merges nested plain objects and keeps existing nested keys', () => {
  const result = defaultsDeep({ nested: { a: 1 } }, { nested: { a: 0, b: 2 } });
  assert.deepEqual(result, { nested: { a: 1, b: 2 } });
});

test('keeps existing falsy values, including null', () => {
  const result = defaultsDeep({ a: 0, b: false, c: '', d: null }, { a: 1, b: true, c: 'x', d: 'y' });
  assert.deepEqual(result, { a: 0, b: false, c: '', d: null });
});

test('leaves an existing array untouched instead of merging it', () => {
  const devices = [{ id: 'one' }];
  const result = defaultsDeep({ devices }, { devices: [{ id: 'default' }, { id: 'extra' }] });
  assert.equal(result.devices, devices);
  assert.deepEqual(result.devices, [{ id: 'one' }]);
});

test('does not merge into a non-object value', () => {
  const result = defaultsDeep({ nested: 'text' }, { nested: { a: 1 } });
  assert.equal(result.nested, 'text');
});

test('clones defaults so merged configs never share nested values', () => {
  const first = defaultsDeep({}, defaultConfig);
  const second = defaultsDeep({}, defaultConfig);
  first.devices.push({ id: 'x' });
  assert.equal(defaultConfig.devices.length, 0);
  assert.equal(second.devices.length, 0);
  assert.notEqual(first.devices, defaultConfig.devices);
});

test('fills a full default config into an empty one', () => {
  assert.deepEqual(defaultsDeep({}, defaultConfig), defaultConfig);
});
