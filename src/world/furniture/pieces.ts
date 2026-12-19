/** Furniture piece builders. Every piece draws into the single room batch via its context. */
import type { RoomContext } from './context';
import { PI, primitive, type Edge } from './kit';

export function legs(c: RoomContext, w: number, d: number, h = 0.7, y = 0, key = 'metal'): void {
  const batch = c.batch;
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const px = x * (w / 2 - 0.09), pz = z * (d / 2 - 0.09);
    batch.box(key, px, y + h / 2, pz, 0.045, h, 0.045);
    batch.box('dark', px, y + 0.012, pz, 0.058, 0.024, 0.058, true);
    if (h > 0.3) batch.box('metal', px, y + h - 0.03, pz, 0.064, 0.045, 0.064);
  }
}

export function chair(c: RoomContext, x: number, z: number, ry = 0, arms = false, key = 'fabric', y = 0): void {
  const batch = c.batch;
  batch.mark('chair-seat-back', 'metal-legs', 'curved-backrest', 'splayed-legs-glides', 'seat-shell-upholstery');
  batch.at(x, y, z, ry, () => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      batch.rod('metal', [sx * .216, .035, sz * .216], [sx * .165, .425, sz * .157], .027);
      batch.box('dark', sx * .216, .016, sz * .216, .041, .032, .041, true);
    }
    for (const sx of [-.165, .165]) batch.box('metal', sx, .412, 0, .03, .027, .35);
    batch.box('timber', 0, .443, 0, .48, .045, .455, true);
    batch.box(key, 0, .483, -.008, .462, .066, .435, true);
    // Shallow concave shell with a separate front pad and a slight recline.
    for (const sx of [-.17, .17]) batch.rod('metal', [sx, .42, .165], [sx, .87, .23], .024);
    batch.shape(primitive.chairBack, 'timber', 0, .62, .207, 1, 1, 1, .12);
    batch.shape(primitive.chairBack, key, 0, .64, .18, .94, .88, .8, .12);
    for (const sx of [-.18, .18]) batch.ball('metal', sx, .69, .216, .016, .016, .01);
    if (arms) for (const sx of [-.275, .275]) {
      batch.rod('metal', [sx * .68, .42, .12], [sx, .67, .1], .023);
      batch.box('timber', sx, .69, .015, .055, .04, .34, true);
    }
  });
}

export function stool(c: RoomContext, x: number, z: number): void {
  const batch = c.batch;
  batch.at(x, 0, z, 0, () => {
    batch.mark('stool-footring', 'stool-glides-upholstery');
    for (const a of [0, PI * 2 / 3, PI * 4 / 3]) {
      const x = Math.cos(a) * .2, z = Math.sin(a) * .2;
      batch.rod('metal', [x, .025, z], [Math.cos(a) * .15, .64, Math.sin(a) * .15], .027);
      batch.cyl('dark', x, .012, z, .043, .024);
    }
    batch.cyl('timber', 0, .64, 0, .43, .04);
    batch.cyl('fabric', 0, .675, 0, .407, .05);
    batch.ring('metal', 0, .26, 0, .32, true);
  });
}

export function book(c: RoomContext, x: number, y: number, z: number, h = 0.28, key = 'bookSage', laid = false): void {
  const batch = c.batch;
  batch.mark('book-covers-pages');
  if (laid) {
    batch.box(key, x, y, z, 0.26, 0.055, 0.32);
    batch.box('paper', x + 0.008, y + 0.002, z - 0.01, 0.235, 0.036, 0.29);
  } else {
    batch.box(key, x, y + h / 2, z, 0.075, h, 0.22);
    batch.box('paper', x, y + h / 2, z - 0.012, 0.052, h - 0.025, 0.2);
    batch.box(key, x, y + h / 2, z - 0.118, 0.075, h, 0.018);
    batch.box('paper', x, y + h * 0.73, z - 0.13, 0.041, 0.013, 0.007);
  }
}

export function cup(c: RoomContext, x: number, y: number, z: number): void {
  const batch = c.batch;
  batch.mark('cup-saucer');
  batch.cyl('ceramic', x, y + 0.008, z, 0.15, 0.016);
  batch.shape(primitive.pot, 'ceramic', x, y + .065, z, .095, .105, .095);
  batch.cyl('soil', x, y + .111, z, .079, .006);
  batch.ring('ceramic', x, y + .118, z, .088, true);
  batch.ring('ceramic', x + .058, y + .068, z, .065);
}

export function stationery(c: RoomContext, x: number, y: number, z: number): void {
  const batch = c.batch;
  batch.mark('stationery-tray');
  batch.box('metal', x, y + 0.025, z, 0.27, 0.05, 0.32, true);
  batch.box('paper', x, y + 0.058, z, 0.23, 0.025, 0.28);
  batch.cyl('ceramic', x + 0.25, y + 0.06, z, 0.1, 0.12);
  for (let i = 0; i < 4; i++) batch.box(i % 2 ? 'copper' : 'dark', x + 0.22 + i * 0.016, y + 0.16, z, 0.009, 0.17, 0.009);
}

