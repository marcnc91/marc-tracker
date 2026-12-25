// Ejecutar desde la raíz del repo: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../semaforo.js');

const HIP = { tipo: 'hipertrofia', inicio: '2026-11-27', objetivo: '2026-12-16' };
const DEF = { tipo: 'definicion', inicio: '2026-11-27', objetivo: '2026-12-16' };
const day = (start, i) => { const d = new Date(start + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); };
const row = (res, key) => res.filas.find(r => r.key === key);

// Peso diario con una tendencia exacta (kg/semana) y ruido que se compensa.
function weights(store, start, n, perWeek, base = 80, noise = 0) {
  for (let i = 0; i < n; i++) store['weight-' + day(start, i)] = Math.round((base + perWeek / 7 * i + (i % 2 ? noise : -noise)) * 100) / 100;
  return store;
}
const workout = (date, exercises) => ({ ['workout-' + date]: { date, viaId: 2, viaName: 'VIA 2 Pecho', exercises } });
const ex = (exerciseId, sets) => ({ name: exerciseId, exerciseId, sets: sets.map(([w, r]) => ({ weight: String(w), reps: String(r), done: true })) });

test('configuración por defecto de la fase', () => {
  assert.deepEqual(S.normalizePhase(null), { ronda: 12, tipo: 'recomp', inicio: '2026-12-17', objetivo: '2027-03-03', kcal: 2700, prot: 160, carb: 330, fat: 75 });
  assert.equal(S.normalizePhase({ tipo: 'x', inicio: 'mal' }).inicio, '2026-12-17');
});

test('peso: menos de 7 registros → datos insuficientes', () => {
  const r = row(S.compute(weights({}, '2026-11-27', 6, 0.2), HIP, '2026-12-03'), 'peso');
  assert.equal(r.color, 'gray');
  assert.match(r.frase, /Datos insuficientes/);
});

test('peso: solo cuenta desde el inicio de la fase', () => {
  const store = weights({}, '2026-11-01', 26, -2);          // antes de la fase, bajando mucho
  weights(store, '2026-11-27', 14, 0.2, 79);                  // en la fase, +0,2 kg/sem
  const r = row(S.compute(store, HIP, '2026-12-10'), 'peso');
  assert.equal(r.registros, 14);
  assert.equal(r.value, 0.2);
  assert.equal(r.color, 'green');
  assert.equal(r.frase, 'Subes 0,20 kg/sem → en rango');
});

test('peso: el ritmo sale de la regresión sobre las medias, no de dos días sueltos', () => {
  const store = weights({}, '2026-11-27', 21, 0.2, 80, 0.4);  // ±0,4 kg de ruido diario
  store['weight-' + day('2026-11-27', 20)] = 82.5;           // último día disparado
  const r = row(S.compute(store, HIP, '2026-12-17'), 'peso');
  assert.ok(r.value > 0.1 && r.value < 0.45, 'ritmo ' + r.value);
  assert.ok(r.serie.every(p => p.n <= 7));
});

test('peso: umbrales de hipertrofia', () => {
  const at = v => row(S.compute(weights({}, '2026-11-27', 15, v), HIP, '2026-12-12'), 'peso').color;
  assert.equal(at(0.1), 'green'); assert.equal(at(0.3), 'green');
  assert.equal(at(0.05), 'amber'); assert.equal(at(0.4), 'amber'); assert.equal(at(0), 'amber');
  assert.equal(at(-0.1), 'red'); assert.equal(at(0.5), 'red');
});

test('peso: umbrales de definición', () => {
  const at = v => row(S.compute(weights({}, '2026-11-27', 15, v), DEF, '2026-12-12'), 'peso').color;
  assert.equal(at(-0.3), 'green'); assert.equal(at(-0.5), 'green'); assert.equal(at(-0.25), 'green');
  assert.equal(at(-0.1), 'amber'); assert.equal(at(-0.6), 'amber');
  assert.equal(at(0.1), 'red'); assert.equal(at(-0.8), 'red');
});

