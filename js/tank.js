/**
 * Estimador automático de depósito y fecha de próximo repostaje.
 *
 * Precalibrado para un Peugeot 308 (~2010, depósito 60 L) usando el consumo
 * real por día laboral en coche (Almussafes) y los días laborales reales de
 * Agenda Óscar (trabaja && !teletrabajo), con respaldo offline del calendario
 * oficial Ford Almussafes 2026–2027.
 */

export const DEFAULT_TANK_CONFIG = {
  carName: 'Peugeot 308 (2010)',
  capacityLiters: 60,
  reserveLiters: 9, // ~15 % del depósito de margen antes de reserva
  // Calibración real: 55 € a 1,489 €/L = 36,94 L en 9 días laborales -> 4,10 L/día laboral
  litersPerWorkday: 4.1,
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
 * Determina si un día concreto es día laboral CON DESPLAZAMIENTO en coche.
 * Prioriza los datos reales sincronizados desde Agenda Óscar (`agendaDays`);
 * si un día no está en caché, usa L–V excluyendo `FORD_NON_WORKING_DATES`.
 *
 * @param {Date} dateObj
 * @param {Record<string, { trabaja: boolean, teletrabajo?: boolean, festivo_nombre?: string }>} [agendaDays]
 * @returns {{ drivesToWork: boolean, reason?: string }}
 */
export function isDrivingWorkday(dateObj, agendaDays = null) {
  const iso = toIsoDate(dateObj);
  const entry = agendaDays && agendaDays[iso];
  if (entry) {
    if (entry.trabaja && !entry.teletrabajo) {
      return { drivesToWork: true };
    }
    const reason = entry.teletrabajo
      ? 'Teletrabajo'
      : entry.festivo_nombre || (dateObj.getDay() === 0 || dateObj.getDay() === 6 ? 'Fin de semana' : 'Día libre');
    return { drivesToWork: false, reason };
  }

  const day = dateObj.getDay();
  if (day === 0 || day === 6) {
    return { drivesToWork: false, reason: 'Fin de semana' };
  }
  if (FORD_NON_WORKING_DATES[iso]) {
    return { drivesToWork: false, reason: FORD_NON_WORKING_DATES[iso] };
  }
  return { drivesToWork: true };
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
 * Avanza `workdays` días laborales en coche a partir de `startDate`,
 * devolviendo la fecha objetivo y los días no laborables entre semana saltados.
 */
export function addWorkdays(startDate, workdays, agendaDays = null) {
  const cursor = toLocalMidnight(startDate);
  let remaining = Math.max(0, Math.floor(workdays));
  const skippedWeekdays = [];

  if (remaining === 0) {
    // Si hay que repostar ya, devolvemos hoy (o el próximo día laboral si hoy no trabaja)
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
 * Estima el estado actual del depósito hoy sin intervención del usuario,
 * respetando los días laborales reales de Agenda Óscar (si están sincronizados).
 *
 * @param {Object} config
 * @param {Date} [now]
 * @param {Record<string, Object>|null} [agendaDays]
 */
export function estimateTankState(config, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const today = toLocalMidnight(now);
  const lastDate = toLocalMidnight(cfg.lastUpdatedIso);

  const calendarDaysSince = Math.max(
    0,
    Math.round((today.getTime() - lastDate.getTime()) / (24 * 60 * 60 * 1000))
  );
  const workdaysElapsed = countWorkdaysBetween(lastDate, today, agendaDays);

  const burnedLiters = workdaysElapsed * cfg.litersPerWorkday;
  const estimatedLiters = Math.max(0, Math.min(cfg.capacityLiters, cfg.lastLiters - burnedLiters));
  const estimatedPct = Math.round((estimatedLiters / cfg.capacityLiters) * 100);

  const usableLiters = Math.max(0, estimatedLiters - cfg.reserveLiters);
  const workdaysRemainingExact =
    cfg.litersPerWorkday > 0 ? usableLiters / cfg.litersPerWorkday : 0;
  const workdaysRemaining = Math.floor(workdaysRemainingExact);

  const { date: nextRefuelDate, skippedWeekdays } = addWorkdays(
    today,
    workdaysRemaining,
    agendaDays
  );

  const needsCheckIn =
    calendarDaysSince >= (cfg.checkInIntervalDays || 5) || estimatedPct <= 25;

  const statusLevel =
    estimatedPct <= 20 ? 'danger' : estimatedPct <= 35 ? 'warn' : 'ok';

  return {
    estimatedLiters,
    estimatedPct,
    usableLiters,
    workdaysElapsed,
    workdaysRemaining,
    workdaysRemainingExact,
    nextRefuelDate,
    nextRefuelIso: toIsoDate(nextRefuelDate),
    skippedWeekdays,
    usingAgendaCalendar: Boolean(agendaDays && Object.keys(agendaDays).length > 0),
    calendarDaysSince,
    needsCheckIn,
    statusLevel,
    litersPerWorkday: cfg.litersPerWorkday,
    capacityLiters: cfg.capacityLiters,
    reserveLiters: cfg.reserveLiters,
  };
}

/**
 * Actualiza el nivel de la aguja (%) cuando el usuario responde al check-in
 * periódico y recalibra suavemente el consumo L/día laboral si pasaron >= 2 días laborales.
 */
export function applyNeedleCheckIn(config, observedPct, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const pct = Math.max(0, Math.min(100, Number(observedPct)));
  const observedLiters = (pct / 100) * cfg.capacityLiters;
  const workdaysElapsed = countWorkdaysBetween(cfg.lastUpdatedIso, now, agendaDays);

  let nextRate = cfg.litersPerWorkday;
  if (workdaysElapsed >= 2 && observedLiters < cfg.lastLiters) {
    const observedRate = (cfg.lastLiters - observedLiters) / workdaysElapsed;
    if (observedRate >= 1.0 && observedRate <= 15.0) {
      nextRate = Number((cfg.litersPerWorkday * 0.7 + observedRate * 0.3).toFixed(2));
    }
  }

  return {
    ...cfg,
    lastLiters: Number(observedLiters.toFixed(1)),
    lastUpdatedIso: toIsoDate(toLocalMidnight(now)),
    litersPerWorkday: nextRate,
  };
}

/**
 * Registra un repostaje y recalibra consumo si se indica el % final de la aguja.
 */
export function applyRefuel(config, refuel, now = new Date(), agendaDays = null) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const current = estimateTankState(cfg, now, agendaDays);

  const litersAdded =
    refuel.litersAdded && refuel.litersAdded > 0
      ? Number(refuel.litersAdded)
      : refuel.euros > 0 && refuel.pricePerLiter > 0
      ? refuel.euros / refuel.pricePerLiter
      : 0;

  let newLiters;
  let nextRate = cfg.litersPerWorkday;

  if (typeof refuel.finalPct === 'number' && !Number.isNaN(refuel.finalPct)) {
    const pct = Math.max(5, Math.min(100, refuel.finalPct));
    newLiters = (pct / 100) * cfg.capacityLiters;

    const workdaysElapsed = countWorkdaysBetween(cfg.lastUpdatedIso, now, agendaDays);
    if (workdaysElapsed >= 2 && litersAdded > 0) {
      const litersBeforeRefuel = Math.max(0, newLiters - litersAdded);
      const realBurned = cfg.lastLiters - litersBeforeRefuel;
      const observedRate = realBurned / workdaysElapsed;
      if (observedRate >= 1.0 && observedRate <= 15.0) {
        nextRate = Number((cfg.litersPerWorkday * 0.65 + observedRate * 0.35).toFixed(2));
      }
    }
  } else {
    newLiters = Math.min(cfg.capacityLiters, current.estimatedLiters + litersAdded);
  }

  return {
    ...cfg,
    lastLiters: Number(newLiters.toFixed(1)),
    lastUpdatedIso: toIsoDate(toLocalMidnight(now)),
    litersPerWorkday: nextRate,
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
    )} L/día laboral, margen ~15% antes de reserva). Abre RutaGasolina para elegir la mejor gasolinera.`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
