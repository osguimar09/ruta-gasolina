/**
 * Capa de datos y APIs externas:
 * - Precios oficiales MITECO (directo + caché IndexedDB + fallback ./data/stations.json)
 * - Geocodificación Nominatim (sesgo España)
 * - Rutas reales OSRM (gratuito sin clave)
 * - Rutas con tráfico real en vivo TomTom (opcional si el usuario introduce su clave gratuita)
 */

import { FUEL_TYPES } from './optimizer.js';

const MITECO_URL =
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';
const FALLBACK_DATA_URL = './data/stations.json';

const DB_NAME = 'ruta_gasolina_cache_v1';
const STORE_NAME = 'datasets';
const CACHE_KEY = 'miteco_stations';
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutos

function parseEsNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (!val || typeof val !== 'string') return null;
  const cleaned = val.trim().replace(',', '.');
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Normaliza un registro crudo de MITECO al formato compacto interno.
 * @param {Object} raw
 */
export function normalizeMitecoStation(raw) {
  const lat = parseEsNumber(raw['Latitud']);
  const lon = parseEsNumber(raw['Longitud (WGS84)']);
  if (lat === null || lon === null) return null;

  const prices = {};
  let hasAnyPrice = false;
  for (const [key, cfg] of Object.entries(FUEL_TYPES)) {
    const p = parseEsNumber(raw[cfg.mitecoKey]);
    if (p !== null && p > 0) {
      prices[key] = p;
      hasAnyPrice = true;
    }
  }
  if (!hasAnyPrice) return null;

  return {
    id: String(raw['IDEESS'] || `${lat}_${lon}`),
    brand: (raw['Rótulo'] || 'Estación de servicio').trim(),
    address: (raw['Dirección'] || '').trim(),
    municipality: (raw['Municipio'] || '').trim(),
    province: (raw['Provincia'] || '').trim(),
    postalCode: (raw['C.P.'] || '').trim(),
    schedule: (raw['Horario'] || '').trim(),
    margin: (raw['Margen'] || '').trim(),
    lat,
    lon,
    prices,
  };
}

