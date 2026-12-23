import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RATES_BY_HOME,
  DEFAULT_TANK_CONFIG,
  addWorkdays,
  applyNeedleCheckIn,
  applyRefuel,
  buildRefuelIcs,
  countWorkdaysBetween,
  estimateTankState,
  getHomeForDate,
  toIsoDate,
} from '../js/tank.js';

test('getHomeForDate replica la rotación quincenal de Agenda Óscar y respeta overrides manuales', () => {
  // 2026-10-12 (lun) arranca Moncada -> 2026-12-18 (vie) es Moncada, 2026-12-21 (lun) es Borbotó, 2027-01-04 (lun) es Moncada
  assert.equal(getHomeForDate('2026-12-18'), 'Moncada');
  assert.equal(getHomeForDate('2026-12-21'), 'Borbotó');
  assert.equal(getHomeForDate('2026-12-23'), 'Borbotó');
  assert.equal(getHomeForDate('2027-01-04'), 'Moncada');

  // Override manual desde Agenda Óscar
  const agendaDays = { '2026-12-23': { casa: 'Moncada', trabaja: true } };
  assert.equal(getHomeForDate('2026-12-23', agendaDays), 'Moncada');
});

test('calibración por casa: en Borbotó 3,5 días laborales equivalen a ~25 % del depósito (15 L)', () => {
  const burnedIn3Point5Days = DEFAULT_RATES_BY_HOME.Borbotó * 3.5;
  const pctOf60L = (burnedIn3Point5Days / 60) * 100;
  assert.ok(pctOf60L >= 24.9 && pctOf60L <= 25.1);
  assert.ok(DEFAULT_RATES_BY_HOME.Moncada > DEFAULT_RATES_BY_HOME.Borbotó);
});

test('countWorkdaysBetween cuenta solo días laborales en coche y salta festivos Ford (Navidad 25 dic)', () => {
  // Jue 17 dic -> Lun 28 dic: vie 18, lun 21, mar 22, mié 23, jue 24, (vie 25 Navidad NO), lun 28 = 6 días
  assert.equal(countWorkdaysBetween('2026-12-17', '2026-12-28'), 6);
  // Viernes 18 dic -> Domingo 20 dic: 0 días laborales
  assert.equal(countWorkdaysBetween('2026-12-18', '2026-12-20'), 0);
});

test('addWorkdays salta sábados, domingos y festivos Ford (25 dic -> mié 30 dic)', () => {
  const { date, skippedWeekdays } = addWorkdays('2026-12-17', 8);
  assert.equal(toIsoDate(date), '2026-12-30');
  assert.equal(skippedWeekdays.length, 1);
  assert.equal(skippedWeekdays[0].iso, '2026-12-25');
});

test('estimateTankState respeta días libres, teletrabajo y casa sincronizados desde Agenda Óscar', () => {
  const agendaDays = {
    '2026-12-18': { casa: 'Moncada', trabaja: true, teletrabajo: false },
    '2026-12-21': { casa: 'Borbotó', trabaja: true, teletrabajo: true }, // teletrabajo -> NO quema gasolina
    '2026-12-22': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2026-12-23': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2026-12-24': { casa: 'Borbotó', trabaja: false, teletrabajo: false, festivo_nombre: 'Nochebuena libre' },
    '2026-12-25': { casa: 'Borbotó', trabaja: false, teletrabajo: false, festivo_nombre: 'Navidad' },
    '2026-12-28': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2026-12-29': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2026-12-30': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2026-12-31': { casa: 'Borbotó', trabaja: true, teletrabajo: false },
    '2027-01-01': { casa: 'Borbotó', trabaja: false, teletrabajo: false, festivo_nombre: 'Año Nuevo' },
    '2027-01-04': { casa: 'Moncada', trabaja: true, teletrabajo: false },
  };

  // 36 L útiles: vie 18 (Moncada 4.85) + 6 días Borbotó (6 * 4.29 = 25.74) = 30.59 L; quedan 5.41 L >= 4.85 L -> aguanta lun 4 ene (8 días)
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 17), agendaDays);
  assert.equal(state.currentHome, 'Moncada');
  assert.equal(state.workdaysRemaining, 8);
  assert.equal(state.nextRefuelIso, '2027-01-04');
  assert.equal(state.usingAgendaCalendar, true);
  assert.ok(state.skippedWeekdays.some((s) => s.iso === '2026-12-21'));
  assert.ok(state.skippedWeekdays.some((s) => s.iso === '2026-12-24'));
});

