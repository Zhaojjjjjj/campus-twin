/** Small, shared line icons. All SVGs are decorative; their controls carry the accessible name. */
export type IconName =
  | 'menu' | 'close' | 'chevron' | 'home' | 'perspective' | 'top' | 'reset'
  | 'plus' | 'minus' | 'sun' | 'moon' | 'layers' | 'shield' | 'data' | 'pin'
  | 'check' | 'clock' | 'warning' | 'desk' | 'light' | 'extinguisher' | 'smoke'
  | 'hydrant' | 'alarm' | 'exit' | 'door' | 'elevator' | 'cctv' | 'sensor'
  | 'search' | 'focus' | 'heatmap' | 'history' | 'spark' | 'play' | 'pause' | 'camera';

const paths: Record<IconName, string> = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  home: '<path d="m3 10 9-7 9 7M5 9v11h14V9M9 20v-7h6v7"/>',
  perspective: '<path d="m12 3 9 5v8l-9 5-9-5V8l9-5Z"/><path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5"/>',
  top: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M4 10h10V4M10 10v10M14 15h6"/>',
  reset: '<path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>',
  moon: '<path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8l10-5ZM3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5"/>',
  shield: '<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6l8-3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  data: '<path d="M5 6c0-2 14-2 14 0s-14 2-14 0ZM5 6v12c0 2 14 2 14 0V6M5 12c0 2 14 2 14 0"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m7.5 12 3 3 6-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  warning: '<path d="m12 3 10 18H2L12 3Z"/><path d="M12 9v5M12 17h.01"/>',
  desk: '<path d="M3 10h18v4H3zM5 14v7M19 14v7M8 10V4h8v6M8 7h8"/>',
  light: '<path d="M8 15a6 6 0 1 1 8 0l-1 3H9l-1-3ZM9 21h6M12 3v2"/>',
  extinguisher: '<rect x="7" y="8" width="9" height="13" rx="2"/><path d="M10 8V5h4v3M11 5V3h7M16 8h2c2 0 2 4 2 7M9 12h5"/>',
  smoke: '<path d="M4 7h16l-2 5H6L4 7ZM7 4h10M9 15c-2 2 2 3 0 5M15 15c-2 2 2 3 0 5"/>',
  hydrant: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><circle cx="12" cy="10" r="3"/><path d="M12 13v4M9 17h6M16 6h1"/>',
  alarm: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><rect x="8" y="7" width="8" height="7" rx="1"/><path d="M9 18h6M12 9v3"/>',
  exit: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M6 9h4v6H6M12 12h6m-3-3 3 3-3 3"/>',
  door: '<path d="M4 21h16M6 21V3h12v18M14 12h.01"/>',
  elevator: '<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M12 10v11M4 10h16m-9-3-2-2-2 2m6-2 2 2 2-2"/>',
  cctv: '<path d="m3 5 13 3-2 7-13-3 2-7ZM16 9l5-1-2 7-5-1M8 14v5h8M5 19h6"/>',
  sensor: '<path d="M9 5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0V5ZM12 7v10M18 6h3M18 10h2"/><circle cx="12" cy="18" r="1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/>',
  focus: '<circle cx="12" cy="12" r="5"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
  heatmap: '<path d="M12 3a6 6 0 0 0-3 11.2V17a3 3 0 1 0 6 0v-2.8A6 6 0 0 0 12 3Z"/><path d="M12 11v6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  spark: '<path d="M12 3 14.2 9.8 21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z"/>',
  play: '<path d="M8 5v14l11-7-11-7Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  camera: '<path d="M4 8a2 2 0 0 1 2-2h2.4l1.4-2h4.4l1.4 2H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"/><circle cx="12" cy="13" r="3.5"/>'
};

export function icon(name: IconName): string {
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name]}</svg>`;
}

/** A compact architectural monogram, not a stock dashboard logo. */
export function brandMark(): string {
  return '<svg class="brand-mark" viewBox="0 0 36 36" fill="none" aria-hidden="true" focusable="false"><rect width="36" height="36" rx="9" fill="currentColor"/><path d="M8 26V13l10-5 10 5v13M8 13l10 5 10-5M18 18v10M12 18v8M24 18v8" stroke="var(--surface)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

export type BuildingKind = 'office' | 'datacenter' | 'lab' | 'hall';

const silhouettes: Record<BuildingKind, string> = {
  office: '<path class="thumb-stone" d="m7 12 16-7 11 6v23H7V12Z"/><path class="thumb-glass" d="m12 15 11-5 6 3v16H12V15Z"/><path d="m7 12 16 7 11-8M23 19v15M12 19v9M17 21v7M28 20v8M7 34h27M18 7V4h9v3"/>',
  datacenter: '<path class="thumb-stone" d="m5 15 18-7 12 5v19l-18 5-12-5V15Z"/><path class="thumb-glass" d="m9 19 8 3v10l-8-3V19Z"/><path d="m5 15 12 5 18-7M17 20v17M22 19v12M27 17v12M32 15v12M10 10l8-3 6 2v4l-8 3-6-2v-4ZM13 10l5 2 3-1"/>',
  lab: '<path class="thumb-stone" d="m5 17 11-5 8 4v18L13 38l-8-4V17ZM24 10l8-4 5 3v22l-13 3V10Z"/><path class="thumb-glass" d="m9 20 7-3 4 2v10l-7 3-4-2V20Z"/><path d="m5 17 8 4 11-5M13 21v17M24 10l5 3 8-4M29 13v20M27 17h5M27 22h5M18 13V7l10-4 5 3"/>',
  hall: '<path class="thumb-stone" d="m4 21 19-8 13 6v12l-19 6-13-6V21Z"/><path class="thumb-glass" d="m8 25 9 4 14-5v5l-14 5-9-4v-5Z"/><path d="m3 20 20-9 15 7-21 8-14-6ZM17 26v11M12 26v6M22 26v6M27 24v6M32 22v6M13 15l10-5 8 4"/>'
};

export function buildingThumbnail(kind: BuildingKind): string {
  return `<svg class="building-thumb" viewBox="0 0 42 42" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${silhouettes[kind]}</svg>`;
}
