const LEGACY_KEY = 'tidewalk:logs:v1';
const RECORD_PREFIX = 'tidewalk:logs:v2:';
const PAGE_SIZE = 50;
const format = value => String(Number(value.toFixed(1)));
const onStep = (value, scale) => Math.abs(value * scale - Math.round(value * scale)) < 1e-8;
// IDs identify local notes, not security tokens. The counter also survives journal instances.
const pageNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let idCounter = 0;

function recordId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return crypto.randomUUID();
  const counter = (++idCounter).toString(36);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const values = crypto.getRandomValues(new Uint32Array(4));
    return `random-${Array.from(values, value => value.toString(16).padStart(8, '0')).join('')}-${counter}`;
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${pageNonce}-${counter}`;
}

function isRecord(record) {
  return record && typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 100
    && typeof record.place === 'string' && record.place.trim().length > 0 && record.place.length <= 80
    && Number.isFinite(record.distance) && record.distance >= .1 && record.distance <= 999 && onStep(record.distance, 10)
    && (record.tide === null || (Number.isFinite(record.tide) && record.tide >= 0 && record.tide <= 20 && onStep(record.tide, 100)))
    && typeof record.date === 'string' && Number.isFinite(Date.parse(record.date));
}

const sameRecord = (a, b) => a.id === b.id && a.place === b.place && a.distance === b.distance && a.tide === b.tide && a.date === b.date;
const compare = (a, b) => b.timestamp - a.timestamp || a.record.id.localeCompare(b.record.id);

/** Append-only browser notes; v1 and the illustrative baseline are never rewritten. */
export function createJournal(placeNames) {
  const records = new Map();
  const nodes = new Map();
  const rawValues = new Map();
  const subscribers = new Set();
  const reported = new Set();
  const knownPlaces = new Set([...placeNames, '南岬灯塔']);
  const placeCounts = new Map();
  const dayCounts = new Map();
  const distanceCounts = new Map();
  const ordered = [];
  const list = document.querySelector('[data-testid="log-list"]');
  const exampleStart = list.firstElementChild;
  const summary = selector => [...document.querySelectorAll(selector)];
  const summaries = {
    distance: summary('[data-distance-summary]'), places: summary('[data-total-places]'),
    days: summary('[data-total-days]'), longest: summary('[data-longest-distance]'),
  };
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'blue-action';
  more.hidden = true;
  list.id ||= 'tidewalk-log-list';
  more.setAttribute('aria-controls', list.id);
  let distanceTenths = 1860;
  let longestTenths = 640;
  let initializing = true;
  let browserStorage;
  let lastNotice;
  let reconcileQueued = false;

  const total = () => distanceTenths / 10;
  function emit(notice) {
    for (const listener of subscribers) listener({ total: total(), notice });
  }

  function diagnose(operation, key, message, error, level = 'warn') {
    const signature = `${operation}:${key}`;
    if (reported.has(signature)) return;
    reported.add(signature);
    console[level](`[Tidewalk journal] ${operation} (${key})`, error);
    lastNotice = message;
    if (!initializing) emit(message);
  }

  function retained(key) {
    diagnose('storage deletion; retained page snapshot', key,
      '浏览器足迹已被删除或清除；本页保留已加载记录，刷新后以浏览器存储为准',
      'No deletion is applied to in-page notes, including unsaved records.');
    rawValues.delete(key);
  }

  function count(map, key, delta) {
    const value = (map.get(key) || 0) + delta;
    if (value) map.set(key, value);
    else map.delete(key);
  }

  function account(item, delta) {
    distanceTenths += delta * item.tenths;
    if (!knownPlaces.has(item.record.place)) count(placeCounts, item.record.place, delta);
    count(dayCounts, item.day, delta);
    count(distanceCounts, item.tenths, delta);
    if (delta > 0) longestTenths = Math.max(longestTenths, item.tenths);
    else if (item.tenths === longestTenths && !distanceCounts.has(item.tenths)) {
      longestTenths = 640;
      for (const distance of distanceCounts.keys()) longestTenths = Math.max(longestTenths, distance);
    }
  }

  function setText(elements, text) {
    for (const element of elements) if (element.textContent !== text) element.textContent = text;
  }

  function commit() {
    setText(summaries.distance, `累计行走 ${format(total())} 公里`);
    setText(summaries.places, String(28 + placeCounts.size));
    setText(summaries.days, String(17 + dayCounts.size));
    setText(summaries.longest, format(longestTenths / 10));
    more.hidden = nodes.size === records.size;
    if (more.hidden) more.remove();
    else if (!more.isConnected) list.after(more);
    more.textContent = `显示更多足迹（还有 ${records.size - nodes.size} 条）`;
    if (!initializing) emit();
  }

  function paint(entry, item) {
    const { record, date } = item;
    const today = date.toDateString() === new Date().toDateString();
    entry.querySelector('.log-date strong').textContent = today ? '今' : String(date.getDate()).padStart(2, '0');
    entry.querySelector('.log-date span').textContent = today ? '今天' : `${date.getMonth() + 1}月`;
    entry.querySelector('h3').textContent = record.place;
    entry.querySelector('p').textContent = `潮线记录 · ${format(record.distance)} 公里${record.tide !== null ? ` · ${record.tide} 米` : ''} · ${today ? '今天记录' : item.day}`;
  }

  function row(item) {
    const entry = document.createElement('article');
    entry.className = 'log-entry';
    entry.dataset.userLog = item.record.id;
    // Only this fixed template uses HTML; all stored/user values use textContent.
    entry.innerHTML = '<div class="log-date"><strong></strong><span></span></div><div class="log-copy"><h3></h3><p></p></div><span class="log-status"><svg class="icon" aria-hidden="true"><use href="#i-check"/></svg>已记录</span>';
    paint(entry, item);
    nodes.set(item.record.id, entry);
    return entry;
  }

  function mount(item, index) {
    let next = exampleStart;
    for (let i = index + 1; i < ordered.length; i++) {
      const node = nodes.get(ordered[i].record.id);
      if (node) { next = node; break; }
    }
    const entry = nodes.get(item.record.id) || row(item);
    list.insertBefore(entry, next);
  }

  function merge(record, source) {
    const previous = records.get(record.id);
    if (previous && source === 'v1' && previous.source !== 'v1') return false;
    if (previous && sameRecord(previous.record, record)) {
      // Equal payloads still promote provenance: a later v1 update must not win.
      previous.source = source;
      return false;
    }
    const date = new Date(record.date);
    const item = { record, source, date, timestamp: date.getTime(), day: date.toLocaleDateString('zh-CN'), tenths: Math.round(record.distance * 10) };
    if (previous) account(previous, -1);
    records.set(record.id, item);
    account(item, 1);
    if (!initializing) {
      if (previous) ordered.splice(ordered.indexOf(previous), 1);
      let low = 0;
      let high = ordered.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (compare(ordered[middle], item) <= 0) low = middle + 1;
        else high = middle;
      }
      ordered.splice(low, 0, item);
      const existing = nodes.get(record.id);
      if (existing) paint(existing, item);
      // Keep already mounted rows connected, even when a new note precedes the window.
      if (existing || low < Math.max(PAGE_SIZE, nodes.size)) mount(item, low);
    }
    return true;
  }

  function accept(key, raw) {
    if (raw === null) {
      if (rawValues.has(key)) retained(key);
      return false;
    }
    if (rawValues.get(key) === raw) return false;
    rawValues.set(key, raw);
    let stored;
    try { stored = JSON.parse(raw); }
    catch (error) {
      diagnose('parse failed', key, '部分浏览器足迹数据损坏或格式无效；已隔离并保留原始数据，其余记录可用', error);
      return false;
    }
    if (key === LEGACY_KEY) {
      if (stored?.version !== 1 || !Array.isArray(stored.records)) {
        diagnose('invalid v1 envelope', key, '浏览器旧足迹数据损坏或格式无效；已保留原始数据，可继续记录新足迹', new Error('Expected version:1 and records array'));
        return false;
      }
      const valid = new Map();
      for (const record of stored.records) {
        if (isRecord(record)) valid.set(record.id, record);
        else diagnose('invalid v1 record', key, '部分旧足迹格式或精度无效；已保留原始数据并仅导入有效记录', new Error('Record fails journal field/precision validation'));
      }
      let changed = false;
      for (const record of valid.values()) changed = merge(record, 'v1') || changed;
      return changed;
    }
    if (!isRecord(stored) || key !== RECORD_PREFIX + stored.id) {
      diagnose('invalid v2 record', key, '部分浏览器足迹数据损坏或格式无效；已隔离并保留原始数据，其余记录可用', new Error('Record fields, precision, or key/id mismatch'));
      return false;
    }
    return merge(stored, 'v2');
  }

  function read(storage, key) {
    try { return accept(key, storage.getItem(key)); }
    catch (error) {
      diagnose('read failed', key, '浏览器足迹无法读取；已有数据未被覆盖，可继续在本页记录', error, 'error');
      return false;
    }
  }

  function reconcile() {
    let changed = false;
    try {
      browserStorage = window.localStorage;
      changed = read(browserStorage, LEGACY_KEY);
      const present = new Set([LEGACY_KEY]);
      for (let index = 0; index < browserStorage.length; index++) {
        const key = browserStorage.key(index);
        if (!key?.startsWith(RECORD_PREFIX)) continue;
        present.add(key);
        changed = read(browserStorage, key) || changed;
      }
      for (const key of rawValues.keys()) if (!present.has(key)) retained(key);
    } catch (error) {
      diagnose('storage scan failed', RECORD_PREFIX, '浏览器足迹无法读取或不可用；已有数据未被覆盖，可继续在本页记录', error, 'error');
    }
    if (changed && !initializing) commit();
  }

  function reconcileForeground() {
    if (reconcileQueued) return;
    reconcileQueued = true;
    queueMicrotask(() => { reconcileQueued = false; reconcile(); });
  }

  // Register before the first scan so a concurrent tab's append cannot fall in a gap.
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== browserStorage) return;
    if (event.key === null) { if (records.size) retained('localStorage.clear'); return; }
    if (event.key !== LEGACY_KEY && !event.key.startsWith(RECORD_PREFIX)) return;
    if (event.newValue === null) { retained(event.key); return; }
    if (accept(event.key, event.newValue)) commit();
  });
  window.addEventListener('focus', reconcileForeground);
  window.addEventListener('pageshow', reconcileForeground);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconcileForeground(); });

  more.addEventListener('click', () => {
    const next = [];
    for (let index = 0; index < ordered.length; index++) {
      if (nodes.has(ordered[index].record.id)) continue;
      next.push(index);
      if (next.length === PAGE_SIZE) break;
    }
    // Mount backwards so each next row is an anchor, including retained rows
    // whose date changed across tabs. Existing nodes are never recreated.
    for (let index = next.length - 1; index >= 0; index--) mount(ordered[next[index]], next[index]);
    commit();
  });

  function add({ place, distance, tide }) {
    const record = { id: recordId(), date: new Date().toISOString(), place, distance, tide };
    if (!isRecord(record)) throw new TypeError('[Tidewalk journal] add: invalid place, distance, or tide precision');
    const key = RECORD_PREFIX + record.id;
    const raw = JSON.stringify(record);
    let persisted = true;
    try {
      window.localStorage.setItem(key, raw);
      rawValues.set(key, raw);
    } catch (error) {
      persisted = false;
      diagnose('write failed', key, '浏览器无法保存足迹；新记录仅保留在本页', error, 'error');
    }
    merge(record, 'v2');
    commit();
    return { total: total(), persisted };
  }

  reconcile();
  ordered.push(...records.values());
  ordered.sort(compare);
  const fragment = document.createDocumentFragment();
  for (const item of ordered.slice(0, PAGE_SIZE)) fragment.append(row(item));
  list.insertBefore(fragment, exampleStart);
  commit();
  initializing = false;
  return {
    total, add,
    subscribe(listener) {
      subscribers.add(listener);
      listener({ total: total(), notice: lastNotice });
      return () => subscribers.delete(listener);
    },
  };
}
