import { renderTerrain } from './terrain.js';

const shell = document.querySelector('.app-shell');
const map = document.querySelector('[data-testid="map-canvas"]');
const mapScene = document.querySelector('.map-scene');
const searchPanel = document.querySelector('[data-testid="search-panel"]');
const searchInput = searchPanel.querySelector('input');
const logDialog = document.querySelector('[data-testid="log-dialog"]');
const logForm = document.querySelector('[data-log-form]');
const toast = document.querySelector('.toast');
const placeCards = [...document.querySelectorAll('.place-card')];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let activeFilter = 'all';
let toastTimer;
let totalDistance = 186;

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3000);
}

function updatePlaces() {
  const query = searchInput.value.trim().toLocaleLowerCase();
  let visible = 0;
  placeCards.forEach(card => {
    const matchesType = activeFilter === 'all' || card.dataset.placeType === activeFilter;
    const matchesQuery = !query || card.textContent.toLocaleLowerCase().includes(query);
    card.hidden = !(matchesType && matchesQuery);
    if (!card.hidden) visible++;
  });
  document.querySelector('.result-count').textContent = `${visible} 个地点`;
  document.querySelector('.place-empty').hidden = visible > 0;
}

function setFilter(filter) {
  activeFilter = filter;
  document.querySelectorAll('[data-filter]').forEach(chip => {
    const active = chip.dataset.filter === filter;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
  updatePlaces();
}

function setView(viewName, scroll = true) {
  document.querySelectorAll('[data-view]').forEach(view => {
    view.hidden = view.dataset.view !== viewName;
  });
  document.querySelectorAll('.nav-item').forEach(button => {
    const active = button.dataset.viewTarget === viewName;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  shell.dataset.currentView = viewName;
  if (viewName !== 'explore') searchPanel.hidden = true;
  if (scroll) window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

function openLogDialog() {
  logDialog.showModal();
}

function closeLogDialog() {
  logDialog.close();
}

function toggleSearch() {
  const shouldOpen = searchPanel.hidden || shell.dataset.currentView !== 'explore';
  setView('explore', false);
  searchPanel.hidden = !shouldOpen;
  if (shouldOpen) {
    searchInput.focus({ preventScroll: true });
    document.querySelector('.nearby-column').scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth', block: 'center' });
  }
}

function closeSearch(resetFilter = false) {
  searchPanel.hidden = true;
  searchInput.value = '';
  if (resetFilter) setFilter('all');
  else updatePlaces();
}

const mapState = { zoom: 1, x: 0, y: 0 };
const canopy = document.querySelector('.canopy');

function applyMapTransform() {
  mapScene.style.transform = `translate(${mapState.x}px, ${mapState.y}px) scale(${mapState.zoom})`;
  document.querySelector('[data-action="zoom-in"]').disabled = mapState.zoom >= 2.4;
  document.querySelector('[data-action="zoom-out"]').disabled = mapState.zoom <= 1;
  map.dataset.zoom = String(mapState.zoom);
}

function clampPan() {
  const rect = canopy.getBoundingClientRect();
  const maxOffset = Math.max(0, (mapState.zoom - 1) * rect.width * .55);
  const maxOffsetY = Math.max(0, (mapState.zoom - 1) * rect.height * .55);
  mapState.x = Math.max(-maxOffset, Math.min(maxOffset, mapState.x));
  mapState.y = Math.max(-maxOffsetY, Math.min(maxOffsetY, mapState.y));
}

function changeZoom(delta) {
  const next = Math.max(1, Math.min(2.4, Math.round((mapState.zoom + delta) * 10) / 10));
  mapState.zoom = next;
  if (next === 1) { mapState.x = 0; mapState.y = 0; }
  clampPan();
  applyMapTransform();
}

let dragState = null;
canopy.addEventListener('pointerdown', event => {
  if (mapState.zoom <= 1 || event.button !== 0) return;
  if (event.target.closest('button, a, input, .map-controls, .map-selection')) return;
  dragState = { startX: event.clientX, startY: event.clientY, originX: mapState.x, originY: mapState.y };
  canopy.classList.add('is-dragging');
  canopy.setPointerCapture(event.pointerId);
});
canopy.addEventListener('pointermove', event => {
  if (!dragState) return;
  mapState.x = dragState.originX + (event.clientX - dragState.startX);
  mapState.y = dragState.originY + (event.clientY - dragState.startY);
  clampPan();
  applyMapTransform();
});
function endDrag(event) {
  if (!dragState) return;
  dragState = null;
  canopy.classList.remove('is-dragging');
  if (event?.pointerId !== undefined && canopy.hasPointerCapture?.(event.pointerId)) canopy.releasePointerCapture(event.pointerId);
}
canopy.addEventListener('pointerup', endDrag);
canopy.addEventListener('pointercancel', endDrag);
canopy.addEventListener('wheel', event => {
  event.preventDefault();
  changeZoom(event.deltaY < 0 ? .2 : -.2);
}, { passive: false });

function selectPlace(card) {
  placeCards.forEach(place => place.classList.toggle('selected', place === card));
  const selection = document.querySelector('.map-selection');
  const infoText = card.querySelector('.place-info > p')?.textContent ?? '';
  const iconHref = card.querySelector('.place-mark use')?.getAttribute('href');
  selection.querySelector('strong').textContent = card.dataset.placeName;
  selection.querySelector('small').textContent = '你的下一段海岸';
  selection.querySelector('div > div > span').textContent = `${card.dataset.distance} 公里 · ${infoText}`;
  if (iconHref) selection.querySelector('.map-selection-icon use').setAttribute('href', iconHref);
  window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'instant' : 'smooth' });
}

function saveLog(event) {
  event.preventDefault();
  if (!logForm.reportValidity()) return;
  const data = new FormData(logForm);
  const place = String(data.get('place') || '').trim();
  const distance = Number(data.get('distance'));
  const tideRaw = data.get('tide');
  if (!place || !Number.isFinite(distance) || distance <= 0) return;
  const entry = document.createElement('article');
  entry.className = 'log-entry';
  entry.innerHTML = '<div class="log-date"><strong>今</strong><span>今天</span></div><div><h3></h3><p></p></div><span class="log-status"><svg class="icon"><use href="#i-check"/></svg>已记录</span>';
  entry.querySelector('h3').textContent = place;
  entry.querySelector('p').textContent = `潮线记录 · ${distance} 公里${tideRaw ? ` · ${Number(tideRaw)} 米` : ''} · 刚刚`;
  document.querySelector('[data-testid="log-list"]').prepend(entry);
  totalDistance = Math.round((totalDistance + distance) * 10) / 10;
  document.querySelectorAll('[data-total-distance]').forEach(element => { element.textContent = String(totalDistance); });
  closeLogDialog();
  logForm.reset();
  setView('footprints');
  showToast('已加入你的足迹');
}

async function share() {
  try {
    await navigator.clipboard.writeText(location.href);
    showToast('潮间链接已复制');
  } catch {
    showToast('请复制地址栏链接，与同行者分享');
  }
}

document.querySelectorAll('[data-filter]').forEach(button => {
  button.addEventListener('click', () => setFilter(button.dataset.filter));
});
searchInput.addEventListener('input', updatePlaces);
searchInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeSearch();
});
document.querySelectorAll('[data-view-target]').forEach(button => {
  button.addEventListener('click', () => setView(button.dataset.viewTarget));
});
placeCards.forEach(card => card.querySelector('.row-arrow').addEventListener('click', () => selectPlace(card)));

document.querySelectorAll('[data-action]').forEach(button => {
  button.addEventListener('click', () => {
    switch (button.dataset.action) {
      case 'zoom-in': changeZoom(.2); break;
      case 'zoom-out': changeZoom(-.2); break;
      case 'reset-map':
        mapState.zoom = 1; mapState.x = 0; mapState.y = 0;
        applyMapTransform();
        break;
      case 'locate':
        mapState.zoom = 1; mapState.x = 0; mapState.y = 0;
        applyMapTransform();
        document.querySelector('.map-selection strong').textContent = '南岬灯塔';
        document.querySelector('.map-selection small').textContent = '演示位置 · 非实时定位';
        document.querySelector('.map-selection div > span').textContent = '7.2 公里 · 海岸回环步道';
        document.querySelector('.map-selection use').setAttribute('href', '#i-lighthouse');
        showToast('已回到演示位置：南岬灯塔');
        break;
      case 'toggle-search': toggleSearch(); break;
      case 'close-search': closeSearch(); break;
      case 'clear-search': closeSearch(true); break;
      case 'open-log': openLogDialog(); break;
      case 'close-log': closeLogDialog(); break;
      case 'open-passport': setView('passport'); break;
      case 'share': share(); break;
      default: break;
    }
  });
});
logForm.addEventListener('submit', saveLog);
logDialog.addEventListener('click', event => {
  if (event.target !== logDialog) return;
  const rect = logDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeLogDialog();
});

updatePlaces();
changeZoom(0);
renderTerrain(document.querySelector('.terrain-texture'));
