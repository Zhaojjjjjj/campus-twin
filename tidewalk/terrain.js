/** Deterministic, local survey terrain. Illustrative geography, not navigation data. */
const SIZE = 1600;
const STEP = 8;
const GRID = SIZE / STEP + 1;
const mainland = 'M1215 -80C1200 10 1305 55 1240 135 1210 170 1228 208 1192 245 1163 275 1183 305 1160 338 1128 380 1164 409 1143 443 1122 478 1171 503 1143 542 1107 581 1129 621 1092 654 1051 687 1100 720 1057 744 1032 758 992 754 1003 786 1016 824 1089 816 1106 848 1126 890 1084 918 1101 956 1118 990 1065 1012 1033 1036 1000 1060 947 1052 958 1094 964 1115 1005 1114 996 1144 978 1184 1002 1221 965 1262 938 1284 956 1324 921 1355 886 1384 914 1421 938 1452 965 1480 928 1513 917 1555 910 1580 855 1605 879 1680L1680 1680 1680 -80Z';
const islands = [
  'M627 372C651 356 678 380 706 375 738 365 740 395 772 408 800 421 785 451 805 477 823 502 805 523 797 546 787 570 754 556 747 584 737 611 704 603 692 629 675 651 652 630 639 611 618 582 590 607 582 572 578 544 546 535 563 509 582 488 551 463 579 444 601 430 590 395 627 372Z',
  'M518 746C548 751 536 788 558 806 578 823 562 852 575 878 593 911 572 922 566 948 561 973 528 981 519 1012 504 1033 480 1014 472 994 457 968 425 964 434 931 444 903 431 880 451 854 466 831 448 808 470 790 493 782 489 746 518 746Z',
  'M695 684C723 682 743 709 728 732 714 749 735 765 712 778 694 788 670 775 675 751 678 730 653 715 675 701Z',
  'M811 1024C833 1016 845 1040 831 1056 822 1066 820 1087 801 1081 782 1076 790 1056 783 1044 777 1031 795 1025 811 1024Z',
];
const coast = new Path2D([mainland, ...islands].join(' '));

function hash(x, y) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function noise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u;
  const b = hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u;
  return a * (1 - v) + b * v;
}

const hills = [
  [1300, 200, 170, 210, .75], [1435, 620, 240, 165, .9],
  [1220, 1000, 170, 250, .7], [1240, 1440, 255, 200, .8],
  [662, 490, 105, 126, .67], [510, 896, 65, 130, .6], [704, 735, 38, 50, .32],
];
// Reuse the elevation grid on resize; no geography is generated during gestures.
const heights = new Float32Array(GRID * GRID);
for (let row = 0; row < GRID; row++) {
  for (let col = 0; col < GRID; col++) {
    const x = col * STEP;
    const y = row * STEP;
    let elevation = .1 + noise(x / 180, y / 180) * .16 + noise(x / 63, y / 63) * .07 + noise(x / 24, y / 24) * .025;
    for (const [cx, cy, rx, ry, height] of hills) elevation += Math.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2) * 1.6) * height;
    heights[row * GRID + col] = elevation;
  }
}

function drawRelief(ctx) {
  const relief = document.createElement('canvas');
  relief.width = GRID;
  relief.height = GRID;
  const reliefContext = relief.getContext('2d');
  const pixels = reliefContext.createImageData(GRID, GRID);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const index = y * GRID + x;
      const value = heights[index];
      const dx = heights[y * GRID + Math.min(GRID - 1, x + 1)] - heights[y * GRID + Math.max(0, x - 1)];
      const dy = heights[Math.min(GRID - 1, y + 1) * GRID + x] - heights[Math.max(0, y - 1) * GRID + x];
      const light = Math.max(-24, Math.min(24, -(dx + dy) * 320));
      const green = Math.min(1, Math.max(0, value - .15));
      pixels.data[index * 4] = 218 - green * 76 + light;
      pixels.data[index * 4 + 1] = 215 - green * 48 + light;
      pixels.data[index * 4 + 2] = 177 - green * 59 + light;
      pixels.data[index * 4 + 3] = 255;
    }
  }
  reliefContext.putImageData(pixels, 0, 0);
  ctx.drawImage(relief, 0, 0, SIZE, SIZE);
}

