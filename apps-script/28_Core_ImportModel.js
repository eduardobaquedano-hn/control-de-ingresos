/**
 * Core_ImportModel — convierte el resultado de un parser + metadatos en los
 * registros persistentes (IMPORTACIONES, OBSERVACIONES, AGREGADOS) y calcula
 * las correcciones respecto a la versión vigente.
 */
var ImportModel = (function () {
  'use strict';

  /**
   * @param {Object} pr resultado del parser
   * @param {Object} meta {id, hash, nombreArchivo, archivoOriginalId, fechaRecepcion, fechaEmision, fechaCorte,
   *                       corteCertificado, usuario, revision, creadoEn}
   */
  function records(pr, meta) {
    var imp = {
      id: meta.id, hash: meta.hash, fuente: pr.fuente, anio: pr.anio, nombreArchivo: meta.nombreArchivo,
      archivoOriginalId: meta.archivoOriginalId || '', fechaRecepcion: meta.fechaRecepcion, fechaEmision: meta.fechaEmision || '',
      fechaCorte: meta.fechaCorte || '', corteCertificado: !!meta.corteCertificado,
      mesesCubiertos: pr.mesesCubiertos.slice(), mesUltimo: pr.mesesCubiertos.length ? pr.mesesCubiertos[pr.mesesCubiertos.length - 1] : null,
      parser: pr.parser, revision: meta.revision || 1, estado: 'PREVISUALIZADA', commitOk: false,
      creadoPor: meta.usuario, creadoEn: meta.creadoEn, aprobadoPor: '', aprobadoEn: '',
      errores: pr.resumenValidacion.errores, advertencias: pr.resumenValidacion.advertencias,
      hojaPrincipal: pr.hojaPrincipal || '', modo: pr.modo || ''
    };
    var obs = pr.observaciones.map(function (o, i) {
      var r = {};
      for (var k in o) r[k] = o[k];
      r.importId = meta.id; r.fuente = pr.fuente; r.obsId = meta.id + '-' + (i + 1);
      return r;
    });
    var aggs = pr.agregados.map(function (a) {
      return { importId: meta.id, fuente: pr.fuente, anio: a.anio, mes: a.mes, unidadId: a.unidadId, centavos: a.centavos, metodo: a.metodo, nDetalle: a.nDetalle, componentes: a.componentes };
    });
    return { importacion: imp, observaciones: obs, agregados: aggs };
  }

  /** Correcciones respecto a la selección vigente de la misma fuente. */
  function changesVsCurrent(newAggs, currentResolved) {
    var ch = [];
    newAggs.forEach(function (a) {
      var cur = currentResolved && currentResolved[a.mes] && currentResolved[a.mes][a.unidadId];
      if (!cur) { ch.push({ mes: a.mes, unidadId: a.unidadId, antes: null, despues: a.centavos, tipo: 'NUEVO', importIdAnterior: null }); return; }
      if (cur.centavos !== a.centavos) ch.push({ mes: a.mes, unidadId: a.unidadId, antes: cur.centavos, despues: a.centavos, diferencia: a.centavos - cur.centavos, tipo: 'REVISION', importIdAnterior: cur.importId });
    });
    return ch;
  }

  /** Idempotencia: misma huella SHA-256 ⇒ misma importación (salvo descartadas). */
  function findDuplicate(imports, hash) {
    for (var i = 0; i < imports.length; i++) {
      if (imports[i].hash === hash && imports[i].estado !== 'DESCARTADA') return imports[i];
    }
    return null;
  }

  /** Siguiente número de revisión para fuente/año (no depende del nombre de archivo). */
  function nextRevision(imports, fuente, anio) {
    var n = 0;
    imports.forEach(function (i) { if (i.fuente === fuente && i.anio === anio && i.estado !== 'DESCARTADA') n = Math.max(n, i.revision || 0); });
    return n + 1;
  }

  return { records: records, changesVsCurrent: changesVsCurrent, findDuplicate: findDuplicate, nextRevision: nextRevision };
})();
