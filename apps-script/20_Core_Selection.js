/**
 * Core_Selection — elección de UNA observación vigente por año/mes/unidad/fuente.
 *
 * Reglas (docs/REGLAS_VERSIONES.md):
 *  R1. Solo participan importaciones con estado APROBADA y commit completo.
 *  R2. Selección MANUAL del Administrador (vigente a la fecha de referencia)
 *      prevalece si su importación es elegible.
 *  R3. Selección AUTO (v0.1.3): mayor fecha del documento (corte si se conoce; si no,
 *      recepción) → mayor recepción → mayor revisión → mayor aprobadoEn. Así, entre
 *      varias fotografías BI del mismo mes gana el ÚLTIMO CORTE, aunque se hayan
 *      incorporado en otro orden (carga histórica). El nombre de archivo NO interviene.
 *  R4. "Como se conocía al D" (en esta plataforma): solo importaciones recibidas ≤ D
 *      (si la recepción histórica es desconocida, cuenta la incorporación al sistema) y APROBADAS en D según
 *      su historial de estados (revocaciones posteriores no reescriben el pasado);
 *      selecciones manuales vigentes en D.
 *  R5. Dos fotografías BI del mismo mes NUNCA se suman: se elige una.
 *  R6. Consolidado disponible: por mes, Tesorería si existe cierre aprobado
 *      del mes; si no, BI. Cada mes lleva su etiqueta de fuente.
 *  R7. Reporte único: todos los meses provienen de una sola importación.
 */
