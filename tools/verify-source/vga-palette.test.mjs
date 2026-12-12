import assert from 'node:assert/strict';
import test from 'node:test';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

// DOSBox-X src/hardware/vga_dac.cpp, dacexpand() in six-bit mode. These are
// reference output bytes, kept literal so the expectation does not reuse the
// production conversion. The prior floor(v * 255 / 63) differed at 30 levels.
const referenceLevels = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60,
  65, 69, 73, 77, 81, 85, 89, 93, 97, 101, 105, 109, 113, 117, 121, 125,
  130, 134, 138, 142, 146, 150, 154, 158, 162, 166, 170, 174, 178, 182, 186, 190,
  195, 199, 203, 207, 211, 215, 219, 223, 227, 231, 235, 239, 243, 247, 251, 255,
];

test('all VGA DAC levels and Canvas presentation paths match the reference expansion', () => {
  assert.deepEqual(Array.from({ length: 64 }, (_, value) => vga6ToRgb8(value)), referenceLevels);
  const originalDocument = globalThis.document;
  globalThis.document = { createElement() {
    const canvas = {};
    canvas.getContext = () => ({
      createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
      putImageData(data) { canvas.rgba = data.data.slice(); },
    });
    return canvas;
  } };
  try {
    const screen = new IndexedFramebuffer(64, 1);
    const palette = new Uint8ClampedArray(768);
    const rgb6 = new Uint8Array(64 * 3);
    for (let value = 0; value < 64; value += 1) {
      screen.pixels[value] = value;
      palette.fill(value << 2, value * 3, value * 3 + 3);
      rgb6.fill(value, value * 3, value * 3 + 3);
    }
    screen.setPalette(palette);
    const expected = Uint8ClampedArray.from(referenceLevels.flatMap(value => [value, value, value, 255]));
    assert.deepEqual(screen.renderCanvas().rgba, expected, 'indexed framebuffer');
    screen.setPresentationFrame(screen.pixels, 64, 1);
    assert.deepEqual(screen.renderCanvas().rgba, expected, 'indexed presentation override');
    screen.setPresentationFrame(screen.pixels, 64, 1, { resolvedRgb6: rgb6 });
    assert.deepEqual(screen.renderCanvas().rgba, expected, 'resolved raster RGB6 override');
    const paletteEvents = referenceLevels.flatMap((_, value) => [0, 1, 2].map(component => ({
      pixelOffset: value, index: 0, component, value,
    })));
    screen.setPresentationFrame(new Uint8Array(64), 64, 1, { paletteEvents });
    assert.deepEqual(screen.renderCanvas().rgba, expected, 'mid-raster palette events');
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});
