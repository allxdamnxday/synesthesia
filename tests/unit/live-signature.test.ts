import { describe, expect, it } from 'vitest';
import { decodeField } from '../../src/signature/fieldCodec';
import { hashOfSignature } from '../../src/signature/hash';
import { FEATURE_NAMES, type FeatureName, type SignatureFrame } from '../../src/signature/types';
import { buildLiveKineticSignature } from '../../src/screens/Recording/liveSignature';
import type { LiveRecordingFrame } from '../../src/screens/Recording/liveRecordingTypes';

function frame(index: number, timestampSec: number, onset = false): LiveRecordingFrame {
  const features = {} as Record<FeatureName, number>;
  const normalized = {} as Record<FeatureName, number>;
  for (const name of FEATURE_NAMES) {
    features[name] = index;
    normalized[name] = 0;
  }
  const signatureFrame: SignatureFrame = {
    t: 0,
    cols: 1,
    rows: 1,
    field: new Float32Array([index, -index]),
    features,
    normalized,
    inTail: false,
  };
  return { frame: signatureFrame, onset, timestampSec };
}

describe('buildLiveKineticSignature', () => {
  it('resamples timestamped frames and builds a hash-valid signature', async () => {
    const signature = await buildLiveKineticSignature(
      [frame(0, 5), frame(1, 5.1), frame(2, 8, true), frame(3, 8.1)],
      { width: 640, height: 480, nativeFps: 30, noiseFloor: 0.02 },
    );

    expect(signature.frameRate).toBeCloseTo(10);
    expect(signature.frameCount).toBe(4);
    expect(signature.source.trim.endSec).toBeCloseTo(0.4);
    expect(Array.from(decodeField(signature.field.data))).toEqual([0, 0, 1, -1, 2, -2, 3, -3]);
    expect(signature.features.energy).toEqual([0, 1, 2, 3]);
    expect(signature.features.onsets).toEqual([2]);
    expect(await hashOfSignature(signature)).toBe(signature.contentHash);
  });

  it('rejects frames with inconsistent grids', async () => {
    const first = frame(0, 1);
    const second = frame(1, 1.1);
    second.frame.cols = 2;

    await expect(
      buildLiveKineticSignature([first, second], {
        width: 640,
        height: 480,
        nativeFps: null,
        noiseFloor: 0.02,
      }),
    ).rejects.toThrow('grid changed');
  });
eInput
  it('interpolates direction across the angle wrap', async () => {
    const first = frame(0, 1);
    const second = frame(1, 1.05);
    const third = frame(2, 1.1);
    first.frame.features.direction = Math.PI - 0.1;
    second.frame.features.direction = -Math.PI + 0.1;
    third.frame.features.direction = -Math.PI + 0.1;

    const signature = await buildLiveKineticSignature([first, second, third], {
      width: 640,
      height: 480,
      nativeFps: null,
      noiseFloor: 0.02,
    });

    expect(signature.features.direction).toHaveLength(3);
    expect(Math.abs(signature.features.direction[1])).toBeCloseTo(Math.PI - 0.1, 5);
  });
});
