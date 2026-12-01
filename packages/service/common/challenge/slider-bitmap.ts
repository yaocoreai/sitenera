const palettes = [
  { start: "#1d4ed8", end: "#7c3aed", glow: "#93c5fd", surface: "#1e3a8a" },
  { start: "#0f766e", end: "#0891b2", glow: "#99f6e4", surface: "#115e59" },
  { start: "#db2777", end: "#ea580c", glow: "#f9a8d4", surface: "#9d174d" },
  { start: "#2563eb", end: "#06b6d4", glow: "#bfdbfe", surface: "#1d4ed8" },
] as const;

type Rgb = readonly [number, number, number];

type Bounds = Readonly<{ minX: number; minY: number; maxX: number; maxY: number }>;

type PaintedPolygon = Readonly<{
  points: readonly (readonly [number, number])[];
  color: Rgb;
  cover: number;
  bounds: Bounds;
}>;

export function sliderBitmapUrls(input: Readonly<{
  seed: string;
  puzzleX: number;
  puzzleY: number;
  width: number;
  height: number;
  pieceWidth: number;
  pieceHeight: number;
}>) {
  const palette = palettes[hashSeed(`${input.seed}:palette`) % palettes.length] ?? palettes[0];
  const start = rgb(palette.start);
  const end = rgb(palette.end);
  const glow = rgb(palette.glow);
  const surface = rgb(palette.surface);
  const shards = mosaic(input, start, end, glow, surface);
  const accents = accentPolygons(input, start, end, glow, surface);
  const colorAt = (x: number, y: number) => smoothArtwork(shards, accents, x, y, start);
  const hole = puzzlePolygon(input.puzzleX, input.puzzleY, input.pieceWidth, input.pieceHeight);
  const piece = puzzlePolygon(0, input.puzzleY, input.pieceWidth, input.pieceHeight);
  const holeBounds = polygonBounds(hole);
  const pieceBounds = polygonBounds(piece);
  const background = paint(input.width, input.height, (x, y) => {
    const px = x + 0.5;
    const py = y + 0.5;
    const color = colorAt(px, py);
    const cover = outsideBounds(holeBounds, px, py, edgeSoftness * 2)
      ? 0
      : edgeCover(signedDistance(hole, px, py) - edgeSoftness);
    return [...mix(color, darken(color), cover), 255] as const;
  });
  const puzzle = paint(input.pieceWidth, input.height, (x, y) => {
    const px = x + 0.5;
    const py = y + 0.5;
    const cover = outsideBounds(pieceBounds, px, py, edgeSoftness * 2)
      ? 0
      : edgeCover(signedDistance(piece, px, py) + edgeSoftness);
    if (cover <= 0) return undefined;
    const color = colorAt(input.puzzleX + px, py);
    return [...color, Math.round(255 * cover)] as const;
  });
  return {
    bgUrl: pngDataUrl(background),
    puzzleUrl: pngDataUrl(puzzle),
  };
}

function mosaic(
  input: Readonly<{ seed: string; width: number; height: number }>,
  start: Rgb,
  end: Rgb,
  glow: Rgb,
  surface: Rgb,
) {
  const columns = 4;
  const rows = 3;
  const vertices: Array<Array<readonly [number, number]>> = [];
  for (let row = 0; row <= rows; row += 1) {
    const line: Array<readonly [number, number]> = [];
    for (let column = 0; column <= columns; column += 1) {
      const nudge = hashSeed(`${input.seed}:vertex:${column}:${row}`);
      const shiftX = column === 0 || column === columns ? 0 : ((nudge % 1000) / 1000 - 0.5) * (input.width / columns) * 0.46;
      const shiftY = row === 0 || row === rows ? 0 : (((nudge >>> 10) % 1000) / 1000 - 0.5) * (input.height / rows) * 0.46;
      line.push([(column / columns) * input.width + shiftX, (row / rows) * input.height + shiftY]);
    }
    vertices.push(line);
  }
  const shards: PaintedPolygon[] = [];
  let index = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const topLeft = vertices[row]?.[column];
      const topRight = vertices[row]?.[column + 1];
      const bottomRight = vertices[row + 1]?.[column + 1];
      const bottomLeft = vertices[row + 1]?.[column];
      if (!topLeft || !topRight || !bottomRight || !bottomLeft) continue;
      const flipped = hashSeed(`${input.seed}:split:${column}:${row}`) % 2 === 0;
      const pairs = flipped
        ? [[topLeft, topRight, bottomLeft], [topRight, bottomRight, bottomLeft]]
        : [[topLeft, topRight, bottomRight], [topLeft, bottomRight, bottomLeft]];
      for (const points of pairs) {
        const originX = (points[0][0] + points[1][0] + points[2][0]) / 3;
        const originY = (points[0][1] + points[1][1] + points[2][1]) / 3;
        shards.push({
          points,
          color: facetColor(input.seed, index, originX, originY, input.width, input.height, start, end, glow, surface),
          cover: 1,
          bounds: polygonBounds(points),
        });
        index += 1;
      }
    }
  }
  return shards;
}

