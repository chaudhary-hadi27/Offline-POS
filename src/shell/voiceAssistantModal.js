'use strict';

import { posApi } from '../shell/posApi.js';
import { iconMarkup } from '../shell/icons.js';
import { attachRippleAll } from '../shell/ripple.js';
import { toaster } from '../shell/toast.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const INTENT_LABELS = {
  record_expense: 'Record an expense',
  record_purchase: 'Record a supplier purchase',
  create_order: 'Create a customer order',
  create_inventory_item: 'Add a stock item',
  pay_staff: 'Pay staff salary',
  qna: 'Ask a business question',
  unknown: 'Unrecognized command',
};

const INTENT_HINT = {
  record_expense: 'e.g. "Record 500 rupees electricity bill paid by cash"',
  record_purchase: 'e.g. "Buy 100 Coke bottles for 8000 from Beverage Co, partial paid 5000"',
  create_order: 'e.g. "Create a takeaway order: 2 Chicken Tikka at 300 each"',
  create_inventory_item: 'e.g. "Add Sprite 1.5L stock item selling at 180 rupees"',
  pay_staff: 'e.g. "Pay Bilal Ahmed 10000 rupees salary"',
  qna: 'e.g. "What were my peak hours last week?"',
  unknown: '',
};

const FIELD_PLACEHOLDER = {
  category: 'Category (e.g. Electricity)',
  amount: 'Amount (e.g. 500)',
  paymentMode: 'paid / partial / credit',
  supplier: 'Supplier name',
  item: 'Item name',
  qty: 'Quantity',
  totalCost: 'Total cost',
  orderType: 'Dine-In / Takeaway / Delivery',
  items: 'Items (name x qty @ price)',
  name: 'Item name',
  sellingPrice: 'Selling price',
  staff: 'Staff member name',
  paidAmount: 'Paid amount',
  description: 'Description',
  expenseDate: 'Date (YYYY-MM-DD)',
  accountId: 'Account (optional)',
};

const fieldLabel = (k) => {
  const m = {
    category: 'Category',
    amount: 'Amount',
    paymentMode: 'Payment mode',
    supplier: 'Supplier',
    item: 'Item',
    qty: 'Quantity',
    totalCost: 'Total cost',
    orderType: 'Order type',
    items: 'Items',
    name: 'Name',
    sellingPrice: 'Selling price',
    staff: 'Staff member',
    paidAmount: 'Paid amount',
    description: 'Description',
    expenseDate: 'Date',
    accountId: 'Account',
  };
  return m[k] || k;
};

/**
 * Voice Assistant modal - global overlay.
 *
 * Flow:
 *   1. Open (mic live by default, TTS OFF).
 *   2. Speak / type -> parseVoiceCommand -> show intent + extracted fields.
 *   3. If missingFields -> show per-field clarification inputs; user fills + confirms.
 *   4. "Confirm & Run" -> voiceExecute -> result toast + close.
 *
 * All live-AI calls go through posApi.smartkodeAi (real Electron bridge in prod,
 * in-memory mock in browser preview). No model dropdowns anywhere - provider is
 * auto-selected inside aiService.js (fast chain: groq -> cloudflare -> gemini -> openrouter).
 */
