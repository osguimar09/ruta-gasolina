/**
 * Controlador principal de RutaGasolina.
 * Modelo humano: dinero real en € (repostaje + combustible del desvío) por un lado,
 * y tiempo total de parada (desvío con tráfico + ~5 min repostaje) con límite máximo
 * configurable y alertas claras por otro.
 */

import {
  fetchRoute,
  geocodeSpain,
  loadStations,
  mapWithConcurrency,
  reverseGeocode,
} from './api.js';
import { RouteMap } from './map.js';
import {
  FUEL_TYPES,
  evaluateStation,
  rankEvaluatedStations,
  selectCorridorCandidates,
} from './optimizer.js';
import {
  DEFAULT_TANK_CONFIG,
  applyNeedleCheckIn,
  applyRefuel,
  buildRefuelIcs,
  estimateTankState,
  toIsoDate,
} from './tank.js';
import {
  AGENDA_CONNECT_URL,
  fetchAgendaWorkdays,
  upsertRefuelTaskInAgenda,
} from './agenda-sync.js';

const STORAGE_KEY = 'ruta_gasolina_prefs_v2';
const TANK_STORAGE_KEY = 'ruta_gasolina_tank_v1';
const AGENDA_TOKEN_KEY = 'ruta_gasolina_agenda_token_v1';
const AGENDA_DAYS_CACHE_KEY = 'ruta_gasolina_agenda_days_v1';
const MAX_DISPLAY_RESULTS = 5;

const state = {
  stations: [],
  stationsUpdatedAt: '',
  stationsSource: '',
  origin: null,
  destination: null,
  fuelType: 'diesel',
  liters: 45,
  consumptionL100: 6.5,
  maxTimeMin: 20,
  trafficMode: 'auto',
  maxDetourKm: 8,
  tomtomKey: '',
  lastBaseRoute: null,
  lastViaCandidates: [],
  ranked: [],
  summary: null,
  selectedStationId: null,
};

const el = {
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  btnRefreshPrices: document.getElementById('btn-refresh-prices'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  settingsDialog: document.getElementById('settings-dialog'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  inputTomtomKey: document.getElementById('input-tomtom-key'),
  btnSaveTomtom: document.getElementById('btn-save-tomtom'),
  btnClearTomtom: document.getElementById('btn-clear-tomtom'),

  tabRoute: document.getElementById('tab-route'),
  tabTank: document.getElementById('tab-tank'),
  tabTankPill: document.getElementById('tab-tank-pill'),
  viewRoute: document.getElementById('view-route'),
  viewTank: document.getElementById('view-tank'),

  form: document.getElementById('route-form'),
  inputOrigin: document.getElementById('input-origin'),
  inputDestination: document.getElementById('input-destination'),
  suggestionsOrigin: document.getElementById('suggestions-origin'),
  suggestionsDestination: document.getElementById('suggestions-destination'),
  btnMyLocation: document.getElementById('btn-my-location'),
  btnSwap: document.getElementById('btn-swap'),
  fuelChips: document.querySelectorAll('.fuel-chip'),

  sliderMaxTime: document.getElementById('slider-max-time'),
  valMaxTime: document.getElementById('val-max-time'),
  minPills: document.querySelectorAll('.min-pill'),
  sliderLiters: document.getElementById('slider-liters'),
  sliderConsumption: document.getElementById('slider-consumption'),
  valLiters: document.getElementById('val-liters'),
  valConsumption: document.getElementById('val-consumption'),
  paramsSummary: document.getElementById('params-summary'),
  selectTraffic: document.getElementById('select-traffic'),
  selectCorridor: document.getElementById('select-corridor'),

  trafficModeBar: document.getElementById('traffic-mode-bar'),
  trafficModeText: document.getElementById('traffic-mode-text'),
  btnActivateLiveTraffic: document.getElementById('btn-activate-live-traffic'),

  btnCalculate: document.getElementById('btn-calculate'),
  btnCalculateText: document.getElementById('btn-calculate-text'),
  errorBanner: document.getElementById('error-banner'),
  emptyState: document.getElementById('empty-state'),
  resultsSection: document.getElementById('results-section'),
  routeMetaBar: document.getElementById('route-meta-bar'),
  winnerBanner: document.getElementById('winner-banner'),
  resultsCount: document.getElementById('results-count'),
  stationList: document.getElementById('station-list'),
  mapLegend: document.getElementById('map-legend'),
  presetChips: document.querySelectorAll('.preset-chip'),
};

const PRESET_PLACES = {
  ford: {
    lat: 39.318731,
    lon: -0.415178,
    shortLabel: 'Factoría Ford, Almussafes',
    label: 'Factoría Ford, Almussafes, Valencia',
  },
  borboto: {
    lat: 39.515918,
    lon: -0.390738,
    shortLabel: 'Borbotó, Valencia',
    label: 'Borbotó, Pobles del Nord, Valencia',
  },
  moncada: {
    lat: 39.545048,
    lon: -0.394102,
    shortLabel: 'Moncada, Valencia',
    label: 'Moncada, Valencia',
  },
  upv: {
    lat: 39.480852,
    lon: -0.342031,
    shortLabel: 'UPV · Camí de Vera, Valencia',
    label: 'Universitat Politècnica de València, Camí de Vera, Valencia',
  },
};

const PRESET_ROUTES = {
  'ford-borboto': { origin: PRESET_PLACES.ford, destination: PRESET_PLACES.borboto },
  'ford-moncada': { origin: PRESET_PLACES.ford, destination: PRESET_PLACES.moncada },
  'ford-upv': { origin: PRESET_PLACES.ford, destination: PRESET_PLACES.upv },
};

const routeMap = new RouteMap('map', (stationId) => {
  selectStation(stationId, true);
});

// --- Pestañas ---
function switchTab(tab) {
  const isRoute = tab === 'route';
  el.tabRoute.classList.toggle('active', isRoute);
  el.tabTank.classList.toggle('active', !isRoute);
  el.tabRoute.setAttribute('aria-selected', String(isRoute));
  el.tabTank.setAttribute('aria-selected', String(!isRoute));
  el.viewRoute.hidden = !isRoute;
  el.viewTank.hidden = isRoute;
  const body = document.querySelector('.panel-body');
  if (body) body.scrollTop = 0;
}

el.tabRoute.addEventListener('click', () => switchTab('route'));
el.tabTank.addEventListener('click', () => switchTab('tank'));

// --- Preferencias ---
function loadPrefs() {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ||
      localStorage.getItem('ruta_gasolina_prefs_v1');
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.fuelType && FUEL_TYPES[saved.fuelType]) state.fuelType = saved.fuelType;
    if (typeof saved.liters === 'number') state.liters = saved.liters;
    if (typeof saved.consumptionL100 === 'number') state.consumptionL100 = saved.consumptionL100;
    if (typeof saved.maxTimeMin === 'number') state.maxTimeMin = saved.maxTimeMin;
    if (saved.trafficMode) state.trafficMode = saved.trafficMode;
    if (typeof saved.maxDetourKm === 'number') state.maxDetourKm = saved.maxDetourKm;
    if (typeof saved.tomtomKey === 'string') state.tomtomKey = saved.tomtomKey;
  } catch {
    // Ignorar
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        fuelType: state.fuelType,
        liters: state.liters,
        consumptionL100: state.consumptionL100,
        maxTimeMin: state.maxTimeMin,
        trafficMode: state.trafficMode,
        maxDetourKm: state.maxDetourKm,
        tomtomKey: state.tomtomKey,
      })
    );
  } catch {
    // Ignorar
  }
}

