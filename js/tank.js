/**
 * Estimador automático de depósito y fecha de próximo repostaje.
 *
 * Precalibrado para un Peugeot 308 (~2010, depósito 60 L) usando el consumo
 * real por día laboral en coche (Almussafes) diferenciado por casa
 * (Borbotó vs Moncada) según Agenda Óscar, con respaldo offline del calendario
 * oficial Ford Almussafes 2026–2027 y la rotación quincenal de casa.
 */

export const HOME_ROTATION = {
  anchorIso: '2026-10-12', // Lunes en que empieza turno en Moncada (mismo ancla que Agenda Óscar)
  first: 'Moncada',
  other: 'Borbotó',
  weeks: 2,
};

export const DEFAULT_RATES_BY_HOME = {
  // Calibración real en Borbotó: 25 % de 60 L (15 L) en 3,5 días laborales -> 4,29 L/día laboral
  Borbotó: 4.29,
  // Moncada añade ~7,5–8 km extra ida y vuelta a Ford Almussafes (~+0,56 L/día) -> 4,85 L/día laboral
  Moncada: 4.85,
};

export const DEFAULT_TANK_CONFIG = {
  carName: 'Peugeot 308 (2010)',
  capacityLiters: 60,
  reserveLiters: 9, // ~15 % del depósito de margen antes de reserva
  litersPerWorkday: DEFAULT_RATES_BY_HOME.Borbotó,
  litersPerWorkdayByHome: { ...DEFAULT_RATES_BY_HOME },
  lastUpdatedIso: '2026-12-17',
  lastLiters: 45, // 75 % de 60 L
  checkInIntervalDays: 5,
};

// Respaldo offline del calendario laboral Ford Almussafes (festivos, compensados, vacaciones colectivas e industriales)
export const FORD_NON_WORKING_DATES = {
  '2026-12-08': 'Inmaculada',
  '2026-12-25': 'Navidad',
  '2027-01-01': 'Año Nuevo',
  '2027-01-04': 'Jornada industrial Ford',
  '2027-01-05': 'Jornada industrial Ford',
  '2027-01-06': 'Reyes',
  '2027-03-17': 'Compensado Ford',
  '2027-03-18': 'Vacaciones Ford',
  '2027-03-19': 'San José',
  '2027-03-26': 'Viernes Santo',
  '2027-03-29': 'Lunes de Pascua',
  '2027-03-30': 'Vacaciones Ford',
  '2027-03-31': 'Vacaciones Ford',
  '2027-04-01': 'Vacaciones Ford',
  '2027-04-02': 'Vacaciones Ford',
  '2027-07-12': 'Compensado Ford',
  '2027-07-15': 'Fiestas de Almussafes',
  '2027-07-16': 'Fiestas de Almussafes',
  '2027-08-02': 'Vacaciones Ford',
  '2027-08-03': 'Vacaciones Ford',
  '2027-08-04': 'Vacaciones Ford',
  '2027-08-05': 'Vacaciones Ford',
  '2027-08-06': 'Vacaciones Ford',
  '2027-08-09': 'Vacaciones Ford',
  '2027-08-10': 'Vacaciones Ford',
  '2027-08-11': 'Vacaciones Ford',
  '2027-08-12': 'Vacaciones Ford',
  '2027-08-13': 'Vacaciones Ford',
  '2027-08-16': 'Vacaciones Ford',
  '2027-08-17': 'Vacaciones Ford',
  '2027-08-18': 'Vacaciones Ford',
  '2027-08-19': 'Vacaciones Ford',
  '2027-08-20': 'Vacaciones Ford',
  '2027-10-11': 'Vacaciones Ford',
  '2027-10-12': 'Fiesta Nacional',
  '2027-11-01': 'Todos los Santos',
  '2027-12-06': 'Día de la Constitución',
  '2027-12-07': 'Compensado Ford',
  '2027-12-08': 'Inmaculada',
  '2027-12-22': 'Jornada industrial Ford',
  '2027-12-23': 'Jornada industrial Ford',
  '2027-12-24': 'Vacaciones Ford',
  '2027-12-27': 'Vacaciones Ford',
  '2027-12-28': 'Vacaciones Ford',
  '2027-12-29': 'Vacaciones Ford',
  '2027-12-30': 'Vacaciones Ford',
  '2027-12-31': 'Vacaciones Ford',
};

