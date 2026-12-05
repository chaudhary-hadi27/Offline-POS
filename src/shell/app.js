'use strict';

import { createRouter } from './router.js';
import { createCommandPalette, HIDDEN_RECORDS_MODULE_ID } from './commandPalette.js';
import { createShortcutBar, createShortcutSheet } from './shortcutBar.js';
import { createGatekeeper } from './gatekeeper.js';
import { createHiddenRecordsModal } from './hiddenRecords.js';
import { createVoiceAssistantModal } from './voiceAssistantModal.js';
import { shellStore } from './state.js';
import { posApi } from './posApi.js';
import { toaster } from './toast.js';
import { createCampaignBanner } from './campaignBanner.js';
import { createTopBar } from './topBar.js';
import { createNotificationBanner } from './notificationBanner.js';
import { startNotifications } from './notifications.js';
import { setIntent } from './navIntent.js';
import { applyCssVars } from './uiPrefs.js';

function applyPersistedTheme() {
  applyCssVars();
}

export function mountApp(root) {
  const shell = document.createElement('div');
  shell.className = 'flex h-screen w-screen flex-col overflow-hidden bg-surface';

  const sheet = createShortcutSheet();
  const gatekeeper = createGatekeeper();
  const hiddenRecords = createHiddenRecordsModal();
  const voiceAssistant = createVoiceAssistantModal();
  document.body.appendChild(voiceAssistant.el);

  // "hide" in the palette never reaches router.navigate() - it's not
  // a route and never appears on the dashboard/dock (see
  // commandPalette.js). Committing it gates on the SAME gatekeeper
  // every other secured module uses (whatever PIN/password/pattern is
  // already set in Settings), then opens the Hidden Records popup
  // directly instead.
  const palette = createCommandPalette({
    onNavigate: async (id) => {
      if (id === HIDDEN_RECORDS_MODULE_ID) {
        const granted = await gatekeeper.requireAccess();
        if (granted) hiddenRecords.open();
        return;
      }
      router.navigate(id);
    },
  });

  const router = createRouter({
    onRequestPalette: () => palette.open(),
    requireAccess: gatekeeper.requireAccess,
  });
  const campaignBanner = createCampaignBanner({ onOpen: () => router.navigate('whatsapp-deals') });
  const shortcutBar = createShortcutBar({
    onRequestOpen: () => sheet.open(shellStore.get().route),
  });

  // A notification opens the right page AND tells it what to do (open the count box, etc.).
  const actOnNotification = (n) => {
    const { route, intent } = n.action || {};
    if (!route) return;
    if (intent) setIntent(route, intent);
    router.navigate(route);
  };
  const topBar = createTopBar({ onNavigate: (id) => router.navigate(id), onVoice: () => voiceAssistant.open(), onNotificationAction: actOnNotification });
  const notificationBanner = createNotificationBanner({ onAct: actOnNotification, onMore: () => document.getElementById('tb-bell-btn')?.click() });
  shell.appendChild(topBar.el);
  shell.appendChild(notificationBanner.el);
  shell.appendChild(campaignBanner.el);
  shell.appendChild(router.el);
  shell.appendChild(shortcutBar.el);
  root.appendChild(shell);

  shellStore.subscribe((state) => shortcutBar.render(state.route));

  // The ONE global keydown handler for the whole app (brief section 6):
  // Ctrl/Cmd+K opens the command palette, Ctrl/Cmd+/ opens the
  // shortcut sheet, Escape closes whichever overlay is currently
  // open. Every module added in later phases reuses this instead of
  // adding its own document-level listener.
  //
  // Deliberately NOT a bare function key (F1 used to be bound here):
  // on most laptop keyboards - especially the common Dell/HP/Lenovo
  // models sold locally - the F-row is remapped at the firmware/BIOS
  // level to hardware functions (mute, volume, brightness, etc.) by
  // default, and toggling that off is an OS-level setting most
  // cashiers will never touch. The keydown event for F1 often never
  // even reaches the app in that mode. Ctrl+/ is the same "show
  // keyboard shortcuts" convention used by Slack, Gmail, Trello and
  // GitHub - recognizable, and never claimed by hardware.
  document.addEventListener('keydown', (event) => {
    const isCommandK = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
    if (isCommandK) {
      event.preventDefault();
      palette.isOpen() ? palette.close() : palette.open();
      return;
    }
    const isShortcutsKey = (event.ctrlKey || event.metaKey) && event.key === '/';
    if (isShortcutsKey) {
      event.preventDefault();
      sheet.isOpen() ? sheet.close() : sheet.open(shellStore.get().route);
      return;
    }
    if (event.key === 'Escape') {
      if (palette.isOpen()) {
        palette.close();
        event.stopImmediatePropagation();
      } else if (sheet.isOpen()) {
        sheet.close();
        event.stopImmediatePropagation();
      } else if (gatekeeper.isOpen()) {
        gatekeeper.cancel();
        event.stopImmediatePropagation();
      } else if (hiddenRecords.isOpen()) {
        hiddenRecords.close();
        event.stopImmediatePropagation();
      } else if (voiceAssistant.isOpen()) {
        voiceAssistant.close();
        event.stopImmediatePropagation();
      }
    }
  });

  applyPersistedTheme();
  watchBackupHealth();
  campaignBanner.check();
  startNotifications();

  // Select whole numeric value on focus so typing replaces "0" cleanly instead of prepending.
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (el && el.tagName === 'INPUT' && (el.type === 'number' || el.dataset.selectAll !== undefined)) {
      requestAnimationFrame(() => {
        try {
          el.select();
        } catch {
          // ignore non-selectable input types
        }
      });
    }
  });

  // Fast global page-switching shortcuts (Alt+1..6, Alt+H for Dashboard)
  const PAGE_KEYS = {
    '1': 'new-order',
    '2': 'order-history',
    '3': 'menu-setup',
    '4': 'business',
    '5': 'settings',
    'h': 'dashboard',
    'H': 'dashboard',
  };
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && PAGE_KEYS[e.key]) {
      e.preventDefault();
      router.navigate(PAGE_KEYS[e.key]);
    }
  });

  // Alt+V opens the Global AI Voice Assistant
  document.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      if (voiceAssistant.isOpen()) voiceAssistant.close();
      else voiceAssistant.open();
    }
  });
}

/**
 * Backups run on their own (electron/backup/backupService.js); this just
 * makes sure someone NOTICES if they stop working - e.g. the USB drive
 * was unplugged, or no backup has succeeded for 2+ days. Checked a minute
 * after start (so the startup backup has had its chance) and every 6 hours.
 */
function watchBackupHealth() {
  const check = async () => {
    try {
      const status = await posApi.backup.getStatus();
      if (status.warnings.length > 0) {
        toaster.error(`Backup problem: ${status.warnings[0]} Open Settings > Backup & Restore.`, { duration: 12000 });
      }
    } catch (err) {
      console.error('[app] backup health check failed', err);
    }
  };
  setTimeout(check, 60000);
  setInterval(check, 6 * 60 * 60 * 1000);
}
