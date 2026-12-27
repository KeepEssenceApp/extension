// CONTROL A of extension#88 (red on purpose; the next commit takes this file out again): one case that fails,
// so that one part of the browser cases is red. What is looked at is the job `browser` of the workflow: it has
// to be red, not skipped. No browser is started here.
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('control A of extension#88: this case fails on purpose', () => {
  assert.fail('control A: one case that is red in one part, on purpose');
});
