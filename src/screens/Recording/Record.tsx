import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../ui/Button';
import { WakeCanvas, SignatureTransport, useSignaturePlayback } from '../Signature/SignaturePreview';
import type { KineticSignature } from '../../signature/types';
import styles from './Record.module.css';
import { navigate } from '../../app/router';
import { saveSignature, saveWorkingState } from '../../library';
import { createComposition } from '../../engine/compositionFactory';
import { DEFAULT_RENDER_SETTINGS } from '../../engine/composition';
import { getVisualMaterial, getSoundMaterial } from '../../materials/registry';
import { workingKey, workingRecord } from '../../studio/working';
import { useLibraryStore } from '../../state/libraryStore';
import { buildLiveKineticSignature, type LiveCaptureDetails } from './liveSignature';
import type { LiveRecordingFrame, LiveRecordingInput, MotionAppearance } from './liveRecordingTypes';

export type PerformanceRecordingControls = {
  state: 'idle' | 'recording' | 'finalizing' | 'ready';
  duration: number;
  start: (includeSource: boolean) => Promise<boolean>;
  stop: () => Promise<void>;
};

type RecordingStatus = 'idle' | 'starting' | 'recording' | 'paused' | 'building' | 'preview';

export function Record({ capture, disabled = false, performanceRecording, overlayHost }: { capture: LiveRecordingInput; disabled?: boolean; performanceRecording?: PerformanceRecordingControls; overlayHost?: HTMLElement | null }) {
  const [preview, setPreview] = useState<KineticSignature | null>(null);
  const [appearance, setAppearance] = useState<MotionAppearance | null>(null);
  const [name, setName] = useState('Live recording');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<RecordingStatus>('idle');
  const [startTimer, setStartTimer] = useState<number>(-1);
  const [lengthLimit, setLengthLimit] = useState<number>(-1);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [remainingLength, setRemainingLength] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<'choice' | 'motion' | 'performance' | null>(null);
  const framesRef = useRef<LiveRecordingFrame[]>([]);
  const detailsRef = useRef<LiveCaptureDetails | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const startTimerRef = useRef<number | null>(null);
  const lengthTimerRef = useRef<number | null>(null);
  const tickStartRef = useRef<number | null>(null);
  const partialMsRef = useRef<number>(0);
  const stopRef = useRef<(() => Promise<void>) | null>(null);

  const collectFrame = useCallback((input: LiveRecordingFrame) => {
    framesRef.current.push({
      ...input,
      frame: {
        ...input.frame,
        field: input.frame.field.slice(),
        features: { ...input.frame.features },
        normalized: { ...input.frame.normalized },
      },
    });
  }, []);

  const clearTimers = useCallback(() => {
    if (startTimerRef.current !== null) {
      window.clearInterval(startTimerRef.current);
      startTimerRef.current = null;
    }
    if (lengthTimerRef.current !== null) {
      window.clearInterval(lengthTimerRef.current);
      lengthTimerRef.current = null;
    }
    tickStartRef.current = null;
    partialMsRef.current = 0;
  }, []);

  const startRecordingNow = useCallback(() => {
    const video = capture.getVideoElement();
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
      setError('The live camera is not ready to record.');
      capture.onRecordingStateChange(false);
      setStatus('idle');
      return;
    }

    const noiseFloor = capture.getNoiseFloor();
    if (!Number.isFinite(noiseFloor) || noiseFloor < 0) {
      setError('The current sensitivity value is invalid.');
      capture.onRecordingStateChange(false);
      setStatus('idle');
      return;
    }
    const track = capture.getVideoTrack();
    detailsRef.current = {
      width: video.videoWidth,
      height: video.videoHeight,
      nativeFps: track?.getSettings().frameRate ?? null,
      noiseFloor,
    };
    framesRef.current = [];
    setAppearance(capture.getAppearance?.() ?? null);

    try {
      unsubscribeRef.current = capture.subscribeFrames(collectFrame);
    } catch (cause) {
      detailsRef.current = null;
      capture.onRecordingStateChange(false);
      setError(cause instanceof Error ? cause.message : 'Could not start recording.');
      setStatus('idle');
      return;
    }
    capture.onRecordingStateChange(true);
    partialMsRef.current = 0;
    tickStartRef.current = Date.now();
    setRemainingLength(lengthLimit > 0 ? lengthLimit : 60);
    setStatus('recording');
  }, [capture, collectFrame, lengthLimit]);

  useEffect(
    () => () => {
      clearTimers();
      unsubscribeRef.current?.();
      capture.onRecordingStateChange(false);
    },
    [capture, clearTimers],
  );

  useEffect(() => {
    if (status !== 'starting') {
      if (startTimerRef.current !== null) {
        window.clearInterval(startTimerRef.current);
        startTimerRef.current = null;
      }
      setCountdown(null);
      return;
    }

    let current = startTimer;
    setCountdown(current);
    startTimerRef.current = window.setInterval(() => {
      if (current > 1) {
        current -= 1;
        setCountdown(current);
      } else {
        if (startTimerRef.current !== null) {
          window.clearInterval(startTimerRef.current);
          startTimerRef.current = null;
        }
        setCountdown(null);
        startRecordingNow();
      }
    }, 1000);

    return () => {
      if (startTimerRef.current !== null) {
        window.clearInterval(startTimerRef.current);
        startTimerRef.current = null;
      }
    };
  }, [status, startTimer, startRecordingNow]);

  useEffect(() => {
    if (status !== 'recording' || remainingLength === null) {
      if (lengthTimerRef.current !== null) {
        window.clearInterval(lengthTimerRef.current);
        lengthTimerRef.current = null;
      }
      return;
    }

    if (remainingLength <= 0) {
      void stopRef.current?.();
      return;
    }

    if (tickStartRef.current === null) {
      tickStartRef.current = Date.now();
    }

    lengthTimerRef.current = window.setInterval(() => {
      if (tickStartRef.current === null) return;
      const now = Date.now();
      const totalMs = partialMsRef.current + (now - tickStartRef.current);
      tickStartRef.current = now;
      if (totalMs >= 1000) {
        const wholeSeconds = Math.floor(totalMs / 1000);
        partialMsRef.current = totalMs - wholeSeconds * 1000;
        setRemainingLength((prev) => (prev === null ? null : Math.max(0, prev - wholeSeconds)));
      } else {
        partialMsRef.current = totalMs;
      }
    }, 100);

    return () => {
      if (lengthTimerRef.current !== null) {
        window.clearInterval(lengthTimerRef.current);
        lengthTimerRef.current = null;
      }
    };
  }, [status, remainingLength]);

  const handleStart = () => {
    setError(null);
    setSaved(false);
    setSetup(null);
    const video = capture.getVideoElement();
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
      setError('The live camera is not ready to record.');
      return;
    }

    const noiseFloor = capture.getNoiseFloor();
    if (!Number.isFinite(noiseFloor) || noiseFloor < 0) {
      setError('The current sensitivity value is invalid.');
      return;
    }

    if (startTimer > 0) {
      capture.onRecordingStateChange(true);
      setStatus('starting');
      return;
    }

    startRecordingNow();
  };

  const handleCancelStart = () => {
    if (startTimerRef.current !== null) {
      window.clearInterval(startTimerRef.current);
      startTimerRef.current = null;
    }
    setCountdown(null);
    capture.onRecordingStateChange(false);
    setStatus('idle');
  };

  const handlePauseOrResume = () => {
    if (status === 'recording') {
      if (tickStartRef.current !== null) {
        partialMsRef.current += Date.now() - tickStartRef.current;
        tickStartRef.current = null;
      }
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      setStatus('paused');
      return;
    }
    if (status === 'paused') {
      try {
        unsubscribeRef.current = capture.subscribeFrames(collectFrame);
        tickStartRef.current = remainingLength !== null ? Date.now() : null;
        setStatus('recording');
      } catch (cause) {
        unsubscribeRef.current = null;
        capture.onRecordingStateChange(false);
        detailsRef.current = null;
        setRemainingLength(null);
        partialMsRef.current = 0;
        setStatus('idle');
        setError(cause instanceof Error ? cause.message : 'Could not resume recording.');
      }
    }
  };

  const handleStop = async () => {
    if (status !== 'recording' && status !== 'paused') return;
    if (lengthTimerRef.current !== null) {
      window.clearInterval(lengthTimerRef.current);
      lengthTimerRef.current = null;
    }
    tickStartRef.current = null;
    partialMsRef.current = 0;
    setRemainingLength(null);
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    setStatus('building');
    setError(null);

    try {
      if (!detailsRef.current) throw new Error('Recording details are unavailable.');
      const signature = await buildLiveKineticSignature(framesRef.current, detailsRef.current);
      setPreview(signature);
      setName(signature.name);
      setStatus('preview');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not build the kinetic signature.');
      setStatus('idle');
      capture.onRecordingStateChange(false);
    } finally {
      framesRef.current = [];
      detailsRef.current = null;
    }
  };

  stopRef.current = handleStop;

  const closePreview = () => {
    capture.onRecordingStateChange(false);
    setPreview(null);
    setStatus('idle');
    setError(null);
  };

  const save = async (open: boolean) => {
    if (!preview || saving) return;
    setSaving(true);
    setError(null);
    try {
      const signature = { ...preview, name: name.trim() || 'Live recording' };
      const meta = await saveSignature(signature);
      let target = `/signature/${encodeURIComponent(meta.id)}`;
      if (open && appearance) {
        const visual = getVisualMaterial(appearance.visualId);
        const sound = getSoundMaterial(appearance.soundId);
        if (!visual || !sound) throw new Error('The signature was saved, but the selected materials are unavailable.');
        const now = new Date().toISOString();
        const base = createComposition({ id: crypto.randomUUID(), now, name: signature.name, signature, seed: 42, visual: visual.meta, sound: sound.meta, render: DEFAULT_RENDER_SETTINGS });
        const draft = { ...base, linked: false,
          visual: { ...base.visual, mapping: appearance.visualMapping, properties: { ...appearance.visualProperties } },
          sound: { ...base.sound, properties: { ...appearance.soundProperties } },
          timeline: { ...base.timeline, signatureStrength: appearance.intensity },
          mute: { ...base.mute, sound: appearance.muted },
        };
        await saveWorkingState(workingKey({ kind: 'new', signatureId: meta.id }), workingRecord(draft, now));
        target = `/studio/new/${encodeURIComponent(meta.id)}`;
      }
      void useLibraryStore.getState().refresh();
      closePreview();
      setSaved(true);
      if (open) navigate(target);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save motion.');
    } finally {
      setSaving(false);
    }
  };

  const performanceState = performanceRecording?.state ?? 'idle';
  const isActive = status === 'starting' || status === 'recording' || status === 'paused' || status === 'building' || performanceState === 'recording' || performanceState === 'finalizing';
  const activeControls = isActive ? (
    <div className={overlayHost ? styles.activeOverlay : styles.activeInline}>
      {status === 'starting' && <>
        <strong className={styles.statusPill} role="status"><span className={styles.timerIcon} aria-hidden="true" /> Starting in {countdown ?? startTimer}s</strong>
        <Button title="Cancel the countdown" onClick={handleCancelStart}>Cancel</Button>
      </>}
      {(status === 'recording' || status === 'paused') && <>
        <strong className={`${styles.statusPill} ${status === 'paused' ? styles.paused : styles.live}`} role="status">
          <span className={status === 'paused' ? styles.pauseIcon : styles.recordDot} aria-hidden="true" />
          {status === 'paused' ? 'Paused' : 'Recording motion'}
          <span className={styles.dotDivider} aria-hidden="true">•</span>
          {formatTime(remainingLength ?? 0)} left
        </strong>
        <div className={styles.activeActions}>
          <Button title={status === 'paused' ? 'Resume motion recording' : 'Pause motion recording'} onClick={handlePauseOrResume}>{status === 'paused' ? 'Resume' : 'Pause'}</Button>
          <Button title="Stop recording and preview your motion" onClick={() => void handleStop()}>Stop</Button>
        </div>
      </>}
      {status === 'building' && <strong className={styles.statusPill} role="status">Building motion signature…</strong>}
      {status === 'idle' && performanceRecording?.state === 'recording' && <>
        <strong className={`${styles.statusPill} ${styles.live}`} role="status"><span className={styles.recordDot} aria-hidden="true" /> Recording performance · {formatTime(performanceRecording.duration)}</strong>
        <Button title="Stop video recording" onClick={() => void performanceRecording.stop()}>Stop</Button>
      </>}
      {status === 'idle' && performanceState === 'finalizing' && <strong className={styles.statusPill} role="status">Finalizing video…</strong>}
    </div>
  ) : null;
  const countdownOverlay = status === 'starting' && overlayHost ? (
    <div className={styles.countdownOverlay} aria-hidden="true">
      <div className={styles.countdownContent}>
        <span className={styles.countdownLabel}>Get ready</span>
        <span key={countdown ?? startTimer} className={styles.countdownNumber}>{countdown ?? startTimer}</span>
        <span className={styles.countdownLabel}>Motion recording starts soon</span>
      </div>
    </div>
  ) : null;

  return (
    <>
      {status === 'idle' && !isActive && <div className={styles.controls}>
        {performanceState === 'ready' ? <span className={styles.readyNote} role="status">Recording ready · Review &amp; Save to keep it</span> : (
          <div className={styles.launchWrap}>
            <Button
              variant="primary"
              className={styles.launchButton}
              disabled={disabled}
              aria-describedby="record-launch-tip"
              onClick={() => {
                setError(null);
                setSaved(false);
                setSetup(performanceRecording ? 'choice' : 'motion');
              }}
            >{performanceRecording ? 'Record' : 'Record Motion'}</Button>
            <span id="record-launch-tip" role="tooltip" className={styles.launchTip}>{performanceRecording ? 'Choose whether to record motion or your performance.' : 'Capture reusable movement data.'}</span>
          </div>
        )}
        {saved ? <small className={styles.savedNote} role="status">Saved to Library</small> : null}
        {error ? <small className={styles.inlineError} role="alert">{error}</small> : null}
      </div>}
      {overlayHost ? createPortal(<>{countdownOverlay}{activeControls}</>, overlayHost) : activeControls}

      {setup === 'choice' ? <RecordingChoice onChoose={setSetup} onClose={() => setSetup(null)} /> : null}
      {setup === 'performance' && performanceRecording ? <PerformanceSetup
        disabled={disabled}
        onBack={() => setSetup('choice')}
        onClose={() => setSetup(null)}
        onStart={async (source) => { if (await performanceRecording.start(source)) setSetup(null); else throw new Error('Recording could not start.'); }}
      /> : null}
      {setup === 'motion' ? (
        <SetupDialog
          startTimer={startTimer}
          lengthLimit={lengthLimit}
          setStartTimer={setStartTimer}
          setLengthLimit={setLengthLimit}
          disabled={disabled}
          onClose={() => setSetup(null)}
          onBack={performanceRecording ? () => setSetup('choice') : undefined}
          onStart={handleStart}
        />
      ) : null}

      {status === 'preview' && preview ? (
        <MotionPreview
          signature={preview}
          appearance={appearance}
          name={name}
          setName={setName}
          saving={saving}
          error={error}
          onDiscard={closePreview}
          onSave={save}
        />
      ) : null}
    </>
  );
}

