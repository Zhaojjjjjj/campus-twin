const STORAGE_KEY = 'tidewalk:logs:v1';
const format = value => String(Number(value.toFixed(1)));
const onStep = (value, scale) => Math.abs(value * scale - Math.round(value * scale)) < 1e-8;

function isRecord(record) {
  return record && typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 100
    && typeof record.place === 'string' && record.place.trim().length > 0 && record.place.length <= 80
    && Number.isFinite(record.distance) && record.distance >= .1 && record.distance <= 999 && onStep(record.distance, 10)
    && (record.tide === null || (Number.isFinite(record.tide) && record.tide >= 0 && record.tide <= 20 && onStep(record.tide, 100)))
    && typeof record.date === 'string' && Number.isFinite(Date.parse(record.date));
}

function readRecords() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (stored?.version !== 1 || !Array.isArray(stored.records)) return [];
    return [...new Map(stored.records.filter(isRecord).map(record => [record.id, record])).values()];
  } catch { return []; }
}

/** Personal notes stay on this browser; the illustrative baseline remains separate. */
export function createJournal(placeNames) {
  let records = readRecords();
  const knownPlaces = new Set([...placeNames, '南岬灯塔']);
  const list = document.querySelector('[data-testid="log-list"]');

  function total() {
    return Math.round((186 + records.reduce((sum, record) => sum + record.distance, 0)) * 10) / 10;
  }

  function render() {
    list.querySelectorAll('[data-user-log]').forEach(entry => entry.remove());
    const fragment = document.createDocumentFragment();
    [...records].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).forEach(record => {
      const date = new Date(record.date);
      const today = date.toDateString() === new Date().toDateString();
      const entry = document.createElement('article');
      entry.className = 'log-entry';
      entry.dataset.userLog = record.id;
      entry.innerHTML = '<div class="log-date"><strong></strong><span></span></div><div class="log-copy"><h3></h3><p></p></div><span class="log-status"><svg class="icon" aria-hidden="true"><use href="#i-check"/></svg>已记录</span>';
      entry.querySelector('.log-date strong').textContent = today ? '今' : String(date.getDate()).padStart(2, '0');
      entry.querySelector('.log-date span').textContent = today ? '今天' : `${date.getMonth() + 1}月`;
      entry.querySelector('h3').textContent = record.place;
      entry.querySelector('p').textContent = `潮线记录 · ${format(record.distance)} 公里${record.tide !== null ? ` · ${record.tide} 米` : ''} · ${today ? '今天记录' : date.toLocaleDateString('zh-CN')}`;
      fragment.append(entry);
    });
    list.prepend(fragment);
    document.querySelectorAll('[data-distance-summary]').forEach(element => { element.textContent = `累计行走 ${format(total())} 公里`; });
    const newPlaces = new Set(records.map(record => record.place).filter(place => !knownPlaces.has(place)));
    const days = new Set(records.map(record => new Date(record.date).toLocaleDateString('zh-CN')));
    document.querySelectorAll('[data-total-places]').forEach(element => { element.textContent = String(28 + newPlaces.size); });
    document.querySelectorAll('[data-total-days]').forEach(element => { element.textContent = String(17 + days.size); });
    document.querySelectorAll('[data-longest-distance]').forEach(element => { element.textContent = format(records.reduce((longest, record) => Math.max(longest, record.distance), 64)); });
  }

  function add({ place, distance, tide }) {
    const record = { id: crypto.randomUUID(), date: new Date().toISOString(), place, distance, tide };
    records = [...new Map([...readRecords(), ...records, record].map(item => [item.id, item])).values()];
    let persisted = true;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, records })); }
    catch { persisted = false; }
    render();
    return { total: total(), persisted };
  }

  render();
  return { total, add };
}
