// Canvas2D presentation for indexed VGA pages: 320x200, ALKU/DDSTARS 320x400,
// and ENDSCRL 640x400. Effects write indices; presentation converts to RGBA.

// Default logical page; present() adopts each part's native raster size.
export const WIDTH = 320;
export const HEIGHT = 200;

const PALETTE_SIZE = 256 * 3;

// Cache DAC expansion and platform byte order for per-frame palette uploads.
const VGA6_TO_RGB8 = Uint8Array.from(
  // Match the reference VGA DAC's bit replication. Truncating v * 255 / 63
  // makes 30 of the 64 levels one unit darker than DOSBox-X's raw scanout.
  { length: 64 }, (_, value) => (value << 2) | (value >>> 4),
);
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x0a0b0c0d]).buffer)[0] === 0x0d;

export function createCanvas(width = WIDTH, height = HEIGHT) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function context2d(canvas, options = {}) {
  const context = canvas.getContext('2d', options);
  if (!context) throw new Error('Canvas2D is not available');
  context.imageSmoothingEnabled = false;
  return context;
}

// Expand a six-bit DAC channel for display. Framebuffer palettes retain vga6 << 2
// bytes for source arithmetic.
export function vga6ToRgb8(value) {
  return VGA6_TO_RGB8[Math.max(0, Math.min(63, value | 0))];
}

// Inputs must be constrained to 0..63; clamped-array saturation does not match
// VGA wraparound.
export function expandPalette6(source, output = new Uint8ClampedArray(768)) {
  for (let index = 0; index < output.length; index += 1) output[index] = source[index] << 2;
  return output;
}

export function resolveIndexedRaster6(
  pixels, palette, paletteEvents = [], output = new Uint8Array(pixels.length * 3),
) {
  const activePalette = Uint8Array.from(palette, (component) => component >>> 2);
  let eventIndex = 0;
  let latchedRed = 0;
  let latchedGreen = 0;
  for (let pixel = 0; pixel < pixels.length; pixel += 1) {
    while (eventIndex < paletteEvents.length
        && paletteEvents[eventIndex].pixelOffset <= pixel) {
      const event = paletteEvents[eventIndex];
      const component = typeof event.component === 'string'
        ? { r: 0, g: 1, b: 2 }[event.component] : event.component;
      if (component === 0) latchedRed = event.value;
      else if (component === 1) latchedGreen = event.value;
      else if (component === 2) {
        const committed = event.committedRgb ?? [latchedRed, latchedGreen, event.value];
        activePalette.set(committed, event.index * 3);
      }
      eventIndex += 1;
    }
    const source = pixels[pixel] * 3;
    const target = pixel * 3;
    output[target] = activePalette[source];
    output[target + 1] = activePalette[source + 1];
    output[target + 2] = activePalette[source + 2];
  }
  return output;
}

export function grayscalePalette() {
  const palette = new Uint8ClampedArray(PALETTE_SIZE);
  for (let color = 0; color < 256; color += 1) {
    palette[color * 3] = color;
    palette[color * 3 + 1] = color;
    palette[color * 3 + 2] = color;
  }
  return palette;
}

// Shared palette and indexed-drawing helpers; source arithmetic stays local.
export function fadePalette(source, amount, target = 0) {
  const factor = Math.max(0, Math.min(1, amount));
  const output = new Uint8ClampedArray(PALETTE_SIZE);
  const targetColor = Array.isArray(target) || ArrayBuffer.isView(target)
    ? target
    : [target, target, target];
  for (let index = 0; index < PALETTE_SIZE; index += 1) {
    const goal = targetColor[index % 3] ?? 0;
    output[index] = source[index] + (goal - source[index]) * factor;
  }
  return output;
}

export function cyclePalette(source, first, last, offset) {
  const output = Uint8ClampedArray.from(source);
  const count = Math.max(0, last - first + 1);
  if (!count) return output;
  const shift = ((offset % count) + count) % count;
  for (let color = 0; color < count; color += 1) {
    const from = (first + color) * 3;
    const to = (first + ((color + shift) % count)) * 3;
    output[to] = source[from];
    output[to + 1] = source[from + 1];
    output[to + 2] = source[from + 2];
  }
  return output;
}

