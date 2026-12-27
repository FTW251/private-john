/** Rainbow arc app mark (warm white tile + stacked arcs, opening upward). */
export function renderRainbowAppLogoSvg(className: string, ariaLabel = "Rainbow"): string {
  return `<svg class="${className}" viewBox="0 0 64 64" role="img" aria-label="${ariaLabel}"><rect x="2" y="2" width="60" height="60" rx="14" fill="#FFFDF7"/><rect x="2" y="2" width="60" height="60" rx="14" fill="none" stroke="#E6D7BF" stroke-width="1.5"/><g fill="none" stroke-linecap="round"><path d="M 11 43 A 21 21 0 0 1 53 43" stroke="#F2A97E" stroke-width="3.5"/><path d="M 15 43 A 17 17 0 0 1 49 43" stroke="#E8BE7A" stroke-width="3.5"/><path d="M 19 43 A 13 13 0 0 1 45 43" stroke="#6B8E70" stroke-width="3.5"/><path d="M 23 43 A 9 9 0 0 1 41 43" stroke="#6E9BF5" stroke-width="3.5"/><path d="M 27 43 A 5 5 0 0 1 37 43" stroke="#A78BDB" stroke-width="3.5"/></g></svg>`;
}

export function renderRainbowAppLogoSvgLarge(className: string, ariaLabel = "Rainbow"): string {
  return `<svg class="${className}" viewBox="0 0 512 512" role="img" aria-label="${ariaLabel}"><rect x="20" y="20" width="472" height="472" rx="112" fill="#FFFDF7"/><rect x="20" y="20" width="472" height="472" rx="112" fill="none" stroke="#E6D7BF" stroke-width="12"/><g fill="none" stroke-linecap="round"><path d="M 88 344 A 168 168 0 0 1 424 344" stroke="#F2A97E" stroke-width="28"/><path d="M 120 344 A 136 136 0 0 1 392 344" stroke="#E8BE7A" stroke-width="28"/><path d="M 152 344 A 104 104 0 0 1 360 344" stroke="#6B8E70" stroke-width="28"/><path d="M 184 344 A 72 72 0 0 1 328 344" stroke="#6E9BF5" stroke-width="28"/><path d="M 216 344 A 40 40 0 0 1 296 344" stroke="#A78BDB" stroke-width="28"/></g></svg>`;
}

/** Warm four-color Rainbow Arc brand mark (SPEC §18.2). */
export function renderRainbowArcMarkSvg(className = "sd-empty-rainbow-arc"): string {
  return `<svg class="${className}" viewBox="0 0 120 56" role="img" aria-hidden="true"><g fill="none" stroke-linecap="round"><path d="M 6 46 A 54 34 0 0 1 114 46" stroke="#C86D51" stroke-width="6.5"/><path d="M 14 46 A 46 28 0 0 1 106 46" stroke="#E8BE7A" stroke-width="6.5"/><path d="M 22 46 A 38 22 0 0 1 98 46" stroke="#6B8E70" stroke-width="6.5"/><path d="M 30 46 A 30 16 0 0 1 90 46" stroke="#7B9DB5" stroke-width="6.5"/></g></svg>`;
}

/** Animated warm Rainbow Arc for account loading (SPEC §19.3). */
export function renderRainbowArcLoadingSvg(className = "sd-load-rainbow-arc"): string {
  return `<svg class="${className}" viewBox="0 0 120 56" role="img" aria-label="Loading"><g fill="none" stroke-linecap="round"><path class="sd-arc-stroke sd-arc-stroke--1" pathLength="100" d="M 6 46 A 54 34 0 0 1 114 46" stroke="#C86D51" stroke-width="6.5"/><path class="sd-arc-stroke sd-arc-stroke--2" pathLength="100" d="M 14 46 A 46 28 0 0 1 106 46" stroke="#E8BE7A" stroke-width="6.5"/><path class="sd-arc-stroke sd-arc-stroke--3" pathLength="100" d="M 22 46 A 38 22 0 0 1 98 46" stroke="#6B8E70" stroke-width="6.5"/><path class="sd-arc-stroke sd-arc-stroke--4" pathLength="100" d="M 30 46 A 30 16 0 0 1 90 46" stroke="#7B9DB5" stroke-width="6.5"/></g></svg>`;
}