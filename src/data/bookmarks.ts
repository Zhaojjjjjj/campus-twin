import {
  encodeSpatialHash, normalizeSpatialView,
  type SpatialCatalog, type SpatialViewV1
} from '../navigation';

export const BOOKMARK_STORAGE_KEY = 'campus-twin:bookmarks:v1';
export const MAX_BOOKMARKS = 50;

export interface BookmarkStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type BookmarkStorageSource = BookmarkStorage | (() => BookmarkStorage | null | undefined);
export type BookmarkMode = 'persistent' | 'memory' | 'quarantined';

export interface ViewBookmark {
  readonly id: string;
  readonly name: string;
  readonly view: SpatialViewV1;
}

export interface BookmarkAddResult {
  ok: boolean;
  reason?: string;
  id?: string;
}

const MAX_PAYLOAD_LENGTH = 128 * 1024;
const MAX_ID_LENGTH = 160;
const MAX_NAME_LENGTH = 120;

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const safeString = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= limit &&
  value.trim().length > 0 && !/\p{Cc}/u.test(value);

function bookmarkName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_NAME_LENGTH) return undefined;
  const name = value.trim().replace(/\s+/gu, ' ');
  return safeString(name, MAX_NAME_LENGTH) ? name : undefined;
}

/** Do not turn damaged records or a future version into an apparently valid fallback bookmark. */
function canonicalView(input: unknown, catalog: SpatialCatalog): SpatialViewV1 | undefined {
  if (!record(input) || input.version !== 1 ||
    !['campus', 'building', 'floor'].includes(input.level as string) ||
    !['perspective', 'top'].includes(input.view as string) || typeof input.exploded !== 'boolean' ||
    typeof input.timeMinutes !== 'number' || !Number.isFinite(input.timeMinutes) ||
    input.timeMinutes < 0 || input.timeMinutes > 1440) return undefined;
  if (input.buildingId !== undefined && !safeString(input.buildingId, MAX_ID_LENGTH)) return undefined;
  if (input.floorIdx !== undefined && (typeof input.floorIdx !== 'number' || !Number.isInteger(input.floorIdx) || input.floorIdx < 0)) return undefined;
  if (input.level !== 'campus') {
    const building = catalog.buildings.find(building => building.id === input.buildingId);
    if (!building || (input.level === 'floor' &&
      (typeof input.floorIdx !== 'number' || input.floorIdx >= building.floors))) return undefined;
  }
  const target = input.target;
  if (!record(target) || !['overview', 'room', 'asset'].includes(target.kind as string)) return undefined;
  if (target.kind !== 'overview' && !safeString(target.id, MAX_ID_LENGTH)) return undefined;
  const normalized = normalizeSpatialView(input, catalog).view;
  if (normalized.target.kind !== target.kind ||
    (normalized.target.kind !== 'overview' && normalized.target.id !== target.id)) return undefined;
  return normalized;
}

function bookmark(id: string, name: string, view: SpatialViewV1): ViewBookmark {
  Object.freeze(view.target);
  Object.freeze(view);
  return Object.freeze({ id, name, view });
}

/** A small semantic-view collection; telemetry and camera internals are never persisted. */
export class ViewBookmarks {
  private entries: readonly ViewBookmark[] = Object.freeze([]);
  private storage: BookmarkStorage | undefined;
  private currentMode: BookmarkMode = 'persistent';
  private currentNotice = '';
  private sequence = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly catalog: SpatialCatalog,
    storage: BookmarkStorageSource = () => globalThis.localStorage
  ) {
    try {
      this.storage = (typeof storage === 'function' ? storage() : storage) ?? undefined;
      if (!this.storage) { this.useMemory('当前浏览器不提供收藏存储'); return; }
    } catch {
      this.useMemory('无法访问收藏存储');
      return;
    }
    let raw: string | null;
    try { raw = this.storage.getItem(BOOKMARK_STORAGE_KEY); }
    catch { this.useMemory('无法读取收藏存储'); return; }
    if (raw === null) return;
    if (typeof raw !== 'string' || raw.length > MAX_PAYLOAD_LENGTH) {
      this.quarantine('收藏存储格式无效或数据超过安全大小上限');
      return;
    }
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { this.quarantine(); return; }
    if (!record(payload) || !Array.isArray(payload.items)) { this.quarantine(); return; }
    if (payload.version !== 1) this.quarantine();
    if (payload.items.length > MAX_BOOKMARKS) this.quarantine('收藏超过50项，仅显示前50项');
    const entries: ViewBookmark[] = [];
    const ids = new Set<string>(), keys = new Set<string>();
    for (const item of payload.items.slice(0, MAX_BOOKMARKS)) {
      const name = record(item) ? bookmarkName(item.name) : undefined;
      const view = record(item) ? canonicalView(item.view, catalog) : undefined;
      if (!record(item) || !safeString(item.id, MAX_ID_LENGTH) || name === undefined || view === undefined) {
        this.quarantine();
        continue;
      }
      const key = encodeSpatialHash(view);
      if (ids.has(item.id) || keys.has(key)) { this.quarantine('收藏包含重复ID或重复视图'); continue; }
      ids.add(item.id); keys.add(key);
      entries.push(bookmark(item.id, name, view));
    }
    this.entries = Object.freeze(entries);
  }

  get items(): readonly ViewBookmark[] { return this.entries; }
  get mode(): BookmarkMode { return this.currentMode; }
  get notice(): string { return this.currentNotice; }

  add(view: SpatialViewV1, name: string): BookmarkAddResult {
    if (this.currentMode === 'quarantined') return { ok: false, reason: this.currentNotice };
    const normalized = canonicalView(view, this.catalog);
    if (!normalized) return { ok: false, reason: '收藏视图无效或版本不受支持，请重新定位后再收藏。' };
    const label = bookmarkName(name);
    if (label === undefined) return { ok: false, reason: '收藏名称不能为空、包含控制字符或超过120个字符。' };
    const key = encodeSpatialHash(normalized);
    if (this.entries.some(item => encodeSpatialHash(item.view) === key)) return { ok: false, reason: '该视图已收藏。' };
    if (this.entries.length >= MAX_BOOKMARKS) return { ok: false, reason: '收藏已达50项上限，请先删除不再需要的收藏。' };
    let id: string;
    do { id = `bookmark-${++this.sequence}`; } while (this.entries.some(item => item.id === id));
    this.entries = Object.freeze([...this.entries, bookmark(id, label, normalized)]);
    this.save();
    return { ok: true, id };
  }

  remove(id: string): boolean {
    if (this.currentMode === 'quarantined') return false;
    const next = this.entries.filter(item => item.id !== id);
    if (next.length === this.entries.length) return false;
    this.entries = Object.freeze(next);
    this.save();
    return true;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private useMemory(reason: string): void {
    this.storage = undefined;
    this.currentMode = 'memory';
    this.currentNotice = `${reason}，收藏仅本页有效。`;
  }

  private quarantine(reason = '收藏数据损坏或版本不受支持'): void {
    if (this.currentMode === 'quarantined') return;
    this.currentMode = 'quarantined';
    this.currentNotice = `${reason}，已只读隔离，原始存储未改动。`;
  }

  private save(): void {
    if (this.currentMode === 'persistent') {
      try { this.storage?.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify({ version: 1, items: this.entries })); }
      catch { this.useMemory('无法保存收藏'); }
    }
    this.listeners.forEach(cb => cb());
  }
}