function syncControlsFromState() {
  el.sliderMaxTime.value = String(state.maxTimeMin);
  el.sliderLiters.value = String(state.liters);
  el.sliderConsumption.value = String(state.consumptionL100);
  el.selectTraffic.value = state.trafficMode;
  el.selectCorridor.value = String(state.maxDetourKm);
  el.inputTomtomKey.value = state.tomtomKey;

  el.fuelChips.forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.fuel === state.fuelType);
  });

  updateSliderLabels();
  updateTrafficModeBanner();
}

function updateSliderLabels() {
  el.valMaxTime.textContent = `${state.maxTimeMin} min`;
  el.valLiters.textContent = `${state.liters} L`;
  el.valConsumption.textContent = `${state.consumptionL100.toFixed(1).replace('.', ',')} L/100`;
  el.paramsSummary.textContent = `${state.liters} L · ${state.consumptionL100
    .toFixed(1)
    .replace('.', ',')} L/100 · ${state.maxDetourKm} km`;

  el.minPills.forEach((p) => {
    p.classList.toggle('active', Number(p.dataset.min) === state.maxTimeMin);
  });
}

function updateTrafficModeBanner() {
  if (state.tomtomKey && state.tomtomKey.trim().length > 8) {
    el.trafficModeBar.classList.add('is-live');
    el.trafficModeText.textContent = 'Tráfico en directo activo (TomTom)';
    el.btnActivateLiveTraffic.textContent = 'Cambiar clave';
  } else {
    el.trafficModeBar.classList.remove('is-live');
    el.trafficModeText.textContent = 'Tráfico estimado por hora (sin clave TomTom)';
    el.btnActivateLiveTraffic.textContent = 'Activar tráfico real gratis →';
  }
}

// --- Carga de precios MITECO ---
function setStatus(kind, text) {
  el.statusDot.className = `status-dot ${kind}`;
  el.statusText.textContent = text;
}

