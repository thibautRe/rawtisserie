import {
  IDENTITY_PRIMARIES,
  IDENTITY_WHITE_PRESERVING,
  type MixerPrimaries,
  type MixerRows,
  type MixerWhitePreserving,
  primariesFromMatrix,
  primariesToMatrix,
  whitePreservingFromMatrix,
  whitePreservingToMatrix,
  type EditParams,
} from '@rawtisserie/pipeline';

export const MIXER_MODES = {
  primaries: { read: primariesFromMatrix, write: primariesToMatrix, identity: IDENTITY_PRIMARIES },
  whitePreserving: {
    read: whitePreservingFromMatrix,
    write: whitePreservingToMatrix,
    identity: IDENTITY_WHITE_PRESERVING,
  },
} as const;
export type MixerMode = keyof typeof MIXER_MODES;
export type Vec3 = [number, number, number];

/**
 * A mixer the channel mixer's controls edit: colour calibration's, or one of colour
 * balance's ranges'. Handlers read `current` (sliders keep their first handlers).
 */
/**
 * How much of a mixer is read in log (`logMix` of colour calibration and `ToneMixer`), and
 * how much of it applies (colour calibration's alone: colour balance has its module's).
 */
export interface LogMix {
  logMix: number;
  mixerStrength?: number;
}

export interface MixerTarget {
  /** What its remembered angles are kept under. */
  id: string;
  /** Prefix of its sliders' keys, so that they are rebound when another mixer shows. */
  keyPrefix: string;
  /** The white of the space it mixes in. */
  white: Vec3;
  values: MixerRows & LogMix;
  current: () => { white: Vec3; rows: MixerRows };
  edit: (rows: Partial<MixerRows & LogMix>) => EditParams;
  /** Commit a change. */
  set: (rows: Partial<MixerRows & LogMix>) => void;
  /** White purity's range on the slider and when typed, if not calibration's (0.1, up to 2). */
  whitePurity?: { max: number; hardMax: number };
}
export type MixerKey = keyof MixerPrimaries | keyof MixerWhitePreserving;

/**
 * Angles that mean nothing when their magnitude is zero (a primary on the white): the
 * matrix then doesn't hold them, so the panel remembers the last one set.
 */
export const MIXER_ANGLES: Record<MixerMode, [angle: MixerKey, magnitude: MixerKey, zero: number][]> = {
  primaries: [
    ['whiteHue', 'whitePurity', 0],
    ['redHue', 'redPurity', 0],
    ['greenHue', 'greenPurity', 0],
    ['blueHue', 'bluePurity', 0],
  ],
  whitePreserving: [
    ['redRotation', 'redSaturation', -1],
    ['greenRotation', 'greenSaturation', -1],
    ['blueRotation', 'blueSaturation', -1],
  ],
};
/** Below this distance from zero, a magnitude counts as zero (the matrix is rounded). */
export const ZERO_MAGNITUDE = 1e-4;

/** The CSS hue of each primary, for slider tracks. */
export const PRIMARY_CSS_HUES = [0, 120, 240];
/** Signed degrees, without "-0.0°" for tiny negative angles read back from the matrix. */
export const degrees = (v: number) => {
  const r = Number(v.toFixed(1)) + 0;
  return `${r > 0 ? '+' : ''}${r.toFixed(1)}°`;
};
/**
 * A hue shift: hundredths of a degree near 0° (where its sliders are finest, and where
 * Ctrl steps by 0.01°), tenths beyond 10°.
 */
export const shiftDegrees = (v: number) => {
  const digits = Math.abs(v) < 9.995 ? 2 : 1;
  const r = Number(v.toFixed(digits)) + 0;
  return `${r > 0 ? '+' : ''}${r.toFixed(digits)}°`;
};
