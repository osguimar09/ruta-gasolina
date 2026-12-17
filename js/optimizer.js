/**
 * Motor de optimización de gasolinera en ruta A -> B (modelo humano).
 *
 * Separa de forma clara y transparente:
 * 1. Coste monetario REAL en € = Repostaje (L × €/L) + Gasolina quemada en el desvío (ida y vuelta).
 * 2. Tiempo total invertido (min) = Desvío real por carretera (con tráfico) + tiempo de repostaje (~5 min).
 * 3. Límite máximo de tiempo que el usuario acepta invertir (ej. 15 min):
 *    - Prioriza las gasolineras que entran dentro de tu límite ordenadas por menor coste real en €.
 *    - Si hay alguna más barata que supera tu límite de tiempo, la muestra con una alerta clara
 *      para que tú valores si te compensa o no.
 */

import { computeBoundingBox, distanceToPolyline, samplePolyline } from './geo.js';

export const DEFAULT_REFUEL_STOP_MIN = 5; // minutos estimados en surtidor/pago

export const FUEL_TYPES = {
  g95: { label: 'Gasolina 95 E5', short: 'G95', mitecoKey: 'Precio Gasolina 95 E5' },
  g98: { label: 'Gasolina 98 E5', short: 'G98', mitecoKey: 'Precio Gasolina 98 E5' },
  diesel: { label: 'Gasóleo A', short: 'Diésel', mitecoKey: 'Precio Gasoleo A' },
  dieselPlus: { label: 'Gasóleo Premium', short: 'Diésel+', mitecoKey: 'Precio Gasoleo Premium' },
  glp: { label: 'GLP (Autogás)', short: 'GLP', mitecoKey: 'Precio Gases licuados del petróleo' },
};

/**
 * Estima el factor de congestión de tráfico en España según hora y día
 * cuando no hay clave de TomTom configurada para tráfico real en directo.
 */
export function estimateTrafficProfile(now = new Date(), mode = 'auto') {
  if (mode === 'fluido') {
    return { extraFactor: 0.05, label: 'Fluido (estimado)', level: 'low' };
  }
  if (mode === 'moderado') {
    return { extraFactor: 0.28, label: 'Moderado (estimado)', level: 'medium' };
  }
  if (mode === 'atasco') {
    return { extraFactor: 0.65, label: 'Atasco (estimado)', level: 'high' };
  }

  const day = now.getDay();
  const hour = now.getHours() + now.getMinutes() / 60;
  const isWeekday = day >= 1 && day <= 5;

  if (isWeekday) {
    if (hour >= 7.5 && hour <= 9.5) {
      return { extraFactor: 0.5, label: 'Hora punta mañana', level: 'high' };
    }
    if (hour >= 13.5 && hour <= 15.5) {
      return { extraFactor: 0.3, label: 'Tráfico mediodía', level: 'medium' };
    }
    if (hour >= 17.5 && hour <= 20.5) {
      const isFriday = day === 5;
      return {
        extraFactor: isFriday ? 0.62 : 0.45,
        label: isFriday ? 'Hora punta viernes' : 'Hora punta tarde',
        level: 'high',
      };
    }
    if (hour >= 9.5 && hour <= 21.5) {
      return { extraFactor: 0.16, label: 'Tráfico normal', level: 'low' };
    }
    return { extraFactor: 0.04, label: 'Tráfico fluido', level: 'low' };
  }

  if (hour >= 11 && hour <= 14.5) {
    return { extraFactor: 0.22, label: 'Tráfico fin de semana', level: 'medium' };
  }
  if (day === 0 && hour >= 18 && hour <= 21.5) {
    return { extraFactor: 0.38, label: 'Retorno domingo', level: 'high' };
  }
  return { extraFactor: 0.08, label: 'Tráfico fluido', level: 'low' };
}

/**
 * Filtra las gasolineras dentro del corredor A -> B y preselecciona
 * una mezcla equilibrada de las más baratas en dinero real y las más cercanas ("de paso").
 */