// --- IndexedDB helpers ---
function openCacheDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readCache() {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(CACHE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeCache(payload) {
  try {
    const db = await openCacheDb();
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload, CACHE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Silencioso si el navegador bloquea IndexedDB (modo incógnito estricto)
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(id);
  }
}

/**
 * Carga las estaciones de servicio con precios:
 * 1) Caché local (<30 min) salvo que se fuerce refresco
 * 2) API oficial MITECO en directo
 * 3) Snapshot local ./data/stations.json (actualizado por GitHub Actions)
 *
 * @param {boolean} [forceRefresh]
 * @returns {Promise<{ stations: Array, updatedAt: string, source: 'miteco-live'|'miteco-cache'|'github-snapshot' }>}
 */
export async function loadStations(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = await readCache();
    if (
      cached &&
      Array.isArray(cached.stations) &&
      cached.stations.length >= 100 &&
      Date.now() - cached.savedAt < CACHE_TTL_MS
    ) {
      return {
        stations: cached.stations,
        updatedAt: cached.updatedAt,
        source: 'miteco-cache',
      };
    }
  }

  // Intento 1: MITECO directo
  try {
    const res = await fetchWithTimeout(
      MITECO_URL,
      { headers: { Accept: 'application/json' } },
      14000
    );
    if (res.ok) {
      const json = await res.json();
      const rawList = json?.ListaEESSPrecio || [];
      const stations = [];
      for (const raw of rawList) {
        const st = normalizeMitecoStation(raw);
        if (st) stations.push(st);
      }
      if (stations.length > 0) {
        const updatedAt = json?.Fecha || new Date().toLocaleString('es-ES');
        await writeCache({ stations, updatedAt, savedAt: Date.now() });
        return { stations, updatedAt, source: 'miteco-live' };
      }
    }
  } catch {
    // Caemos al snapshot de respaldo
  }

  // Intento 2: Snapshot generado en GitHub Pages
  const fallbackRes = await fetchWithTimeout(FALLBACK_DATA_URL, {}, 10000);
  if (!fallbackRes.ok) {
    throw new Error(
      'No se pudieron cargar los precios de MITECO ni el respaldo local.'
    );
  }
  const snapshot = await fallbackRes.json();
  const stations = snapshot.stations || [];
  const updatedAt = snapshot.updatedAt || 'Respaldo local';

  if (stations.length >= 100 && snapshot.source !== 'demo') {
    await writeCache({ stations, updatedAt, savedAt: Date.now() });
  }
  return {
    stations,
    updatedAt,
    source: snapshot.source === 'demo' ? 'demo-fallback' : 'github-snapshot',
  };
}

/**
 * Autocompletado y geocodificación de direcciones en España (Nominatim OSM).
 * @param {string} query
 * @returns {Promise<Array<{ label: string, shortLabel: string, lat: number, lon: number }>>}
 */
export async function geocodeSpain(query) {
  const q = query.trim();
  if (q.length < 2) return [];

  const params = new URLSearchParams({
    q,
    format: 'json',
    addressdetails: '1',
    countrycodes: 'es',
    limit: '5',
    'accept-language': 'es',
  });

  const res = await fetchWithTimeout(
    `https://nominatim.openstreetmap.org/search?${params.toString()}`,
    { headers: { Accept: 'application/json' } },
    8000
  );
  if (!res.ok) return [];
  const data = await res.json();

  return data.map((item) => {
    const parts = item.display_name.split(',').map((s) => s.trim());
    const shortLabel = parts.slice(0, 3).join(', ');
    return {
      label: item.display_name,
      shortLabel,
      lat: Number.parseFloat(item.lat),
      lon: Number.parseFloat(item.lon),
    };
  });
}

/**
 * Geocodificación inversa para convertir coordenadas GPS en nombre legible.
 * @param {number} lat
 * @param {number} lon
 */
export async function reverseGeocode(lat, lon) {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      format: 'json',
      'accept-language': 'es',
    });
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?${params.toString()}`,
      { headers: { Accept: 'application/json' } },
      6000
    );
    if (!res.ok) return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    const data = await res.json();
    if (data?.display_name) {
      return data.display_name.split(',').slice(0, 3).join(', ');
    }
  } catch {
    // Fallback a coordenadas
  }
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

/**
 * Calcula una ruta en coche pasando por 2 o 3 waypoints [[lat, lon], ...].
 * Usa TomTom con tráfico en tiempo real si el usuario tiene clave configurada;
 * en caso contrario usa OSRM (gratuito, sin clave).
 *
 * @param {Array<[number, number]>} waypoints
 * @param {Object} [options]
 * @param {string} [options.tomtomKey]
 * @param {boolean} [options.withGeometry]
 * @returns {Promise<{ distanceKm: number, durationMin: number, trafficDelayMin: number, isLiveTraffic: boolean, geometry: Array<[number, number]> }>}
 */
export async function fetchRoute(waypoints, options = {}) {
  const { tomtomKey = '', withGeometry = true } = options;

  if (tomtomKey && tomtomKey.trim().length > 8) {
    try {
      return await fetchTomTomRoute(waypoints, tomtomKey.trim());
    } catch (err) {
      console.warn('TomTom falló, usando OSRM como respaldo:', err.message);
    }
  }

  return await fetchOsrmRoute(waypoints, withGeometry);
}

async function fetchOsrmRoute(waypoints, withGeometry) {
  const coordsStr = waypoints.map(([lat, lon]) => `${lon},${lat}`).join(';');
  const overview = withGeometry ? 'full' : 'false';
  const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=${overview}&geometries=geojson`;

  const res = await fetchWithTimeout(url, {}, 10000);
  if (!res.ok) {
    throw new Error(`Error al calcular la ruta OSRM (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes?.length) {
    throw new Error('No se encontró una ruta en coche entre esos puntos.');
  }

  const route = data.routes[0];
  const geometry = withGeometry
    ? route.geometry.coordinates.map(([lon, lat]) => [lat, lon])
    : [];

  return {
    distanceKm: route.distance / 1000,
    durationMin: route.duration / 60,
    trafficDelayMin: 0,
    isLiveTraffic: false,
    geometry,
  };
}

async function fetchTomTomRoute(waypoints, apiKey) {
  const locs = waypoints.map(([lat, lon]) => `${lat},${lon}`).join(':');
  const params = new URLSearchParams({
    key: apiKey,
    traffic: 'true',
    departAt: 'now',
    travelMode: 'car',
    routeType: 'fastest',
  });
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${locs}/json?${params.toString()}`;

  const res = await fetchWithTimeout(url, {}, 10000);
  if (!res.ok) {
    throw new Error(`TomTom HTTP ${res.status}`);
  }
  const data = await res.json();
  const route = data?.routes?.[0];
  if (!route) throw new Error('Sin ruta en TomTom');

  const summary = route.summary;
  const geometry = [];
  for (const leg of route.legs || []) {
    for (const pt of leg.points || []) {
      geometry.push([pt.latitude, pt.longitude]);
    }
  }

  return {
    distanceKm: summary.lengthInMeters / 1000,
    durationMin: summary.travelTimeInSeconds / 60,
    trafficDelayMin: (summary.trafficDelayInSeconds || 0) / 60,
    isLiveTraffic: true,
    geometry,
  };
}

/**
 * Ejecuta funciones asíncronas con concurrencia limitada para no saturar OSRM/TomTom.
 * @template T, R
 * @param {Array<T>} items
 * @param {number} concurrency
 * @param {(item: T) => Promise<R>} worker
 * @returns {Promise<Array<R>>}
 */
export async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}
