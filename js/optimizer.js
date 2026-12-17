/**
 * Motor de optimización de gasolinera en ruta A -> B.
 *
 * Combina tres factores reales:
 * 1. Precio del carburante por litro (MITECO) × litros a repostar.
 * 2. Combustible quemado en el desvío (km extra ida y vuelta × consumo del coche × precio).
 * 3. Tiempo extra total (conducción del desvío + atasco estimado o real) × valor de tu tiempo (€/h).
 */

import { computeBoundingBox, distanceToPolyline, samplePolyline } from './geo.js';

export const FUEL_TYPES = {
  g95: { label: 'Gasolina 95 E5', short: 'G95', mitecoKey: 'Precio Gasolina 95 E5' },
  g98: { label: 'Gasolina 98 E5', short: 'G98', mitecoKey: 'Precio Gasolina 98 E5' },
  diesel: { label: 'Gasóleo A', short: 'Diésel', mitecoKey: 'Precio Gasoleo A' },
  dieselPlus: { label: 'Gasóleo Premium', short: 'Diésel+', mitecoKey: 'Precio Gasoleo Premium' },
  glp: { label: 'GLP (Autogás)', short: 'GLP', mitecoKey: 'Precio Gases licuados del petróleo' },
};

/**
 * Estima el factor de congestión de tráfico en España según hora y día
 * cuando no se dispone de API de tráfico en vivo (TomTom).
 *
 * Devuelve un multiplicador extra sobre el tiempo de desvío (0 = sin atasco, 0.65 = atasco fuerte)
 * y una etiqueta descriptiva.
 *
 * @param {Date} [now]
 * @param {'auto'|'fluido'|'moderado'|'atasco'} [mode]
 * @returns {{ extraFactor: number, label: string, level: 'low'|'medium'|'high' }}
 */
export function estimateTrafficProfile(now = new Date(), mode = 'auto') {
  if (mode === 'fluido') {
    return { extraFactor: 0.05, label: 'Fluido (manual)', level: 'low' };
  }
  if (mode === 'moderado') {
    return { extraFactor: 0.28, label: 'Moderado (manual)', level: 'medium' };
  }
  if (mode === 'atasco') {
    return { extraFactor: 0.65, label: 'Atasco intenso (manual)', level: 'high' };
  }

  const day = now.getDay(); // 0 = domingo, 6 = sábado
  const hour = now.getHours() + now.getMinutes() / 60;
  const isWeekday = day >= 1 && day <= 5;

  if (isWeekday) {
    // Hora punta mañana (07:30 - 09:30)
    if (hour >= 7.5 && hour <= 9.5) {
      return { extraFactor: 0.5, label: 'Hora punta mañana', level: 'high' };
    }
    // Mediodía / salida colegios-trabajo (13:30 - 15:30)
    if (hour >= 13.5 && hour <= 15.5) {
      return { extraFactor: 0.3, label: 'Tráfico de mediodía', level: 'medium' };
    }
    // Hora punta tarde (17:30 - 20:30), más fuerte los viernes
    if (hour >= 17.5 && hour <= 20.5) {
      const isFriday = day === 5;
      return {
        extraFactor: isFriday ? 0.62 : 0.45,
        label: isFriday ? 'Hora punta viernes' : 'Hora punta tarde',
        level: 'high',
      };
    }
    // Horas valle diurnas
    if (hour >= 9.5 && hour <= 21.5) {
      return { extraFactor: 0.16, label: 'Tráfico normal', level: 'low' };
    }
    // Noche
    return { extraFactor: 0.04, label: 'Tráfico nocturno fluido', level: 'low' };
  }

  // Fin de semana
  if (hour >= 11 && hour <= 14.5) {
    return { extraFactor: 0.22, label: 'Tráfico fin de semana', level: 'medium' };
  }
  if (day === 0 && hour >= 18 && hour <= 21.5) {
    return { extraFactor: 0.38, label: 'Operación retorno domingo', level: 'high' };
  }
  return { extraFactor: 0.08, label: 'Tráfico fluido', level: 'low' };
}

/**
 * Filtra las gasolineras dentro del corredor de la ruta A -> B y preselecciona
 * las mejores candidatas para consultar ruta real (OSRM / TomTom).
 *
 * Garantiza incluir tanto las más baratas como las más pegadas a la ruta
 * ("de paso") para no perder nunca una estación sin desvío que gane en coste real.
 *
 * @param {Array<Object>} stations
 * @param {Array<[number, number]>} basePolyline
 * @param {Object} params
 * @returns {Array<Object>}
 */
