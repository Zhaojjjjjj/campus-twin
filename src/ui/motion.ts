/** Short, interruptible workbench motion. Data and control state always update immediately. */
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const running = new Set<Animation>();
const easing = 'cubic-bezier(0.22, 1, 0.36, 1)';

reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) for (const animation of running) animation.cancel();
});

export function playMotion(el: HTMLElement, frames: Keyframe[], id: string, duration = 180): Animation | undefined {
  for (const animation of el.getAnimations()) if (animation.id === id) animation.cancel();
  if (reducedMotion.matches || !el.isConnected || !el.getClientRects().length) return;
  const animation = el.animate(frames, { duration, easing });
  animation.id = id;
  running.add(animation);
  const forget = (): void => { running.delete(animation); };
  void animation.finished.then(forget, forget);
  return animation;
}

export function animateEntry(el: HTMLElement, id: string): void {
  playMotion(el, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], id);
}

/** The marker moves independently, so buttons, focus rings and hit targets remain stationary. */
export function createSelectionIndicator(group: HTMLElement, selector: string): { sync(animate?: boolean): void } {
  const marker = document.createElement('span');
  marker.className = 'selection-indicator';
  marker.setAttribute('aria-hidden', 'true');
  marker.hidden = true;
  let selected: HTMLElement | null = null;
  const sync = (animate = true): void => {
    const target = group.querySelector<HTMLElement>(selector);
    const previous = marker.isConnected && !marker.hidden ? marker.getBoundingClientRect() : null;
    if (!marker.isConnected) group.prepend(marker);
    group.classList.toggle('has-selection', Boolean(target));
    if (!target || !group.getClientRects().length) {
      marker.getAnimations().forEach(animation => animation.cancel());
      marker.hidden = true;
      selected = null;
      return;
    }
    const changed = target !== selected;
    selected = target;
    marker.hidden = false;
    marker.style.left = `${target.offsetLeft}px`;
    marker.style.top = `${target.offsetTop}px`;
    marker.style.width = `${target.offsetWidth}px`;
    marker.style.height = `${target.offsetHeight}px`;
    const final = target.getBoundingClientRect();
    if (animate && changed && previous?.width && final.width) {
      playMotion(marker, [
        { transform: `translate(${previous.left - final.left}px, ${previous.top - final.top}px) scale(${previous.width / final.width}, ${previous.height / final.height})` },
        { transform: 'none' }
      ], 'workbench:selection');
    } else if (!animate) {
      marker.getAnimations().forEach(animation => animation.cancel());
    }
  };
  const observer = new ResizeObserver(() => sync(false));
  observer.observe(group);
  group.addEventListener('scroll', () => sync(false), { passive: true });
  return { sync };
}

export function capturePositions(container: HTMLElement): Map<HTMLElement, DOMRect> {
  return new Map([...container.children].filter((el): el is HTMLElement => el instanceof HTMLElement).map(el => [el, el.getBoundingClientRect()]));
}

export function animateListInsert(container: HTMLElement, inserted: HTMLElement, before: Map<HTMLElement, DOMRect>): void {
  for (const [row, old] of before) {
    if (row.parentElement !== container) continue;
    for (const animation of row.getAnimations()) {
      if (animation.id === 'workbench:list-shift' || animation.id === 'workbench:list-enter') animation.cancel();
    }
    const now = row.getBoundingClientRect();
    const delta = old.top - now.top;
    if (Math.abs(delta) > 0.5) playMotion(row, [{ transform: `translateY(${delta}px)` }, { transform: 'none' }], 'workbench:list-shift');
  }
  animateEntry(inserted, 'workbench:list-enter');
}

