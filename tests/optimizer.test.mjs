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
    timeValueEurPerHour: 12,
  });

  const ids = picked.map((s) => s.id);
  assert.ok(!ids.includes('far'));
  assert.ok(!ids.includes('no-fuel'));
  assert.ok(ids.includes('on-route'));
  assert.ok(ids.includes('cheap-near'));
});

test('una gasolinera de paso gana a una más barata si el desvío y el atasco la encarecen', () => {
  const baseRoute = { distanceKm: 100, durationMin: 60, isLiveTraffic: false };

  const onRouteStation = { id: 'paso', brand: 'REPSOL DE PASO', price: 1.43 };
  const onRouteVia = { distanceKm: 100.4, durationMin: 61, isLiveTraffic: false };

  const cheapCongestedStation = { id: 'barata', brand: 'LOWCOST LEJANA', price: 1.39 };
  const cheapCongestedVia = { distanceKm: 108.5, durationMin: 74, isLiveTraffic: false };

  const params = {
    liters: 40,
    consumptionL100: 7.0,
    timeValueEurPerHour: 15,
    trafficMode: 'atasco',
    now: new Date('2026-12-17T18:30:00'),
  };

  const evalPaso = evaluateStation(onRouteStation, baseRoute, onRouteVia, params);
  const evalBarata = evaluateStation(cheapCongestedStation, baseRoute, cheapCongestedVia, params);

  const { ranked, summary } = rankEvaluatedStations([evalBarata, evalPaso]);

  assert.equal(ranked[0].id, 'paso');
  assert.equal(ranked[1].id, 'barata');
  assert.ok(ranked[0].totalRealCostEur < ranked[1].totalRealCostEur);
  assert.ok(summary.reason.includes('LOWCOST LEJANA'));
});

test('modo TomTom en vivo no suma dos veces el retraso por tráfico', () => {
  const baseRoute = { distanceKm: 50, durationMin: 35, trafficDelayMin: 2, isLiveTraffic: true };
  const viaRoute = { distanceKm: 53, durationMin: 43, trafficDelayMin: 6, isLiveTraffic: true };
  const st = { id: 's1', brand: 'PLENOIL', price: 1.4 };

  const res = evaluateStation(st, baseRoute, viaRoute, {
    liters: 40,
    consumptionL100: 6.5,
    timeValueEurPerHour: 12,
  });

  // 43 - 35 = 8 min extra totales (4 min conducción libre + 4 min de atasco extra)
  assert.equal(res.totalExtraMin, 8);
  assert.equal(res.trafficDelayMin, 4);
  assert.equal(res.freeFlowExtraMin, 4);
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