export function selectCorridorCandidates(stations, basePolyline, params) {
  const {
    fuelType = 'g95',
    maxDetourKm = 6,
    liters = 45,
    consumptionL100 = 6.5,
    timeValueEurPerHour = 12,
    maxCandidates = 12,
  } = params;

  const sampled = samplePolyline(basePolyline, 0.5);
  const bbox = computeBoundingBox(sampled, maxDetourKm + 1);

  const inCorridor = [];
  for (const st of stations) {
    const price = st.prices?.[fuelType];
    if (!price || price <= 0) continue;

    if (
      st.lat < bbox.minLat ||
      st.lat > bbox.maxLat ||
      st.lon < bbox.minLon ||
      st.lon > bbox.maxLon
    ) {
      continue;
    }

    const { distanceKm, progress } = distanceToPolyline(st.lat, st.lon, sampled);
    if (distanceKm <= maxDetourKm) {
      // Estimación rápida (ida y vuelta ~ 2.4x distancia perpendicular por carreteras)
      const estDetourKm = distanceKm * 2.4;
      const estDetourMin = (estDetourKm / 40) * 60;
      const estTotalCost =
        liters * price +
        (estDetourKm / 100) * consumptionL100 * price +
        (estDetourMin / 60) * timeValueEurPerHour;

      inCorridor.push({
        ...st,
        price,
        corridorDistKm: distanceKm,
        routeProgress: progress,
        estTotalCost,
      });
    }
  }

  if (inCorridor.length <= maxCandidates) {
    return inCorridor.sort((a, b) => a.estTotalCost - b.estTotalCost);
  }

  // Mezclamos: mejores por coste estimado + más baratas absolutas + más pegadas a la ruta
  const picked = new Map();
  const addTop = (list, limit) => {
    for (const item of list.slice(0, limit)) {
      if (picked.size >= maxCandidates) break;
      picked.set(item.id, item);
    }
  };

  const byEstCost = [...inCorridor].sort((a, b) => a.estTotalCost - b.estTotalCost);
  const byCheapest = [...inCorridor].sort((a, b) => a.price - b.price);
  const byClosest = [...inCorridor].sort((a, b) => a.corridorDistKm - b.corridorDistKm);

  addTop(byEstCost, Math.ceil(maxCandidates * 0.5));
  addTop(byClosest, Math.ceil(maxCandidates * 0.25));
  addTop(byCheapest, maxCandidates);

  return Array.from(picked.values());
}

/**
 * Calcula el desglose completo de coste real para una gasolinera con su ruta real A -> S -> B.
 *
 * @param {Object} station
 * @param {Object} baseRoute  { distanceKm, durationMin, trafficDelayMin? }
 * @param {Object} viaRoute   { distanceKm, durationMin, trafficDelayMin?, isLiveTraffic?, geometry? }
 * @param {Object} params     { liters, consumptionL100, timeValueEurPerHour, trafficMode, now }
 * @returns {Object}
 */
