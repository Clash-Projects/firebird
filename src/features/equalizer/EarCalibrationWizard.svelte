<script lang="ts">
  import { onDestroy } from 'svelte';
  import { featuresStore } from '$src/state/features.svelte';
  import { playerStore } from '$src/state/player.svelte';
  import Buttons from '$src/ui/components/Buttons.svelte';
  import Input from '$src/ui/components/Input.svelte';
  import WaveIcon from '$src/ui/theme/WaveIcon.svelte';
  import {
    DEFAULT_COMFORT_ATTENUATION_DB,
    EQ_MAX_GAIN_DB,
    EarCalibrationSession,
    FIREBIRD_EQ_BANDS,
    deleteEarProfileEntry,
    describeChannel,
    describeProbeBand,
    loadSavedEarProfiles,
    saveEarProfileEntry,
    type CalibrationStrength,
    type EarCalibrationResult,
    type EarChannel,
    type EarTestMode,
    type ListenerResponse,
    type SavedEarProfile,
  } from './earCalibration';
  import { EarTonePlayer } from './earTonePlayer';
  import { logX } from './eqResponse';

  type WizardStage = 'setup' | 'comfort' | 'testing' | 'result';

  interface Props {
    onApplied?: () => void;
  }

  let { onApplied }: Props = $props();

  const tonePlayer = new EarTonePlayer();

  let stage = $state<WizardStage>('setup');
  let mode = $state<EarTestMode>('both');
  let strength = $state<CalibrationStrength>('balanced');
  let session = $state<EarCalibrationSession | null>(null);
  let stepTick = $state(0);
  let result = $state<EarCalibrationResult | null>(null);
  let savedProfiles = $state<SavedEarProfile[]>(loadSavedEarProfiles());

  let profileName = $state('My Ear Profile');
  let pausedPlayback = $state(false);
  let tonePlaying = $state(false);
  let audioBusy = $state(false);
  let audioError = $state('');
  let saving = $state(false);

  let currentStep = $derived.by(() => {
    void stepTick;
    return session?.currentStep ?? null;
  });
  let currentAtten = $derived.by(() => {
    void stepTick;
    return session?.currentAttenuationDb ?? DEFAULT_COMFORT_ATTENUATION_DB;
  });
  let stepProgress = $derived.by(() => {
    void stepTick;
    if (!session) return 0;
    return Math.round(((session.stepIndex + 1) / Math.max(1, session.totalSteps)) * 100);
  });

  const CURVE_W = 320;
  const CURVE_H = 72;

  let resultPath = $derived.by(() => {
    if (!result) return '';
    const y = (db: number) => CURVE_H / 2 - (db / EQ_MAX_GAIN_DB) * CURVE_H * 0.42;
    return result.balancedGainsDb
      .map((db, i) => `${i ? 'L' : 'M'} ${(logX(FIREBIRD_EQ_BANDS[i]) * CURVE_W).toFixed(1)} ${y(db).toFixed(1)}`)
      .join(' ');
  });

  function pauseMusicIfNeeded() {
    if (playerStore.isPlaying) {
      playerStore.pause();
      pausedPlayback = true;
    }
  }

  function resumeMusicIfPaused() {
    if (!pausedPlayback) return;
    pausedPlayback = false;
    playerStore.play();
  }

  async function playCue(freqHz: number, attenuationDb: number, channel: EarChannel) {
    audioBusy = true;
    audioError = '';
    try {
      await tonePlayer.playTone({ freqHz, attenuationDb, channel });
      tonePlaying = true;
    } catch (err) {
      tonePlaying = false;
      audioError = err instanceof Error ? err.message : 'Could not start Web Audio tone playback.';
    } finally {
      audioBusy = false;
    }
  }

  async function startSetup() {
    pauseMusicIfNeeded();
    audioError = '';
    result = null;
    session = new EarCalibrationSession(mode);
    stepTick++;
    stage = 'comfort';
    await playCue(1000, DEFAULT_COMFORT_ATTENUATION_DB, 'both');
  }

  async function beginProbing() {
    const active = session ?? new EarCalibrationSession(mode);
    session = active;
    stage = 'testing';
    const step = active.currentStep;
    await playCue(step.freqHz, active.currentAttenuationDb, step.channel);
  }

  async function recordListenerResponse(response: ListenerResponse) {
    if (!session || session.isCompleted || audioBusy) return;
    session.recordResponse(response);
    stepTick++;

    if (session.isCompleted) {
      tonePlayer.stopImmediate();
      tonePlaying = false;
      result = session.buildResult(strength);
      stage = 'result';
      return;
    }

    const next = session.currentStep;
    await playCue(next.freqHz, session.currentAttenuationDb, next.channel);
  }

  async function toggleCuePlayback() {
    if (tonePlaying) {
      tonePlayer.stopImmediate();
      tonePlaying = false;
      return;
    }
    if (stage === 'comfort') {
      await playCue(1000, DEFAULT_COMFORT_ATTENUATION_DB, 'both');
    } else if (stage === 'testing' && session) {
      const step = session.currentStep;
      await playCue(step.freqHz, session.currentAttenuationDb, step.channel);
    }
  }

  function cancelWizard(resumeMusic = true) {
    tonePlayer.stopImmediate();
    tonePlaying = false;
    audioBusy = false;
    audioError = '';
    session = null;
    result = null;
    stage = 'setup';
    if (resumeMusic) resumeMusicIfPaused();
  }

  function updateStrength(nextStrength: CalibrationStrength) {
    strength = nextStrength;
    if (session?.isCompleted) {
      result = session.buildResult(nextStrength);
    }
  }

  async function saveAndApply() {
    if (!result || saving) return;
    saving = true;
    const cleanName = profileName.trim().slice(0, 32) || 'My Ear Profile';
    try {
      await featuresStore.applyAndSaveEarProfile(cleanName, result.balancedGainsDb);
      savedProfiles = saveEarProfileEntry({
        id: `ear-${Date.now()}`,
        name: cleanName,
        createdAtMs: Date.now(),
        mode: result.mode,
        strength,
        gainsDb: result.balancedGainsDb,
        leftThresholdsDb: result.leftThresholdsDb,
        rightThresholdsDb: result.rightThresholdsDb,
        summary: result.summary,
      });
      resumeMusicIfPaused();
      featuresStore.showToast({
        title: `Applied "${cleanName}"`,
        subtitle: result.summary,
        severity: 'success',
      });
      stage = 'setup';
      session = null;
      result = null;
      onApplied?.();
    } catch (err) {
      audioError = err instanceof Error ? err.message : 'Could not save ear profile.';
    } finally {
      saving = false;
    }
  }

  async function applySavedProfile(profile: SavedEarProfile) {
    try {
      await featuresStore.applyAndSaveEarProfile(profile.name, profile.gainsDb);
      featuresStore.showToast({
        title: `Applied "${profile.name}"`,
        subtitle: profile.summary,
        severity: 'success',
      });
      onApplied?.();
    } catch (err) {
      audioError = err instanceof Error ? err.message : 'Could not apply saved ear profile.';
    }
  }

  function removeSavedProfile(id: string) {
    savedProfiles = deleteEarProfileEntry(id);
  }

  onDestroy(() => {
    tonePlayer.dispose();
    resumeMusicIfPaused();
  });
