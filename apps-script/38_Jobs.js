/**
 * Jobs — cola persistente (hoja TRABAJOS) con pasos, checkpoints, reintentos
 * con backoff, cancelación segura antes del commit y arrendamiento (lease) para
 * que dos ejecuciones no procesen el mismo trabajo.
 * Un único disparador temporal (cada 5 min) ejecuta procesarColaTrabajos_() (privado);
 * no se crea un disparador por trabajo. google.script.run es asíncrono para la
 * interfaz pero NO elimina el límite de 6 min por ejecución: cada ejecución
 * respeta PRESUPUESTO_TRABAJO_MS y guarda checkpoint.
 */
var Jobs = (function () {
  'use strict';
  var ESTADOS = { PENDIENTE: 'PENDIENTE', PROCESANDO: 'PROCESANDO', LISTO: 'LISTO', ERROR: 'ERROR', CANCELADO: 'CANCELADO' };
  var TRANSITORIO = /too many times|timed out|timeout|Exceeded maximum execution|Internal error|try again|Rate Limit|backend error|Service unavailable|OCUPADO|Address unavailable|Servicio no disponible/i;

  function t_() { return Repo.table('TRABAJOS'); }

  function enqueue(tipo, payload, idempotencia, responsable, maxIntentos) {
    return Util.withLock(function () {
      var t = t_();
      if (idempotencia) {
        var ex = t.where(function (j) { return j.idempotencia === idempotencia && j.estado !== ESTADOS.ERROR && j.estado !== ESTADOS.CANCELADO; })[0];
        if (ex) return { job: ex, existente: true };
      }
      var now = Util.nowIso();
      var j = { id: Util.shortId('JOB'), tipo: tipo, estado: ESTADOS.PENDIENTE, idempotencia: idempotencia || '', payload: payload, progreso: 0, paso: 'EN_COLA', checkpoint: {},
        intentos: 0, maxIntentos: maxIntentos || Config.getNum('MAX_INTENTOS'), proximoIntento: now, error: '', responsable: responsable || '', creadoEn: now, actualizadoEn: now, resultado: null, bloqueoHasta: '', cancelar: false };
      t.append([j]);
      t.invalidate();
      return { job: t.find('id', j.id), existente: false };
    });
  }

  function get(id) { t_().invalidate(); return t_().find('id', id); }

  /** Toma el arrendamiento de un trabajo concreto o del siguiente elegible (opcional: filtro y exclusiones). */
  function claim_(id, filtro, excluir) {
    return Util.withLock(function () {
      var t = t_(); t.invalidate();
      var now = Util.nowIso();
      var cands = t.where(function (j) {
        if (id && j.id !== id) return false;
        if (excluir && excluir[j.id]) return false;
        if (filtro && !filtro(j)) return false;
        if (j.estado === ESTADOS.PENDIENTE) return j.proximoIntento <= now;
        if (j.estado === ESTADOS.PROCESANDO) return j.bloqueoHasta && j.bloqueoHasta < now; // ejecución anterior interrumpida
        return false;
      }).sort(function (a, b) { return a.creadoEn < b.creadoEn ? -1 : 1; });
      if (!cands.length) return null;
      var j = cands[0];
      j.estado = ESTADOS.PROCESANDO; j.bloqueoHasta = Util.addMinutesIso(7); j.actualizadoEn = now;
      t.update(j);
      return j;
    });
  }

  /**
   * Escritura de un trabajo con LECTURA FRESCA y COMBINACIÓN bajo bloqueo (v0.1.2).
   * `mutar(fresco)` recibe la fila recién leída y modifica solo los campos de los que es
   * dueño quien escribe; devuelve false para no escribir. Así el trabajador nunca
   * sobrescribe con un objeto viejo la solicitud `cancelar` hecha por otra ejecución
   * (y cancel()/retry() no pisan el progreso del trabajador).
   */
  function update_(id, mutar) {
    return Util.withLock(function () {
      var t = t_(); t.invalidate();
      var f = t.find('id', id);
      if (!f) throw appError_('NO_EXISTE', 'Trabajo inexistente: ' + id);
      if (mutar(f) === false) return f;
      f.actualizadoEn = Util.nowIso();
      t.update(f);
      return f;
    });
  }
  /** Campos que pertenecen al trabajador (nunca incluye `cancelar`). */
  var CAMPOS_TRABAJADOR = ['estado', 'progreso', 'paso', 'checkpoint', 'bloqueoHasta', 'resultado', 'error', 'intentos', 'proximoIntento', 'actualizadoEn'];
  function sync_(j, f) { CAMPOS_TRABAJADOR.concat(['cancelar']).forEach(function (k) { j[k] = f[k]; }); }
  function commitIniciado_(f) { return !!(f && f.checkpoint && f.checkpoint.commitIniciado); }

  /** Limpieza propia al cancelar (fuera del bloqueo de la cola): solo temporales del propio reporte. */
  function alCancelar_(j) {
    if (j.tipo === 'GENERAR_REPORTE' && j.checkpoint && j.checkpoint.reporteId) {
      try { setReportFields_(j.checkpoint.reporteId, { estado: 'CANCELADO', fase: 'CANCELADO' }); } catch (e) { /* sin reserva aún */ }
      try { DriveStore.trashOwnTemps(j.checkpoint.reporteId); } catch (e2) { console.warn('Limpieza de temporales: ' + e2.message); }
    }
  }

  function handler_(tipo) {
    switch (tipo) {
      case 'IMPORTAR_ARCHIVO': return jobImportarArchivo_;
      case 'APROBAR_IMPORTACION': return jobAprobarImportacion_;
      case 'GENERAR_REPORTE': return jobGenerarReporte_;
      case 'RECONSTRUIR_AGREGADOS': return jobReconstruirAgregados_;
      case 'RESPALDO': return jobRespaldo_;
      case 'MANTENIMIENTO': return jobMantenimiento_;
      case 'LOTE_INVENTARIO': return jobLoteInventario_;
      case 'LOTE_VALIDAR': return jobLoteValidar_;
      case 'LOTE_APROBAR': return jobLoteAprobar_;
      default: return null;
    }
  }

  /**
   * Ejecuta un trabajo reclamado hasta terminar o agotar el presupuesto.
   * ctl.checkpoint(progreso, paso, cp):
   *  - bajo bloqueo relee la fila; si hay cancelación pendiente y el commit NO ha iniciado,
   *    no escribe y lanza CANCELADO;
   *  - combina cp con el checkpoint guardado (commitIniciado es pegajoso: una vez true, sigue true);
   *  - el paso a commit (cp.commitIniciado) se decide en la MISMA sección crítica que la
   *    verificación de cancelación: o gana la cancelación (no hay commit) o gana el commit
   *    (cancel() lo rechaza con NO_CANCELABLE). Nunca ambas.
   */
  function execute_(j, budgetMs, opts) {
    var budget = Math.min(budgetMs || Config.getNum('PRESUPUESTO_TRABAJO_MS'), 300000);
    var deadline = Date.now() + budget;
    var h = handler_(j.tipo);
    if (!h) { update_(j.id, function (f) { f.estado = ESTADOS.ERROR; f.error = 'Tipo de trabajo desconocido'; f.bloqueoHasta = ''; }); return get(j.id); }
    var ctl = {
      deadline: deadline,
      budgetMs: budget,
      fasesMax: opts && opts.fasesMax ? Number(opts.fasesMax) : 0, // diagnóstico por tramos: pausa tras N fases nuevas
      timeLeft: function () { return deadline - Date.now(); },
      checkpoint: function (progreso, paso, cp) {
        var cancelado = false;
        var f = update_(j.id, function (fr) {
          if (fr.cancelar && !commitIniciado_(fr)) { cancelado = true; return false; }
          var nuevo = Object.assign({}, fr.checkpoint || {}, cp || {});
          if (commitIniciado_(fr)) nuevo.commitIniciado = true;
          fr.progreso = progreso; fr.paso = paso; fr.checkpoint = nuevo; fr.bloqueoHasta = Util.addMinutesIso(7);
        });
        sync_(j, f);
        if (cancelado) throw appError_('CANCELADO', 'Trabajo cancelado por el usuario antes del commit.');
      },
      cancelacionPendiente: function () { var f = get(j.id); return !!(f && f.cancelar && !commitIniciado_(f)); }
    };
    var r = null, err = null;
    try { r = h(j, ctl); } catch (e) { err = e; }

    // Transición final: lectura fresca + combinación bajo bloqueo (no borra `cancelar`).
    var cancelarLimpieza = false, auditar = null;
    var fin = update_(j.id, function (f) {
      var commit = commitIniciado_(f), cancelPend = f.cancelar && !commit;
      f.bloqueoHasta = '';
      if (err && err.codigo === 'CANCELADO') { f.estado = ESTADOS.CANCELADO; f.error = err.message; f.paso = 'CANCELADO'; return; }
      if (cancelPend) {
        // Cancelación aceptada antes del commit: gana aunque el trabajador haya pausado, fallado o
        // terminado una etapa sin commit (sus salidas parciales no tienen efecto oficial).
        f.estado = ESTADOS.CANCELADO; f.paso = 'CANCELADO'; f.error = 'Cancelado por el usuario antes del commit.'; cancelarLimpieza = true; return;
      }
      if (!err && r && r.done) { f.estado = ESTADOS.LISTO; f.progreso = 100; f.paso = 'LISTO'; f.resultado = r.resultado || null; f.error = ''; return; }
      if (!err) { f.estado = ESTADOS.PENDIENTE; f.proximoIntento = Util.nowIso(); f.error = ''; return; } // pausa por presupuesto: progreso ya guardado
      var transit = (err.extra && err.extra.transitorio) || TRANSITORIO.test(String(err.message));
      f.intentos = (f.intentos || 0) + 1;
      f.error = (err.esAplicacion ? '' : 'Interno: ') + String(err.message).slice(0, 900);
      if (transit && f.intentos < f.maxIntentos) {
        f.estado = ESTADOS.PENDIENTE;
        f.proximoIntento = Util.addMinutesIso(Math.pow(2, f.intentos)); // 2,4,8,16 min
        f.paso = String(f.paso || '').replace(/ \(reintento programado\)$/, '') + ' (reintento programado)';
      } else f.estado = ESTADOS.ERROR;
      auditar = { tipo: f.tipo, error: f.error, estado: f.estado, intentos: f.intentos };
    });
    sync_(j, fin);
    if (cancelarLimpieza) alCancelar_(j);
    if (err && err.codigo !== 'CANCELADO' && !err.esAplicacion) console.error('Trabajo ' + j.id + ': ' + (err.stack || err));
    if (auditar || (err && err.codigo === 'CANCELADO') || cancelarLimpieza) Audit.log({ accion: auditar ? 'TRABAJO_FALLA' : 'TRABAJO_CANCELADO', entidad: 'TRABAJO', entidadId: j.id, email: j.responsable, resultado: auditar ? 'ERROR' : 'OK', detalle: auditar || { tipo: j.tipo, estado: j.estado, paso: j.paso } });
    return j;
  }

  /** opts.fasesMax (diagnóstico): el trabajo pausa tras completar N fases nuevas, como si se agotara el presupuesto. */
  function runInline(id, budgetMs, opts) {
    var j = claim_(id);
    if (!j) return get(id);
    return execute_(j, budgetMs, opts);
  }

  /**
   * Procesa la cola hasta agotar el presupuesto (disparador; y la interfaz con un filtro).
   * Un trabajo que PAUSA por presupuesto no se vuelve a tomar en esta ejecución, pero tampoco
   * bloquea a los demás: se excluye y se sigue con el siguiente (v0.1.3; antes la cola se detenía
   * y un reporte que no cabía en un presupuesto corto podía impedir avanzar al resto).
   * @param {number=} budgetMs
   * @param {function(Object):boolean=} filtro solo trabajos que cumplan el filtro (p. ej., los de un lote)
   */
  function runQueue(budgetMs, filtro) {
    var end = Date.now() + (budgetMs || Config.getNum('PRESUPUESTO_TRABAJO_MS')), n = 0, pausados = {};
    while (Date.now() < end - 20000) {
      var j = claim_(null, filtro, pausados);
      if (!j) break;
      var res = execute_(j, end - Date.now());
      n++;
      if (res.estado === ESTADOS.PENDIENTE && !res.error) pausados[res.id] = true; // pausó: no se reintenta aquí
    }
    return n;
  }

  /**
   * Cancelación (bajo bloqueo, lectura fresca). PENDIENTE → CANCELADO inmediato; PROCESANDO →
   * marca `cancelar` y el trabajador se detiene en su siguiente punto de control o antes del commit.
   * Si el commit ya inició se rechaza (NO_CANCELABLE) y el trabajo continúa hasta LISTO.
   */
  function cancel(id, email) {
    var limpiar = false;
    var f = Util.withLock(function () {
      var t = t_(); t.invalidate();
      var j = t.find('id', id);
      if (!j) throw appError_('NO_EXISTE', 'Trabajo inexistente.');
      if (j.estado === ESTADOS.LISTO || j.estado === ESTADOS.ERROR || j.estado === ESTADOS.CANCELADO) return j;
      if (commitIniciado_(j)) throw appError_('NO_CANCELABLE', 'El trabajo ya inició su commit; no puede cancelarse. Espere a que termine.');
      if (j.estado === ESTADOS.PENDIENTE) { j.estado = ESTADOS.CANCELADO; j.paso = 'CANCELADO'; j.error = 'Cancelado por ' + email; limpiar = true; }
      else j.cancelar = true; // PROCESANDO: se detiene en el próximo punto de control
      j.actualizadoEn = Util.nowIso();
      t.update(j);
      return j;
    });
    if (limpiar) alCancelar_(f);
    return f;
  }

  function retry(id) {
    return update_(id, function (f) {
      if (f.estado !== ESTADOS.ERROR) throw appError_('NO_REINTENTABLE', 'Solo se reintentan trabajos en estado ERROR.');
      f.estado = ESTADOS.PENDIENTE; f.intentos = 0; f.proximoIntento = Util.nowIso(); f.error = ''; f.cancelar = false;
    });
  }

  function publicView(j) {
    if (!j) return null;
    return { id: j.id, tipo: j.tipo, estado: j.estado, progreso: j.progreso, paso: j.paso, error: j.error, intentos: j.intentos, creadoEn: j.creadoEn, actualizadoEn: j.actualizadoEn, resultado: j.resultado, responsable: j.responsable, proximoIntento: j.proximoIntento };
  }

  return { ESTADOS: ESTADOS, enqueue: enqueue, get: get, runInline: runInline, runQueue: runQueue, cancel: cancel, retry: retry, publicView: publicView, TRANSITORIO: TRANSITORIO, commitIniciado: commitIniciado_ };
})();

/**
 * Trabajador de la cola — PRIVADO (termina en "_"): no es invocable con google.script.run
 * ni aparece en el cliente, por lo que un visitante no puede ejecutarlo enviando un objeto
 * parecido a un evento. Lo instala setup() como disparador temporal (cada 5 min).
 * Punto manual autorizado: procesarColaAhora() (propietario, editor).
 * Verificación real en Google: probarDisparadorPrivado() + diagnostico().
 */
function procesarColaTrabajos_(e) {
  Repo.resetMemo(); Config.resetMemo();
  var n = 0;
  try {
    n = Jobs.runQueue();
    Metrics.persist();
    if (new Date().getMinutes() < 5) jobMantenimientoLigero_();
  } finally { Audit.flush(); }
  return n;
}
