'use strict';

import { posApi } from '../../shell/posApi.js';
import { toaster } from '../../shell/toast.js';
import { iconMarkup } from '../../shell/icons.js';
import { attachRipple } from '../../shell/ripple.js';

function clampCopies(n) {
  return Math.max(1, Math.min(10, Math.round(Number(n) || 1)));
}

async function sendPrint(orderId, copies, silent) {
  try {
    const result = await posApi.printer.printReceipt(orderId, { copies });
    if (!silent) {
      const copyNote = copies > 1 ? ` × ${copies} copies` : '';
      toaster.success(`Order #${orderId} sent to printer (${result.deviceName}${copyNote}).`);
    }
    return true;
  } catch (err) {
    toaster.error(`Couldn't print order #${orderId}: ${err.message}`, {
      action: {
        label: 'View Receipt',
        onClick: async () => {
          const { showReceiptPreview } = await import('./receiptPreview.js');
          showReceiptPreview(orderId);
        },
      },
    });
    return false;
  }
}

function openPrintingConsole(orderId, { printerName, defaultCopies, html }) {
  return new Promise((resolve) => {
    let copies = clampCopies(defaultCopies);
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
    overlay.innerHTML = `
      <div class="pc-scrim scrim-enter absolute inset-0 bg-black/60 backdrop-blur-md"></div>
      <div class="modal-pop relative flex max-h-[90vh] w-full max-w-md flex-col rounded-2xl border border-border bg-surface shadow-modal">
        <div class="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <h3 class="font-display text-base font-bold text-ink">Printing Console — Order #${orderId}</h3>
            <p class="text-xs text-ink-secondary">Printer: <span class="font-medium text-ink">${printerName}</span></p>
          </div>
          <button type="button" id="pc-close" title="Close"
            class="ripple-host flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-raised hover:text-ink">
            <span class="h-4 w-4">${iconMarkup('close')}</span>
          </button>
        </div>

        <div class="flex min-h-0 flex-1 overflow-auto bg-surface-raised p-4">
          <iframe id="pc-frame" title="Receipt preview" sandbox=""
            class="min-h-[300px] w-full rounded-xl border border-border bg-white shadow-card"></iframe>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
          <div class="flex items-center gap-2">
            <span class="text-sm font-medium text-ink-secondary">Copies:</span>
            <div class="flex items-center rounded-xl border border-border bg-surface-raised p-0.5">
              <button type="button" id="pc-dec" class="flex h-8 w-8 items-center justify-center rounded-lg text-base font-bold text-ink hover:bg-surface">−</button>
              <input type="number" id="pc-copies" min="1" max="10" value="${copies}"
                class="w-11 bg-transparent text-center font-nums text-sm font-bold text-ink focus:outline-none" />
              <button type="button" id="pc-inc" class="flex h-8 w-8 items-center justify-center rounded-lg text-base font-bold text-ink hover:bg-surface">+</button>
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="pc-cancel" class="ripple-host rounded-xl border border-border px-4 py-2 text-sm font-medium text-ink-secondary hover:bg-surface-raised">
              Cancel
            </button>
            <button type="button" id="pc-print" class="ripple-host flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-hover">
              <span class="h-4 w-4">${iconMarkup('print')}</span> Print
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#pc-frame').srcdoc = html;
    const copiesInput = overlay.querySelector('#pc-copies');
    const printBtn = overlay.querySelector('#pc-print');
    const cancelBtn = overlay.querySelector('#pc-cancel');
    const closeBtn = overlay.querySelector('#pc-close');
    attachRipple(printBtn);
    attachRipple(cancelBtn);
    attachRipple(closeBtn);

    const setCopies = (n) => {
      copies = clampCopies(n);
      copiesInput.value = String(copies);
    };
    overlay.querySelector('#pc-dec').addEventListener('click', () => setCopies(copies - 1));
    overlay.querySelector('#pc-inc').addEventListener('click', () => setCopies(copies + 1));
    copiesInput.addEventListener('change', () => setCopies(copiesInput.value));

    const finish = (didPrint) => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(didPrint);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish(false);
    };
    document.addEventListener('keydown', onKey);
    overlay.querySelector('.pc-scrim').addEventListener('click', () => finish(false));
    closeBtn.addEventListener('click', () => finish(false));
    cancelBtn.addEventListener('click', () => finish(false));

    printBtn.addEventListener('click', async () => {
      printBtn.disabled = true;
      const ok = await sendPrint(orderId, clampCopies(copiesInput.value), false);
      finish(ok);
    });
  });
}

/**
 * Single entry point for sending a receipt to the printer, used both
 * right after an order is submitted (New Order) and for the one-click
 * "Reprint" action (Order History).
 *
 * When a printer is configured in Settings and the Printing Console toggle
 * is ON, shows the Printing Console modal with live preview + copy count
 * pre-filled from Settings. Otherwise prints directly (or opens the OS
 * system print dialog when no printer is configured).
 */
export async function printAndNotify(orderId, { silent = false, skipConsole = false, copies = null } = {}) {
  // The Complete Order popup already chose the number of copies: print straight away.
  if (copies != null) return sendPrint(orderId, clampCopies(copies), silent);
  let settings = {};
  try {
    settings = await posApi.settings.getAll();
  } catch {
    // fall back to direct print if settings read fails
  }

  const printerName = (settings.printer_port || '').trim();
  const defaultCopies = clampCopies(settings.default_print_copies);
  const consoleEnabled = settings.print_console_enabled !== '0';

  if (printerName && consoleEnabled && !skipConsole) {
    try {
      const html = await posApi.printer.getReceiptHtml(orderId);
      return await openPrintingConsole(orderId, { printerName, defaultCopies, html });
    } catch {
      // Fall back to direct print if preview HTML fails
    }
  }

  return sendPrint(orderId, defaultCopies, silent);
}