function accentPolygons(
  input: Readonly<{ seed: string; width: number; height: number }>,
  start: Rgb,
  end: Rgb,
  glow: Rgb,
  surface: Rgb,
) {
  const specs = [
    { label: "wash", sides: 3, cover: 0.42, color: mix(glow, [255, 255, 255], 0.45) },
    { label: "slab", sides: 4, cover: 0.5, color: mix(end, glow, 0.35) },
    { label: "notch", sides: 3, cover: 0.62, color: mix(surface, start, 0.2) },
    { label: "chip", sides: 3, cover: 0.78, color: mix(glow, end, 0.25) },
  ] as const;
  return specs.map((spec) => {
    const points = irregularPolygon(input.seed, spec.label, input.width, input.height, spec.sides);
    return {
      points,
      color: spec.color,
      cover: spec.cover,
      bounds: polygonBounds(points),
    };
  });
}

function irregularPolygon(seed: string, label: string, width: number, height: number, sides: number) {
  const origin = hashSeed(`${seed}:${label}`);
  const centerX = 28 + (origin % Math.max(1, Math.round(width - 56)));
  const centerY = 22 + ((origin >>> 8) % Math.max(1, Math.round(height - 44)));
  const spin = ((origin >>> 16) % 628) / 100;
  const points: Array<[number, number]> = [];
  for (let side = 0; side < sides; side += 1) {
    const turn = hashSeed(`${seed}:${label}:v:${side}`);
    const angle = spin + (side / sides) * Math.PI * 2 + ((turn % 50) - 25) / 90;
    const radius = 42 + (turn % 86);
    points.push([centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius * 0.72]);
  }
  return points;
}

function facetColor(
  seed: string,
  index: number,
  x: number,
  y: number,
  width: number,
  height: number,
  start: Rgb,
  end: Rgb,
  glow: Rgb,
  surface: Rgb,
): Rgb {
  const across = x / Math.max(1, width);
  const down = y / Math.max(1, height);
  const swing = (hashSeed(`${seed}:facet:${index}`) % 1000) / 1000;
  let color = mix(start, end, across * 0.45 + down * 0.2 + swing * 0.35);
  const tone = hashSeed(`${seed}:tone:${index}`) % 5;
  if (tone === 0) color = mix(color, glow, 0.78);
  else if (tone === 1) color = mix(color, surface, 0.62);
  else if (tone === 2) color = mix(color, glow, 0.36);
  else if (tone === 3) color = mix(color, surface, 0.3);
  const lift = ((hashSeed(`${seed}:lift:${index}`) % 7) - 3) * 0.07;
  return shade(color, lift);
}

const edgeSoftness = 0.5;

function sampleArtwork(
  shards: readonly PaintedPolygon[],
  accents: readonly PaintedPolygon[],
  x: number,
  y: number,
  fallback: Rgb,
) {
  const hit = shards.find((shard) => contains(shard.points, x, y));
  let color = hit?.color ?? nearestShard(shards, x, y, fallback);
  for (const accent of accents) {
    if (outsideBounds(accent.bounds, x, y, edgeSoftness * 2)) continue;
    const cover = edgeCover(signedDistance(accent.points, x, y));
    if (cover <= 0) continue;
    color = mix(color, accent.color, accent.cover * cover);
  }
  return color;
}