test('el peso de medidas-* rellena los días sin weight-* (como el resto de la app)', () => {
  const store = weights({}, '2026-11-27', 6, 0.2);
  store['medidas-' + day('2026-11-27', 6)] = { peso: '80.2', cintura: '84' };
  assert.equal(row(S.compute(store, HIP, '2026-12-04'), 'peso').registros, 7);
});

test('cintura: campos reales de medidas-* y cambio total de la fase', () => {
  const store = {
    'medidas-2026-11-20': { cintura: '90' },                                       // antes de la fase
    'medidas-2026-11-28': { peso: '80', cintura: '84.0', pecho: '104', brazo_d: '38', brazo_i: '37', muslo_d: '60', muslo_i: '59' },
    'medidas-2026-12-05': { cintura: '84,2' },
    'medidas-2026-12-12': { cintura: '84.4', pecho: '105', brazo_d: '38.5', brazo_i: '37.5', muslo_d: '60.5', muslo_i: '59.5' },
  };
  const r = row(S.compute(store, HIP, '2026-12-12'), 'cintura');
  assert.equal(r.value, 0.4); assert.equal(r.color, 'green'); assert.equal(r.mediciones, 3);
  assert.equal(r.otras.pecho.cambio, 1);
  assert.equal(r.otras.brazo.cambio, 0.5);   // media de derecho e izquierdo
  assert.equal(r.otras.muslo.cambio, 0.5);
  assert.equal(r.frase, 'Cintura +0,4 cm → en rango');
});

test('cintura: umbrales y datos insuficientes', () => {
  const at = (cfg, a, b) => row(S.compute({ 'medidas-2026-11-28': { cintura: String(a) }, 'medidas-2026-12-10': { cintura: String(b) } }, cfg, '2026-12-10'), 'cintura').color;
  assert.equal(at(HIP, 84, 84.5), 'green'); assert.equal(at(HIP, 84, 84.8), 'amber'); assert.equal(at(HIP, 84, 85.2), 'red');
  assert.equal(at(DEF, 84, 83.5), 'green'); assert.equal(at(DEF, 84, 84.3), 'amber'); assert.equal(at(DEF, 84, 83.7), 'amber'); assert.equal(at(DEF, 84, 84.5), 'red');
  assert.equal(row(S.compute({ 'medidas-2026-11-28': { cintura: '84' } }, HIP, '2026-12-10'), 'cintura').color, 'gray');
});

test('fuerza: Epley con la mejor serie, +15 kg en press guiada, % que suben', () => {
  const store = Object.assign({},
    workout('2026-11-20', [ex('contractora', [[10, 10]])]),     // antes de la fase: no cuenta
    workout('2026-11-28', [
      ex('press-inclinado-guiada', [[30, 6], [25, 8]]),           // (30+15)×1,2 = 54
      ex('contractora', [[40, 10]]),
      ex('fondos-maquina', [[50, 10]]),
      ex('cruces-polea', [[15, 10]]),
      ex('elevaciones-piernas', [[0, 15]]),                       // sin carga: no cuenta
    ]),
    workout('2026-12-05', [
      ex('press-inclinado-guiada', [[32.5, 6]]),                  // 47,5×1,2 = 57
      ex('contractora', [[40, 10]]),                              // igual → mantiene
      ex('fondos-maquina', [[45, 10]]),                           // baja
    ]),
  );
  const r = row(S.compute(store, HIP, '2026-12-06'), 'fuerza');
  const press = r.ejercicios.find(e => e.id === 'press-inclinado-guiada');
  assert.equal(press.e1rmInicial, 54); assert.equal(press.e1rmFinal, 57); assert.equal(press.tendencia, 'sube');
  assert.equal(r.total, 3);                   // cruces-polea solo tiene 1 sesión
  assert.deepEqual([r.suben, r.mantienen, r.bajan], [1, 1, 1]);
  assert.equal(r.value, 33); assert.equal(r.color, 'red');
  // En definición cuentan los que se mantienen o suben: 2/3 = 67 % → ámbar
  const d = row(S.compute(store, DEF, '2026-12-06'), 'fuerza');
  assert.equal(d.value, 67); assert.equal(d.color, 'amber');
  assert.equal(d.frase, 'Mantienes o subes 2 de 3 ejercicios → por debajo del objetivo');
});

