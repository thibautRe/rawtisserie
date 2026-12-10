/**
 * RAWtisserie's logo (roadmap M9; the ideas that led to it are on `/ui/logo`, this is
 * 3c.5.5): a drumstick under a pie lattice, browning from crust at the top to well done
 * at the bottom in three even bands. Flat, no shading. Smaller marks get fewer, wider
 * strips, so a 16 px favicon still shows a weave. `assets/favicon.svg` (16 px drawing)
 * and `assets/logo.svg` (large drawing, for the app icons) are copies made by
 * `scripts/logo-svgs.ts`: run it again when this changes.
 */
import { Box, HStack, Stack, Text } from '@chakra-ui/react';
import { type ReactNode, useId } from 'react';

/** From raw to well done; the bands use the golden half and the crust. */
const DONENESS = ['#f2b5a4', '#eb9a6a', '#dd8237', '#b8601f', '#7d3c18'];
const CRUST = '#f0c38a';
const BONE = '#efdcbc';
const EDGE = '#6e3415';
/** The meat's filling, between the strips. */
const FILLING = '#5a2c12';
/** The outline's width, in 64ths of the mark: the same for the bone and the meat. */
const LINE = 1.6;
/** Bone to the top left: the bone is drawn along +x, then turned. */
const BONE_TRANSFORM = 'translate(37 37) rotate(225)';
/** Where the bands run, top to bottom of the meat on the page. */
const MEAT_TOP = 22;
const MEAT_BOTTOM = 53.5;