async function initStations(forceRefresh = false) {
  el.btnRefreshPrices.classList.add('is-spinning');
  setStatus('', forceRefresh ? 'Actualizando MITECO…' : 'Cargando precios MITECO…');

  try {
    const res = await loadStations(forceRefresh);
    state.stations = res.stations;
    state.stationsUpdatedAt = res.updatedAt;
    state.stationsSource = res.source;

    if (res.source === 'miteco-live' || res.source === 'miteco-cache') {
      setStatus('ok', `MITECO · ${res.stations.length.toLocaleString('es-ES')} estaciones`);
    } else if (res.source === 'github-snapshot') {
      setStatus('ok', `MITECO sync · ${res.stations.length.toLocaleString('es-ES')} estaciones`);
    } else {
      setStatus('warn', `Respaldo (${res.stations.length} est.) · pulsa ↻`);
    }
  } catch (err) {
    setStatus('error', err.message || 'Error al cargar precios');
  } finally {
    el.btnRefreshPrices.classList.remove('is-spinning');
  }
}

// --- Autocompletado ---
function setupAutocomplete(inputEl, listEl, onPick) {
  let timer = null;
  inputEl.addEventListener('input', () => {
    onPick(null);
    clearTimeout(timer);
    const q = inputEl.value.trim();
    if (q.length < 3) {
      listEl.hidden = true;
      listEl.innerHTML = '';
      return;
    }

    timer = setTimeout(async () => {
      try {
        const items = await geocodeSpain(q);
        if (!items.length) {
          listEl.hidden = true;
          return;
        }
        listEl.innerHTML = '';
        for (const item of items) {
          const li = document.createElement('li');
          li.textContent = item.shortLabel;
          li.tabIndex = 0;
          li.addEventListener('mousedown', (e) => {
            e.preventDefault();
            inputEl.value = item.shortLabel;
            onPick(item);
            listEl.hidden = true;
          });
          listEl.appendChild(li);
        }
        listEl.hidden = false;
      } catch {
        listEl.hidden = true;
      }
    }, 300);
  });

  inputEl.addEventListener('blur', () => {
    setTimeout(() => {
      listEl.hidden = true;
    }, 160);
  });
}

setupAutocomplete(el.inputOrigin, el.suggestionsOrigin, (place) => {
  state.origin = place;
});
setupAutocomplete(el.inputDestination, el.suggestionsDestination, (place) => {
  state.destination = place;
});

// --- Geolocalización ---
el.btnMyLocation.addEventListener('click', () => {
  if (!navigator.geolocation) {
    showError('Tu navegador no soporta geolocalización.');
    return;
  }
  el.inputOrigin.value = 'Obteniendo ubicación…';
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      const shortLabel = await reverseGeocode(lat, lon);
      state.origin = { lat, lon, shortLabel, label: shortLabel };
      el.inputOrigin.value = shortLabel;
    },
    () => {
      el.inputOrigin.value = '';
      showError('No se pudo obtener tu ubicación.');
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
});

// --- Intercambiar A <-> B ---
el.btnSwap.addEventListener('click', () => {
  const tmpPlace = state.origin;
  state.origin = state.destination;
  state.destination = tmpPlace;

  const tmpText = el.inputOrigin.value;
  el.inputOrigin.value = el.inputDestination.value;
  el.inputDestination.value = tmpText;
});

// --- Combustible ---
el.fuelChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    state.fuelType = chip.dataset.fuel;
    el.fuelChips.forEach((c) => c.classList.toggle('active', c === chip));
    savePrefs();
    if (state.origin && state.destination && state.lastBaseRoute) {
      runSearch();
    }
  });
});

// --- Sliders reactivos ---
function handleParamChange() {
  state.maxTimeMin = Number(el.sliderMaxTime.value);
  state.liters = Number(el.sliderLiters.value);
  state.consumptionL100 = Number(el.sliderConsumption.value);
  state.trafficMode = el.selectTraffic.value;
  updateSliderLabels();
  savePrefs();

  if (state.lastBaseRoute && state.lastViaCandidates.length > 0) {
    recomputeRankingAndRender();
  }
}

el.sliderMaxTime.addEventListener('input', handleParamChange);
el.sliderLiters.addEventListener('input', handleParamChange);
el.sliderConsumption.addEventListener('input', handleParamChange);
el.selectTraffic.addEventListener('change', handleParamChange);

el.minPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    el.sliderMaxTime.value = pill.dataset.min;
    handleParamChange();
  });
});

el.selectCorridor.addEventListener('change', () => {
  state.maxDetourKm = Number(el.selectCorridor.value);
  updateSliderLabels();
  savePrefs();
  if (state.origin && state.destination && state.lastBaseRoute) {
    runSearch();
  }
});

// --- Rutas habituales predefinidas (1 toque con coordenadas exactas) ---
el.presetChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    const preset = PRESET_ROUTES[chip.dataset.preset];
    if (!preset) return;
    el.presetChips.forEach((c) => c.classList.toggle('active', c === chip));
    state.origin = { ...preset.origin };
    state.destination = { ...preset.destination };
    el.inputOrigin.value = preset.origin.shortLabel;
    el.inputDestination.value = preset.destination.shortLabel;
    runSearch();
  });
});

// --- Ajustes TomTom ---
el.btnRefreshPrices.addEventListener('click', () => initStations(true));
el.btnOpenSettings.addEventListener('click', () => el.settingsDialog.showModal());
el.btnActivateLiveTraffic.addEventListener('click', () => el.settingsDialog.showModal());
el.btnCloseSettings.addEventListener('click', () => el.settingsDialog.close());

