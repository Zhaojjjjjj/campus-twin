import { publishedBuildings } from '../config/published';
import raw from './model-catalog.json';
import { CAMPUS } from '../config/campus';
import type { AssetInfo } from './types';

type CatalogRow = [string, AssetInfo['type'], string, string | null, string | null, number];
type CatalogFloor = { rows: CatalogRow[] };
// Regenerate from the assembled interior models with scripts/measure-scene.mjs --catalog.
const data = raw as unknown as {
  catalog: { id: string; floors: CatalogFloor[] }[];
  meta: AssetInfo['meta'][];
  elevators: AssetInfo[];
};
export function getModelAssets(): AssetInfo[] {
  const assets = [
    ...data.elevators.filter((a) => !publishedBuildings.has(a.buildingId)),
    ...Array.from(publishedBuildings.values()).flatMap((v) => v.assets),
  ];
  for (const building of data.catalog) {
    const config = CAMPUS.buildings.find((item) => item.id === building.id);
    if (!config || publishedBuildings.has(building.id)) continue;
    building.floors.forEach((floor, floorIdx) => {
      for (const [id, type, name, roomId, roomName, meta] of floor.rows) {
        assets.push({
          id,
          type,
          name,
          buildingId: config.id,
          buildingName: config.name,
          floorIdx,
          roomId: roomId ?? undefined,
          roomName: roomName ?? undefined,
          meta: data.meta[meta],
        });
      }
    });
  }
  return assets;
}
