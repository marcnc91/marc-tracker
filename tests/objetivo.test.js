// Ejecutar desde la raíz del repo: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../objetivo.js');

const ex = (id, sets, extra) => Object.assign({ name: id, exerciseId: id, mappedBy: 'app', sets: sets.map(([w, r]) => ({ weight: String(w), reps: String(r), done: true })) }, extra);
const w = (date, exercises, extra) => ['workout-' + date, Object.assign({ date, viaId: 2, exercises }, extra)];
const INC = 'press-inclinado-guiada', PLA = 'press-plano-barra', CON = 'contractora';
const via = { id: 2, exercises: [
  { name: 'Press inclinado', exerciseId: INC, sets: 3, reps: 6, rest: 150, step: 2.5 },
  { name: 'Press plano', exerciseId: PLA, sets: 3, reps: 8, rest: 120, step: 2.5 },
  { name: 'Contractora', exerciseId: CON, sets: 2, reps: 10, rest: 90, step: 2.5 },
] };
const hoy = '2026-12-01', desde = '2026-10-26';
const S = (kg, ...reps) => reps.map(r => [kg, r]);

test('el caso de Marc: inclinado sube 4 semanas, plano estancado → toca press plano', () => {
  const s = Object.fromEntries(['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24'].map((d, i) =>
    w(d, [ex(INC, S(40 + 2.5 * i, 6, 6, 6)), ex(PLA, S(50, 8, 7, 6))])));
  const g = O.elegir(s, via, { hoy, desde });
  assert.equal(g.exerciseId, PLA); assert.equal(g.sinSubir, 3); assert.equal(g.tipo, 'reps');
  assert.equal(g.peso, 50); assert.equal(g.total, 22);
  assert.match(g.motivo, /3 sesiones sin subir/);
});

test('si completó todo, sube un paso; es récord solo si supera su máximo histórico', () => {
  const base = [w('2026-11-24', [ex(INC, S(45, 6, 6, 6))])];
  let g = O.elegir(Object.fromEntries(base), via, { hoy, desde });
  assert.equal(g.tipo, 'peso'); assert.equal(g.peso, 47.5); assert.equal(g.record, true); assert.equal(g.texto, '47,5 kg × 6 en al menos una serie');
  g = O.elegir(Object.fromEntries([w('2026-05-01', [ex(INC, S(60, 6, 6, 6))]), ...base]), via, { hoy, desde });
  assert.equal(g.peso, 47.5); assert.equal(g.record, false);
});

test('RIR 3+ sube dos pasos, igual que la sugerencia de la app', () => {
  const g = O.elegir(Object.fromEntries([w('2026-11-24', [ex(INC, S(45, 6, 6, 6), { rir: 3 })])]), via, { hoy, desde });
  assert.equal(g.peso, 50);
});

test('si faltaron series por hacer no se da por completado', () => {
  const g = O.elegir(Object.fromEntries([w('2026-11-24', [ex(INC, S(45, 6))])]), via, { hoy, desde });
  assert.equal(g.tipo, 'reps'); assert.equal(g.total, 7);
});

test('con molestias apuntadas no se pide subir y se prefiere otro ejercicio', () => {
  const s = Object.fromEntries([w('2026-11-24', [ex(INC, S(45, 6, 6, 6), { comment: 'molestia en el hombro' })])]);
  const g = O.elegir(s, via, { hoy, desde });
  assert.equal(g.tipo, 'reps'); assert.equal(g.peso, 45); assert.equal(g.total, 18); assert.match(g.motivo, /molestias/);
});

test('no mira la sesión de hoy ni las posteriores', () => {
  const s = Object.fromEntries([w('2026-11-24', [ex(INC, S(45, 6, 6, 6))]), w(hoy, [ex(INC, S(100, 6, 6, 6))])]);
  assert.equal(O.elegir(s, via, { hoy, desde }).peso, 47.5);
});

test('sin historial también hay objetivo', () => {
  const g = O.elegir({}, via, { hoy, desde });
  assert.equal(g.tipo, 'referencia'); assert.ok(g.texto);
});

test('tras fallar dos veces seguidas el mismo objetivo, propone otro ejercicio', () => {
  const goal = { exerciseId: PLA, tipo: 'reps', peso: 50, total: 22 };
  const s = Object.fromEntries(['2026-11-10', '2026-11-17', '2026-11-24'].map((d, i) =>
    w(d, [ex(INC, S(40 + 2.5 * i, 6, 6, 6)), ex(PLA, S(50, 8, 7, 6))], i ? { goal } : {})));
  assert.equal(O.elegir(s, via, { hoy, desde }).exerciseId, INC);
});

test('evaluar: peso, reps, sin registrar y referencia', () => {
  const d = e => ({ date: hoy, exercises: e });
  const peso = { exerciseId: INC, tipo: 'peso', peso: 47.5, reps: 6 };
  assert.equal(O.evaluar(peso, d([ex(INC, [[47.5, 6], [45, 6]])])).cumplido, true);
  assert.equal(O.evaluar(peso, d([ex(INC, [[47.5, 5], [45, 8]])])).cumplido, false);
  assert.equal(O.evaluar(peso, d([ex(PLA, [[50, 8]])])).cumplido, null);
  const reps = { exerciseId: PLA, tipo: 'reps', peso: 50, total: 22 };
  assert.equal(O.evaluar(reps, d([ex(PLA, S(50, 8, 8, 6))])).cumplido, true);
  assert.equal(O.evaluar(reps, d([ex(PLA, [[50, 8], [50, 8], [45, 8]])])).cumplido, false);
  assert.equal(O.evaluar({ tipo: 'referencia' }, d([ex(INC, S(40, 6)), ex(PLA, [])])).cumplido, false);
});

test('peso acordado: manda el primer día de la ronda y luego sigue la progresión', () => {
  const O = require('../objetivo.js');
  const e = { name: 'Hip thrust', exerciseId: 'hip-thrust', sets: 1, reps: 8, rest: 120, step: 2.5, start: 110 };
  const w = (d, kg, r) => ({ ['workout-' + d]: { date: d, viaId: 2, exercises: [{ name: 'Hip thrust', exerciseId: 'hip-thrust', sets: [{ weight: kg, reps: r }] }] } });
  const via = { id: 2, exercises: [e] }, desde = '2026-12-21';
  const g = O.elegir(w('2026-12-04', 121, 6), via, { hoy: '2026-12-22', desde });
  assert.equal(g.peso, 110); assert.equal(g.record, false);
  const g2 = O.elegir({ ...w('2026-12-04', 121, 6), ...w('2026-12-22', 110, 8) }, via, { hoy: '2026-12-29', desde });
  assert.equal(g2.peso, 112.5);
  assert.equal(O.elegir({}, { id: 2, exercises: [{ ...e, start: null }] }, { hoy: '2026-12-22', desde }).tipo, 'referencia');
});