export function table(c: RoomContext, w = 1.5, d = 0.8, h = 0.76, key = 'timber'): void {
  const batch = c.batch;
  batch.mark('tabletop-frame-legs', 'table-apron-joinery', 'table-edge-reveal');
  legs(c, w - .08, d - .04, h - .065);
  for (const z of [-1, 1]) batch.box('metal', 0, h - .095, z * (d / 2 - .11), w - .23, .07, .032);
  for (const x of [-1, 1]) batch.box('metal', x * (w / 2 - .13), h - .095, 0, .032, .07, d - .22);
  batch.box('dark', 0, h - .05, 0, w - .035, .016, d - .035, true);
  batch.box(key, 0, h - .0225, 0, w, .045, d, true);
}

export function plant(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('planter-leaves');
  batch.shape(primitive.pot, 'ceramic', 0, 0.21, 0, 0.41, 0.42, 0.41);
  batch.cyl('soil', 0, 0.419, 0, 0.37, 0.012);
  for (let i = 0; i < 6; i++) {
    const a = i * 2.399 + c.variant * 0.4, reach = 0.12 + (i % 2) * 0.04;
    const x = Math.cos(a) * reach, z = Math.sin(a) * reach, y = 0.74 + (i % 3) * 0.18;
    batch.rod('plant', [0, 0.41, 0], [x, y, z], 0.018);
    batch.ball('plant', x, y, z, 0.24, 0.42, 0.11, a);
  }
}

export function addPlant(c: RoomContext, edge: Edge = 'right'): void { c.find('plant', 0.62, 0.62, () => plant(c), edge, false); }

export function cabinet(c: RoomContext, w = 1.6, h = 0.95, d = 0.48, open = false): void {
  const batch = c.batch;
  batch.mark(open ? 'open-shelves' : 'cabinet-doors-handles');
  batch.box('dark', 0, 0.07, 0, w - 0.12, 0.14, d - 0.1);
  batch.box('timber', 0, h / 2 + 0.07, d / 2 - 0.025, w, h - 0.14, 0.05);
  for (const x of [-w / 2 + 0.025, w / 2 - 0.025]) batch.box('timber', x, h / 2 + 0.06, 0, 0.05, h - 0.12, d);
  batch.box('white', 0, h - 0.025, 0, w, 0.05, d, true);
  batch.box('timber', 0, 0.16, 0, w, 0.05, d);
  const n = Math.max(2, Math.round(w / 0.55));
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + w * (i + 0.5) / n;
    if (!open) {
      batch.box('wall', x, h / 2 + 0.06, -d / 2, w / n - 0.018, h - 0.22, 0.028);
      batch.box('metal', x + w / n * 0.31, h * 0.58, -d / 2 - 0.03, 0.025, 0.14, 0.035, true);
      for (const hy of [h * .3, h * .8]) batch.box('metal', x - w / n * .38, hy, -d / 2 - .017, .025, .05, .018);
      for (const hy of [h * .58 - .058, h * .58 + .058]) batch.box('metal', x + w / n * .31, hy, -d / 2 - .017, .024, .023, .045);
    } else for (let j = 0; j < 3; j++) book(c, x - 0.11 + j * 0.09, 0.19, -0.01, 0.25 + (j % 2) * 0.05, j % 2 ? 'bookClay' : 'bookSage');
  }
}

export function bookcase(c: RoomContext, w = 1.5): void {
  const batch = c.batch, variant = c.variant;
  batch.mark('bookcase', 'shelf-dividers');
  for (const x of [-w / 2 + 0.028, w / 2 - 0.028]) batch.box('timber', x, 1, 0, 0.056, 2, 0.38);
  batch.box('wall', 0, 1, 0.17, w, 2, 0.035);
  for (let j = 0; j <= 4; j++) {
    const y = 0.12 + j * 0.455;
    batch.box('timber', 0, y, 0, w, 0.04, 0.38);
    if (j === 4) continue;
    batch.box('timber', 0, y + 0.22, 0, 0.035, 0.42, 0.35);
    const count = Math.floor((w - 0.16) / 0.105);
    for (let i = 0; i < count; i++) {
      const x = -w / 2 + 0.12 + i * 0.105;
      if (Math.abs(x) < 0.06 || (j + i + variant) % 7 === 0) continue;
      book(c, x, y + 0.022, -0.015, 0.25 + ((i + j + variant) % 4) * 0.025,
        ['bookSage', 'bookClay', 'paper', 'accent'][(i + j + variant) % 4]);
    }
  }
}

export function partsCabinet(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('parts-compartment-drawers', 'drawer-label-pulls');
  batch.box('dark', 0, .065, 0, 1.4, .13, .39);
  batch.box('timber', 0, .665, .219, 1.5, 1.07, .032);
  for (const x of [-.733, .733]) batch.box('timber', x, .665, 0, .034, 1.07, .47);
  batch.box('white', 0, 1.184, 0, 1.5, .032, .47);
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
    const x = (col - 1.5) * .365, y = .27 + row * .25;
    batch.box('mineral', x, y, -.008, .349, .234, .43);
    batch.box('wall', x, y, -.237, .349, .234, .025, true);
    batch.box('metal', x, y + .026, -.26, .105, .032, .025, true);
    batch.box('paper', x, y - .039, -.252, .106, .036, .005);
    batch.box('ink', x, y - .039, -.256, .07, .006, .004);
  }
}

