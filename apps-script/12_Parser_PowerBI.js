/**
 * Parser_PowerBI — avance provisional exportado de Power BI.
 * Estructura "Export" (detectada): fila 1 "CierreDetalleMes" + meses 1..12 +
 * "Total"; fila 2 "Unidad" | "Codigo_tributo" | "Suma de Recaudado"…; filas
 * con la unidad en col. A (las filas de detalle la heredan), "Total" en col. B =
 * total declarado de la unidad, "Total" en col. A = total general; pie
 * "Filtros aplicados: CierreDetalleAno es 2026".
 * "Hoja1" (un mes por unidad) se usa para validar; solo se importa como
 * fuente alternativa cuando es la única hoja disponible.
 * Cada importación BI es una FOTOGRAFÍA: nunca se suma a otras recepciones.
 */
var ParserPowerBI = (function () {
  'use strict';
  var PC = ParserCommon;

  function findHeader_(hoja) {
    var lim = Math.min(hoja.valores.length, 15);
    for (var r = 0; r < lim; r++) {
      var row = hoja.valores[r] || [];
      for (var c = 0; c < row.length; c++) {
        if (PC.textKey(row[c]) === 'CIERREDETALLEMES') {
          var meses = {}, totalCol = -1, n = 0;
          for (var j = c + 1; j < row.length; j++) {
            var v = row[j];
            var num = typeof v === 'number' ? v : (/^\s*\d{1,2}\s*$/.test(String(v)) ? parseInt(v, 10) : null);
            if (num !== null && num >= 1 && num <= 12 && Math.floor(num) === num) {
              if (meses[num] !== undefined) return { error: 'Mes duplicado: ' + num };
              meses[num] = j; n++;
            } else if (PC.textKey(v) === 'TOTAL') totalCol = j;
          }
          return { fila: r, col: c, meses: meses, n: n, totalCol: totalCol };
        }
      }
    }
    return null;
  }

  function findYear_(hoja) {
    for (var r = 0; r < hoja.valores.length; r++) {
      var row = hoja.valores[r] || [];
      for (var c = 0; c < row.length; c++) {
        var s = String(row[c] || '');
        var m = /CierreDetalleA(?:ñ|n|Ã±)o\s+es\s+(\d{4})/i.exec(s);
        if (m) return { anio: parseInt(m[1], 10), celda: PC.a1(r, c), texto: s.replace(/\s+/g, ' ').trim() };
      }
    }
    return null;
  }

  function detect(libro) {
    for (var i = 0; i < libro.hojas.length; i++) {
      var h = findHeader_(libro.hojas[i]);
      if (h && !h.error) {
        var hasUnidad = (libro.hojas[i].valores[h.fila + 1] || []).some(function (v) { return PC.textKey(v) === 'UNIDAD'; });
        return { fuente: 'POWERBI', hoja: libro.hojas[i].nombre, confianza: hasUnidad ? 'ALTA' : 'MEDIA' };
      }
    }
    return null;
  }

  function isExport_(hoja, H) {
    var row2 = hoja.valores[H.fila + 1] || [];
    return row2.some(function (v) { return PC.textKey(v) === 'CODIGO TRIBUTO'; }) && H.n >= 1;
  }

  function parse(libro, opts) {
    opts = opts || {};
    var cat = opts.catalogo || Catalog.build();
    var V = PC.validator();
    var res = {
      fuente: 'POWERBI', parser: APP_INFO.parserPowerBI, nombreArchivo: libro.nombreArchivo || '',
      anio: null, mesesEncabezado: [], mesesCubiertos: [], mesesNoCubiertos: [], corte: null,
      observaciones: [], agregados: [], validaciones: V.list, pendientesMapeo: [], secciones: [], notas: [],
      estadisticas: {}, hojaPrincipal: null, hojasAuxiliares: [], modo: null
    };

    var exp = null, Hexp = null, alt = [];
    libro.hojas.forEach(function (h) {
      var H = findHeader_(h);
      if (!H || H.error) { if (H && H.error) V.error('ENCABEZADO', H.error, { hoja: h.nombre }); return; }
      if (!exp && isExport_(h, H)) { exp = h; Hexp = H; } else alt.push({ hoja: h, H: H });
    });

    if (!exp && !alt.length) {
      V.error('ESTRUCTURA', 'No se encontró la estructura de exportación de Power BI ("CierreDetalleMes").', null);
      return finish_(res, V);
    }

    // ---- Año
    var y = null;
    for (var i = 0; i < libro.hojas.length && !y; i++) y = findYear_(libro.hojas[i]);
    var anio = y ? y.anio : null;
    if (opts.anio && anio && opts.anio !== anio) V.error('ANIO_CONFLICTO', 'El año indicado (' + opts.anio + ') no coincide con el filtro del reporte (' + anio + ').', y);
    if (!anio) anio = opts.anio || null;
    if (y) V.info('ANIO_DETECTADO', 'Año detectado en el pie del reporte: "' + y.texto + '".', { celda: y.celda });
    else if (anio) V.warn('ANIO_MANUAL', 'El reporte no indica el año; se usa el año confirmado por el usuario: ' + anio + '.', null);
    else V.error('ANIO_DESCONOCIDO', 'El reporte no indica el año (pie "CierreDetalleAno es AAAA"); indíquelo en la previsualización.', null);
    res.anio = anio;

    if (exp) {
      res.modo = 'EXPORT';
      res.hojaPrincipal = exp.nombre;
      parseExport_(exp, Hexp, res, V, cat, anio, opts);
      alt.forEach(function (a) { validateAlt_(a.hoja, a.H, res, V, cat); });
    } else {
      // Importador alternativo: solo Hoja1 (un mes, por unidad)
      res.modo = 'SOLO_UNIDADES';
      var a = alt[0];
      res.hojaPrincipal = a.hoja.nombre;
      V.warn('IMPORTADOR_ALTERNATIVO', 'No existe la hoja "Export"; se importa "' + a.hoja.nombre + '" a nivel de unidad (sin detalle por tributo).', { hoja: a.hoja.nombre });
      parseAlt_(a.hoja, a.H, res, V, cat, anio);
    }

    var unidadesPresentes = {};
    res.observaciones.forEach(function (o) { if (o.unidadId) unidadesPresentes[o.unidadId] = true; });
    cat.unidadIds.forEach(function (u) {
      if (!unidadesPresentes[u]) V.warn('UNIDAD_AUSENTE', 'La unidad ' + cat.unidad(u).nombre + ' no aparece en el reporte BI (estado PARCIAL).', null);
    });
    res.agregados = PC.aggregate(res.observaciones, cat.unidadIds);

    var cubiertos = res.mesesCubiertos, ult = cubiertos.length ? cubiertos[cubiertos.length - 1] : null;
    var sug = Periods.suggestDateFromName(libro.nombreArchivo || '');
    res.corte = ult && anio ? {
      tipo: 'AVANCE_BI', anio: anio, mes: ult, etiqueta: 'Avance BI de ' + Periods.nombreMes(ult) + ' ' + anio,
      fechaCorte: null, fechaCorteSugerida: sug && sug.fecha.slice(0, 7) === (anio + '-' + Periods.pad2(ult)) ? sug.fecha : null,
      sugerenciaOrigen: sug ? 'Nombre de archivo "' + sug.texto + '" (sugerencia, no certificación)' : null, certificada: false
    } : null;
    V.warn('CORTE_BI_INCIERTO', 'La fecha exacta de corte del avance BI no está en el archivo' + (res.corte && res.corte.fechaCorteSugerida ? '; el nombre sugiere ' + Periods.fmtFecha(res.corte.fechaCorteSugerida) : '') + '. Confírmela antes de aprobar o márquela como "corte no certificado".', null);
    return finish_(res, V);
  }

  function parseExport_(h, H, res, V, cat, anio, opts) {
    var monthNums = Object.keys(H.meses).map(Number).sort(function (a, b) { return a - b; });
    res.mesesEncabezado = monthNums;
    var labelCol = H.col, codeCol = H.col + 1;
    var curUnit = null, curUnitText = null, unitDecl = {}, unitDet = {}, unitNDet = {}, grand = null;
    var stats = { filasDetalle: 0, celdasDetalle: 0, blancos: 0, ceros: 0, negativos: 0, residuos: 0, erroresFormula: 0, filasHeredanUnidad: 0 };
    var detRows = [];
    var seenUnits = {};

    for (var r = H.fila + 2; r < h.valores.length; r++) {
      var a = PC.cell(h, r, labelCol), b = PC.cell(h, r, codeCol);
      var ka = PC.textKey(a), kb = PC.textKey(b);
      if (/^FILTROS APLICADOS/.test(ka)) { res.notas.push({ texto: TextNorm.clean(a), fila: r + 1 }); break; }
      if (ka === 'TOTAL' && !kb) { grand = r; continue; }
      if (!PC.isBlank(a)) {
        var rs = cat.resolve('POWERBI', 'UNIDAD', a);
        curUnitText = String(a);
        curUnit = rs;
        if (!rs) {
          res.pendientesMapeo.push({ tipo: 'UNIDAD', fuente: 'POWERBI', texto: String(a), hoja: h.nombre, celda: PC.a1(r, labelCol) });
          V.error('UNIDAD_DESCONOCIDA', 'Unidad BI no reconocida: "' + TextNorm.clean(a) + '". Debe mapearse antes de aprobar.', { hoja: h.nombre, celda: PC.a1(r, labelCol) });
        } else {
          if (seenUnits[rs.unidadId]) V.error('UNIDAD_DUPLICADA', 'La unidad ' + rs.unidadId + ' aparece dos veces ("' + seenUnits[rs.unidadId] + '" y "' + TextNorm.clean(a) + '").', { hoja: h.nombre, fila: r + 1 });
          seenUnits[rs.unidadId] = TextNorm.clean(a);
        }
      } else if (!PC.isBlank(b)) {
        stats.filasHeredanUnidad++;
      }
      if (PC.isBlank(b)) continue;
      if (!curUnitText) { V.error('DETALLE_SIN_UNIDAD', 'Fila sin unidad previa.', { hoja: h.nombre, fila: r + 1 }); continue; }
      if (kb === 'TOTAL') {
        if (curUnit) unitDecl[curUnit.unidadId] = { fila: r, etiqueta: curUnitText };
        continue;
      }
      detRows.push({ fila: r, unit: curUnit, unitText: curUnitText, raw: String(b) });
    }

    // Cobertura: mes cubierto si alguna celda de detalle no está en blanco
    var cubiertos = monthNums.filter(function (m) {
      return detRows.some(function (d) { return !PC.isBlank(PC.cell(h, d.fila, H.meses[m])); });
    });
    if (opts.mesesCubiertos && opts.mesesCubiertos.length) {
      V.info('COBERTURA_CONFIRMADA', 'Cobertura confirmada manualmente: ' + Periods.describeMonths(opts.mesesCubiertos) + '.', null);
      cubiertos = opts.mesesCubiertos.filter(function (m) { return H.meses[m] !== undefined; }).sort(function (x, y) { return x - y; });
    }
    res.mesesCubiertos = cubiertos;
    res.mesesNoCubiertos = Periods.range(1, 12).filter(function (m) { return cubiertos.indexOf(m) < 0; });
    if (!cubiertos.length) V.error('SIN_COBERTURA', 'El reporte BI no contiene meses con datos.', null);
    else if (!Periods.isJanToM(cubiertos)) V.warn('COBERTURA_DISCONTINUA', 'Meses BI no continuos desde enero: ' + Periods.describeMonths(cubiertos) + '.', null);

    var allMonth = {};
    detRows.forEach(function (d) {
      stats.filasDetalle++;
      var sc = TextNorm.splitCodeLabel(d.raw);
      if (!sc.code) V.warn('SIN_CODIGO', 'Tributo sin código numérico: "' + sc.label + '".', { hoja: h.nombre, celda: PC.a1(d.fila, codeCol) });
      var rowSum = 0;
      monthNums.forEach(function (m) {
        var c = H.meses[m], pc = Money.parseCell(PC.cell(h, d.fila, c)), ev = { hoja: h.nombre, celda: PC.a1(d.fila, c) };
        if (pc.cls === 'ERROR_FORMULA') { stats.erroresFormula++; V.error('ERROR_FORMULA', 'Celda con error (' + pc.original + ').', ev); return; }
        if (pc.cls === 'INVALIDO') { V.error('NUMERO_INVALIDO', 'Valor no numérico: "' + pc.original + '".', ev); return; }
        if (cubiertos.indexOf(m) < 0) return;
        stats.celdasDetalle++;
        if (pc.cls === 'BLANCO') { stats.blancos++; return; }
        if (pc.cls === 'CERO') stats.ceros++;
        if (pc.cls === 'NEGATIVO') stats.negativos++;
        if (pc.cls === 'RESIDUO') stats.residuos++;
        rowSum += pc.cents;
        var uid = d.unit ? d.unit.unidadId : null;
        res.observaciones.push({
          tipo: 'DETALLE', anio: anio, mes: m, unidadId: uid, componenteId: d.unit ? d.unit.componenteId : null,
          codigo: sc.code || '', etiquetaOriginal: d.raw, etiquetaNormalizada: sc.label,
          valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls,
          hoja: h.nombre, fila: d.fila + 1, columna: PC.colLetter(c), celda: ev.celda, contexto: TextNorm.clean(d.unitText)
        });
        if (uid) {
          var k = uid + '|' + m;
          unitDet[k] = Money.add(unitDet[k] || 0, pc.cents);
          unitNDet[uid] = (unitNDet[uid] || 0);
        }
        allMonth[m] = Money.add(allMonth[m] || 0, pc.cents);
      });
      if (d.unit) unitNDet[d.unit.unidadId] = (unitNDet[d.unit.unidadId] || 0) + 1;
      if (H.totalCol >= 0) {
        var tv = Money.parseCell(PC.cell(h, d.fila, H.totalCol));
        if (tv.cls !== 'BLANCO' && tv.cls !== 'ERROR_FORMULA' && tv.cls !== 'INVALIDO' && Math.abs(tv.cents - rowSum) > monthNums.length) {
          V.warn('TOTAL_FILA', 'Total de la fila (' + Money.format(tv.cents) + ') ≠ suma de meses (' + Money.format(rowSum) + ').', { hoja: h.nombre, celda: PC.a1(d.fila, H.totalCol) });
        }
      }
    });

    // Totales declarados por unidad
    Object.keys(unitDecl).forEach(function (uid) {
      var u = unitDecl[uid];
      monthNums.forEach(function (m) {
        if (cubiertos.indexOf(m) < 0) return;
        var c = H.meses[m], pc = Money.parseCell(PC.cell(h, u.fila, c)), ev = { hoja: h.nombre, celda: PC.a1(u.fila, c) };
        if (pc.cls === 'BLANCO' || pc.cls === 'ERROR_FORMULA' || pc.cls === 'INVALIDO') return;
        res.observaciones.push({
          tipo: 'SUBTOTAL_DECLARADO', anio: anio, mes: m, unidadId: uid, componenteId: uid + '.BI', codigo: '',
          etiquetaOriginal: u.etiqueta + ' — Total', etiquetaNormalizada: TextNorm.clean(u.etiqueta) + ' Total',
          valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls, hoja: h.nombre, fila: u.fila + 1,
          columna: PC.colLetter(c), celda: ev.celda, contexto: TextNorm.clean(u.etiqueta)
        });
        PC.compareTotals(V, TextNorm.clean(u.etiqueta) + ' ' + Periods.nombreMes(m), unitDet[uid + '|' + m] || 0, pc.cents, unitNDet[uid] || 1, ev);
      });
      res.secciones.push({ titulo: TextNorm.clean(u.etiqueta), componenteId: uid + '.BI', unidadId: uid, filas: unitNDet[uid] || 0, fila: u.fila + 1, notas: [] });
    });

    if (grand !== null) {
      monthNums.forEach(function (m) {
        if (cubiertos.indexOf(m) < 0) return;
        var c = H.meses[m], pc = Money.parseCell(PC.cell(h, grand, c)), ev = { hoja: h.nombre, celda: PC.a1(grand, c) };
        if (pc.cls === 'BLANCO' || pc.cls === 'ERROR_FORMULA') return;
        res.observaciones.push({
          tipo: 'TOTAL_DECLARADO', anio: anio, mes: m, unidadId: null, componenteId: null, codigo: '', etiquetaOriginal: 'Total',
          etiquetaNormalizada: 'TOTAL GENERAL', valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls,
          hoja: h.nombre, fila: grand + 1, columna: PC.colLetter(c), celda: ev.celda, contexto: 'TOTAL'
        });
        PC.compareTotals(V, 'Total general BI ' + Periods.nombreMes(m), allMonth[m] || 0, pc.cents, stats.filasDetalle, ev);
      });
    } else V.warn('SIN_TOTAL_GENERAL', 'No se encontró la fila "Total" general del BI.', null);

    stats.unidades = Object.keys(seenUnits).length;
    res.estadisticas = stats;
    if (stats.filasHeredanUnidad) V.info('UNIDAD_HEREDADA', stats.filasHeredanUnidad + ' fila(s) de detalle heredan la unidad de la fila anterior (estructura normal de BI).', null);
    if (stats.residuos) V.info('RESIDUOS', stats.residuos + ' celda(s) con residuo de precisión binaria normalizadas a 0.00 (original conservado).', null);
    if (stats.negativos) V.info('NEGATIVOS', stats.negativos + ' celda(s) con importe negativo real conservadas.', null);
  }

  function readAlt_(h, H, cat) {
    var month = Object.keys(H.meses).map(Number)[0];
    var out = [], total = null;
    for (var r = H.fila + 1; r < h.valores.length; r++) {
      var a = PC.cell(h, r, H.col), b = PC.cell(h, r, H.col + 1);
      var ka = PC.textKey(a);
      if (/^FILTROS APLICADOS/.test(ka)) break;
      if (ka === 'UNIDAD' || PC.isBlank(a)) continue;
      var pc = Money.parseCell(PC.cell(h, r, H.meses[month]));
      if (ka === 'TOTAL') { total = { r: r, pc: pc }; continue; }
      out.push({ r: r, texto: String(a), rs: cat.resolve('POWERBI', 'UNIDAD', a), pc: pc });
    }
    return { mes: month, filas: out, total: total };
  }

  function validateAlt_(h, H, res, V, cat) {
    var alt = readAlt_(h, H, cat);
    if (!alt.mes) return;
    var calc = {};
    res.observaciones.forEach(function (o) {
      if (o.tipo === 'DETALLE' && o.mes === alt.mes && o.unidadId) calc[o.unidadId] = Money.add(calc[o.unidadId] || 0, o.centavos);
    });
    var checks = 0, mism = 0;
    alt.filas.forEach(function (f) {
      if (!f.rs) return;
      checks++;
      var e = calc[f.rs.unidadId] || 0;
      if (e !== f.pc.cents) { mism++; V.warn('AUX_DIFERENCIA', 'Hoja "' + h.nombre + '" (' + Periods.nombreMes(alt.mes) + '): ' + TextNorm.clean(f.texto) + ' = ' + Money.format(f.pc.cents) + ' vs Export ' + Money.format(e) + '.', { hoja: h.nombre, fila: f.r + 1 }); }
    });
    res.hojasAuxiliares.push({ hoja: h.nombre, uso: 'Validación del mes ' + alt.mes + ' por unidad (no se suma)', comprobaciones: checks, diferencias: mism });
    V.info('AUX_VALIDADA', 'Hoja "' + h.nombre + '" (mes ' + alt.mes + ') usada solo para validar: ' + checks + ' comprobaciones, ' + mism + ' diferencia(s).', { hoja: h.nombre });
  }

  function parseAlt_(h, H, res, V, cat, anio) {
    var alt = readAlt_(h, H, cat);
    res.mesesEncabezado = [alt.mes];
    res.mesesCubiertos = [alt.mes];
    res.mesesNoCubiertos = Periods.range(1, 12).filter(function (m) { return m !== alt.mes; });
    var sum = 0;
    alt.filas.forEach(function (f) {
      if (!f.rs) {
        res.pendientesMapeo.push({ tipo: 'UNIDAD', fuente: 'POWERBI', texto: f.texto, hoja: h.nombre, celda: PC.a1(f.r, H.col) });
        V.error('UNIDAD_DESCONOCIDA', 'Unidad BI no reconocida: "' + TextNorm.clean(f.texto) + '".', { hoja: h.nombre, fila: f.r + 1 });
        return;
      }
      if (f.pc.cls === 'ERROR_FORMULA' || f.pc.cls === 'INVALIDO') { V.error('NUMERO_INVALIDO', 'Valor inválido para ' + f.texto, { hoja: h.nombre, fila: f.r + 1 }); return; }
      if (f.pc.cls === 'BLANCO') return;
      sum += f.pc.cents;
      res.observaciones.push({
        tipo: 'UNIDAD_DECLARADA', anio: anio, mes: alt.mes, unidadId: f.rs.unidadId, componenteId: f.rs.componenteId, codigo: '',
        etiquetaOriginal: f.texto, etiquetaNormalizada: TextNorm.clean(f.texto), valorOriginal: f.pc.original,
        centavos: f.pc.cents, clase: f.pc.cls, hoja: h.nombre, fila: f.r + 1, columna: PC.colLetter(H.col + 1),
        celda: PC.a1(f.r, H.col + 1), contexto: 'Hoja de unidades (importador alternativo)'
      });
    });
    if (alt.total && alt.total.pc.cls !== 'BLANCO') PC.compareTotals(V, 'Total ' + h.nombre, sum, alt.total.pc.cents, alt.filas.length, { hoja: h.nombre, fila: alt.total.r + 1 });
    res.estadisticas = { filasUnidad: alt.filas.length };
  }

  function finish_(res, V) {
    res.bloqueante = V.hasBlocking();
    res.resumenValidacion = {
      errores: V.list.filter(function (v) { return v.nivel === 'ERROR'; }).length,
      advertencias: V.list.filter(function (v) { return v.nivel === 'ADVERTENCIA'; }).length,
      info: V.list.filter(function (v) { return v.nivel === 'INFO'; }).length
    };
    return res;
  }

  return { detect: detect, parse: parse };
})();
