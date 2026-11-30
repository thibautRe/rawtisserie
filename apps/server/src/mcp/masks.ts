/**
 * Masks as agents draw them (roadmap 8.17): shapes in the frame they see (`view_photo`,
 * fractions of its width and height), converted to the recipe's shapes in the sensor
 * frame through the recipe's `SensorMapping`, and back. Stored on the sensor, they
 * follow later crops and rotations as the developer's do.
 */
import {
  type EllipseShape,
  type GradientShape,
  type PathNode,
  type PathShape,
  type Point,
  type SensorMapping,
  type Shape,
  type ShapeOp,
  fromSensor,
  toSensor,
} from '@rawtisserie/pipeline';
import type { VersionFrame } from '@rawtisserie/api';

/** A shape as an agent gives it; positions are fractions of the frame, `[x, y]`. */
export type AgentShape = { op?: ShapeOp } & (
  | {
      type: 'ellipse';
      center: Point;
      /** Its width and height, in fractions of the frame's width and height (before `rotation`). */
      size: [number, number];
      /** Degrees, clockwise. */
      rotation?: number;
      /** How far it fades out beyond its edge, in fractions of the frame's shorter side. */
      feather?: number;
      opacity?: number;
    }
  | {
      type: 'gradient';
      /** 0 at and behind `from`, rising to 1 at `to` and beyond. */
      from: Point;
      to: Point;
      opacity?: number;
    }
  | {
      type: 'polygon';
      points: Point[];
      /** Smooth curves through the points (the default), or straight sides. */
      smooth?: boolean;
      feather?: number;
      opacity?: number;
    }
  /** Another instance's mask, as it applies it (an earlier instance of a maskable kind). */
  | { type: 'mask'; module: string; invert?: boolean; opacity?: number }
  /** A shape of the mask already (`get_mask` names them): kept as it is. */
  | { type: 'existing'; shape: string }
);

/** A shape as an agent reads it back: what it may give again, with the shape's id. */
export type ReadShape = { shape: string; op: ShapeOp } & (
  Exclude<AgentShape, { type: 'existing' }> | { type: 'brush'; brushPoints: number; note: string }
);

type Frame = Pick<VersionFrame, 'width' | 'height' | 'mapping'>;
type Vec = [number, number];

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const len = (v: Vec) => Math.hypot(v[0], v[1]);
const round = (v: number, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;
const roundPoint = (p: Vec): Point => [round(p[0]), round(p[1])];

/** Sensor pixels of a point of the frame in pixels. */
function sensorPx(f: Frame, [x, y]: Vec): Vec {
  const [u, v] = toSensor(f.mapping, x / f.width, y / f.height);
  return [u * f.mapping.width, v * f.mapping.height];
}

/** Frame pixels of a point in sensor pixels. */
function framePx(f: Frame, [u, v]: Vec): Vec {
  const [x, y] = fromSensor(f.mapping, u / f.mapping.width, v / f.mapping.height);
  return [x * f.width, y * f.height];
}

const px = (f: Frame, p: Point): Vec => [p[0] * f.width, p[1] * f.height];
const fraction = (f: Frame, p: Vec): Point => roundPoint([p[0] / f.width, p[1] / f.height]);
/** Shapes' lengths are fractions of the sensor's shorter side. */
const unit = (m: SensorMapping) => Math.min(m.width, m.height);
/** Sensor pixels per frame pixel around frame pixel `at`. */
function scaleAt(f: Frame, at: Vec): number {
  const a = sensorPx(f, at);
  const b = sensorPx(f, [at[0] + 1, at[1]]);
  const c = sensorPx(f, [at[0], at[1] + 1]);
  return (len(sub(b, a)) + len(sub(c, a))) / 2;
}

/** Normalised sensor coordinates of sensor pixels. */
const normalised = (f: Frame, p: Vec): Point => [p[0] / f.mapping.width, p[1] / f.mapping.height];

/**
 * The recipe's shape for an agent's (not `existing`; `mask` needs the source checked
 * by the caller). Feathers are converted from the frame's shorter side to the sensor's.
 */
export function toRecipeShape(f: Frame, s: Exclude<AgentShape, { type: 'existing' }>): Shape {
  const shorter = Math.min(f.width, f.height);
  switch (s.type) {
    case 'ellipse': {
      const c = px(f, s.center);
      const r = ((s.rotation ?? 0) * Math.PI) / 180;
      const [hx, hy] = [(s.size[0] * f.width) / 2, (s.size[1] * f.height) / 2];
      const sc = sensorPx(f, c);
      const a = sub(sensorPx(f, [c[0] + Math.cos(r) * hx, c[1] + Math.sin(r) * hx]), sc);
      const b = sub(sensorPx(f, [c[0] - Math.sin(r) * hy, c[1] + Math.cos(r) * hy]), sc);
      return {
        type: 'ellipse',
        center: normalised(f, sc),
        radii: [len(a) / unit(f.mapping), len(b) / unit(f.mapping)],
        rotation: Math.atan2(a[1], a[0]),
        feather: ((s.feather ?? 0) * shorter * scaleAt(f, c)) / unit(f.mapping),
        opacity: s.opacity ?? 1,
      } satisfies EllipseShape;
    }
    case 'gradient': {
      const from = sensorPx(f, px(f, s.from));
      const to = sensorPx(f, px(f, s.to));
      const d = sub(to, from);
      return {
        type: 'gradient',
        anchor: normalised(f, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]),
        angle: Math.atan2(d[1], d[0]),
        feather: len(d) / unit(f.mapping),
        opacity: s.opacity ?? 1,
      } satisfies GradientShape;
    }
    case 'polygon': {
      const pts = s.points.map((p) => px(f, p));
      const n = pts.length;
      const points = pts.map((p, i): PathNode => {
        // Catmull-Rom's tangents, in the frame: a closed curve through the points.
        const t: Vec =
          s.smooth === false
            ? [0, 0]
            : [
                (pts[(i + 1) % n]![0] - pts[(i + n - 1) % n]![0]) / 6,
                (pts[(i + 1) % n]![1] - pts[(i + n - 1) % n]![1]) / 6,
              ];
        const at = normalised(f, sensorPx(f, p));
        const before = normalised(f, sensorPx(f, [p[0] - t[0], p[1] - t[1]]));
        const after = normalised(f, sensorPx(f, [p[0] + t[0], p[1] + t[1]]));
        return [at[0], at[1], before[0], before[1], after[0], after[1]];
      });
      const centre: Vec = [pts.reduce((a, p) => a + p[0], 0) / n, pts.reduce((a, p) => a + p[1], 0) / n];
      return {
        type: 'path',
        points,
        feather: ((s.feather ?? 0) * shorter * scaleAt(f, centre)) / unit(f.mapping),
        opacity: s.opacity ?? 1,
      } satisfies PathShape;
    }
    case 'mask':
      return { type: 'raster', source: s.module, invert: !!s.invert, opacity: s.opacity ?? 1 };
  }
}

