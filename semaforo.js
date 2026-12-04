/* Semáforo de progreso: ¿peso, cintura y fuerza van acordes a la fase?
   Lógica pura (sin DOM). Funciona en el navegador (window.SemaforoLib) y en Node (require).
   Lee las claves tal cual están: weight-AAAA-MM-DD (número), medidas-AAAA-MM-DD (objeto con
   cintura/pecho/brazo_d/brazo_i/muslo_d/muslo_i en texto) y workout-AAAA-MM-DD. No escribe nada. */
(function (root, factory) {
  const lib = factory(root.ExerciseLib || (typeof require === 'function' ? require('./exercises.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.SemaforoLib = lib;
})(typeof self !== 'undefined' ? self : this, function (XL) {
  'use strict';

  const PHASE_KEY = 'phase-config';
  const DEFAULT_PHASE = {
    ronda: 11, tipo: 'hipertrofia', inicio: '2026-10-26', objetivo: '2026-12-16',
    kcal: 2700, prot: 160, carb: 330, fat: 75,
  };

  // ── Umbrales: todo lo ajustable está aquí ──────────────────────────
  // Cada métrica tiene bandas que se evalúan en orden; gana la primera que contiene el valor
  // (extremos incluidos). Lo que no cae en ninguna banda es rojo.
  // peso: kg/semana · cintura: cm totales en la fase · fuerza: % de ejercicios (ver fuerzaCuenta).
  const THRESHOLDS = {
    hipertrofia: {
      peso: [
        { color: 'green', min: 0.1, max: 0.3 },
        { color: 'amber', min: 0, max: 0.1 },
        { color: 'amber', min: 0.3, max: 0.45 },
      ],
      cintura: [
        { color: 'green', min: -Infinity, max: 0.5 },
        { color: 'amber', min: 0.5, max: 1 },
      ],
      fuerzaCuenta: 'sube',            // % de ejercicios que suben
      fuerza: [
        { color: 'green', min: 60, max: 100 },
        { color: 'amber', min: 40, max: 60 },
      ],
    },
    definicion: {
      peso: [
        { color: 'green', min: -0.5, max: -0.25 },
        { color: 'amber', min: -0.25, max: 0 },
        { color: 'amber', min: -0.7, max: -0.5 },
      ],
      cintura: [
        { color: 'amber', min: -0.3, max: 0.3 },   // se mantiene (±0,3 cm)
        { color: 'green', min: -Infinity, max: -0.3 },
      ],
      fuerzaCuenta: 'subeOMantiene',   // % de ejercicios que se mantienen o suben
      fuerza: [
        { color: 'green', min: 70, max: 100 },
        { color: 'amber', min: 50, max: 70 },
      ],
    },
    minPesos: 7,              // registros de peso mínimos en la fase
    ventanaMedia: 7,          // días de la media móvil
    minSesionesEjercicio: 2,  // sesiones mínimas de un ejercicio para contarlo
    toleranciaFuerza: 0.01,   // ±1 % de e1RM = "se mantiene"
  };

  const RANK = { green: 0, amber: 1, red: 2 };
  const DAY = 86400000;
  const t = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return isFinite(n) ? n : null; };
  const round = (v, d) => { const f = Math.pow(10, d); return Math.round(v * f) / f; };
  const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

  function normalizePhase(cfg) {
    const c = Object.assign({}, DEFAULT_PHASE, cfg || {});
    if (c.tipo !== 'definicion') c.tipo = 'hipertrofia';
    const rn = parseInt(c.ronda, 10);
    c.ronda = rn >= 1 ? rn : DEFAULT_PHASE.ronda;
    if (!isDate(c.inicio)) c.inicio = DEFAULT_PHASE.inicio;
    if (!isDate(c.objetivo)) c.objetivo = DEFAULT_PHASE.objetivo;
    ['kcal', 'prot', 'carb', 'fat'].forEach(k => { const n = num(c[k]); c[k] = n != null && n >= 0 ? n : DEFAULT_PHASE[k]; });
    return c;
  }

  function classify(value, bands) {
    const v = round(value, 3);
    const b = bands.find(b => v >= b.min - 1e-9 && v <= b.max + 1e-9);
    return b ? b.color : 'red';
  }
  const greenBand = bands => bands.find(b => b.color === 'green');

  // Regresión lineal por mínimos cuadrados. Devuelve pendiente por unidad de x.
  function linreg(xs, ys) {
    const n = xs.length;
    if (n < 2) return null;
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); }
    if (sxx === 0) return null;
    const slope = sxy / sxx;
    return { slope, intercept: my - slope * mx };
  }

  // ── Lectura de datos ─────────────────────────────────────────────
  function weightEntries(store) {
    const out = new Map();
    Object.keys(store).filter(k => k.startsWith('weight-')).forEach(k => {
      const w = num(store[k]); const d = k.slice(7);
      if (isDate(d) && w > 0) out.set(d, w);
    });
    // Igual que getWeightHistory de la app: el peso de medidas-* rellena los días sin weight-*.
    Object.keys(store).filter(k => k.startsWith('medidas-')).forEach(k => {
      const d = k.slice(8), m = store[k];
      const w = m && num(m.peso);
      if (isDate(d) && w > 0 && !out.has(d)) out.set(d, w);
    });
    return [...out].map(([date, weight]) => ({ date, weight })).sort((a, b) => a.date.localeCompare(b.date));
  }

  // Media móvil de 7 días naturales (el día y los 6 anteriores), solo con registros de la fase.
  // `center` es la fecha media de los registros de la ventana (en días): la media de una ventana
  // corresponde a ese punto, así la regresión no se sesga en los primeros días ni con huecos.
  function movingAverage(entries, windowDays) {
    return entries.map(e => {
      const from = t(e.date) - (windowDays - 1) * DAY;
      const win = entries.filter(x => t(x.date) >= from && t(x.date) <= t(e.date));
      const center = win.reduce((a, x) => a + t(x.date), 0) / win.length / DAY;
      return { date: e.date, weight: e.weight, avg: win.reduce((a, x) => a + x.weight, 0) / win.length, n: win.length, center };
    });
  }

  function computeWeight(store, phase, th) {
    const entries = weightEntries(store).filter(e => e.date >= phase.inicio);
    const bands = th[phase.tipo].peso;
    const base = { key: 'peso', label: 'Peso', unit: 'kg/sem', registros: entries.length, objetivo: greenBand(bands) };
    if (entries.length < th.minPesos) return Object.assign(base, { color: 'gray', value: null, insuficiente: true, serie: movingAverage(entries, th.ventanaMedia) });
    const serie = movingAverage(entries, th.ventanaMedia);
    const x0 = serie[0].center;
    const reg = linreg(serie.map(s => s.center - x0), serie.map(s => s.avg));
    if (!reg) return Object.assign(base, { color: 'gray', value: null, insuficiente: true, serie });
    const value = round(reg.slope * 7, 2);
    return Object.assign(base, {
      color: classify(value, bands), value, serie,
      mediaActual: round(serie[serie.length - 1].avg, 2),
      
    });
  }

  // Lee un perímetro de medidas-*: campo único o media de derecho/izquierdo.
  const MEASURE_FIELDS = {
    cintura: ['cintura'],
    pecho: ['pecho'],
    brazo: ['brazo', 'brazo_d', 'brazo_i'],
    muslo: ['muslo', 'muslo_d', 'muslo_i'],
  };
  function readMeasure(m, field) {
    if (!m || typeof m !== 'object') return null;
    const direct = num(m[field]);
    if (direct > 0) return direct;
    const vals = MEASURE_FIELDS[field].slice(1).map(f => num(m[f])).filter(v => v > 0);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }

  function measureChanges(store, phase) {
    const rows = Object.keys(store).filter(k => k.startsWith('medidas-')).map(k => ({ date: k.slice(8), m: store[k] }))
      .filter(r => isDate(r.date) && r.date >= phase.inicio).sort((a, b) => a.date.localeCompare(b.date));
    const out = {};
    Object.keys(MEASURE_FIELDS).forEach(f => {
      const pts = rows.map(r => ({ date: r.date, v: readMeasure(r.m, f) })).filter(p => p.v != null);
      out[f] = pts.length >= 2
        ? { desde: pts[0].date, hasta: pts[pts.length - 1].date, inicial: round(pts[0].v, 1), final: round(pts[pts.length - 1].v, 1), cambio: round(pts[pts.length - 1].v - pts[0].v, 1), mediciones: pts.length }
        : { mediciones: pts.length };
    });
    return out;
  }

  function computeWaist(store, phase, th) {
    const medidas = measureChanges(store, phase);
    const bands = th[phase.tipo].cintura;
    const c = medidas.cintura;
    const base = { key: 'cintura', label: 'Cintura', unit: 'cm', mediciones: c.mediciones, objetivo: greenBand(bands), otras: { pecho: medidas.pecho, brazo: medidas.brazo, muslo: medidas.muslo } };
    if (c.cambio == null) return Object.assign(base, { color: 'gray', value: null, insuficiente: true });
    return Object.assign(base, { color: classify(c.cambio, bands), value: c.cambio, desde: c.desde, hasta: c.hasta, inicial: c.inicial, final: c.final });
  }

  // ── Fuerza ───────────────────────────────────────────────────────
  // Epley sobre la carga total: peso escrito + extraLoadKg del catálogo (la barra de 15 kg
  // del press en guiada) o + peso corporal en los ejercicios con peso corporal.
  const epley = (load, reps) => load * (1 + reps / 30);

  function bodyweightOn(entries, date) {
    let bw = null;
    for (const e of entries) { if (e.date <= date) bw = e.weight; else break; }
    return bw || (entries.length ? entries[0].weight : null);
  }

  function exerciseIdOf(ex, date) {
    if (XL && XL.resolveExerciseId) return XL.resolveExerciseId(ex, date);
    return ex.exerciseId || ex.name || null;
  }
  function exerciseDef(id, custom) {
    return XL && XL.getExercise ? XL.getExercise(id, custom || []) : null;
  }
  function totalLoad(weight, def, bw) {
    if (XL && XL.totalLoad) return XL.totalLoad(weight, def, bw);
    const w = num(weight) || 0;
    return w > 0 ? w : 0;
  }

  function computeStrength(store, phase, th) {
    const custom = Array.isArray(store['exercise-custom']) ? store['exercise-custom'] : [];
    const weights = weightEntries(store);
    const byId = new Map();
    Object.keys(store).filter(k => k.startsWith('workout-')).sort().forEach(k => {
      const d = store[k];
      const date = d && isDate(d.date) ? d.date : k.slice(8);
      if (!d || d.rest || !Array.isArray(d.exercises) || date < phase.inicio) return;
      d.exercises.forEach(ex => {
        const id = exerciseIdOf(ex, date);
        if (!id || !Array.isArray(ex.sets)) return;
        const def = exerciseDef(id, custom);
        if (def && def.loadModel === 'none') return;
        const bw = def && def.loadModel === 'bodyweight' ? bodyweightOn(weights, date) : null;
        let best = null;
        ex.sets.forEach(s => {
          const load = totalLoad(s.weight, def, bw);
          const reps = parseInt(s.reps, 10) || 0;
          if (load > 0 && reps > 0) {
            const e = epley(load, reps);
            if (!best || e > best.e1rm) best = { e1rm: e, load, reps, raw: num(s.weight) };
          }
        });
        if (!best) return;
        if (!byId.has(id)) byId.set(id, { id, nombre: (def && def.name) || ex.originalName || ex.name || id, sesiones: new Map() });
        const prev = byId.get(id).sesiones.get(date);
        if (!prev || best.e1rm > prev.e1rm) byId.get(id).sesiones.set(date, best);
      });
    });

    const ejercicios = [];
    byId.forEach(e => {
      const ses = [...e.sesiones].map(([date, b]) => ({ date, e1rm: b.e1rm })).sort((a, b) => a.date.localeCompare(b.date));
      if (ses.length < th.minSesionesEjercicio) return;
      // Cambio = recta de regresión entre la primera y la última sesión (con 2 sesiones = la diferencia).
      const x0 = t(ses[0].date);
      const xs = ses.map(s => (t(s.date) - x0) / DAY);
      const reg = linreg(xs, ses.map(s => s.e1rm));
      const cambio = reg ? reg.slope * xs[xs.length - 1] : 0;
      const pct = cambio / ses[0].e1rm;
      const tendencia = pct > th.toleranciaFuerza ? 'sube' : pct < -th.toleranciaFuerza ? 'baja' : 'mantiene';
      ejercicios.push({ id: e.id, nombre: e.nombre, sesiones: ses.length, e1rmInicial: round(ses[0].e1rm, 1), e1rmFinal: round(ses[ses.length - 1].e1rm, 1), cambioPct: round(pct * 100, 1), tendencia });
    });
    ejercicios.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));

    const cfg = th[phase.tipo];
    const bands = cfg.fuerza;
    const suben = ejercicios.filter(e => e.tendencia === 'sube').length;
    const mantienen = ejercicios.filter(e => e.tendencia === 'mantiene').length;
    const bajan = ejercicios.filter(e => e.tendencia === 'baja').length;
    const base = { key: 'fuerza', label: 'Fuerza', unit: '%', cuenta: cfg.fuerzaCuenta, objetivo: greenBand(bands), ejercicios, suben, mantienen, bajan, total: ejercicios.length };
    if (!ejercicios.length) return Object.assign(base, { color: 'gray', value: null, insuficiente: true });
    const ok = cfg.fuerzaCuenta === 'subeOMantiene' ? suben + mantienen : suben;
    const value = round(ok / ejercicios.length * 100, 0);
    return Object.assign(base, { color: classify(value, bands), value, cuentan: ok });
  }

  // ── Textos ───────────────────────────────────────────────────────
  const fmt = (v, d) => v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
  const signed = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), d);

  function rangeText(band, unit, d) {
    if (!band) return '—';
    if (band.min === -Infinity) return `≤ ${signed(band.max, d)} ${unit}`;
    if (band.max === Infinity || (unit === '%' && band.max >= 100)) return `≥ ${fmt(band.min, d)} ${unit}`;
    return `${signed(band.min, d)} a ${signed(band.max, d)} ${unit}`;
  }

  function position(row) {
    if (row.color === 'green') return 'en rango';
    const g = row.objetivo;
    if (g && row.value < g.min) return row.key === 'fuerza' ? 'por debajo del objetivo' : 'por debajo del rango';
    if (g && row.value > g.max) return 'por encima del rango';
    return 'fuera de rango';
  }

  function describe(row, phase) {
    if (row.key === 'peso') {
      row.valorTexto = row.value == null ? '—' : `${signed(row.value, 2)} kg/sem`;
      row.rangoTexto = rangeText(row.objetivo, 'kg/sem', 2);
      if (row.insuficiente) { row.frase = `Datos insuficientes (${row.registros} de 7 registros desde el inicio)`; return row; }
      const verb = Math.abs(row.value) < 0.005 ? 'Peso estable' : row.value > 0 ? `Subes ${fmt(row.value, 2)} kg/sem` : `Bajas ${fmt(-row.value, 2)} kg/sem`;
      row.frase = `${verb} → ${position(row)}`;
    } else if (row.key === 'cintura') {
      row.valorTexto = row.value == null ? '—' : `${signed(row.value, 1)} cm`;
      row.rangoTexto = phase.tipo === 'definicion' ? 'bajar (< −0,3 cm)' : rangeText(row.objetivo, 'cm', 1);
      if (row.insuficiente) { row.frase = `Datos insuficientes (${row.mediciones} ${row.mediciones === 1 ? 'medición' : 'mediciones'} de cintura en la fase; hacen falta 2)`; return row; }
      const verb = Math.abs(row.value) < 0.05 ? 'Cintura igual' : `Cintura ${signed(row.value, 1)} cm`;
      row.frase = `${verb} → ${position(row)}`;
    } else {
      const quien = row.cuenta === 'subeOMantiene' ? 'mantienen o suben' : 'suben';
      row.valorTexto = row.value == null ? '—' : `${fmt(row.value, 0)} %`;
      row.rangoTexto = `${rangeText(row.objetivo, '%', 0)} ${quien}`;
      if (row.insuficiente) { row.frase = 'Datos insuficientes (ningún ejercicio con 2 sesiones en la fase)'; return row; }
      row.frase = `${row.cuenta === 'subeOMantiene' ? 'Mantienes o subes' : 'Suben'} ${row.cuentan} de ${row.total} ejercicios → ${position(row)}`;
    }
    return row;
  }

  const VERDICT = {
    green: 'Vas acorde', amber: 'Revisar', red: 'Fuera de rango', gray: 'Datos insuficientes',
  };

  function daysBetween(a, b) { return Math.round((t(b) - t(a)) / DAY); }

  function compute(store, phaseCfg, today, thresholds) {
    const phase = normalizePhase(phaseCfg);
    const th = thresholds || THRESHOLDS;
    const rows = [computeWeight(store, phase, th), computeWaist(store, phase, th), computeStrength(store, phase, th)].map(r => describe(r, phase));
    const rated = rows.filter(r => r.color !== 'gray');
    const worst = rated.length ? rated.reduce((w, r) => (RANK[r.color] > RANK[w] ? r.color : w), 'green') : 'gray';
    const hoy = isDate(today) ? today : new Date().toISOString().slice(0, 10);
    return {
      fase: phase,
      calculadoEl: hoy,
      diasRestantes: Math.max(0, daysBetween(hoy, phase.objetivo)),
      diasTranscurridos: Math.max(0, daysBetween(phase.inicio, hoy)),
      empezada: hoy >= phase.inicio,
      veredicto: { color: worst, texto: VERDICT[worst], sinDatos: rows.filter(r => r.color === 'gray').map(r => r.label) },
      filas: rows,
    };
  }

  // Versión compacta para el JSON exportado (sin la serie diaria completa).
  function summary(result) {
    return {
      calculadoEl: result.calculadoEl,
      fase: result.fase,
      diasRestantes: result.diasRestantes,
      veredicto: result.veredicto.texto,
      color: result.veredicto.color,
      filas: result.filas.map(r => {
        const o = { metrica: r.label, color: r.color, valor: r.value, unidad: r.unit, valorTexto: r.valorTexto, rangoObjetivo: r.rangoTexto, frase: r.frase };
        if (r.key === 'peso') { o.registros = r.registros; if (r.mediaActual != null) o.media7dActual = r.mediaActual; }
        if (r.key === 'cintura') { o.mediciones = r.mediciones; if (r.desde) Object.assign(o, { desde: r.desde, hasta: r.hasta, inicial: r.inicial, final: r.final }); o.otrasMedidas = r.otras; }
        if (r.key === 'fuerza') Object.assign(o, { cuenta: r.cuenta, suben: r.suben, mantienen: r.mantienen, bajan: r.bajan, ejercicios: r.ejercicios });
        return o;
      }),
      umbrales: THRESHOLDS[result.fase.tipo],
    };
  }

  return { PHASE_KEY, DEFAULT_PHASE, THRESHOLDS, normalizePhase, classify, linreg, weightEntries, movingAverage, readMeasure, measureChanges, compute, summary, rangeText };
});