var Selection = (function () {
  'use strict';

  var MODOS = Object.freeze({
    CIERRE_OFICIAL: 'CIERRE_OFICIAL', AVANCE_BI: 'AVANCE_BI',
    CONSOLIDADO: 'CONSOLIDADO', REPORTE_UNICO: 'REPORTE_UNICO'
  });
  var ETIQ_MODO = {
    CIERRE_OFICIAL: 'Cierre oficial (Tesorería)', AVANCE_BI: 'Avance BI (provisional)',
    CONSOLIDADO: 'Consolidado disponible (Tesorería + BI)', REPORTE_UNICO: 'Reporte único seleccionado'
  };

  function endOfDay_(isoDate) { return isoDate + 'T23:59:59'; }

  /** Estado de una entidad en un instante según su historial [{estado, ts}] (null si no había evento). */
  function stateAt(historial, refTs) {
    var st = null;
    (historial || []).forEach(function (e) { if (e.ts && e.ts <= refTs && (!st || e.ts >= st.ts)) st = e; });
    return st ? st.estado : null;
  }

  /**
   * Elegibilidad de una importación.
   *  - Vigente (sin fecha): estado actual APROBADA + commit.
   *  - "Como se conocía al D": recibida ≤ D y, según su HISTORIAL de estados, APROBADA en D
   *    (una revocación posterior a D no reescribe el pasado; una aprobación posterior no cuenta).
   *    Sin historial (datos antiguos) se usa el estado actual + aprobadoEn ≤ D.
   */
  function eligible_(imp, asOf) {
    if (!imp || imp.commitOk !== true) return false;
    if (!asOf) return imp.estado === 'APROBADA';
    // Recepción histórica desconocida (carga por lotes): la plataforma la conoce desde su incorporación.
    var recibida = imp.fechaRecepcion || String(imp.creadoEn || '').slice(0, 10);
    if (!recibida || recibida > asOf) return false;
    var ref = endOfDay_(asOf);
    if (imp.historial && imp.historial.length) return stateAt(imp.historial, ref) === 'APROBADA';
    return imp.estado === 'APROBADA' && !!imp.aprobadoEn && imp.aprobadoEn <= ref;
  }

  /** Fecha del documento para ordenar versiones: corte si se conoce; si no, recepción. */
  function fechaDoc_(i) { return i.fechaCorte || i.fechaRecepcion || ''; }
  function cmpAuto_(a, b) {
    // descendente por fecha del documento, recepción, revisión, aprobación
    var da = fechaDoc_(a), db = fechaDoc_(b);
    if (da !== db) return da < db ? 1 : -1;
    if ((a.fechaRecepcion || '') !== (b.fechaRecepcion || '')) return (a.fechaRecepcion || '') < (b.fechaRecepcion || '') ? 1 : -1;
    if ((a.revision || 0) !== (b.revision || 0)) return (b.revision || 0) - (a.revision || 0);
    if (a.aprobadoEn !== b.aprobadoEn) return a.aprobadoEn < b.aprobadoEn ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  }

  /** Índice de importaciones por id. */
  function indexImports(imports) { var m = {}; imports.forEach(function (i) { m[i.id] = i; }); return m; }

  /**
   * Resuelve una fuente para un año.
   * @return {Object} { [mes]: { [unidadId]: celda } } celda = {centavos, importId, fuente, parcial, modoSeleccion, imp}
   */
  function resolveSource(ctx, fuente, anio) {
    var impIdx = ctx.impIdx || indexImports(ctx.imports);
    var asOf = ctx.asOf || null;
    var refTs = asOf ? endOfDay_(asOf) : '9999-12-31T23:59:59';
    var byKey = {};
    ctx.aggs.forEach(function (a) {
      if (a.fuente !== fuente || a.anio !== anio) return;
      var imp = impIdx[a.importId];
      if (!eligible_(imp, asOf)) return;
      var k = a.mes + '|' + a.unidadId;
      (byKey[k] = byKey[k] || []).push({ agg: a, imp: imp });
    });
    var manual = {};
    (ctx.selecciones || []).forEach(function (s) {
      if (s.modo !== 'MANUAL' || s.fuente !== fuente || s.anio !== anio) return;
      if (s.vigenteDesde > refTs) return;
      if (s.vigenteHasta && s.vigenteHasta <= refTs) return;
      var k = s.mes + '|' + s.unidadId;
      if (!manual[k] || manual[k].vigenteDesde < s.vigenteDesde) manual[k] = s;
    });
    var out = {};
    Object.keys(byKey).forEach(function (k) {
      var cands = byKey[k], chosen = null, modoSel = 'AUTO';
      if (manual[k]) {
        for (var i = 0; i < cands.length; i++) if (cands[i].imp.id === manual[k].importId) { chosen = cands[i]; modoSel = 'MANUAL'; }
      }
      if (!chosen) {
        cands.sort(function (x, y) { return cmpAuto_(x.imp, y.imp); });
        chosen = cands[0];
      }
      var p = k.split('|'), mes = Number(p[0]), u = p[1];
      (out[mes] = out[mes] || {})[u] = {
        centavos: chosen.agg.centavos, importId: chosen.imp.id, fuente: fuente, modoSeleccion: modoSel,
        parcial: fuente === 'POWERBI' && chosen.imp.mesUltimo === mes,
        alternativas: cands.length - 1, fechaRecepcion: chosen.imp.fechaRecepcion, fechaCorte: chosen.imp.fechaCorte || null
      };
    });
    return out;
  }

  function fromSingleImport_(ctx, importId, anio) {
    var impIdx = ctx.impIdx || indexImports(ctx.imports);
    var imp = impIdx[importId];
    var out = {};
    if (!eligible_(imp, ctx.asOf || null)) return out;
    ctx.aggs.forEach(function (a) {
      if (a.importId !== importId || a.anio !== anio) return;
      (out[a.mes] = out[a.mes] || {})[a.unidadId] = {
        centavos: a.centavos, importId: imp.id, fuente: imp.fuente, modoSeleccion: 'REPORTE_UNICO',
        parcial: imp.fuente === 'POWERBI' && imp.mesUltimo === a.mes, alternativas: 0,
        fechaRecepcion: imp.fechaRecepcion, fechaCorte: imp.fechaCorte || null
      };
    });
    return out;
  }

  /**
   * Conjunto resuelto para un año según el modo.
   * @param {Object} ctx {imports, aggs, selecciones, asOf?, unidadIds}
   * @param {Object} q {modo, anio, importId? (REPORTE_UNICO)}
   * @return {{anio, modo, meses: Object<number,{fuente, etiqueta, unidades:Object}>, versiones: string[]}}
   */
  function resolveYear(ctx, q) {
    ctx.impIdx = ctx.impIdx || indexImports(ctx.imports);
    var modo = q.modo, anio = q.anio, raw;
    var T = null, B = null;
    if (modo === MODOS.REPORTE_UNICO) raw = { U: fromSingleImport_(ctx, q.importId, anio) };
    else {
      if (modo !== MODOS.AVANCE_BI) T = resolveSource(ctx, 'TESORERIA', anio);
      if (modo !== MODOS.CIERRE_OFICIAL) B = resolveSource(ctx, 'POWERBI', anio);
    }
    var meses = {}, versiones = {};
    for (var m = 1; m <= 12; m++) {
      var src = null, cells = null;
      if (modo === MODOS.REPORTE_UNICO) { cells = raw.U[m]; src = cells ? ctx.impIdx[q.importId].fuente : null; }
      else if (modo === MODOS.CIERRE_OFICIAL) { cells = T[m]; src = cells ? 'TESORERIA' : null; }
      else if (modo === MODOS.AVANCE_BI) { cells = B[m]; src = cells ? 'POWERBI' : null; }
      else {
        if (T[m]) { cells = T[m]; src = 'TESORERIA'; }
        else if (B[m]) { cells = B[m]; src = 'POWERBI'; }
      }
      if (!cells) { meses[m] = { fuente: null, etiqueta: 'Sin datos', unidades: {} }; continue; }
      var parcial = false, corte = null;
      Object.keys(cells).forEach(function (u) { versiones[cells[u].importId] = true; if (cells[u].parcial) { parcial = true; corte = cells[u].fechaCorte; } });
      meses[m] = {
        fuente: src, unidades: cells, parcial: parcial,
        etiqueta: src === 'TESORERIA' ? 'Cierre Tesorería' : (parcial ? 'BI avance' + (corte ? ' al ' + Periods.fmtFecha(corte) : ' (corte no certificado)') : 'BI')
      };
    }
    return { anio: anio, modo: modo, etiquetaModo: ETIQ_MODO[modo], asOf: ctx.asOf || null, meses: meses, versiones: Object.keys(versiones) };
  }

  /**
   * Materializa la tabla VERSIONES_VIGENTES (selección AUTO actual) para un año
   * y fuente: devuelve las filas a escribir comparando con las vigentes.
   */
  function diffVigentes(ctx, fuente, anio, vigentesActuales, ahoraIso, usuario) {
    var res = resolveSource({ imports: ctx.imports, aggs: ctx.aggs, selecciones: ctx.selecciones, impIdx: ctx.impIdx }, fuente, anio);
    var cerrar = [], abrir = [];
    var act = {};
    vigentesActuales.forEach(function (v) { if (v.fuente === fuente && v.anio === anio && !v.vigenteHasta) act[v.mes + '|' + v.unidadId] = v; });
    Object.keys(res).forEach(function (m) {
      Object.keys(res[m]).forEach(function (u) {
        var k = m + '|' + u, cell = res[m][u], cur = act[k];
        if (cur && cur.importId === cell.importId) return;
        if (cur && cur.modo === 'MANUAL' && cell.modoSeleccion !== 'MANUAL') return;
        if (cur) cerrar.push(cur.id);
        abrir.push({ anio: anio, mes: Number(m), unidadId: u, fuente: fuente, importId: cell.importId, modo: cell.modoSeleccion === 'MANUAL' ? 'MANUAL' : 'AUTO', vigenteDesde: ahoraIso, vigenteHasta: '', usuario: usuario, motivo: cell.modoSeleccion === 'MANUAL' ? 'Selección manual' : 'Regla automática (recepción/revisión)' });
      });
    });
    return { cerrar: cerrar, abrir: abrir };
  }

  /**
   * BI por defecto para el ajuste.
   *  1. Con fechas de recepción conocidas en ambos lados: último BI que cubre el mes y fue recibido antes del cierre.
   *  2. Recepción histórica desconocida (carga por lotes): último BI DEL PERIODO (su último mes es el mes
   *     consultado), ordenado por corte; se rotula retrospectivo si su corte es posterior al del cierre.
   *  3. Si no, se exige selección explícita (comparación retrospectiva).
   */
  function defaultBiForAdjustment(imports, anio, mes, tImp) {
    var cands = imports.filter(function (i) {
      return i.fuente === 'POWERBI' && i.anio === anio && i.estado === 'APROBADA' && i.commitOk === true && (i.mesesCubiertos || []).indexOf(mes) >= 0;
    });
    var antes = cands.filter(function (i) { return tImp && i.fechaRecepcion && tImp.fechaRecepcion && i.fechaRecepcion <= tImp.fechaRecepcion; }).sort(cmpAuto_);
    if (antes.length) return { importId: antes[0].id, retrospectivo: false, motivo: 'Último BI recibido antes del cierre oficial' };
    var recepcionDesconocida = !tImp || !tImp.fechaRecepcion || cands.some(function (i) { return !i.fechaRecepcion; });
    var delPeriodo = cands.filter(function (i) { return i.mesUltimo === mes; }).sort(cmpAuto_);
    if (recepcionDesconocida && delPeriodo.length) {
      var b = delPeriodo[0], retro = !!(b.fechaCorte && tImp && tImp.fechaCorte && b.fechaCorte > tImp.fechaCorte);
      return { importId: b.id, retrospectivo: retro, porCorte: true, alternativas: delPeriodo.length - 1,
        motivo: 'Último BI del periodo (corte ' + (b.fechaCorte ? Periods.fmtFecha(b.fechaCorte) : 'no certificado') + ', ' + delPeriodo.length + ' fotografía(s) del mes). Recepción histórica desconocida: se elige por fecha de corte.' };
    }
    var despues = cands.sort(cmpAuto_);
    if (despues.length) return { importId: null, sugeridoId: despues[despues.length - 1].id, retrospectivo: true, motivo: 'No existe BI del mes recibido antes del cierre; seleccione explícitamente un BI posterior (comparación retrospectiva).' };
    return { importId: null, retrospectivo: false, motivo: 'No hay BI aprobado que cubra el mes.' };
  }

  return {
    MODOS: MODOS, ETIQ_MODO: ETIQ_MODO, resolveSource: resolveSource, resolveYear: resolveYear,
    diffVigentes: diffVigentes, defaultBiForAdjustment: defaultBiForAdjustment, indexImports: indexImports, eligible: eligible_, stateAt: stateAt, endOfDay: endOfDay_
  };
})();
