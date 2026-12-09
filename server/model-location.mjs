import { readFileSync } from 'node:fs';
let locations;
export function modelLocation(id) {
  if (!locations) {
    const data = JSON.parse(readFileSync(new URL('../src/data/model-catalog.json', import.meta.url), 'utf8'));
    const names = new Map(data.elevators.map(asset => [asset.buildingId, asset.buildingName]));
    locations = new Map();
    for (const { id: buildingId, floors } of data.catalog)
      floors.forEach((floor, index) => {
        for (const [assetId, , , , roomName] of floor.rows) {
          locations.set(
            assetId,
            [names.get(buildingId) || buildingId, index + 1 + 'F', roomName, assetId]
              .filter(Boolean)
              .join(' · ')
          );
        }
      });
    for (const asset of data.elevators) locations.set(asset.id, [asset.buildingName, asset.id].join(' · '));
  }
  return locations.get(id) ?? id;
}
