// Ejecutar desde la raíz del repo: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../analisis.js');

const ex = (exerciseId, sets, extra) => Object.assign({ name: exerciseId, exerciseId, sets: sets.map(([w, r]) => ({ weight: String(w), reps: String(r), done: true })) }, extra || {});
const store = (sessions) => Object.fromEntries(sessions.map(([date, exercises, note]) => ['workout-' + date, Object.assign({ date, viaId: 2, viaName: 'VIA 2 Pecho', exercises }, note ? { note } : {})]));

test('evolución por ejercicio, solo dentro del rango, con notas', () => {
  const s = store([
    ['2026-10-01', [ex('contractora', [[30, 10]])]],                               // fuera de rango
    ['2026-11-28', [ex('press-inclinado-guiada', [[30, 6], [27.5, 8]], { rir: 1 }), ex('contractora', [[40, 10]])], 'Dormí poco'],
    ['2026-12-05', [ex('press-inclinado-guiada', [[32.5, 6]], { rir: 2, comment: 'Fácil' }), ex('contractora', [[40, 10]])]],
  ]);
  s['workout-2026-12-06'] = { date: '2026-12-06', rest: true, sessionId: 'rest', note: 'Molestia en el hombro' };
  const r = A.analyze(s, { desde: '2026-11-27' });
  assert.equal(r.sesiones, 2); assert.equal(r.descansos, 1);
  assert.deepEqual(r.notasDia.map(n => n.nota), ['Dormí poco', 'Molestia en el hombro']);
  const p = r.ejercicios.find(e => e.id === 'press-inclinado-guiada');
  assert.equal(p.e1rmInicial, 54); assert.equal(p.e1rmFinal, 57); assert.equal(p.tendencia, 'sube');
  assert.equal(p.sesiones[0].series, '30×6, 27.5×8');
  assert.equal(p.sesiones[1].nota, 'Fácil');
  assert.equal(r.ejercicios.find(e => e.id === 'contractora').tendencia, 'mantiene');
  assert.equal(r.ejercicios.find(e => e.id === 'contractora').sesiones.length, 2);
});

test('alertas: estancado, fallo, RIR alto y notas con molestias', () => {
  const s = store([
    ['2026-11-01', [ex('contractora', [[45, 10]])]],
    ['2026-11-08', [ex('contractora', [[45, 9]], { rir: 0 })]],
    ['2026-11-15', [ex('contractora', [[45, 8]], { rir: 0, comment: 'Me duele el hombro' })]],
    ['2026-11-22', [ex('contractora', [[42.5, 10]], { rir: 3 })]],
  ]);
  const e = A.analyze(s).ejercicios[0];
  const tipos = e.alertas.map(a => a.tipo);
  assert.ok(tipos.includes('estancado'));
  assert.ok(tipos.includes('fallo'));
  assert.ok(tipos.includes('facil'));
  assert.ok(tipos.includes('nota'));
});

test('el texto para la IA incluye cargas, RIR y notas', () => {
  const s = store([
    ['2026-11-28', [ex('contractora', [[40, 10]], { rir: 1 })], 'Entreno con prisa'],
    ['2026-12-05', [ex('contractora', [[42.5, 10]], { comment: 'Buena conexión' })]],
  ]);
  const prompt = A.buildPrompt(A.analyze(s), { fase: { tipo: 'hipertrofia', inicio: '2026-11-27', objetivo: '2026-12-16', kcal: 2700, prot: 160, carb: 330, fat: 75 }, rango: 'Fase' });
  assert.match(prompt, /hipertrofia desde 2026-11-27/);
  assert.match(prompt, /2026-11-28: 40×10 → e1RM 53\.3 · RIR 1/);
  assert.match(prompt, /nota: "Buena conexión"/);
  assert.match(prompt, /## Notas y valoración del día \(1 = muy mal, 5 = genial\)\n- 2026-11-28 \(VIA 2 Pecho\): "Entreno con prisa"/);
});

test('sin datos no falla', () => {
  const r = A.analyze({});
  assert.equal(r.ejercicios.length, 0);
  assert.doesNotThrow(() => A.buildPrompt(r, {}));
});

test('valoración del día: se recoge aunque no haya nota y llega al texto para la IA', () => {
  const s = store([['2026-11-28', [ex('contractora', [[40, 10]])], 'Buen día']]);
  s['workout-2026-11-28'].rating = 4;
  s['workout-2026-11-29'] = { date: '2026-11-29', rest: true, sessionId: 'rest', rating: 2 };
  s['workout-2026-11-30'] = { date: '2026-11-30', rest: true, sessionId: 'rest', rating: 9 }; // fuera de escala: se ignora
  const r = A.analyze(s, { desde: '2026-11-27' });
  assert.deepEqual(r.notasDia.map(n => [n.date, n.valoracion, n.nota]), [['2026-11-28', 4, 'Buen día'], ['2026-11-29', 2, '']]);
});

test('molestias en notas del día: un solo aviso aparte, no uno por ejercicio', () => {
  const s = store([
    ['2026-11-28', [ex('contractora', [[40, 10]]), ex('press-inclinado-guiada', [[30, 6]])], 'Molestia en el hombro'],
    ['2026-12-01', [ex('contractora', [[40, 10]], { comment: 'Me duele el codo' }), ex('press-inclinado-guiada', [[30, 6]])]],
  ]);
  const r = A.analyze(s, { desde: '2026-11-27' });
  assert.deepEqual(r.molestiasDia.map(m => m.fecha), ['28 nov']);
  const alertasNota = r.ejercicios.flatMap(e => e.alertas.filter(a => a.tipo === 'nota').map(a => [e.id, a.texto]));
  assert.deepEqual(alertasNota, [['contractora', 'Notas con molestias: 1 dic']]);
});

test('el texto para la IA pide 3-5 puntos para principiante, no un repaso ejercicio a ejercicio', () => {
  const prompt = A.buildPrompt(A.analyze({}), {});
  assert.match(prompt, /principiante/);
  assert.match(prompt, /3-5 puntos en total/);
  assert.match(prompt, /luz del semáforo que NO esté en verde/);
  assert.match(prompt, /deberes concretos/);
  assert.match(prompt, /NO repases ejercicio por ejercicio/);
  assert.match(prompt, /Máximo 160 palabras/);
});

test('entreno alternativo y sueño: se cuentan y llegan al texto para la IA', () => {
  const s = store([['2026-11-28', [ex('contractora', [[40, 10]])]]]);
  s['workout-2026-11-29'] = { date: '2026-11-29', alt: true, sessionId: 'alt', note: 'Pádel 1 h 30', rating: 4 };
  s['sleep-2026-11-28'] = 6.5; s['sleep-2026-11-29'] = 7.5; s['sleep-2026-10-01'] = 9; // fuera de rango
  const r = A.analyze(s, { desde: '2026-11-27' });
  assert.equal(r.sesiones, 1); assert.equal(r.alternativos, 1); assert.equal(r.descansos, 0);
  assert.deepEqual(r.notasDia.map(n => [n.sesion, n.nota]), [['Entreno alternativo', 'Pádel 1 h 30']]);
  assert.deepEqual([r.sueno.noches, r.sueno.media, r.sueno.menos7], [2, 7, 1]);
  const prompt = A.buildPrompt(r, {});
  assert.match(prompt, /1 entrenos alternativos/);
  assert.match(prompt, /Sueño: media 7 h en 2 noches/);
  assert.equal(A.analyze({}).sueno, null);
});
