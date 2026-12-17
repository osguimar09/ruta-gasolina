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

test('countWorkdaysBetween cuenta solo lunes a viernes', () => {
  // Jueves 17 dic -> Lunes 21 dic: viernes 18 y lunes 21 = 2 días laborales
  assert.equal(countWorkdaysBetween('2026-12-17', '2026-12-21'), 2);
  // Viernes 18 dic -> Domingo 20 dic: 0 días laborales
  assert.equal(countWorkdaysBetween('2026-12-18', '2026-12-20'), 0);
});

test('addWorkdays salta sábados y domingos', () => {
  // Jueves 17 dic + 8 días laborales = Martes 29 dic 2026
  const target = addWorkdays('2026-12-17', 8);
  assert.equal(toIsoDate(target), '2026-12-29');
});

test('estimateTankState con Peugeot 308 al 75% el 17/12 estima ~8 días laborales restantes', () => {
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17));
  assert.equal(state.estimatedLiters, 45);
  assert.equal(state.estimatedPct, 75);
  assert.equal(state.usableLiters, 36);
  // 36 / 4.10 = 8.78 -> 8 días laborales completos
  assert.equal(state.workdaysRemaining, 8);
  assert.equal(state.nextRefuelIso, '2026-12-29');
  assert.equal(state.needsCheckIn, false);
});

test('estimateTankState pide check-in tras 5 días o al bajar del 25%', () => {
  const after5Days = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 22));
  assert.equal(after5Days.needsCheckIn, true);
  assert.equal(after5Days.workdaysElapsed, 3); // vie 18, lun 21, mar 22
  assert.ok(after5Days.estimatedLiters < 35);
});

test('applyNeedleCheckIn recalibra suavemente el consumo L/día laboral', () => {
  // 5 días laborales después (jue 24 dic): si baja de 45 L a 25 L -> 20 L / 5 = 4.0 L/día
  const updated = applyNeedleCheckIn(DEFAULT_TANK_CONFIG, (25 / 60) * 100, new Date(2026, 11, 24));
  assert.equal(updated.lastUpdatedIso, '2026-12-24');
  assert.ok(updated.litersPerWorkday > 3.9 && updated.litersPerWorkday < 4.15);
});

test('applyRefuel suma litros desde euros/precio y recalibra consumo con % final', () => {
  // 8 días laborales después (mar 29 dic), echa 40 € a 1.48 €/L (~27 L) y sube al 75% (45 L)
  const updated = applyRefuel(
    DEFAULT_TANK_CONFIG,
    { euros: 40, pricePerLiter: 1.48, finalPct: 75 },
    new Date(2026, 11, 29)
  );
  assert.equal(updated.lastLiters, 45);
  assert.equal(updated.lastUpdatedIso, '2026-12-29');
  assert.ok(updated.litersPerWorkday > 3.5 && updated.litersPerWorkday < 4.5);
});

test('buildRefuelIcs genera un evento de calendario válido', () => {
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17));
  const ics = buildRefuelIcs(state, 'Peugeot 308');
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261229'));
  assert.ok(ics.includes('Repostar Peugeot 308'));
});