el.btnSaveTomtom.addEventListener('click', () => {
  state.tomtomKey = el.inputTomtomKey.value.trim();
  savePrefs();
  updateTrafficModeBanner();
  el.settingsDialog.close();
  if (state.origin && state.destination && state.lastBaseRoute) {
    runSearch();
  }
});

el.btnClearTomtom.addEventListener('click', () => {
  state.tomtomKey = '';
  el.inputTomtomKey.value = '';
  savePrefs();
  updateTrafficModeBanner();
  el.settingsDialog.close();
});

// --- Búsqueda principal ---
el.form.addEventListener('submit', (e) => {
  e.preventDefault();
  runSearch();
});

function showError(msg) {
  el.errorBanner.textContent = msg;
  el.errorBanner.hidden = false;
}

function clearError() {
  el.errorBanner.hidden = true;
  el.errorBanner.textContent = '';
}

function setLoading(loading, text = 'Encontrar mejor gasolinera') {
  el.btnCalculate.disabled = loading;
  el.btnCalculateText.textContent = text;
}

async function resolveEndpoint(currentPlace, inputText, label) {
  if (currentPlace && currentPlace.shortLabel === inputText.trim()) {
    return currentPlace;
  }
  const results = await geocodeSpain(inputText);
  if (!results.length) {
    throw new Error(`No hemos encontrado "${inputText}" (${label}) en España.`);
  }
  return results[0];
}

async function runSearch() {
  clearError();
  const originText = el.inputOrigin.value.trim();
  const destText = el.inputDestination.value.trim();

  if (!originText || !destText) {
    showError('Introduce un origen y un destino.');
    return;
  }

  if (state.stations.length === 0) {
    setLoading(true, 'Cargando precios…');
    await initStations(false);
    if (state.stations.length === 0) {
      setLoading(false);
      showError('No hay datos de gasolineras cargados.');
      return;
    }
  }

  try {
    setLoading(true, 'Localizando origen y destino…');
    const [origin, destination] = await Promise.all([
      resolveEndpoint(state.origin, originText, 'Origen'),
      resolveEndpoint(state.destination, destText, 'Destino'),
    ]);
    state.origin = origin;
    state.destination = destination;
    el.inputOrigin.value = origin.shortLabel;
    el.inputDestination.value = destination.shortLabel;

    setLoading(true, 'Calculando ruta directa…');
    const baseRoute = await fetchRoute(
      [
        [origin.lat, origin.lon],
        [destination.lat, destination.lon],
      ],
      { tomtomKey: state.tomtomKey, withGeometry: true }
    );

    setLoading(true, 'Buscando gasolineras en ruta…');
    const candidates = selectCorridorCandidates(state.stations, baseRoute.geometry, {
      fuelType: state.fuelType,
      maxDetourKm: state.maxDetourKm,
      liters: state.liters,
      consumptionL100: state.consumptionL100,
      maxCandidates: 12,
    });

    if (candidates.length === 0) {
      throw new Error(
        `No hay gasolineras con ${FUEL_TYPES[state.fuelType].label} a menos de ${state.maxDetourKm} km de esta ruta.`
      );
    }

    setLoading(true, `Evaluando desvío y tráfico (${candidates.length})…`);
    const viaResults = await mapWithConcurrency(candidates, 3, async (st) => {
      try {
        const viaRoute = await fetchRoute(
          [
            [origin.lat, origin.lon],
            [st.lat, st.lon],
            [destination.lat, destination.lon],
          ],
          { tomtomKey: state.tomtomKey, withGeometry: true }
        );
        return { station: st, viaRoute };
      } catch {
        return null;
      }
    });

    const validVia = viaResults.filter(Boolean);
    if (validVia.length === 0) {
      throw new Error('No se pudo calcular el desvío por carretera.');
    }

    state.lastBaseRoute = baseRoute;
    state.lastViaCandidates = validVia;
    state.selectedStationId = null;

    recomputeRankingAndRender();
  } catch (err) {
    showError(err.message || 'Error al calcular la ruta.');
  } finally {
    setLoading(false);
  }
}

function recomputeRankingAndRender() {
  const now = new Date();
  const evaluated = state.lastViaCandidates.map(({ station, viaRoute }) =>
    evaluateStation(station, state.lastBaseRoute, viaRoute, {
      liters: state.liters,
      consumptionL100: state.consumptionL100,
      maxTimeMin: state.maxTimeMin,
      trafficMode: state.trafficMode,
      now,
    })
  );

  const { ranked, summary } = rankEvaluatedStations(evaluated);
  state.ranked = ranked.slice(0, MAX_DISPLAY_RESULTS);
  state.summary = summary;

  if (!state.selectedStationId || !ranked.some((s) => s.id === state.selectedStationId)) {
    state.selectedStationId = ranked[0]?.id || null;
  }

  renderResults();
}

