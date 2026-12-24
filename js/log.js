import { t } from './i18n.js';
import { updateEpisode, deleteEpisode, getEpisodes, calcEndTime, resolveEndTime } from './store.js';

let onSaved;          // callback to re-render the current view after save
let editingId = null;
let saveSheet = null; // saves the open sheet; also run by tapping outside and Escape

// --- Pill group helper ---
function makePillGroup(name, labels, currentValue) {
  // labels: [{ value, i18nKey }]
  return `
    <div class="pill-group" role="group" aria-label="${t(name)}">
      ${labels.map(({ value, i18nKey }) => `
        <button type="button"
          class="pill pill--${value}"
          data-value="${value}"
          aria-pressed="${currentValue === value ? 'true' : 'false'}">
          ${t(i18nKey)}
        </button>
      `).join('')}
    </div>
  `;
}

function bindPillGroup(group) {
  group.querySelectorAll('.pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const wasPressed = pill.getAttribute('aria-pressed') === 'true';
      group.querySelectorAll('.pill').forEach(p => p.setAttribute('aria-pressed', 'false'));
      // Tapping the already-selected pill deselects back to null (not recorded)
      if (!wasPressed) pill.setAttribute('aria-pressed', 'true');
    });
  });
}

const SEVERITY_LABELS = [
  { value: 'none',     i18nKey: 'log.none' },
  { value: 'mild',     i18nKey: 'log.mild' },
  { value: 'moderate', i18nKey: 'log.moderate' },
  { value: 'severe',   i18nKey: 'log.severe' },
];

// --- Modal open/close ---
function openModal() {
  const modal = document.getElementById('log-modal');
  modal.hidden = false;
  modal.querySelector('#modal-sheet').focus();
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  document.getElementById('log-modal').hidden = true;
  document.body.style.overflow = '';
  // The list may have been redrawn, so find the card again (WCAG 2.4.3)
  const view = document.querySelector('.view.active');
  (view.querySelector(`[data-id="${editingId}"]`) ?? view).focus();
  editingId = null;
  saveSheet = null;
}

// On failure the sheet stays open; the store's error handler has already shown the message.
function closeIfStored(stored, statusKey) {
  if (!stored) return;
  document.getElementById('status-msg').textContent = t(statusKey);
  onSaved?.();
  closeModal();
}

