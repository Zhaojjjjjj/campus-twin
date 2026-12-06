import { ASSET_TYPE_NAME, type AssetInfo, type AssetState } from './types';

export interface AssetSearchFilters {
  buildingId?: string;
  floorIdx?: number;
  type?: AssetInfo['type'];
  status?: AssetState['status'];
}

export interface AssetSearchResult {
  items: AssetInfo[];
  total: number;
  page: number;
  pages: number;
}

const normalize = (text: string): string => text.normalize('NFKC').toLowerCase();

/** Static text is indexed once; returned assets retain their registered identity. */
export class AssetSearch {
  private readonly index: { asset: AssetInfo; text: string }[];

  constructor(assets: Iterable<AssetInfo>) {
    this.index = Array.from(assets, asset => ({
      asset,
      text: normalize([
        asset.id, asset.name, ASSET_TYPE_NAME[asset.type], asset.buildingName,
        asset.roomName ?? '', asset.roomId ?? ''
      ].join(' '))
    })).sort((a, b) => a.asset.id < b.asset.id ? -1 : a.asset.id > b.asset.id ? 1 : 0);
  }

  query(
    text: string,
    filters: AssetSearchFilters,
    getState: (id: string) => AssetState | undefined,
    page = 0
  ): AssetSearchResult {
    const tokens = normalize(text).trim().split(/\s+/u).filter(Boolean);
    const matches = this.index.filter(({ asset, text: indexed }) => {
      if (filters.buildingId !== undefined && asset.buildingId !== filters.buildingId) return false;
      if (filters.floorIdx !== undefined && asset.floorIdx !== filters.floorIdx) return false;
      if (filters.type !== undefined && asset.type !== filters.type) return false;
      if (!tokens.every(token => indexed.includes(token))) return false;
      return filters.status === undefined || (getState(asset.id)?.status ?? 'unknown') === filters.status;
    });
    const total = matches.length;
    const pages = Math.ceil(total / 50);
    page = Math.max(0, Math.min(Math.max(0, pages - 1), Number.isFinite(page) ? Math.floor(page) : 0));
    return { items: matches.slice(page * 50, (page + 1) * 50).map(entry => entry.asset), total, page, pages };
  }
}
