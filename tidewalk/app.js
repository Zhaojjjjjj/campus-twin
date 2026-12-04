import { createCoastalMap } from './map.js';
import { createJournal } from './journal.js';

const shell = document.querySelector('.app-shell');
const sheet = document.querySelector('.sheet');
const searchPanel = document.querySelector('[data-testid="search-panel"]');
const searchInput = searchPanel.querySelector('input');
const logDialog = document.querySelector('[data-testid="log-dialog"]');
const logForm = document.querySelector('[data-log-form]');
const formError = document.querySelector('.form-error');
const toast = document.querySelector('.toast');
const placeCards = [...document.querySelectorAll('.place-card')];
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const mobileLayout = window.matchMedia('(max-width: 860px)');
const journal = createJournal(placeCards.map(card => card.dataset.placeName));
let activeFilter = 'all';
let toastTimer;
let distanceFrame = 0;
let totalDistance = journal.total();
let searchOpener;
let detailReturn;

function showToast(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => { toast.hidden = true; toast.textContent = ''; }, 4500);
}

function createScrollReveal() {
  const targets = [...document.querySelectorAll('.tide-well, .field-window, .passport-column .passport-card, .large-passport, .place-detail-card, .footprints-layout > div, .footprints-layout > aside, .collection')];
  let observer;
  function observe() {
    observer?.disconnect();
    if (reducedMotion.matches || !('IntersectionObserver' in window)) {
      targets.forEach(target => target.classList.add('reveal-on-scroll', 'is-revealed'));
      return;
    }
    observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    }, { root: mobileLayout.matches ? null : sheet, threshold: .12, rootMargin: '0px 0px -24px 0px' });
    targets.forEach(target => {
      target.classList.add('reveal-on-scroll');
      if (!target.classList.contains('is-revealed')) observer.observe(target);
    });
  }
  observe();
  mobileLayout.addEventListener('change', observe);
  reducedMotion.addEventListener('change', observe);
}

function finishDistance() {
  cancelAnimationFrame(distanceFrame);
  distanceFrame = 0;
  document.querySelectorAll('[data-total-distance]').forEach(element => {
    element.textContent = String(Number(totalDistance.toFixed(1)));
    element.removeAttribute('data-counting');
  });
}

function animateDistance() {
  cancelAnimationFrame(distanceFrame);
  const totals = [...document.querySelectorAll('[data-total-distance]')];
  const from = Number(totals[0].textContent);
  if (reducedMotion.matches || from === totalDistance) { finishDistance(); return; }
  const start = performance.now();
  totals.forEach(element => element.setAttribute('data-counting', 'true'));
  const tick = now => {
    const progress = Math.min(1, (now - start) / 720);
    const value = from + (totalDistance - from) * (1 - (1 - progress) ** 4);
    totals.forEach(element => { element.textContent = String(Number(value.toFixed(1))); });
    if (progress < 1) distanceFrame = requestAnimationFrame(tick);
    else finishDistance();
  };
  distanceFrame = requestAnimationFrame(tick);
}
reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) finishDistance(); });

function updatePlaces(animate = false) {
  const query = searchInput.value.trim().toLocaleLowerCase();
  const visibleCards = [];
  placeCards.forEach(card => {
    card.hidden = !((activeFilter === 'all' || card.dataset.placeType === activeFilter) && (!query || card.textContent.toLocaleLowerCase().includes(query)));
    if (!card.hidden) visibleCards.push(card);
    card.classList.remove('place-card-enter');
  });
  document.querySelector('.result-count').textContent = `${visibleCards.length} 个地点`;
  document.querySelector('.place-empty').hidden = visibleCards.length > 0;
  if (animate && !reducedMotion.matches && visibleCards.length) {
    void visibleCards[0].offsetWidth;
    visibleCards.forEach((card, index) => {
      card.style.setProperty('--stagger-delay', `${Math.min(index, 5) * 48}ms`);
      card.classList.add('place-card-enter');
    });
  }
}

