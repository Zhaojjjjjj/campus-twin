import { CAMPUS } from './campus';
import type { AssetInfo } from '../data/types';

export interface SpaceVersion {
  building: (typeof CAMPUS.buildings)[number];
  assets: AssetInfo[];
  revision: number;
}
export const publishedBuildings = new Map<string, SpaceVersion>();
export async function loadPublishedBuildings() {
  const response = await fetch('./api/space', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (response.status === 404 || (response.ok && response.headers.get('Content-Type')?.includes('text/html')))
    return;
  if (!response.ok) throw new Error('园区空间版本读取失败，请刷新重试');
  const versions: SpaceVersion[] = await response.json();
  for (const version of versions) {
    const i = CAMPUS.buildings.findIndex((b) => b.id === version.building.id);
    if (i < 0) CAMPUS.buildings.push(version.building);
    else CAMPUS.buildings[i] = version.building;
    publishedBuildings.set(version.building.id, version);
  }
}