test('veredicto global = la peor fila, con días hasta la fecha objetivo', () => {
  const store = weights({}, '2026-11-27', 10, 0.2);
  store['medidas-2026-11-28'] = { cintura: '84' }; store['medidas-2026-12-05'] = { cintura: '84.7' };   // ámbar
  const res = S.compute(store, HIP, '2026-12-06');
  assert.equal(res.veredicto.texto, 'Revisar');
  assert.deepEqual(res.veredicto.sinDatos, ['Fuerza']);
  assert.equal(res.diasRestantes, 10);
  assert.equal(S.compute({}, HIP, '2026-12-06').veredicto.texto, 'Datos insuficientes');
  const sum = S.summary(res);
  assert.equal(sum.veredicto, 'Revisar');
  assert.equal(sum.filas.length, 3);
  assert.doesNotThrow(() => JSON.stringify(sum));
});

test('consejos: por qué y qué hacer en cada luz que no está en verde', () => {
  const ph = S.normalizePhase(HIP);
  const peso = (value, color) => S.consejo({ key: 'peso', color, value, objetivo: { min: 0.1, max: 0.3 }, rangoTexto: '+0,10 a +0,30 kg/sem' }, ph);
  assert.equal(peso(0.2, 'green'), null);
  assert.match(peso(0.5, 'red').porque, /más rápido/);
  assert.match(peso(0.5, 'red').hacer[0], /Quita/);
  assert.match(peso(0.02, 'amber').porque, /Casi no ganas/);
  assert.match(peso(0.02, 'amber').hacer[0], /Añade/);
  assert.ok(peso(0.02, 'amber').revisar.some(x => /Pésate siempre igual/.test(x)));
  const fuerza = S.consejo({ key: 'fuerza', color: 'red', value: 30, cuenta: 'sube', cuentan: 3, total: 10, objetivo: { min: 60, max: 100 }, rangoTexto: '≥ 60 % suben' }, ph);
  assert.match(fuerza.porque, /Solo suben 3 de 10/);
  assert.ok(fuerza.revisar.some(x => /antes de entrenar/.test(x)));
  const sinDatos = S.consejo({ key: 'cintura', color: 'gray' }, ph);
  assert.match(sinDatos.hacer[0], /Mídete/);
  // definición: bajar demasiado rápido pide comer más
  const def = S.normalizePhase(DEF);
  const rapido = S.consejo({ key: 'peso', color: 'red', value: -0.9, objetivo: { min: -0.5, max: -0.25 }, rangoTexto: '−0,50 a −0,25 kg/sem' }, def);
  assert.match(rapido.porque, /demasiado rápido/);
  // compute() las añade a las filas
  const r = S.compute({}, HIP, '2026-12-03');
  assert.ok(r.filas.every(f => f.consejo && f.consejo.hacer.length));
});

test('recomposición: peso estable en verde, subir o bajar rápido no; consejos sin tocar las kcal', () => {
  const ph = { ronda: 12, tipo: 'recomp', inicio: '2026-12-01', objetivo: '2027-03-03', kcal: 2700 };
  const pesos = slope => Object.fromEntries(Array.from({ length: 21 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
    return ['weight-' + d, 72 + slope / 7 * i];
  }));
  const fila = st => S.compute(st, ph, '2026-12-21').filas.find(r => r.key === 'peso');
  assert.equal(S.normalizePhase(ph).tipo, 'recomp');
  assert.equal(fila(pesos(0)).color, 'green');
  assert.equal(fila(pesos(-0.15)).color, 'green');
  assert.equal(fila(pesos(0.2)).color, 'amber');
  const alto = fila(pesos(0.8));
  assert.equal(alto.color, 'red');
  assert.ok(alto.consejo.hacer.join(' ').includes('2700 kcal del plan'));
  assert.ok(!/quita|añade/i.test(alto.consejo.hacer.join(' ')), 'no propone cambiar las kcal');
});
