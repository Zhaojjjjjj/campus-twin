export interface IfcComponent {
  globalId: string;
  tag: string;
  name: string;
  type: string;
  firstTriangle: number;
  triangleCount: number;
}
export const ifcGuid: RegExp;
export interface ImportedModel {
  components?: IfcComponent[];
  fileName: string;
  format: 'DXF' | 'IFC';
  floor: number | null;
  placement?: { x: number; z: number; angle: number };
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
export function buildingComponents(building: {
  imports?: ImportedModel[];
}): Map<string, IfcComponent & { floor: number | null }>;
