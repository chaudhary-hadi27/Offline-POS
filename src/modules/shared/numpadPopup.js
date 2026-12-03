'use strict';

import { iconMarkup } from '../../shell/icons.js';
import { attachRippleAll } from '../../shell/ripple.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function money(n) {
  const num = Number(n) || 0;
  const hasFraction = Math.round(num * 100) % 100 !== 0;
  return `Rs. ${num.toLocaleString('en-PK', { minimumFractionDigits: hasFraction ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/**
 * Shared blurred-background Numpad + Arrow Stepper + Keyboard popup.
 * Supports both plain numeric values (qty, price, amount) and discount mode (Rs. / %).
 */
export function openNumpadPopup({
  title = 'Enter Amount',
  subtitle = '',
  value = 0,
  min = 0,
  max = null,
  step = 1,
  allowDecimal = true,
  allowDiscountMode = false,
  discountType = 'flat', // 'flat' | 'percent'
  baseAmount = 0, // used to preview discount deduction
  presets = null, // optional custom preset numbers e.g. [0, 50, 100, 150]
  onApply,
} = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';

  let mode = discountType === 'percent' ? 'percent' : 'flat';
  let strVal = value && Number(value) > 0 ? String(value) : '';

  function currentStep() {
    if (!allowDiscountMode) return step;
    return mode === 'percent' ? 5 : 50;
  }

  function currentMax() {
    if (!allowDiscountMode) return max;
    return mode === 'percent' ? 100 : baseAmount > 0 ? baseAmount : max;
  }

  function clampNum(n) {
    let v = Number.isFinite(n) ? n : 0;
    if (v < min) v = min;
    const m = currentMax();
    if (m !== null && m !== undefined && v > m) v = m;
    return +v.toFixed(2);
  }

  function render() {
    const num = Number(strVal) || 0;
    let previewHtml = '';
    if (allowDiscountMode && baseAmount > 0) {
      const discAmt = mode === 'percent' ? +((baseAmount * Math.min(num, 100)) / 100).toFixed(2) : Math.min(num, baseAmount);
      const net = Math.max(0, +(baseAmount - discAmt).toFixed(2));
      previewHtml = `
        <div class="flex items-center justify-between rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs">
          <span class="text-ink-secondary">Discount: <strong class="font-nums text-emerald-400">-${money(discAmt)}</strong></span>
          <span class="text-ink-secondary">After: <strong class="font-nums text-accent">${money(net)}</strong></span>
        </div>`;
    }

    const activePresets = Array.isArray(presets) && presets.length
      ? presets
      : allowDiscountMode
        ? mode === 'percent'
          ? [5, 10, 15, 20]
          : [50, 100, 200, 500]
        : [];

    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/65 backdrop-blur-md"></div>
      <div class="modal-pop relative z-10 flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-border bg-surface p-5 shadow-modal">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <h3 class="truncate font-display text-base font-bold text-ink">${esc(title)}</h3>
            ${subtitle ? `<p class="truncate text-xs text-ink-secondary">${esc(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink"><span class="block h-5 w-5">${iconMarkup('close')}</span></button>
        </div>

        ${
          allowDiscountMode
            ? `<div class="grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface-raised p-1">
                <button type="button" data-mode="flat" class="rounded-lg py-1.5 text-xs font-bold transition-colors ${mode === 'flat' ? 'bg-accent text-accent-ink shadow-sm' : 'text-ink-secondary hover:text-ink'}">Rs. (Flat)</button>
                <button type="button" data-mode="percent" class="rounded-lg py-1.5 text-xs font-bold transition-colors ${mode === 'percent' ? 'bg-accent text-accent-ink shadow-sm' : 'text-ink-secondary hover:text-ink'}">% (Percent)</button>
              </div>`
            : ''
        }

        <div class="flex items-center gap-2">
          <button type="button" id="np-dec" title="Decrease (-${currentStep()})"
            class="ripple-host flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-lg font-bold text-ink hover:border-accent hover:text-accent">▼</button>
          <div class="relative flex-1">
            <input id="np-input" type="text" inputmode="decimal" value="${esc(strVal)}" placeholder="0"
              class="h-12 w-full rounded-xl border border-border bg-surface-raised px-3 text-center font-nums text-2xl font-extrabold text-ink focus:border-accent focus:outline-none" />
            ${allowDiscountMode ? `<span class="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-ink-muted">${mode === 'percent' ? '%' : 'Rs.'}</span>` : ''}
          </div>
          <button type="button" id="np-inc" title="Increase (+${currentStep()})"
            class="ripple-host flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-lg font-bold text-ink hover:border-accent hover:text-accent">▲</button>
        </div>

        ${previewHtml}

        ${
          activePresets.length
            ? `<div class="grid grid-cols-4 gap-1.5">
                ${activePresets.map((p) => `<button type="button" data-preset="${p}" class="ripple-host rounded-lg border border-border bg-surface-raised py-1.5 font-nums text-xs font-bold text-ink-secondary hover:border-accent hover:text-accent">${allowDiscountMode && mode === 'percent' ? `${p}%` : Number(p) === 0 ? 'Free' : `Rs.${p}`}</button>`).join('')}
              </div>`
            : ''
        }

        <div class="grid grid-cols-3 gap-2">
          ${['1', '2', '3', '4', '5', '6', '7', '8', '9', allowDecimal ? '.' : 'C', '0', '⌫']
            .map(
              (k) => `<button type="button" data-key="${k}"
                class="ripple-host flex h-11 items-center justify-center rounded-xl border border-border bg-surface-raised font-nums text-base font-bold text-ink transition-colors hover:border-accent/60 hover:bg-surface-elevated">${k}</button>`
            )
            .join('')}
        </div>

        <div class="grid grid-cols-3 gap-2 pt-1">
          <button type="button" id="np-clear" class="rounded-xl border border-border py-2.5 text-xs font-bold text-ink-secondary hover:border-red-400 hover:text-red-400">Clear</button>
          <button type="button" class="close-btn rounded-xl border border-border py-2.5 text-xs font-bold text-ink-secondary hover:text-ink">Cancel</button>
          <button type="button" id="np-apply" class="ripple-host rounded-xl bg-accent py-2.5 text-sm font-bold text-accent-ink hover:bg-accent-hover">Apply</button>
        </div>
      </div>
    `;

    attachRippleAll(overlay, '.ripple-host');
    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    };
    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));

    const inp = overlay.querySelector('#np-input');
    setTimeout(() => {
      inp.focus();
      inp.select();
    }, 10);

    inp.addEventListener('input', () => {
      const cleaned = inp.value.replace(allowDecimal ? /[^0-9.]/g : /[^0-9]/g, '');
      strVal = cleaned;
      if (inp.value !== cleaned) inp.value = cleaned;
    });

    overlay.querySelectorAll('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        mode = b.dataset.mode;
        render();
      })
    );

    overlay.querySelectorAll('[data-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        strVal = String(clampNum(Number(b.dataset.preset)));
        render();
      })
    );

    overlay.querySelector('#np-inc').addEventListener('click', () => {
      strVal = String(clampNum((Number(strVal) || 0) + currentStep()));
      render();
    });

    overlay.querySelector('#np-dec').addEventListener('click', () => {
      strVal = String(clampNum((Number(strVal) || 0) - currentStep()));
      render();
    });

    overlay.querySelectorAll('[data-key]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.key;
        if (k === 'C') strVal = '';
        else if (k === '⌫') strVal = strVal.slice(0, -1);
        else if (k === '.') {
          if (!strVal.includes('.')) strVal = (strVal || '0') + '.';
        } else {
          strVal = strVal === '0' ? k : strVal + k;
        }
        render();
      })
    );

    overlay.querySelector('#np-clear').addEventListener('click', () => {
      close();
      if (onApply) onApply({ value: 0, type: mode });
    });

    const commit = () => {
      const finalVal = clampNum(Number(strVal) || 0);
      close();
      if (onApply) onApply({ value: finalVal, type: mode });
    };
    overlay.querySelector('#np-apply').addEventListener('click', commit);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      overlay.querySelector('#np-apply')?.click();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      overlay.querySelector('#np-inc')?.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      overlay.querySelector('#np-dec')?.click();
    }
  }
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  render();
}