export function selectCorridorCandidates(stations, basePolyline, params) {
  const {
    fuelType = 'g95',
    maxDetourKm = 8,
    liters = 45,
    consumptionL100 = 6.5,
    maxCandidates = 10,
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
      const estDetourKm = distanceKm * 2.4;
      const estMoneyCost =
        liters * price + (estDetourKm / 100) * consumptionL100 * price;

      inCorridor.push({
        ...st,
        price,
        corridorDistKm: distanceKm,
        routeProgress: progress,
        estMoneyCost,
      });
    }
  }

  if (inCorridor.length <= maxCandidates) {
    return inCorridor.sort((a, b) => a.estMoneyCost - b.estMoneyCost);
  }

  const picked = new Map();
  const addTop = (list, limit) => {
    for (const item of list.slice(0, limit)) {
      if (picked.size >= maxCandidates) break;
      picked.set(item.id, item);
    }
  };

  const byMoney = [...inCorridor].sort((a, b) => a.estMoneyCost - b.estMoneyCost);
  const byClosest = [...inCorridor].sort((a, b) => a.corridorDistKm - b.corridorDistKm);
  const byCheapest = [...inCorridor].sort((a, b) => a.price - b.price);

  addTop(byMoney, Math.ceil(maxCandidates * 0.45));
  addTop(byClosest, Math.ceil(maxCandidates * 0.35));
  addTop(byCheapest, maxCandidates);

  return Array.from(picked.values());
}

/**
 * Calcula coste monetario REAL (repostaje + combustible del desvío) y tiempo REAL
 * (desvío con tráfico + parada en surtidor) para una gasolinera.
 */
export function evaluateStation(station, baseRoute, viaRoute, params) {
  const {
    liters = 45,
    consumptionL100 = 6.5,
    maxTimeMin = 15,
    refuelStopMin = DEFAULT_REFUEL_STOP_MIN,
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
    const profile = estimateTrafficProfile(now, trafficMode);
    const avgDetourSpeedKmh =
      rawExtraDriveMin > 0.25 ? extraDistanceKm / (rawExtraDriveMin / 60) : 60;
    const urbanFactor = avgDetourSpeedKmh < 32 ? 1.35 : avgDetourSpeedKmh < 50 ? 1.0 : 0.55;

    trafficDelayMin = rawExtraDriveMin * profile.extraFactor * urbanFactor;
    trafficLabel = profile.label;
    trafficLevel =
      trafficDelayMin >= 4 ? 'high' : trafficDelayMin >= 1.5 ? 'medium' : profile.level;
  }

  // Tiempo de desvío en coche (incluyendo tráfico)
  const detourDriveMin = viaRoute.isLiveTraffic
    ? rawExtraDriveMin
    : rawExtraDriveMin + trafficDelayMin;

  // Tiempo total que inviertes en parar a repostar (desvío + surtidor)
  const totalStopTimeMin = detourDriveMin + refuelStopMin;
  const exceedsMaxTime = Math.round(totalStopTimeMin) > maxTimeMin;

  // Coste monetario 100 % real (sin euros inventados por hora)
  const refuelCostEur = liters * price;
  const extraFuelLiters = (extraDistanceKm / 100) * consumptionL100;
  const detourFuelCostEur = extraFuelLiters * price;
  const totalMoneyCostEur = refuelCostEur + detourFuelCostEur;
  const effectivePricePerLiter = liters > 0 ? totalMoneyCostEur / liters : price;

  return {
    ...station,
    extraDistanceKm,
    detourDriveMin,
    trafficDelayMin,
    refuelStopMin,
    totalStopTimeMin,
    exceedsMaxTime,
    maxTimeMin,
    trafficSource,
    trafficLabel,
    trafficLevel,
    refuelCostEur,
    extraFuelLiters,
    detourFuelCostEur,
    totalMoneyCostEur,
    effectivePricePerLiter,
    viaDistanceKm: viaRoute.distanceKm,
    viaDurationMin: viaRoute.durationMin + (viaRoute.isLiveTraffic ? 0 : trafficDelayMin),
    geometry: viaRoute.geometry || null,
  };
}

