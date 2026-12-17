import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TANK_CONFIG,
  addWorkdays,
  applyNeedleCheckIn,
  applyRefuel,
  buildRefuelIcs,
  countWorkdaysBetween,
  estimateTankState,
  toIsoDate,
} from '../js/tank.js';

test('countWorkdaysBetween cuenta solo días laborales en coche y salta festivos Ford (Navidad 25 dic)', () => {
  // Jue 17 dic -> Lun 28 dic: vie 18, lun 21, mar 22, mié 23, jue 24, (vie 25 Navidad NO), lun 28 = 6 días
  assert.equal(countWorkdaysBetween('2026-12-17', '2026-12-28'), 6);
  // Viernes 18 dic -> Domingo 20 dic: 0 días laborales
  assert.equal(countWorkdaysBetween('2026-12-18', '2026-12-20'), 0);
});

test('addWorkdays salta sábados, domingos y festivos Ford (25 dic -> mié 30 dic)', () => {
  // Jue 17 dic + 8 días laborales (saltando 25 dic Navidad) = Mié 30 dic 2026
  const { date, skippedWeekdays } = addWorkdays('2026-12-17', 8);
  assert.equal(toIsoDate(date), '2026-12-30');
  assert.equal(skippedWeekdays.length, 1);
  assert.equal(skippedWeekdays[0].iso, '2026-12-25');
});

test('estimateTankState respeta días libres y teletrabajo sincronizados desde Agenda Óscar', () => {
  const agendaDays = {
    '2026-12-18': { trabaja: true, teletrabajo: false },
    '2026-12-21': { trabaja: true, teletrabajo: true }, // teletrabajo -> NO quema gasolina
    '2026-12-22': { trabaja: true, teletrabajo: false },
    '2026-12-23': { trabaja: true, teletrabajo: false },
    '2026-12-24': { trabaja: false, teletrabajo: false, festivo_nombre: 'Nochebuena libre' },
    '2026-12-25': { trabaja: false, teletrabajo: false, festivo_nombre: 'Navidad' },
    '2026-12-28': { trabaja: true, teletrabajo: false },
    '2026-12-29': { trabaja: true, teletrabajo: false },
    '2026-12-30': { trabaja: true, teletrabajo: false },
    '2026-12-31': { trabaja: true, teletrabajo: false },
    '2027-01-01': { trabaja: false, teletrabajo: false, festivo_nombre: 'Año Nuevo' },
    '2027-01-04': { trabaja: true, teletrabajo: false },
  };

  // 8 días con coche: 18, 22, 23, 28, 29, 30, 31 dic y 4 ene (saltando 21 teletrabajo, 24 libre, 25 Navidad, 1 ene Año Nuevo)
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17), agendaDays);
  assert.equal(state.workdaysRemaining, 8);
  assert.equal(state.nextRefuelIso, '2027-01-04');
  assert.equal(state.usingAgendaCalendar, true);
  assert.ok(state.skippedWeekdays.some((s) => s.iso === '2026-12-21'));
  assert.ok(state.skippedWeekdays.some((s) => s.iso === '2026-12-24'));
});

test('estimateTankState con Peugeot 308 al 75% el 17/12 estima 8 días laborales y apunta al 30/12', () => {
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17));
  assert.equal(state.estimatedLiters, 45);
  assert.equal(state.estimatedPct, 75);
  assert.equal(state.usableLiters, 36);
  assert.equal(state.workdaysRemaining, 8);
  assert.equal(state.nextRefuelIso, '2026-12-30');
  assert.equal(state.needsCheckIn, false);
});

test('estimateTankState pide check-in tras 5 días o al bajar del 25%', () => {
  const after5Days = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 22));
  assert.equal(after5Days.needsCheckIn, true);
  assert.equal(after5Days.workdaysElapsed, 3);
  assert.ok(after5Days.estimatedLiters < 35);
});

test('applyNeedleCheckIn recalibra suavemente el consumo L/día laboral', () => {
  const updated = applyNeedleCheckIn(DEFAULT_TANK_CONFIG, (25 / 60) * 100, new Date(2026, 11, 24));
  assert.equal(updated.lastUpdatedIso, '2026-12-24');
  assert.ok(updated.litersPerWorkday > 3.9 && updated.litersPerWorkday < 4.15);
});

test('applyRefuel suma litros desde euros/precio y recalibra consumo con % final', () => {
  const updated = applyRefuel(
    DEFAULT_TANK_CONFIG,
    { euros: 40, pricePerLiter: 1.48, finalPct: 75 },
    new Date(2026, 11, 30)
  );
  assert.equal(updated.lastLiters, 45);
  assert.equal(updated.lastUpdatedIso, '2026-12-30');
  assert.ok(updated.litersPerWorkday > 3.5 && updated.litersPerWorkday < 4.5);
});

test('buildRefuelIcs genera un evento de calendario válido', () => {
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17));
  const ics = buildRefuelIcs(state, 'Peugeot 308');
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261230'));
  assert.ok(ics.includes('Repostar Peugeot 308'));
});