function buildGoogleMapsUrl(station) {
  const origin = `${state.origin.lat},${state.origin.lon}`;
  const dest = `${state.destination.lat},${state.destination.lon}`;
  const wp = `${station.lat},${station.lon}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(
    origin
  )}&waypoints=${encodeURIComponent(wp)}&destination=${encodeURIComponent(
    dest
  )}&travelmode=driving`;
}

function buildWazeUrl(station) {
  return `https://waze.com/ul?ll=${station.lat},${station.lon}&navigate=yes`;
}

function formatEur(n) {
  return `${n.toFixed(2).replace('.', ',')} €`;
}

function formatPrice(n) {
  return `${n.toFixed(3).replace('.', ',')} €/L`;
}

function formatMin(min) {
  const rounded = Math.round(min);
  if (rounded < 60) return `${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return `${h} h ${m} min`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderWinnerBanner(selected) {
  const isWinner = selected.rank === 1;
  const fuelShort = FUEL_TYPES[state.fuelType].short;
  const kicker = isWinner
    ? `Recomendada #1 · ${fuelShort}`
    : `Seleccionada #${selected.rank} · ${fuelShort}`;

  let badgeText = '';
  let reasonText = '';

  if (isWinner) {
    if (selected.id !== state.summary.fastestId && state.summary.savingsVsFastestEur >= 0.5) {
      badgeText = `Ahorras ${formatEur(state.summary.savingsVsFastestEur)}`;
    } else if (state.summary.savingsVsAvgEur >= 0.1) {
      badgeText = `Ahorras ${formatEur(state.summary.savingsVsAvgEur)} vs media`;
    } else {
      badgeText = `${Math.round(selected.totalStopTimeMin)} min parada`;
    }
    reasonText = state.summary.reason;
  } else {
    badgeText = `${formatEur(selected.totalMoneyCostEur)} · ${Math.round(selected.totalStopTimeMin)} min`;
    const diffEurText =
      selected.diffFromWinnerEur > 0.005
        ? `+${formatEur(selected.diffFromWinnerEur)}`
        : selected.diffFromWinnerEur < -0.005
        ? `${formatEur(selected.diffFromWinnerEur)}`
        : 'mismo coste';
    const diffMinText =
      selected.extraMinVsWinner > 0
        ? `+${selected.extraMinVsWinner} min`
        : selected.extraMinVsWinner < 0
        ? `${selected.extraMinVsWinner} min`
        : 'mismo tiempo';
    const addr = selected.municipality
      ? `${selected.address}, ${selected.municipality}`
      : selected.address;
    reasonText = `${diffEurText} y ${diffMinText} frente a #1 · Desvío +${selected.extraDistanceKm
      .toFixed(1)
      .replace('.', ',')} km (${addr}).`;
  }

  el.winnerBanner.innerHTML = `
    <div class="winner-top">
      <div>
        <div class="winner-kicker">${escapeHtml(kicker)}</div>
        <h3 class="winner-title">${escapeHtml(selected.brand)} · ${formatPrice(selected.price)}</h3>
      </div>
      <span class="winner-savings">${escapeHtml(badgeText)}</span>
    </div>
    <p class="winner-reason">${escapeHtml(reasonText)}</p>
    <div class="nav-actions">
      <a class="nav-btn nav-btn-primary" href="${buildGoogleMapsUrl(
        selected
      )}" target="_blank" rel="noopener noreferrer">
        Ir en Google Maps (A → Parada → B)
      </a>
      <a class="nav-btn nav-btn-secondary" href="${buildWazeUrl(
        selected
      )}" target="_blank" rel="noopener noreferrer">
        Waze
      </a>
    </div>
  `;
}