/**
 * Ordena las estaciones evaluadas:
 * 1) Primero las que entran dentro de tu límite máximo de tiempo, de menor a mayor coste real en €.
 * 2) Después las que superan tu límite de tiempo (con alerta visible), también por coste real en €.
 *
 * Genera comparaciones humanas claras: ahorro real en € y minutos extra respecto a la más de paso.
 */
export function rankEvaluatedStations(evaluated) {
  if (!evaluated || evaluated.length === 0) {
    return { ranked: [], summary: null };
  }

  const withinLimit = evaluated
    .filter((s) => !s.exceedsMaxTime)
    .sort((a, b) => a.totalMoneyCostEur - b.totalMoneyCostEur);
  const overLimit = evaluated
    .filter((s) => s.exceedsMaxTime)
    .sort((a, b) => a.totalMoneyCostEur - b.totalMoneyCostEur);

  const ordered = [...withinLimit, ...overLimit];
  const winner = ordered[0];
  const fastest = [...evaluated].sort((a, b) => a.totalStopTimeMin - b.totalStopTimeMin)[0];
  const cheapestOverall = [...evaluated].sort(
    (a, b) => a.totalMoneyCostEur - b.totalMoneyCostEur
  )[0];
  const avgMoneyCost =
    evaluated.reduce((acc, s) => acc + s.totalMoneyCostEur, 0) / evaluated.length;

  const savingsVsAvgEur = Math.max(0, avgMoneyCost - winner.totalMoneyCostEur);

  let reason = '';
  const winnerName = winner.municipality
    ? `${winner.brand} (${winner.municipality})`
    : winner.brand;

  if (withinLimit.length === 0) {
    reason = `Todas las estaciones encontradas superan tu límite de ${winner.maxTimeMin} min. La más rentable es ${winnerName} (${Math.round(
      winner.totalStopTimeMin
    )} min totales).`;
  } else if (cheapestOverall.id !== winner.id && cheapestOverall.exceedsMaxTime) {
    const saveDiff = winner.totalMoneyCostEur - cheapestOverall.totalMoneyCostEur;
    const extraMin = Math.round(cheapestOverall.totalStopTimeMin - winner.totalStopTimeMin);
    const cheapName =
      cheapestOverall.brand === winner.brand && cheapestOverall.municipality
        ? `${cheapestOverall.brand} (${cheapestOverall.municipality})`
        : cheapestOverall.brand;
    reason = `Mejor equilibrio dentro de tus ${winner.maxTimeMin} min (${Math.round(
      winner.totalStopTimeMin
    )} min totales). ${cheapName} te ahorraría ${saveDiff.toFixed(
      2
    )} € más, pero te cuesta +${extraMin} min extra.`;
  } else if (fastest.id !== winner.id) {
    const saveVsFastest = fastest.totalMoneyCostEur - winner.totalMoneyCostEur;
    const extraMinVsFastest = Math.round(winner.totalStopTimeMin - fastest.totalStopTimeMin);
    reason = `La más barata en coste real dentro de tu límite: ahorras ${saveVsFastest.toFixed(
      2
    )} € reales respecto a la más directa por solo +${extraMinVsFastest} min más.`;
  } else {
    reason = `Es a la vez la más rentable en euros reales y la más rápida de paso (+${winner.extraDistanceKm.toFixed(
      1
    )} km, ~${Math.round(winner.totalStopTimeMin)} min totales).`;
  }

  return {
    ranked: ordered.map((st, idx) => ({
      ...st,
      rank: idx + 1,
      diffFromWinnerEur: st.totalMoneyCostEur - winner.totalMoneyCostEur,
      extraMinVsWinner: Math.round(st.totalStopTimeMin - winner.totalStopTimeMin),
      extraMinVsFastest: Math.round(st.totalStopTimeMin - fastest.totalStopTimeMin),
      isFastest: st.id === fastest.id,
      isCheapestMoney: st.id === cheapestOverall.id,
    })),
    summary: {
      winnerId: winner.id,
      fastestId: fastest.id,
      cheapestMoneyId: cheapestOverall.id,
      withinLimitCount: withinLimit.length,
      overLimitCount: overLimit.length,
      savingsVsAvgEur,
      avgMoneyCost,
      reason,
      evaluatedCount: evaluated.length,
    },
  };
}
