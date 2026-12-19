/** Reception, exhibition, cafe, lounge and dining room recipes. */
import type { RoomContext } from '../context';
import {
  addLounge, addPlant, board, cafeTable, cabinet, coffeeBar, cup, diningSet, displayWall, infoWall, legs, modelPlinth,
  servingBar, sofa, stationery, table
} from '../pieces';

export function furnishReception(c: RoomContext): void {
  const batch = c.batch;
  c.find('reception-desk', 2.85, 1.23, () => {
    batch.mark('reception-slat-front', 'accessible-counter');
    cabinet(c, 2.55, 0.99, 0.76);
    batch.box('stone', 0, 1.07, 0, 2.75, 0.08, 0.86, true);
    for (let i = 0; i < 15; i++) batch.box('timber', -1.16 + i * 0.165, 0.55, -0.414, 0.055, 0.76, 0.04, true);
    batch.box('white', 0.85, 0.8, -0.45, 0.72, 0.055, 0.27, true);
    stationery(c, -0.6, 1.12, 0.02);
    batch.cyl('ceramic', 0.69, 1.23, 0.05, 0.16, 0.23);
    batch.ball('plant', 0.69, 1.42, 0.05, 0.27, 0.21, 0.27);
  }, c.flip ? 'left' : 'back');
  c.find('reception-information-wall', 2.05, 0.36, () => infoWall(c), 'right', false);
  for (let i = 0; i < Math.max(1, Math.min(3, Math.floor(c.area / 42))); i++) addLounge(c, i % 2 ? 'center' : 'front', true);
  addPlant(c);
}

export function furnishExhibition(c: RoomContext): void {
  c.find('exhibition-story-board', 2.08, 0.44, () => board(c, 1.95), 'back', false);
  const count = Math.max(2, Math.min(10, Math.floor(c.area / 12)));
  for (let i = 0; i < count; i++) c.find(`model-plinth-${i + 1}`, 1.12, 1.12, () => modelPlinth(c, i), i % 2 ? 'front' : 'center', false);
  c.find('exhibition-sample-panel', 1.86, 0.45, () => board(c, 1.73, true), 'right', false);
  c.find('gallery-bench', 1.55, 0.55, () => { legs(c, 1.42, 0.46, 0.4); c.batch.box('timber', 0, 0.46, 0, 1.5, 0.12, 0.5, true); }, 'left');
  addPlant(c);
}

export function furnishCafe(c: RoomContext): void {
  c.find('coffee-bar-and-machine', 2.68, 0.99, () => coffeeBar(c), 'back', false);
  c.find('coffee-back-cabinet', 1.76, 0.61, () => { cabinet(c, 1.65, 1.35, 0.5, true); for (let i = 0; i < 4; i++) cup(c, -0.53 + i * 0.34, 1.38, 0); }, 'right', false);
  for (let i = 0; i < Math.max(1, Math.min(6, Math.floor(c.area / 13))); i++) c.find('cafe-table-chairs', 2.05, 1.32, () => cafeTable(c), i % 2 ? 'front' : 'center');
  addPlant(c);
}

export function furnishLounge(c: RoomContext): void {
  const batch = c.batch;
  const first = c.bays[0] ?? c.bounds;
  for (let i = 0; i < Math.max(1, Math.min(4, Math.floor(c.area / 34))); i++) addLounge(c, i % 2 ? 'front' : 'center', first.x1 - first.x0 < 3.2);
  c.find('lounge-media-credenza', 2.05, 0.6, () => displayWall(c), 'back', false);
  c.find('reading-armchair-side-table', 1.75, 1.18, () => {
    batch.at(-0.34, 0, 0, 0, () => sofa(c, 0.98));
    batch.at(0.57, 0, -0.04, 0, () => { table(c, 0.42, 0.44, 0.46, 'stone'); cup(c, 0, 0.47, 0); });
  }, 'front');
  addPlant(c);
  c.find('lounge-magazine-shelves', 1.18, 0.49, () => cabinet(c, 1.08, 0.78, 0.39, true), 'left');
}

export function furnishDining(c: RoomContext): void {
  c.find('dining-serving-bar', 2.52, 1, () => servingBar(c), 'back', false);
  for (let i = 0; i < Math.max(1, Math.min(6, Math.floor(c.area / 15))); i++) c.find('dining-table-four-chairs', 1.87, 2.46, () => diningSet(c), i % 2 ? 'front' : 'center');
  c.find('dining-crockery-cabinet', 1.45, 0.62, () => { cabinet(c, 1.3, 1.1, 0.49); for (let i = 0; i < 3; i++) cup(c, -0.4 + i * 0.4, 1.14, 0); }, 'right', false);
  addPlant(c);
}
