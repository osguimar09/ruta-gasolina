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
    fuelType = 'diesel',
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
    maxTimeMin = 20,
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
      rawExtraDriveMin > 0.25 && extraDistanceKm >= 0.4
        ? extraDistanceKm / (rawExtraDriveMin / 60)
        : 60;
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

// Umbral práctico: 0,15 €/min (1,50 € por cada 10 min extra).
// - Ahorrar 5 € por +8 min (0,625 €/min) => compensa muchísimo, gana #1.
// - Ahorrar 0,50 € por +10 min (0,05 €/min) => no compensa, gana la de paso.
const MIN_SAVINGS_EUR_PER_MIN = 0.15;
// Tolerancia flexible por encima del límite si el ahorro es muy fuerte (>= 0,30 €/min)
const FLEX_OVER_LIMIT_MIN = 8;

/**
 * Ordena las estaciones combinando ahorro monetario REAL y tiempo invertido:
 * - Premia ahorros claros en euros (ej. 5 € por +8 min siempre gana).
 * - Evita recomendar desvíos largos para ahorrar céntimos.
 * - Si supera el límite máximo por mucho tiempo (o con poco ahorro), la relega con alerta clara.
 */
export function rankEvaluatedStations(evaluated) {
  if (!evaluated || evaluated.length === 0) {
    return { ranked: [], summary: null };
  }

  const fastest = [...evaluated].sort((a, b) => a.totalStopTimeMin - b.totalStopTimeMin)[0];
  const avgMoneyCost =
    evaluated.reduce((acc, s) => acc + s.totalMoneyCostEur, 0) / evaluated.length;

  const scored = evaluated.map((st) => {
    const extraMinVsFastest = Math.max(0, st.totalStopTimeMin - fastest.totalStopTimeMin);
    const savingsVsFastestEur = fastest.totalMoneyCostEur - st.totalMoneyCostEur;
    const overLimitMin = Math.max(0, Math.round(st.totalStopTimeMin) - st.maxTimeMin);

    // ¿Compensa incluso pasándose unos minutos del límite porque el ahorro es muy alto?
    const highValueFlex =
      overLimitMin > 0 &&
      overLimitMin <= FLEX_OVER_LIMIT_MIN &&
      extraMinVsFastest > 0 &&
      savingsVsFastestEur / extraMinVsFastest >= 0.3;

    const hardRejected = overLimitMin > 0 && !highValueFlex;

    // Puntuación interna solo para ordenar: coste real en € + pequeño coste de fricción por desvío (0,15 €/min)
    // Si supera el límite sin ahorro excepcional, recibe penalización para quedar debajo con alerta.
    const sortScore =
      st.totalMoneyCostEur +
      extraMinVsFastest * MIN_SAVINGS_EUR_PER_MIN +
      (hardRejected ? 1000 + overLimitMin * 0.5 : 0);

    return {
      ...st,
      overLimitMin,
      highValueFlex,
      hardRejected,
      savingsVsFastestEur,
      extraMinVsFastest: Math.round(extraMinVsFastest),
      sortScore,
    };
  });

  const cheapestOverall = [...scored].sort(
    (a, b) => a.totalMoneyCostEur - b.totalMoneyCostEur
  )[0];
  const ordered = [...scored].sort((a, b) => a.sortScore - b.sortScore);
  const winner = ordered[0];
  const savingsVsAvgEur = Math.max(0, avgMoneyCost - winner.totalMoneyCostEur);
  const withinLimitCount = ordered.filter((s) => !s.exceedsMaxTime).length;
  const overLimitCount = ordered.length - withinLimitCount;

  const fmtEur = (v) => v.toFixed(2).replace('.', ',');
  const fmtPrice = (v) => v.toFixed(3).replace('.', ',');
  const fmtKm = (v) => v.toFixed(1).replace('.', ',');

  let reason = '';
  const winnerName = winner.municipality
    ? `${winner.brand} (${winner.municipality})`
    : winner.brand;

  if (winner.id !== fastest.id && winner.savingsVsFastestEur >= 0.5) {
    reason = `Te ahorra ${fmtEur(
      winner.savingsVsFastestEur
    )} € reales frente a la más directa (${fastest.brand}, ${fmtPrice(
      fastest.price
    )} €/L) por +${winner.extraMinVsFastest} min más (~${Math.round(
      winner.totalStopTimeMin
    )} min totales).`;
  } else if (cheapestOverall.id !== winner.id && cheapestOverall.hardRejected) {
    const saveDiff = winner.totalMoneyCostEur - cheapestOverall.totalMoneyCostEur;
    const extraMin = Math.round(cheapestOverall.totalStopTimeMin - winner.totalStopTimeMin);
    const cheapName =
      cheapestOverall.brand === winner.brand && cheapestOverall.municipality
        ? `${cheapestOverall.brand} (${cheapestOverall.municipality})`
        : cheapestOverall.brand;
    reason = `Mejor equilibrio (${Math.round(
      winner.totalStopTimeMin
    )} min totales). ${cheapName} ahorraría ${fmtEur(
      saveDiff
    )} € más, pero te cuesta +${extraMin} min extra.`;
  } else if (withinLimitCount === 0) {
    reason = `Todas las opciones superan tus ${winner.maxTimeMin} min. La más rentable es ${winnerName} (${Math.round(
      winner.totalStopTimeMin
    )} min totales).`;
  } else {
    reason = `Es a la vez muy rápida de paso (+${fmtKm(
      winner.extraDistanceKm
    )} km, ~${Math.round(winner.totalStopTimeMin)} min totales) y la más rentable en euros reales.`;
  }

  return {
    ranked: ordered.map((st, idx) => ({
      ...st,
      rank: idx + 1,
      diffFromWinnerEur: st.totalMoneyCostEur - winner.totalMoneyCostEur,
      extraMinVsWinner: Math.round(st.totalStopTimeMin - winner.totalStopTimeMin),
      isFastest: st.id === fastest.id,
      isCheapestMoney: st.id === cheapestOverall.id,
    })),
    summary: {
      winnerId: winner.id,
      fastestId: fastest.id,
      fastestBrand: fastest.brand,
      fastestPrice: fastest.price,
      cheapestMoneyId: cheapestOverall.id,
      withinLimitCount,
      overLimitCount,
      savingsVsAvgEur,
      savingsVsFastestEur: winner.savingsVsFastestEur,
      avgMoneyCost,
      reason,
      evaluatedCount: evaluated.length,
    },
  };
}