/**
 * Normaliza una fecha a medianoche local (YYYY-MM-DD).
 * @param {Date|string} input
 * @returns {Date}
 */
export function toLocalMidnight(input) {
  if (typeof input === 'string') {
    const [y, m, d] = input.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }
  return new Date(input.getFullYear(), input.getMonth(), input.getDate());
}

/**
 * Formatea una fecha como YYYY-MM-DD local.
 * @param {Date} date
 * @returns {string}
 */
export function toIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Normaliza el nombre de la casa a 'Borbotó' o 'Moncada' (o null si no coincide).
 * @param {string|null|undefined} value
 * @returns {'Borbotó'|'Moncada'|null}
 */
export function normalizeHome(value) {
  const clean = String(value || '').trim().toLowerCase();
  if (clean === 'borbotó' || clean === 'borboto') return 'Borbotó';
  if (clean === 'moncada') return 'Moncada';
  return null;
}

/**
 * Devuelve en qué casa está Óscar en una fecha dada ('Borbotó' o 'Moncada').
 * Prioriza el campo `casa` sincronizado desde Agenda Óscar (incluye cambios manuales);
 * si no está disponible, aplica la misma rotación quincenal de Agenda Óscar.
 *
 * @param {Date|string} dateInput
 * @param {Record<string, { casa?: string }>} [agendaDays]
 * @returns {'Borbotó'|'Moncada'}
 */
export function getHomeForDate(dateInput, agendaDays = null) {
  const d = toLocalMidnight(dateInput);
  const iso = toIsoDate(d);
  const entry = agendaDays && agendaDays[iso];
  const fromAgenda = entry ? normalizeHome(entry.casa) : null;
  if (fromAgenda) return fromAgenda;

  // Rotación quincenal idéntica a planner.casa_del_dia en Agenda Óscar
  const dowFromMonday = (d.getDay() + 6) % 7;
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dowFromMonday);
  const anchor = toLocalMidnight(HOME_ROTATION.anchorIso);
  const diffDays = Math.round((monday.getTime() - anchor.getTime()) / (24 * 60 * 60 * 1000));
  const block = Math.floor(diffDays / (7 * HOME_ROTATION.weeks));
  return ((block % 2) + 2) % 2 === 0 ? HOME_ROTATION.first : HOME_ROTATION.other;
}

/**
 * Resuelve el mapa de consumo L/día laboral por casa asegurando valores válidos.
 * @param {Object} config
 * @returns {{ Borbotó: number, Moncada: number }}
 */
export function resolveRatesByHome(config = {}) {
  const byHome = config.litersPerWorkdayByHome || {};
  const borboto = Number(byHome['Borbotó']);
  const moncada = Number(byHome['Moncada']);
  return {
    Borbotó: Number.isFinite(borboto) && borboto > 0 ? borboto : DEFAULT_RATES_BY_HOME.Borbotó,
    Moncada: Number.isFinite(moncada) && moncada > 0 ? moncada : DEFAULT_RATES_BY_HOME.Moncada,
  };
}

/**
 * Determina si un día concreto es día laboral CON DESPLAZAMIENTO en coche.
 * Prioriza los datos reales sincronizados desde Agenda Óscar (`agendaDays`);
 * si un día no está en caché, usa L–V excluyendo `FORD_NON_WORKING_DATES`.
 *
 * @param {Date} dateObj
 * @param {Record<string, { trabaja: boolean, teletrabajo?: boolean, festivo_nombre?: string, casa?: string }>} [agendaDays]
 * @returns {{ drivesToWork: boolean, reason?: string, home: 'Borbotó'|'Moncada' }}
 */
export function isDrivingWorkday(dateObj, agendaDays = null) {
  const iso = toIsoDate(dateObj);
  const home = getHomeForDate(dateObj, agendaDays);
  const entry = agendaDays && agendaDays[iso];
  if (entry) {
    if (entry.trabaja && !entry.teletrabajo) {
      return { drivesToWork: true, home };
    }
    const reason = entry.teletrabajo
      ? 'Teletrabajo'
      : entry.festivo_nombre || (dateObj.getDay() === 0 || dateObj.getDay() === 6 ? 'Fin de semana' : 'Día libre');
    return { drivesToWork: false, reason, home };
  }

  const day = dateObj.getDay();
  if (day === 0 || day === 6) {
    return { drivesToWork: false, reason: 'Fin de semana', home };
  }
  if (FORD_NON_WORKING_DATES[iso]) {
    return { drivesToWork: false, reason: FORD_NON_WORKING_DATES[iso], home };
  }
  return { drivesToWork: true, home };
}