function renderResults() {
  el.emptyState.hidden = true;
  el.resultsSection.hidden = false;
  el.mapLegend.hidden = false;

  const base = state.lastBaseRoute;
  const winner = state.ranked[0];
  const selected =
    state.ranked.find((s) => s.id === state.selectedStationId) || winner;

  const trafficBadge = base.isLiveTraffic
    ? 'Tráfico en vivo (TomTom)'
    : `Tráfico: ${winner.trafficLabel}`;

  el.routeMetaBar.innerHTML = `
    <span>Directa: <strong>${base.distanceKm.toFixed(1).replace('.', ',')} km</strong> · <strong>${formatMin(
    base.durationMin
  )}</strong></span>
    <span>${escapeHtml(trafficBadge)}</span>
  `;

  renderWinnerBanner(selected);

  const topWithinLimit = state.ranked.filter((s) => !s.exceedsMaxTime).length;
  el.resultsCount.textContent = `Top ${state.ranked.length} (${topWithinLimit} en tiempo) · ${state.summary.evaluatedCount} evaluadas`;

  el.stationList.innerHTML = state.ranked
    .map((st) => {
      const isSelected = st.id === selected.id;
      const isWinner = st.rank === 1;
      const stopMin = Math.round(st.totalStopTimeMin);
      const detourMin = Math.max(0, Math.round(st.detourDriveMin));

      const timeClass = st.exceedsMaxTime
        ? 'is-over'
        : stopMin >= state.maxTimeMin - 3
        ? 'is-warn'
        : '';

      let alertHtml = '';
      if (st.highValueFlex) {
        alertHtml = `
          <div class="time-alert-box" style="background:var(--brand-tint);border-color:var(--brand-tint-line);color:var(--green-ink)">
            💰 Pasa ${st.overLimitMin} min de tu límite, pero ahorras ${formatEur(
          st.savingsVsFastestEur
        )} reales (+${st.extraMinVsFastest} min vs la más rápida).
          </div>
        `;
      } else if (st.exceedsMaxTime) {
        const extraOverWinner = Math.max(1, st.extraMinVsWinner);
        const cheaperNote =
          st.diffFromWinnerEur < -0.05
            ? ` para ahorrar solo ${formatEur(Math.abs(st.diffFromWinnerEur))} reales`
            : '';
        alertHtml = `
          <div class="time-alert-box">
            ⚠ Supera tu límite de ${state.maxTimeMin} min: te cuesta +${extraOverWinner} min más que #1${cheaperNote}.
          </div>
        `;
      } else if (!isWinner && st.extraMinVsWinner < -2) {
        alertHtml = `
          <div class="time-alert-box" style="background:var(--brand-tint);border-color:var(--brand-tint-line);color:var(--green-ink)">
            ⚡ Te ahorra ${Math.abs(st.extraMinVsWinner)} min frente a #1 por +${formatEur(st.diffFromWinnerEur)}.
          </div>
        `;
      }

      const moneyDiffText = isWinner
        ? st.highValueFlex
          ? 'Compensa por ahorro'
          : st.exceedsMaxTime
          ? 'Más rentable'
          : 'Mejor en tu límite'
        : st.diffFromWinnerEur > 0
        ? `+${formatEur(st.diffFromWinnerEur)} vs #1`
        : `${formatEur(st.diffFromWinnerEur)} vs #1`;

      return `
        <article class="station-card ${isSelected ? 'is-selected' : ''} ${
        st.exceedsMaxTime ? 'is-over-limit' : ''
      }" data-station-id="${escapeHtml(st.id)}" tabindex="0">
          <div class="station-top">
            <div class="station-id">
              <span class="rank-dot ${isWinner ? 'is-winner' : ''}">#${st.rank}</span>
              <div style="min-width:0">
                <h3 class="station-brand">${escapeHtml(st.brand)}</h3>
                <p class="station-addr">${escapeHtml(st.address)}${
        st.municipality ? `, ${escapeHtml(st.municipality)}` : ''
      }</p>
              </div>
            </div>
            <div class="station-numbers">
              <div class="money-hero">${formatEur(st.totalMoneyCostEur)}</div>
              <span class="time-badge ${timeClass}">⏱ ${stopMin} min</span>
            </div>
          </div>

          <div class="station-metrics">
            <div class="metric-box">
              <span class="metric-label">Dinero real (${state.liters} L + desvío)</span>
              <span class="metric-val">${formatPrice(st.price)} · +${formatEur(st.detourFuelCostEur)}</span>
            </div>
            <div class="metric-box">
              <span class="metric-label">Desvío real (+5 min repostar)</span>
              <span class="metric-val">+${st.extraDistanceKm.toFixed(1).replace('.', ',')} km · +${detourMin} min</span>
            </div>
          </div>

          ${alertHtml}

          <div class="station-foot">
            <span class="tag-pill ${st.trafficLevel}">${escapeHtml(st.trafficLabel)}</span>
            <span>${escapeHtml(moneyDiffText)}</span>
          </div>
        </article>
      `;
    })
    .join('');

  el.stationList.querySelectorAll('.station-card').forEach((card) => {
    const id = card.dataset.stationId;
    card.addEventListener('click', () => selectStation(id, false));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectStation(id, false);
      }
    });
  });

  routeMap.renderResults({
    origin: state.origin,
    destination: state.destination,
    baseGeometry: state.lastBaseRoute.geometry,
    rankedStations: state.ranked,
    selectedId: selected.id,
  });
}