export class IndexedFramebuffer {
  constructor(width = WIDTH, height = HEIGHT) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height);
    this.palette = grayscalePalette();
    this.canvas = null;
    this.context = null;
    this.imageData = null;
    this.image32 = null;
    this.presentationFrame = null;
    this.presentationCanvas = null;
    this.presentationContext = null;
    this.presentationImageData = null;
    this.presentationImage32 = null;
    this.rgbaPalette = new Uint32Array(256);
    this.paletteDirty = true;
  }

  clearPresentationFrame() {
    this.presentationFrame = null;
  }

  setPresentationFrame(pixels, width, height, { paletteEvents = null, resolvedRgb6 = null } = {}) {
    const frameWidth = width | 0;
    const frameHeight = height | 0;
    if (!(pixels instanceof Uint8Array)
        || frameWidth <= 0 || frameHeight <= 0
        || pixels.length !== frameWidth * frameHeight) {
      throw new TypeError('Presentation frame must be a complete indexed raster');
    }
    if (resolvedRgb6 !== null
        && (!(resolvedRgb6 instanceof Uint8Array) || resolvedRgb6.length !== pixels.length * 3)) {
      throw new TypeError('Resolved presentation color must be a complete RGB6 raster');
    }
    this.presentationFrame = {
      pixels, width: frameWidth, height: frameHeight,
      ...(paletteEvents ? { paletteEvents } : {}),
      ...(resolvedRgb6 ? { resolvedRgb6 } : {}),
    };
  }

  clear(color = 0) {
    this.pixels.fill(color & 255);
  }

  setPalette(palette, start = 0) {
    if (!palette) return;
    const target = Math.max(0, start | 0) * 3;
    const room = PALETTE_SIZE - target;
    if (room <= 0) return;
    // Truncate offset uploads at the DAC boundary. Use slice because palette may
    // be a plain Array rather than a typed array.
    const source = palette.length > room ? palette.slice(0, room) : palette;
    this.palette.set(source, target);
    this.paletteDirty = true;
  }

  // An out-of-page source coordinate is an arithmetic error, not a clipped pixel.
  setPixel(x, y, color) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) {
      throw new RangeError(
        `setPixel(${ix}, ${iy}) is outside the ${this.width}x${this.height} page`,
      );
    }
    this.pixels[iy * this.width + ix] = color & 255;
  }

  // ENDSCRL requires vertical clipping. Reject horizontal overflow because a
  // typed-array fill would otherwise wrap into the next row.
  fillRect(x, y, width, height, color) {
    const left = x | 0;
    const right = Math.ceil(x + width);
    if (left < 0 || right > this.width) {
      throw new RangeError(
        `fillRect columns ${left}..${right} leave the ${this.width}-pixel page`,
      );
    }
    const top = Math.max(0, y | 0);
    const bottom = Math.min(this.height, Math.ceil(y + height));
    for (let row = top; row < bottom; row += 1) {
      this.pixels.fill(color & 255, row * this.width + left, row * this.width + right);
    }
  }

  getPixel(x, y) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.width || iy >= this.height) return 0;
    return this.pixels[iy * this.width + ix];
  }

  blit(source, dx = 0, dy = 0, options = {}) {
    const sourcePixels = source.pixels ?? source;
    const sourceWidth = source.width ?? options.width;
    const sourceHeight = source.height ?? options.height;
    if (!sourcePixels || !sourceWidth || !sourceHeight) return;
    const transparent = options.transparent;
    const sourceX = options.sourceX ?? 0;
    const sourceY = options.sourceY ?? 0;
    const copyWidth = options.copyWidth ?? sourceWidth;
    const copyHeight = options.copyHeight ?? sourceHeight;
    for (let sy = 0; sy < copyHeight; sy += 1) {
      const ty = (dy | 0) + sy;
      const py = sourceY + sy;
      if (ty < 0 || ty >= this.height || py < 0 || py >= sourceHeight) continue;
      for (let sx = 0; sx < copyWidth; sx += 1) {
        const tx = (dx | 0) + sx;
        const px = sourceX + sx;
        if (tx < 0 || tx >= this.width || px < 0 || px >= sourceWidth) continue;
        const color = sourcePixels[py * sourceWidth + px];
        if (transparent === undefined || color !== transparent) {
          this.pixels[ty * this.width + tx] = color;
        }
      }
    }
  }

  line(x0, y0, x1, y1, color) {
    let ax = Math.round(x0);
    let ay = Math.round(y0);
    const bx = Math.round(x1);
    const by = Math.round(y1);
    const dx = Math.abs(bx - ax);
    const sx = ax < bx ? 1 : -1;
    const dy = -Math.abs(by - ay);
    const sy = ay < by ? 1 : -1;
    let error = dx + dy;
    while (true) {
      if (ax >= 0 && ay >= 0 && ax < this.width && ay < this.height) {
        this.pixels[ay * this.width + ax] = color & 255;
      }
      if (ax === bx && ay === by) break;
      const twice = error * 2;
      if (twice >= dy) { error += dy; ax += sx; }
      if (twice <= dx) { error += dx; ay += sy; }
    }
  }

  polygon(points, color) {
    if (!points || points.length < 3) return;
    let minY = this.height - 1;
    let maxY = 0;
    for (const point of points) {
      minY = Math.min(minY, Math.ceil(point[1]));
      maxY = Math.max(maxY, Math.floor(point[1]));
    }
    minY = Math.max(0, minY);
    maxY = Math.min(this.height - 1, maxY);
    const intersections = [];
    for (let y = minY; y <= maxY; y += 1) {
      intersections.length = 0;
      const scanY = y + 0.5;
      for (let index = 0; index < points.length; index += 1) {
        const a = points[index];
        const b = points[(index + 1) % points.length];
        if ((a[1] <= scanY && b[1] > scanY) || (b[1] <= scanY && a[1] > scanY)) {
          intersections.push(a[0] + (scanY - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        }
      }
      intersections.sort((a, b) => a - b);
      for (let edge = 0; edge + 1 < intersections.length; edge += 2) {
        const left = Math.max(0, Math.ceil(intersections[edge]));
        const right = Math.min(this.width - 1, Math.floor(intersections[edge + 1]));
        if (right >= left) this.pixels.fill(color & 255, y * this.width + left, y * this.width + right + 1);
      }
    }
  }

  ensureCanvas() {
    if (this.canvas) return;
    this.canvas = createCanvas(this.width, this.height);
    this.context = context2d(this.canvas);
    this.imageData = this.context.createImageData(this.width, this.height);
    this.image32 = new Uint32Array(this.imageData.data.buffer);
  }

  updateRgbaPalette() {
    if (!this.paletteDirty) return;
    for (let color = 0; color < 256; color += 1) {
      const offset = color * 3;
      // Preserve vga6 << 2 bytes for source arithmetic; expand DAC 63 to Canvas
      // 255 only during presentation.
      const red = VGA6_TO_RGB8[this.palette[offset] >>> 2];
      const green = VGA6_TO_RGB8[this.palette[offset + 1] >>> 2];
      const blue = VGA6_TO_RGB8[this.palette[offset + 2] >>> 2];
      this.rgbaPalette[color] = LITTLE_ENDIAN
        ? (0xff000000 | (blue << 16) | (green << 8) | red) >>> 0
        : ((red << 24) | (green << 16) | (blue << 8) | 0xff) >>> 0;
    }
    this.paletteDirty = false;
  }

  renderCanvas(palette = null) {
    if (palette) this.setPalette(palette);
    this.updateRgbaPalette();
    if (this.presentationFrame) {
      const {
        pixels, width, height, paletteEvents = null, resolvedRgb6 = null,
      } = this.presentationFrame;
      if (!this.presentationCanvas
          || this.presentationCanvas.width !== width
          || this.presentationCanvas.height !== height) {
        this.presentationCanvas = createCanvas(width, height);
        this.presentationContext = context2d(this.presentationCanvas);
        this.presentationImageData = this.presentationContext.createImageData(width, height);
        this.presentationImage32 = new Uint32Array(this.presentationImageData.data.buffer);
      }
      if (paletteEvents || resolvedRgb6) {
        const rgb6 = resolvedRgb6 ?? resolveIndexedRaster6(pixels, this.palette, paletteEvents);
        for (let index = 0; index < pixels.length; index += 1) {
          const offset = index * 3;
          const red = VGA6_TO_RGB8[rgb6[offset]];
          const green = VGA6_TO_RGB8[rgb6[offset + 1]];
          const blue = VGA6_TO_RGB8[rgb6[offset + 2]];
          this.presentationImage32[index] = LITTLE_ENDIAN
            ? (0xff000000 | (blue << 16) | (green << 8) | red) >>> 0
            : ((red << 24) | (green << 16) | (blue << 8) | 0xff) >>> 0;
        }
      } else {
        for (let index = 0; index < pixels.length; index += 1) {
          this.presentationImage32[index] = this.rgbaPalette[pixels[index]];
        }
      }
      this.presentationContext.putImageData(this.presentationImageData, 0, 0);
      return this.presentationCanvas;
    }

    this.ensureCanvas();
    for (let index = 0; index < this.pixels.length; index += 1) {
      this.image32[index] = this.rgbaPalette[this.pixels[index]];
    }
    this.context.putImageData(this.imageData, 0, 0);
    return this.canvas;
  }
}

export function present(display, framebuffer, palette = null) {
  const source = framebuffer.renderCanvas(palette);
  const sourceWidth = source.width ?? framebuffer.width;
  const sourceHeight = source.height ?? framebuffer.height;
  const { canvas } = display;
  // Draw 1:1 at the native raster and let CSS stretch once to the 4:3 stage.
  // Fixed intermediate scaling would unevenly duplicate scanlines (for example,
  // 400 to 480) before the device-resolution resample.
  if (canvas && (canvas.width !== sourceWidth || canvas.height !== sourceHeight)) {
    canvas.width = sourceWidth;
    canvas.height = sourceHeight;
    // Resizing the backing store resets every context attribute.
    display.imageSmoothingEnabled = false;
  }
  display.drawImage(source, 0, 0);
}

export function downloadCanvas(canvas, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  link.click();
}
