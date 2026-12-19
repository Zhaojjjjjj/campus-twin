/** Library, training, seminar and auditorium room recipes. */
import type { RoomContext } from '../context';
import { depth, width, type Edge } from '../kit';
import {
  addPlant, board, book, bookcase, cabinet, displayWall, meetingTable, seminarRound, seminarU, stationery
} from '../pieces';

export function furnishLibrary(c: RoomContext): void {
  for (let i = 0; i < Math.max(2, Math.min(8, Math.floor(c.area / 16))); i++) c.find('library-bookcase', 1.62, 0.48, () => bookcase(c), (['back', 'right', 'left'] as Edge[])[i % 3]);
  for (let i = 0; i < Math.max(1, Math.min(4, Math.floor(c.area / 32))); i++) c.find('reading-table-chairs', 2.65, 3, () => { meetingTable(c, 1.5, 1.1, false); book(c, 0, .7875, 0, .28, 'bookClay', true); }, i % 2 ? 'front' : 'center');
  c.find('library-catalog-cabinet', 1.35, 0.59, () => { cabinet(c, 1.24, 0.98, 0.47); stationery(c, 0, 1.02, 0); }, 'front', false);
  addPlant(c);
}

export function furnishTraining(c: RoomContext): void {
  c.rowSeating(false);
  c.find('training-supply-cabinet', 1.43, 0.59, () => cabinet(c, 1.32, 0.95, 0.46), 'front', false);
  c.find('training-mobile-whiteboard', 1.65, 0.44, () => board(c, 1.5), 'right', false);
}

export function furnishSeminar(c: RoomContext): void {
  const useU = c.variant % 3 === 0 && c.bays.some(b => width(b) > 4.1 && depth(b) > 4.3);
  const primary = useU ? c.find('u-seminar-table-chairs', 4.06, 4.45, () => seminarU(c), 'center', false) : undefined;
  if (!primary) c.find('round-seminar-table-chairs', 3.05, 3.05, () => seminarRound(c), 'center', false);
  c.find('seminar-presentation-credenza', 2.05, 0.59, () => displayWall(c), 'back', false);
  c.find('seminar-discussion-board', 1.7, 0.45, () => board(c, 1.55), 'right', false);
  addPlant(c);
}

export function furnishAuditorium(c: RoomContext): void {
  c.rowSeating(true);
  c.find('auditorium-av-control-cabinet', 1.7, 0.64, () => { cabinet(c, 1.56, 1.02, 0.51); stationery(c, 0, 1.06, 0); }, 'front', false);
  c.find('auditorium-program-board', 1.6, 0.43, () => board(c, 1.45), 'right', false);
}
