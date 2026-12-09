import { publishedSpace } from './space.mjs';
import { readFileSync } from 'node:fs';
let locations;
export function modelPoint(id, db) {
  if (db && typeof id==='string') {
    const version=publishedSpace(db).find(v=>v.building.id===id.split('-')[0]);
    if(version) {
      const a=version.assets.find(a=>a.id===id);
      return a && {...a,label:[a.buildingName,(a.floorIdx+1)+'F',a.roomName,id].filter(Boolean).join(' · ')};
    }
  }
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

export function modelLocation(id,db) {
  return modelPoint(id,db)?.label ?? id;
}
