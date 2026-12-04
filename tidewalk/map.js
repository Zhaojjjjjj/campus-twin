import { renderTerrain } from './terrain.js';

const WORLD_SIZE = 1600;
const MIN_ZOOM = 1;
const MAX_ZOOM = 2.4;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** One camera for the canvas and SVG. Gesture handlers never measure scene layout. */
export function createCoastalMap(canopy, reducedMotion) {
  const scene = canopy.querySelector('.map-scene');
  const map = canopy.querySelector('.terrain-map');
  const canvas = canopy.querySelector('.terrain-texture');
  const symbols = [...map.querySelectorAll('.marker-symbol')];
  const zoomIn = canopy.querySelector('[data-action="zoom-in"]');
  const zoomOut = canopy.querySelector('[data-action="zoom-out"]');
  const scaleLabel = canopy.querySelector('[data-map-scale]');
  const camera = { x: 0, y: 0, zoom: 1 };
  const target = { ...camera };
  const pointers = new Map();
  let layout;
  let viewport;
  let frame = 0;
  let previousTime = 0;
  let easing = false;
  let velocity = { x: 0, y: 0 };
  let drag;
  let pinch;
  let wasPinch = false;
  let suppressClick = false;
  let previousZoom;

  function homePosition() {
    return { x: layout.width <= 600 ? -42 : 0, y: layout.width > layout.height ? Math.min(-layout.top, 64) : 0, zoom: 1 };
  }

  function constrain(state) {
    const size = layout.size * state.zoom;
    state.x = clamp(state.x, layout.width - layout.left - size, -layout.left);
    state.y = clamp(state.y, layout.height - layout.top - size, -layout.top);
    return state;
  }

  function paint() {
    scene.style.transform = `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`;
    if (previousZoom !== camera.zoom) {
      // Keep labels and hit targets at a constant screen size, even during pinch zoom.
      const inverse = WORLD_SIZE / (layout.size * camera.zoom);
      symbols.forEach(symbol => symbol.setAttribute('transform', `scale(${inverse})`));
      map.dataset.zoom = String(Number(camera.zoom.toFixed(4)));
      if (scaleLabel) scaleLabel.textContent = `${Number((2 / camera.zoom).toFixed(1))} km`;
      previousZoom = camera.zoom;
    }
    zoomIn.disabled = target.zoom >= MAX_ZOOM - .0001;
    zoomOut.disabled = target.zoom <= MIN_ZOOM + .0001;
  }

  function requestPaint() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  function tick(time) {
    frame = 0;
    const elapsed = Math.min(40, previousTime ? time - previousTime : 16.67);
    previousTime = time;
    let moving = false;
    if (easing) {
      const weight = reducedMotion.matches ? 1 : 1 - Math.exp(-elapsed / 62);
      for (const key of ['x', 'y', 'zoom']) camera[key] += (target[key] - camera[key]) * weight;
      const remaining = Math.hypot(target.x - camera.x, target.y - camera.y) + Math.abs(target.zoom - camera.zoom) * 1000;
      if (remaining < .08 || reducedMotion.matches) {
        Object.assign(camera, target);
        easing = false;
      } else moving = true;
    } else if (Math.hypot(velocity.x, velocity.y) > .015 && !pointers.size && !reducedMotion.matches) {
      const next = { ...camera, x: camera.x + velocity.x * elapsed, y: camera.y + velocity.y * elapsed };
      constrain(next);
      if (Math.abs(next.x - camera.x) < .01) velocity.x = 0;
      if (Math.abs(next.y - camera.y) < .01) velocity.y = 0;
      Object.assign(camera, next);
      Object.assign(target, camera);
      const friction = Math.exp(-elapsed / 145);
      velocity.x *= friction;
      velocity.y *= friction;
      moving = true;
    }
    paint();
    if (moving) requestPaint();
    else previousTime = 0;
  }

  function freeze() {
    easing = false;
    velocity = { x: 0, y: 0 };
    Object.assign(target, camera);
  }

  function moveDirect(next) {
    Object.assign(camera, constrain(next));
    Object.assign(target, camera);
    requestPaint();
  }

  function zoomTo(zoom, x = layout.width / 2, y = layout.height / 2) {
    if (pointers.size) return;
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(next - target.zoom) < .000001) return;
    const ratio = next / target.zoom;
    target.x = x - layout.left - (x - layout.left - target.x) * ratio;
    target.y = y - layout.top - (y - layout.top - target.y) * ratio;
    target.zoom = next;
    constrain(target);
    velocity = { x: 0, y: 0 };
    easing = true;
    if (reducedMotion.matches) Object.assign(camera, target);
    requestPaint();
  }

  function measureViewport() {
    viewport ??= canopy.getBoundingClientRect();
    return viewport;
  }

  function beginDrag() {
    const point = [...pointers.values()][0];
    drag = { x: point.x, y: point.y, originX: camera.x, originY: camera.y, marker: point.marker, samples: [{ ...point }] };
    pinch = null;
  }

  function beginPinch() {
    const [a, b] = [...pointers.values()];
    const bounds = measureViewport();
    const x = (a.x + b.x) / 2 - bounds.left;
    const y = (a.y + b.y) / 2 - bounds.top;
    pinch = {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      zoom: camera.zoom,
      worldX: (x - layout.left - camera.x) / camera.zoom,
      worldY: (y - layout.top - camera.y) / camera.zoom,
    };
    wasPinch = true;
    suppressClick = true;
    drag = null;
  }

  canopy.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  canopy.addEventListener('pointerdown', event => {
    if (!pointers.size) suppressClick = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (pointers.size >= 2 || event.target.closest('button, a, input, .map-controls')) return;
    const marker = Boolean(event.target.closest('.map-marker'));
    if (marker && event.pointerType !== 'touch') return;
    if (!marker) event.preventDefault();
    if (!pointers.size) {
      viewport = canopy.getBoundingClientRect();
      freeze();
      wasPinch = false;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, time: event.timeStamp, marker });
    // Let a stationary touch on a marker retain its native click target.
    if (!marker) canopy.setPointerCapture(event.pointerId);
    canopy.classList.add('is-dragging');
    if (pointers.size === 2) {
      for (const id of pointers.keys()) canopy.setPointerCapture(id);
      beginPinch();
    } else beginDrag();
  });

  canopy.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    const point = { ...pointers.get(event.pointerId), x: event.clientX, y: event.clientY, time: event.timeStamp };
    pointers.set(event.pointerId, point);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const bounds = measureViewport();
      const zoom = clamp(pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance, MIN_ZOOM, MAX_ZOOM);
      moveDirect({
        zoom,
        x: (a.x + b.x) / 2 - bounds.left - layout.left - pinch.worldX * zoom,
        y: (a.y + b.y) / 2 - bounds.top - layout.top - pinch.worldY * zoom,
      });
    } else if (drag) {
      if (drag.marker) {
        if (Math.hypot(point.x - drag.x, point.y - drag.y) < 4 && !suppressClick) return;
        suppressClick = true;
        if (!canopy.hasPointerCapture(event.pointerId)) canopy.setPointerCapture(event.pointerId);
      }
      moveDirect({ ...camera, x: drag.originX + point.x - drag.x, y: drag.originY + point.y - drag.y });
      drag.samples.push(point);
      while (drag.samples.length > 2 && point.time - drag.samples[0].time > 80) drag.samples.shift();
    }
  });

  function endPointer(event) {
    // A marker losing implicit capture to this canopy is a transfer, not a lifted finger.
    if (event.type === 'lostpointercapture' && (event.target !== canopy || canopy.hasPointerCapture(event.pointerId))) return;
    if (!pointers.has(event.pointerId)) return;
    const samples = drag?.samples;
    pointers.delete(event.pointerId);
    if (canopy.hasPointerCapture(event.pointerId)) canopy.releasePointerCapture(event.pointerId);
    if (pointers.size) {
      beginDrag();
      return;
    }
    canopy.classList.remove('is-dragging');
    if (event.type === 'pointerup' && !wasPinch && !reducedMotion.matches && samples?.length > 1) {
      const first = samples[0];
      const last = samples.at(-1);
      const elapsed = last.time - first.time;
      if (elapsed > 8 && event.timeStamp - last.time < 70) {
        velocity = { x: clamp((last.x - first.x) / elapsed, -2, 2), y: clamp((last.y - first.y) / elapsed, -2, 2) };
      }
    }
    drag = null;
    pinch = null;
    requestPaint();
  }

  canopy.addEventListener('pointerup', endPointer);
  canopy.addEventListener('pointercancel', endPointer);
  canopy.addEventListener('lostpointercapture', endPointer);
  window.addEventListener('blur', () => {
    freeze();
    const captured = [...pointers.keys()];
    pointers.clear();
    captured.forEach(id => { if (canopy.hasPointerCapture(id)) canopy.releasePointerCapture(id); });
    drag = null;
    pinch = null;
    canopy.classList.remove('is-dragging');
    requestPaint();
  });

  canopy.addEventListener('wheel', event => {
    event.preventDefault();
    const bounds = measureViewport();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? layout.height : 1;
    const delta = clamp(event.deltaY * unit, -100, 100);
    zoomTo(target.zoom * Math.exp(-delta * (event.ctrlKey ? .008 : .002)), event.clientX - bounds.left, event.clientY - bounds.top);
  }, { passive: false });
  window.addEventListener('scroll', () => { viewport = null; }, { passive: true, capture: true });

  function resize() {
    const width = canopy.clientWidth;
    const height = canopy.clientHeight;
    if (layout?.width === width && layout?.height === height) return;
    const firstLayout = !layout;
    const centerX = layout ? (layout.width / 2 - layout.left - camera.x) / (layout.size * camera.zoom) : .5;
    const centerY = layout ? (layout.height / 2 - layout.top - camera.y) / (layout.size * camera.zoom) : .5;
    const size = Math.ceil(Math.max(width, height) * (width > height ? 1.08 : 1.18));
    layout = { width, height, size, left: (width - size) / 2, top: (height - size) / 2 };
    scene.style.width = `${size}px`;
    scene.style.height = `${size}px`;
    scene.style.left = `${layout.left}px`;
    scene.style.top = `${layout.top}px`;
    camera.x = width / 2 - layout.left - centerX * size * camera.zoom;
    camera.y = height / 2 - layout.top - centerY * size * camera.zoom;
    if (firstLayout) Object.assign(camera, homePosition());
    constrain(camera);
    freeze();
    viewport = null;
    previousZoom = null;
    paint();
    const resolution = clamp(Math.round(size * Math.min(devicePixelRatio || 1, 2) * 1.35), 1600, 2800);
    if (canvas.dataset.rendered !== 'true' || Math.abs(canvas.width - resolution) > 200) renderTerrain(canvas, resolution);
  }

  resize();
  new ResizeObserver(resize).observe(canopy);
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      velocity = { x: 0, y: 0 };
      Object.assign(camera, target);
      easing = false;
      requestPaint();
    }
  });

  return {
    zoomBy(delta) { zoomTo(Number((target.zoom + delta).toFixed(4))); },
    reset() {
      if (pointers.size) return;
      velocity = { x: 0, y: 0 };
      Object.assign(target, homePosition());
      constrain(target);
      easing = true;
      if (reducedMotion.matches) Object.assign(camera, target);
      requestPaint();
    },
  };
}
