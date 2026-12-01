export const FIREBIRD_EQ_BANDS = [
  25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000,
] as const;

export const EQ_MAX_GAIN_DB = 8;

/** -18 dBFS linear amplitude ceiling (~0.12589 of full scale). */
export const REFERENCE_PEAK_AMPLITUDE = 0.12589254117941673;
export const MIN_ATTENUATION_DB = -42.0;
export const MAX_ATTENUATION_DB = 0.0;
export const DEFAULT_COMFORT_ATTENUATION_DB = -16.0;

export type EarTestMode = 'both' | 'lr';
export type EarChannel = 'both' | 'left' | 'right';
export type CalibrationStrength = 'subtle' | 'balanced' | 'full';
export type ListenerResponse = 'hearClearly' | 'barelyHear' | 'cannotHear';

export interface EarProbeStep {
  channel: EarChannel;
  freqHz: number;
}

export interface EarCalibrationResult {
  mode: EarTestMode;
  strength: CalibrationStrength;
  leftThresholdsDb: Record<number, number>;
  rightThresholdsDb: Record<number, number>;
  balancedGainsDb: number[];
  leftRightDeltaDb: number | null;
  summary: string;
}

export interface SavedEarProfile {
  id: string;
  name: string;
  createdAtMs: number;
  mode: EarTestMode;
  strength: CalibrationStrength;
  gainsDb: number[];
  leftThresholdsDb: Record<number, number>;
  rightThresholdsDb: Record<number, number>;
  summary: string;
}

export const CALIBRATION_STRENGTH_FACTOR: Record<CalibrationStrength, number> = {
  subtle: 0.55,
  balanced: 0.80,
  full: 1.00,
};

/**
 * ISO-226 moderate-level (~60 phon) relative threshold offsets vs 1 kHz.
 * Subtracting these keeps healthy ears near a flat curve rather than
 * over-boosting sub-bass where human ears naturally require more SPL.
 */
export const NORMAL_SENSITIVITY_OFFSET_DB: Readonly<Record<number, number>> = {
  63: 14.0,
  125: 8.0,
  250: 4.0,
  500: 1.5,
  1000: 0.0,
  2000: -1.5,
  4000: -2.0,
  8000: 4.0,
};

