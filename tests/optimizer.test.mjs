import test from 'node:test';
import assert from 'node:assert/strict';

import { distanceToPolyline, haversineKm } from '../js/geo.js';
import {
  estimateTrafficProfile,
  evaluateStation,
  rankEvaluatedStations,
  selectCorridorCandidates,
} from '../js/optimizer.js';

test('haversineKm calcula correctamente la distancia Valencia-Alicante (~125 km en línea recta)', () => {
  const d = haversineKm(39.4699, -0.3763, 38.3452, -0.481);
  assert.ok(d > 120 && d < 130, `Distancia inesperada: ${d}`);
});

test('distanceToPolyline detecta distancia cero sobre un segmento y distancia perpendicular fuera', () => {
  const line = [
    [39.4, -0.4],
    [39.5, -0.4],
  ];
  const onLine = distanceToPolyline(39.45, -0.4, line);
  assert.ok(onLine.distanceKm < 0.01);

  const offLine = distanceToPolyline(39.45, -0.35, line);
  assert.ok(offLine.distanceKm > 3.5 && offLine.distanceKm < 5.0);
});

test('selectCorridorCandidates descarta estaciones lejanas y conserva tanto las de paso como las baratas', () => {
  const line = [
    [39.45, -0.38],
    [39.35, -0.38],
  ];
  const stations = [
    { id: 'far', lat: 39.4, lon: -0.9, prices: { g95: 1.1 } },
    { id: 'on-route', lat: 39.4, lon: -0.38, prices: { g95: 1.45 } },
    { id: 'cheap-near', lat: 39.4, lon: -0.41, prices: { g95: 1.35 } },
    { id: 'no-fuel', lat: 39.4, lon: -0.38, prices: { diesel: 1.3 } },
  ];

  const picked = selectCorridorCandidates(stations, line, {
    fuelType: 'g95',
    maxDetourKm: 5,
    liters: 45,
    consumptionL100: 6.5,
  });

  const ids = picked.map((s) => s.id);
  assert.ok(!ids.includes('far'));
  assert.ok(!ids.includes('no-fuel'));
  assert.ok(ids.includes('on-route'));
  assert.ok(ids.includes('cheap-near'));
});

test('ahorrar 5 € reales por +8 min extra gana #1 incluso si pasa unos minutos del límite', () => {
  const baseRoute = { distanceKm: 35, durationMin: 30, isLiveTraffic: true, trafficDelayMin: 2 };

  // De paso cara: 1.50 €/L × 45 L = 67.50 €, +2 min desvío + 5 min surtidor = 7 min
  const expensiveOnRoute = { id: 'cara', brand: 'REPSOL V-31', price: 1.50 };
  const expensiveVia = { distanceKm: 35.5, durationMin: 32, isLiveTraffic: true, trafficDelayMin: 2 };

  // Barata: 1.38 €/L × 45 L + ~0.35 € desvío ≈ 62.45 € (~5 € menos!), +10 min desvío + 5 min = 15 min (+8 min vs cara)
  const cheapWorthIt = { id: 'barata', brand: 'PLENOIL', price: 1.38 };
  const cheapVia = { distanceKm: 39.5, durationMin: 40, isLiveTraffic: true, trafficDelayMin: 4 };

  const params = {
    liters: 45,
    consumptionL100: 6.5,
    maxTimeMin: 12, // incluso con límite estricto de 12 min, 15 min por ahorrar ~5 € debe ganar #1
  };

  const evalCara = evaluateStation(expensiveOnRoute, baseRoute, expensiveVia, params);
  const evalBarata = evaluateStation(cheapWorthIt, baseRoute, cheapVia, params);

  const { ranked } = rankEvaluatedStations([evalCara, evalBarata]);

  assert.equal(ranked[0].id, 'barata');
  assert.equal(ranked[0].highValueFlex, true);
  assert.ok(ranked[0].savingsVsFastestEur > 4.5);
});

test('ahorrar muy poco (0,40 €) por un desvío largo fuera de límite NO gana a la de paso', () => {
  const baseRoute = { distanceKm: 35, durationMin: 30, isLiveTraffic: true, trafficDelayMin: 0 };

  const onRouteStation = { id: 'paso', brand: 'DE PASO', price: 1.42 };
  const onRouteVia = { distanceKm: 35.4, durationMin: 31, isLiveTraffic: true, trafficDelayMin: 0 };

  const slightlyCheaperSlow = { id: 'lenta', brand: 'LENTA LEJANA', price: 1.40 };
  const slowVia = { distanceKm: 41.0, durationMin: 47, isLiveTraffic: true, trafficDelayMin: 6 };

  const params = {
    liters: 40,
    consumptionL100: 7.0,
    maxTimeMin: 15,
  };

  const evalPaso = evaluateStation(onRouteStation, baseRoute, onRouteVia, params);
  const evalLenta = evaluateStation(slightlyCheaperSlow, baseRoute, slowVia, params);

  const { ranked, summary } = rankEvaluatedStations([evalLenta, evalPaso]);

  assert.equal(ranked[0].id, 'paso');
  assert.equal(ranked[1].id, 'lenta');
  assert.equal(ranked[1].exceedsMaxTime, true);
  assert.match(summary.reason, /LENTA LEJANA/);
  assert.match(summary.reason, /,/);
});

test('modo TomTom en vivo calcula tiempo total (desvío real con tráfico + 5 min parada) sin doble conteo', () => {
  const baseRoute = { distanceKm: 50, durationMin: 35, trafficDelayMin: 2, isLiveTraffic: true };
  const viaRoute = { distanceKm: 53, durationMin: 43, trafficDelayMin: 6, isLiveTraffic: true };
  const st = { id: 's1', brand: 'PLENOIL', price: 1.4 };

  const res = evaluateStation(st, baseRoute, viaRoute, {
    liters: 40,
    consumptionL100: 6.5,
    maxTimeMin: 15,
    refuelStopMin: 5,
  });

  // 43 - 35 = 8 min desvío con tráfico + 5 min parada = 13 min totales
  assert.equal(res.detourDriveMin, 8);
  assert.equal(res.trafficDelayMin, 4);
  assert.equal(res.totalStopTimeMin, 13);
  assert.equal(res.exceedsMaxTime, false);
  assert.equal(res.trafficSource, 'live');
});

test('estimateTrafficProfile detecta hora punta laboral y modos manuales', () => {
  const rush = estimateTrafficProfile(new Date('2026-12-17T08:15:00'), 'auto');
  assert.equal(rush.level, 'high');

  const night = estimateTrafficProfile(new Date('2026-12-17T02:30:00'), 'auto');
  assert.equal(night.level, 'low');

  const manual = estimateTrafficProfile(new Date('2026-12-17T02:30:00'), 'atasco');
  assert.equal(manual.level, 'high');
});