test('estimateTankState diferencia autonomía entre estar en Borbotó vs Moncada', () => {
  // 2026-12-21..2026-12-31 es Borbotó; comparamos con un override todo Moncada
  const baseCfg = { ...DEFAULT_TANK_CONFIG, lastUpdatedIso: '2026-12-21', lastLiters: 45 }; // 36 L útiles
  const borbotoState = estimateTankState(baseCfg, new Date(2026, 11, 21));
  const allMoncada = {};
  for (let d = 21; d <= 31; d++) {
    allMoncada[`2026-12-${String(d).padStart(2, '0')}`] = {
      casa: 'Moncada',
      trabaja: d !== 25 && d !== 26 && d !== 27,
      teletrabajo: false,
    };
  }
  const moncadaState = estimateTankState(baseCfg, new Date(2026, 11, 21), allMoncada);

  assert.equal(borbotoState.currentHome, 'Borbotó');
  assert.equal(moncadaState.currentHome, 'Moncada');
  // 36 / 4.29 = 8.39 días en Borbotó vs 36 / 4.85 = 7.42 días en Moncada
  assert.equal(borbotoState.workdaysRemaining, 8);
  assert.equal(moncadaState.workdaysRemaining, 7);
});

test('estimateTankState pide check-in tras 5 días o al bajar del 25%', () => {
  const after5Days = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 22));
  assert.equal(after5Days.needsCheckIn, true);
  assert.equal(after5Days.workdaysElapsed, 3); // vie 18 (Moncada) + lun 21 (Borbotó) + mar 22 (Borbotó)
  assert.deepEqual(after5Days.workdaysByHome, { Borbotó: 2, Moncada: 1 });
  assert.ok(after5Days.estimatedLiters < 32);
});

test('applyNeedleCheckIn recalibra solo la casa usada cuando todos los días son de Borbotó', () => {
  const startCfg = { ...DEFAULT_TANK_CONFIG, lastUpdatedIso: '2026-12-21', lastLiters: 45 };
  // Mar 22, mié 23, jue 24 = 3 días en Borbotó. Supongamos que gastó 15 L (30 L -> 50%) = 5 L/día observado
  const updated = applyNeedleCheckIn(startCfg, 50, new Date(2026, 11, 24));
  assert.equal(updated.lastUpdatedIso, '2026-12-24');
  assert.ok(updated.litersPerWorkdayByHome.Borbotó > DEFAULT_RATES_BY_HOME.Borbotó);
  assert.equal(updated.litersPerWorkdayByHome.Moncada, DEFAULT_RATES_BY_HOME.Moncada);
});

test('applyRefuel suma litros desde euros/precio y recalibra consumo con % final', () => {
  const updated = applyRefuel(
    DEFAULT_TANK_CONFIG,
    { euros: 40, pricePerLiter: 1.48, finalPct: 75 },
    new Date(2026, 11, 30)
  );
  assert.equal(updated.lastLiters, 45);
  assert.equal(updated.lastUpdatedIso, '2026-12-30');
  assert.ok(updated.litersPerWorkdayByHome.Borbotó > 3.5 && updated.litersPerWorkdayByHome.Borbotó < 5.0);
});

test('buildRefuelIcs genera un evento de calendario válido con la casa actual', () => {
  const state = estimateTankState(DEFAULT_TANK_CONFIG, new Date(2026, 11, 21));
  const ics = buildRefuelIcs(state, 'Peugeot 308');
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('Repostar Peugeot 308'));
  assert.ok(ics.includes('Borbotó'));
});
