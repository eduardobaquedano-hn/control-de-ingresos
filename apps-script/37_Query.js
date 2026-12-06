/**
 * Query — carga compacta de datos persistidos para consultas (sin abrir
 * archivos históricos): IMPORTACIONES + AGREGADOS_<año> + VERSIONES_VIGENTES +
 * REFERENCIAS + catálogo. Todo cacheado por revisión de datos; si la caché
 * expira se reconstruye desde Sheets.
 */
var Query = (function () {
  'use strict';
  var _m = {};

  function rev_() { return Config.dataRevision(); }

  function imports() {
    if (_m.imp) return _m.imp;
    var key = 'imp:' + rev_(), c = Util.cacheGet(key);
    if (!c) {
      var hist = eventsBy_('IMPORTACION');
      c = Repo.table('IMPORTACIONES').all().map(function (r) {
        return { id: r.id, hash: r.hash, fuente: r.fuente, anio: r.anio, nombreArchivo: r.nombreArchivo, fechaRecepcion: r.fechaRecepcion, fechaEmision: r.fechaEmision,
          fechaCorte: r.fechaCorte, corteCertificado: r.corteCertificado, mesesCubiertos: r.mesesCubiertos, mesUltimo: r.mesUltimo, revision: r.revision,
          estado: r.estado, commitOk: r.commitOk, aprobadoEn: r.aprobadoEn, aprobadoPor: r.aprobadoPor, creadoEn: r.creadoEn, creadoPor: r.creadoPor,
          errores: r.errores, advertencias: r.advertencias, parser: r.parser, modo: r.modo, archivoOriginalId: r.archivoOriginalId, filasObs: r.filasObs, origen: r.origen || '', loteId: r.loteId || '',
          historial: (hist[r.id] || []) };
      });
      Util.cachePut(key, c, 21600);
    }
    _m.imp = c;
    return c;
  }

  function aggs(anios) {
    var out = [];
    anios.forEach(function (y) {
      if (!y) return;
      var key = 'agg:' + y + ':' + rev_(), c = Util.cacheGet(key);
      if (!c) {
        var t = Repo.agregados(y, false);
        c = t ? t.all().map(function (r) { return { importId: r.importId, fuente: r.fuente, anio: r.anio, mes: r.mes, unidadId: r.unidadId, centavos: r.centavos, metodo: r.metodo }; }) : [];
        Util.cachePut(key, c, 21600);
      }
      out = out.concat(c);
    });
    return out;
  }

  function selecciones() {
    var key = 'sel:' + rev_(), c = Util.cacheGet(key);
    if (!c) { c = Repo.table('VERSIONES_VIGENTES').all().map(function (r) { delete r._row; return r; }); Util.cachePut(key, c, 21600); }
    return c;
  }
  function eventsBy_(entidad) {
    var out = {};
    Repo.table('EVENTOS_ESTADO').where(function (e) { return e.entidad === entidad; }).forEach(function (e) { (out[e.entidadId] = out[e.entidadId] || []).push({ estado: e.estado, ts: e.ts }); });
    return out;
  }
  function referencias() {
    var key = 'ref:' + rev_(), c = Util.cacheGet(key);
    if (!c) {
      var hist = eventsBy_('REFERENCIA');
      c = Repo.table('REFERENCIAS').all().map(function (r) { delete r._row; r.historial = hist[r.id] || []; return r; });
      Util.cachePut(key, c, 21600);
    }
    return c;
  }
  /** Referencias como se conocían al D: creadas ≤ D y con el estado que tenían en D. */
  function referenciasAt(asOf) {
    if (!asOf) return referencias();
    var ref = Selection.endOfDay(asOf);
    return referencias().filter(function (r) { return r.creadoEn && r.creadoEn <= ref; }).map(function (r) {
      var x = JSON.parse(JSON.stringify(r));
      var st = r.historial && r.historial.length ? Selection.stateAt(r.historial, ref) : null;
      if (st) x.estado = st; else if (r.validadoEn && r.validadoEn > ref) x.estado = 'REFERENCIA_PDF';
      return x;
    });
  }

  /** Catálogo vivo desde hojas (editable por Administrador). */
  function catalog() {
    if (_m.cat) return _m.cat;
    var key = 'cat:' + rev_(), raw = Util.cacheGet(key);
    if (!raw) {
      raw = {
        unidades: Repo.table('UNIDADES').where(function (u) { return u.activo; }).map(function (u) { return { id: u.id, nombre: u.nombre, orden: u.orden }; }),
        componentes: Repo.table('COMPONENTES').where(function (c) { return c.activo; }).map(function (c) { return { id: c.id, unidad: c.unidad, nombre: c.nombre, fuente: c.fuente }; }),
        alias: Repo.table('ALIAS').where(function (a) { return a.activo; }).map(function (a) { return { fuente: a.fuente, tipo: a.tipo, texto: a.texto, componente: a.componente }; }),
        equivalencias: Repo.table('EQUIVALENCIAS').where(function (e) { return e.activo; }).map(function (e) { return { codigoTesoreria: e.codigoTesoreria, codigoPowerBI: e.codigoPowerBI, unidadId: e.unidadId }; })
      };
      Util.cachePut(key, raw, 21600);
    }
    _m.cat = Catalog.build(raw);
    return _m.cat;
  }

  function context(anios, asOf) {
    var imps = imports();
    return { imports: imps, impIdx: Selection.indexImports(imps), aggs: aggs(anios), selecciones: selecciones(), asOf: asOf || null };
  }

  /** Observaciones de detalle de importaciones concretas (para conciliación por tributo). */
  function observacionesDe(anio, importIds) {
    var t = Repo.observaciones(anio, false);
    if (!t) return [];
    var set = {}; importIds.forEach(function (i) { set[i] = true; });
    return t.all().filter(function (o) { return set[o.importId]; });
  }

  /** Último corte disponible (para Inicio). */
  function latestCut() {
    var best = null;
    imports().forEach(function (i) {
      if (i.estado !== 'APROBADA' || !i.commitOk || !i.mesUltimo) return;
      var k = i.anio * 100 + i.mesUltimo;
      if (!best || k > best.k || (k === best.k && i.fuente === 'TESORERIA')) best = { k: k, anio: i.anio, mes: i.mesUltimo, fuente: i.fuente, importId: i.id, fechaCorte: i.fechaCorte, recepcion: i.fechaRecepcion };
    });
    return best;
  }

  function reset() { _m = {}; }

  return { imports: imports, aggs: aggs, selecciones: selecciones, referencias: referencias, referenciasAt: referenciasAt, catalog: catalog, context: context, observacionesDe: observacionesDe, latestCut: latestCut, reset: reset };
})();