export function sofa(c: RoomContext, w = 1.9): void {
  const batch = c.batch;
  batch.mark('sofa-cushions-arms', 'upholstery-piping', 'recessed-sofa-base');
  legs(c, w - .1, .76, .13);
  batch.box('dark', 0, .155, 0, w - .14, .08, .72, true);
  batch.box('fabric', 0, .29, 0, w, .25, .86, true);
  batch.box('fabric', 0, .7, .33, w, .64, .19, true);
  const seats = w > 1.4 ? 2 : 1;
  for (let i = 0; i < seats; i++) {
    const cw = (w - .37) / seats, x = (i - (seats - 1) / 2) * (w - .32) / seats;
    batch.box('wall', x, .475, -.055, cw, .16, .66, true);
    batch.shape(primitive.rounded, 'fabric', x, .78, .19, (w - .4) / seats, .4, .16, .08);
    // Four narrow sewn welts sit on the cushion edge, with an actual seat gap.
    for (const z of [-.37, .26]) batch.box('fabric', x, .526, z, cw - .045, .005, .005);
    for (const sx of [-1, 1]) batch.box('fabric', x + sx * (cw / 2 - .017), .526, -.055, .005, .005, .60);
  }
  for (const sx of [-1, 1]) {
    batch.box('fabric', sx * (w / 2 - .085), .59, 0, .17, .4, .86, true);
    batch.shape(primitive.rounded, 'accent', sx * (w / 2 - .34), .69, .105, .30, .29, .13, -.17, 0, sx * .18);
    batch.box('wall', sx * (w / 2 - .085), .79, 0, .12, .005, .74, true);
  }
}

export function coffeeTable(c: RoomContext, w = 1.05, d = 0.55): void {
  c.batch.at(0, 0, 0, 0, () => { table(c, w, d, .4, 'stone'); book(c, -.22, .4275, 0, .28, 'bookClay', true); cup(c, .23, .4, 0); });
}

export function screen(c: RoomContext, w = 1.8, h = 1, y = 1.5, z = 0): void {
  const batch = c.batch, variant = c.variant;
  batch.mark('display-bezel', 'muted-screen-content');
  batch.box('dark', 0, y, z, w, h, 0.075, true);
  batch.box('screen', 0, y + 0.005, z - 0.042, w - 0.085, h - 0.085, 0.012);
  batch.box('screenSoft', -w * 0.24, y + h * 0.31, z - 0.053, w * 0.34, 0.018, 0.008);
  batch.box('ink', 0, y + h * 0.22, z - 0.053, w * 0.84, 0.012, 0.008);
  for (let i = 0; i < 6; i++) {
    const bh = h * (0.12 + ((i * 3 + variant) % 5) * 0.055);
    batch.box(i % 3 === 0 ? 'copper' : 'screenSoft', -w * 0.34 + i * w * 0.12, y - h * 0.27 + bh / 2,
      z - 0.054, w * 0.055, bh, 0.008);
  }
}

export function board(c: RoomContext, w = 1.65, samples = false): void {
  const batch = c.batch;
  batch.mark(samples ? 'sample-wall' : 'whiteboard-cards');
  batch.box('metal', 0, 1.35, 0, w, 1.16, 0.08, true);
  batch.box(samples ? 'fabric' : 'white', 0, 1.35, -0.049, w - 0.07, 1.08, 0.025);
  for (let i = 0; i < (samples ? 8 : 6); i++) {
    const x = ((i % 3) - 1) * w * 0.27, y = 1.62 - Math.floor(i / 3) * 0.29;
    batch.box(samples ? ['timber', 'stone', 'fabric', 'copper'][i % 4] : (i % 3 ? 'paper' : 'bookSage'), x, y, -0.077, w * 0.2, 0.2, samples ? 0.04 : 0.012, samples);
    if (!samples) for (let j = 0; j < 2; j++) batch.box('ink', x, y + 0.035 - j * 0.05, -0.087, w * 0.12, 0.009, 0.006);
  }
  batch.box('metal', 0, 0.77, -0.075, w, 0.025, 0.12);
  for (const sx of [-w * 0.38, w * 0.38]) {
    batch.box('metal', sx, 0.42, 0.045, 0.035, 0.8, 0.035);
    batch.box('metal', sx, 0.045, 0, 0.075, 0.06, 0.35, true);
  }
}

export function infoWall(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('information-wall', 'dimensional-wayfinding');
  batch.box('timber', 0, 1.12, 0, 1.95, 2.18, 0.12, true);
  batch.box('wall', 0, 1.15, -0.075, 1.8, 1.98, 0.055);
  batch.ring('accent', -0.51, 1.79, -0.115, 0.26);
  for (let j = 0; j < 4; j++) {
    batch.box(j === 0 ? 'accent' : 'ink', 0.27, 1.8 - j * 0.115, -0.115, 0.77 - j * 0.08, 0.025, 0.016);
    batch.box('stone', -0.43 + j * 0.29, 0.92 + (j % 2) * 0.12, -0.13, 0.22, 0.35 + (j % 2) * 0.24, 0.045, true);
  }
  batch.box('copper', 0, 0.61, -0.15, 1.35, 0.022, 0.018);
}

