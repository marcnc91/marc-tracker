/* Análisis de progreso de cargas: evolución por ejercicio + notas, y el texto para la IA.
   Lógica pura (sin DOM). Navegador: window.AnalisisLib · Node: require('./analisis.js').
   Solo lee workout-* (y weight-* para los ejercicios con peso corporal). No escribe nada. */
(function (root, factory) {
  const lib = factory(root.ExerciseLib || (typeof require === 'function' ? require('./exercises.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.AnalisisLib = lib;
})(typeof self !== 'undefined' ? self : this, function (XL) {
  'use strict';

  const CONFIG = {
    tolerancia: 0.01,          // ±1 % de e1RM = "se mantiene"
    sesionesEstancado: 3,      // últimas N sesiones sin superar el mejor e1RM anterior → estancado
    sesionesEnPrompt: 8,       // sesiones por ejercicio que se mandan a la IA
    // Palabras en notas que conviene revisar (molestias, lesiones…)
    alertaNota: /dolor|duele|molest|lesi[oó]n|tir[oó]n|pinchazo|sobrecarga|contractura|resentid|crujid/i,
  };

  const DAY = 86400000;
  const t = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; };
  const round = (v, d) => { const f = Math.pow(10, d); return Math.round(v * f) / f; };
  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const fechaCorta = d => isDate(d) ? `${+d.slice(8, 10)} ${MESES[+d.slice(5, 7) - 1]}` : String(d);
  const epley = (load, reps) => load * (1 + reps / 30);
  const text = s => (typeof s === 'string' ? s.trim() : '');

  function weightEntries(store) {
    const out = new Map();
    Object.keys(store).filter(k => k.startsWith('weight-')).forEach(k => { const w = num(store[k]); if (w > 0) out.set(k.slice(7), w); });
    Object.keys(store).filter(k => k.startsWith('medidas-')).forEach(k => {
      const w = store[k] && num(store[k].peso); if (w > 0 && !out.has(k.slice(8))) out.set(k.slice(8), w);
    });
    return [...out].map(([date, weight]) => ({ date, weight })).sort((a, b) => a.date.localeCompare(b.date));
  }
  function bodyweightOn(entries, date) {
    let bw = null;
    for (const e of entries) { if (e.date <= date) bw = e.weight; else break; }
    return bw || (entries.length ? entries[0].weight : null);
  }
  function linreg(xs, ys) {
    const n = xs.length; if (n < 2) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
    return sxx ? sxy / sxx : null;
  }

  // desde/hasta: 'AAAA-MM-DD' (incluidos). hasta es opcional.
  function analyze(store, opts) {
    const desde = (opts && opts.desde) || '0000-00-00';
    const hasta = (opts && opts.hasta) || '9999-12-31';
    const custom = Array.isArray(store['exercise-custom']) ? store['exercise-custom'] : [];
    const weights = weightEntries(store);
    const byId = new Map();
    const notasDia = [];
    let sesiones = 0, descansos = 0, alternativos = 0;

    Object.keys(store).filter(k => k.startsWith('workout-')).sort().forEach(k => {
      const d = store[k];
      if (!d) return;
      const date = isDate(d.date) ? d.date : k.slice(8);
      if (date < desde || date > hasta) return;
      const valoracion = Number.isInteger(d.rating) && d.rating >= 1 && d.rating <= 5 ? d.rating : null;
      if (text(d.note) || valoracion) notasDia.push({ date, sesion: d.rest ? 'Descanso' : d.alt ? 'Entreno alternativo' : (d.viaName || ''), nota: text(d.note), valoracion });
      if (d.rest) { descansos++; return; }
      if (d.alt) { alternativos++; return; }
      if (!Array.isArray(d.exercises)) return;
      sesiones++;
      d.exercises.forEach(ex => {
        const id = XL ? XL.resolveExerciseId(ex, date) : (ex.exerciseId || ex.name);
        if (!id || !Array.isArray(ex.sets)) return;
        const def = XL ? XL.getExercise(id, custom) : null;
        if (def && def.loadModel === 'none') return;
        const bw = def && def.loadModel === 'bodyweight' ? bodyweightOn(weights, date) : null;
        let best = null, top = null;
        const series = [];
        ex.sets.forEach(s => {
          const raw = num(s.weight), reps = parseInt(s.reps, 10) || 0;
          if (raw == null && !reps) return;
          series.push(`${raw != null ? raw : '?'}×${reps || '?'}`);
          const load = XL ? XL.totalLoad(s.weight, def, bw) : (raw || 0);
          if (load > 0 && reps > 0) {
            const e = epley(load, reps);
            if (!best || e > best.e1rm) best = { e1rm: e, load, reps, raw };
            if (!top || load > top.load || (load === top.load && reps > top.reps)) top = { load, reps, raw };
          }
        });
        if (!best) return;
        if (!byId.has(id)) byId.set(id, { id, nombre: (def && def.name) || ex.originalName || ex.name || id, extra: def ? def.extraLoadKg || 0 : 0, pesoCorporal: !!(def && def.loadModel === 'bodyweight'), sesiones: [] });
        const rir = ex.rir === 0 || (ex.rir != null && ex.rir !== '') ? Number(ex.rir) : null;
        const prev = byId.get(id).sesiones.find(s => s.date === date);
        const row = { date, e1rm: round(best.e1rm, 1), mejorPeso: best.raw, mejorReps: best.reps, top: top.raw, reps: top.reps, carga: round(top.load, 1), series: series.join(', '), rir, nota: text(ex.comment), notaDia: text(d.note), objetivo: ex.target || '' };
        if (!prev) byId.get(id).sesiones.push(row);
        else if (row.e1rm > prev.e1rm) Object.assign(prev, row);
      });
    });

    const ejercicios = [...byId.values()].map(e => {
      const ses = e.sesiones.sort((a, b) => a.date.localeCompare(b.date));
      const first = ses[0], last = ses[ses.length - 1];
      const mejor = ses.reduce((m, s) => (s.e1rm > m.e1rm ? s : m), first);
      let cambioPct = 0, tendencia = 'sin datos';
      if (ses.length >= 2) {
        const x0 = t(first.date), xs = ses.map(s => (t(s.date) - x0) / DAY);
        const slope = linreg(xs, ses.map(s => s.e1rm));
        cambioPct = slope != null ? slope * xs[xs.length - 1] / first.e1rm : (last.e1rm - first.e1rm) / first.e1rm;
        tendencia = cambioPct > CONFIG.tolerancia ? 'sube' : cambioPct < -CONFIG.tolerancia ? 'baja' : 'mantiene';
      }
      const alertas = [];
      const n = CONFIG.sesionesEstancado;
      if (ses.length > n) {
        const antes = Math.max(...ses.slice(0, -n).map(s => s.e1rm));
        if (ses.slice(-n).every(s => s.e1rm <= antes)) alertas.push({ tipo: 'estancado', texto: `${n} sesiones sin superar ${round(antes, 1)} kg de e1RM` });
      }
      if (tendencia === 'baja') alertas.push({ tipo: 'baja', texto: `e1RM ${round(cambioPct * 100, 1)} % en el período` });
      const ultimas = ses.slice(-3);
      if (ultimas.filter(s => s.rir === 0).length >= 2) alertas.push({ tipo: 'fallo', texto: 'Al fallo (RIR 0) en varias de las últimas sesiones' });
      if (last.rir != null && last.rir >= 3) alertas.push({ tipo: 'facil', texto: `Última sesión con RIR ${last.rir}+: margen para subir` });
      const conAlertaNota = ses.filter(s => CONFIG.alertaNota.test(s.nota));
      if (conAlertaNota.length) alertas.push({ tipo: 'nota', texto: `Notas con molestias: ${conAlertaNota.map(s => fechaCorta(s.date)).join(', ')}` });
      return {
        id: e.id, nombre: e.nombre, extraKg: e.extra, pesoCorporal: e.pesoCorporal, sesiones: ses,
        e1rmInicial: first.e1rm, e1rmFinal: last.e1rm, e1rmMejor: mejor.e1rm,
        cambioPct: round(cambioPct * 100, 1), tendencia, alertas,
      };
    });
    const orden = { baja: 0, mantiene: 1, 'sin datos': 2, sube: 3 };
    ejercicios.sort((a, b) => (b.alertas.length > 0) - (a.alertas.length > 0) || orden[a.tendencia] - orden[b.tendencia] || a.nombre.localeCompare(b.nombre, 'es'));

    const evaluados = ejercicios.filter(e => e.sesiones.length >= 2);
    return {
      desde: desde === '0000-00-00' ? null : desde, hasta: hasta === '9999-12-31' ? null : hasta,
      sesiones, descansos, alternativos, notasDia, ejercicios, sueno: sleepSummary(store, desde, hasta), pasos: stepsSummary(store, desde, hasta),
      // Notas del día que hablan de molestias: un único aviso para todo el período.
      molestiasDia: notasDia.filter(n => CONFIG.alertaNota.test(n.nota)).map(n => ({ date: n.date, fecha: fechaCorta(n.date), nota: n.nota })),
      resumen: {
        ejercicios: ejercicios.length, evaluados: evaluados.length,
        suben: evaluados.filter(e => e.tendencia === 'sube').length,
        mantienen: evaluados.filter(e => e.tendencia === 'mantiene').length,
        bajan: evaluados.filter(e => e.tendencia === 'baja').length,
        conAlertas: ejercicios.filter(e => e.alertas.length).length,
      },
    };
  }

  // Texto para la IA (Gemini en la app, o para pegar a Claude). ctx: { fase, ronda, rango, peso }
  // Horas de sueño ('sleep-AAAA-MM-DD') dentro del período: media, noches y las últimas 7.
  function sleepSummary(store, desde, hasta) {
    const rows = Object.keys(store).filter(k => k.startsWith('sleep-')).map(k => ({ date: k.slice(6), h: Number(store[k]) }))
      .filter(x => isDate(x.date) && x.h > 0 && x.date >= desde && x.date <= hasta).sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) return null;
    const avg = v => round(v.reduce((a, x) => a + x.h, 0) / v.length, 1);
    const ult = rows.slice(-7);
    return { noches: rows.length, media: avg(rows), media7: avg(ult), menos7: rows.filter(x => x.h < 7).length, ultimas: ult };
  }

  // Pasos diarios ('steps-AAAA-MM-DD') dentro del período.
  const META_PASOS = 10000;
  function stepsSummary(store, desde, hasta) {
    const rows = Object.keys(store).filter(k => k.startsWith('steps-')).map(k => ({ date: k.slice(6), n: Number(store[k]) }))
      .filter(x => isDate(x.date) && x.n > 0 && x.date >= desde && x.date <= hasta).sort((a, b) => a.date.localeCompare(b.date));
    if (!rows.length) return null;
    return { dias: rows.length, media: Math.round(rows.reduce((a, x) => a + x.n, 0) / rows.length), cumplidos: rows.filter(x => x.n >= META_PASOS).length, ultimos: rows.slice(-7) };
  }

  function buildPrompt(res, ctx) {
    const c = ctx || {};
    const L = [];
    L.push('Eres mi entrenador. Soy principiante: háblame claro, sin tecnicismos (si usas uno, explícalo en pocas palabras).');
    L.push('Revisa mis datos y dime solo en qué me tengo que centrar ahora. Responde en español con este formato exacto:');
    L.push('- Una frase de resumen: cómo voy en general, citando el veredicto del semáforo.');
    L.push('- Primero, un punto por cada luz del semáforo que NO esté en verde (ámbar o rojo): por qué está así según mis datos y cómo arreglarlo. Si con los datos no se puede saber la causa, dímelo y dame deberes concretos para esta semana: qué revisar o apuntar (alimentación y cantidades, lo que como antes de entrenar, sueño, estrés, cómo me peso o me mido…). Si una luz está «sin datos», dime qué tengo que apuntar.');
    L.push('- Después, lo más importante del entreno, hasta llegar a 3-5 puntos en total (máximo 6 si el semáforo tiene varias luces mal). Cada punto: una acción concreta, en 1-2 frases.');
    L.push('Reglas:');
    L.push('- NO repases ejercicio por ejercicio ni músculo por músculo. Nombra un ejercicio solo si hay algo que destaque de verdad (lleva varias sesiones estancado o bajando, molestias, va al fallo, o le sobra margen claro) y di qué hacer (p. ej. «en remo bajo, sube a 45 kg»).');
    L.push('- Si todo va bien en algo, no lo comentes por separado: cabe en la frase de resumen.');
    L.push('- Ten en cuenta mis notas y valoraciones del día (energía, molestias), las horas de sueño, los pasos diarios, los entrenos alternativos y la fase (dieta y objetivo). Si duermo poco, dilo como posible causa.');
    L.push('- Nada de introducciones, despedidas ni tablas. Máximo 160 palabras en total.');
    L.push('- No inventes datos que no estén aquí. Si falta algo importante, dilo en un punto.');
    L.push('');
    L.push('## Contexto');
    if (c.fase) L.push(`- Fase: ${c.fase.tipo} desde ${c.fase.inicio} hasta ${c.fase.objetivo} · ${c.fase.kcal} kcal · P ${c.fase.prot} g / C ${c.fase.carb} g / G ${c.fase.fat} g`);
    if (c.ronda) L.push(`- Ronda: ${c.ronda}`);
    L.push(`- Período analizado: ${c.rango || `${res.desde || 'inicio'} → ${res.hasta || 'hoy'}`} · ${res.sesiones} sesiones de pesas · ${res.alternativos || 0} entrenos alternativos (descritos en las notas) · ${res.descansos} descansos`);
    if (res.sueno) L.push(`- Sueño: media ${res.sueno.media} h en ${res.sueno.noches} noches registradas (${res.sueno.menos7} por debajo de 7 h) · últimas: ${res.sueno.ultimas.map(x => `${x.date.slice(5)} ${x.h} h`).join(', ')}`);
    else L.push('- Sueño: sin registrar.');
    if (res.pasos) L.push(`- Pasos (objetivo: ${META_PASOS} cada día): media ${res.pasos.media} en ${res.pasos.dias} días registrados · objetivo cumplido ${res.pasos.cumplidos} días · últimos: ${res.pasos.ultimos.map(x => `${x.date.slice(5)} ${x.n}`).join(', ')}`);
    else L.push(`- Pasos (objetivo: ${META_PASOS} cada día): sin registrar.`);
    if (c.peso) L.push(`- Peso corporal: ${c.peso}`);
    if (c.semaforo) L.push(`- Semáforo de la fase: ${c.semaforo}`); // una línea por luz, con color, objetivo y causa probable
    L.push('- e1RM = Epley con la carga total (en press en barra guiada se suman 15 kg de barra; en ejercicios de peso corporal se suma mi peso). "carga" es la serie más pesada.');
    L.push(`- Resumen: ${res.resumen.evaluados} ejercicios con 2+ sesiones · suben ${res.resumen.suben} · se mantienen ${res.resumen.mantienen} · bajan ${res.resumen.bajan}`);
    L.push('');
    L.push('## Ejercicios');
    res.ejercicios.forEach(e => {
      L.push(`### ${e.nombre}${e.extraKg ? ` (+${e.extraKg} kg barra)` : ''}${e.pesoCorporal ? ' (peso corporal + lastre)' : ''}`);
      L.push(`Tendencia: ${e.tendencia}${e.sesiones.length >= 2 ? ` (${e.cambioPct > 0 ? '+' : ''}${e.cambioPct} % e1RM)` : ''} · e1RM ${e.e1rmInicial} → ${e.e1rmFinal} kg (mejor ${e.e1rmMejor})`);
      if (e.alertas.length) L.push(`Alertas: ${e.alertas.map(a => a.texto).join('; ')}`);
      e.sesiones.slice(-CONFIG.sesionesEnPrompt).forEach(s => {
        const extra = [s.objetivo ? `objetivo ${s.objetivo}` : '', s.rir != null ? `RIR ${s.rir}` : '', s.nota ? `nota: "${s.nota}"` : ''].filter(Boolean).join(' · ');
        L.push(`- ${s.date}: ${s.series} → e1RM ${s.e1rm}${extra ? ' · ' + extra : ''}`);
      });
    });
    if (res.notasDia.length) {
      L.push('');
      L.push('## Notas y valoración del día (1 = muy mal, 5 = genial)');
      res.notasDia.forEach(n => L.push(`- ${n.date}${n.sesion ? ` (${n.sesion})` : ''}:${n.valoracion ? ` valoración ${n.valoracion}/5` : ''}${n.nota ? ` "${n.nota}"` : ''}`));
    }
    return L.join('\n');
  }

  return { CONFIG, analyze, buildPrompt };
});
