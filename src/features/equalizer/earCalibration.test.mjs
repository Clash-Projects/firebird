import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EarCalibrationSession,
  EQ_MAX_GAIN_DB,
  FIREBIRD_EQ_BANDS,
  REFERENCE_PEAK_AMPLITUDE,
  attenuationToLinearGain,
  describeProbeBand,
  expectedOffsetAt,
  synthesizeEarProfile,
  synthesizeWarbleSamples,
} from './earCalibration.ts';

test('attenuationToLinearGain and synthesizeWarbleSamples strictly enforce -18 dBFS peak and stereo isolation', () => {
  assert.ok(Math.abs(attenuationToLinearGain(0) - REFERENCE_PEAK_AMPLITUDE) < 1e-12);
  assert.ok(attenuationToLinearGain(-20) < attenuationToLinearGain(0));

  const leftOnly = synthesizeWarbleSamples({ freqHz: 1000, attenuationDb: 0, channel: 'left', durationMs: 400 });
  let maxLeft = 0;
  let maxRight = 0;
  for (let i = 0; i < leftOnly.left.length; i++) {
    maxLeft = Math.max(maxLeft, Math.abs(leftOnly.left[i]));
    maxRight = Math.max(maxRight, Math.abs(leftOnly.right[i]));
  }
  assert.ok(maxLeft > 0.05 && maxLeft <= REFERENCE_PEAK_AMPLITUDE + 1e-6);
  assert.equal(maxRight, 0);
  assert.equal(leftOnly.left[0], 0);
  assert.equal(leftOnly.left[leftOnly.left.length - 1], 0);
});

test('EarCalibrationSession advances through both-ears and split L/R steps using 2-down/1-up staircase', () => {
  const both = new EarCalibrationSession('both');
  assert.equal(both.totalSteps, 7);
  assert.equal(both.currentStep.freqHz, 1000);
  assert.equal(both.currentStep.channel, 'both');

  assert.equal(both.recordResponse('hearClearly'), false);
  assert.equal(both.recordResponse('cannotHear'), false);
  assert.equal(both.recordResponse('hearClearly'), true);
  assert.equal(both.stepIndex, 1);

  while (!both.isCompleted) {
    assert.equal(both.recordResponse('barelyHear'), true);
  }
  assert.equal(both.isCompleted, true);
  assert.equal(both.progress, 1);

  const lr = new EarCalibrationSession('lr');
  assert.equal(lr.totalSteps, 10);
  assert.equal(lr.steps[0].channel, 'left');
  assert.equal(lr.steps[5].channel, 'right');
});

test('synthesizeEarProfile maps measured deviations onto 15 Firebird EQ bands within +/-8 dB', () => {
  const normal = synthesizeEarProfile({
    mode: 'both',
    leftThresholdsDb: {
      63: -6,
      250: -16,
      500: -18.5,
      1000: -20,
      2000: -21.5,
      4000: -22,
      8000: -16,
    },
    rightThresholdsDb: {},
    strength: 'balanced',
  });
  assert.equal(normal.balancedGainsDb.length, FIREBIRD_EQ_BANDS.length);
  for (const g of normal.balancedGainsDb) {
    assert.ok(Math.abs(g) <= 0.2, `expected flat near 0 dB, got ${g}`);
  }
  assert.equal(normal.leftRightDeltaDb, null);

  const trebleDip = synthesizeEarProfile({
    mode: 'lr',
    leftThresholdsDb: { 63: -6, 250: -16, 1000: -20, 4000: -4, 8000: -2 },
    rightThresholdsDb: { 63: -6, 250: -16, 1000: -20, 4000: -12, 8000: -6 },
    strength: 'full',
  });
  assert.equal(trebleDip.balancedGainsDb.length, 15);
  assert.ok(trebleDip.balancedGainsDb[11] > trebleDip.balancedGainsDb[8]);
  for (const g of trebleDip.balancedGainsDb) {
    assert.ok(g >= -EQ_MAX_GAIN_DB && g <= EQ_MAX_GAIN_DB);
  }
  assert.ok(trebleDip.leftRightDeltaDb !== null && trebleDip.leftRightDeltaDb > 0);
  assert.match(trebleDip.summary, /Treble|treble/);
  assert.equal(expectedOffsetAt(1000), 0);
  assert.equal(describeProbeBand(4000), 'Upper Clarity (4k Hz)');
});
