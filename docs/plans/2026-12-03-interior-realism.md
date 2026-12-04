# Interior Realism Implementation Plan

**Date:** 2026-12-03

**Goal:** Make entering a floor visibly more architectural and materially convincing, preserving the existing campus design, twenty programmes and all asset IDs.

**Approved context:** User requested a stronger visible improvement and more realistic floor interiors. PRODUCT.md and DESIGN.md remain authoritative. Existing workbench motion changes remain in the workspace. The prior final 72-test run was recovered as 72 passed (4.5m); it describes the pre-realism code only. Tidewalk is unrelated and remains untouched.

## Observed causes

- `interior-architecture.ts` compresses every wall, glazed partition and mullion vertically in cutaway mode. In A3 the maximum visible wall height is about 1.45m, despite a 3.8m storey.
- Office carpet and other room finishes reuse the same pale tile material with a color change.
- Furniture lacks wood/fabric surface maps, and monitor faces are solid colors.
- Whole-floor framing makes existing product geometry hard to see; no room close-view control exists.
- Ceiling panels disappear while fixture frames float unsupported; small furniture lacks consistent contact depth.

## Scope

1. Shared deterministic PBR finishes: limestone circulation, carpet offices/meeting/training/auditorium, oak hospitality/studio spaces, epoxy labs/workshops/utilities, raised antistatic server rooms. Separate color/bump/roughness maps, bounded shared texture sources.
2. Shared wood, upholstery and plaster materials plus generic monitor screen graphics. No fabricated live data.
3. Dual full-height and cutaway geometry, clipping foreground wall segments to a cut height while retaining rear/side structure and glass at authored height. No whole-mesh vertical squeezing.
4. Physical glazing rails, ceiling perimeter coves, linear diffusers, suspension rods and restrained room-specific wall finishes, batched by material. Preserve all doors, openings, furniture reservations and registered device counts.
5. One shared, non-pickable instanced contact-shadow batch per floor in addition to real renderer shadows; adapt interior lighting without changing campus lighting outside floor mode.
6. Lower floor overview angle while preserving full-floor framing; add a native room close-view selector derived from the actual plan. Reset returns to the same floor overview; selection/control remains usable. Hide transient floating room labels only in close view.

## Implementation and ownership

- Coordinator: `interior-architecture.ts`, new `interior-details.ts`, floor integration, engine lighting profile, main/HUD room selector and local responsive styling, tests and docs.
- Bounded parallel task: only new `interior-materials.ts`, with the agreed `interiorFinish`, `furnishingMaterial`, `monitorMaterial` API.
- New `tests/interior-realism.spec.ts`: six integration tests were first observed failing for missing features; a seventh lighting/state test was added and observed failing before its implementation.

## Verification

- Save before/after matched diagnostic cameras for A3 office, A1 cafe, B2 rack, C2 lab and D1 auditorium, including whole-floor and close views. Keep renderer calls/triangles/textures and browser errors with captures.
- Verify all 98 floor finish assignments, material maps and color spaces, wall heights and undistorted transforms, shared non-pickable contact shadows, room close/reset and physical ceiling systems.
- Verify three interior light pools follow the current floor's modeled light states, reach zero added intensity when all are off, and restore the time-dependent exterior environment profile on exit.
- Run type/build checks and explicit campus test files (including motion and realism), avoiding unrelated Tidewalk collection.
- Verify native room selection, actual device picking/control, mobile layout and day/night; inspect images for wall occlusion, floating geometry, repeat scale and contact-shadow halos.
- Write current QA with actual evidence, distinguish generated demonstration interiors from surveyed/BIM reconstruction, and record performance limits honestly.
