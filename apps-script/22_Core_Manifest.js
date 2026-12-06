/**
 * Core_Manifest — normalización de filtros, manifiesto reproducible y
 * serialización canónica (para hash, caché y reproducción de reportes).
 */
var Manifest = (function () {
  'use strict';
  var MODOS = ['CIERRE_OFICIAL', 'AVANCE_BI', 'CONSOLIDADO', 'REPORTE_UNICO'];

  /** JSON con claves ordenadas (determinista). */
  function canonical(o) {
    if (o === null || typeof o !== 'object') return JSON.stringify(o);
    if (Array.isArray(o)) return '[' + o.map(canonical).join(',') + ']';
    return '{' + Object.keys(o).sort().filter(function (k) { return o[k] !== undefined; }).map(function (k) { return JSON.stringify(k) + ':' + canonical(o[k]); }).join(',') + '}';
  }

  /** Hash no criptográfico (FNV-1a 32 bits ×2) para claves de caché. */
  function quickHash(s) {
    var h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= c; h2 = Math.imul(h2, 0x5bd1e995) >>> 0; h2 ^= h2 >>> 15;
    }
    return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + (h2 >>> 0).toString(16)).slice(-8);
  }

  function int_(v, def) { var n = parseInt(v, 10); return isFinite(n) ? n : def; }

  /**
   * Valida y completa filtros recibidos del cliente (nunca se confía en ellos).
   * @return {{ok:boolean, errores:string[], f:Object}}
   */
  function normalizeFilters(raw, cat, hoyIso) {
    raw = raw || {};
    var err = [];
    var anioActual = int_(String(hoyIso || '').slice(0, 4), new Date().getFullYear());
    var f = {};
    f.modoA = MODOS.indexOf(raw.modoA) >= 0 ? raw.modoA : 'CONSOLIDADO';
    f.modoB = MODOS.indexOf(raw.modoB) >= 0 ? raw.modoB : 'CIERRE_OFICIAL';
    f.importIdA = f.modoA === 'REPORTE_UNICO' ? String(raw.importIdA || '') : '';
    f.importIdB = f.modoB === 'REPORTE_UNICO' ? String(raw.importIdB || '') : '';
    if (f.modoA === 'REPORTE_UNICO' && !f.importIdA) err.push('Seleccione el reporte del lado A.');
    if (f.modoB === 'REPORTE_UNICO' && !f.importIdB) err.push('Seleccione el reporte del lado B.');
    f.anio = int_(raw.anio, anioActual);
    f.anioBase = int_(raw.anioBase, f.anio - 1);
    if (f.anio < 2000 || f.anio > 2100) err.push('Año fuera de rango.');
    if (f.anioBase < 2000 || f.anioBase > 2100) err.push('Año base fuera de rango.');
    if (f.anioBase >= f.anio) err.push('El año base debe ser anterior al año analizado.');
    f.mes = int_(raw.mes, null);
    if (f.mes !== null && (f.mes < 1 || f.mes > 12)) err.push('Mes inválido.');
    f.meses = (Array.isArray(raw.meses) ? raw.meses : []).map(function (m) { return int_(m, 0); })
      .filter(function (m, i, a) { return m >= 1 && m <= 12 && a.indexOf(m) === i; }).sort(function (a, b) { return a - b; });
    if (f.meses.length && f.mes === null) f.mes = f.meses[f.meses.length - 1];
    var valid = cat.unidadIds;
    var us = (Array.isArray(raw.unidades) ? raw.unidades : []).filter(function (u, i, a) { return valid.indexOf(u) >= 0 && a.indexOf(u) === i; });
    f.unidades = us.length ? valid.filter(function (u) { return us.indexOf(u) >= 0; }) : valid.slice();
    f.consulta = raw.consulta === 'A_FECHA' ? 'A_FECHA' : 'VIGENTE';
    f.asOf = f.consulta === 'A_FECHA' ? String(raw.asOf || '') : '';
    if (f.consulta === 'A_FECHA' && !Periods.isIsoDate(f.asOf)) err.push('Indique una fecha válida para "como se conocía a una fecha".');
    f.incluirAjuste = !!raw.incluirAjuste;
    f.ajusteBiId = String(raw.ajusteBiId || '');
    f.ajusteTId = String(raw.ajusteTId || '');
    f.politicaReferencias = raw.politicaReferencias === 'SOLO_VALIDADAS' ? 'SOLO_VALIDADAS' : 'PERMITIR_ETIQUETADAS';
    return { ok: err.length === 0, errores: err, f: f };
  }

  function describeFilters(f, cat) {
    var parts = [];
    parts.push('Año ' + f.anio + ' vs base ' + f.anioBase + (f.anioBase !== f.anio - 1 ? ' (base alternativa)' : ''));
    parts.push('Lado A: ' + Selection.ETIQ_MODO[f.modoA] + (f.importIdA ? ' [' + f.importIdA + ']' : ''));
    parts.push('Lado B: ' + Selection.ETIQ_MODO[f.modoB] + (f.importIdB ? ' [' + f.importIdB + ']' : ''));
    if (f.mes) parts.push('Mes de corte: ' + Periods.nombreMes(f.mes));
    if (f.meses.length) parts.push('Meses: ' + Periods.describeMonths(f.meses));
    parts.push('Unidades: ' + (f.unidades.length === cat.unidadIds.length ? 'todas (6)' : f.unidades.map(function (u) { return cat.unidad(u).nombre; }).join(', ')));
    parts.push(f.consulta === 'A_FECHA' ? 'Datos como se conocían al ' + Periods.fmtFecha(f.asOf) : 'Datos vigentes');
    return parts;
  }

  /**
   * Manifiesto de una vista/reporte. Todo lo necesario para reproducirlo.
   */
  function build(p) {
    var versiones = {};
    [p.A, p.B, p.META].forEach(function (res) { if (res) res.versiones.forEach(function (v) { versiones[v] = true; }); });
    if (p.ajuste && p.ajuste.bi) versiones[p.ajuste.bi.importId] = true;
    if (p.ajuste && p.ajuste.tesoreria) versiones[p.ajuste.tesoreria.importId] = true;
    var vers = Object.keys(versiones).sort().map(function (id) {
      var i = p.impIdx[id] || {};
      return { importId: id, fuente: i.fuente, anio: i.anio, archivo: i.nombreArchivo, hash: i.hash, recepcion: i.fechaRecepcion, corte: i.fechaCorte || null, corteCertificado: !!i.corteCertificado, revision: i.revision, aprobadoEn: i.aprobadoEn };
    });
    var U = p.filtros && p.filtros.unidades && p.filtros.unidades.length ? p.filtros.unidades : null;
    function srcMap(res) {
      if (!res) return null;
      var o = {};
      Object.keys(res.meses).forEach(function (m) {
        var mm = res.meses[m];
        if (!mm.fuente) return;
        var ids = {};
        Object.keys(mm.unidades).forEach(function (u) { if (!U || U.indexOf(u) >= 0) ids[mm.unidades[u].importId] = true; });
        o[m] = { fuente: mm.fuente, etiqueta: mm.etiqueta, importaciones: Object.keys(ids).sort() };
      });
      return o;
    }
    var m = {
      tipo: p.tipo, id: p.id || null, generadoEn: p.ahora, usuario: p.usuario || null,
      app: APP_INFO.version, motor: APP_INFO.motorCalculo, plantilla: p.plantilla || null, esquema: APP_INFO.esquemaDatos,
      filtros: p.filtros, revisionDatos: p.revisionDatos || null,
      versiones: vers,
      seleccionFuente: { A: srcMap(p.A), B: srcMap(p.B), META: srcMap(p.META) },
      cobertura: p.calc ? { A: p.calc.cobertura, B: p.calc.coberturaBase } : null,
      referenciasUsadas: p.referenciasUsadas || [],
      ensamblado: p.A && p.A.modo === 'REPORTE_UNICO' ? 'REPORTE_UNICO' : 'VERSIONES_POR_MES'
    };
    return m;
  }

  return { canonical: canonical, quickHash: quickHash, normalizeFilters: normalizeFilters, describeFilters: describeFilters, build: build, MODOS: MODOS };
})();
