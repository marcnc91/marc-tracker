// Ejecutar desde la raíz del repo: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../resumen.js');

const ex = (id, sets) => ({ name: id, exerciseId: id, sets: sets.map(([w, r]) => ({ weight: String(w), reps: String(r), done: true })) });
const w = (date, exercises) => ['workout-' + date, { date, viaId: 1, exercises }];

test('cuenta entrenos, series, reps, volumen y récords del periodo', () => {
  const s = Object.fromEntries([
    w('2026-10-01', [ex('press', [[40, 10]])]),                       // antes del periodo: marca el mejor previo
    w('2026-11-02', [ex('press', [[40, 10], [42.5, 8]]), ex('remo', [[50, 10]])]),
    w('2026-11-04', [ex('press', [[42.5, 10]]), ex('remo', [[55, 10]])]),
    ['workout-2026-11-05', { date: '2026-11-05', alt: true, sessionId: 'alt', note: 'Pádel' }],
    ['workout-2026-11-06', { date: '2026-11-06', rest: true, sessionId: 'rest' }],
  ]);
  const r = R.compute(s, { desde: '2026-11-01', hasta: '2026-11-30', hoy: '2026-11-30' });
  assert.equal(r.entrenos, 3); assert.equal(r.gimnasio, 2); assert.equal(r.alternativos, 1); assert.equal(r.descansos, 1);
  assert.equal(r.series, 5); assert.equal(r.reps, 48);
  assert.equal(r.volumen, 400 + 340 + 500 + 425 + 550);
  // press 42.5 > 40 (récord), remo 50 es el primero (no cuenta), remo 55 > 50 (récord), press 42.5 = 42.5 (no)
  assert.equal(r.records, 2);
});

test('racha de semanas seguidas', () => {
  const s = Object.fromEntries([
    w('2026-11-02', []), w('2026-11-10', []), w('2026-11-17', []), // 3 semanas seguidas
    w('2026-12-01', []), w('2026-12-08', []),                       // salta una semana, luego 2 seguidas
  ]);
  const r = R.compute(s, { hoy: '2026-12-10' });
  assert.equal(r.rachaMejor, 3); assert.equal(r.rachaActual, 2); assert.equal(r.semanasActivas, 5);
  assert.equal(R.compute(s, { hoy: '2026-12-30' }).rachaActual, 0);
});

test('peso y sueño del periodo', () => {
  const s = { 'weight-2026-11-01': '72,4', 'weight-2026-11-20': '71.8', 'weight-2026-10-01': '70', 'sleep-2026-11-02': '7.5', 'sleep-2026-11-03': 6.5 };
  const r = R.compute(s, { desde: '2026-11-01', hasta: '2026-11-30' });
  assert.deepEqual(r.peso, { inicio: 72.4, fin: 71.8, cambio: -0.6, registros: 2 });
  assert.deepEqual(r.sueno, { media: 7, noches: 2 });
});

test('pasos: media y días que llegan a 10.000', () => {
  const s = { 'steps-2026-12-21': 12000, 'steps-2026-12-22': '9000', 'steps-2026-12-01': 500 };
  s['workout-2026-12-22'] = { date: '2026-12-22', viaId: 1, exercises: [] };   // día de entreno: 10.000 es reto
  s['workout-2026-12-21'] = { date: '2026-12-21', rest: true, sessionId: 'rest' }; // descanso: 10.000 es mínimo
  assert.deepEqual(R.compute(s, { desde: '2026-12-21', hasta: '2026-12-31' }).pasos, {
    media: 10500, dias: 2, cumplidos: 1,
    descanso: { dias: 1, cumplidos: 1 }, entreno: { dias: 1, cumplidos: 0 },
  });
  assert.equal(R.compute({}, {}).pasos, null);
});

test('ritmo de la ronda: 4 por semana, la semana en curso solo por los días pasados', () => {
  const s = Object.fromEntries([
    w('2026-12-15', []),                                            // antes de la ronda: no cuenta
    w('2026-12-21', []), w('2026-12-22', []), w('2026-12-23', []), w('2026-12-24', []),
    ['workout-2026-12-19', { date: '2026-12-19', alt: true, sessionId: 'alt' }],   // alternativo: no cuenta
  ]);
  const o = { inicio: '2026-12-17', fin: '2027-03-03' };
  // Semana 1 (jue-dom, 4 días) pide 2; el viernes 25 la semana 2 lleva 4 días pasados → 2. Total 4.
  assert.deepEqual(R.ritmo(s, { ...o, hoy: '2026-12-25' }), { hechos: 4, debidos: 4, total: 44, diferencia: 0 });
  // El sábado, con la semana ya hecha, no aparece por detrás.
  assert.equal(R.ritmo(s, { ...o, hoy: '2026-12-26' }).diferencia, 0);
  // El lunes siguiente ya tocaban las 4 de la semana 2 completa: 2 + 4 = 6.
  assert.equal(R.ritmo(s, { ...o, hoy: '2026-12-28' }).debidos, 6);
  assert.equal(R.ritmo(s, { ...o, hoy: '2026-12-10' }), null);
});

test('pasos de la ronda: media hasta ayer frente a la meta', () => {
  const s = { 'steps-2026-12-20': 1000, 'steps-2026-12-21': 12000, 'steps-2026-12-22': '9000', 'steps-2026-12-24': 6000, 'steps-2026-12-25': 300 };
  const o = { inicio: '2026-12-21', fin: '2027-03-03' };
  // Ni lo anterior a la ronda ni hoy (25) cuentan; el 23, sin apuntar, no es un cero.
  assert.deepEqual(R.ritmoPasos(s, { ...o, hoy: '2026-12-25' }), { media: 9000, meta: 10000, dias: 3, posibles: 4, diferencia: -1000 });
  assert.equal(R.ritmoPasos(s, { ...o, hoy: '2026-12-22' }).diferencia, 2000);
  assert.deepEqual(R.ritmoPasos(s, { ...o, hoy: '2026-12-21' }), { media: null, meta: 10000, dias: 0, posibles: 0, diferencia: null });
  assert.equal(R.ritmoPasos(s, { ...o, hoy: '2026-12-20' }), null);
});