function mix(a: string, b: string, t: number) {
  const ch = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
  const out = [0, 1, 2].map((k) => Math.round(ch(a, k) + (ch(b, k) - ch(a, k)) * t));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** The three bands, top to bottom: crust, golden, done; the warp a shade deeper than the weft. */
const BANDS = {
  weft: [CRUST, DONENESS[2]!, DONENESS[3]!],
  warp: [mix(CRUST, DONENESS[2]!, 0.35), DONENESS[3]!, DONENESS[4]!],
};

/**
 * The meat, on the page: its top one straight line from the rounded corner by the bone to
 * where it turns into the round body, its left side going down from that corner, leaning
 * a little to the right, into the body without a corner.
 */
const MEAT = (() => {
  const top = 24;
  const left = 20.6;
  const lean = 1.5;
  const r = 2.5;
  const f = (n: number) => +n.toFixed(2);
  const end = { x: left + lean, y: 34.2 };
  const len = Math.hypot(lean, end.y - top - r);
  const c = { x: end.x + (lean / len) * 8, y: end.y + ((end.y - top - r) / len) * 8 };
  return [
    `M ${f(left + r)} ${top} L 34.2 ${top}`,
    `C 47.6 ${top}, 61.7 39.1, 50.4 50.4`,
    `C 39.1 61.7, ${f(c.x)} ${f(c.y)}, ${f(end.x)} ${end.y}`,
    `L ${left} ${f(top + r)} Q ${left} ${top}, ${f(left + r)} ${top} Z`,
  ].join(' ');
})();

/** The strips' pitch, in 64ths: wider when small, so a few strips fit each band. */
const pitchFor = (size: number) => (size <= 20 ? 10.625 : size < 48 ? 8.5 : 7);

/**
 * The lattice, square to the page: weft strips across, warp strips down, the weft on top
 * where row + column is even, the filling showing in thin cuts either side of the strip on
 * top (the weave without shading). Each strand is painted by a gradient in three even
 * bands, cut straight across the page.
 */
function Lattice({ pitch, id }: { pitch: number; id: string }) {
  const thread = pitch * 0.64;
  const cut = pitch * 0.1;
  const gradient = (strand: 'weft' | 'warp') => (
    <linearGradient
      id={`${id}-${strand}`}
      gradientUnits="userSpaceOnUse"
      x1="37"
      y1={MEAT_TOP}
      x2="37"
      y2={MEAT_BOTTOM}
    >
      {BANDS[strand].flatMap((color, k) => [
        <stop key={`${k}a`} offset={k / 3} stopColor={color} />,
        <stop key={`${k}b`} offset={(k + 1) / 3} stopColor={color} />,
      ])}
    </linearGradient>
  );
  const weft = `url(#${id}-weft)`;
  const warp = `url(#${id}-warp)`;
  // Only the strips and crossings over the meat (x 18 to 56, y 22 to 56).
  const near = (v: number, lo: number, hi: number) => v > lo - pitch / 2 && v < hi + pitch / 2;
  const at = Array.from({ length: Math.ceil(40 / pitch) * 2 + 1 }, (_, k) => 37 + (k - Math.ceil(40 / pitch)) * pitch);
  const rows = at.map((y, i) => ({ y, i })).filter(({ y }) => near(y, 22, 56));
  const cols = at.map((x, j) => ({ x, j })).filter(({ x }) => near(x, 18, 56));
  const w = thread;
  const c = cut;
  const f = (n: number) => +n.toFixed(2);
  return (
    <g>
      <defs>
        {gradient('weft')}
        {gradient('warp')}
      </defs>
      <rect x="16" y="20" width="44" height="40" fill={FILLING} />
      {rows.map(({ y, i }) => (
        <rect key={`h${i}`} x="16" y={f(y - w / 2)} width="44" height={f(w)} fill={weft} />
      ))}
      {cols.map(({ x, j }) => (
        <rect key={`v${j}`} x={f(x - w / 2)} y="20" width={f(w)} height="40" fill={warp} />
      ))}
      {rows.flatMap(({ y, i }) =>
        cols.map(({ x, j }) =>
          (i + j) % 2 === 0 ? (
            // The weft over the warp, the filling either side of it; a little wider than the
            // warp it covers, or the warp's edge shows as a hairline.
            <g key={`o${i}/${j}`}>
              <rect x={f(x - w / 2)} y={f(y - w / 2 - c)} width={f(w)} height={f(w + 2 * c)} fill={FILLING} />
              <rect x={f(x - w / 2 - 0.3)} y={f(y - w / 2)} width={f(w + 0.6)} height={f(w)} fill={weft} />
            </g>
          ) : (
            <g key={`o${i}/${j}`} fill={FILLING}>
              <rect x={f(x - w / 2 - c)} y={f(y - w / 2)} width={f(c)} height={f(w)} />
              <rect x={f(x + w / 2)} y={f(y - w / 2)} width={f(c)} height={f(w)} />
            </g>
          ),
        ),
      )}
    </g>
  );
}

/** The bone, `grow` wider all round (the outline is the bone grown by `LINE`). */
function Bone({ fill, grow }: { fill: string; grow: number }) {
  return (
    <g transform={BONE_TRANSFORM} fill={fill}>
      <line x1="14" y1="0" x2="31" y2="0" stroke={fill} strokeWidth={5.4 + 2 * grow} strokeLinecap="round" />
      <circle cx="32" cy="-3.6" r={4.2 + grow} />
      <circle cx="32" cy="3.6" r={4.2 + grow} />
    </g>
  );
}

/**
 * The mark alone, as an SVG's content (viewBox 0 0 64 64), drawn for `size` px. `id`
 * prefixes its clip and gradients. The outline is the shapes grown by `LINE` rather than
 * strokes on their edges, so it's one width everywhere, the line between bone and meat too.
 */
export function MarkContent({ size, id }: { size: number; id: string }): ReactNode {
  const grown = <path d={MEAT} fill={EDGE} stroke={EDGE} strokeWidth={2 * LINE} strokeLinejoin="round" />;
  return (
    <>
      <defs>
        <clipPath id={`${id}-meat`}>
          <path d={MEAT} />
        </clipPath>
      </defs>
      <Bone fill={EDGE} grow={LINE} />
      {grown}
      <Bone fill={BONE} grow={0} />
      {grown}
      <g clipPath={`url(#${id}-meat)`}>
        <Lattice pitch={pitchFor(size)} id={id} />
      </g>
    </>
  );
}

/** The logo's mark, `size` pixels square. */
export function LogoMark({ size = 32 }: { size?: number }) {
  const id = `logo-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    // Its size inline too: inside a button, Chakra's icon styles would shrink it to the icon size.
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden
      focusable="false"
      style={{ flexShrink: 0, width: size, height: size }}
    >
      <MarkContent size={size} id={id} />
    </svg>
  );
}

/** The name: `RAW` heavier, the half of the pun people miss. */
export function Wordmark({ fontSize }: { fontSize: string }) {
  return (
    <Text as="span" fontFamily="heading" fontSize={fontSize} lineHeight="1" letterSpacing="-0.02em" whiteSpace="nowrap">
      <Box as="span" fontWeight="800">
        RAW
      </Box>
      <Box as="span" fontWeight="400">
        tisserie
      </Box>
    </Text>
  );
}

/** The tagline: a little cheeky, so small and in italics. */
export function Tagline({ fontSize = '12px' }: { fontSize?: string }) {
  return (
    <Text as="span" fontSize={fontSize} fontStyle="italic" color="fg.muted" lineHeight="1.2" whiteSpace="nowrap">
      from raw to well done
    </Text>
  );
}

/**
 * The mark and the name. `tagline`: with the tagline right under the name, the two
 * centred against the mark. `stacked`: the large mark above the name.
 */
export function Logo({
  size = 'md',
  stacked,
  tagline,
}: {
  size?: 'md' | 'lg' | 'xl';
  stacked?: boolean;
  tagline?: boolean;
}) {
  if (stacked) {
    return (
      <Stack align="center" gap="3">
        <LogoMark size={size === 'xl' ? 128 : 88} />
        <Stack align="center" gap="1.5">
          <Wordmark fontSize={size === 'xl' ? '36px' : '26px'} />
          {tagline && <Tagline fontSize={size === 'xl' ? '14px' : '12px'} />}
        </Stack>
      </Stack>
    );
  }
  // With the tagline, the mark grows to the height of both lines.
  const { mark, font, gap, small } = {
    md: { mark: 28, font: '19px', gap: '2', small: '11px' },
    lg: { mark: 40, font: '24px', gap: '2.5', small: '12px' },
    xl: { mark: 52, font: '30px', gap: '3', small: '13px' },
  }[size];
  const markSize = tagline ? Math.round(mark * 1.25) : mark;
  return (
    <HStack gap={gap} align="center">
      <LogoMark size={markSize} />
      {tagline ? (
        <Stack gap="1" align="start">
          <Wordmark fontSize={font} />
          <Tagline fontSize={small} />
        </Stack>
      ) : (
        <Wordmark fontSize={font} />
      )}
    </HStack>
  );
}
