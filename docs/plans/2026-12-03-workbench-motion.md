# Workbench Motion Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Apply the six approved React Bits interaction ideas to the existing campus workbench with restrained motion and preserved controls.

**Architecture:** Keep native DOM, CSS and TypeScript. Add scoped Web Animations API utilities for selection indicators, list movement, detail entry, warm tooltips and real-value digit changes; use decorative CSS corners on projected building labels. Respect reduced motion both initially and when the preference changes.

**Tech Stack:** TypeScript, Vite, Three.js, CSS, Web Animations API, Playwright.

---

## Approved direction and boundaries

The user approved implementation after a checkpoint commit. Checkpoint `d314036` contains the completed asset inspector, README and QA. Tidewalk remains outside this task. Keep current warm-white/deep-green styling, dimensions, callbacks, selection, telemetry, IDs and navigation. No new framework or animation dependency. Current PRODUCT.md and DESIGN.md remain authoritative.

Durations: 150–200ms, decelerating easing, transform/opacity only. No bounce, cursor replacement, fake intermediate readings, infinite motion, delayed controls or full-page choreography. Existing focus and scroll restoration must remain intact.

## Task 1: Establish missing-behavior tests

**Create:** `tests/workbench-motion.spec.ts`.

1. Use a same-origin Playwright HTML fixture importing the real `createHud`, real `renderDetail` and real stylesheet. Keep fixture-only references out of production APIs.
2. Cover the active floor/view indicator, retained event nodes and movement, detail entry versus telemetry updates, warm pointer/keyboard tooltips and Escape, touch behavior, noninteractive target corners, real-value counters, initial/dynamic reduced-motion behavior and narrow-screen geometry.
3. Run `npx playwright test tests/workbench-motion.spec.ts --timeout=45000 --reporter=line` and save the expected missing-feature failures in session scratch.
4. Keep existing actual-scene integration tests; use them in the final campus regression.

## Task 2: Implement shared motion primitives

**Create:** `src/ui/motion.ts`.

1. Add a short `playMotion(element, frames, id, duration)` wrapper. Cancel superseded animations, skip hidden/reduced-motion elements, remove settled animations from tracking, and cancel active animations if reduced motion is enabled at runtime.
2. Add `createSelectionIndicator(group, selector)` with a decorative span. Set final layout immediately; animate from the prior rectangle using transforms. Recompute without animation on group resize and scroll. Reattach after native button reconstruction; never increase button count.
3. Add `animateEntry(element, id)` and list-position snapshot/FLIP helpers. Preserve real list nodes and semantics; only actual changes animate.
4. Add warm tooltips for toolbar buttons: 280ms first pointer delay, immediate adjacent hints within 800ms, immediate keyboard focus, no touch hover, no duplicate native title. Preserve other `aria-describedby` tokens. Escape, blur, scrolling, resize and navigation dismiss hints without moving focus.
5. Add real-value digit rolling. First paint and unchanged/noninteger text remain static; expose the new reading immediately. Decorative previous digits use empty aria-hidden ghost elements and CSS content, preventing duplicate DOM text. Never animate sensor metrics or FPS.

## Task 3: Integrate without changing data behavior

**Modify:** `src/ui/hud.ts`, `src/ui/detail.ts`, `src/styles.css`.

1. Wire indicators into native floor/view selection. Count floor buttons rather than all children and preserve buttons across same-building context updates.
2. In `pushLog`, snapshot existing positions before insertion and trim, then animate retained rows from their old positions. Keep three entries and `role=log` semantics.
3. Animate the new detail-card node from `showDetail`, with stable parent layout. Telemetry rerenders never replay the card entry. Animate scene-title changes only when the title actually changes.
4. Install a separate toolbar-tooltip element so existing scene-picking tooltips keep their current behavior. Dismiss it when details/navigation open or context changes.
5. Add four aria-hidden, pointer-transparent corners to projected building labels. Show on hover, focus and active state, then settle without perpetual animation.
6. Preserve asset-stat row identity by label; animate only changed numeric values. In `renderDetail`, retain only the previous elevator-floor reading for a digit transition; all other metrics remain unchanged.
7. Add scoped CSS for indicators, counters and corners. Preserve all phone panel heights, reading-space thresholds and 44px controls. Remove only superseded duplicate entry animations.
8. Run the new tests until green; run the existing 13 detail cases after integration.

## Task 4: Verify and document

**Modify:** `README.md`; **Create:** `docs/qa/2026-12-03-workbench-motion.md`.

1. Build with `npm run build`; run the new file plus the 11 explicit campus files, avoiding unrelated Tidewalk collection.
2. Review production desktop, standard-phone, 568px and 400px layouts, keyboard tooltips, rapid switching and reduced motion. Record automated input separately from diagnostic setup.
3. Verify the served production build, console/request errors, marker alignment, real values and preserved inspector reading/focus.
4. Run `git diff --check`, read back documentation and report the checkpoint commit and verified results. Leave the new motion changes reviewable; do not push or include Tidewalk.
