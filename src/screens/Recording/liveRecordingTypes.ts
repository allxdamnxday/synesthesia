import type { PerformanceSettings } from '../Perform/liveSession';

export type MotionAppearance = Pick<PerformanceSettings, 'visualId' | 'visualMapping' | 'visualProperties' | 'soundId' | 'soundProperties' | 'intensity' | 'muted'>;

import type { SignatureFrame } from '../../signature/types';

export interface LiveRecordingFrame {
  frame: SignatureFrame;
  onset: boolean;
  timestampSec: number;
}

export interface LiveRecordingInput {
  onFrame?: (input: LiveRecordingFrame) => void;
  getVideoElement: () => HTMLVideoElement | null;
  getVideoTrack: () => MediaStreamTrack | null;
  getNoiseFloor: () => number;
  getAppearance?: () => MotionAppearance;
  onRecordingStateChange: (active: boolean) => void;
  subscribeFrames: (listener: NonNullable<LiveRecordingInput['onFrame']>) => () => void;
}
