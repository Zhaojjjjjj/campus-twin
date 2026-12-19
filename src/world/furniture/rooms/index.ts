/** Dispatch table for all 18 planned room kinds. */
import type { RoomKind } from '../../interior-plan';
import type { RoomContext } from '../context';
import { furnishAuditorium, furnishLibrary, furnishSeminar, furnishTraining } from './learning';
import { furnishCafe, furnishDining, furnishExhibition, furnishLounge, furnishReception } from './hospitality';
import { furnishExecutive, furnishMeeting, furnishStudio, furnishWork } from './workplace';
import { furnishLab, furnishNoc, furnishRack, furnishUtility, furnishWorkshop } from './technical';

export type RoomRecipe = (c: RoomContext) => void;

export const RECIPES: Record<RoomKind, RoomRecipe> = {
  reception: furnishReception,
  exhibition: furnishExhibition,
  cafe: furnishCafe,
  lounge: furnishLounge,
  work: furnishWork,
  meeting: furnishMeeting,
  studio: furnishStudio,
  library: furnishLibrary,
  training: furnishTraining,
  executive: furnishExecutive,
  lab: furnishLab,
  workshop: furnishWorkshop,
  rack: furnishRack,
  noc: furnishNoc,
  utility: furnishUtility,
  auditorium: furnishAuditorium,
  dining: furnishDining,
  seminar: furnishSeminar
};
