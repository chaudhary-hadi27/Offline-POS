'use strict';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

let activePortal = null;
let portalCleanup = null;

function closeActivePortal() {
  if (activePortal) {
    activePortal.remove();
    activePortal = null;
  }
  if (portalCleanup) {
    portalCleanup();
    portalCleanup = null;
  }
}

/**
 * Shared 3-dots (⋮) dropdown menu for table rows and cards.
 * Uses a viewport-aware position:fixed portal so it never expands table rows
 * and never clips inside overflow-x-auto containers.
 * Each item: { label, attrs, danger? }
 */
export function renderRowMenuHtml({ items = [] } = {}) {
  const btns = items
    .map(
      (it) =>
        `<button type="button" ${it.attrs || ''} data-rm-label="${esc(it.label)}" data-rm-danger="${it.danger ? '1' : '0'}" class="row-menu-item block w-full rounded-lg px-3 py-1.5 text-left text-xs font-medium ${
          it.danger
            ? 'text-red-400 hover:bg-red-500/15'
            : 'text-ink-secondary hover:bg-surface-raised hover:text-ink'
        }">${esc(it.label)}</button>`
    )
    .join('');

  return `
    <span class="row-menu relative inline-block text-left" onclick="event.stopPropagation()">
      <button type="button" class="row-menu-trigger inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border text-sm font-bold text-ink-secondary hover:border-accent hover:text-accent" title="More actions" aria-haspopup="menu">⋮</button>
      <div class="row-menu-source hidden">${btns}</div>
    </span>`;
}

/**
 * Wires all .row-menu triggers inside root to open a single position:fixed
 * floating menu on document.body, delegating clicks back to the hidden source
 * buttons so all caller data-* listeners work seamlessly.
 */
export function wireRowMenus(root) {
  if (!root) return;
  closeActivePortal();

  root.querySelectorAll('.row-menu').forEach((wrap) => {
    const trigger = wrap.querySelector('.row-menu-trigger');
    const sourceBox = wrap.querySelector('.row-menu-source');
    if (!trigger || !sourceBox) return;

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasSame = activePortal && activePortal._sourceTrigger === trigger;
      closeActivePortal();
      if (wasSame) return;

      const sourceBtns = [...sourceBox.querySelectorAll('.row-menu-item')];
      if (sourceBtns.length === 0) return;

      const portal = document.createElement('div');
      portal.className = 'fixed z-[90] w-40 space-y-0.5 rounded-xl border border-border bg-surface p-1.5 shadow-modal';
      portal._sourceTrigger = trigger;

      sourceBtns.forEach((srcBtn) => {
        const cloneBtn = document.createElement('button');
        cloneBtn.type = 'button';
        cloneBtn.className = srcBtn.className;
        cloneBtn.textContent = srcBtn.dataset.rmLabel || srcBtn.textContent;
        cloneBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeActivePortal();
          srcBtn.click();
        });
        portal.appendChild(cloneBtn);
      });

      document.body.appendChild(portal);
      activePortal = portal;

      const rect = trigger.getBoundingClientRect();
      const menuRect = portal.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const top = spaceBelow >= menuRect.height + 8
        ? rect.bottom + 4
        : Math.max(8, rect.top - menuRect.height - 4);
      const left = Math.min(
        window.innerWidth - menuRect.width - 8,
        Math.max(8, rect.right - menuRect.width)
      );
      portal.style.top = `${Math.round(top)}px`;
      portal.style.left = `${Math.round(left)}px`;

      const onDocClick = (ev) => {
        if (!portal.contains(ev.target) && ev.target !== trigger) closeActivePortal();
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') closeActivePortal();
      };
      const onScroll = () => closeActivePortal();

      setTimeout(() => {
        document.addEventListener('click', onDocClick);
        document.addEventListener('keydown', onKey);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onScroll);
      }, 0);

      portalCleanup = () => {
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
      };
    });
  });
}