/**
 * Cuenta cuántos días laborales en coche han transcurrido
 * desde `startDate` (exclusivo) hasta `endDate` (inclusivo).
 */
export function countWorkdaysBetween(startDate, endDate, agendaDays = null) {
  const start = toLocalMidnight(startDate);
  const end = toLocalMidnight(endDate);
  if (end <= start) return 0;

  let count = 0;
  const cursor = new Date(start);
  cursor.setDate(cursor.getDate() + 1);
  while (cursor <= end) {
    if (isDrivingWorkday(cursor, agendaDays).drivesToWork) {
      count++;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

/**
 * Calcula los días laborales en coche y litros estimados consumidos por casa
 * entre `startDate` (exclusivo) y `endDate` (inclusivo).
 */
export function calculateBurnBetween(startDate, endDate, ratesByHome, agendaDays = null) {
  const start = toLocalMidnight(startDate);
  const end = toLocalMidnight(endDate);
  const workdaysByHome = { Borbotó: 0, Moncada: 0 };
  let workdaysElapsed = 0;
  let burnedLiters = 0;

  if (end <= start) {
    return { workdaysElapsed, burnedLiters, workdaysByHome };
  }

  const cursor = new Date(start);
  cursor.setDate(cursor.getDate() + 1);
  while (cursor <= end) {
    const check = isDrivingWorkday(cursor, agendaDays);
    if (check.drivesToWork) {
      workdaysElapsed++;
      workdaysByHome[check.home] = (workdaysByHome[check.home] || 0) + 1;
      burnedLiters += ratesByHome[check.home];
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return { workdaysElapsed, burnedLiters, workdaysByHome };
}

/**
 * Avanza `workdays` días laborales en coche a partir de `startDate`,
 * devolviendo la fecha objetivo y los días no laborables entre semana saltados.
 */
export function addWorkdays(startDate, workdays, agendaDays = null) {
  const cursor = toLocalMidnight(startDate);
  let remaining = Math.max(0, Math.floor(workdays));
  const skippedWeekdays = [];

  if (remaining === 0) {
    return { date: cursor, skippedWeekdays };
  }

  let guard = 0;
  while (remaining > 0 && guard < 180) {
    guard++;
    cursor.setDate(cursor.getDate() + 1);
    const check = isDrivingWorkday(cursor, agendaDays);
    if (check.drivesToWork) {
      remaining--;
    } else {
      const dow = cursor.getDay();
      if (dow >= 1 && dow <= 5 && check.reason) {
        skippedWeekdays.push({ iso: toIsoDate(cursor), reason: check.reason });
      }
    }
  }
  return { date: cursor, skippedWeekdays };
}

/**
 * Simula los próximos días laborales consumiendo la tasa real de cada casa
 * (Borbotó o Moncada) hasta agotar los litros útiles antes de reserva.
 */
export function forecastRefuelByHome(startDate, usableLiters, ratesByHome, agendaDays = null) {
  const start = toLocalMidnight(startDate);
  let remainingLiters = Math.max(0, usableLiters);
  let workdaysRemaining = 0;
  let lastValidDate = new Date(start);
  const skippedWeekdays = [];
  let pendingSkipped = [];

  const cursor = new Date(start);
  let guard = 0;
  while (guard < 180) {
    guard++;
    cursor.setDate(cursor.getDate() + 1);
    const check = isDrivingWorkday(cursor, agendaDays);
    if (check.drivesToWork) {
      const dayBurn = ratesByHome[check.home];
      if (remainingLiters >= dayBurn) {
        remainingLiters -= dayBurn;
        workdaysRemaining++;
        lastValidDate = new Date(cursor);
        if (pendingSkipped.length > 0) {
          skippedWeekdays.push(...pendingSkipped);
          pendingSkipped = [];
        }
      } else {
        const fraction = dayBurn > 0 ? remainingLiters / dayBurn : 0;
        return {
          date: lastValidDate,
          workdaysRemaining,
          workdaysRemainingExact: workdaysRemaining + fraction,
          skippedWeekdays,
        };
      }
    } else {
      const dow = cursor.getDay();
      if (dow >= 1 && dow <= 5 && check.reason) {
        pendingSkipped.push({ iso: toIsoDate(cursor), reason: check.reason });
      }
    }
  }

  return {
    date: lastValidDate,
    workdaysRemaining,
    workdaysRemainingExact: workdaysRemaining,
    skippedWeekdays,
  };
}

/**
 * Estima el estado actual del depósito hoy sin intervención del usuario,
 * respetando los días laborales y la casa (Borbotó / Moncada) de Agenda Óscar.
 *
 * @param {Object} config
 * @param {Date} [now]
 * @param {Record<string, Object>|null} [agendaDays]
 */
export function estimateTankState(config, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const ratesByHome = resolveRatesByHome(cfg);
  const today = toLocalMidnight(now);
  const lastDate = toLocalMidnight(cfg.lastUpdatedIso);
  const currentHome = getHomeForDate(today, agendaDays);
  const currentHomeRate = ratesByHome[currentHome];

  const calendarDaysSince = Math.max(
    0,
    Math.round((today.getTime() - lastDate.getTime()) / (24 * 60 * 60 * 1000))
  );
  const { workdaysElapsed, burnedLiters, workdaysByHome } = calculateBurnBetween(
    lastDate,
    today,
    ratesByHome,
    agendaDays
  );

  const estimatedLiters = Math.max(0, Math.min(cfg.capacityLiters, cfg.lastLiters - burnedLiters));
  const estimatedPct = Math.round((estimatedLiters / cfg.capacityLiters) * 100);
  const usableLiters = Math.max(0, estimatedLiters - cfg.reserveLiters);

  const {
    date: nextRefuelDate,
    workdaysRemaining,
    workdaysRemainingExact,
    skippedWeekdays,
  } = forecastRefuelByHome(today, usableLiters, ratesByHome, agendaDays);

  const needsCheckIn =
    calendarDaysSince >= (cfg.checkInIntervalDays || 5) || estimatedPct <= 25;

  const statusLevel =
    estimatedPct <= 20 ? 'danger' : estimatedPct <= 35 ? 'warn' : 'ok';

  return {
    estimatedLiters,
    estimatedPct,
    usableLiters,
    workdaysElapsed,
    workdaysByHome,
    workdaysRemaining,
    workdaysRemainingExact,
    nextRefuelDate,
    nextRefuelIso: toIsoDate(nextRefuelDate),
    skippedWeekdays,
    usingAgendaCalendar: Boolean(agendaDays && Object.keys(agendaDays).length > 0),
    calendarDaysSince,
    needsCheckIn,
    statusLevel,
    currentHome,
    litersPerWorkday: currentHomeRate,
    litersPerWorkdayByHome: ratesByHome,
    capacityLiters: cfg.capacityLiters,
    reserveLiters: cfg.reserveLiters,
  };
}

/**
 * Recalibra suavemente las tasas por casa según el consumo real observado.
 */
function recalibrateRatesByHome(ratesByHome, workdaysByHome, expectedBurned, realBurned, weight) {
  const borbotoDays = workdaysByHome.Borbotó || 0;
  const moncadaDays = workdaysByHome.Moncada || 0;
  const totalDays = borbotoDays + moncadaDays;
  const next = { ...ratesByHome };

  if (totalDays < 2 || realBurned <= 0 || expectedBurned <= 0) {
    return next;
  }

  if (borbotoDays > 0 && moncadaDays === 0) {
    const observed = realBurned / borbotoDays;
    if (observed >= 1.0 && observed <= 15.0) {
      next.Borbotó = Number((ratesByHome.Borbotó * (1 - weight) + observed * weight).toFixed(2));
    }
  } else if (moncadaDays > 0 && borbotoDays === 0) {
    const observed = realBurned / moncadaDays;
    if (observed >= 1.0 && observed <= 15.0) {
      next.Moncada = Number((ratesByHome.Moncada * (1 - weight) + observed * weight).toFixed(2));
    }
  } else {
    const ratio = realBurned / expectedBurned;
    if (ratio >= 0.3 && ratio <= 3.0) {
      const factor = 1 - weight + weight * ratio;
      next.Borbotó = Number(Math.max(1.0, Math.min(15.0, ratesByHome.Borbotó * factor)).toFixed(2));
      next.Moncada = Number(Math.max(1.0, Math.min(15.0, ratesByHome.Moncada * factor)).toFixed(2));
    }
  }

  return next;
}

/**
 * Actualiza el nivel de la aguja (%) cuando el usuario responde al check-in
 * periódico y recalibra suavemente el consumo L/día laboral de la casa usada.
 */
export function applyNeedleCheckIn(config, observedPct, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const ratesByHome = resolveRatesByHome(cfg);
  const pct = Math.max(0, Math.min(100, Number(observedPct)));
  const observedLiters = (pct / 100) * cfg.capacityLiters;

  const { workdaysElapsed, burnedLiters: expectedBurned, workdaysByHome } = calculateBurnBetween(
    cfg.lastUpdatedIso,
    now,
    ratesByHome,
    agendaDays
  );

  let nextRates = ratesByHome;
  if (workdaysElapsed >= 2 && observedLiters < cfg.lastLiters) {
    const realBurned = cfg.lastLiters - observedLiters;
    nextRates = recalibrateRatesByHome(ratesByHome, workdaysByHome, expectedBurned, realBurned, 0.3);
  }

  const currentHome = getHomeForDate(now, agendaDays);
  return {
    ...cfg,
    lastLiters: Number(observedLiters.toFixed(1)),
    lastUpdatedIso: toIsoDate(toLocalMidnight(now)),
    litersPerWorkday: nextRates[currentHome],
    litersPerWorkdayByHome: nextRates,
  };
}

/**
 * Registra un repostaje y recalibra consumo por casa si se indica el % final de la aguja.
 */
export function applyRefuel(config, refuel, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const ratesByHome = resolveRatesByHome(cfg);
  const current = estimateTankState(cfg, now, agendaDays);

  const litersAdded =
    refuel.litersAdded && refuel.litersAdded > 0
      ? Number(refuel.litersAdded)
      : refuel.euros > 0 && refuel.pricePerLiter > 0
      ? refuel.euros / refuel.pricePerLiter
      : 0;

  let newLiters;
  let nextRates = ratesByHome;

  if (typeof refuel.finalPct === 'number' && !Number.isNaN(refuel.finalPct)) {
    const pct = Math.max(5, Math.min(100, refuel.finalPct));
    newLiters = (pct / 100) * cfg.capacityLiters;

    const { workdaysElapsed, burnedLiters: expectedBurned, workdaysByHome } = calculateBurnBetween(
      cfg.lastUpdatedIso,
      now,
      ratesByHome,
      agendaDays
    );
    if (workdaysElapsed >= 2 && litersAdded > 0) {
      const litersBeforeRefuel = Math.max(0, newLiters - litersAdded);
      const realBurned = cfg.lastLiters - litersBeforeRefuel;
      nextRates = recalibrateRatesByHome(ratesByHome, workdaysByHome, expectedBurned, realBurned, 0.35);
    }
  } else {
    newLiters = Math.min(cfg.capacityLiters, current.estimatedLiters + litersAdded);
  }

  const currentHome = getHomeForDate(now, agendaDays);
  return {
    ...cfg,
    lastLiters: Number(newLiters.toFixed(1)),
    lastUpdatedIso: toIsoDate(toLocalMidnight(now)),
    litersPerWorkday: nextRates[currentHome],
    litersPerWorkdayByHome: nextRates,
  };
}

/**
 * Genera el contenido de un evento de calendario (.ics) como respaldo manual.
 */
export function buildRefuelIcs(tankState, carName = 'Peugeot 308') {
  const dt = tankState.nextRefuelDate;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const dateStr = `${y}${m}${d}`;
  const homeLabel = tankState.currentHome ? ` en ${tankState.currentHome}` : '';

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//RutaGasolina//ES',
    'BEGIN:VEVENT',
    `UID:repostar-${dateStr}@rutagasolina`,
    `DTSTART;VALUE=DATE:${dateStr}`,
    `SUMMARY:Coche: Repostar ${carName}`,
    `DESCRIPTION:Estimación automática (~${tankState.litersPerWorkday.toFixed(
      2
    )} L/día laboral${homeLabel}, margen ~15% antes de reserva). Abre RutaGasolina para elegir la mejor gasolinera.`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