export function displayWall(c: RoomContext): void { screen(c); cabinet(c, 1.95, 0.55, 0.42); }

export function loungeSuite(c: RoomContext, compact = false): void {
  const batch = c.batch;
  batch.at(0, 0, compact ? 0.55 : 0.76, 0, () => sofa(c, compact ? 1.65 : 1.95));
  batch.at(0, 0, -0.35, 0, () => coffeeTable(c));
  if (!compact) batch.at(-0.91, 0, -1.05, -PI / 2, () => sofa(c, 0.92));
}

export function addLounge(c: RoomContext, edge: Edge = 'center', compact = false): void {
  const d = compact ? 2.05 : 3.05, w = compact ? 2.05 : 2.9;
  const p = c.find('upholstered-seating-group', w, d, () => loungeSuite(c, compact), edge);
  if (p) c.place('rug', p.x, p.z, p.w, p.d, () => c.batch.box('rug', 0, 0.012, 0, p.w, 0.024, p.d, true), 0, false);
}

export function cafeTable(c: RoomContext, chairs = 2): void {
  const batch = c.batch;
  batch.mark('cafe-pedestal-table');
  batch.cyl('stone', 0, 0.035, 0, 0.55, 0.07);
  batch.cyl('metal', 0, 0.39, 0, 0.085, 0.68);
  batch.cyl('dark', 0, .072, 0, .49, .014);
  batch.cyl('metal', 0, .711, 0, .34, .022);
  batch.cyl('timber', 0, 0.75, 0, 0.86, 0.06);
  if (chairs === 2) { chair(c, -0.69, 0, -PI / 2); chair(c, 0.69, 0, PI / 2); }
  else for (let i = 0; i < chairs; i++) { const a = i * PI * 2 / chairs; chair(c, Math.sin(a) * 0.77, Math.cos(a) * 0.77, a); }
  cup(c, -0.2, 0.79, 0); cup(c, 0.2, 0.79, 0.12);
}

export function coffeeBar(c: RoomContext, w = 2.5): void {
  const batch = c.batch;
  batch.mark('coffee-bar', 'espresso-machine');
  cabinet(c, w, 1.02, 0.7);
  batch.box('stone', 0, 1.055, -0.025, w + 0.08, 0.07, 0.79, true);
  batch.box('metal', -0.45, 1.3, 0.08, 0.73, 0.44, 0.4, true);
  batch.box('dark', -0.45, 1.32, -0.145, 0.64, 0.24, 0.055);
  batch.box('metal', -0.45, 1.1, -0.2, 0.72, 0.045, 0.37);
  batch.mark('espresso-controls-drip-tray');
  for (let i = 0; i < 7; i++) batch.box('dark', -.73 + i * .09, 1.126, -.22, .012, .005, .25);
  for (const x of [-.65, -.31]) {
    batch.ball('ceramic', x, 1.48, -.152, .062, .062, .018);
    batch.rod('dark', [x, 1.48, -.164], [x + .012, 1.492, -.164], .005);
    batch.box('accent', x + .09, 1.46, -.157, .025, .025, .008);
  }
  for (const x of [-0.65, -0.31]) {
    batch.cyl('dark', x, 1.6, 0.07, 0.17, 0.18);
    batch.rod('metal', [x, 1.4, -0.17], [x, 1.3, -0.17], 0.025);
    batch.box('dark', x + 0.07, 1.33, -0.22, 0.17, 0.025, 0.04, true);
    cup(c, x, 1.085, -0.22);
  }
  batch.rod('metal', [-0.09, 1.4, -0.08], [0.01, 1.2, -0.17], 0.018);
  batch.cyl('ceramic', 0.7, 1.23, 0.08, 0.24, 0.29);
  for (let i = 0; i < 3; i++) cup(c, 0.25 + i * 0.22, 1.095, -0.15);
}

export function meetingTable(c: RoomContext, length = 2.1, wide = 1.15, connected = true): void {
  const batch = c.batch;
  table(c, wide, length, 0.76);
  const n = length > 2.6 ? 3 : 2;
  for (let i = 0; i < n; i++) {
    const z = (i - (n - 1) / 2) * 0.86;
    chair(c, -wide / 2 - 0.43, z, -PI / 2, true);
    chair(c, wide / 2 + 0.43, z, PI / 2, true);
  }
  chair(c, 0, -length / 2 - 0.43, PI, true); chair(c, 0, length / 2 + 0.43, 0, true);
  if (connected) {
    batch.mark('meeting-connectivity', 'conference-microphones');
    batch.box('metal', 0, .762, 0, .25, .007, .16, true);
    batch.box('dark', 0, .766, -.045, .20, .005, .011);
    batch.box('dark', 0, .635, 0, .26, .09, length * .56, true);
    for (const sign of [-1, 1]) {
      const z = sign * length * .31;
      batch.cyl('dark', 0, .775, z, .105, .03);
      batch.rod('metal', [0, .79, z], [0, .94, z + sign * .04], .009);
      batch.ball('dark', 0, .948, z + sign * .04, .018, .03, .024);
    }
  }
  book(c, .21, .7875, .42, .25, 'bookSage', true);
  cup(c, -.23, .76, -.43);
}

