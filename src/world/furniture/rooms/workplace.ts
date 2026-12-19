/** Workplace, meeting, studio and executive room recipes. */
import type { RoomContext } from '../context';
import {
  addLounge, addPlant, board, book, bookcase, cabinet, creativeBench, displayWall, executiveSuite, meetingTable,
  partsCabinet, phonePod, stationery
} from '../pieces';

export function furnishWork(c: RoomContext): void {
  c.find('stationery-storage', 1.76, 0.66, () => { cabinet(c, 1.65, 1.06, 0.53); stationery(c, -0.42, 1.1, 0); book(c, 0.29, 1.11, 0, 0.28, 'bookSage', true); }, 'back', false);
  c.find('work-whiteboard', 1.8, 0.46, () => board(c), 'right', false);
  if (c.area > 35) c.find('phone-focus-pod', 1.32, 1.4, () => phonePod(c), c.flip ? 'left' : 'front', false);
  c.addWorkstations(Math.max(1, Math.min(12, Math.floor(c.area / 8.5))));
  addPlant(c);
}

export function furnishMeeting(c: RoomContext): void {
  const length = c.area > 58 && c.variant % 3 !== 1 ? 3 : 2.1;
  c.find('meeting-table-chairs', 2.67, length + 1.5, () => meetingTable(c, length), 'center');
  c.find('meeting-display-credenza', 2.05, 0.59, () => displayWall(c), 'back', false);
  c.find('meeting-whiteboard', 1.65, 0.45, () => board(c, 1.5), 'right', false);
  addPlant(c);
}

export function furnishStudio(c: RoomContext): void {
  c.find('creative-workbench', 2.3, 1.86, () => creativeBench(c), c.flip ? 'front' : 'center');
  c.find('studio-sample-wall', 2.03, 0.44, () => board(c, 1.9, true), 'back', false);
  c.find('studio-material-drawers', 1.62, .6, () => { partsCabinet(c); book(c, -.32, 1.2275, 0, .28, 'bookClay', true); }, 'left', false);
  c.addWorkstations(Math.max(1, Math.min(4, Math.floor(c.area / 24))));
  for (let i = 1; i < Math.max(1, Math.min(4, Math.floor(c.area / 34))); i++) c.find('additional-model-workbench', 2.3, 1.86, () => creativeBench(c), i % 2 ? 'front' : 'center');
  addPlant(c);
}

export function furnishExecutive(c: RoomContext): void {
  c.find('executive-desk-and-visitor-chairs', 2.44, 2.64, () => executiveSuite(c), c.flip ? 'front' : 'center');
  c.find('executive-bookcase', 1.62, 0.49, () => bookcase(c), 'back', false);
  addLounge(c, 'front', true);
  addPlant(c);
}
