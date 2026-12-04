import { createCoastalMap } from './map.js';

const shell = document.querySelector('.app-shell');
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

function createScrollReveal() {
  const targets = document.querySelectorAll('.tide-well, .field-window, .passport-column .passport-card, .large-passport, .place-detail-card, .place-detail-aside, .footprints-layout > div, .footprints-layout > aside, .collection');
  const mobile = window.matchMedia('(max-width: 860px)').matches;
  const observer = 'IntersectionObserver' in window && !reducedMotion.matches
    ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    }, { root: mobile ? null : document.querySelector('.sheet'), threshold: .12, rootMargin: '0px 0px -24px 0px' })
    : null;

  targets.forEach(target => {
    target.classList.add('reveal-on-scroll');
    if (!observer) target.classList.add('is-revealed');
    else observer.observe(target);
  });
}

function animateDistance(from, to) {
  const totals = document.querySelectorAll('[data-total-distance]');
  const format = value => Number(value.toFixed(1)).toString();
  if (reducedMotion.matches) {
    totals.forEach(element => { element.textContent = format(to); });
    return;
  }

  const start = performance.now();
  const duration = 720;
  totals.forEach(element => element.setAttribute('data-counting', 'true'));
  const tick = now => {
    const progress = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - progress) ** 4;
    const value = from + (to - from) * eased;
    totals.forEach(element => { element.textContent = format(value); });
    if (progress < 1) requestAnimationFrame(tick);
    else totals.forEach(element => element.removeAttribute('data-counting'));
  };
  requestAnimationFrame(tick);
}

function updatePlaces(animate = false) {
  const query = searchInput.value.trim().toLocaleLowerCase();
  let visible = 0;
  const visibleCards = [];
  placeCards.forEach(card => {
    const matchesType = activeFilter === 'all' || card.dataset.placeType === activeFilter;
    const matchesQuery = !query || card.textContent.toLocaleLowerCase().includes(query);
    card.hidden = !(matchesType && matchesQuery);
    if (!card.hidden) {
      visible++;
      visibleCards.push(card);
    }
  });
  document.querySelector('.result-count').textContent = `${visible} 个地点`;
  document.querySelector('.place-empty').hidden = visible > 0;

  placeCards.forEach(card => card.classList.remove('place-card-enter'));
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

function openLogDialog(place) {
  if (place) {
    logForm.elements.namedItem('place').value = place.dataset.placeName;
    logForm.elements.namedItem('distance').value = place.dataset.distance;
    logForm.elements.namedItem('tide').value = place.dataset.tide;
  }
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


function updateMapSelection(card, caption = '你的下一段海岸') {
  const selection = document.querySelector('.map-selection');
  currentPlace.id = card.dataset.placeId;
  selection.dataset.placeId = currentPlace.id;
  selection.querySelector('strong').textContent = card.dataset.placeName;
  selection.querySelector('small').textContent = caption;
  selection.querySelector('.selection-copy > span').textContent = `${card.dataset.distance} 公里 · ${card.querySelector('.place-description').textContent.trim()}`;
  const iconHref = card.querySelector('.place-mark use')?.getAttribute('href');
  if (iconHref) selection.querySelector('.map-selection-icon use').setAttribute('href', iconHref);
  document.querySelectorAll('.map-marker').forEach(marker => {
    marker.classList.toggle('selected', marker.dataset.mapPlace === currentPlace.id);
  });
}

function selectPlace(card) {
  placeCards.forEach(place => place.classList.toggle('selected', place === card));
  updateMapSelection(card);
  document.querySelector('[data-place-category]').textContent = placeCategories[card.dataset.placeType] ?? '海岸地点';
  document.querySelector('[data-place-detail-title]').textContent = card.dataset.placeName;
  document.querySelector('[data-place-detail-description]').textContent = card.querySelector('.place-description').textContent.trim();
  document.querySelector('[data-place-distance]').textContent = card.dataset.distance;
  document.querySelector('[data-place-tide]').textContent = card.dataset.tide;
  document.querySelector('[data-place-type-label]').textContent = placeTypeNames[card.dataset.placeType] ?? '海岸地点';
  document.querySelector('[data-place-advice]').textContent = placeAdvice[card.dataset.placeId] ?? '请根据现场海况选择安全的靠岸位置。';
  setView('place');
}

function selectPlaceById(id) {
  const card = placeCards.find(place => place.dataset.placeId === id);
  if (card) selectPlace(card);
}

const terrainMap = document.querySelector('.terrain-map');
terrainMap.addEventListener('click', event => {
  const marker = event.target.closest?.('.map-marker');
  if (marker) selectPlaceById(marker.dataset.mapPlace);
});
terrainMap.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const marker = event.target.closest?.('.map-marker');
  if (!marker) return;
  event.preventDefault();
  selectPlaceById(marker.dataset.mapPlace);
});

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
  const previousDistance = totalDistance;
  totalDistance = Math.round((totalDistance + distance) * 10) / 10;
  animateDistance(previousDistance, totalDistance);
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
searchInput.addEventListener('input', () => updatePlaces(true));
searchInput.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeSearch();
});
document.querySelectorAll('[data-view-target]').forEach(button => {
  button.addEventListener('click', () => setView(button.dataset.viewTarget));
});
placeCards.forEach(card => card.addEventListener('click', () => selectPlace(card)));

document.querySelectorAll('[data-action]').forEach(button => {
  button.addEventListener('click', () => {
    switch (button.dataset.action) {
      case 'zoom-in': mapCamera.zoomBy(.2); break;
      case 'zoom-out': mapCamera.zoomBy(-.2); break;
      case 'reset-map': mapCamera.reset(); break;
      case 'locate': {
        mapCamera.reset();
        const lighthouse = placeCards.find(card => card.dataset.placeId === 'lighthouse-loop');
        if (lighthouse) updateMapSelection(lighthouse, '演示位置 · 非实时定位');
        showToast('已回到演示位置：灯塔回环步道');
        break;
      }
      case 'toggle-search': toggleSearch(); break;
      case 'close-search': closeSearch(); break;
      case 'clear-search': closeSearch(true); break;
      case 'open-log': openLogDialog(); break;
      case 'close-log': closeLogDialog(); break;
      case 'open-passport': setView('passport'); break;
      case 'open-selected-place': selectPlaceById(button.dataset.placeId); break;
      case 'back-to-explore': setView('explore'); break;
      case 'record-selected-place': {
        const place = placeCards.find(card => card.dataset.placeId === currentPlace.id);
        if (place) openLogDialog(place);
        break;
      }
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

updatePlaces(true);
createScrollReveal();
