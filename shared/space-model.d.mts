export interface IfcComponent {
  globalId: string;
  tag: string;
  name: string;
  type: string;
  firstTriangle: number;
  triangleCount: number;
}
export const ifcGuid: RegExp;
export interface ModelProvenance {
  sha256: string;
  size: number;
  fileName: string;
  format: 'DXF' | 'IFC';
  unitScale: number;
  axisMapping: string;
  normalizedOrigin: [number, number, number];
  geometrySha256: string;
}
export interface CalibrationPoint {
  source: [number, number, number];
  target: [number, number, number];
}
export interface ModelCalibration {
  points: CalibrationPoint[];
  tolerance: number;
  placement: { x: number; z: number; angle: number; elevation: number };
  residuals: number[];
  rms: number;
  maxResidual: number;
  withinTolerance: boolean;
  fileSha256: string;
  geometrySha256: string;
  actor: string;
  at: number;
}
export interface ImportedModel {
  components?: IfcComponent[];
  fileName: string;
  format: 'DXF' | 'IFC';
  floor: number | null;
  placement?: { x: number; z: number; angle: number; elevation?: number };
  provenance?: ModelProvenance;
  calibration?: ModelCalibration;
  unitScale?: number;
  normalizedOrigin?: [number, number, number];
  lines: number[];
  faces: number[];
  warnings: string[];
}
export const maxModelValues: number;
export function modelBounds(model: Pick<ImportedModel, 'lines' | 'faces' | 'placement'>): {
  min: number[];
  max: number[];
};
export function modelError(
  models: unknown,
  b: { floors: number; floorH: number; w: number; d: number },
): string | undefined;
export function signModelCalibration(
  model: ImportedModel,
  actor: string,
  at?: number,
  previous?: ModelCalibration,
): ImportedModel;
export function buildingComponents(building: {
  imports?: ImportedModel[];
}): Map<string, IfcComponent & { floor: number | null }>;
