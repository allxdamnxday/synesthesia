import { assembleSignature } from '../../signature/assemble';
import {
  DEFAULT_FARNEBACK,
  FEATURE_NAMES,
  MAX_ANALYSIS_FPS,
  MAX_CLIP_SECONDS,
  type KineticSignature,
  type SignatureFeatures,
} from '../../signature/types';
import { lerpAngle } from '../../signature/sampler';
import type { LiveRecordingFrame } from './liveRecordingTypes';

const MAX_CONTIGUOUS_GAP_SEC = 0.25;

export interface LiveCaptureDetails {
  width: number;
  height: number;
  nativeFps: number | null;
  noiseFloor: number;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 0
    ? ((values[middle - 1] ?? 0) + (values[middle] ?? 0)) / 2
    : (values[middle] ?? 0);
}

function captureTimeline(frames: readonly LiveRecordingFrame[]) {
  if (frames.length < 2) throw new Error('Record a little more movement before stopping.');

  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    const interval = frames[i].timestampSec - frames[i - 1].timestampSec;
    if (!Number.isFinite(interval) || interval <= 0) {
      throw new Error('The camera timestamps are not increasing.');
    }
    if (interval <= MAX_CONTIGUOUS_GAP_SEC) intervals.push(interval);
  }
  if (intervals.length === 0)
    throw new Error('Not enough consecutive camera frames to build a signature.');

  const nominalInterval = median(intervals);
  const frameRate = Math.min(MAX_ANALYSIS_FPS, 1 / nominalInterval);
  const timeline = new Float64Array(frames.length);
  for (let i = 1; i < frames.length; i++) {
    const interval = frames[i].timestampSec - frames[i - 1].timestampSec;
    timeline[i] =
      timeline[i - 1] + (interval <= MAX_CONTIGUOUS_GAP_SEC ? interval : nominalInterval);
  }

  return { frameRate, timeline };
}

function resampleFrames(
  frames: readonly LiveRecordingFrame[],
  timeline: Float64Array,
  frameRate: number,
  cols: number,
  rows: number,
): { field: Float32Array; features: SignatureFeatures; frameCount: number } {
  const duration = timeline[timeline.length - 1] ?? 0;
  const frameCount = Math.min(Math.floor(MAX_CLIP_SECONDS * frameRate), Math.floor(duration * frameRate + 1e-6) + 1);
  if (frameCount < 2) throw new Error('Not enough movement frames to build a signature.');
  const valuesPerFrame = rows * cols * 2;
  const field = new Float32Array(frameCount * valuesPerFrame);
  const features: SignatureFeatures = {
    energy: new Array<number>(frameCount),
    peak: new Array<number>(frameCount),
    flowX: new Array<number>(frameCount),
    flowY: new Array<number>(frameCount),
    direction: new Array<number>(frameCount),
    coherence: new Array<number>(frameCount),
    divergence: new Array<number>(frameCount),
    curl: new Array<number>(frameCount),
    acceleration: new Array<number>(frameCount),
    surge: new Array<number>(frameCount),
    jerk: new Array<number>(frameCount),
    continuity: new Array<number>(frameCount),
    density: new Array<number>(frameCount),
    centroidX: new Array<number>(frameCount),
    centroidY: new Array<number>(frameCount),
    spread: new Array<number>(frameCount),
    onsets: [],
  };

  let left = 0;
  for (let outputIndex = 0; outputIndex < frameCount; outputIndex++) {
    const time = Math.min(outputIndex / frameRate, duration);
    while (left + 1 < frames.length - 1 && timeline[left + 1] < time) left++;
    const right = Math.min(left + 1, frames.length - 1);
    const span = timeline[right] - timeline[left];
    const mix = span > 0 ? Math.min(1, Math.max(0, (time - timeline[left]) / span)) : 0;
    const a = frames[left].frame;
    const b = frames[right].frame;
    const outputOffset = outputIndex * valuesPerFrame;

    for (let value = 0; value < valuesPerFrame; value++) {
      field[outputOffset + value] =
        (a.field[value] ?? 0) + ((b.field[value] ?? 0) - (a.field[value] ?? 0)) * mix;
    }
    for (const name of FEATURE_NAMES) {
      features[name][outputIndex] =
        name === 'direction'
          ? lerpAngle(a.features.direction, b.features.direction, mix)
          : a.features[name] + (b.features[name] - a.features[name]) * mix;
    }
  }

  const onsets = new Set<number>();
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].onset) onsets.add(Math.min(frameCount - 1, Math.round(timeline[i] * frameRate)));
  }
  features.onsets = [...onsets].sort((a, b) => a - b);

  return { field, features, frameCount };
}

export async function buildLiveKineticSignature(
  frames: readonly LiveRecordingFrame[],
  details: LiveCaptureDetails,
): Promise<KineticSignature> {
  if (
    !Number.isFinite(details.width) ||
    details.width <= 0 ||
    !Number.isFinite(details.height) ||
    details.height <= 0 ||
    !Number.isFinite(details.noiseFloor) ||
    details.noiseFloor < 0
  ) {
    throw new Error('The camera or sensitivity details are unavailable.');
  }

  const firstFrame = frames[0]?.frame;
  if (!firstFrame || firstFrame.cols < 1 || firstFrame.rows < 1) {
    throw new Error('No usable signature frames were captured.');
  }
  const valuesPerFrame = firstFrame.cols * firstFrame.rows * 2;
  for (const captured of frames) {
    if (
      captured.frame.cols !== firstFrame.cols ||
      captured.frame.rows !== firstFrame.rows ||
      captured.frame.field.length !== valuesPerFrame
    ) {
      throw new Error('The camera frame grid changed during recording.');
    }
  }

  const { frameRate, timeline } = captureTimeline(frames);
  const sampled = resampleFrames(frames, timeline, frameRate, firstFrame.cols, firstFrame.rows);
  const duration = sampled.frameCount / frameRate;
  if (duration > MAX_CLIP_SECONDS) {
    throw new Error(`A live signature cannot exceed ${MAX_CLIP_SECONDS} seconds.`);
  }

  const body = await assembleSignature({
    source: {
      fileName: 'Live camera',
      nativeFps:
        details.nativeFps !== null && Number.isFinite(details.nativeFps) && details.nativeFps > 0
          ? details.nativeFps
          : frameRate,
      width: details.width,
      height: details.height,
      trim: { startSec: 0, endSec: duration },
      rotate: 0,
      mirror: true,
      focusArea: null,
    },
    preferredSpeed: 1,
    options: { noiseFloorMode: 'manual', farneback: DEFAULT_FARNEBACK },
    analysisWidth: 160,
    temporalSmoothingFrames: 1,
    noiseFloor: details.noiseFloor,
    frameRate,
    grid: { cols: firstFrame.cols, rows: firstFrame.rows },
    field: sampled.field,
    features: sampled.features,
  });

  return {
    ...body,
    id: crypto.randomUUID(),
    name: 'Live recording',
    createdAt: new Date().toISOString(),
  };
}