/**
 * Servicio de dashboard (usado por la API, los reportes y los procesos automáticos).
 * @param {Object} f filtros YA normalizados
 * @param {Object} opts {coberturaTributos:boolean, usuario:string}
 */
function buildDashboardData_(f, opts) {
  opts = opts || {};
  var cat = Query.catalog();
  var years = [f.anio, f.anioBase, f.anio - 1];
  var ctx = Query.context(years, f.consulta === 'A_FECHA' ? f.asOf : null);
  var A = Selection.resolveYear(ctx, { modo: f.modoA, anio: f.anio, importId: f.importIdA });
  var B = Selection.resolveYear(ctx, { modo: f.modoB, anio: f.anioBase, importId: f.importIdB });
  var META = Selection.resolveYear(ctx, { modo: 'CIERRE_OFICIAL', anio: f.anio - 1 });
  if (!f.mes) {
    for (var m = 12; m >= 1; m--) if (A.meses[m] && A.meses[m].fuente) { f.mes = m; break; }
  }
  var calc = Calc.compute({ catalogo: cat, unidades: f.unidades, anio: f.anio, anioBase: f.anioBase, mes: f.mes, meses: f.meses, A: A, B: B, META: META, referencias: Query.referenciasAt(f.consulta === 'A_FECHA' ? f.asOf : null), politicaReferencias: f.politicaReferencias || Config.get('POLITICA_REFERENCIAS') });

  // Ajuste BI vs Tesorería (si hay ambas fuentes para el mes)
  var ajuste = null, ajusteInfo = null;
  if (f.mes && (f.incluirAjuste || f.ajusteBiId || f.ajusteTId)) {
    var Tres = Selection.resolveSource(ctx, 'TESORERIA', f.anio);
    var tId = f.ajusteTId || (Tres[f.mes] ? Tres[f.mes][Object.keys(Tres[f.mes])[0]].importId : null);
    var tImp = tId ? ctx.impIdx[tId] : null;
    var biId = f.ajusteBiId, retro = false;
    if (!biId && tImp) {
      var d = Selection.defaultBiForAdjustment(ctx.imports, f.anio, f.mes, tImp);
      biId = d.importId; retro = d.retrospectivo;
      ajusteInfo = d;
    } else if (biId && tImp) {
      retro = ctx.impIdx[biId] && ctx.impIdx[biId].fechaRecepcion > tImp.fechaRecepcion;
    }
    var biImp = biId ? ctx.impIdx[biId] : null;
    if (tImp && biImp && Selection.eligible(tImp, ctx.asOf) && Selection.eligible(biImp, ctx.asOf)) {
      var obsBI = null, obsT = null;
      if (opts.coberturaTributos) { var obs = Query.observacionesDe(f.anio, [biId, tId]); obsBI = obs.filter(function (o) { return o.importId === biId; }); obsT = obs.filter(function (o) { return o.importId === tId; }); }
      ajuste = Calc.adjustment({ catalogo: cat, unidades: f.unidades, anio: f.anio, mes: f.mes, biAggs: ctx.aggs.filter(function (a) { return a.importId === biId; }), tAggs: ctx.aggs.filter(function (a) { return a.importId === tId; }), biImp: biImp, tImp: tImp, retrospectivo: retro, obsBI: obsBI, obsT: obsT });
    } else if (!ajusteInfo) ajusteInfo = { motivo: !tImp ? 'No hay cierre de Tesorería aprobado para el mes.' : 'Seleccione un reporte BI para el ajuste.' };
    // v0.1.3: fechas y diferencias de cobertura de ambos lados (visibles junto al ajuste)
    if (tImp && biImp) {
      var lado = function (i) { return { importId: i.id, meses: i.mesesCubiertos || [], mesUltimo: i.mesUltimo, corte: i.fechaCorte || '', corteCertificado: !!i.corteCertificado, recepcion: i.fechaRecepcion || '', incorporado: String(i.creadoEn || '').slice(0, 10), origen: i.origen || '' }; };
      var mT = tImp.mesesCubiertos || [], mB = biImp.mesesCubiertos || [];
      ajusteInfo = Object.assign(ajusteInfo || {}, { cobertura: { tesoreria: lado(tImp), bi: lado(biImp),
        soloBI: mB.filter(function (m) { return mT.indexOf(m) < 0; }), soloTesoreria: mT.filter(function (m) { return mB.indexOf(m) < 0; }) } });
    }
  }
  var refsUsadas = [];
  ['mensual', 'acumulado', 'metaAnual'].forEach(function (k) { if (calc[k]) calc[k].filas.forEach(function (r) { if (r.base.referenciaId) refsUsadas.push(r.base.referenciaId); }); });
  var manifiesto = Manifest.build({ tipo: opts.tipo || 'DASHBOARD', filtros: f, A: A, B: B, META: META, calc: calc, ajuste: ajuste, impIdx: ctx.impIdx, ahora: Util.nowIso(), usuario: opts.usuario || '', revisionDatos: Config.dataRevision(), referenciasUsadas: refsUsadas, plantilla: opts.plantilla || null });
  var dash = DashboardModel.build({ calc: calc, ajuste: ajuste, A: A, B: B, filtros: f, catalogo: cat, manifiesto: manifiesto });
  dash.ajusteInfo = ajusteInfo;
  return { dash: dash, manifiesto: manifiesto, A: A, B: B, META: META, calc: calc, ajuste: ajuste, ctx: ctx, catalogo: cat };
}
