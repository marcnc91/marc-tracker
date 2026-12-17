/* Objetivo del entreno: UN objetivo concreto por sesión, elegido antes de empezar.
   Busca en la vía de hoy el ejercicio que más lo necesita (el que lleva más sesiones sin subir,
   con preferencia por los básicos) y le pone una meta que se puede cumplir o no cumplir.
   Lógica pura (sin DOM). Navegador: window.ObjetivoLib · Node: require('./objetivo.js').
   Lee workout-*. No escribe nada: la app guarda el objetivo en el propio entreno (campo `goal`). */
(function (root, factory) {
  const lib = factory(root.ExerciseLib || (typeof require === 'function' ? require('./exercises.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.ObjetivoLib = lib;
})(typeof self !== 'undefined' ? self : this, function (XL) {
  'use strict';

  const CONFIG = {
    sesionesEstancado: 2,   // sesiones seguidas sin superar el mejor e1RM → candidato preferente
    mejoraMinima: 0.005,    // +0,5 % de e1RM = "ha subido"
    descansoBasico: 120,    // segundos de descanso a partir de los que un ejercicio cuenta como básico
    maxFallosSeguidos: 2,   // mismo objetivo fallado N veces seguidas → se propone otro ejercicio
    alertaNota: /dolor|duele|molest|lesi[oó]n|tir[oó]n|pinchazo|sobrecarga|contractura|resentid|crujid/i,
  };

  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : 0; };
  const int = v => parseInt(v, 10) || 0;
  const r2 = n => Math.round(n * 100) / 100;
  const kg = n => String(r2(n)).replace('.', ',') + ' kg';
  const epley = (w, reps) => w * (1 + reps / 30);
  const tiene = s => num(s.weight) > 0 || int(s.reps) > 0;

  // Sesiones guardadas de un ejercicio anteriores a `hoy`, de la más antigua a la más reciente.
  function sesiones(store, exerciseId, hoy) {
    return Object.keys(store).filter(k => /^workout-\d{4}-\d{2}-\d{2}$/.test(k) && k.slice(8) < hoy).sort().reduce((acc, k) => {
      const d = store[k];
      if (!d || d.rest || d.alt || !Array.isArray(d.exercises)) return acc;
      const ex = d.exercises.find(e => e && Array.isArray(e.sets) && XL.resolveExerciseId(e, d.date || k.slice(8)) === exerciseId && e.sets.some(s => num(s.weight) > 0));
      if (!ex) return acc;
      const sets = ex.sets.filter(s => num(s.weight) > 0);
      acc.push({
        date: k.slice(8), sets,
        rir: ex.rir === 0 || ex.rir ? Number(ex.rir) : null,
        max: Math.max(...sets.map(s => num(s.weight))),
        e1rm: Math.max(...sets.map(s => epley(num(s.weight), int(s.reps)))),
        molestia: CONFIG.alertaNota.test([ex.comment, d.note].filter(x => typeof x === 'string').join(' ')),
      });
      return acc;
    }, []);
  }

  // Cuántas de las últimas sesiones van sin superar el mejor e1RM anterior.
  function sinSubir(ses) {
    let mejor = 0, idx = 0;
    ses.forEach((s, i) => { if (s.e1rm > mejor * (1 + CONFIG.mejoraMinima)) { mejor = s.e1rm; idx = i; } });
    return ses.length ? ses.length - 1 - idx : 0;
  }

  // Cuántas veces seguidas (las últimas sesiones de esta vía) se falló el objetivo en este ejercicio.
  function fallosSeguidos(store, viaId, exerciseId, hoy) {
    let n = 0;
    const keys = Object.keys(store).filter(k => /^workout-\d{4}-\d{2}-\d{2}$/.test(k) && k.slice(8) < hoy).sort().reverse();
    for (const k of keys) {
      const d = store[k];
      if (!d || d.viaId !== viaId || !d.goal) continue;
      if (d.goal.exerciseId !== exerciseId || evaluar(d.goal, d).cumplido !== false) break;
      n++;
    }
    return n;
  }

  // ex: { name, exerciseId (ya resuelto), sets, reps, rest, step, start? }
  // start: peso acordado para el primer día de la ronda (null = ese día se prueba, sin objetivo).
  function candidato(store, viaId, ex, hoy, desde) {
    if (!(ex.step > 0) || !ex.exerciseId) return null;
    const todas = sesiones(store, ex.exerciseId, hoy);
    const ronda = desde ? todas.filter(s => s.date >= desde) : todas;
    if (ex.start !== undefined && !ronda.length) {
      if (!(ex.start > 0)) return null;
      const reps = int(ex.reps) || 10;
      return {
        viaId, exerciseId: ex.exerciseId, ejercicio: ex.name, sinSubir: 0, tipo: 'peso', peso: ex.start, reps,
        record: todas.length > 0 && ex.start > Math.max(...todas.map(s => s.max)),
        texto: `${kg(ex.start)} × ${reps} en al menos una serie`, motivo: 'Peso acordado para empezar la ronda.',
        prioridad: (ex.rest >= CONFIG.descansoBasico ? 3 : 0) + 1,
      };
    }
    if (!todas.length) return null;
    const estancado = sinSubir(ronda);
    const last = todas[todas.length - 1];
    const reps = int(ex.reps) || 10;
    const peso = num(last.sets[0].weight);         // mismo criterio que la sugerencia de peso de la app
    const ok = last.sets.filter(s => int(s.reps) >= reps).length;
    const completo = ok === last.sets.length && last.sets.length >= ex.sets;
    const record = Math.max(...todas.map(s => s.max));
    const g = { viaId, exerciseId: ex.exerciseId, ejercicio: ex.name, sinSubir: estancado };

    if (completo && !last.molestia) {
      const nuevo = r2(peso + ex.step * (last.rir != null && last.rir >= 3 ? 2 : 1));
      Object.assign(g, { tipo: 'peso', peso: nuevo, reps, record: nuevo > record });
      g.texto = `${kg(nuevo)} × ${reps} en al menos una serie`;
    } else {
      const hechas = last.sets.filter(s => num(s.weight) >= peso - 0.01).reduce((a, s) => a + int(s.reps), 0);
      const tope = ex.sets * reps;
      // Con molestias no se pide subir: basta con igualar lo de la última vez.
      const total = Math.min(tope, Math.max(1, hechas + (last.molestia ? 0 : 1)));
      Object.assign(g, { tipo: 'reps', peso, total, record: false });
      g.texto = `${kg(peso)}: ${total} reps entre las ${ex.sets} series`;
      g.antes = hechas;
    }

    g.motivo = last.molestia ? 'La última vez apuntaste molestias: hoy no subas peso.'
      : estancado >= CONFIG.sesionesEstancado ? `Llevas ${estancado} sesiones sin subir aquí.`
      : g.tipo === 'peso' ? (g.record ? 'Completaste todas las series: hoy toca récord.' : 'Completaste todas las series: toca subir.')
      : `La última vez hiciste ${g.antes} reps.`;

    let p = estancado >= CONFIG.sesionesEstancado ? Math.min(estancado, 5) * 2 : 0;
    if (ex.rest >= CONFIG.descansoBasico) p += 3;
    if (g.tipo === 'peso') p += 1;
    if (last.molestia) p -= 10;
    if (fallosSeguidos(store, viaId, ex.exerciseId, hoy) >= CONFIG.maxFallosSeguidos) p -= 12;
    g.prioridad = p;
    return g;
  }

  // Todos los objetivos posibles de la vía, del más al menos recomendable. Nunca vacío.
  // opts: { hoy: 'AAAA-MM-DD' (esa sesión no se mira), desde: inicio de la ronda }
  function opciones(store, via, opts) {
    const vistos = new Set();
    const out = via.exercises.map(ex => candidato(store, via.id, ex, opts.hoy, opts.desde))
      .filter(g => g && !vistos.has(g.exerciseId) && vistos.add(g.exerciseId))
      .sort((a, b) => b.prioridad - a.prioridad);   // sort estable: a igualdad, el orden de la rutina
    return out.length ? out : [{
      viaId: via.id, exerciseId: null, ejercicio: 'Marca tu punto de partida', tipo: 'referencia', record: false, sinSubir: 0, prioridad: 0,
      texto: 'Apunta peso y reps en todos los ejercicios', motivo: 'Aún no hay sesiones de esta vía para comparar.',
    }];
  }

  const elegir = (store, via, opts) => opciones(store, via, opts)[0];

  // ¿Se cumplió? { cumplido: true | false | null (sin datos), texto }
  function evaluar(goal, workout) {
    const exs = workout && Array.isArray(workout.exercises) ? workout.exercises : [];
    if (!goal) return { cumplido: null, texto: '' };
    if (goal.tipo === 'referencia') {
      const hechos = exs.filter(e => (e.sets || []).some(tiene)).length;
      return { cumplido: exs.length > 0 && hechos === exs.length, texto: `${hechos} de ${exs.length} ejercicios apuntados` };
    }
    const ex = exs.find(e => XL.resolveExerciseId(e, workout.date) === goal.exerciseId);
    const sets = ((ex && ex.sets) || []).filter(s => num(s.weight) > 0 && int(s.reps) > 0);
    if (!sets.length) return { cumplido: null, texto: 'Sin registrar' };
    const conPeso = sets.filter(s => num(s.weight) >= goal.peso - 0.01);
    if (goal.tipo === 'peso') {
      const mejor = (conPeso.length ? conPeso : sets).reduce((m, s) => (epley(num(s.weight), int(s.reps)) > epley(num(m.weight), int(m.reps)) ? s : m));
      return { cumplido: conPeso.some(s => int(s.reps) >= goal.reps), texto: `Hiciste ${kg(num(mejor.weight))} × ${int(mejor.reps)}` };
    }
    const total = conPeso.reduce((a, s) => a + int(s.reps), 0);
    return { cumplido: total >= goal.total, texto: conPeso.length ? `Hiciste ${total} reps con ${kg(goal.peso)}` : `No llegaste a ${kg(goal.peso)}` };
  }

  // Lo que se guarda en el entreno.
  const paraGuardar = g => { const { prioridad, ...resto } = g; return resto; };

  return { CONFIG, sesiones, sinSubir, opciones, elegir, evaluar, paraGuardar };
});