function smoothArtwork(
  shards: readonly PaintedPolygon[],
  accents: readonly PaintedPolygon[],
  x: number,
  y: number,
  fallback: Rgb,
) {
  const hit = shards.find((shard) => contains(shard.points, x, y));
  const here = sampleArtwork(shards, accents, x, y, fallback);
  if (!hit) return here;
  const edge = boundaryDistance(hit.points, x, y);
  const cover = edgeCover(edge.distance);
  if (cover >= 1) return here;
  const step = edge.distance + edgeSoftness;
  let acrossX = x - edge.nx * step;
  let acrossY = y - edge.ny * step;
  if (shards.find((shard) => contains(shard.points, acrossX, acrossY)) === hit) {
    acrossX = x + edge.nx * step;
    acrossY = y + edge.ny * step;
  }
  const other = sampleArtwork(shards, accents, acrossX, acrossY, fallback);
  return mix(other, here, cover);
}

function polygonBounds(points: readonly (readonly [number, number])[]): Bounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    if (point[0] < minX) minX = point[0];
    if (point[1] < minY) minY = point[1];
    if (point[0] > maxX) maxX = point[0];
    if (point[1] > maxY) maxY = point[1];
  }
  return { minX, minY, maxX, maxY };
}

function outsideBounds(bounds: Bounds, x: number, y: number, pad: number) {
  return x < bounds.minX - pad || y < bounds.minY - pad || x > bounds.maxX + pad || y > bounds.maxY + pad;
}

function edgeCover(distance: number) {
  return Math.min(1, Math.max(0, (distance + edgeSoftness) / (edgeSoftness * 2)));
}

function signedDistance(points: readonly (readonly [number, number])[], x: number, y: number) {
  const { distance } = boundaryDistance(points, x, y);
  return contains(points, x, y) ? distance : -distance;
}

function boundaryDistance(points: readonly (readonly [number, number])[], x: number, y: number) {
  let best = Number.POSITIVE_INFINITY;
  let nx = 0;
  let ny = 0;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const start = points[previous];
    const end = points[index];
    if (!start || !end) continue;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const lengthSquared = dx * dx + dy * dy || 1;
    let t = ((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const closestX = start[0] + t * dx;
    const closestY = start[1] + t * dy;
    const offsetX = x - closestX;
    const offsetY = y - closestY;
    const distanceSquared = offsetX * offsetX + offsetY * offsetY;
    if (distanceSquared >= best) continue;
    best = distanceSquared;
    if (distanceSquared < 1e-8) {
      const length = Math.hypot(dx, dy) || 1;
      nx = dy / length;
      ny = -dx / length;
      continue;
    }
    const distance = Math.sqrt(distanceSquared);
    nx = offsetX / distance;
    ny = offsetY / distance;
  }
  return { distance: Math.sqrt(best), nx, ny };
}

function nearestShard(shards: readonly PaintedPolygon[], x: number, y: number, fallback: Rgb) {
  let color = fallback;
  let best = Number.POSITIVE_INFINITY;
  for (const shard of shards) {
    const originX = shard.points.reduce((sum, point) => sum + point[0], 0) / shard.points.length;
    const originY = shard.points.reduce((sum, point) => sum + point[1], 0) / shard.points.length;
    const distance = (originX - x) ** 2 + (originY - y) ** 2;
    if (distance < best) {
      best = distance;
      color = shard.color;
    }
  }
  return color;
}

function shade(color: Rgb, amount: number): Rgb {
  const toward = amount >= 0 ? [255, 255, 255] as const : [10, 14, 28] as const;
  return mix(color, toward, Math.min(0.45, Math.abs(amount)));
}

function paint(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => readonly [number, number, number, number] | undefined,
) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = colorAt(x, y);
      if (!color || color[3] <= 0) continue;
      const offset = (y * width + x) * 4;
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }
  return { width, height, pixels };
}

