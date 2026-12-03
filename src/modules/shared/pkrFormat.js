'use strict';

/**
 * Shared Pakistani Rupee & Number Scale formatter.
 * Formats numbers with commas and appends readable Pakistani scale words
 * (Hazar, Lakh, Crore) so non-technical owners immediately grasp large figures.
 */
export function pkrScaleWords(n) {
  const num = Math.abs(Number(n) || 0);
  if (num >= 10000000) {
    return `${+(num / 10000000).toFixed(2)} Crore`;
  }
  if (num >= 100000) {
    return `${+(num / 100000).toFixed(2)} Lakh`;
  }
  if (num >= 1000) {
    return `${+(num / 1000).toFixed(1)} Hazar`;
  }
  return '';
}

export function formatNumberWithCommas(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return num.toLocaleString('en-PK', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
}

export function formatPkr(n, { showWords = false } = {}) {
  const num = Number(n) || 0;
  const base = `Rs. ${formatNumberWithCommas(num)}`;
  if (!showWords) return base;
  const words = pkrScaleWords(num);
  return words ? `${base} (${words})` : base;
}

export function pkrWordsHint(n) {
  return pkrScaleWords(n);
}