function selectStation(stationId, scrollToCard) {
  state.selectedStationId = stationId;
  routeMap.highlightStation(stationId, state.ranked);

  el.stationList.querySelectorAll('.station-card').forEach((card) => {
    const active = card.dataset.stationId === stationId;
    card.classList.toggle('is-selected', active);
    if (active && scrollToCard) {
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });

  const selected = state.ranked.find((s) => s.id === stationId);
  if (selected) {
    renderWinnerBanner(selected);
  }
}

// --- Estimador automático del depósito (Peugeot 308) + Sincronización Agenda Óscar ---
const tankEl = {
  pctLabel: document.getElementById('tank-pct-label'),
  litersLabel: document.getElementById('tank-liters-label'),
  nextDate: document.getElementById('tank-next-date'),
  barFill: document.getElementById('tank-bar-fill'),
  daysLeft: document.getElementById('tank-days-left'),
  btnCheckIn: document.getElementById('btn-tank-checkin'),
  btnRefuel: document.getElementById('btn-tank-refuel'),
  btnAgenda: document.getElementById('btn-tank-agenda'),
  btnIcs: document.getElementById('btn-tank-ics'),
  agendaStatus: document.getElementById('tank-agenda-status'),
  agendaMsg: document.getElementById('tank-agenda-msg'),
  checkInPrompt: document.getElementById('tank-checkin-prompt'),
  btnDismissCheckIn: document.getElementById('btn-dismiss-checkin'),
  needleChips: document.querySelectorAll('.needle-chip'),
  refuelForm: document.getElementById('tank-refuel-form'),
  refuelEuros: document.getElementById('refuel-euros'),
  refuelPrice: document.getElementById('refuel-price'),
  refuelPct: document.getElementById('refuel-pct'),
  btnCancelRefuel: document.getElementById('btn-cancel-refuel'),
};

let tankConfig = { ...DEFAULT_TANK_CONFIG };
let agendaToken = '';
let agendaDaysCache = null;
let checkInDismissedThisSession = false;

function loadTankAndAgenda() {
  try {
    const raw = localStorage.getItem(TANK_STORAGE_KEY);
    if (raw) tankConfig = { ...DEFAULT_TANK_CONFIG, ...JSON.parse(raw) };
  } catch {
    tankConfig = { ...DEFAULT_TANK_CONFIG };
  }

  try {
    agendaToken = localStorage.getItem(AGENDA_TOKEN_KEY) || '';
    const cachedDays = localStorage.getItem(AGENDA_DAYS_CACHE_KEY);
    if (cachedDays) agendaDaysCache = JSON.parse(cachedDays);
  } catch {
    agendaToken = '';
    agendaDaysCache = null;
  }

  if (window.location.hash && window.location.hash.includes('agenda_token=')) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const incoming = (hashParams.get('agenda_token') || '').trim();
    if (incoming) {
      agendaToken = incoming;
      try {
        localStorage.setItem(AGENDA_TOKEN_KEY, agendaToken);
      } catch {
        // Ignorar
      }
      history.replaceState(null, '', window.location.pathname + window.location.search);
      return true;
    }
  }
  return false;
}

function saveTankConfig() {
  try {
    localStorage.setItem(TANK_STORAGE_KEY, JSON.stringify(tankConfig));
  } catch {
    // Ignorar
  }
}

function setAgendaStatus(kind, text) {
  tankEl.agendaStatus.className = `tank-agenda-status ${kind || ''}`.trim();
  tankEl.agendaMsg.textContent = text;
}