export function createVoiceAssistantModal() {
  let mediaRecorder = null;
  let audioChunks = [];
  let isRecording = false;
  let stream = null;

  let parsed = null;       // last parseVoiceCommand result
  let awaitingFields = false;
  let ttsEnabled = false;
  let lastUtterance = null;

  const overlay = document.createElement('div');
  overlay.className = 'fixed inset-0 z-[200] hidden flex items-center justify-center';
  overlay.innerHTML = `
    <div class="va-scrim absolute inset-0 bg-black/60 backdrop-blur-sm"></div>
    <div class="va-modal relative z-1 w-full max-w-md rounded-3xl border border-border bg-surface p-6 shadow-modal text-ink space-y-4">
      <style>
        @keyframes vaWave { 0%, 100% { transform: scaleY(0.35); } 50% { transform: scaleY(1); } }
        .va-wave-bar { animation: vaWave 0.9s ease-in-out infinite; transform-origin: center; }
      </style>
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <div class="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
            <span class="h-4 w-4">${iconMarkup('sparkles')}</span>
          </div>
          <div>
            <h2 class="font-display text-base font-bold text-ink leading-tight">Voice Assistant</h2>
            <span id="va-status-pill" class="inline-block text-[11px] font-medium text-ink-muted">Ready</span>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <label class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 py-1 cursor-pointer select-none text-[11px] font-medium text-ink-secondary hover:text-ink" title="Read response aloud">
            <input type="checkbox" id="va-tts" class="rounded border-border text-accent focus:ring-accent" />
            <span class="h-3.5 w-3.5">${iconMarkup('speaker')}</span>
          </label>
          <button type="button" id="va-close" class="rounded-lg p-1.5 text-ink-muted hover:bg-surface-raised hover:text-ink">
            <span class="block h-4 w-4">${iconMarkup('close')}</span>
          </button>
        </div>
      </div>

      <!-- Gemini Live / Voice Orb Visualizer -->
      <div class="flex flex-col items-center justify-center py-3">
        <div class="relative flex items-center justify-center">
          <div id="va-pulse-ring" class="hidden absolute h-24 w-24 rounded-full bg-accent/20 animate-ping"></div>
          <button type="button" id="va-mic" class="ripple-host relative z-10 flex h-16 w-16 items-center justify-center rounded-full border-2 border-accent/40 bg-accent/10 text-accent shadow-card transition-all hover:scale-105 hover:bg-accent/20">
            <span class="h-7 w-7">${iconMarkup('mic')}</span>
          </button>
        </div>
        <span id="va-mic-label" class="mt-2.5 text-xs font-semibold text-ink-secondary">Hold to speak (or type below)</span>
        <div id="va-meter" class="hidden mt-2 flex items-center justify-center gap-1 h-5">
          <span class="va-wave-bar w-1 h-4 rounded-full bg-accent" style="animation-delay:0ms"></span>
          <span class="va-wave-bar w-1 h-5 rounded-full bg-accent" style="animation-delay:150ms"></span>
          <span class="va-wave-bar w-1 h-3 rounded-full bg-accent" style="animation-delay:300ms"></span>
          <span class="va-wave-bar w-1 h-5 rounded-full bg-accent" style="animation-delay:450ms"></span>
          <span class="va-wave-bar w-1 h-4 rounded-full bg-accent" style="animation-delay:600ms"></span>
        </div>
      </div>

      <!-- Transcript + intent strip -->
      <div id="va-strip" class="hidden rounded-2xl border border-border bg-surface-raised p-3 text-xs text-ink-secondary space-y-1">
        <div class="flex items-center justify-between gap-2">
          <span id="va-intent" class="font-bold text-accent">Intent</span>
          <span class="text-[10px] uppercase tracking-wider text-ink-muted">Detected</span>
        </div>
        <div id="va-transcript" class="text-sm text-ink"></div>
      </div>

      <!-- Missing-fields clarification (shown when parse returns missingFields) -->
      <div id="va-clarify" class="hidden space-y-3 rounded-2xl border border-amber-500/35 bg-amber-500/5 p-3.5">
        <div class="font-semibold text-xs text-amber-400">A few details needed before running:</div>
        <div id="va-fields" class="space-y-2"></div>
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" id="va-cancel-clarify" class="rounded-xl border border-border px-3 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-raised">Cancel</button>
          <button type="button" id="va-run-clarified" class="ripple-host rounded-xl bg-accent px-4 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Confirm &amp; Run</button>
        </div>
      </div>

      <!-- Text composer (fallback / edit) -->
      <div class="rounded-2xl border border-border bg-surface-raised p-2 focus-within:border-accent/60">
        <form id="va-text-form" class="flex items-end gap-2">
          <textarea id="va-text" rows="2"
            placeholder="Type or edit command (Roman Urdu / English)..."
            class="flex-1 resize-none bg-transparent px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none"></textarea>
          <div class="flex items-center gap-1.5 pb-0.5">
            <button type="button" id="va-clear" class="rounded-xl px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-ink">Clear</button>
            <button type="submit" id="va-send" class="ripple-host rounded-xl bg-accent px-3.5 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-hover">Run</button>
          </div>
        </form>
      </div>

      <!-- Result area (shown after execute) -->
      <div id="va-result" class="hidden rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-ink-secondary">
        <div class="flex items-center gap-2 mb-1">
          <span class="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
            <span class="h-2.5 w-2.5">${iconMarkup('check')}</span>
          </span>
          <span class="font-bold text-emerald-400">Done</span>
        </div>
        <div id="va-result-msg" class="text-sm text-ink"></div>
      </div>
    </div>
  `;

  const scrim = overlay.querySelector('.va-scrim');
  const closeBtn = overlay.querySelector('#va-close');
  const micBtn = overlay.querySelector('#va-mic');
  const micLabel = overlay.querySelector('#va-mic-label');
  const pulseRing = overlay.querySelector('#va-pulse-ring');
  const statusPill = overlay.querySelector('#va-status-pill');
  const meter = overlay.querySelector('#va-meter');
  const ttsCheckbox = overlay.querySelector('#va-tts');
  const strip = overlay.querySelector('#va-strip');
  const intentEl = overlay.querySelector('#va-intent');
  const transcriptEl = overlay.querySelector('#va-transcript');
  const clarify = overlay.querySelector('#va-clarify');
  const fieldsEl = overlay.querySelector('#va-fields');
  const cancelClarifyBtn = overlay.querySelector('#va-cancel-clarify');
  const runClarifiedBtn = overlay.querySelector('#va-run-clarified');
  const textForm = overlay.querySelector('#va-text-form');
  const textInput = overlay.querySelector('#va-text');
  const clearBtn = overlay.querySelector('#va-clear');
  const sendBtn = overlay.querySelector('#va-send');
  const result = overlay.querySelector('#va-result');
  const resultMsg = overlay.querySelector('#va-result-msg');

  function speak(text) {
    if (!ttsEnabled) return;
    if ('speechSynthesis' in window) {
      try {
        if (lastUtterance) window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(String(text));
        u.lang = 'ur-PK';
        u.rate = 1;
        lastUtterance = u;
        window.speechSynthesis.speak(u);
      } catch {}
    }
  }

  function setRecording(recording) {
    isRecording = recording;
    micBtn.classList.toggle('bg-accent', recording);
    micBtn.classList.toggle('text-accent-ink', recording);
    micBtn.classList.toggle('border-accent', recording);
    micBtn.classList.toggle('bg-accent/10', !recording);
    micBtn.classList.toggle('text-accent', !recording);
    micBtn.classList.toggle('border-accent/40', !recording);
    pulseRing?.classList.toggle('hidden', !recording);
    if (statusPill) statusPill.textContent = recording ? 'Listening...' : 'Ready';
    micLabel.textContent = recording ? 'Listening... Release to send' : 'Hold to speak (or type below)';
    meter.classList.toggle('hidden', !recording);
    if (recording) {
      audioChunks = [];
    } else if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }

  async function startMic() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.onstop = async () => {
        setRecording(false);
        const blob = new Blob(audioChunks, { type: 'audio/webm' });
        const arrayBuffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let b64 = '';
        for (let i = 0; i < bytes.length; i++) b64 += String.fromCharCode(bytes[i]);
        await runParse({ audioBytes: btoa(b64), mimeType: 'audio/webm' });
      };
      mediaRecorder.onerror = () => {
        setRecording(false);
        toaster.error('Mic access failed. Type your command instead.');
      };
      mediaRecorder.start(200);
      setRecording(true);
    } catch (err) {
      toaster.error('Microphone not available — type your command instead.');
    }
  }

  function stopMic() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    setRecording(false);
  }

  function renderFields() {
    if (!parsed || !parsed.missingFields || parsed.missingFields.length === 0) {
      clarify.classList.add('hidden');
      return;
    }
    clarify.classList.remove('hidden');
    fieldsEl.innerHTML = parsed.missingFields.map((k) => `
      <div class="flex items-center gap-2">
        <label class="text-xs font-medium text-ink-secondary w-24">${esc(fieldLabel(k))}</label>
        <input type="text" data-va-field="${esc(k)}"
          placeholder="${esc(FIELD_PLACEHOLDER[k] || '')}"
          class="flex-1 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none" />
      </div>
    `).join('');
    fieldsEl.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.vaField;
        if (!parsed.fields) parsed.fields = {};
        parsed.fields[k] = inp.value;
      });
    });
  }

  async function runParse({ audioBytes, mimeType, textOverride }) {
    micBtn.disabled = true;
    sendBtn.disabled = true;
    if (statusPill) statusPill.textContent = 'Processing...';
    strip.classList.add('hidden');
    clarify.classList.add('hidden');
    result.classList.add('hidden');
    try {
      parsed = await posApi.smartkodeAi.voiceParse({ audioBytes, mimeType, textOverride });
      const intentLabel = INTENT_LABELS[parsed.intent] || parsed.intent;
      intentEl.textContent = intentLabel;
      transcriptEl.textContent = parsed.transcript || '(no transcript)';
      if (parsed.transcript && !textInput.value.trim()) textInput.value = parsed.transcript;
      strip.classList.remove('hidden');

      if (parsed.intent === 'qna' || parsed.intent === 'unknown') {
        if (statusPill) statusPill.textContent = 'Ready';
        speak(parsed.summary || parsed.transcript || "I didn't quite catch that.");
        return;
      }

      if (parsed.missingFields && parsed.missingFields.length > 0) {
        if (statusPill) statusPill.textContent = 'Needs Details';
        awaitingFields = true;
        renderFields();
      } else {
        awaitingFields = false;
        await runExecute();
      }
    } catch (err) {
      if (statusPill) statusPill.textContent = 'Ready';
      toaster.error(err.message || 'Could not parse voice command.');
    } finally {
      micBtn.disabled = false;
      sendBtn.disabled = false;
    }
  }

  async function runExecute() {
    if (!parsed) return;
    micBtn.disabled = true;
    runClarifiedBtn.disabled = true;
    sendBtn.disabled = true;
    if (statusPill) statusPill.textContent = 'Running...';
    try {
      const res = await posApi.smartkodeAi.voiceExecute({ intent: parsed.intent, fields: parsed.fields || {} });
      result.classList.remove('hidden');
      resultMsg.textContent = res.message || (res.ok ? 'Action completed.' : (res.error || 'Done.'));
      clarify.classList.add('hidden');
      if (statusPill) statusPill.textContent = 'Done';
      speak(res.message || parsed.summary || 'Action completed.');
      if (res.ok) toaster.success(res.message || 'Voice action completed.');
    } catch (err) {
      if (statusPill) statusPill.textContent = 'Ready';
      toaster.error(err.message || 'Could not run voice action.');
    } finally {
      micBtn.disabled = false;
      runClarifiedBtn.disabled = false;
      sendBtn.disabled = false;
    }
  }

  cancelClarifyBtn?.addEventListener('click', () => {
    clarify.classList.add('hidden');
    parsed = null;
    awaitingFields = false;
    if (statusPill) statusPill.textContent = 'Ready';
  });

  function openModal() {
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
    textInput.value = '';
    textInput.focus();
    parsed = null;
    awaitingFields = false;
    strip.classList.add('hidden');
    clarify.classList.add('hidden');
    result.classList.add('hidden');
    ttsCheckbox.checked = false;
    ttsEnabled = false;
  }

  function closeModal() {
    stopMic();
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
    parsed = null;
    awaitingFields = false;
  }

  // ---- wiring ----
  attachRippleAll(overlay, '.ripple-host');

  micBtn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startMic();
  });
  micBtn.addEventListener('mouseup', stopMic);
  micBtn.addEventListener('mouseleave', stopMic);
  micBtn.addEventListener('touchstart', (e) => { e.preventDefault(); startMic(); }, { passive: false });
  micBtn.addEventListener('touchend', stopMic);

  ttsCheckbox.addEventListener('change', () => {
    ttsEnabled = ttsCheckbox.checked;
    if (!ttsEnabled && lastUtterance) {
      try { window.speechSynthesis.cancel(); } catch {}
      lastUtterance = null;
    }
  });

  closeBtn.addEventListener('click', closeModal);
  scrim.addEventListener('click', closeModal);

  textInput.addEventListener('input', () => {
    sendBtn.disabled = !String(textInput.value).trim();
  });

  clearBtn.addEventListener('click', () => {
    textInput.value = '';
    sendBtn.disabled = true;
    strip.classList.add('hidden');
    clarify.classList.add('hidden');
    result.classList.add('hidden');
    parsed = null;
  });

  textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runParse({ textOverride: textInput.value });
  });

  runClarifiedBtn.addEventListener('click', async () => {
    // Gather filled fields from inputs
    if (parsed && parsed.missingFields) {
      parsed.missingFields.forEach((k) => {
        const inp = fieldsEl.querySelector(`input[data-va-field="${k}"]`);
        if (inp) parsed.fields[k] = inp.value;
      });
    }
    awaitingFields = false;
    await runExecute();
  });

  overlay.destroy = closeModal;

  return {
    el: overlay,
    open: openModal,
    close: closeModal,
    destroy: closeModal,
    // Exposed so app.js can route Alt+V here without needing the DOM node directly.
    isOpen: () => !overlay.classList.contains('hidden'),
  };
}