/** A recipe's shape as an agent reads it, in the frame. */
export function toAgentShape(f: Frame, id: string, op: ShapeOp, s: Shape): ReadShape {
  const shorter = Math.min(f.width, f.height);
  const sensor = (p: Point): Vec => [p[0] * f.mapping.width, p[1] * f.mapping.height];
  switch (s.type) {
    case 'ellipse': {
      const c = sensor(s.center);
      const [cos, sin] = [Math.cos(s.rotation), Math.sin(s.rotation)];
      const [rx, ry] = [s.radii[0] * unit(f.mapping), s.radii[1] * unit(f.mapping)];
      const fc = framePx(f, c);
      const a = sub(framePx(f, [c[0] + cos * rx, c[1] + sin * rx]), fc);
      const b = sub(framePx(f, [c[0] - sin * ry, c[1] + cos * ry]), fc);
      const scale = scaleAt(f, fc);
      return {
        shape: id,
        op,
        type: 'ellipse',
        center: fraction(f, fc),
        size: [round((2 * len(a)) / f.width), round((2 * len(b)) / f.height)],
        rotation: round((Math.atan2(a[1], a[0]) * 180) / Math.PI, 1),
        feather: round((s.feather * unit(f.mapping)) / scale / shorter),
        opacity: s.opacity,
      };
    }
    case 'gradient': {
      const c = sensor(s.anchor);
      const half = (s.feather * unit(f.mapping)) / 2;
      const d: Vec = [Math.cos(s.angle) * half, Math.sin(s.angle) * half];
      return {
        shape: id,
        op,
        type: 'gradient',
        from: fraction(f, framePx(f, [c[0] - d[0], c[1] - d[1]])),
        to: fraction(f, framePx(f, [c[0] + d[0], c[1] + d[1]])),
        opacity: s.opacity,
      };
    }
    case 'path': {
      const pts = s.points.map((n) => framePx(f, sensor([n[0], n[1]])));
      const smooth = s.points.some((n) => n[2] !== n[0] || n[3] !== n[1] || n[4] !== n[0] || n[5] !== n[1]);
      const n = pts.length;
      const centre: Vec = [pts.reduce((a, p) => a + p[0], 0) / n, pts.reduce((a, p) => a + p[1], 0) / n];
      return {
        shape: id,
        op,
        type: 'polygon',
        points: pts.map((p) => fraction(f, p)),
        smooth,
        feather: round((s.feather * unit(f.mapping)) / scaleAt(f, centre) / shorter),
        opacity: s.opacity,
      };
    }
    case 'brush':
      return {
        shape: id,
        op,
        type: 'brush',
        brushPoints: s.points.length,
        note: 'Painted in the app: keep it with {type: "existing", shape}',
      };
    case 'raster':
      return { shape: id, op, type: 'mask', module: s.source, invert: s.invert, opacity: s.opacity };
  }
}