export const BOTH_EARS_FREQUENCIES: readonly number[] = [1000, 500, 250, 63, 2000, 4000, 8000];
export const SPLIT_EAR_FREQUENCIES: readonly number[] = [1000, 250, 63, 4000, 8000];

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function round1(value: number): number {
  const r = Math.round(value * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

export function formatFreqLabel(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : String(hz);
}

export function describeProbeBand(freqHz: number): string {
  if (freqHz <= 80) return `Sub-Bass (${freqHz} Hz)`;
  if (freqHz <= 160) return `Warm Bass (${freqHz} Hz)`;
  if (freqHz <= 350) return `Low-Mid Body (${freqHz} Hz)`;
  if (freqHz <= 750) return `Midrange (${freqHz} Hz)`;
  if (freqHz <= 1400) return `Reference Mid (${freqHz} Hz)`;
  if (freqHz <= 2800) return `Vocal Presence (${formatFreqLabel(freqHz)} Hz)`;
  if (freqHz <= 5500) return `Upper Clarity (${formatFreqLabel(freqHz)} Hz)`;
  return `Treble Air (${formatFreqLabel(freqHz)} Hz)`;
}

export function describeChannel(channel: EarChannel): string {
  if (channel === 'left') return 'Left Ear';
  if (channel === 'right') return 'Right Ear';
  return 'Both Ears';
}

export function attenuationToLinearGain(attenuationDb: number): number {
  const safeAtten = clamp(attenuationDb, MIN_ATTENUATION_DB, MAX_ATTENUATION_DB);
  return REFERENCE_PEAK_AMPLITUDE * Math.pow(10, safeAtten / 20);
}

export function pulseEnvelope(frame: number, start: number, end: number, rampFrames: number): number {
  if (frame <= start || frame >= end) return 0;
  const len = end - start;
  const effRamp = Math.min(rampFrames, Math.floor(len / 3));
  if (effRamp <= 0) return 1;
  const fromStart = frame - start;
  if (fromStart < effRamp) {
    return 0.5 * (1 - Math.cos((Math.PI * fromStart) / effRamp));
  }
  const toEnd = end - frame;
  if (toEnd < effRamp) {
    return 0.5 * (1 - Math.cos((Math.PI * toEnd) / effRamp));
  }
  return 1;
}

/**
 * Generates stereo normalized float32 sample arrays (+/-2% FM warble at 4.5 Hz,
 * dual raised-cosine bursts, peak amplitude strictly capped at -18 dBFS).
 */
export function synthesizeWarbleSamples(options: {
  freqHz: number;
  attenuationDb: number;
  channel?: EarChannel;
  sampleRateHz?: number;
  durationMs?: number;
}): { left: Float32Array; right: Float32Array; sampleRateHz: number } {
  const safeFreq = clamp(options.freqHz, 20, 20000);
  const linearGain = attenuationToLinearGain(options.attenuationDb);
  const channel = options.channel ?? 'both';
  const safeRate = clamp(Math.round(options.sampleRateHz ?? 48000), 8000, 96000);
  const safeDurMs = clamp(Math.round(options.durationMs ?? 1800), 200, 5000);

  const totalFrames = Math.floor((safeRate * safeDurMs) / 1000);
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  const playLeft = channel === 'both' || channel === 'left';
  const playRight = channel === 'both' || channel === 'right';

  const pulse1Start = Math.round(totalFrames * 0.05);
  const pulse1End = Math.round(totalFrames * 0.42);
  const pulse2Start = Math.round(totalFrames * 0.52);
  const pulse2End = Math.round(totalFrames * 0.89);
  const rampFrames = Math.max(1, Math.round(safeRate * 0.030));

  let phase = 0;
  const warbleRateHz = 4.5;
  const warbleDepth = 0.02;

  for (let i = 0; i < totalFrames; i++) {
    const t = i / safeRate;
    const env1 = pulseEnvelope(i, pulse1Start, pulse1End, rampFrames);
    const env2 = pulseEnvelope(i, pulse2Start, pulse2End, rampFrames);
    const env = Math.max(env1, env2);

    const instFreq = safeFreq * (1 + warbleDepth * Math.sin(2 * Math.PI * warbleRateHz * t));
    phase += (2 * Math.PI * instFreq) / safeRate;
    if (phase > 2 * Math.PI) {
      phase -= 2 * Math.PI * Math.floor(phase / (2 * Math.PI));
    }

    const sample = Math.sin(phase) * env * linearGain;
    left[i] = playLeft ? sample : 0;
    right[i] = playRight ? sample : 0;
  }

  return { left, right, sampleRateHz: safeRate };
}

export function interpolateLogFreq(freqHz: number, anchors: Readonly<Record<number, number>>): number {
  const keys = Object.keys(anchors)
    .map(Number)
    .filter((k) => Number.isFinite(k) && Number.isFinite(anchors[k]))
    .sort((a, b) => a - b);

  if (keys.length === 0) return 0;
  if (freqHz <= keys[0]) return anchors[keys[0]];
  if (freqHz >= keys[keys.length - 1]) return anchors[keys[keys.length - 1]];

  for (let i = 0; i < keys.length - 1; i++) {
    const f0 = keys[i];
    const f1 = keys[i + 1];
    if (freqHz >= f0 && freqHz <= f1) {
      const log0 = Math.log2(f0);
      const log1 = Math.log2(f1);
      const frac = log1 === log0 ? 0 : (Math.log2(freqHz) - log0) / (log1 - log0);
      return anchors[f0] * (1 - frac) + anchors[f1] * frac;
    }
  }
  return 0;
}

export function expectedOffsetAt(freqHz: number): number {
  return interpolateLogFreq(freqHz, NORMAL_SENSITIVITY_OFFSET_DB);
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function summarizeCalibration(
  gainsDb: readonly number[],
  mode: EarTestMode,
  lrDeltaDb: number | null,
): string {
  const bassMean = mean(gainsDb.slice(0, 5));
  const midMean = mean(gainsDb.slice(5, 10));
  const trebleMean = mean(gainsDb.slice(10));

  const parts: string[] = [];
  if (Math.abs(trebleMean) >= 1.5) {
    parts.push(
      trebleMean > 0
        ? `Air/Treble ${trebleMean >= 3.5 ? 'lift' : 'boost'} (+${round1(trebleMean)} dB)`
        : `Softened treble (${round1(trebleMean)} dB)`,
    );
  }
  if (Math.abs(bassMean) >= 1.5) {
    parts.push(
      bassMean > 0
        ? `Sub-bass support (+${round1(bassMean)} dB)`
        : `Reduced bass boom (${round1(bassMean)} dB)`,
    );
  }
  if (parts.length === 0 && Math.abs(midMean) < 1.2) {
    parts.push('Balanced near-flat response');
  } else if (parts.length === 0) {
    parts.push(
      midMean > 0
        ? `Midrange clarity (+${round1(midMean)} dB)`
        : `Relaxed midrange (${round1(midMean)} dB)`,
    );
  }

  if (mode === 'lr' && lrDeltaDb !== null && Math.abs(lrDeltaDb) >= 1.5) {
    const weakerEar = lrDeltaDb > 0 ? 'left' : 'right';
    parts.push(`${Math.abs(round1(lrDeltaDb))} dB quieter sensitivity in ${weakerEar} ear`);
  }

  return parts.join(' · ');
}

export function synthesizeEarProfile(options: {
  mode: EarTestMode;
  leftThresholdsDb: Readonly<Record<number, number>>;
  rightThresholdsDb: Readonly<Record<number, number>>;
  strength?: CalibrationStrength;
  bandFreqsHz?: readonly number[];
}): EarCalibrationResult {
  const strength = options.strength ?? 'balanced';
  const bandFreqs = options.bandFreqsHz ?? FIREBIRD_EQ_BANDS;

  const hasLeft = Object.keys(options.leftThresholdsDb).length > 0;
  const hasRight = Object.keys(options.rightThresholdsDb).length > 0;
  const effectiveLeft = hasLeft ? options.leftThresholdsDb : options.rightThresholdsDb;
  const effectiveRight = hasRight ? options.rightThresholdsDb : options.leftThresholdsDb;

  const allFreqs = Array.from(
    new Set([...Object.keys(effectiveLeft).map(Number), ...Object.keys(effectiveRight).map(Number)]),
  )
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const leftRef = effectiveLeft[1000] ?? mean(Object.values(effectiveLeft));
  const rightRef = effectiveRight[1000] ?? mean(Object.values(effectiveRight));

  const combinedOffsets: Record<number, number> = {};
  const earDeltas: number[] = [];

  for (const freq of allFreqs) {
    const expected = expectedOffsetAt(freq);
    const lVal = effectiveLeft[freq];
    const rVal = effectiveRight[freq];

    const lDev = typeof lVal === 'number' ? lVal - leftRef - expected : null;
    const rDev = typeof rVal === 'number' ? rVal - rightRef - expected : null;

    if (lDev !== null && rDev !== null) {
      const hi = Math.max(lDev, rDev);
      const lo = Math.min(lDev, rDev);
      combinedOffsets[freq] = 0.65 * hi + 0.35 * lo;
      earDeltas.push(lVal - rVal);
    } else {
      combinedOffsets[freq] = lDev ?? rDev ?? 0;
    }
  }

  const halfGainCompression = 0.58;
  const scale = halfGainCompression * CALIBRATION_STRENGTH_FACTOR[strength];

  const rawBands = bandFreqs.map((hz) => {
    let interp = interpolateLogFreq(hz, combinedOffsets);
    if (hz < 63) interp *= 0.70;
    else if (hz > 8000) interp *= 0.75;
    return interp * scale;
  });

  const avg = mean(rawBands);
  const balancedGainsDb = rawBands.map((v) => round1(clamp(v - avg, -EQ_MAX_GAIN_DB, EQ_MAX_GAIN_DB)));

  const leftRightDeltaDb =
    options.mode === 'lr' && earDeltas.length > 0 ? round1(mean(earDeltas)) : null;

  return {
    mode: options.mode,
    strength,
    leftThresholdsDb: { ...effectiveLeft },
    rightThresholdsDb: { ...effectiveRight },
    balancedGainsDb,
    leftRightDeltaDb,
    summary: summarizeCalibration(balancedGainsDb, options.mode, leftRightDeltaDb),
  };
}

export function buildCalibrationSteps(mode: EarTestMode): EarProbeStep[] {
  if (mode === 'both') {
    return BOTH_EARS_FREQUENCIES.map((freqHz) => ({ channel: 'both', freqHz }));
  }
  return [
    ...SPLIT_EAR_FREQUENCIES.map((freqHz): EarProbeStep => ({ channel: 'left', freqHz })),
    ...SPLIT_EAR_FREQUENCIES.map((freqHz): EarProbeStep => ({ channel: 'right', freqHz })),
  ];
}

export class EarCalibrationSession {
  readonly mode: EarTestMode;
  readonly steps: readonly EarProbeStep[];

  stepIndex = 0;
  currentAttenuationDb = DEFAULT_COMFORT_ATTENUATION_DB;
  stepSizeDb = 6.0;
  responsesInStep = 0;

  private lastDirection: -1 | 0 | 1 = 0;
  private reversals = 0;
  private readonly leftThresholds: Record<number, number> = {};
  private readonly rightThresholds: Record<number, number> = {};

  constructor(mode: EarTestMode) {
    this.mode = mode;
    this.steps = buildCalibrationSteps(mode);
  }

  get isCompleted(): boolean {
    return this.stepIndex >= this.steps.length;
  }

  get totalSteps(): number {
    return this.steps.length;
  }

  get progress(): number {
    return this.steps.length === 0 ? 1 : clamp(this.stepIndex / this.steps.length, 0, 1);
  }

  get currentStep(): EarProbeStep {
    return this.steps[Math.min(this.stepIndex, this.steps.length - 1)];
  }

  get leftThresholdsDb(): Record<number, number> {
    return { ...this.leftThresholds };
  }

  get rightThresholdsDb(): Record<number, number> {
    return { ...this.rightThresholds };
  }

  recordResponse(response: ListenerResponse): boolean {
    if (this.isCompleted) return false;
    this.responsesInStep++;

    if (response === 'barelyHear') {
      this.lockCurrentAndAdvance();
      return true;
    }

    if (response === 'hearClearly') {
      if (this.currentAttenuationDb <= MIN_ATTENUATION_DB + 0.5) {
        this.lockCurrentAndAdvance();
        return true;
      }
      if (this.lastDirection === 1) {
        this.reversals++;
        this.stepSizeDb = Math.max(2.0, this.stepSizeDb / 2.0);
      }
      this.lastDirection = -1;
      this.currentAttenuationDb = clamp(
        this.currentAttenuationDb - this.stepSizeDb,
        MIN_ATTENUATION_DB,
        MAX_ATTENUATION_DB,
      );
      if (this.reversals >= 2 && this.stepSizeDb <= 2.0) {
        this.lockCurrentAndAdvance();
        return true;
      }
      return false;
    }

    if (this.currentAttenuationDb >= MAX_ATTENUATION_DB - 0.5) {
      this.lockCurrentAndAdvance();
      return true;
    }
    if (this.lastDirection === -1) {
      this.reversals++;
      this.stepSizeDb = Math.max(2.0, this.stepSizeDb / 2.0);
    }
    this.lastDirection = 1;
    this.currentAttenuationDb = clamp(
      this.currentAttenuationDb + this.stepSizeDb,
      MIN_ATTENUATION_DB,
      MAX_ATTENUATION_DB,
    );
    if (this.reversals >= 2 && this.stepSizeDb <= 2.0) {
      this.lockCurrentAndAdvance();
      return true;
    }
    return false;
  }

  private lockCurrentAndAdvance() {
    const step = this.currentStep;
    if (step.channel === 'left' || step.channel === 'both') {
      this.leftThresholds[step.freqHz] = this.currentAttenuationDb;
    }
    if (step.channel === 'right' || step.channel === 'both') {
      this.rightThresholds[step.freqHz] = this.currentAttenuationDb;
    }

    this.stepIndex++;
    this.stepSizeDb = 6.0;
    this.lastDirection = 0;
    this.reversals = 0;
    this.responsesInStep = 0;
    if (this.isCompleted) return;

    const offset = expectedOffsetAt(this.currentStep.freqHz);
    this.currentAttenuationDb = clamp(
      -18.0 + offset * 0.5,
      MIN_ATTENUATION_DB + 4.0,
      MAX_ATTENUATION_DB - 4.0,
    );
  }

  buildResult(strength: CalibrationStrength = 'balanced'): EarCalibrationResult {
    return synthesizeEarProfile({
      mode: this.mode,
      leftThresholdsDb: this.leftThresholds,
      rightThresholdsDb: this.rightThresholds,
      strength,
    });
  }
}

const EAR_PROFILES_STORAGE_KEY = 'lw_ear_profiles_v1';

export function loadSavedEarProfiles(): SavedEarProfile[] {
  try {
    const raw = localStorage.getItem(EAR_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SavedEarProfile =>
        Boolean(p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.gainsDb)),
    );
  } catch {
    return [];
  }
}

export function saveEarProfileEntry(profile: SavedEarProfile): SavedEarProfile[] {
  const existing = loadSavedEarProfiles().filter(
    (p) => p.name.trim().toLowerCase() !== profile.name.trim().toLowerCase(),
  );
  const next = [profile, ...existing].slice(0, 12);
  try {
    localStorage.setItem(EAR_PROFILES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore unavailable storage
  }
  return next;
}

export function deleteEarProfileEntry(id: string): SavedEarProfile[] {
  const next = loadSavedEarProfiles().filter((p) => p.id !== id);
  try {
    localStorage.setItem(EAR_PROFILES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore unavailable storage
  }
  return next;
}
