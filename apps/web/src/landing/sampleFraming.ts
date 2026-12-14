/**
 * The samples' framing: the geometry of their versions in rawtisserie.com's library
 * (`samples.ts`), which the public developer keeps (none: the whole frame). Apart from
 * `samples.ts`, which imports the files, so that `scripts/landing-thumbs.ts` reads it in Node too.
 */
import type { ModuleParams } from '@rawtisserie/pipeline';

export const FRAMING: Record<string, Partial<ModuleParams['geometry']> | undefined> = {
  stockholm: { angle: 0.67, vertical: 4.69, autoCrop: 'aspect' },
  brooklyn: { flipHorizontal: true },
  cappadocia: undefined,
  florence: {
    angle: -1.1512,
    vertical: 10.1756,
    aspect: 0.0229,
    autoCrop: 'off',
    crop: { x: 0.041179, y: 0.029701, width: 0.944895, height: 0.942548 },
  },
  beach: {
    angle: 1.31,
    vertical: 3.27,
    aspect: 0.00628,
    autoCrop: 'off',
    crop: { x: 0.002957, y: 0.03788, width: 0.942823, height: 0.92584 },
  },
};