function formatShortEsDate(date) {
  return date.toLocaleDateString('es-ES', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function renderTankWidget() {
  const daysMap = agendaDaysCache?.daysMap || null;
  const est = estimateTankState(tankConfig, new Date(), daysMap);

  el.tabTankPill.textContent = `${est.estimatedPct}%`;
  tankEl.pctLabel.textContent = `~${est.estimatedPct} %`;
  tankEl.litersLabel.textContent = `${Math.round(est.estimatedLiters)} L estimados`;
  tankEl.nextDate.textContent =
    est.workdaysRemaining <= 0 ? 'Hoy / Mañana' : formatShortEsDate(est.nextRefuelDate);

  tankEl.barFill.style.width = `${Math.max(4, Math.min(100, est.estimatedPct))}%`;
  tankEl.barFill.className = `tank-gauge-fill ${est.statusLevel}`;

  const rateText = est.litersPerWorkday.toFixed(2).replace('.', ',');
  const otherHome = est.currentHome === 'Borbotó' ? 'Moncada' : 'Borbotó';
  const otherRateText = (est.litersPerWorkdayByHome?.[otherHome] || est.litersPerWorkday)
    .toFixed(2)
    .replace('.', ',');
  tankEl.daysLeft.textContent =
    est.workdaysRemaining <= 0
      ? `En ${est.currentHome} · Conviene repostar ya (${rateText} L/día · ${otherHome} ${otherRateText})`
      : `En ${est.currentHome} · Quedan ~${est.workdaysRemaining} días laborales (${rateText} L/día · ${otherHome} ${otherRateText})`;

  const activeHomePreset = est.currentHome === 'Borbotó' ? 'ford-borboto' : 'ford-moncada';
  el.presetChips.forEach((chip) => {
    const key = chip.dataset.preset;
    if (key === 'ford-borboto') {
      chip.textContent = key === activeHomePreset ? 'Ford → Borbotó · hoy' : 'Ford → Borbotó';
    } else if (key === 'ford-moncada') {
      chip.textContent = key === activeHomePreset ? 'Ford → Moncada · hoy' : 'Ford → Moncada';
    }
  });

  tankEl.btnAgenda.textContent = agendaToken
    ? 'Sincronizar con Agenda Óscar'
    : 'Conectar con Agenda Óscar';

  const skippedNote =
    est.skippedWeekdays.length > 0
      ? ` · Saltando ${est.skippedWeekdays
          .slice(0, 2)
          .map((s) => `${s.iso.slice(8, 10)}/${s.iso.slice(5, 7)} (${s.reason})`)
          .join(', ')}`
      : '';

  if (est.usingAgendaCalendar) {
    setAgendaStatus('ok', `Usando días y casa (${est.currentHome}) de Agenda Óscar${skippedNote}`);
  } else if (agendaToken) {
    setAgendaStatus('', `Agenda conectada (${est.currentHome}). Pulsa el botón para sincronizar.${skippedNote}`);
  } else {
    setAgendaStatus('', `Calendario Ford + rotación (${est.currentHome})${skippedNote}. Conecta tu Agenda para sincronizar.`);
  }

  if (est.needsCheckIn && !checkInDismissedThisSession && tankEl.refuelForm.hidden) {
    tankEl.checkInPrompt.hidden = false;
  }
}

async function syncWithAgenda() {
  if (!agendaToken) {
    window.open(AGENDA_CONNECT_URL, '_blank', 'noopener');
    setAgendaStatus('', 'Abre Agenda Óscar, inicia sesión y pulsa «Conectar RutaGasolina en 1 clic».');
    return;
  }

  tankEl.btnAgenda.disabled = true;
  tankEl.btnAgenda.textContent = 'Sincronizando…';
  setAgendaStatus('', 'Leyendo tus días laborales y casa (Borbotó/Moncada) en Agenda Óscar…');

  try {
    const todayIso = toIsoDate(new Date());
    const fetched = await fetchAgendaWorkdays(agendaToken, todayIso, 42);
    agendaDaysCache = fetched;
    try {
      localStorage.setItem(AGENDA_DAYS_CACHE_KEY, JSON.stringify(fetched));
    } catch {
      // Ignorar
    }

    const est = estimateTankState(tankConfig, new Date(), fetched.daysMap);
    renderTankWidget();

    setAgendaStatus('', `Guardando «Coche: Repostar» el ${formatShortEsDate(est.nextRefuelDate)}…`);
    await upsertRefuelTaskInAgenda(agendaToken, est, tankConfig.carName);

    const skippedText =
      est.skippedWeekdays.length > 0
        ? ` (saltando ${est.skippedWeekdays.map((s) => s.reason).slice(0, 2).join(', ')})`
        : '';
    setAgendaStatus(
      'ok',
      `Evento guardado en Agenda Óscar para el ${formatShortEsDate(est.nextRefuelDate)} a las 16:45${skippedText}.`
    );
  } catch (err) {
    setAgendaStatus('error', err.message || 'No se pudo sincronizar con Agenda Óscar.');
  } finally {
    tankEl.btnAgenda.disabled = false;
    tankEl.btnAgenda.textContent = agendaToken
      ? 'Sincronizar con Agenda Óscar'
      : 'Conectar con Agenda Óscar';
  }
}

tankEl.btnAgenda.addEventListener('click', () => syncWithAgenda());

tankEl.btnCheckIn.addEventListener('click', () => {
  tankEl.refuelForm.hidden = true;
  tankEl.checkInPrompt.hidden = !tankEl.checkInPrompt.hidden;
});

tankEl.btnDismissCheckIn.addEventListener('click', () => {
  checkInDismissedThisSession = true;
  tankEl.checkInPrompt.hidden = true;
});

tankEl.needleChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    const pct = Number(chip.dataset.pct);
    tankConfig = applyNeedleCheckIn(tankConfig, pct, new Date(), agendaDaysCache?.daysMap || null);
    saveTankConfig();
    checkInDismissedThisSession = true;
    tankEl.checkInPrompt.hidden = true;
    renderTankWidget();
  });
});

tankEl.btnRefuel.addEventListener('click', () => {
  tankEl.checkInPrompt.hidden = true;
  tankEl.refuelForm.hidden = !tankEl.refuelForm.hidden;
});

tankEl.btnCancelRefuel.addEventListener('click', () => {
  tankEl.refuelForm.hidden = true;
});

tankEl.refuelForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const euros = Number.parseFloat(tankEl.refuelEuros.value);
  const pricePerLiter = Number.parseFloat(tankEl.refuelPrice.value);
  const rawPct = tankEl.refuelPct.value.trim();
  const finalPct = rawPct ? Number.parseFloat(rawPct) : null;

  tankConfig = applyRefuel(
    tankConfig,
    { euros, pricePerLiter, finalPct },
    new Date(),
    agendaDaysCache?.daysMap || null
  );
  saveTankConfig();
  tankEl.refuelForm.hidden = true;
  tankEl.refuelPct.value = '';
  renderTankWidget();
});

tankEl.btnIcs.addEventListener('click', () => {
  const est = estimateTankState(tankConfig, new Date(), agendaDaysCache?.daysMap || null);
  const icsContent = buildRefuelIcs(est, tankConfig.carName);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `repostar-${est.nextRefuelIso}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// --- Inicialización ---
loadPrefs();
const justConnectedAgenda = loadTankAndAgenda();
syncControlsFromState();
renderTankWidget();
initStations(false);
if (justConnectedAgenda) {
  switchTab('tank');
  syncWithAgenda();
}