function puzzlePolygon(x: number, y: number, width: number, height: number) {
  const points: Array<[number, number]> = [];
  const cursor = () => points.at(-1) ?? [x, y];
  const line = (px: number, py: number) => {
    points.push([px, py]);
  };
  const quad = (cx: number, cy: number, px: number, py: number) => {
    const [sx, sy] = cursor();
    for (let step = 1; step <= 6; step += 1) {
      const t = step / 6;
      const u = 1 - t;
      points.push([
        u * u * sx + 2 * u * t * cx + t * t * px,
        u * u * sy + 2 * u * t * cy + t * t * py,
      ]);
    }
  };
  line(x, y + 8);
  quad(x, y, x + 8, y);
  line(x + 20, y);
  quad(x + 30, y + 8, x + 40, y);
  line(x + width - 8, y);
  quad(x + width, y, x + width, y + 8);
  line(x + width, y + 20);
  quad(x + width - 8, y + 30, x + width, y + 40);
  line(x + width, y + height - 8);
  quad(x + width, y + height, x + width - 8, y + height);
  line(x + 40, y + height);
  quad(x + 30, y + height - 8, x + 20, y + height);
  line(x + 8, y + height);
  quad(x, y + height, x, y + height - 8);
  line(x, y + 40);
  quad(x + 8, y + 30, x, y + 20);
  return points;
}

function contains(polygon: readonly (readonly [number, number])[], x: number, y: number) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index];
    const prior = polygon[previous];
    if (!current || !prior) continue;
    const [xi, yi] = current;
    const [xj, yj] = prior;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function darken(color: Rgb): Rgb {
  return [Math.round(color[0] * 0.22), Math.round(color[1] * 0.22), Math.round(color[2] * 0.22)];
}

function mix(left: Rgb, right: Rgb, amount: number): Rgb {
  const ratio = Math.min(1, Math.max(0, amount));
  return [
    Math.round(left[0] + (right[0] - left[0]) * ratio),
    Math.round(left[1] + (right[1] - left[1]) * ratio),
    Math.round(left[2] + (right[2] - left[2]) * ratio),
  ];
}

function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function hashSeed(seed: string) {
  let hash = 2_166_136_261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function pngDataUrl(image: Readonly<{ width: number; height: number; pixels: Uint8Array }>) {
  return `data:image/png;base64,${base64(encodePng(image))}`;
}

function encodePng(image: Readonly<{ width: number; height: number; pixels: Uint8Array }>) {
  const rows = new Uint8Array((image.width * 4 + 1) * image.height);
  const stride = image.width * 4;
  for (let y = 0; y < image.height; y += 1) {
    const row = y * (stride + 1);
    rows[row] = 0;
    rows.set(image.pixels.subarray(y * stride, (y + 1) * stride), row + 1);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  header[8] = 8;
  header[9] = 6;
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return concat([signature, chunk("IHDR", header), chunk("IDAT", zlibStore(rows)), chunk("IEND", new Uint8Array())]);
}

function zlibStore(data: Uint8Array) {
  const parts = [Uint8Array.from([0x78, 0x01])];
  let offset = 0;
  while (offset < data.length || offset === 0) {
    const size = Math.min(65_535, data.length - offset);
    const last = offset + size >= data.length;
    const block = new Uint8Array(5 + size);
    block[0] = last ? 1 : 0;
    block[1] = size & 255;
    block[2] = (size >> 8) & 255;
    const inverted = size ^ 0xffff;
    block[3] = inverted & 255;
    block[4] = (inverted >> 8) & 255;
    block.set(data.subarray(offset, offset + size), 5);
    parts.push(block);
    offset += size;
    if (last) break;
  }
  const sum = adler32(data);
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, sum);
  parts.push(tail);
  return concat(parts);
}

function chunk(type: string, data: Uint8Array) {
  const name = new TextEncoder().encode(type);
  const signed = new Uint8Array(name.length + data.length);
  signed.set(name);
  signed.set(data, name.length);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(name, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(signed));
  return out;
}

function concat(parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array) {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}