export function creativeBench(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('creative-workbench', 'cutting-mat', 'sample-models');
  table(c, 2.05, 0.9, 0.92);
  batch.box('bookSage', -.24, .927, 0, .72, .014, .48);
  for (let i = 0; i < 5; i++) batch.box('paper', -.5 + i * .13, .9365, 0, .007, .005, .43);
  stationery(c, .48, .92, .16);
  batch.box('white', -0.27, 1.05, 0.04, 0.3, 0.16, 0.22);
  batch.box('timber', -0.24, 1.17, 0.01, 0.19, 0.08, 0.16);
  stool(c, -0.6, 0.69); stool(c, 0.6, 0.69);
  batch.box('metal', 0, 0.2, 0, 1.74, 0.04, 0.6);
  for (let i = 0; i < 3; i++) batch.box(i % 2 ? 'fabric' : 'paper', -0.55 + i * 0.54, 0.31, 0, 0.42, 0.19, 0.46, true);
}

export function labBench(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('laboratory-bench', 'test-instruments', 'service-rail');
  cabinet(c, 2.15, 0.88, 0.7);
  batch.box('stone', 0, 0.93, 0, 2.22, 0.085, 0.86, true);
  batch.box('metal', 0, 1.11, 0.3, 2.13, 0.19, 0.08);
  for (let i = 0; i < 3; i++) batch.box('dark', -0.7 + i * 0.7, 1.13, 0.245, 0.12, 0.08, 0.025);
  batch.box('white', -0.46, 1.16, 0, 0.68, 0.37, 0.44, true);
  batch.box('screen', -0.57, 1.19, -0.23, 0.32, 0.2, 0.018);
  batch.mark('instrument-controls-sockets');
  for (const x of [-.7, 0, .7]) for (const sx of [-.022, .022]) batch.box('metal', x + sx, 1.13, .23, .009, .024, .006);
  for (let i = 0; i < 5; i++) batch.box('ink', -.7 + i * .115, 1.34, .08, .065, .008, .14);
  for (const x of [-.73, -.19]) batch.box('dark', x, .987, .02, .065, .028, .3);
  for (let i = 0; i < 3; i++) {
    batch.cyl('ceramic', 0.3 + i * 0.21, 1.03, -0.02, 0.12, 0.16 + i * 0.03);
    batch.cyl('accent', 0.3 + i * 0.21, 1.13 + i * 0.015, -0.02, 0.08, 0.04);
    batch.ball('metal', -0.31 + i * 0.07, 1.2, -0.24, 0.035, 0.035, 0.025);
  }
  batch.rod('dark', [-0.56, 0.99, -0.24], [-0.1, 0.98, -0.31], 0.014);
  stool(c, 0, -0.77);
}

export function fumeHood(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('fume-hood', 'sash-rails', 'sink-tap');
  cabinet(c, 1.45, 0.88, 0.72);
  batch.box('stone', 0, 0.94, 0, 1.51, 0.08, 0.8);
  batch.box('mineral', 0, 1.47, 0.32, 1.5, 1.04, 0.09);
  for (const x of [-0.69, 0.69]) batch.box('white', x, 1.48, 0, 0.12, 1.1, 0.72);
  batch.box('white', 0, 2.06, 0, 1.52, 0.25, 0.76, true);
  batch.box('glass', 0, 1.76, -0.34, 1.23, 0.36, 0.022);
  batch.box('metal', 0, 1.58, -0.36, 1.29, 0.035, 0.04);
  for (const x of [-.64, .64]) batch.box('metal', x, 1.59, -.373, .018, .79, .026);
  batch.box('accent', .69, 1.27, -.37, .045, .08, .018);
  batch.box('warning', .69, 1.4, -.37, .045, .04, .018);
  batch.box('dark', -0.21, 0.986, -0.03, 0.41, 0.015, 0.32, true);
  batch.rod('metal', [0.18, 0.99, 0.16], [0.18, 1.22, 0.16]);
  batch.rod('metal', [0.18, 1.22, 0.16], [-0.01, 1.22, 0.16]);
  for (let i = 0; i < 5; i++) batch.box('dark', -0.36 + i * 0.18, 2.09, -0.388, 0.11, 0.022, 0.012);
  batch.cyl('metal', 0, 2.33, 0.11, 0.28, 0.3);
}

export function testChamber(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('environment-test-chamber');
  cabinet(c, 1.22, 1.85, 0.83);
  batch.box('metal', 0, 1.18, -0.45, 0.94, 1.05, 0.05, true);
  batch.box('screen', 0, 1.29, -0.485, 0.61, 0.57, 0.018);
  batch.box('metal', 0.4, 1.07, -0.5, 0.035, 0.3, 0.045);
  for (let i = 0; i < 6; i++) batch.box('dark', -0.38 + i * 0.15, 0.32, -0.45, 0.08, 0.018, 0.02);
}

