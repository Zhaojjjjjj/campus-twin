import { readFileSync } from 'node:fs';
let locations;
export function modelPoint(id) {
  if (!locations) {
    const data = JSON.parse(readFileSync(new URL('../src/data/model-catalog.json', import.meta.url), 'utf8'));
    const names = new Map(data.elevators.map(asset => [asset.buildingId, asset.buildingName]));
    locations = new Map();
    for (const { id: buildingId, floors } of data.catalog)
      floors.forEach((floor, index) => {
        for (const [assetId, , , roomId, roomName] of floor.rows) {
          const label = [names.get(buildingId) || buildingId, index + 1 + 'F', roomName, assetId]
            .filter(Boolean).join(' · ');
          locations.set(assetId, { buildingId, floorIdx: index, roomId: roomId ?? '', label });
        }
      });
    for (const asset of data.elevators) locations.set(asset.id, { ...asset, label: [asset.buildingName, asset.id].join(' · ') });
  }
  return locations.get(id);
}

export function modelLocation(id) {
  return modelPoint(id)?.label ?? id;
}
