import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveClipFraming } from '../../server/pipeline/stages/render-clip.js';

test('A saved manual crop focus overrides automatic job framing for that clip', () => {
  const plan = resolveClipFraming({ reframe_mode: 'blur_fit' }, { framing_x: 0.82 }, null);
  assert.equal(plan.reframeMode, 'dynamic_crop');
  assert.equal(plan.cropPlan.medianX, 0.82);
  assert.deepEqual(plan.cropPlan.keyframes, [{ t: 0, x: 0.82 }]);
});

test('Automatic crop retains the job framing plan when no manual focus is saved', () => {
  const autoPlan = { keyframes: [{ t: 0, x: 0.4 }], medianX: 0.4 };
  const plan = resolveClipFraming({ reframe_mode: 'split_screen' }, { framing_x: null }, autoPlan);
  assert.equal(plan.reframeMode, 'split_screen');
  assert.equal(plan.cropPlan, autoPlan);
});