function setFilter(filter) {
  activeFilter = filter;
  document.querySelectorAll('[data-filter]').forEach(chip => {
    const active = chip.dataset.filter === filter;
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
  updatePlaces(true);
}

function syncSearchButtons() {
  document.querySelectorAll('[data-action="toggle-search"]').forEach(button => {
    button.setAttribute('aria-controls', 'place-search');
    button.setAttribute('aria-expanded', String(!searchPanel.hidden && shell.dataset.currentView === 'explore'));
  });
}

function setView(viewName, scroll = true) {
  document.querySelectorAll('[data-view]').forEach(view => { view.hidden = view.dataset.view !== viewName; });
  document.querySelectorAll('.nav-item').forEach(button => {
    const active = button.dataset.viewTarget === (viewName === 'place' ? 'explore' : viewName);
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  shell.dataset.currentView = viewName;
  searchPanel.hidden = viewName !== 'explore' || !searchInput.value.trim();
  syncSearchButtons();
  if (!scroll) return;
  sheet.scrollTo({ top: 0, behavior: 'instant' });
  if (mobileLayout.matches) sheet.scrollIntoView({ block: 'start', behavior: 'instant' });
  else window.scrollTo({ top: 0, behavior: 'instant' });
  const heading = document.querySelector(`[data-view="${viewName}"] h2`);
  if (viewName !== 'explore' && heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

function backToExplore() {
  setView('explore', false);
  if (!detailReturn) return;
  sheet.scrollTo({ top: detailReturn.sheet, behavior: 'instant' });
  window.scrollTo({ top: detailReturn.page, behavior: 'instant' });
  if (detailReturn.focus?.isConnected && !detailReturn.focus.closest('[hidden]')) detailReturn.focus.focus({ preventScroll: true });
}

function clearFormError() {
  formError.hidden = true;
  formError.textContent = '';
  const input = logForm.elements.namedItem('place');
  input.setCustomValidity('');
  input.removeAttribute('aria-invalid');
}

function openLogDialog(place) {
  clearFormError();
  if (place) {
    logForm.elements.namedItem('place').value = place.dataset.placeName;
    logForm.elements.namedItem('distance').value = place.dataset.distance;
    logForm.elements.namedItem('tide').value = place.dataset.tide;
  }
  if (!logDialog.open) logDialog.showModal();
}

function toggleSearch() {
  const shouldOpen = searchPanel.hidden || shell.dataset.currentView !== 'explore';
  searchOpener = document.activeElement;
  setView('explore', false);
  searchPanel.hidden = !shouldOpen;
  syncSearchButtons();
  if (shouldOpen) {
    searchInput.focus({ preventScroll: true });
    document.querySelector('.nearby-column').scrollIntoView({ behavior: reducedMotion.matches ? 'instant' : 'smooth', block: 'start' });
  } else closeSearch();
}

function closeSearch(resetFilter = false) {
  searchPanel.hidden = true;
  searchInput.value = '';
  if (resetFilter) setFilter('all');
  else updatePlaces();
  syncSearchButtons();
  if (searchOpener?.isConnected) searchOpener.focus({ preventScroll: true });
}

const mapCamera = createCoastalMap(document.querySelector('.canopy'), reducedMotion);
const currentPlace = { id: 'lighthouse-loop' };
const placeCategories = { tidepool: '潮间潮池', beach: '海湾与湿地', trail: '海岸步道' };
const placeTypeNames = { tidepool: '岩礁潮池', beach: '沙滩与海湾', trail: '海岸步道' };
const placeAdvice = {
  'white-sand': '建议在退潮前后观察潮池，穿防滑鞋并留在岩石步道上。',
  'crescent-beach': '清晨光线柔和；注意潮线变化，避开湿滑礁石。',
  saltmarsh: '这里是候鸟停歇地，请保持安静，不进入植被保护区。',
  'lighthouse-loop': '沿步道完成回环；海风较强时留意临海崖缘。',
  'shimen-bay': '玄武岩岸边较滑，建议从西侧缓坡靠岸。',
  cliffwalk: '步道临近高地边缘，请留在标记路线内并留意阵风。',
};
const placeIcons = { 'white-sand': 'shell', 'crescent-beach': 'waves', saltmarsh: 'leaf', 'lighthouse-loop': 'lighthouse', 'shimen-bay': 'waves', cliffwalk: 'route' };
const description = card => [...card.querySelector('.place-description').childNodes].map(node => node.textContent.trim()).filter(Boolean).join(' · ');

function updateMapSelection(card, caption = '当前地点') {
  const selection = document.querySelector('.map-selection');
  currentPlace.id = card.dataset.placeId;
  selection.dataset.placeId = currentPlace.id;
  selection.querySelector('strong').textContent = card.dataset.placeName;
  selection.querySelector('small').textContent = caption;
  selection.querySelector('.selection-copy > span').textContent = `${card.dataset.distance} 公里 · ${description(card)}`;
  selection.querySelector('.map-selection-icon use').setAttribute('href', `#i-${placeIcons[currentPlace.id] || 'pin'}`);
  placeCards.forEach(place => {
    const active = place === card;
    place.classList.toggle('selected', active);
    place.setAttribute('aria-pressed', String(active));
  });
  document.querySelectorAll('.map-marker').forEach(marker => {
    const active = marker.dataset.mapPlace === currentPlace.id;
    marker.classList.toggle('selected', active);
    marker.setAttribute('aria-pressed', String(active));
  });
}

function selectPlace(card, trigger = card) {
  detailReturn = { page: scrollY, sheet: sheet.scrollTop, focus: trigger };
  updateMapSelection(card);
  mapCamera.revealPlace(card.dataset.placeId);
  document.querySelector('[data-place-category]').textContent = placeCategories[card.dataset.placeType];
  document.querySelector('[data-place-detail-title]').textContent = card.dataset.placeName;
  document.querySelector('[data-place-detail-description]').textContent = description(card);
  document.querySelector('[data-place-distance]').textContent = card.dataset.distance;
  document.querySelector('[data-place-tide]').textContent = card.dataset.tide;
  document.querySelector('[data-place-type-label]').textContent = placeTypeNames[card.dataset.placeType];
  document.querySelector('[data-place-advice]').textContent = placeAdvice[card.dataset.placeId];
  setView('place');
}

function selectPlaceById(id, trigger) {
  const card = placeCards.find(place => place.dataset.placeId === id);
  if (card) selectPlace(card, trigger);
}

const terrainMap = document.querySelector('.terrain-map');
terrainMap.addEventListener('click', event => {
  const marker = event.target.closest?.('.map-marker');
  if (marker) selectPlaceById(marker.dataset.mapPlace, marker);
});
terrainMap.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const marker = event.target.closest?.('.map-marker');
  if (!marker) return;
  event.preventDefault();
  selectPlaceById(marker.dataset.mapPlace, marker);
});

function saveLog(event) {
  event.preventDefault();
  const placeInput = logForm.elements.namedItem('place');
  const place = placeInput.value.trim();
  if (!place) {
    formError.textContent = '请输入地点名称，不能只填写空格。';
    formError.hidden = false;
    placeInput.setAttribute('aria-invalid', 'true');
    placeInput.setCustomValidity('请输入地点名称');
    placeInput.focus();
    return;
  }
  if (!logForm.reportValidity()) return;
  const data = new FormData(logForm);
  const result = journal.add({ place, distance: Number(data.get('distance')), tide: data.get('tide') === '' ? null : Number(data.get('tide')) });
  logDialog.close();
  logForm.reset();
  setView('footprints');
  showToast(result.persisted ? '已加入你的足迹，保存在此浏览器' : '已加入你的足迹；浏览器无法保存，仅保留在本页');
}

async function share() {
  try {
    await navigator.clipboard.writeText(location.href);
    showToast('潮间链接已复制');
  } catch { showToast('请复制地址栏链接，与同行者分享'); }
}

document.querySelectorAll('[data-filter]').forEach(button => button.addEventListener('click', () => setFilter(button.dataset.filter)));
searchInput.addEventListener('input', () => updatePlaces(true));
searchInput.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closeSearch(); } });
document.querySelectorAll('[data-view-target]').forEach(button => button.addEventListener('click', () => setView(button.dataset.viewTarget)));
placeCards.forEach(card => card.addEventListener('click', () => selectPlace(card)));

document.querySelectorAll('[data-action]').forEach(button => {
  button.addEventListener('click', () => {
    switch (button.dataset.action) {
      case 'zoom-in': mapCamera.zoomBy(.2); break;
      case 'zoom-out': mapCamera.zoomBy(-.2); break;
      case 'reset-map': mapCamera.reset(); break;
      case 'locate': {
        mapCamera.reset();
        updateMapSelection(placeCards.find(card => card.dataset.placeId === 'lighthouse-loop'), '演示位置 · 非实时定位');
        showToast('已回到演示位置：灯塔回环步道');
        break;
      }
      case 'toggle-search': toggleSearch(); break;
      case 'close-search': closeSearch(); break;
      case 'clear-search': closeSearch(true); break;
      case 'open-log': openLogDialog(); break;
      case 'close-log': logDialog.close(); break;
      case 'open-passport': setView('passport'); break;
      case 'open-selected-place': selectPlaceById(button.dataset.placeId, button); break;
      case 'back-to-explore': backToExplore(); break;
      case 'record-selected-place': openLogDialog(placeCards.find(card => card.dataset.placeId === currentPlace.id)); break;
      case 'share': share(); break;
      default: break;
    }
  });
});
logForm.addEventListener('input', clearFormError);
logForm.addEventListener('submit', saveLog);
logDialog.addEventListener('click', event => {
  if (event.target !== logDialog) return;
  const rect = logDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) logDialog.close();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !logDialog.open && shell.dataset.currentView === 'place') backToExplore();
});

// Subscribe only once app state is ready: initialization diagnostics may show a toast.
// Local saves and cross-tab appends use the same synchronous animation target update.
journal.subscribe(({ total, notice }) => {
  if (total !== totalDistance) {
    totalDistance = total;
    animateDistance();
  }
  if (notice) showToast(notice);
});
updateMapSelection(placeCards.find(card => card.dataset.placeId === 'lighthouse-loop'));
finishDistance();
updatePlaces(true);
syncSearchButtons();
createScrollReveal();
