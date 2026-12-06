'use strict';

/**
 * Every icon is a raw <svg> string: 24x24 viewBox, single continuous
 * stroke style (stroke-width 1.75, round joins/caps, no fill) to
 * match the brief's "sleek, geometric, uniform single-line icons"
 * requirement. currentColor lets each usage site control color via
 * a text-* Tailwind class rather than baking color into the icon.
 */

const base = (inner) => `
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"
       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    ${inner}
  </svg>
`;

export const icons = {
  receipt: base(`
    <path d="M6 3h12v17l-2.5-1.5L13 20l-2.5-1.5L8 20l-2-1.5V3z" />
    <path d="M9 8h6M9 11.5h6M9 15h4" />
  `),
  utensils: base(`
    <path d="M7 3v6a2 2 0 0 0 2 2v10" />
    <path d="M7 3v6M11 3v6" />
    <path d="M17 3c-1.5 1.5-2 3.5-2 6s1 4 2 4v8" />
  `),
  history: base(`
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v4h4" />
    <path d="M12 8v4l3 2" />
  `),
  users: base(`
    <circle cx="9" cy="8" r="3.25" />
    <path d="M3.5 20c0-3.2 2.5-5.5 5.5-5.5s5.5 2.3 5.5 5.5" />
    <path d="M16 8.5a2.75 2.75 0 1 0 0-5" />
    <path d="M15.5 14.6c2.4.4 4 2.4 4 5.4" />
  `),
  chart: base(`
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  `),
  settings: base(`
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
  `),
  lock: base(`
    <rect x="5.5" y="10.5" width="13" height="9" rx="1.75" />
    <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />
  `),
  // Solid variant for tiny badge contexts (<= ~14px) where a thin
  // stroke anti-aliases into an illegible smudge. Filled shapes hold
  // up far better at micro sizes.
  lockSolid: `
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a5 5 0 0 0-5 5v3.2A3.75 3.75 0 0 0 4.5 13.75v5A3.75 3.75 0 0 0 8.25 22.5h7.5a3.75 3.75 0 0 0 3.75-3.75v-5a3.75 3.75 0 0 0-2.5-3.55V7a5 5 0 0 0-5-5zm-2.75 8V7a2.75 2.75 0 1 1 5.5 0v3z"/>
    </svg>
  `,
  search: base(`
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.3-4.3" />
  `),
  command: base(`
    <path d="M8 5.5A2.5 2.5 0 1 1 10.5 8H8V5.5zM8 8v8M8 16a2.5 2.5 0 1 1-2.5 2.5V16H8zM16 8h2.5A2.5 2.5 0 1 0 16 5.5V8zM16 8v8M16 16h2.5A2.5 2.5 0 1 1 16 18.5V16z" />
  `),
  close: base(`<path d="M6 6l12 12M18 6L6 18" />`),
  keyboard: base(`
    <rect x="2.5" y="6" width="19" height="12" rx="2" />
    <path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 14h12" />
  `),
  print: base(`
    <path d="M7 8V3h10v5" />
    <rect x="4.5" y="8" width="15" height="8" rx="1.5" />
    <path d="M7 14.5h10V21H7z" />
  `),
  bell: base(`<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />`),
  chevronRight: base(`<path d="M9 5l7 7-7 7" />`),
  chevronLeft: base(`<path d="M15 5l-7 7 7 7" />`),
  sparkles: base(`<path d="M12 3l1.9 4.7L18.5 9.5l-4.6 1.8L12 16l-1.9-4.7L5.5 9.5l4.6-1.8L12 3z" /><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />`),
  clock: base(`<circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" />`),
  home: base(`<path d="M4 11.5 12 4l8 7.5" /><path d="M6 10v9.5h12V10" />`),
  edit: base(`
    <path d="M4 20l0.7-3.6L15.5 5.6a1.75 1.75 0 0 1 2.5 0l1.4 1.4a1.75 1.75 0 0 1 0 2.5L8.6 20.3z" />
    <path d="M14 7.5l2.5 2.5" />
  `),
  filter: base(`<path d="M4 5h16M7 12h10M10.5 19h3" />`),
  phone: base(`
    <path d="M6 4.5c.6-.7 1.4-1 2.2-.8l2 .5c.7.2 1.2.8 1.3 1.5l.3 2c.1.6-.1 1.2-.6 1.7l-1.4 1.4a13.5 13.5 0 0 0 5.4 5.4l1.4-1.4c.5-.5 1.1-.7 1.7-.6l2 .3c.7.1 1.3.6 1.5 1.3l.5 2c.2.8-.1 1.6-.8 2.2-.7.6-1.6.9-2.5.8C11.5 20 4 12.5 3.5 5.3c-.1-.9.2-1.8.8-2.5z" />
  `),
  mapPin: base(`
    <path d="M12 21.5c4-4.2 7-8 7-11.5a7 7 0 1 0-14 0c0 3.5 3 7.3 7 11.5z" />
    <circle cx="12" cy="10" r="2.5" />
  `),
  star: base(`<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z" />`),
  send: base(`<path d="M4 12L20 4l-6.5 16-2.5-7-7-2.5z" /><path d="M13.5 13.5L20 4" />`),
  whatsapp: base(`
    <path d="M6.5 17.5L4 20l2.6-2.4A8.5 8.5 0 1 0 4 12a8.4 8.4 0 0 0 1.1 4.2z" />
    <path d="M9 9.3c.1-.6.6-.6 1-.6s.6.1.8.5.5 1.1.5 1.4-.1.5-.3.7-.4.4-.2.8c.2.4.9 1.3 1.9 1.8.8.4 1 .3 1.2.1s.6-.6.8-.5.9.5 1.1.7.2.9-.1 1.2-1 .9-1.9.8c-1.1-.1-3.5-1.3-4.4-3.1-.4-.7-.5-1.5-.4-2 .1-.3.6-.9.9-1.8z" />
  `),
  image: base(`
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <circle cx="9" cy="10" r="1.75" />
    <path d="M4 17l5-5 4 4 3-3 4 4" />
  `),
  check: base(`<path d="M5 12.5l4.5 4.5L19 7" />`),
  alertTriangle: base(`
    <path d="M12 4l9.5 16.5H2.5z" />
    <path d="M12 10v4.5M12 17.5h.01" />
  `),
  plus: base(`<path d="M12 5v14M5 12h14" />`),
  chevronDown: base(`<path d="M6 9l6 6 6-6" />`),
  moreVertical: base(`
    <circle cx="12" cy="5" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12" cy="19" r="1.1" fill="currentColor" stroke="none" />
  `),
  database: base(`
    <ellipse cx="12" cy="6" rx="7.5" ry="2.8" />
    <path d="M4.5 6v6c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8V6" />
    <path d="M4.5 12v6c0 1.55 3.36 2.8 7.5 2.8s7.5-1.25 7.5-2.8v-6" />
  `),
  trash: base(`
    <path d="M4 7h16" />
    <path d="M9 7V4.5h6V7" />
    <path d="M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7" />
    <path d="M10 11v6M14 11v6" />
  `),
  calculator: base(`
    <rect x="4" y="2.5" width="16" height="19" rx="2.5" />
    <rect x="7.5" y="6" width="9" height="3.5" rx="0.8" />
    <path d="M8 13h.01M12 13h.01M16 13h.01M8 16.5h.01M12 16.5h.01M16 16.5h.01" />
  `),
  wallet: base(`
    <rect x="3" y="6" width="18" height="13" rx="2.5" />
    <path d="M16 12.5h5v2.5h-5a1.25 1.25 0 0 1 0-2.5z" />
    <path d="M5.5 6V4.5A1.5 1.5 0 0 1 7 3h10.5a1.5 1.5 0 0 1 1.5 1.5V6" />
  `),
  package: base(`
    <path d="M12 3L4 7.5v9L12 21l8-4.5v-9L12 3z" />
    <path d="M4 7.5L12 12l8-4.5M12 12v9" />
  `),
  creditCard: base(`
    <rect x="3" y="5.5" width="18" height="13" rx="2" />
    <path d="M3 10h18M7 15h4" />
  `),
  banknote: base(`<rect x="2.5" y="6" width="19" height="12" rx="2.2" /><circle cx="12" cy="12" r="2.8" /><path d="M6 9.6v.01M18 14.4v.01" />`),
  bank: base(`<path d="M3 9.5L12 4l9 5.5" /><path d="M3.5 9.5h17" /><path d="M5.5 10.5v6.5M9.8 10.5v6.5M14.2 10.5v6.5M18.5 10.5v6.5" /><path d="M3.5 20h17M4.5 17.5h15" />`),
  viewGrid: base(`<rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />`),
  viewList: base(`<path d="M9 6.5h11M9 12h11M9 17.5h11" /><circle cx="4.8" cy="6.5" r="1" /><circle cx="4.8" cy="12" r="1" /><circle cx="4.8" cy="17.5" r="1" />`),
  download: base(`
    <path d="M12 4v11m0 0l-4-4m4 4l4-4" />
    <path d="M4 18v1a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-1" />
  `),
  cart: base(`
    <circle cx="9" cy="20" r="1.4" />
    <circle cx="17.5" cy="20" r="1.4" />
    <path d="M2.5 3.5h2.8l2.2 11.2a1.5 1.5 0 0 0 1.5 1.2h8.8a1.5 1.5 0 0 0 1.45-1.15L21 7H6.2" />
  `),
  shield: base(`
    <path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6L12 3z" />
    <path d="M9.5 12l1.8 1.8 3.5-3.8" />
  `),
  mic: base(`
    <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" />
    <line x1="8" y1="23" x2="16" y2="23" />
  `),
  speaker: base(`
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  `),
};