export function evaluateStation(station, baseRoute, viaRoute, params) {
  const {
    liters = 45,
    consumptionL100 = 6.5,
    timeValueEurPerHour = 12,
    trafficMode = 'auto',
    now = new Date(),
  } = params;

  const price = station.price;
  const extraDistanceKm = Math.max(0, viaRoute.distanceKm - baseRoute.distanceKm);
  const rawExtraDriveMin = Math.max(0, viaRoute.durationMin - baseRoute.durationMin);

  let trafficDelayMin = 0;
  let trafficSource = 'estimated';
  let trafficLabel = '';
  let trafficLevel = 'low';

  if (viaRoute.isLiveTraffic) {
    // TomTom: durationMin ya incluye tráfico real y trafficDelayMin indica la demora por atasco
    const baseDelay = baseRoute.trafficDelayMin || 0;
    const viaDelay = viaRoute.trafficDelayMin || 0;
    trafficDelayMin = Math.max(0, viaDelay - baseDelay);
    trafficSource = 'live';
    if (trafficDelayMin >= 5) {
      trafficLabel = `+${Math.round(trafficDelayMin)} min atasco en vivo`;
      trafficLevel = 'high';
    } else if (trafficDelayMin >= 2) {
      trafficLabel = `+${Math.round(trafficDelayMin)} min tráfico lento`;
      trafficLevel = 'medium';
    } else {
      trafficLabel = 'Tráfico fluido en vivo';
      trafficLevel = 'low';
    }
  } else {
    // Modo sin clave API: combinamos franja horaria + tipo de vía del desvío (urbano vs autovía)
    const profile = estimateTrafficProfile(now, trafficMode);
    // Velocidad media del desvío: si es baja (< 35 km/h), implica zona urbana/semáforos con más congestión
    const avgDetourSpeedKmh =
      rawExtraDriveMin > 0.25 ? extraDistanceKm / (rawExtraDriveMin / 60) : 60;
    const urbanFactor = avgDetourSpeedKmh < 32 ? 1.35 : avgDetourSpeedKmh < 50 ? 1.0 : 0.55;

    trafficDelayMin = rawExtraDriveMin * profile.extraFactor * urbanFactor;
    trafficLabel = profile.label;
    trafficLevel =
      trafficDelayMin >= 4 ? 'high' : trafficDelayMin >= 1.5 ? 'medium' : profile.level;
  }

  // En modo en vivo (TomTom), rawExtraDriveMin ya incluye el atasco; en modo estimado lo sumamos
  const totalExtraMin = viaRoute.isLiveTraffic
    ? rawExtraDriveMin
    : rawExtraDriveMin + trafficDelayMin;

  const freeFlowExtraMin = viaRoute.isLiveTraffic
    ? Math.max(0, rawExtraDriveMin - trafficDelayMin)
    : rawExtraDriveMin;

  // 1. Coste directo del repostaje
  const refuelCostEur = liters * price;

  // 2. Gasolina quemada en el desvío (ida y vuelta)
  const extraFuelLiters = (extraDistanceKm / 100) * consumptionL100;
  const detourFuelCostEur = extraFuelLiters * price;

  // 3. Coste del tiempo extra + atasco
  const timeCostEur = (totalExtraMin / 60) * timeValueEurPerHour;

  // Coste total efectivo
  const totalRealCostEur = refuelCostEur + detourFuelCostEur + timeCostEur;

  // Precio efectivo equivalente por litro (si prorrateamos desvío + tiempo sobre los litros repostados)
  const effectivePricePerLiter = liters > 0 ? totalRealCostEur / liters : price;

  return {
    ...station,
    extraDistanceKm,
    freeFlowExtraMin,
    trafficDelayMin,
    totalExtraMin,
    trafficSource,
    trafficLabel,
    trafficLevel,
    refuelCostEur,
    extraFuelLiters,
    detourFuelCostEur,
    timeCostEur,
    totalRealCostEur,
    effectivePricePerLiter,
    viaDistanceKm: viaRoute.distanceKm,
    viaDurationMin: viaRoute.durationMin + (viaRoute.isLiveTraffic ? 0 : trafficDelayMin),
    geometry: viaRoute.geometry || null,
  };
}

/**
 * Ordena las estaciones evaluadas por coste total real y genera explicaciones
 * claras en español comparando la ganadora con la más barata de cartel y la media.
 *
 * @param {Array<Object>} evaluated
 * @returns {{ ranked: Array<Object>, summary: Object }}
 */
export function rankEvaluatedStations(evaluated) {
  if (!evaluated || evaluated.length === 0) {
    return { ranked: [], summary: null };
  }

  const ranked = [...evaluated].sort((a, b) => a.totalRealCostEur - b.totalRealCostEur);
  const winner = ranked[0];
  const cheapestByPrice = [...evaluated].sort((a, b) => a.price - b.price)[0];
  const avgTotalCost =
    evaluated.reduce((acc, s) => acc + s.totalRealCostEur, 0) / evaluated.length;

  const savingsVsAvgEur = Math.max(0, avgTotalCost - winner.totalRealCostEur);

  let reason = '';
  if (cheapestByPrice.id === winner.id) {
    reason = `Es la más barata del trayecto (${winner.price.toFixed(3)} €/L) y además su desvío es muy contenido (+${winner.extraDistanceKm.toFixed(1)} km, +${Math.round(winner.totalExtraMin)} min).`;
  } else {
    const extraDiff = cheapestByPrice.totalRealCostEur - winner.totalRealCostEur;
    const extraMinDiff = Math.max(0, cheapestByPrice.totalExtraMin - winner.totalExtraMin);
    const cheapestName =
      cheapestByPrice.brand === winner.brand && cheapestByPrice.municipality
        ? `${cheapestByPrice.brand} (${cheapestByPrice.municipality})`
        : cheapestByPrice.brand;
    reason = `Aunque ${cheapestName} es más barata en poste (${cheapestByPrice.price.toFixed(3)} €/L), desviarte hasta ella te haría perder ${extraDiff.toFixed(2)} € reales extra (+${extraMinDiff.toFixed(0)} min y más combustible quemado).`;
  }

  return {
    ranked: ranked.map((st, idx) => ({
      ...st,
      rank: idx + 1,
      diffFromWinnerEur: st.totalRealCostEur - winner.totalRealCostEur,
      isCheapestSticker: st.id === cheapestByPrice.id,
    })),
    summary: {
      winnerId: winner.id,
      cheapestStickerId: cheapestByPrice.id,
      savingsVsAvgEur,
      avgTotalCost,
      reason,
      evaluatedCount: evaluated.length,
    },
  };
}