/** Current digits are real text; previous glyphs are empty, aria-hidden decoration. */
export function setRollingText(el: HTMLElement, next: string, previous = el.dataset.motionValue ?? el.textContent ?? ''): void {
  el.dataset.motionValue = next;
  if (next === previous) return;
  const integer = /^\d[\d,]*F?$/;
  if (!previous || !integer.test(previous) || !integer.test(next) || reducedMotion.matches || !el.isConnected || !el.getClientRects().length) {
    el.textContent = next;
    return;
  }
  const fragment = document.createDocumentFragment();
  const changes: { current: HTMLElement; ghost?: HTMLElement }[] = [];
  [...next].forEach((char, index) => {
    const old = previous[index + previous.length - next.length];
    if (!/\d/.test(char) || old === char) {
      fragment.append(document.createTextNode(char));
      return;
    }
    const digit = document.createElement('span');
    digit.className = 'counter-digit';
    const current = document.createElement('span');
    current.className = 'counter-current';
    current.textContent = char;
    digit.append(current);
    let ghost: HTMLElement | undefined;
    if (old && /\d/.test(old)) {
      ghost = document.createElement('span');
      ghost.className = 'counter-previous';
      ghost.dataset.value = old;
      ghost.setAttribute('aria-hidden', 'true');
      digit.append(ghost);
    }
    fragment.append(digit);
    changes.push({ current, ghost });
  });
  el.replaceChildren(fragment);
  for (const { current, ghost } of changes) {
    playMotion(current, [{ transform: 'translateY(90%)', opacity: 0 }, { transform: 'none', opacity: 1 }], 'workbench:counter-current');
    if (ghost) {
      const animation = playMotion(ghost, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-90%)', opacity: 0 }], 'workbench:counter-previous');
      const remove = (): void => { ghost.remove(); };
      if (animation) void animation.finished.then(remove, remove);
      else remove();
    }
  }
}

/** Delayed first hover, warm adjacent hints and immediate keyboard descriptions. */
export function installWarmTooltips(toolbar: HTMLElement, hint: HTMLElement): { hide(): void } {
  let active: HTMLButtonElement | null = null;
  let timer: number | undefined;
  let warmUntil = 0;
  let ignoreFocusUntil = 0;
  let hintSource: 'pointer' | 'keyboard' = 'pointer';
  let touchFocus = false;
  const labels = new Map<HTMLButtonElement, string>();
  for (const button of toolbar.querySelectorAll<HTMLButtonElement>('button')) {
    labels.set(button, button.title || button.getAttribute('aria-label') || '');
    button.removeAttribute('title');
  }
  const hide = (): void => {
    if (!hint.hidden) warmUntil = performance.now() + 800;
    window.clearTimeout(timer);
    timer = undefined;
    if (active) {
      const descriptions = (active.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(id => id && id !== hint.id);
      if (descriptions.length) active.setAttribute('aria-describedby', descriptions.join(' '));
      else active.removeAttribute('aria-describedby');
    }
    active = null;
    hint.hidden = true;
  };
  const show = (button: HTMLButtonElement): void => {
    if (active !== button || button.disabled || !button.getClientRects().length || button.closest('[inert]')) return;
    hint.textContent = labels.get(button) ?? '';
    hint.hidden = false;
    const rect = button.getBoundingClientRect();
    hint.style.left = `${Math.max(12, Math.min(rect.left + (rect.width - hint.offsetWidth) / 2, innerWidth - hint.offsetWidth - 12))}px`;
    hint.style.top = `${Math.max(12, Math.min(rect.bottom + 8, innerHeight - hint.offsetHeight - 12))}px`;
    const descriptions = (button.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    if (!descriptions.includes(hint.id)) descriptions.push(hint.id);
    button.setAttribute('aria-describedby', descriptions.join(' '));
    warmUntil = performance.now() + 800;
    playMotion(hint, [{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }], 'workbench:tooltip', 150);
  };
  const target = (event: Event): HTMLButtonElement | null => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    return button && toolbar.contains(button) && !button.disabled ? button : null;
  };
  toolbar.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch') return;
    const button = target(event);
    if (!button || (event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) return;
    hide();
    hintSource = 'pointer';
    touchFocus = false;
    active = button;
    if (performance.now() < warmUntil) show(button);
    else timer = window.setTimeout(() => show(button), 280);
  });
  toolbar.addEventListener('pointerout', event => {
    const button = target(event);
    if (button === active && hintSource === 'pointer' && !(event.relatedTarget instanceof Node && button?.contains(event.relatedTarget))) hide();
  });
  toolbar.addEventListener('pointerdown', event => {
    touchFocus = event.pointerType === 'touch';
    ignoreFocusUntil = performance.now() + 100;
    hide();
  });
  toolbar.addEventListener('focusin', event => {
    const button = target(event);
    if (!button || touchFocus || performance.now() < ignoreFocusUntil) return;
    hide();
    hintSource = 'keyboard';
    active = button;
    show(button);
  });
  toolbar.addEventListener('focusout', event => {
    if (target(event) === active && hintSource === 'keyboard') hide();
  });
  window.addEventListener('keydown', event => {
    ignoreFocusUntil = 0;
    touchFocus = false;
    if (event.key !== 'Escape') return;
    const visible = !hint.hidden;
    hide();
    if (visible) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { capture: true });
  window.addEventListener('resize', hide);
  window.addEventListener('scroll', hide, { capture: true, passive: true });
  return { hide };
}