export function iconMarkup(name) {
  return icons[name] || icons.home;
}

const DOCK_TILE_PALETTE = {
  home: ['#FB923C', '#EA580C'],
  shield: ['#E95420', '#9A3412'],
  receipt: ['#3B82F6', '#1D4ED8'],
  utensils: ['#F97316', '#C2410C'],
  history: ['#6366F1', '#4338CA'],
  users: ['#14B8A6', '#0F766E'],
  chart: ['#22C55E', '#15803D'],
  wallet: ['#8B5CF6', '#6D28D9'],
  package: ['#F59E0B', '#B45309'],
  creditCard: ['#F43F5E', '#BE123C'],
  settings: ['#64748B', '#334155'],
};

/**
 * Real multi-colour app-style SVG icons for the left dock.
 * WhatsApp renders its signature green-and-white speech-bubble phone mark;
 * all other modules render a vibrant gradient tile with crisp white vector glyphs.
 */
export function coloredDockIconMarkup(name, sizePx = 38) {
  const s = Number(sizePx) || 38;
  if (name === 'whatsapp') {
    return `
      <svg width="${s}" height="${s}" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="36" height="36" rx="10" fill="#25D366" />
        <path d="M20 8.5C13.65 8.5 8.5 13.5 8.5 19.65c0 2.08.58 4.1 1.68 5.84L8.8 31.5l6.22-1.6a11.7 11.7 0 0 0 4.98 1.1c6.35 0 11.5-5 11.5-11.35C31.5 13.5 26.35 8.5 20 8.5Z" fill="#FFFFFF" />
        <path d="M20 10.6c5.16 0 9.35 4.05 9.35 9.05S25.16 28.7 20 28.7c-1.56 0-3.1-.38-4.46-1.1l-.32-.17-3.32.85.88-3.18-.2-.33a8.85 8.85 0 0 1-1.43-4.82c0-5 4.2-9.05 9.35-9.05Z" fill="#25D366" />
        <path d="M16.95 14.55c-.23-.5-.47-.51-.69-.52h-.59c-.2 0-.53.08-.81.38-.28.3-1.07 1.03-1.07 2.52s1.1 2.92 1.25 3.12c.15.2 2.12 3.35 5.23 4.56 2.59 1.01 3.12.81 3.68.76.56-.05 1.81-.73 2.06-1.44.26-.7.26-1.31.18-1.44-.08-.13-.28-.2-.59-.35-.3-.15-1.81-.88-2.09-.98-.28-.1-.48-.15-.69.15-.2.3-.79.98-.97 1.18-.18.2-.36.23-.66.08-.3-.15-1.29-.47-2.46-1.5-.91-.8-1.52-1.78-1.7-2.08-.18-.3-.02-.46.13-.61.14-.14.3-.35.46-.53.15-.18.2-.3.3-.5.1-.2.05-.38-.03-.53-.07-.15-.67-1.64-.94-2.16Z" fill="#FFFFFF" />
      </svg>
    `;
  }

  const [c1, c2] = DOCK_TILE_PALETTE[name] || DOCK_TILE_PALETTE.home;
  const gradId = `dock-grad-${name}-${Math.round(s)}`;
  const inner = icons[name] || icons.home;
  // Extract the inner SVG children from icons[name] and render crisp white on the colored tile
  const innerPaths = inner
    .replace(/<svg[^>]*>/i, '')
    .replace(/<\/svg>/i, '')
    .trim();

  return `
    <svg width="${s}" height="${s}" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="${c1}" />
          <stop offset="100%" stop-color="${c2}" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="36" height="36" rx="10" fill="url(#${gradId})" />
      <g transform="translate(8 8)" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" color="#FFFFFF">
        ${innerPaths}
      </g>
    </svg>
  `;
}
