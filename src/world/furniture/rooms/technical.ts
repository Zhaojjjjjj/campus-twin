/** Lab, workshop, rack, NOC and utility room recipes. */
import type { RoomContext } from '../context';
import type { Edge } from '../kit';
import {
  addPlant, board, cabinet, electricalPanel, fumeHood, labBench, legs, partsCabinet, pipeSkid, screen,
  testChamber, toolWall, workshopBench
} from '../pieces';

export function furnishLab(c: RoomContext): void {
  c.find('laboratory-workbench', 2.38, 2.04, () => labBench(c), 'center');
  if (c.variant % 3 === 0) c.find('fume-hood', 1.66, 0.95, () => fumeHood(c), 'back', false);
  else c.find('environmental-test-instrument', 1.4, 1.08, () => testChamber(c), 'back', false);
  c.find('laboratory-storage', 1.51, 0.61, () => cabinet(c, 1.39, 1.84, 0.48), 'right', false);
  for (let i = 1; i < Math.max(1, Math.min(5, Math.ceil(c.area / 25))); i++) c.find(`laboratory-workbench-${i + 1}`, 2.38, 2.04, () => labBench(c), i % 2 ? 'front' : 'center');
  c.find('lab-procedure-board', 1.5, 0.43, () => board(c, 1.36), 'left', false);
}

export function furnishWorkshop(c: RoomContext): void {
  const batch = c.batch;
  for (let i = 0; i < Math.max(1, Math.min(5, Math.ceil(c.area / 25))); i++) c.find('workshop-model-worktable', 2.35, 1.17, () => workshopBench(c), i % 2 ? 'front' : 'center');
  c.find('workshop-tool-wall', 2.06, 0.43, () => toolWall(c), 'back', false);
  c.find('workshop-parts-cabinet', 1.61, 0.59, () => cabinet(c, 1.5, 1.2, 0.47), 'right', false);
  c.find('prototype-trolley', 1.11, 0.86, () => {
    batch.mark('trolley-castors');
    for (const x of [-0.38, 0.38]) for (const z of [-0.27, 0.27]) batch.ball('dark', x, 0.09, z, 0.11, 0.16, 0.11);
    batch.box('metal', 0, 0.25, 0, 0.93, 0.045, 0.67);
    legs(c, 0.94, 0.68, 0.8);
    batch.box('timber', 0, 0.84, 0, 0.97, 0.06, 0.72, true);
    batch.box('white', 0, 1, 0, 0.57, 0.25, 0.4, true);
    batch.cyl('metal', 0.17, 1.17, 0, 0.16, 0.16);
  }, 'front');
}

export function furnishRack(c: RoomContext): void {
  c.rackLayout();
}

export function furnishNoc(c: RoomContext): void {
  const batch = c.batch;
  c.find('noc-video-wall', 3.67, 0.64, () => {
    batch.mark('noc-display-matrix');
    batch.box('timber', 0, 1.29, 0.15, 3.55, 2.4, 0.18, true);
    for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) batch.at((col - 1) * 1.12, 0, 0, 0,
      () => screen(c, 1.07, 0.67, 1.03 + row * 0.72));
    cabinet(c, 3.38, 0.49, 0.45);
  }, 'back', false);
  c.find('noc-radio-control-credenza', 1.85, 0.67, () => {
    cabinet(c, 1.72, 0.84, 0.53);
    for (let i = 0; i < 3; i++) {
      batch.box('dark', -0.5 + i * 0.5, 0.93, 0, 0.28, 0.11, 0.24, true);
      for (let j = 0; j < 3; j++) batch.box('metal', -0.57 + i * 0.5 + j * 0.06, 0.995, -0.02, 0.025, 0.015, 0.08);
    }
  }, 'right', false);
  c.addWorkstations(Math.max(2, Math.min(16, Math.floor(c.area / 10))), true);
  addPlant(c, 'front');
}

export function furnishUtility(c: RoomContext): void {
  const batch = c.batch;
  if (/样本/.test(c.room.title)) {
    for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(c.area / 14))); i++) c.find('sample-storage-cabinet', 1.51, 0.61, () => {
      cabinet(c, 1.39, 1.84, 0.48, true);
      for (let row = 0; row < 3; row++) for (let col = 0; col < 5; col++) {
        batch.cyl('ceramic', (col - 2) * .23, .42 + row * .48, -.02, .10, .22);
        batch.cyl('ink', (col - 2) * .23, .54 + row * .48, -.02, .11, .025);
      }
    }, (['back', 'right', 'left'] as Edge[])[i % 3], false);
    c.find('sample-test-and-record-bench', 2.38, 2.04, () => labBench(c), 'center');
    c.find('sample-controlled-storage', 1.4, 1.08, () => testChamber(c), 'front', false);
  } else if (/零件|备品/.test(c.room.title)) {
    for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(c.area / 15))); i++) c.find('parts-storage-drawers', 1.61, .59, () => partsCabinet(c), (['back', 'right', 'left'] as Edge[])[i % 3], false);
    c.find('parts-tool-wall', 2.06, .43, () => toolWall(c), 'back', false);
    c.find('parts-inspection-workbench', 2.35, 1.17, () => workshopBench(c), 'center');
  } else if (/活动/.test(c.room.title)) {
    for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(c.area / 15))); i++) c.find('backstage-av-flight-case', 1.3, .85, () => {
      batch.box('dark', 0, .49, 0, 1.12, .8, .7, true);
      for (const y of [.13, .85]) batch.box('metal', 0, y, 0, 1.16, .035, .74);
      for (const x of [-.42, .42]) for (const z of [-.25, .25]) batch.ball('dark', x, .08, z, .11, .14, .11);
      batch.box('metal', 0, .51, -.36, .28, .08, .025);
    }, i % 2 ? 'front' : 'back', false);
    c.find('backstage-preparation-workbench', 2.35, 1.17, () => workshopBench(c), 'center');
    c.find('backstage-supply-storage', 1.61, .59, () => cabinet(c, 1.5, 1.2, .47), 'right', false);
  } else {
    for (let i = 0; i < Math.max(1, Math.min(3, Math.floor(c.area / 30))); i++) c.find('facility-service-panels', 1.85, 1.16, () => electricalPanel(c), i % 2 ? 'left' : 'back', false);
    c.find('facility-pump-pipework', 1.92, 0.96, () => pipeSkid(c), 'right', false);
    c.find('ups-battery-unit', 1.07, 1.16, () => electricalPanel(c, true), 'left', false);
    c.find('maintenance-workbench', 2.35, 1.17, () => workshopBench(c), 'front');
  }
  c.find('safety-procedure-board', 1.45, 0.42, () => board(c, 1.3), 'back', false);
}
