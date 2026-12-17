/**
 * Utilidades geoespaciales ligeras (sin dependencias externas).
 */

const EARTH_RADIUS_KM = 6371.0088;

/**
 * Convierte grados a radianes.
 * @param {number} deg
 * @returns {number}
 */
export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Distancia Haversine en kilómetros entre dos coordenadas [lat, lon].
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Calcula la caja envolvente (bounding box) de una polilínea [[lat, lon], ...]
 * expandida por un margen en kilómetros.
 * @param {Array<[number, number]>} coords
 * @param {number} marginKm
 */
export function computeBoundingBox(coords, marginKm = 5) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const [lat, lon] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }

  const midLat = (minLat + maxLat) / 2;
  const latPad = marginKm / 111.0;
  const lonPad = marginKm / (111.0 * Math.max(0.2, Math.cos(toRad(midLat))));

  return {
    minLat: minLat - latPad,
    maxLat: maxLat + latPad,
    minLon: minLon - lonPad,
    maxLon: maxLon + lonPad,
  };
}

/**
 * Reduce una polilínea muy densa manteniendo puntos cada ~stepKm para acelerar
 * el filtrado del corredor sin perder precisión.
 * @param {Array<[number, number]>} coords
 * @param {number} minStepKm
 * @returns {Array<[number, number]>}
 */
export function samplePolyline(coords, minStepKm = 0.4) {
  if (!coords || coords.length <= 2) return coords || [];
  const sampled = [coords[0]];
  let last = coords[0];

  for (let i = 1; i < coords.length - 1; i++) {
    const pt = coords[i];
    if (haversineKm(last[0], last[1], pt[0], pt[1]) >= minStepKm) {
      sampled.push(pt);
      last = pt;
    }
  }
  sampled.push(coords[coords.length - 1]);
  return sampled;
}

/**
 * Distancia aproximada (en km) desde un punto (lat, lon) al segmento [A, B]
 * usando proyección equirectangular local (muy rápida y precisa a < 50 km).
 * @param {number} pLat
 * @param {number} pLon
 * @param {[number, number]} a
 * @param {[number, number]} b
 * @returns {number}
 */
function pointToSegmentKm(pLat, pLon, a, b) {
  const cosLat = Math.cos(toRad(pLat));
  const kx = 111.32 * cosLat;
  const ky = 110.574;

  const px = pLon * kx;
  const py = pLat * ky;
  const ax = a[1] * kx;
  const ay = a[0] * ky;
  const bx = b[1] * kx;
  const by = b[0] * ky;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }

  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Distancia mínima (en km) desde un punto a una polilínea y la posición relativa
 * aproximada a lo largo de la ruta (0 = origen, 1 = destino).
 * @param {number} lat
 * @param {number} lon
 * @param {Array<[number, number]>} polyline
 * @returns {{ distanceKm: number, progress: number }}
 */
export function distanceToPolyline(lat, lon, polyline) {
  if (!polyline || polyline.length === 0) {
    return { distanceKm: Infinity, progress: 0 };
  }
  if (polyline.length === 1) {
    return {
      distanceKm: haversineKm(lat, lon, polyline[0][0], polyline[0][1]),
      progress: 0,
    };
  }

  let bestDist = Infinity;
  let bestIdx = 0;

  for (let i = 0; i < polyline.length - 1; i++) {
    const d = pointToSegmentKm(lat, lon, polyline[i], polyline[i + 1]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const progress =
    polyline.length > 1 ? bestIdx / (polyline.length - 1) : 0;

  return { distanceKm: bestDist, progress };
}