</script>

<div class="space-y-4">
  {#if stage === 'setup'}
    <div class="rounded-[12px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface)] p-4">
      <div class="flex items-start gap-3">
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--lw-accent)]/15 text-[var(--lw-accent-ink)]">
          <WaveIcon name="headphones" size={18} />
        </div>
        <div class="min-w-0 flex-1">
          <h3 class="text-[13.5px] font-semibold text-[var(--lw-text-primary)]">Personal Ear Calibration</h3>
          <p class="mt-1 text-[11.5px] leading-relaxed text-[var(--lw-text-secondary)]">
            Plays soft warble tones (capped at &minus;18 dBFS) to map your headphones &amp; ear sensitivity across the 15 EQ bands.
          </p>
        </div>
      </div>

      <div class="mt-4 space-y-2">
        <span class="block text-[11px] font-semibold tracking-[0.5px] text-[var(--lw-text-tertiary)] uppercase">
          Test Mode
        </span>
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            onclick={() => (mode = 'both')}
            class="cursor-pointer rounded-[10px] border p-2.5 text-left transition-colors {mode === 'both'
              ? 'border-[var(--lw-accent)] bg-[var(--lw-accent)]/12 text-[var(--lw-text-primary)]'
              : 'border-[var(--lw-outline-soft)] bg-[var(--lw-surface-raised)]/50 text-[var(--lw-text-secondary)] hover:text-[var(--lw-text-primary)]'}"
          >
            <span class="block text-[12px] font-semibold">Both Ears</span>
            <span class="mt-0.5 block text-[10.5px] opacity-80">Quick · 7 bands</span>
          </button>
          <button
            type="button"
            onclick={() => (mode = 'lr')}
            class="cursor-pointer rounded-[10px] border p-2.5 text-left transition-colors {mode === 'lr'
              ? 'border-[var(--lw-accent)] bg-[var(--lw-accent)]/12 text-[var(--lw-text-primary)]'
              : 'border-[var(--lw-outline-soft)] bg-[var(--lw-surface-raised)]/50 text-[var(--lw-text-secondary)] hover:text-[var(--lw-text-primary)]'}"
          >
            <span class="block text-[12px] font-semibold">Left + Right</span>
            <span class="mt-0.5 block text-[10.5px] opacity-80">Detailed · 10 steps</span>
          </button>
        </div>
      </div>

      <div class="mt-4">
        <Buttons variant="primary" class="w-full justify-center" onclick={startSetup}>
          <WaveIcon name="sparkles" size={14} /> Start Ear Calibration
        </Buttons>
      </div>
    </div>

    {#if savedProfiles.length > 0}
      <section class="space-y-2">
        <span class="block text-[11px] font-semibold tracking-[0.6px] text-[var(--lw-text-tertiary)] uppercase">
          Saved Ear Profiles
        </span>
        {#each savedProfiles as profile (profile.id)}
          <div class="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface)] px-3 py-2.5">
            <div class="min-w-0 flex-1">
              <strong class="block truncate text-[12.5px] font-semibold text-[var(--lw-text-primary)]">
                {profile.name}
              </strong>
              <p class="truncate text-[11px] text-[var(--lw-text-secondary)]">{profile.summary}</p>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Buttons variant="secondary" size="sm" onclick={() => applySavedProfile(profile)}>Apply</Buttons>
              <Buttons
                variant="ghost"
                size="icon"
                tooltip="Remove profile"
                onclick={() => removeSavedProfile(profile.id)}
              >
                <WaveIcon name="close" size={11} />
              </Buttons>
            </div>
          </div>
        {/each}
      </section>
    {/if}
  {:else if stage === 'comfort'}
    <div class="rounded-[12px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface)] p-4 space-y-4">
      <div>
        <span class="text-[11px] font-semibold tracking-[0.5px] text-[var(--lw-accent-ink)] uppercase">
          Step 1 · Comfort Check
        </span>
        <h3 class="mt-1 text-[14px] font-semibold text-[var(--lw-text-primary)]">1,000 Hz Reference Tone</h3>
        <p class="mt-1 text-[12px] leading-relaxed text-[var(--lw-text-secondary)]">
          Set your headphone volume to a comfortable, quiet listening level before testing frequencies.
        </p>
      </div>

      <div class="flex items-center gap-2">
        <Buttons variant="secondary" disabled={audioBusy} onclick={toggleCuePlayback}>
          <WaveIcon name={tonePlaying ? 'pause' : 'play'} size={13} filled />
          {tonePlaying ? 'Pause cue' : 'Play cue'}
        </Buttons>
      </div>

      {#if audioError}
        <p class="text-[11.5px] text-[var(--lw-danger)]" role="alert">{audioError}</p>
      {/if}

      <div class="flex justify-end gap-2 pt-1">
        <Buttons variant="ghost" onclick={() => cancelWizard(true)}>Cancel</Buttons>
        <Buttons variant="primary" disabled={audioBusy} onclick={beginProbing}>Continue</Buttons>
      </div>
    </div>
  {:else if stage === 'testing' && currentStep}
    <div class="rounded-[12px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface)] p-4 space-y-4">
      <div class="space-y-1.5">
        <div class="flex items-center justify-between text-[11px] text-[var(--lw-text-secondary)]">
          <span>Step {(session?.stepIndex ?? 0) + 1} of {session?.totalSteps ?? 1}</span>
          <span class="rounded-full bg-[var(--lw-accent)]/15 px-2 py-0.5 font-semibold text-[var(--lw-accent-ink)]">
            {describeChannel(currentStep.channel)}
          </span>
        </div>
        <div class="h-1.5 w-full overflow-hidden rounded-full bg-[var(--lw-surface-raised)]">
          <div class="h-full rounded-full bg-[var(--lw-accent)] transition-all" style:width="{stepProgress}%"></div>
        </div>
      </div>

      <div>
        <h3 class="text-[15px] font-bold text-[var(--lw-text-primary)]">{describeProbeBand(currentStep.freqHz)}</h3>
        <p class="mt-0.5 text-[11.5px] text-[var(--lw-text-secondary)] tabular-nums">
          Level: {currentAtten.toFixed(1)} dB rel. &minus;18 dBFS
        </p>
      </div>

      <Buttons variant="secondary" size="sm" disabled={audioBusy} onclick={toggleCuePlayback}>
        <WaveIcon name={tonePlaying ? 'pause' : 'play'} size={12} filled />
        {tonePlaying ? 'Pause tone' : 'Replay tone'}
      </Buttons>

      {#if audioError}
        <p class="text-[11.5px] text-[var(--lw-danger)]" role="alert">{audioError}</p>
      {/if}

      <div class="grid gap-2">
        <Buttons
          variant="primary"
          class="w-full justify-center"
          disabled={audioBusy}
          onclick={() => recordListenerResponse('hearClearly')}
        >
          I hear it clearly
        </Buttons>
        <Buttons
          variant="secondary"
          class="w-full justify-center"
          disabled={audioBusy}
          onclick={() => recordListenerResponse('barelyHear')}
        >
          Barely hear it (lock band)
        </Buttons>
        <Buttons
          variant="ghost"
          class="w-full justify-center"
          disabled={audioBusy}
          onclick={() => recordListenerResponse('cannotHear')}
        >
          Cannot hear it yet
        </Buttons>
      </div>

      <div class="flex justify-end">
        <Buttons variant="ghost" size="sm" onclick={() => cancelWizard(true)}>Cancel test</Buttons>
      </div>
    </div>
  {:else if stage === 'result' && result}
    <div class="rounded-[12px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface)] p-4 space-y-4">
      <div>
        <span class="text-[11px] font-semibold tracking-[0.5px] text-[var(--lw-accent-ink)] uppercase">
          Calibration Complete
        </span>
        <h3 class="mt-1 text-[14px] font-semibold text-[var(--lw-text-primary)]">Your 15-Band Curve</h3>
        <p class="mt-1 text-[11.5px] text-[var(--lw-text-secondary)]">{result.summary}</p>
      </div>

      <div class="rounded-[10px] border border-[var(--lw-outline-soft)] bg-[var(--lw-surface-raised)]/50 px-2.5 py-2">
        <svg viewBox="0 0 {CURVE_W} {CURVE_H}" class="h-[72px] w-full overflow-visible" role="img" aria-label="Synthesized ear calibration curve">
          <line x1="0" x2={CURVE_W} y1={CURVE_H / 2} y2={CURVE_H / 2} stroke="var(--lw-outline)" />
          <path d={resultPath} fill="none" stroke="var(--lw-accent-ink)" stroke-width="2" stroke-linejoin="round" />
        </svg>
      </div>

      <div>
        <span class="mb-1.5 block text-[11px] font-semibold tracking-[0.5px] text-[var(--lw-text-tertiary)] uppercase">
          Correction Strength
        </span>
        <div class="grid grid-cols-3 gap-1.5">
          {#each ['subtle', 'balanced', 'full'] as item (item)}
            <Buttons
              variant="toggle"
              size="sm"
              active={strength === item}
              onclick={() => updateStrength(item as CalibrationStrength)}
            >
              {item === 'subtle' ? 'Subtle' : item === 'balanced' ? 'Balanced' : 'Full'}
            </Buttons>
          {/each}
        </div>
      </div>

      <div class="space-y-1.5">
        <span class="block text-[11.5px] font-semibold text-[var(--lw-text-secondary)]">Preset Name</span>
        <Input bind:value={profileName} placeholder="My Ear Profile" ariaLabel="Ear profile name" />
      </div>

      {#if audioError}
        <p class="text-[11.5px] text-[var(--lw-danger)]" role="alert">{audioError}</p>
      {/if}

      <div class="flex justify-between gap-2 pt-1">
        <Buttons variant="ghost" disabled={saving} onclick={() => cancelWizard(true)}>Discard</Buttons>
        <Buttons variant="primary" disabled={saving} onclick={saveAndApply}>
          <WaveIcon name="check" size={14} /> {saving ? 'Saving…' : 'Save & Apply EQ'}
        </Buttons>
      </div>
    </div>
  {/if}
</div>
