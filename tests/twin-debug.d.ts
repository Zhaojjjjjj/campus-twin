import type { Engine } from '../src/core/engine';
import type { TwinStore } from '../src/data/store';
import type { SearchOverlay } from '../src/ui/search';
import type { BuildingBuild } from '../src/world/building';

export interface TwinDebugContext {
  mode: 'campus' | 'building' | 'floor';
  buildingId: string | undefined;
  floorIdx: number;
  view: 'perspective' | 'top';
  exploded: boolean;
  roomId: string;
  selectedId: string | null;
}

export interface TwinDebug {
  store: TwinStore;
  engine: Engine;
  buildings: BuildingBuild[];
  search: SearchOverlay;
  enterBuilding(id: string): void;
  enterFloor(idx: number): void;
  goCampus(): void;
  showAssetDetail(id: string): void;
  focusRoom(id: string): void;
  exitRoomFocus(): void;
  resetView(duration?: number): void;
  dispose(): void;
  readonly context: TwinDebugContext;
}

declare global {
  interface Window { __twin: TwinDebug }
}
