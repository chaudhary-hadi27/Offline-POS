'use strict';

/**
 * Shared Pakistani Bank, Digital Wallet & Cash SVG brand icons.
 * Matches account name/type to a crisp inline SVG badge so the Sales Cart
 * and Accounts pages look authentic without external network assets.
 */
export function getPaymentAccountIconSvg(account, sizeClass = 'h-5 w-5') {
  const name = String(account?.name || '').toLowerCase();
  const type = String(account?.type || 'cash').toLowerCase();

  // Digital Wallets
  if (name.includes('easypaisa') || name.includes('easy paisa')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#00A859"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="9.5" font-weight="800" fill="#FFFFFF">EP</text>
    </svg>`;
  }
  if (name.includes('jazzcash') || name.includes('jazz cash')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#D71920"/>
      <circle cx="18.5" cy="5.5" r="2.5" fill="#FDB913"/>
      <text x="11.5" y="16" text-anchor="middle" font-family="sans-serif" font-size="9.5" font-weight="800" fill="#FFFFFF">JC</text>
    </svg>`;
  }
  if (name.includes('sadapay') || name.includes('sada pay')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#18B89A"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="9.5" font-weight="800" fill="#FFFFFF">SP</text>
    </svg>`;
  }
  if (name.includes('nayapay') || name.includes('naya pay')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#FF6B2B"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="9.5" font-weight="800" fill="#FFFFFF">NP</text>
    </svg>`;
  }

  // Pakistani Banks
  if (name.includes('meezan')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#0B6B3A"/>
      <path d="M7 16V10l5-3.5L17 10v6" fill="none" stroke="#F5C542" stroke-width="1.8" stroke-linejoin="round"/>
      <text x="12" y="16" text-anchor="middle" font-family="sans-serif" font-size="7.5" font-weight="800" fill="#FFFFFF">MZ</text>
    </svg>`;
  }
  if (name.includes('hbl') || name.includes('habib')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#007A53"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="8.5" font-weight="800" fill="#FFFFFF">HBL</text>
    </svg>`;
  }
  if (name.includes('ubl') || name.includes('united')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#00529B"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="8.5" font-weight="800" fill="#FFFFFF">UBL</text>
    </svg>`;
  }
  if (name.includes('mcb')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#1D4ED8"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="800" fill="#FFFFFF">MCB</text>
    </svg>`;
  }
  if (name.includes('alfalah') || name.includes('falah')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#C8102E"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="800" fill="#FFFFFF">BAF</text>
    </svg>`;
  }
  if (name.includes('allied') || name.includes('abl')) {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#003876"/>
      <text x="12" y="15.5" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="800" fill="#F5C542">ABL</text>
    </svg>`;
  }

  // Generic by type
  if (type === 'bank') {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 10h18M5 10v8M9 10v8M15 10v8M19 10v8M2 18h20M12 3l9 7H3l9-7z"/>
    </svg>`;
  }
  if (type === 'wallet') {
    return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10 18h4"/>
    </svg>`;
  }
  // Cash
  return `<svg viewBox="0 0 24 24" class="${sizeClass} flex-shrink-0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>
  </svg>`;
}
