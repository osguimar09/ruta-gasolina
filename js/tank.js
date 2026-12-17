/**
 * Estimador automático de depósito y fecha de próximo repostaje.
 *
 * Precalibrado para un Peugeot 308 (~2010, depósito 60 L) usando el consumo
 * real por día laboral (L–V) y auto-calibración suave cuando el usuario
 * responde al check-in periódico de la aguja o registra un repostaje.
 */

export const DEFAULT_TANK_CONFIG = {
  carName: 'Peugeot 308 (2010)',
  capacityLiters: 60,
  reserveLiters: 9, // ~15 % del depósito para no apurar hasta reserva
  // Calibración real inicial: 55 € a 1,489 €/L = 36,94 L en 9 días laborales -> 4,10 L/día laboral
  litersPerWorkday: 4.1,
  lastUpdatedIso: '2026-12-17',
  lastLiters: 45, // 75 % de 60 L
  checkInIntervalDays: 5,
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
 * Cuenta cuántos días laborales (lunes a viernes) han transcurrido
 * desde `startDate` (exclusivo) hasta `endDate` (inclusivo).
 * @param {Date|string} startDate
 * @param {Date|string} endDate
 * @returns {number}
 */
export function countWorkdaysBetween(startDate, endDate) {
  const start = toLocalMidnight(startDate);
  const end = toLocalMidnight(endDate);
  if (end <= start) return 0;

  let count = 0;
  const cursor = new Date(start);
  cursor.setDate(cursor.getDate() + 1);
  while (cursor <= end) {
    const day = cursor.getDay();
    if (day >= 1 && day <= 5) count++;
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

/**
 * Suma `workdays` días laborales (lunes a viernes) a partir de `startDate`.
 * @param {Date|string} startDate
 * @param {number} workdays
 * @returns {Date}
 */
export function addWorkdays(startDate, workdays) {
  const cursor = toLocalMidnight(startDate);
  let remaining = Math.max(0, Math.floor(workdays));

  while (remaining > 0) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();
    if (day >= 1 && day <= 5) {
      remaining--;
    }
  }
  return cursor;
}

/**
 * Estima el estado actual del depósito hoy sin intervención del usuario.
 * @param {Object} config
 * @param {Date} [now]
 */
export function estimateTankState(config, now = new Date()) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const today = toLocalMidnight(now);
  const lastDate = toLocalMidnight(cfg.lastUpdatedIso);

  const calendarDaysSince = Math.max(
    0,
    Math.round((today.getTime() - lastDate.getTime()) / (24 * 60 * 60 * 1000))
  );
  const workdaysElapsed = countWorkdaysBetween(lastDate, today);

  const burnedLiters = workdaysElapsed * cfg.litersPerWorkday;
  const estimatedLiters = Math.max(0, Math.min(cfg.capacityLiters, cfg.lastLiters - burnedLiters));
  const estimatedPct = Math.round((estimatedLiters / cfg.capacityLiters) * 100);

  const usableLiters = Math.max(0, estimatedLiters - cfg.reserveLiters);
  const workdaysRemainingExact =
    cfg.litersPerWorkday > 0 ? usableLiters / cfg.litersPerWorkday : 0;
  const workdaysRemaining = Math.floor(workdaysRemainingExact);

  const nextRefuelDate = addWorkdays(today, workdaysRemaining);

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
 *
 * @param {Object} config
 * @param {number} observedPct  (0..100)
 * @param {Date} [now]
 * @returns {Object} nueva configuración
 */
export function applyNeedleCheckIn(config, observedPct, now = new Date()) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const pct = Math.max(0, Math.min(100, Number(observedPct)));
  const observedLiters = (pct / 100) * cfg.capacityLiters;
  const workdaysElapsed = countWorkdaysBetween(cfg.lastUpdatedIso, now);

  let nextRate = cfg.litersPerWorkday;
  if (workdaysElapsed >= 2 && observedLiters < cfg.lastLiters) {
    const observedRate = (cfg.lastLiters - observedLiters) / workdaysElapsed;
    // Filtramos valores absurdos (ej. si repostó sin avisar) y suavizamos (70% histórico + 30% nuevo)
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
 * Registra un repostaje (euros + precio/L, o litros directos + % final de la aguja).
 * Si el usuario indica el % final de la aguja y pasaron >= 2 días laborales, recalibra consumo.
 *
 * @param {Object} config
 * @param {{ euros?: number, pricePerLiter?: number, litersAdded?: number, finalPct?: number|null }} refuel
 * @param {Date} [now]
 * @returns {Object} nueva configuración
 */
export function applyRefuel(config, refuel, now = new Date()) {
  const cfg = { ...DEFAULT_TANK_CONFIG, ...config };
  const current = estimateTankState(cfg, now);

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

    // Si sabemos cuántos litros añadimos y qué nivel teníamos antes, inferimos consumo real
    const workdaysElapsed = countWorkdaysBetween(cfg.lastUpdatedIso, now);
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
 * Genera el contenido de un evento de calendario (.ics) para recordar repostar.
 * @param {Object} tankState
 * @param {string} carName
 * @returns {string}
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
    `SUMMARY:Repostar ${carName} (estimación RutaGasolina)`,
    `DESCRIPTION:Estimación automática basada en ~${tankState.litersPerWorkday.toFixed(
      2
    )} L/día laboral. Abre RutaGasolina para elegir la gasolinera óptima en tu trayecto.`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
