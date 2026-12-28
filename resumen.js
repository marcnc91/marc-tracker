/* Resumen de entrenos (tipo "tu año en cifras") para un periodo.
   Lógica pura (sin DOM). Navegador: window.ResumenLib · Node: require('./resumen.js').
   Lee workout-*, weight-*, sleep-* y steps-*. No escribe nada. */
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.ResumenLib = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : 0; };
  const inRange = (d, desde, hasta) => (!desde || d >= desde) && (!hasta || d <= hasta);

  // Lunes (YYYY-MM-DD) de la semana de una fecha YYYY-MM-DD.
  function mondayOf(date) {
    const d = new Date(date + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  function addDays(date, n) {
    const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const exKey = ex => ex.exerciseId || ex.trackId || ex.name || '';

  function entries(store, prefix) {
    return Object.keys(store).filter(k => k.startsWith(prefix)).map(k => {
      let v = store[k];
      if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { /* número suelto */ } }
      return { date: k.slice(prefix.length), v };
    }).filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date)).sort((a, b) => a.date.localeCompare(b.date));
  }

  // store: objeto clave → valor (localStorage o export). opts: { desde, hasta, hoy }
  function compute(store, opts) {
    opts = opts || {};
    const { desde, hasta } = opts;
    const hoy = opts.hoy || hasta;
    const workouts = entries(store, 'workout-').filter(e => e.v && typeof e.v === 'object');

    const best = {};            // mejor peso por ejercicio, con TODO el historial anterior
    const r = { entrenos: 0, gimnasio: 0, alternativos: 0, descansos: 0, series: 0, reps: 0, volumen: 0, records: 0, recordsLista: [], rachaActual: 0, rachaMejor: 0, semanasActivas: 0 };
    const semanas = new Set();

    workouts.forEach(({ date, v }) => {
      const dentro = inRange(date, desde, hasta);
      if (v.rest) { if (dentro) r.descansos++; return; }
      if (dentro) { r.entrenos++; semanas.add(mondayOf(date)); }
      if (v.alt) { if (dentro) r.alternativos++; return; }
      if (dentro) r.gimnasio++;
      (Array.isArray(v.exercises) ? v.exercises : []).forEach(ex => {
        const key = exKey(ex);
        let top = 0;
        (ex.sets || []).forEach(s => {
          const w = num(s.weight), reps = Math.round(num(s.reps));
          if (!(w > 0 || reps > 0 || s.done === true)) return;
          if (w > top) top = w;
          if (!dentro) return;
          r.series++; r.reps += reps; r.volumen += w * reps;
        });
        if (!key || top <= 0) return;
        if (dentro && best[key] > 0 && top > best[key]) { r.records++; r.recordsLista.push({ date, ejercicio: ex.name || key, peso: top }); }
        if (!(best[key] >= top)) best[key] = top;
      });
    });
    r.volumen = Math.round(r.volumen);
    r.semanasActivas = semanas.size;

    // Rachas de semanas seguidas con al menos un entreno.
    const lista = [...semanas].sort();
    let run = 0, prev = null;
    lista.forEach(w => { run = prev && addDays(prev, 7) === w ? run + 1 : 1; r.rachaMejor = Math.max(r.rachaMejor, run); prev = w; });
    if (prev && hoy) {
      const esta = mondayOf(hoy);
      // La racha sigue viva si se entrenó esta semana o la anterior (esta aún no ha acabado).
      if (prev === esta || addDays(prev, 7) === esta) r.rachaActual = run;
    }

    const pesos = entries(store, 'weight-').map(e => ({ date: e.date, kg: num(e.v) })).filter(e => e.kg > 0 && inRange(e.date, desde, hasta));
    r.peso = pesos.length ? { inicio: pesos[0].kg, fin: pesos[pesos.length - 1].kg, cambio: Math.round((pesos[pesos.length - 1].kg - pesos[0].kg) * 10) / 10, registros: pesos.length } : null;

    const suenoRango = entries(store, 'sleep-').filter(e => inRange(e.date, desde, hasta)).map(e => num(e.v)).filter(h => h > 0);
    r.sueno = suenoRango.length ? { media: Math.round(suenoRango.reduce((a, b) => a + b, 0) / suenoRango.length * 10) / 10, noches: suenoRango.length } : null;
    // Pasos: en días sin entreno 10.000 es el mínimo; en días de entreno (con cardio) es un reto extra.
    const entrenoDias = new Set(workouts.filter(e => e.v && !e.v.rest).map(e => e.date));
    const pasos = entries(store, 'steps-').filter(e => inRange(e.date, desde, hasta)).map(e => ({ date: e.date, n: num(e.v) })).filter(e => e.n > 0);
    const meta = opts.metaPasos || 10000;
    const grupo = l => ({ dias: l.length, cumplidos: l.filter(e => e.n >= meta).length });
    r.pasos = pasos.length ? Object.assign({ media: Math.round(pasos.reduce((a, b) => a + b.n, 0) / pasos.length) }, grupo(pasos), {
      descanso: grupo(pasos.filter(e => !entrenoDias.has(e.date))),
      entreno: grupo(pasos.filter(e => entrenoDias.has(e.date))),
    }) : null;
    return r;
  }

  // Cumplimiento de la ronda: entrenos de gimnasio hechos frente a los que tocaban hasta hoy.
  // Cada semana (lunes a domingo) pide `porSemana`; una semana a medias pide su parte. La semana en curso solo
  // cuenta los días que ya han pasado (sin hoy), así que acabar la semana pronto nunca deja "por detrás".
  function ritmo(store, opts) {
    const { inicio, fin, hoy } = opts, porSemana = opts.porSemana || 4;
    if (!inicio || !fin || !hoy || hoy < inicio) return null;
    const dias = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
    const hasta = hoy < fin ? hoy : fin;
    const hechos = entries(store, 'workout-').filter(e => e.v && typeof e.v === 'object' && !e.v.rest && !e.v.alt && e.date >= inicio && e.date <= hasta).length;
    const semanaHoy = mondayOf(hoy);
    let debidos = 0, total = 0;
    for (let w = mondayOf(inicio); w <= mondayOf(fin); w = addDays(w, 7)) {
      const a = w < inicio ? inicio : w, b = addDays(w, 6) > fin ? fin : addDays(w, 6);
      const cuota = Math.round(porSemana * (dias(a, b) + 1) / 7);
      total += cuota;
      if (w < semanaHoy) debidos += cuota;
      else if (w === semanaHoy) debidos += Math.floor(porSemana * Math.max(0, Math.min(dias(a, hoy), dias(a, b) + 1)) / 7);
    }
    return { hechos, debidos, total, diferencia: hechos - debidos };
  }

  // Pasos de la ronda: media diaria frente a la meta. Hoy no cuenta (el día no ha acabado) y los días sin
  // apuntar tampoco: no son ceros, son días sin dato.
  function ritmoPasos(store, opts) {
    const { inicio, fin, hoy } = opts, meta = opts.meta || 10000;
    if (!inicio || !fin || !hoy || hoy < inicio) return null;
    const ayer = addDays(hoy, -1), hasta = ayer < fin ? ayer : fin;
    const posibles = Math.max(0, Math.round((Date.parse(hasta + 'T12:00:00Z') - Date.parse(inicio + 'T12:00:00Z')) / 86400000) + 1);
    const pasos = entries(store, 'steps-').filter(e => e.date >= inicio && e.date <= hasta).map(e => num(e.v)).filter(n => n > 0);
    const media = pasos.length ? Math.round(pasos.reduce((a, b) => a + b, 0) / pasos.length) : null;
    return { media, meta, dias: pasos.length, posibles, diferencia: media == null ? null : media - meta };
  }

  return { compute, mondayOf, ritmo, ritmoPasos };
});