function formatTime(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function ModeIcon({ kind }: { kind: 'motion' | 'performance' }) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'motion' ? <><path d="M3 17c3-1 3-9 6-9s3 8 6 8 3-8 6-10"/><path d="M3 12c3-1 3-6 6-6s3 6 6 6 3-6 6-8" opacity=".4"/></> : <><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></>}
  </svg>;
}

function DialogTopline({ label, onBack, onClose }: {label: string; onBack?: () => void; onClose: () => void}) {
  return <div className={styles.dialogTopRow}>
    {onBack ? <button type="button" className={styles.iconButton} onClick={onBack} aria-label="Back to recording types">←</button> : null}
    <span className={styles.dialogTopline}>{label}</span>
    <button type="button" className={styles.closeButton} aria-label="Close recording settings" onClick={onClose}>×</button>
  </div>;
}

function RecordingChoice({onChoose, onClose}: {onChoose: (mode: 'motion' | 'performance') => void; onClose: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className={`${styles.dialog} ${styles.choiceDialog}`} aria-labelledby="recording-choice-title" onCancel={event => {event.preventDefault(); onClose();}}>
    <DialogTopline label="Recording" onClose={onClose} />
    <h2 id="recording-choice-title">What would you like to record?</h2>
    <p>Choose what you want to keep from your live movement.</p>
    <div className={styles.modeGrid}>
      <button type="button" className={styles.modeCard} onClick={() => onChoose('motion')}>
        <span className={styles.modeIcon}><ModeIcon kind="motion" /></span>
        <strong>Record Motion</strong>
        <span className={styles.modeDescription}>Capture reusable movement data. Change visual and sound materials later in Studio.</span>
        <span className={styles.modeMeta}>Up to 60s · No camera video</span>
        <span className={styles.modeNext}>Set up motion <span aria-hidden="true">→</span></span>
      </button>
      <button type="button" className={styles.modeCard} onClick={() => onChoose('performance')}>
        <span className={styles.modeIcon}><ModeIcon kind="performance" /></span>
        <strong>Record Performance</strong>
        <span className={styles.modeDescription}>Capture the generated visuals and sound as a video. Optionally save the original camera footage separately.</span>
        <span className={styles.modeMeta}>Fixed video · Optional camera footage</span>
        <span className={styles.modeNext}>Set up performance <span aria-hidden="true">→</span></span>
      </button>
    </div>
    <div className={styles.actions}><Button onClick={onClose}>Cancel</Button></div>
  </dialog>;
}

function PerformanceSetup({disabled, onBack, onClose, onStart}: {disabled: boolean; onBack: () => void; onClose: () => void; onStart: (source: boolean) => Promise<void>}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const start = async () => {
    setStarting(true); setError(false);
    try { await onStart(source); } catch { setError(true); }
    finally { setStarting(false); }
  };
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="performance-setup-title" onCancel={event => {event.preventDefault(); if (!starting) onClose();}}>
    <DialogTopline label="Recording / Performance" onBack={starting ? undefined : onBack} onClose={() => {if (!starting) onClose();}} />
    <h2 id="performance-setup-title">Record your performance</h2>
    <p>Save the generated audiovisual output as a video. The materials in the recorded video cannot be changed later.</p>
    <div className={styles.outputCard}>
      <span className={styles.modeIcon}><ModeIcon kind="performance" /></span>
      <div><strong>Generated performance video</strong><p>Includes the generated visuals and enabled sound, without the camera overlay.</p></div>
      <span className={styles.included}>Included</span>
    </div>
    <label className={styles.cameraOption}>
      <input type="checkbox" checked={source} disabled={starting} onChange={event => setSource(event.target.checked)} />
      <span><strong>Record original camera separately</strong><small>Save a separate video of your original movement. Off by default.</small></span>
    </label>
    <div className={styles.noteBox}><strong>After recording</strong><span>Stop recording, then choose Review &amp; Save to preview, download or save your performance. Saving the session also keeps its editable movement signature.</span></div>
    {error ? <p role="alert">Recording could not start. Check browser support and try again.</p> : null}
    <div className={styles.actions}><Button disabled={starting} onClick={onClose}>Cancel</Button><Button variant="primary" disabled={disabled || starting} onClick={() => void start()}>{starting ? 'Starting…' : 'Start recording'}</Button></div>
  </dialog>;
}

function SetupDialog({
  startTimer,
  lengthLimit,
  setStartTimer,
  setLengthLimit,
  disabled,
  onClose,
  onBack,
  onStart,
}: {
  startTimer: number;
  lengthLimit: number;
  setStartTimer: (value: number) => void;
  setLengthLimit: (value: number) => void;
  disabled: boolean;
  onClose: () => void;
  onBack?: () => void;
  onStart: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`${styles.dialog} ${styles.setupDialog}`}
      aria-labelledby="motion-setup-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <DialogTopline label="Recording / Motion" onBack={onBack} onClose={onClose} />
      <h2 id="motion-setup-title">Record a motion signature</h2>
      <p>
        Save reusable movement data, then explore different visual and sound materials in Studio.
      </p>

      <div className={styles.setupGrid}>
        <section className={styles.setupCard}>
          <div className={styles.cardIconWrap}><span className={styles.timerIcon} aria-hidden="true" /></div>
          <div>
            <strong>Start delay</strong>
            <p>Give yourself time to step into the camera view before recording begins.</p>
          </div>
          <label>
            <span className={styles.srOnly}>Start delay</span>
            <select value={startTimer} onChange={(event) => setStartTimer(Number(event.target.value))}>
              <option value={-1}>Off</option>
              {[3, 5, 10].map((n) => (
                <option key={n} value={n}>{n}s</option>
              ))}
            </select>
          </label>
        </section>

        <section className={styles.setupCard}>
          <div className={styles.cardIconWrap}><span className={styles.durationIcon} aria-hidden="true" /></div>
          <div>
            <strong>Motion duration</strong>
            <p>Choose a limit or stop manually. Maximum motion capture length is 60 seconds.</p>
          </div>
          <label>
            <span className={styles.srOnly}>Motion duration</span>
            <select value={lengthLimit} onChange={(event) => setLengthLimit(Number(event.target.value))}>
              <option value={-1}>Manual (max 60s)</option>
              {[3, 10, 30, 60].map((n) => (
                <option key={n} value={n}>{n}s</option>
              ))}
            </select>
          </label>
        </section>
      </div>

      <div className={styles.noteBox}>
        <strong>What gets saved?</strong>
        <span>Only your kinetic signature. The app does not save the original camera video in this flow.</span>
      </div>

      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={disabled} onClick={onStart}>Start recording</Button>
      </div>
    </dialog>
  );
}

