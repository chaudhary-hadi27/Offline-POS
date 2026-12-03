'use strict';

import { iconMarkup } from '../../shell/icons.js';
import { attachRippleAll } from '../../shell/ripple.js';
import { toaster } from '../../shell/toast.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Shared Category Picker with searchable dropdown + "+" button to create a new category inline,
 * matching the Menu Setup experience.
 */
export function renderCategoryPickerHtml({
  idPrefix = 'shared-cat',
  name = 'category',
  categories = [],
  value = '',
  placeholder = 'Select a category',
  required = true,
} = {}) {
  const cleanVal = String(value || '').trim();
  return `
    <div class="flex flex-col gap-2" data-cat-picker="${esc(idPrefix)}">
      <div class="flex items-center gap-2">
        <div class="relative flex-1">
          <button type="button" id="${esc(idPrefix)}-select-btn"
            class="flex w-full items-center justify-between rounded-xl border border-border bg-surface-raised px-3 py-2 text-left text-sm text-ink focus:border-accent focus:outline-none">
            <span id="${esc(idPrefix)}-select-label" class="truncate ${cleanVal ? 'text-ink' : 'text-ink-muted'}">${esc(cleanVal || placeholder)}</span>
            <span class="h-4 w-4 text-ink-muted">${iconMarkup('chevronDown')}</span>
          </button>
          <div id="${esc(idPrefix)}-dropdown" class="absolute z-30 mt-1.5 hidden w-full rounded-xl border border-border bg-surface p-2 shadow-modal">
            <input type="text" id="${esc(idPrefix)}-filter" placeholder="Search categories..."
              class="mb-1.5 w-full rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none" />
            <div id="${esc(idPrefix)}-options" class="flex max-h-44 flex-col gap-0.5 overflow-y-auto"></div>
          </div>
        </div>
        <button type="button" id="${esc(idPrefix)}-add-toggle" title="Add new category"
          class="ripple-host flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-ink-secondary hover:border-accent hover:text-accent">
          <span class="h-4 w-4">${iconMarkup('plus')}</span>
        </button>
      </div>
      <div id="${esc(idPrefix)}-new-row" class="hidden flex-col gap-2 rounded-xl border border-border bg-surface-raised p-2.5">
        <input type="text" id="${esc(idPrefix)}-new-input" placeholder="Type new category name"
          class="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-ink focus:border-accent focus:outline-none" />
        <div class="flex gap-2">
          <button type="button" id="${esc(idPrefix)}-new-save"
            class="ripple-host flex-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Add Category</button>
          <button type="button" id="${esc(idPrefix)}-new-cancel"
            class="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink">Cancel</button>
        </div>
      </div>
      <input type="hidden" name="${esc(name)}" id="${esc(idPrefix)}-hidden" value="${esc(cleanVal)}" ${required ? 'required' : ''} />
    </div>`;
}

