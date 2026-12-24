import { initRouter }           from './router.js';
import { renderHome, isIosBrowserTab } from './home.js';
import { t, getLang, setLang }  from './i18n.js';
import { initLog, openEditLog } from './log.js';
import { renderHistory }        from './history.js';
import { renderDoctor }         from './doctor.js';
import { addEpisode, createEpisode, updateEpisode, setWriteErrorHandler, migrateEpisodes, getEpisodes } from './store.js';
import { fetchAirPressure, initWeather, getCachedPressure, getCachedHumidity } from './weather.js';
import { renderPressureStrip } from './pressure-strip.js';

function showToast(msg, { assertive = false } = {}) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'alert');
  el.textContent = msg;
  document.body.appendChild(el);
  el.offsetHeight; // force layout so transition fires
  el.classList.add('toast--visible');
  setTimeout(() => {
    el.classList.remove('toast--visible');
    el.addEventListener('transitionend', () => el.remove(), { once: true });
  }, 4000);

  if (assertive) {
    // Clear-then-set on next tick forces two DOM mutations, so screen readers
    // re-announce even if the message text is identical to the previous one.
    const region = document.getElementById('alert-msg');
    region.textContent = '';
    setTimeout(() => { region.textContent = msg; }, 0);
  }
}

function currentView() {
  return document.querySelector('.tab.active')?.dataset.view ?? 'home';
}

let logLocked = false;

// One-tap log: saves immediately with timestamp + cached pressure, no modal
function quickLog() {
  // #2 — debounce: held here, not on the button, because saving redraws the button
  if (logLocked) return;
  logLocked = true;
  setTimeout(() => { logLocked = false; }, 1000);

  const episode = createEpisode();
  episode.airPressure = getCachedPressure();
  episode.humidity    = getCachedHumidity();
  if (!addEpisode(episode)) return; // error already shown; never announce it as saved
  document.getElementById('status-msg').textContent = t('log.episodeSaved');
  renderView('home');

  // #6 — target the new card by ID rather than first-in-DOM-order
  document.querySelector(`[data-episode-id="${episode.id}"]`)?.classList.add('episode-card--new');

  // #3 — race guard: skip fresh-fetch update for each field if user edited it before fetch resolved
  const originalPressure = episode.airPressure;
  const originalHumidity = episode.humidity;
  fetchAirPressure().then(airPressure => {
    const current = getEpisodes().find(e => e.id === episode.id);
    if (!current) return; // episode was deleted before fetch resolved
    const updates = {};
    if (airPressure !== null && Object.is(current.airPressure, originalPressure)) updates.airPressure = airPressure;
    const humidity = getCachedHumidity(); // updated as side effect of fetchAirPressure
    if (humidity !== null && Object.is(current.humidity, originalHumidity)) updates.humidity = humidity;
    if (!Object.keys(updates).length) return;
    updateEpisode(episode.id, updates);
    if (currentView() === 'home') renderView('home');
  }).catch(() => {});
}

function renderView(view) {
  const strip = document.getElementById('pressure-strip');
  switch (view) {
    case 'home':
      renderHome(quickLog, openEditLog);
      renderPressureStrip(); // shows sparkline when data available, loading state otherwise
      break;
    case 'history':
      renderHistory(openEditLog);
      strip.hidden = true;
      break;
    case 'doctor':
      renderDoctor();
      strip.hidden = true;
      break;
  }
}

function updateStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
}

function initLangToggle() {
  const btn = document.getElementById('lang-toggle');
  function updateBtn() {
    btn.textContent = getLang() === 'en' ? '日本語' : 'EN';
    btn.setAttribute('aria-label',
      getLang() === 'en' ? 'Switch to Japanese' : 'Switch to English');
  }
  updateBtn();
  btn.addEventListener('click', () => {
    setLang(getLang() === 'en' ? 'ja' : 'en');
    updateBtn();
    updateStaticI18n();
    renderView(currentView());
  });
}

// Helps decide whether export/import is worth building. Fathom can't rename events, so
// never edit the name. Waits for load because the Fathom script arrives after DOMContentLoaded.
window.addEventListener('load', () => {
  if (window.fathom && isIosBrowserTab() && getEpisodes().length > 0) {
    window.fathom.trackEvent('Open: iOS tab with entries');
  }
});

document.addEventListener('DOMContentLoaded', () => {
  migrateEpisodes();
  initWeather().then(() => {
    if (currentView() === 'home') renderPressureStrip();
  });
  setWriteErrorHandler(() => showToast(t('store.writeError'), { assertive: true }));
  updateStaticI18n();
  initLog(() => {
    // re-render current view after save/delete
    renderView(currentView());
  });
  initRouter(renderView);
  initLangToggle();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(err => {
      console.warn('Service worker registration failed:', err);
    });
  }
});