function MotionPreview({signature, appearance, name, setName, saving, error, onDiscard, onSave}: {
  signature: KineticSignature; appearance: MotionAppearance | null; name: string; setName: (name: string) => void; saving: boolean;
  error: string | null; onDiscard: () => void; onSave: (open: boolean) => Promise<void>;
}) {
  const playback = useSignaturePlayback(signature, 1, {autoplay: false});
  const [raw, setRaw] = useState(false);
  const material = appearance ? getVisualMaterial(appearance.visualId) : undefined;
  const showMaterial = !!material && !raw;
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="motion-preview-title" onCancel={e => {e.preventDefault();}}>
    <div className={styles.dialogTopline}>Motion capture</div>
    <h2 id="motion-preview-title">Review your motion signature</h2>
    <p>Only movement data is saved here. Apply different visual and sound materials later in Studio.</p>
    {material && <div className={styles.previewModes} aria-label="Preview style">
      <button type="button" aria-pressed={showMaterial} onClick={() => setRaw(false)}>{material.meta.name} preview</button>
      <button type="button" aria-pressed={!showMaterial} onClick={() => setRaw(true)}>Raw signature</button>
    </div>}
    <div className={styles.preview}><WakeCanvas playback={playback} materialId={showMaterial ? appearance?.visualId : undefined} materialProps={showMaterial ? appearance?.visualProperties : undefined} mapping={showMaterial ? appearance?.visualMapping : undefined} label={showMaterial ? 'Movement replayed with the starting visual material' : 'Raw movement signature'} /></div>
    {material && <p className={styles.previewHint}>{showMaterial ? 'Recreated with your starting material, not a recording of the original visual or sound.' : 'Raw movement data, without any creative material.'}</p>}
    <SignatureTransport playback={playback} />
    <label>Signature name<input value={name} onChange={e => setName(e.target.value)} maxLength={120} disabled={saving} /></label>
    {error && <p role="alert">{error}</p>}
    <div className={styles.actions}><Button disabled={saving} onClick={onDiscard}>Discard</Button><Button disabled={saving} onClick={() => void onSave(true)}>{appearance ? "Save & Open Studio" : "Save & View"}</Button><Button variant="primary" disabled={saving} onClick={() => void onSave(false)}>{saving ? 'Saving…' : 'Save Signature'}</Button></div>
  </dialog>;
}
export default Record;
