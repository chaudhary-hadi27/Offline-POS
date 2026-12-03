'use strict';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const DECOR_CYCLE = ['waves', 'orb', 'dashes', 'arcs', 'gear-rings', 'bars', 'grid', 'hex', 'pulse'];
const MINIMAL_CYCLE = ['corner-dots', 'corner-ring', 'corner-dashes', 'corner-bars', 'corner-glow'];

/**
 * Shared decorative SVG / glow artwork for Bento cards across the POS.
 * Adapts automatically to the active Yellow/Orange accent color.
 */
export function cardDecorSvg(variant = 'waves') {
  if (variant === 'hero-rings' || variant === 'new-order') {
    return `
      <span aria-hidden="true" class="pointer-events-none absolute -right-5 -top-5 h-20 w-20 rounded-full bg-white/15"></span>
      <span aria-hidden="true" class="pointer-events-none absolute bottom-3 right-3 h-2 w-2 rounded-full bg-accent-ink/20"></span>`;
  }
  if (variant === 'waves' || variant === 'menu-setup') {
    return `
      <svg viewBox="0 0 180 120" class="pointer-events-none absolute bottom-0 right-0 h-24 w-40 text-accent/25" fill="none" aria-hidden="true">
        <path d="M50 115 C95 95, 115 45, 175 20" stroke="currentColor" stroke-width="1.3"/>
        <path d="M65 118 C105 98, 125 52, 178 32" stroke="currentColor" stroke-width="1.3"/>
        <path d="M80 120 C115 102, 135 60, 180 44" stroke="currentColor" stroke-width="1.3"/>
        <path d="M95 122 C125 106, 145 68, 182 56" stroke="currentColor" stroke-width="1.3"/>
      </svg>`;
  }
  if (variant === 'orb' || variant === 'order-history') {
    return `
      <span aria-hidden="true" class="pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-emerald-400/15 blur-xl"></span>
      <span aria-hidden="true" class="pointer-events-none absolute bottom-2 right-5 h-14 w-14 rounded-full bg-accent/15 blur-lg"></span>`;
  }
  if (variant === 'dashes' || variant === 'admin-hub') {
    return `
      <svg viewBox="0 0 180 120" class="pointer-events-none absolute right-0 top-0 h-28 w-40 text-accent/40" fill="currentColor" aria-hidden="true">
        <rect x="86" y="14" width="12" height="5" rx="2.5" transform="rotate(28 86 14)"/>
        <rect x="106" y="26" width="12" height="5" rx="2.5" transform="rotate(28 106 26)"/>
        <rect x="126" y="38" width="12" height="5" rx="2.5" transform="rotate(28 126 38)"/>
        <rect x="146" y="50" width="12" height="5" rx="2.5" transform="rotate(28 146 50)"/>
        <rect x="98" y="36" width="10" height="4" rx="2" fill-opacity="0.5" transform="rotate(28 98 36)"/>
        <rect x="118" y="48" width="10" height="4" rx="2" fill-opacity="0.5" transform="rotate(28 118 48)"/>
        <rect x="138" y="60" width="10" height="4" rx="2" fill-opacity="0.5" transform="rotate(28 138 60)"/>
      </svg>`;
  }
  if (variant === 'arcs' || variant === 'whatsapp-deals') {
    return `
      <svg viewBox="0 0 160 120" class="pointer-events-none absolute -bottom-4 -right-4 h-24 w-32 text-emerald-400/20" fill="none" aria-hidden="true">
        <circle cx="130" cy="95" r="24" stroke="currentColor" stroke-width="1.5"/>
        <circle cx="130" cy="95" r="42" stroke="currentColor" stroke-width="1.5"/>
        <circle cx="130" cy="95" r="60" stroke="currentColor" stroke-width="1.2"/>
      </svg>`;
  }
  if (variant === 'gear-rings' || variant === 'settings') {
    return `
      <svg viewBox="0 0 160 120" class="pointer-events-none absolute -bottom-4 -right-4 h-24 w-32 text-accent/20" fill="none" aria-hidden="true">
        <circle cx="128" cy="88" r="34" stroke="currentColor" stroke-width="1.5" stroke-dasharray="6 5"/>
        <circle cx="128" cy="88" r="18" stroke="currentColor" stroke-width="1.5"/>
      </svg>`;
  }
  if (variant === 'bars') {
    return `
      <svg viewBox="0 0 120 80" class="pointer-events-none absolute bottom-0 right-2 h-16 w-24 text-accent/20" fill="currentColor" aria-hidden="true">
        <rect x="18" y="48" width="10" height="32" rx="3"/>
        <rect x="36" y="34" width="10" height="46" rx="3"/>
        <rect x="54" y="42" width="10" height="38" rx="3"/>
        <rect x="72" y="20" width="10" height="60" rx="3"/>
        <rect x="90" y="10" width="10" height="70" rx="3"/>
      </svg>`;
  }
  if (variant === 'grid') {
    return `
      <svg viewBox="0 0 100 80" class="pointer-events-none absolute right-2 top-2 h-16 w-20 text-accent/25" fill="currentColor" aria-hidden="true">
        <circle cx="20" cy="15" r="2"/><circle cx="38" cy="15" r="2"/><circle cx="56" cy="15" r="2"/><circle cx="74" cy="15" r="2"/>
        <circle cx="38" cy="32" r="2"/><circle cx="56" cy="32" r="2"/><circle cx="74" cy="32" r="2"/>
        <circle cx="56" cy="49" r="2"/><circle cx="74" cy="49" r="2"/>
        <circle cx="74" cy="66" r="2"/>
      </svg>`;
  }
  if (variant === 'hex') {
    return `
      <svg viewBox="0 0 140 100" class="pointer-events-none absolute -bottom-3 -right-3 h-24 w-32 text-accent/20" fill="none" aria-hidden="true">
        <polygon points="95,20 115,32 115,56 95,68 75,56 75,32" stroke="currentColor" stroke-width="1.4"/>
        <polygon points="120,48 140,60 140,84 120,96 100,84 100,60" stroke="currentColor" stroke-width="1.4"/>
      </svg>`;
  }
  if (variant === 'corner-dots') {
    return `
      <svg viewBox="0 0 60 50" class="pointer-events-none absolute right-2 top-2 h-10 w-12 text-accent/35" fill="currentColor" aria-hidden="true">
        <circle cx="24" cy="10" r="1.7"/><circle cx="36" cy="10" r="1.7"/><circle cx="48" cy="10" r="1.7"/>
        <circle cx="36" cy="22" r="1.7"/><circle cx="48" cy="22" r="1.7"/>
        <circle cx="48" cy="34" r="1.7"/>
      </svg>`;
  }
  if (variant === 'corner-ring') {
    return `
      <svg viewBox="0 0 60 50" class="pointer-events-none absolute right-1.5 top-1.5 h-10 w-12 text-accent/25" fill="none" aria-hidden="true">
        <circle cx="42" cy="16" r="12" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 3"/>
        <circle cx="42" cy="16" r="5" fill="currentColor" fill-opacity="0.2"/>
      </svg>`;
  }
  if (variant === 'corner-dashes') {
    return `
      <svg viewBox="0 0 60 50" class="pointer-events-none absolute right-2 top-2 h-9 w-12 text-accent/35" fill="currentColor" aria-hidden="true">
        <rect x="26" y="6" width="9" height="3" rx="1.5" transform="rotate(25 26 6)"/>
        <rect x="38" y="13" width="9" height="3" rx="1.5" transform="rotate(25 38 13)"/>
        <rect x="32" y="20" width="8" height="2.5" rx="1.25" fill-opacity="0.55" transform="rotate(25 32 20)"/>
      </svg>`;
  }
  if (variant === 'corner-bars') {
    return `
      <svg viewBox="0 0 60 50" class="pointer-events-none absolute right-2 top-2 h-9 w-11 text-accent/30" fill="currentColor" aria-hidden="true">
        <rect x="22" y="22" width="5" height="14" rx="2"/>
        <rect x="31" y="15" width="5" height="21" rx="2"/>
        <rect x="40" y="9" width="5" height="27" rx="2"/>
      </svg>`;
  }
  if (variant === 'corner-glow') {
    return `<span aria-hidden="true" class="pointer-events-none absolute -right-4 -top-4 h-14 w-14 rounded-full bg-accent/20 blur-md"></span>`;
  }
  // pulse
  return `
    <svg viewBox="0 0 160 80" class="pointer-events-none absolute bottom-1 right-0 h-16 w-36 text-accent/25" fill="none" aria-hidden="true">
      <path d="M10 55 L50 55 L65 25 L82 65 L98 38 L112 50 L150 50" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
}

export function getDecorVariant(index = 0) {
  return DECOR_CYCLE[index % DECOR_CYCLE.length];
}

export function getMinimalDecorVariant(index = 0) {
  return MINIMAL_CYCLE[index % MINIMAL_CYCLE.length];
}

/**
 * Shared Bento Stat / Metric Card used across Admin Hub, Accounts, Expenses, Inventory, and Reports.
 */
export function renderBentoStatCard({
  label,
  value,
  sub = '',
  variant = 'waves',
  hero = false,
  valueClass = '',
  tag = 'div',
  attrs = '',
} = {}) {
  const safeValClass = valueClass || (hero ? 'text-accent-ink' : 'text-ink');
  const bgClass = hero
    ? 'border-accent-hover/40 bg-accent text-accent-ink hover:bg-accent-hover'
    : 'border-border bg-surface hover:border-accent/55 hover:bg-surface-elevated';
  const labelClass = hero ? 'text-accent-ink/80' : 'text-ink-muted';
  const subClass = hero ? 'text-accent-ink/75' : 'text-ink-secondary';
  const decor = `<div class="pointer-events-none opacity-45">${hero ? cardDecorSvg('hero-rings') : cardDecorSvg(variant)}</div>`;

  return `
    <${tag} ${attrs} class="relative flex min-h-[104px] flex-col justify-between overflow-hidden rounded-2xl border ${bgClass} p-4 text-left shadow-card transition-all duration-150">
      ${decor}
      <p class="relative z-10 text-[11px] font-bold uppercase tracking-wide ${labelClass}">${esc(label)}</p>
      <p class="relative z-10 mt-1.5 font-nums text-xl font-extrabold ${safeValClass}">${esc(value)}</p>
      ${sub ? `<p class="relative z-10 mt-0.5 truncate text-[11px] ${subClass}">${esc(sub)}</p>` : ''}
    </${tag}>`;
}
