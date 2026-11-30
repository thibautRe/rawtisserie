/**
 * A grid over a view of a photo, labelled in fractions of the whole frame: what an agent
 * reads positions from to draw a mask (roadmap 8.17). A view of a region gets the lines
 * of the whole frame that cross it, finer as the region is smaller.
 */

const STEPS = [0.1, 0.05, 0.02, 0.01, 0.005];

/** The grid's spacing for a region `span` wide (fractions of the frame): 6 to 12 lines across, or the finest. */
export function gridStep(span: number): number {
  return STEPS.find((s) => span / s >= 6) ?? STEPS.at(-1)!;
}

const label = (v: number, step: number) => v.toFixed(step < 0.01 ? 3 : 2);

/** An SVG of `width × height` pixels: the grid over `region` (`[x0, y0, x1, y1]`, fractions of the frame). */
export function gridSvg(width: number, height: number, region: [number, number, number, number]): string {
  const [x0, y0, x1, y1] = region;
  const step = gridStep(Math.max(x1 - x0, y1 - y0));
  const font = Math.round(Math.max(11, Math.min(16, Math.max(width, height) / 70)));
  const lines: string[] = [];
  const texts: string[] = [];
  const text = (x: number, y: number, s: string, anchor: string) =>
    texts.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" font-size="${font}">${s}</text>`);
  for (let i = Math.ceil(x0 / step - 1e-9); i * step <= x1 + 1e-9; i++) {
    const v = i * step;
    const x = ((v - x0) / (x1 - x0)) * width;
    if (x < 1 || x > width - 1) continue;
    lines.push(`M${x.toFixed(1)} 0V${height}`);
    text(x + 3, font + 2, label(v, step), 'start');
  }
  for (let j = Math.ceil(y0 / step - 1e-9); j * step <= y1 + 1e-9; j++) {
    const v = j * step;
    const y = ((v - y0) / (y1 - y0)) * height;
    if (y < 1 || y > height - 1) continue;
    lines.push(`M0 ${y.toFixed(1)}H${width}`);
    if (y > font * 2) text(3, y - 3, label(v, step), 'start');
  }
  const d = lines.join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<path d="${d}" stroke="black" stroke-opacity="0.5" stroke-width="3" fill="none"/>` +
    `<path d="${d}" stroke="white" stroke-opacity="0.8" stroke-width="1" fill="none"/>` +
    `<g font-family="sans-serif" fill="white" stroke="black" stroke-width="3" paint-order="stroke">${texts.join('')}</g>` +
    `</svg>`
  );
}
