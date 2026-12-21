import type { Engine } from '../src/core/engine';
import type { SpatialCopilot } from '../src/core/copilot';
import type { TwinStore } from '../src/data/store';
import type { TimelineRecorder } from '../src/data/timeline';
import type { CopilotOverlay } from '../src/ui/copilot';
import type { PhotoFloorOverlay } from '../src/ui/photoFloor';
import type { SearchOverlay } from '../src/ui/search';
import type { BuildingBuild } from '../src/world/building';
import type { FloorProgram } from '../src/world/interior-plan';
import type { HeatmapMode } from '../src/world/heatmap';
import type { CampusIR } from '../src/config/campus-ir';

export interface TwinDebugContext {
  mode: 'campus' | 'building' | 'floor';
  buildingId: string | undefined;
  floorIdx: number;
  view: 'perspective' | 'top';
  exploded: boolean;
  roomId: string;
  selectedId: string | null;
  heatmapMode?: HeatmapMode;
  timelineOpen?: boolean;
}

export interface TwinDebug {
  store: TwinStore;
  engine: Engine;
  buildings: BuildingBuild[];
  search: SearchOverlay;
  timeline?: TimelineRecorder;
  copilot?: SpatialCopilot;
  copilotOverlay?: CopilotOverlay;
  photoFloorOverlay?: PhotoFloorOverlay;
  applyDynamicFloorProgram?(buildingId: string, floorIdx: number, program: FloorProgram | null): void;
  readonly materializedFloors?: number;
  setHeatmap?(mode: HeatmapMode): void;
  toggleTimeline?(open?: boolean): void;
  exportCampusIR?(): CampusIR;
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