export function toolWall(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('tool-pegboard', 'hanging-tools');
  batch.box('timber', 0, 1.22, 0, 1.95, 1.55, 0.12);
  batch.box('mineral', 0, 1.25, -0.075, 1.83, 1.4, 0.025);
  for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) batch.box('ink', -0.75 + i * 0.25, 0.83 + j * 0.25, -0.094, 0.018, 0.018, 0.008);
  for (let i = 0; i < 6; i++) {
    const x = -0.7 + i * 0.28, y = 1.43 + i % 2 * 0.15;
    batch.box(i % 2 ? 'accent' : 'timber', x, y - 0.12, -0.115, 0.055, 0.22, 0.045, true);
    batch.box('metal', x, y + 0.07, -0.115, i % 2 ? 0.07 : 0.17, 0.09, 0.035, true);
  }
  batch.box('metal', 0, 0.58, -0.06, 1.95, 0.05, 0.3);
}

export function workshopBench(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('workshop-bench', 'bench-vise', 'prototype-assembly');
  table(c, 2.15, 0.88, 0.9);
  batch.box('metal', 0, 0.19, 0, 1.92, 0.045, 0.73);
  for (let i = 0; i < 3; i++) batch.box('mineral', -0.6 + i * 0.6, 0.31, 0, 0.48, 0.2, 0.57, true);
  batch.box('metal', -0.69, 0.99, -0.29, 0.3, 0.18, 0.22);
  for (const z of [-0.41, -0.18]) batch.box('dark', -0.69, 1.1, z, 0.3, 0.06, 0.055);
  batch.rod('metal', [-0.85, 1, -0.48], [-0.52, 1, -0.48], 0.035);
  batch.mark('vise-screw-jaws');
  batch.rod('metal', [-.69, 1.06, -.47], [-.69, 1.06, -.23], .036);
  for (const z of [-.41, -.18]) batch.box('metal', -.69, 1.115, z - .032, .26, .045, .012);
  for (const x of [-.91, -.48]) batch.ball('dark', x, 1, -.48, .043, .043, .043);
  batch.box('stone', 0.3, 1.02, 0, 0.67, 0.2, 0.42, true);
  for (const x of [0.1, 0.5]) batch.cyl('metal', x, 1.16, 0, 0.12, 0.18);
  batch.rod('copper', [0.1, 1.27, 0], [0.5, 1.4, 0.05], 0.04);
  stationery(c, 0.77, 0.94, 0.11);
}

export function modelPlinth(c: RoomContext, index: number): void {
  const batch = c.batch;
  batch.mark('display-plinth', 'physical-scale-model');
  batch.box('dark', 0, 0.06, 0, 0.78, 0.12, 0.78, true);
  batch.box('white', 0, 0.49, 0, 0.88, 0.78, 0.88, true);
  batch.box('stone', 0, 0.9, 0, 0.96, 0.05, 0.96, true);
  batch.box('timber', 0, 0.944, 0, 0.76, 0.035, 0.68);
  const style = (index + c.variant) % 3;
  if (style === 0) {
    for (let i = 0; i < 4; i++) {
      const x = -0.23 + (i % 2) * 0.4, z = -0.18 + Math.floor(i / 2) * 0.34, h = 0.21 + i * 0.09;
      batch.box(i === 1 ? 'accent' : 'white', x, 0.97 + h / 2, z, 0.22, h, 0.21, true);
      for (let j = 0; j < 3; j++) batch.box('metal', x, 1.01 + j * 0.075, z - 0.11, 0.17, 0.012, 0.01);
    }
  } else if (style === 1) {
    batch.cyl('metal', 0, 1.01, 0, 0.35, 0.09);
    batch.rod('copper', [0, 1.04, 0], [0.17, 1.34, 0], 0.08);
    batch.ball('white', 0.16, 1.35, 0, 0.17, 0.17, 0.17);
    batch.rod('metal', [0.17, 1.35, 0], [-0.12, 1.51, 0.03], 0.065);
    batch.box('accent', -0.12, 1.51, 0.03, 0.13, 0.08, 0.13, true);
  } else {
    for (let i = 0; i < 5; i++) batch.box(['timber', 'stone', 'wall'][i % 3], (i - 2) * 0.12, 1.01 + i * 0.045, 0, 0.1, 0.1 + i * 0.09, 0.48, true);
  }
  batch.box('paper', 0, 0.79, -0.448, 0.38, 0.12, 0.009);
  batch.box('ink', 0, 0.8, -0.455, 0.26, 0.014, 0.006);
}

export function phonePod(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('acoustic-focus-pod');
  batch.box('dark', 0, 0.055, 0, 1.18, 0.11, 1.23, true);
  batch.box('fabric', 0, 1.17, 0.56, 1.18, 2.18, 0.1, true);
  for (const x of [-0.55, 0.55]) batch.box('wall', x, 1.16, 0, 0.08, 2.2, 1.2, true);
  batch.box('wall', 0, 2.25, 0, 1.18, 0.1, 1.24, true);
  batch.box('glass', 0.16, 1.19, -0.6, 0.8, 2.05, 0.025);
  batch.box('metal', 0.44, 1.1, -0.64, 0.025, 0.24, 0.025);
  batch.box('timber', 0, 1.02, 0.24, 0.91, 0.045, 0.37, true);
  batch.at(0, 0.12, -0.13, 0, () => stool(c, 0, 0));
}