export function wireCategoryPicker(
  container,
  { idPrefix = 'shared-cat', categories = [], placeholder = 'Select a category', onAdd = null } = {}
) {
  const selectBtn = container.querySelector(`#${idPrefix}-select-btn`);
  const selectLabel = container.querySelector(`#${idPrefix}-select-label`);
  const dropdown = container.querySelector(`#${idPrefix}-dropdown`);
  const filterInput = container.querySelector(`#${idPrefix}-filter`);
  const optionsEl = container.querySelector(`#${idPrefix}-options`);
  const addToggle = container.querySelector(`#${idPrefix}-add-toggle`);
  const newRow = container.querySelector(`#${idPrefix}-new-row`);
  const newInput = container.querySelector(`#${idPrefix}-new-input`);
  const newSave = container.querySelector(`#${idPrefix}-new-save`);
  const newCancel = container.querySelector(`#${idPrefix}-new-cancel`);
  const hiddenInput = container.querySelector(`#${idPrefix}-hidden`);
  if (!selectBtn || !hiddenInput) return;

  const list = [...new Set(categories.map((c) => String(c || '').trim()).filter(Boolean))];

  function setValue(val) {
    const clean = String(val || '').trim();
    hiddenInput.value = clean;
    selectLabel.textContent = clean || placeholder;
    selectLabel.className = `truncate ${clean ? 'text-ink' : 'text-ink-muted'}`;
  }

  function renderOptions(q = '') {
    const query = q.trim().toLowerCase();
    const filtered = query ? list.filter((c) => c.toLowerCase().includes(query)) : list;
    optionsEl.innerHTML =
      filtered.length === 0
        ? '<p class="px-2 py-2 text-xs text-ink-muted">No matching categories. Click + to add one.</p>'
        : filtered
            .map(
              (c) => `
          <button type="button" data-cat-opt="${esc(c)}"
            class="w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
              c === hiddenInput.value ? 'bg-accent text-accent-ink font-bold' : 'text-ink hover:bg-surface-elevated'
            }">${esc(c)}</button>`
            )
            .join('');
    optionsEl.querySelectorAll('[data-cat-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setValue(btn.dataset.catOpt);
        dropdown.classList.add('hidden');
      });
    });
  }

  selectBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = dropdown.classList.contains('hidden');
    dropdown.classList.toggle('hidden', !open);
    if (open) {
      filterInput.value = '';
      renderOptions('');
      setTimeout(() => filterInput.focus(), 10);
    }
  });

  filterInput.addEventListener('input', () => renderOptions(filterInput.value));
  dropdown.addEventListener('click', (e) => e.stopPropagation());

  addToggle.addEventListener('click', () => {
    dropdown.classList.add('hidden');
    newRow.classList.remove('hidden');
    newRow.classList.add('flex');
    newInput.value = '';
    newInput.focus();
  });

  newCancel.addEventListener('click', () => {
    newRow.classList.add('hidden');
    newRow.classList.remove('flex');
  });

  const commitNew = async () => {
    const name = newInput.value.trim();
    if (!name) return;
    if (!list.includes(name)) list.push(name);
    setValue(name);
    newRow.classList.add('hidden');
    newRow.classList.remove('flex');
    if (onAdd) {
      try {
        await onAdd(name);
      } catch (_) {
        // Non-fatal: category will also be saved when the record is submitted
      }
    }
  };
  newSave.addEventListener('click', commitNew);
  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitNew();
    }
  });

  const onDocClick = () => dropdown.classList.add('hidden');
  document.addEventListener('click', onDocClick, { once: false });
  const obs = new MutationObserver(() => {
    if (!document.body.contains(container)) {
      document.removeEventListener('click', onDocClick);
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
}

/**
 * Shared "Manage Categories" modal for renaming, adding, or deleting categories anywhere in the app.
 * Uses inline expand panels (never window.prompt/window.confirm, which are blocked in Electron).
 */
export function openManageCategoriesModal({
  title = 'Manage Categories',
  itemNoun = 'items',
  categories = [],
  countOf = () => 0,
  onAdd = null,
  onRename,
  onDelete,
  onDone,
} = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-50 flex items-center justify-center p-4';
  let currentCats = [...categories];

  function close() {
    overlay.remove();
  }

  function renderModal() {
    overlay.innerHTML = `
      <div class="scrim fixed inset-0 bg-black/55 backdrop-blur-sm"></div>
      <div class="relative z-10 flex max-h-[84vh] w-full max-w-lg flex-col rounded-2xl border border-border bg-surface p-6 shadow-modal">
        <div class="mb-4 flex items-center justify-between">
          <div>
            <h3 class="font-display text-lg font-bold text-ink">${esc(title)}</h3>
            <p class="text-xs text-ink-secondary">Add, rename, or delete categories across your ${esc(itemNoun)}</p>
          </div>
          <button type="button" class="close-btn rounded-lg p-1 text-ink-muted hover:text-ink">✕</button>
        </div>

        ${
          onAdd
            ? `<div class="mb-3 flex gap-2">
                <input type="text" id="mc-add-input" placeholder="New category name..."
                  class="flex-1 rounded-xl border border-border bg-surface-raised px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none" />
                <button type="button" id="mc-add-btn"
                  class="ripple-host rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-accent-ink hover:bg-accent-hover">+ Add</button>
              </div>`
            : ''
        }

        <div id="mc-list" class="flex flex-1 flex-col gap-2 overflow-y-auto pr-1">
          ${
            currentCats.length === 0
              ? `<p class="rounded-xl border border-dashed border-border p-6 text-center text-sm text-ink-muted">No categories found yet.</p>`
              : currentCats
                  .map(
                    (cat, idx) => `
                <div class="rounded-xl border border-border bg-surface-raised px-3.5 py-2.5" data-cat-row="${idx}">
                  <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm font-semibold text-ink">${esc(cat)}</p>
                      <p class="text-xs text-ink-muted">${countOf(cat)} ${esc(itemNoun)}</p>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <button type="button" data-cat-rename="${idx}"
                        class="ripple-host rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-ink-secondary hover:border-accent hover:text-accent">Rename</button>
                      <button type="button" data-cat-delete="${idx}"
                        class="ripple-host rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-ink-muted hover:border-red-500 hover:text-red-500">Delete</button>
                    </div>
                  </div>
                  <div class="mc-expand mt-2.5 hidden border-t border-border pt-2.5"></div>
                </div>`
                  )
                  .join('')
          }
        </div>
        <div class="mt-4 flex justify-end border-t border-border pt-3">
          <button type="button" class="close-btn rounded-xl bg-accent px-4 py-2 text-sm font-bold text-accent-ink hover:bg-accent-hover">Done</button>
        </div>
      </div>`;

    overlay.querySelector('.scrim').addEventListener('click', close);
    overlay.querySelectorAll('.close-btn').forEach((b) => b.addEventListener('click', close));
    attachRippleAll(overlay, '.ripple-host');

    const addInput = overlay.querySelector('#mc-add-input');
    const addBtn = overlay.querySelector('#mc-add-btn');
    if (addBtn && addInput && onAdd) {
      const doAdd = async () => {
        const name = addInput.value.trim();
        if (!name) return;
        addBtn.disabled = true;
        try {
          await onAdd(name);
          if (!currentCats.includes(name)) currentCats.push(name);
          toaster.success(`Added category "${name}".`);
          renderModal();
          if (onDone) await onDone();
        } catch (err) {
          toaster.error(err.message);
          addBtn.disabled = false;
        }
      };
      addBtn.addEventListener('click', doAdd);
      addInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doAdd();
        }
      });
    }

    overlay.querySelectorAll('[data-cat-rename]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.catRename);
        const oldName = currentCats[idx];
        const row = overlay.querySelector(`[data-cat-row="${idx}"]`);
        const expand = row.querySelector('.mc-expand');
        const alreadyOpen = !expand.classList.contains('hidden') && expand.dataset.mode === 'rename';
        if (alreadyOpen) {
          expand.classList.add('hidden');
          expand.innerHTML = '';
          return;
        }
        expand.dataset.mode = 'rename';
        expand.classList.remove('hidden');
        expand.innerHTML = `
          <div class="flex items-center gap-2">
            <input type="text" class="mc-rename-input flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-ink focus:border-accent focus:outline-none" value="${esc(oldName)}" />
            <button type="button" class="mc-rename-save ripple-host rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Save</button>
            <button type="button" class="mc-expand-cancel rounded-lg border border-border px-2.5 py-1.5 text-xs text-ink-secondary">Cancel</button>
          </div>`;
        const inp = expand.querySelector('.mc-rename-input');
        const saveBtn = expand.querySelector('.mc-rename-save');
        inp.focus();
        inp.select();
        expand.querySelector('.mc-expand-cancel').addEventListener('click', () => {
          expand.classList.add('hidden');
          expand.innerHTML = '';
        });
        const doRename = async () => {
          const nextName = inp.value.trim();
          if (!nextName || nextName === oldName) {
            expand.classList.add('hidden');
            return;
          }
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving...';
          try {
            await onRename(oldName, nextName);
            currentCats = currentCats.map((c) => (c === oldName ? nextName : c));
            currentCats = [...new Set(currentCats)];
            toaster.success(`Renamed "${oldName}" to "${nextName}".`);
            renderModal();
            if (onDone) await onDone();
          } catch (err) {
            toaster.error(err.message);
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
          }
        };
        saveBtn.addEventListener('click', doRename);
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            doRename();
          }
        });
      });
    });

    overlay.querySelectorAll('[data-cat-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.catDelete);
        const cat = currentCats[idx];
        const row = overlay.querySelector(`[data-cat-row="${idx}"]`);
        const expand = row.querySelector('.mc-expand');
        const alreadyOpen = !expand.classList.contains('hidden') && expand.dataset.mode === 'delete';
        if (alreadyOpen) {
          expand.classList.add('hidden');
          expand.innerHTML = '';
          return;
        }
        const others = currentCats.filter((c) => c !== cat);
        const count = countOf(cat);
        expand.dataset.mode = 'delete';
        expand.classList.remove('hidden');
        expand.innerHTML =
          count > 0 && others.length > 0
            ? `<div class="flex flex-col gap-2">
                <p class="text-xs text-ink-secondary"><strong>${count}</strong> ${esc(itemNoun)} use "${esc(cat)}". Move them to:</p>
                <div class="flex items-center gap-2">
                  <select class="mc-move-select flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink">
                    ${others.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}
                  </select>
                  <button type="button" class="mc-delete-confirm ripple-host rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700">Move &amp; Delete</button>
                  <button type="button" class="mc-expand-cancel rounded-lg border border-border px-2.5 py-1.5 text-xs text-ink-secondary">Cancel</button>
                </div>
              </div>`
            : `<div class="flex items-center justify-between gap-2">
                <p class="text-xs text-red-400">Delete category "${esc(cat)}"?</p>
                <div class="flex items-center gap-2">
                  <button type="button" class="mc-delete-confirm ripple-host rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700">Delete</button>
                  <button type="button" class="mc-expand-cancel rounded-lg border border-border px-2.5 py-1.5 text-xs text-ink-secondary">Cancel</button>
                </div>
              </div>`;

        expand.querySelector('.mc-expand-cancel').addEventListener('click', () => {
          expand.classList.add('hidden');
          expand.innerHTML = '';
        });
        const confirmBtn = expand.querySelector('.mc-delete-confirm');
        confirmBtn.addEventListener('click', async () => {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Deleting...';
          try {
            const moveSelect = expand.querySelector('.mc-move-select');
            const opts = moveSelect ? { mode: 'move', moveTo: moveSelect.value } : { mode: 'delete' };
            await onDelete(cat, opts);
            currentCats = currentCats.filter((c) => c !== cat);
            toaster.success(moveSelect ? `Deleted "${cat}" and moved ${itemNoun} to "${moveSelect.value}".` : `Deleted "${cat}".`);
            renderModal();
            if (onDone) await onDone();
          } catch (err) {
            toaster.error(err.message);
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Delete';
          }
        });
      });
    });
  }

  document.body.appendChild(overlay);
  renderModal();
}
