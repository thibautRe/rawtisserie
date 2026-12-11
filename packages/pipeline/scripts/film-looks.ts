/**
 * The built-in film looks (colour balance presets) as `cargo run --example film_looks`
 * reads them: `node packages/pipeline/scripts/film-looks.ts > looks.json`.
 */
import { FILM_LOOKS } from '../src/presets.ts';

const looks = FILM_LOOKS.map((p) => ({ name: p.name, params: (p.payload as { params: object }).params }));
console.log(JSON.stringify(looks, null, 2));