export function executiveSuite(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('executive-desk', 'visitor-chairs', 'desk-writing-pad');
  table(c, 1.95, 0.88, 0.78);
  for (const sx of [-0.72, 0.72]) batch.at(sx, 0, 0.02, 0, () => cabinet(c, 0.43, 0.7, 0.62));
  batch.box('dark', 0, .7875, 0, .69, .015, .4, true);
  stationery(c, -.62, .78, .08);
  chair(c, 0, 0.86, 0, true, 'accent');
  chair(c, -0.53, -0.9, PI, true); chair(c, 0.53, -0.9, PI, true);
  batch.cyl('metal', .63, .7925, .13, .19, .025);
  batch.rod('copper', [.63, .805, .13], [.63, 1.22, .13], .018);
  batch.box('wall', 0.63, 1.23, 0.08, 0.29, 0.06, 0.18, true);
}

export function electricalPanel(c: RoomContext, ups = false): void {
  const batch = c.batch;
  batch.mark(ups ? 'ups-battery-cabinet' : 'electrical-service-panels');
  const w = ups ? 0.88 : 1.65, h = ups ? 1.35 : 2.08;
  cabinet(c, w, h, 0.65);
  for (let j = 0; j < 2; j++) {
    const x = (j - 0.5) * w * 0.46;
    batch.box('screen', x, h * 0.75, -0.357, 0.22, 0.13, 0.025);
    batch.box('warning', x, h * 0.55, -0.36, 0.14, 0.13, 0.012);
    for (let i = 0; i < 5; i++) batch.box('ink', x, 0.26 + i * 0.045, -0.36, w * 0.32, 0.014, 0.014);
  }
  batch.box('metal', 0, h + 0.08, 0.13, w + 0.08, 0.12, 0.25);
  for (let i = 0; i < 5; i++) batch.box(i % 2 ? 'warning' : 'ink', -w / 2 + 0.13 + i * w / 5, 0.012, -0.51, 0.12, 0.015, 0.1);
}

export function pipeSkid(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('pipework-valves', 'pump-motor');
  batch.box('metal', 0, 0.08, 0, 1.75, 0.16, 0.76);
  for (const x of [-0.57, 0.57]) {
    batch.rod('metal', [x, 0.19, 0.12], [x, 1.9, 0.12], 0.14);
    batch.ring('copper', x, 1.08, -0.04, 0.28);
    batch.rod('metal', [x, 1.08, -0.07], [x, 1.08, 0.16], 0.04);
    batch.rod('copper', [x - 0.1, 1.08, -0.065], [x + 0.1, 1.08, -0.065], 0.016);
    batch.box('metal', x, 0.36, -0.05, 0.38, 0.28, 0.4, true);
    batch.cyl('dark', x, 0.64, -0.05, 0.25, 0.27);
  }
  batch.rod('metal', [-0.57, 1.88, 0.12], [0.57, 1.88, 0.12], 0.14);
}

export function crac(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('crac-air-handler', 'return-air-louvres');
  cabinet(c, 1.06, 2.14, 0.76);
  for (let i = 0; i < 14; i++) batch.box('ink', 0, 0.35 + i * 0.09, -0.41, 0.87, 0.025, 0.025);
  batch.box('screen', 0.22, 1.91, -0.411, 0.24, 0.12, 0.018);
  batch.box('metal', 0, 2.19, 0.06, 0.75, 0.1, 0.52);
}

export function servingBar(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('serving-bar', 'crockery-food-domes');
  cabinet(c, 2.25, 0.95, 0.72);
  batch.box('stone', 0, 0.99, 0, 2.35, 0.07, 0.81, true);
  for (let i = 0; i < 3; i++) {
    const x = -0.72 + i * 0.72;
    batch.cyl('metal', x, 1.047, 0, 0.45, 0.025);
    batch.ball('ceramic', x, 1.08, 0, 0.42, 0.21, 0.42);
    batch.ball('metal', x, 1.19, 0, 0.045, 0.045, 0.045);
  }
  for (let i = 0; i < 4; i++) batch.cyl('ceramic', -0.88, 1.043 + i * 0.014, -0.22, 0.2, 0.012);
}

export function diningSet(c: RoomContext): void {
  const batch = c.batch;
  table(c, 1.35, 0.85);
  chair(c, -0.4, -0.83, PI); chair(c, 0.4, -0.83, PI);
  chair(c, -0.4, 0.83); chair(c, 0.4, 0.83);
  for (const x of [-0.4, 0.4]) for (const z of [-0.24, 0.24]) {
    batch.cyl('ceramic', x, .768, z, .24, .016);
    batch.box('metal', x + .18, .766, z, .017, .012, .18);
  }
  batch.cyl('ceramic', 0, .83, 0, .12, .14);
  batch.ball('plant', 0, .97, 0, .2, .17, .2);
}