function drawContours(ctx) {
  // Marching squares follows the same elevation field as the shaded relief.
  for (let levelIndex = 0; levelIndex < 14; levelIndex++) {
    const level = .24 + levelIndex * .055;
    ctx.beginPath();
    for (let row = 0; row < GRID - 1; row++) {
      for (let col = 0; col < GRID - 1; col++) {
        const x = col * STEP;
        const y = row * STEP;
        const values = [heights[row * GRID + col], heights[row * GRID + col + 1], heights[(row + 1) * GRID + col + 1], heights[(row + 1) * GRID + col]];
        const vertices = [[x, y], [x + STEP, y], [x + STEP, y + STEP], [x, y + STEP]];
        const crossings = [];
        for (let edge = 0; edge < 4; edge++) {
          const next = (edge + 1) % 4;
          if ((values[edge] < level) === (values[next] < level)) continue;
          const weight = (level - values[edge]) / (values[next] - values[edge]);
          crossings.push([vertices[edge][0] + (vertices[next][0] - vertices[edge][0]) * weight, vertices[edge][1] + (vertices[next][1] - vertices[edge][1]) * weight]);
        }
        for (let index = 0; index < crossings.length - 1; index += 2) {
          ctx.moveTo(...crossings[index]);
          ctx.lineTo(...crossings[index + 1]);
        }
      }
    }
    ctx.strokeStyle = levelIndex % 3 === 0 ? '#607e645c' : '#6e886742';
    ctx.lineWidth = levelIndex % 3 === 0 ? 1.4 : .85;
    ctx.stroke();
  }
}

export function renderTerrain(canvas, resolution = 2000) {
  if (!canvas) return;
  canvas.width = resolution;
  canvas.height = resolution;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.scale(resolution / SIZE, resolution / SIZE);
  const sea = ctx.createLinearGradient(100, 0, 1550, 1400);
  sea.addColorStop(0, '#315e5c');
  sea.addColorStop(.46, '#54847b');
  sea.addColorStop(1, '#7c9c88');
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Widely spaced soundings and shelf lines leave quiet water for the atlas typography.
  ctx.strokeStyle = '#d8e4cb16';
  ctx.lineWidth = 1;
  for (let index = 0; index < 7; index++) {
    ctx.beginPath();
    ctx.moveTo(100 + index * 50, -30);
    ctx.bezierCurveTo(90 + index * 58, 460, 440 + index * 26, 690, 260 + index * 41, 1100);
    ctx.bezierCurveTo(170 + index * 40, 1340, 300 + index * 55, 1490, 240 + index * 59, 1640);
    ctx.stroke();
  }
  ctx.strokeStyle = '#e8edd126';
  for (let x = 180; x < SIZE; x += 240) {
    for (let y = 180; y < SIZE; y += 240) {
      ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); ctx.stroke();
    }
  }

  ctx.lineJoin = 'round';
  for (const [width, color] of [[100, '#c0d5b30c'], [57, '#b2cfb521'], [25, '#bcd4b842'], [8, '#d4d9b9b0']]) {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke(coast);
  }
  ctx.save();
  ctx.clip(coast);
  drawRelief(ctx);
  drawContours(ctx);

  // Saltmarsh channels and a few dry gullies add recognizable coastal structure.
  ctx.strokeStyle = '#6c957e';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(1170, 332); ctx.bezierCurveTo(1210, 328, 1210, 274, 1260, 284); ctx.bezierCurveTo(1290, 290, 1258, 346, 1312, 350);
  ctx.moveTo(1222, 292); ctx.bezierCurveTo(1250, 270, 1220, 237, 1260, 229);
  ctx.stroke();
  ctx.strokeStyle = '#6f896246';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(1428, 590); ctx.bezierCurveTo(1340, 620, 1370, 715, 1290, 735); ctx.bezierCurveTo(1200, 750, 1230, 815, 1140, 850);
  ctx.moveTo(1400, 1280); ctx.bezierCurveTo(1330, 1225, 1250, 1290, 1180, 1210);
  ctx.stroke();
  ctx.restore();

  ctx.lineWidth = 2.2;
  ctx.strokeStyle = '#f1e8bfbd';
  ctx.stroke(coast);
  ctx.lineWidth = .8;
  ctx.strokeStyle = '#526e5260';
  ctx.stroke(coast);

  // A small repeatable print texture, instead of reading back millions of canvas pixels.
  const grain = document.createElement('canvas');
  grain.width = grain.height = 96;
  const grainContext = grain.getContext('2d');
  const pixels = grainContext.createImageData(96, 96);
  for (let index = 0; index < pixels.data.length; index += 4) {
    const value = hash(index % 384, Math.floor(index / 384)) * 255;
    pixels.data[index] = pixels.data[index + 1] = pixels.data[index + 2] = value;
    pixels.data[index + 3] = 255;
  }
  grainContext.putImageData(pixels, 0, 0);
  ctx.globalAlpha = .035;
  ctx.fillStyle = ctx.createPattern(grain, 'repeat');
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.globalAlpha = 1;
  canvas.dataset.topography = 'rendered';
  canvas.dataset.rendered = 'true';
}
