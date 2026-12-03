/** Deterministic, local-only terrain. This is an illustrated map, not geographic data. */
function hash(x, y, seed) {
  let value = Math.imul(x + seed, 374761393) ^ Math.imul(y + seed, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function noiseField(width, height) {
  const result = new Float32Array(width * height);
  const cells = [256, 128, 64, 32, 16, 8, 4];
  let amplitude = .51;
  for (let octave = 0; octave < cells.length; octave++) {
    const cell = cells[octave];
    const columns = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const grid = new Float32Array(columns * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) grid[y * columns + x] = hash(x, y, 72 + octave * 37);
    }
    for (let y = 0; y < height; y++) {
      const gy = Math.floor(y / cell);
      let fy = (y % cell) / cell;
      fy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < width; x++) {
        const gx = Math.floor(x / cell);
        let fx = (x % cell) / cell;
        fx = fx * fx * (3 - 2 * fx);
        const i = gy * columns + gx;
        const upper = grid[i] + (grid[i + 1] - grid[i]) * fx;
        const lower = grid[i + columns] + (grid[i + columns + 1] - grid[i + columns]) * fx;
        result[y * width + x] += (upper + (lower - upper) * fy) * amplitude;
      }
    }
    amplitude *= .5;
  }
  return result;
}

export function renderTerrain(canvas) {
  if (!canvas) return;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return;
  const { width, height } = canvas;
  const noise = noiseField(width, height);
  const image = context.createImageData(width, height);
  const coastlines = new Float32Array(height);
  const islands = [
    { x: 854, y: 218, rx: 96, ry: 63, angle: -.5 },
    { x: 811, y: 441, rx: 52, ry: 30, angle: .7 },
    { x: 930, y: 551, rx: 89, ry: 46, angle: -.7 },
    { x: 713, y: 291, rx: 19, ry: 10, angle: -.3 },
    { x: 782, y: 165, rx: 13, ry: 21, angle: .4 },
  ].map(island => ({ ...island, cos: Math.cos(island.angle), sin: Math.sin(island.angle) }));
  for (let y = 0; y < height; y++) {
    coastlines[y] = 1110 + 113 * Math.sin(y * .009 + .5) + 57 * Math.sin(y * .024 + 1.6) + 20 * Math.sin(y * .071);
  }
  let randomState = 34873;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const n = noise[index];
      const other = noise[Math.floor(y * .67 + 90) * width + Math.floor(x * .71 + 175)];
      let land = x - coastlines[y] + (n - .5) * 220 + (other - .5) * 34;
      if (x > 650 && x < 1050) {
        for (const island of islands) {
          const dx = x - island.x;
          const dy = y - island.y;
          if (Math.abs(dx) > island.rx * 1.7 || Math.abs(dy) > island.rx * 1.7) continue;
          const u = dx * island.cos - dy * island.sin + (other - .5) * 38 + Math.sin(dy * .07) * 7;
          const v = dx * island.sin + dy * island.cos + (n - .5) * 32;
          const d = (1 - Math.sqrt((u / island.rx) ** 2 + (v / island.ry) ** 2)) * 64 + (n - .5) * 54;
          land = Math.max(land, d);
        }
      }
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      const grain = (randomState / 4294967295 - .5);
      let red, green, blue;
      if (land < 0) {
        const shelf = Math.exp(land / 14);
        const seaNoise = (n - .5) * 9;
        const deep = Math.min(1, -land / 400);
        red = 44 + seaNoise - deep * 7 + shelf * 48 + grain * 2;
        green = 85 + seaNoise - deep * 7 + shelf * 52 + grain * 2;
        blue = 91 + seaNoise - deep * 5 + shelf * 34 + grain * 2;
        if (land > -1.9) { red += 30; green += 20; blue += 2; }
      } else {
        const left = noise[y * width + Math.max(0, x - 2)];
        const up = noise[Math.max(0, y - 2) * width + x];
        const shade = Math.max(-29, Math.min(30, (n - left) * 1350 + (n - up) * 1050));
        const ridge = Math.abs(n - .52) * 60;
        const rock = Math.max(0, other - .48) * 90;
        const coast = Math.exp(-land / 4.8);
        red = 64 + n * 48 + rock + shade + grain * 17 + coast * 50;
        green = 78 + n * 46 + rock * .6 + shade + grain * 14 + coast * 37;
        blue = 48 + n * 36 + rock * .7 + shade * .65 + grain * 12 + coast * 36;
        const valley = Math.sin(n * 129 + other * 21);
        if (valley > .92 && land > 22) {
          red -= ridge * .55; green -= ridge * .45; blue -= ridge * .2;
        }
      }
      const pixel = index * 4;
      image.data[pixel] = red;
      image.data[pixel + 1] = green;
      image.data[pixel + 2] = blue;
      image.data[pixel + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  // Fine survey routes sit under the SVG annotations, like lines on a printed atlas.
  context.strokeStyle = '#e6e0bb35';
  context.lineWidth = .8;
  for (let route = 0; route < 4; route++) {
    context.beginPath();
    context.moveTo(1420 + route * 62, -10);
    context.bezierCurveTo(1300 + route * 70, 200, 1500 + route * 61, 290, 1400 + route * 75, 760);
    context.stroke();
  }
  canvas.dataset.rendered = 'true';
}