export function seminarRound(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('round-seminar-table');
  batch.cyl('metal', 0, 0.055, 0, 0.73, 0.11);
  batch.cyl('metal', 0, 0.41, 0, 0.13, 0.66);
  batch.cyl('timber', 0, 0.76, 0, 1.52, 0.07);
  for (let i = 0; i < 6; i++) { const a = i * PI / 3; chair(c, Math.sin(a) * 1.12, Math.cos(a) * 1.12, a, true); }
  stationery(c, 0, 0.8, 0); cup(c, 0.4, 0.8, 0.17);
}

export function seminarU(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('u-shaped-seminar-table');
  for (const sx of [-1, 1]) {
    batch.at(sx * 0.98, 0, 0.14, 0, () => table(c, 0.62, 2.16));
    chair(c, sx * 1.69, -0.45, sx < 0 ? -PI / 2 : PI / 2, true);
    chair(c, sx * 1.69, 0.45, sx < 0 ? -PI / 2 : PI / 2, true);
  }
  batch.at(0, 0, -1.24, 0, () => table(c, 2.6, 0.62));
  chair(c, -0.5, -1.93, PI, true); chair(c, 0.5, -1.93, PI, true);
  cup(c, -.94, .76, .24); book(c, .94, .7875, -.21, .28, 'bookClay', true);
}

export function lectern(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('lectern', 'podium-microphone');
  batch.box('metal', 0, 0.035, 0, 0.58, 0.07, 0.49, true);
  batch.box('timber', 0, 0.54, 0.02, 0.4, 1.02, 0.3, true);
  batch.box('stone', 0, 1.08, 0, 0.62, 0.07, 0.48, true);
  batch.box('paper', 0, 1.125, 0, 0.26, 0.012, 0.29);
  batch.rod('dark', [0.2, 1.12, 0.11], [0.16, 1.38, 0.02], 0.013);
  batch.ball('dark', 0.16, 1.39, 0.01, 0.027, 0.04, 0.06);
}

export function stage(c: RoomContext, w: number, d: number): void {
  const batch = c.batch;
  batch.mark('auditorium-stage', 'projection-screen', 'stage-step-speakers');
  const screenW = Math.min(6.2, w - 0.8), rear = -d / 2 + 0.2;
  batch.box('timber', 0, 0.17, -0.14, w, 0.34, d - 0.28, true);
  batch.box('timber', 0, 0.085, d / 2 - 0.2, w * 0.62, 0.17, 0.4, true);
  batch.box('metal', 0, 0.175, d / 2 - 0.045, w * 0.62, 0.012, 0.045);
  batch.box('dark', 0, 1.84, rear, screenW, 2.04, 0.09);
  batch.box('paper', 0, 1.84, rear + 0.055, screenW - 0.15, 1.88, 0.025);
  batch.box('accent', -screenW * 0.12, 2.1, rear + 0.075, screenW * 0.5, 0.035, 0.01);
  batch.box('ink', 0, 1.7, rear + 0.075, screenW * 0.67, 0.018, 0.01);
  batch.at(-w * 0.32, 0.34, 0.23, 0, () => lectern(c));
  for (const sign of [-1, 1]) {
    const x = sign * (w / 2 - 0.24);
    batch.box('mineral', sign * (w / 2 - 0.06), 1.4, rear + 0.04, 0.12, 2.15, 0.2);
    batch.box('dark', x, 0.96, rear + 0.28, 0.22, 1.18, 0.28, true);
    for (let i = 0; i < 7; i++) batch.box('ink', x, 0.52 + i * 0.13, rear + 0.43, 0.16, 0.025, 0.015);
  }
}

export function trainingDesk(c: RoomContext): void {
  const batch = c.batch;
  batch.at(0, 0, -0.3, 0, () => table(c, 1.42, 0.58));
  chair(c, -0.36, 0.43); chair(c, 0.36, 0.43);
  stationery(c, -.3, .76, -.3); book(c, .4, .7875, -.3, .28, 'bookSage', true);
}

export function auditoriumSeat(c: RoomContext): void {
  const batch = c.batch;
  batch.mark('auditorium-folding-seat');
  for (const x of [-0.23, 0.23]) batch.box('metal', x, 0.25, 0.06, 0.055, 0.5, 0.07);
  batch.box('fabric', 0, 0.48, -0.02, 0.51, 0.13, 0.48, true);
  batch.box('fabric', 0, 0.87, 0.22, 0.52, 0.68, 0.14, true);
  batch.mark('auditorium-seat-hinges', 'seat-back-shell', 'floor-fixing-plates');
  batch.box('timber', 0, .88, .3, .49, .62, .035, true);
  for (const x of [-.23, .23]) {
    batch.box('metal', x, .018, .06, .12, .036, .24, true);
    batch.shape(primitive.cylinder, 'metal', x, .48, .14, .075, .06, .075, 0, 0, PI / 2);
    for (const z of [-.02, .14]) batch.cyl('dark', x, .039, z, .018, .007);
  }
  batch.box('wall', 0, 1.08, .305, .105, .046, .009, true);
  for (const x of [-0.31, 0.31]) {
    batch.box('metal', x, 0.54, 0.04, 0.04, 0.32, 0.06);
    batch.box('timber', x, 0.71, 0.01, 0.08, 0.055, 0.48, true);
  }
}
