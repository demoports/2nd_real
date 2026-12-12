// Evaluate explicitly supplied drawing-pass snapshots, without changing production pacing.
// The supplied state can be an image-derived hypothesis; an exact result alone
// does not establish its timing. See verification/plasma-pass-diagnostic.json.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { args, createRenderer, readImage, compare, ROOT } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';

const options = args();
if (!options.reference || !options.state || !options.time) {
  throw new Error('--reference <PNG> --state <JSON> --time <canonical seconds> required');
}
const state = JSON.parse(readFileSync(options.state));
const sourcePath = resolve(ROOT, 'js/parts/PLZ.js');
// Expose two private pure functions in an isolated module, preserving the
// production module and making the formula under investigation explicit.
let source = readFileSync(sourcePath, 'utf8').replace(/from '(\.\.?\/[^']+)'/g,
  (_, value) => `from '${new URL(value, pathToFileURL(sourcePath)).href}'`);
source += '\nexport { plasmaParameters, plasmaValue };';
const { plasmaParameters, plasmaValue } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const renderer = await createRenderer();
const base = renderer.render(Number(options.time));
const reference = readImage(options.reference);
if (reference.height !== 400 || ![320, 640].includes(reference.width)) throw new Error('Expected PLZ physical raster');
const image = { width: reference.width, height: 400, rgb: Buffer.alloc(reference.width * 400 * 3) };
for (let pixel = 0; pixel < image.rgb.length; pixel += 3) {
  for (let component = 0; component < 3; component++) {
    image.rgb[pixel + component] = vga6ToRgb8(base.palette[component] >> 2);
  }
}
const snapshots = state.parameterStates;
const parameters = new Map();
function at(frame) {
  if (!parameters.has(frame)) parameters.set(frame, plasmaParameters(frame));
  return parameters.get(frame);
}
for (let y = 0; y < 280; y++) {
  const screenY = y + state.raster.lineCompare + 1;
  if (screenY >= 400) break;
  for (let x = 0; x < 320; x++) {
    const oddColumn = (x + state.raster.pelPan) & 1;
    const column = (x + state.raster.pelPan) >> 2;
    let parameters;
    if (state.scanout) {
      const span = state.scanout[y][oddColumn].find(([first, end]) => column >= first && column < end);
      if (!span) throw new Error(`Missing traced pixel group ${column} at row ${y}`);
      parameters = state.parameterSets[span[2]];
    } else {
      const kind = ((y & 1) ^ oddColumn) ? 'k' : 'l';
      const group = `${kind}${y & 1 ? 'Odd' : 'Even'}`;
      const override = (snapshots[`${group}Overrides`] ?? []).find(entry => (
        y >= entry.sourceRowFirst && y <= entry.sourceRowLast
      ));
      const parameterFrame = override?.parameterFrame ?? snapshots[`${group}SourceRows`];
      parameters = at(parameterFrame)[kind];
    }
    const value = plasmaValue(renderer.demo.effects.plz.assets, y, column, parameters);
    for (let doubled = 0; doubled < image.width / 320; doubled++) {
      const pixel = (screenY * image.width + x * image.width / 320 + doubled) * 3;
      for (let component = 0; component < 3; component++) {
        image.rgb[pixel + component] = vga6ToRgb8(base.palette[value * 3 + component] >> 2);
      }
    }
  }
}
console.log(JSON.stringify({
  interpretation: 'Comparison of supplied pass-state hypothesis; this does not verify the timing model',
  canonicalTime: base.time,
  sourceFrame: Math.floor(base.localTime * 70 + 1e-7),
  comparison: compare(reference, image, { difference: false }),
}, null, 2));