// Converts an ISO string to the YYYY-MM-DDTHH:MM format required by datetime-local inputs.
function toDatetimeLocal(isoString) {
  const d = new Date(isoString);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// --- Render modal content ---
function renderModal(episode) {
  document.getElementById('modal-content').innerHTML = `
    <div style="padding: 0 16px 24px;">
      <div class="sheet-header">
        <button type="button" class="sheet-cancel" id="modal-cancel">${t('log.cancel')}</button>
        <h2 id="log-modal-title" class="sheet-title">${t('log.editTitle')}</h2>
      </div>

      <div class="field" style="flex-direction:column; align-items:flex-start; gap:6px; margin-bottom:24px;">
        <label class="field-label" for="start-time">${t('log.startTime')}</label>
        <input type="datetime-local" id="start-time" class="field-input"
          style="width:100%; text-align:left;"
          value="${toDatetimeLocal(episode.startTime)}" />
      </div>

      <p class="section-label">${t('log.severity')}</p>
      <div id="severity-group">
        ${makePillGroup('log.severity', SEVERITY_LABELS, episode.severity)}
      </div>

      <div style="margin-top: 24px;">
        <button class="btn-primary" id="modal-save">${t('log.save')}</button>
      </div>

      <div class="divider" style="margin-top: 24px;">
        <button id="optional-toggle" aria-expanded="false"
          style="color:var(--color-accent); font-size:0.85rem; font-weight:600; white-space:nowrap;">
          ${t('log.optionalDetails')} ▾
        </button>
      </div>

      <div id="optional-section" hidden>
        <div style="display:flex; flex-direction:column; gap:20px; padding-top:4px;">

          <!-- End time -->
          <div class="field">
            <label class="field-label" for="end-time">${t('log.endTime')}</label>
            <input type="time" id="end-time" class="field-input"
              value="${episode.endTime
                ? new Date(episode.endTime).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit' })
                : ''}" />
          </div>

          <!-- Tinnitus -->
          <div>
            <p class="section-label">${t('log.tinnitus')}</p>
            <div id="tinnitus-group">
              ${makePillGroup('log.tinnitus', SEVERITY_LABELS, episode.tinnitus)}
            </div>
          </div>

          <!-- Ear blocked -->
          <div>
            <p class="section-label">${t('log.earBlocked')}</p>
            <div id="ear-group">
              ${makePillGroup('log.earBlocked', SEVERITY_LABELS, episode.earBlocked)}
            </div>
          </div>

          <!-- Headache -->
          <div>
            <p class="section-label">${t('log.headache')}</p>
            <div id="headache-group">
              ${makePillGroup('log.headache', SEVERITY_LABELS, episode.headache)}
            </div>
          </div>

          <!-- Shoulder ache -->
          <div>
            <p class="section-label">${t('log.shoulderAche')}</p>
            <div id="shoulder-group">
              ${makePillGroup('log.shoulderAche', SEVERITY_LABELS, episode.shoulderAche)}
            </div>
          </div>

          <!-- Fingers & toes cold -->
          <div>
            <p class="section-label">${t('log.coldExtremities')}</p>
            <div id="cold-group">
              ${makePillGroup('log.coldExtremities', SEVERITY_LABELS, episode.coldExtremities)}
            </div>
          </div>

          <!-- Medical readings -->
          <div style="border-top:1px solid var(--color-border); padding-top:16px;">
            <p class="section-label" style="margin-bottom:12px;">${t('log.medicalReadings')}</p>
            <div style="display:flex; flex-direction:column; gap:12px;">
              <div class="field">
                <label class="field-label" for="bp">${t('log.bloodPressure')}</label>
                <input type="text" id="bp" class="field-input"
                  placeholder="${t('log.bpPlaceholder')}"
                  inputmode="text" />
              </div>
              <div class="field">
                <label class="field-label" for="pulse">${t('log.pulse')}</label>
                <input type="number" id="pulse" class="field-input"
                  placeholder="—" value="${episode.pulse ?? ''}" inputmode="numeric" />
              </div>
              <div class="field">
                <label class="field-label" for="temp">${t('log.temperature')}</label>
                <input type="number" id="temp" class="field-input" step="0.1"
                  placeholder="—" value="${episode.temperature ?? ''}" inputmode="decimal" />
              </div>
              <div class="field">
                <label class="field-label" for="air">${t('log.airPressure')}</label>
                <input type="number" id="air" class="field-input"
                  placeholder="—" value="${episode.airPressure ?? ''}" inputmode="numeric" />
              </div>
              <div class="field">
                <label class="field-label" for="humidity">${t('log.humidity')}</label>
                <input type="number" id="humidity" class="field-input"
                  placeholder="—" value="${episode.humidity ?? ''}" inputmode="numeric" />
              </div>
            </div>
          </div>

          <!-- Notes -->
          <div style="border-top:1px solid var(--color-border); padding-top:16px;">
            <label class="section-label" for="notes">${t('log.notes')}</label>
            <textarea id="notes" class="field-input"
              placeholder="${t('log.notesPlaceholder')}"
              style="margin-top:8px;"></textarea>
          </div>

          <button class="btn-primary" id="modal-save-bottom" style="margin-top:8px;">${t('log.save')}</button>

        </div>
      </div>

      <button id="modal-delete"
        style="display:block; width:100%; margin-top:16px; padding:12px;
               color:var(--color-severe); font-size:0.9rem; font-weight:600;
               border:1.5px solid var(--color-severe); border-radius:var(--radius-md);">
        ${t('log.delete')}
      </button>
    </div>
  `;

  // Set as values, never as HTML: a note could contain markup
  document.getElementById('bp').value = episode.bloodPressure ?? '';
  document.getElementById('notes').value = episode.notes ?? '';

  document.querySelectorAll('#modal-content .pill-group').forEach(bindPillGroup);

  // Optional toggle
  document.getElementById('optional-toggle').addEventListener('click', e => {
    const section = document.getElementById('optional-section');
    const isOpen = !section.hidden;
    section.hidden = isOpen;
    e.currentTarget.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
    e.currentTarget.textContent = t('log.optionalDetails') + (isOpen ? ' ▾' : ' ▴');
  });

  const initial = readForm();
  saveSheet = () => {
    const updates = collectChanges(episode, initial, readForm());
    if (Object.keys(updates).length === 0) closeModal();
    else closeIfStored(updateEpisode(episode.id, updates), 'log.episodeUpdated');
  };
  document.getElementById('modal-save').addEventListener('click', saveSheet);
  document.getElementById('modal-save-bottom').addEventListener('click', saveSheet);
  document.getElementById('modal-cancel').addEventListener('click', closeModal);
  document.getElementById('modal-delete').addEventListener('click', () => {
    if (confirm(t('log.confirmDelete'))) closeIfStored(deleteEpisode(episode.id), 'log.episodeDeleted');
  });
}

// Everything on the form as it stands: pills as value or null, inputs as raw text
function readForm() {
  const pill = id => document.querySelector(`#${id} [aria-pressed="true"]`)?.dataset.value ?? null;
  const text = id => document.getElementById(id).value;
  return {
    severity:        pill('severity-group'),
    tinnitus:        pill('tinnitus-group'),
    earBlocked:      pill('ear-group'),
    headache:        pill('headache-group'),
    shoulderAche:    pill('shoulder-group'),
    coldExtremities: pill('cold-group'),
    startTime:       text('start-time'),
    endTime:         text('end-time'),
    bloodPressure:   text('bp'),
    pulse:           text('pulse'),
    temperature:     text('temp'),
    airPressure:     text('air'),
    humidity:        text('humidity'),
    notes:           text('notes'),
  };
}

const NUMBER_FIELDS = ['pulse', 'temperature', 'airPressure', 'humidity'];
const TEXT_FIELDS   = ['bloodPressure', 'notes'];

// Only what the user changed: the form drops a time's seconds, and weather may have
// been stored since the sheet opened.
function collectChanges(episode, initial, current) {
  const updates = {};
  Object.keys(current).filter(key => current[key] !== initial[key]).forEach(key => {
    const value = current[key];
    if (NUMBER_FIELDS.includes(key)) updates[key] = parseFloat(value) || null;
    else if (TEXT_FIELDS.includes(key)) updates[key] = value.trim() || null;
    else updates[key] = value;
  });

  if (updates.startTime) updates.startTime = new Date(updates.startTime).toISOString();
  else delete updates.startTime; // an emptied start time is ignored
  const start = updates.startTime ?? episode.startTime;

  if ('endTime' in updates) {
    updates.endTime = calcEndTime(start, current.endTime);
  } else if (updates.startTime && episode.endTime) {
    // Cleared if the start moved past it; otherwise it keeps its clock time
    updates.endTime = resolveEndTime(start, episode.endTime) && calcEndTime(start, current.endTime);
  }
  return updates;
}

// --- Public API ---
export function initLog(onSavedCallback) {
  onSaved = onSavedCallback;

  // Leaving the sheet saves, so a stray tap never loses work
  document.getElementById('modal-backdrop').addEventListener('click', () => saveSheet());

  // Close on Escape key (WCAG requirement for role="dialog")
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.getElementById('log-modal').hidden) saveSheet();
  });
}

export function openEditLog(id) {
  const episode = getEpisodes().find(e => e.id === id);
  if (!episode) return;
  editingId = id;
  openModal();
  renderModal(episode);
}
