/**
 * Parser_Tesoreria — Cierre oficial mensual de Tesorería.
 * Estructura esperada (detectada, no posicional):
 *   - Hoja de detalle (p. ej. "Ingresos"): fila de encabezado con "Codigo" y
 *     meses "Enero 2026"… "Diciembre 2026" + "TOTAL".
 *   - Secciones: fila cuyo campo Código dice "Codigo" → título de sección.
 *   - Detalle: filas con código numérico. Subtotal: "Total …" sin código.
 *   - Total general: fila sin etiqueta con importes, posterior a las secciones.
 *   - "Resumen" (acumulados) y "Hoja1" (repite último mes): SOLO validación.
 * Meses sin ningún dato de detalle = NO CUBIERTOS (no son ingreso cero).
 */
var ParserTesoreria = (function () {
  'use strict';
  var PC = ParserCommon;

  function findHeader_(hoja) {
    var lim = Math.min(hoja.valores.length, 40);
    for (var r = 0; r < lim; r++) {
      var row = hoja.valores[r] || [];
      var months = {}, n = 0, years = {}, codeCol = -1, totalCol = -1;
      for (var c = 0; c < row.length; c++) {
        var k = PC.textKey(row[c]);
        if (k === 'CODIGO') codeCol = c;
        var mh = Periods.parseMonthHeader(row[c]);
        if (mh) {
          if (months[mh.month] !== undefined) return { error: 'Mes duplicado en encabezado: ' + Periods.nombreMes(mh.month), fila: r };
          months[mh.month] = c; n++;
          if (mh.year) years[mh.year] = (years[mh.year] || 0) + 1;
        } else if (k === 'TOTAL' && n > 0) totalCol = c;
      }
      if (n >= 6 && codeCol >= 0) return { fila: r, meses: months, years: years, codeCol: codeCol, labelCol: Math.max(0, codeCol - 1), totalCol: totalCol };
    }
    return null;
  }

  function detect(libro) {
    for (var i = 0; i < libro.hojas.length; i++) {
      var h = findHeader_(libro.hojas[i]);
      if (h && !h.error) return { fuente: 'TESORERIA', hoja: libro.hojas[i].nombre, confianza: TextNorm.key(libro.hojas[i].nombre) === 'INGRESOS' ? 'ALTA' : 'MEDIA' };
    }
    return null;
  }

  function isCode_(v) {
    if (typeof v === 'number') return isFinite(v) && Math.floor(v) === v && v > 0;
    return /^\s*\d{1,8}\s*$/.test(String(v));
  }

  function hasNumbers_(hoja, r, cols) {
    for (var i = 0; i < cols.length; i++) {
      var v = PC.cell(hoja, r, cols[i]);
      if (typeof v === 'number') return true;
    }
    return false;
  }

  /**
   * @param {Object} libro libro normalizado
   * @param {Object} opts {catalogo (Catalog.build), anio?, mesesCubiertos?: number[]}
   */
  function parse(libro, opts) {
    opts = opts || {};
    var cat = opts.catalogo || Catalog.build();
    var V = PC.validator();
    var res = {
      fuente: 'TESORERIA', parser: APP_INFO.parserTesoreria, nombreArchivo: libro.nombreArchivo || '',
      anio: null, mesesEncabezado: [], mesesCubiertos: [], mesesNoCubiertos: [],
      corte: null, observaciones: [], agregados: [], validaciones: V.list, pendientesMapeo: [],
      secciones: [], notas: [], estadisticas: {}, hojaPrincipal: null, hojasAuxiliares: []
    };

    var hoja = PC.sheetByName(libro, 'Ingresos');
    var H = hoja ? findHeader_(hoja) : null;
    if (!H || H.error) {
      hoja = null; H = null;
      for (var i = 0; i < libro.hojas.length && !H; i++) {
        var hh = findHeader_(libro.hojas[i]);
        if (hh && !hh.error) { hoja = libro.hojas[i]; H = hh; }
      }
    }
    if (!H) {
      V.error('ESTRUCTURA', 'No se encontró una hoja con encabezado "Codigo" y columnas mensuales (Enero…Diciembre).', null);
      return finish_(res, V);
    }
    res.hojaPrincipal = hoja.nombre;

    // ---- Año
    var yrs = Object.keys(H.years).map(Number);
    if (yrs.length > 1) V.error('ANIO_MULTIPLE', 'El encabezado contiene más de un año: ' + yrs.join(', '), { hoja: hoja.nombre, fila: H.fila + 1 });
    var anio = yrs.length === 1 ? yrs[0] : null;
    if (opts.anio && anio && opts.anio !== anio) V.error('ANIO_CONFLICTO', 'El año indicado (' + opts.anio + ') no coincide con el encabezado (' + anio + ').', { hoja: hoja.nombre, fila: H.fila + 1 });
    if (!anio) anio = opts.anio || null;
    if (!anio) V.error('ANIO_DESCONOCIDO', 'No se pudo determinar el año del reporte; indíquelo en la previsualización.', { hoja: hoja.nombre, fila: H.fila + 1 });
    res.anio = anio;

    var monthNums = Object.keys(H.meses).map(Number).sort(function (a, b) { return a - b; });
    res.mesesEncabezado = monthNums;
    var monthCols = monthNums.map(function (m) { return H.meses[m]; });

    // ---- Recorrido de filas
    var secs = [], cur = null, grand = null, nRows = hoja.valores.length;
    for (var r = H.fila; r < nRows; r++) {
      var lab = PC.cell(hoja, r, H.labelCol), cod = PC.cell(hoja, r, H.codeCol);
      var kLab = PC.textKey(lab), kCod = PC.textKey(cod);
      if (kCod === 'CODIGO') {
        var resol = cat.resolve('TESORERIA', 'SECCION', lab);
        cur = { titulo: TextNorm.clean(lab), tituloOriginal: String(lab), fila: r, comp: resol, detalles: [], subtotal: null, notas: [], cerrada: false };
        if (!resol) {
          res.pendientesMapeo.push({ tipo: 'SECCION', fuente: 'TESORERIA', texto: String(lab), hoja: hoja.nombre, celda: PC.a1(r, H.labelCol) });
          V.error('SECCION_DESCONOCIDA', 'Sección no reconocida: "' + TextNorm.clean(lab) + '". Debe mapearse a una unidad antes de aprobar.', { hoja: hoja.nombre, celda: PC.a1(r, H.labelCol) });
        }
        secs.push(cur);
        continue;
      }
      if (PC.isBlank(lab) && PC.isBlank(cod)) {
        if (secs.length && hasNumbers_(hoja, r, monthCols)) {
          if (grand) V.warn('TOTAL_GENERAL_DUPLICADO', 'Se encontró más de una fila de total general; se usa la primera.', { hoja: hoja.nombre, fila: r + 1 });
          else grand = { fila: r, etiqueta: '' };
          if (cur) cur.cerrada = true;
        }
        continue;
      }
      if (kLab.indexOf('TOTAL') === 0 && PC.isBlank(cod)) {
        if (cur && !cur.cerrada && kLab !== 'TOTAL' && kLab !== 'TOTAL GENERAL') {
          cur.subtotal = { fila: r, etiqueta: String(lab) };
          cur.cerrada = true;
          var rs = cat.resolve('TESORERIA', 'SUBTOTAL', lab);
          if (cur.comp && (!rs || rs.componenteId !== cur.comp.componenteId)) {
            V.warn('SUBTOTAL_ETIQUETA', 'La etiqueta del subtotal "' + TextNorm.clean(lab) + '" no coincide con un alias de la sección "' + cur.titulo + '". Se asocia por contexto de sección.', { hoja: hoja.nombre, celda: PC.a1(r, H.labelCol) });
          }
        } else if (secs.length) {
          if (!grand) grand = { fila: r, etiqueta: String(lab) };
          if (cur) cur.cerrada = true;
        }
        continue;
      }
      if (!PC.isBlank(cod) && isCode_(cod) && !PC.isBlank(lab)) {
        if (!cur) { V.error('DETALLE_SIN_SECCION', 'Fila de detalle antes de cualquier sección.', { hoja: hoja.nombre, fila: r + 1 }); continue; }
        if (cur.cerrada) V.error('DETALLE_FUERA_SECCION', 'Fila de detalle después del subtotal de "' + cur.titulo + '".', { hoja: hoja.nombre, fila: r + 1 });
        cur.detalles.push({ fila: r, codigo: String(cod).trim(), etiqueta: String(lab) });
        continue;
      }
      if (!PC.isBlank(lab) && PC.isBlank(cod) && !hasNumbers_(hoja, r, monthCols)) {
        if (cur && !cur.cerrada) cur.notas.push({ texto: TextNorm.clean(lab), fila: r + 1 });
        else res.notas.push({ texto: TextNorm.clean(lab), fila: r + 1 });
        continue;
      }
      if (hasNumbers_(hoja, r, monthCols)) {
        V.warn('FILA_NO_CLASIFICADA', 'Fila con importes no reconocida como detalle/subtotal: "' + TextNorm.clean(lab) + '". No se suma.', { hoja: hoja.nombre, fila: r + 1 });
      }
    }

    // ---- Duplicados de componente
    var seenComp = {};
    secs.forEach(function (s) {
      if (!s.comp) return;
      if (seenComp[s.comp.componenteId]) V.error('COMPONENTE_DUPLICADO', 'El componente ' + s.comp.componenteId + ' aparece en dos secciones ("' + seenComp[s.comp.componenteId] + '" y "' + s.titulo + '").', { hoja: hoja.nombre, fila: s.fila + 1 });
      seenComp[s.comp.componenteId] = s.titulo;
      var codes = {};
      s.detalles.forEach(function (d) {
        if (codes[d.codigo]) V.warn('CODIGO_DUPLICADO', 'Código ' + d.codigo + ' repetido en la sección "' + s.titulo + '" (filas ' + (codes[d.codigo] + 1) + ' y ' + (d.fila + 1) + '). Ambas filas se suman.', { hoja: hoja.nombre, fila: d.fila + 1 });
        codes[d.codigo] = d.fila;
      });
      if (!s.subtotal) V.warn('SIN_SUBTOTAL', 'La sección "' + s.titulo + '" no tiene fila de subtotal declarada; se usará solo la suma de detalle.', { hoja: hoja.nombre, fila: s.fila + 1 });
    });

    // ---- Cobertura: mes cubierto si alguna celda de detalle no está en blanco
    var cubiertos = [], sospechosos = [];
    monthNums.forEach(function (m) {
      var c = H.meses[m], nonBlank = 0, nonZero = 0;
      secs.forEach(function (s) {
        s.detalles.forEach(function (d) {
          var v = PC.cell(hoja, d.fila, c);
          if (!PC.isBlank(v)) { nonBlank++; if (!(typeof v === 'number' && v === 0)) nonZero++; }
        });
      });
      if (nonBlank > 0 && nonZero === 0) sospechosos.push(m);
      else if (nonBlank > 0) cubiertos.push(m);
    });
    if (sospechosos.length) {
      V.warn('MES_SOLO_CEROS', 'Meses con detalle exclusivamente en cero: ' + sospechosos.map(Periods.nombreMes).join(', ') + '. Se tratan como NO cubiertos salvo confirmación expresa.', null);
    }
    if (opts.mesesCubiertos && opts.mesesCubiertos.length) {
      var ov = opts.mesesCubiertos.slice().sort(function (a, b) { return a - b; });
      V.info('COBERTURA_CONFIRMADA', 'Cobertura confirmada manualmente: ' + Periods.describeMonths(ov) + ' (detectada: ' + Periods.describeMonths(cubiertos) + ').', null);
      cubiertos = ov.filter(function (m) { return H.meses[m] !== undefined; });
    }
    res.mesesCubiertos = cubiertos;
    res.mesesNoCubiertos = monthNums.filter(function (m) { return cubiertos.indexOf(m) < 0; });
    if (!cubiertos.length) V.error('SIN_COBERTURA', 'El reporte no contiene ningún mes con datos de detalle.', null);
    else if (!Periods.isJanToM(cubiertos)) V.warn('COBERTURA_DISCONTINUA', 'Los meses cubiertos no son continuos desde enero: ' + Periods.describeMonths(cubiertos) + '.', null);
    if (res.mesesNoCubiertos.length) V.info('MESES_NO_CUBIERTOS', 'Meses fuera del cierre (no se registran como ingreso cero): ' + Periods.describeMonths(res.mesesNoCubiertos) + '.', null);
    var ultimo = cubiertos.length ? cubiertos[cubiertos.length - 1] : null;
    res.corte = ultimo && anio ? { tipo: 'CIERRE_MENSUAL', anio: anio, mes: ultimo, etiqueta: 'Cierre de ' + Periods.nombreMes(ultimo) + ' ' + anio, fechaCorte: null, fechaCorteSugerida: Periods.lastDayIso(anio, ultimo), certificada: false } : null;

    // ---- Observaciones de detalle y validación de subtotales
    var stats = { filasDetalle: 0, celdasDetalle: 0, blancos: 0, ceros: 0, negativos: 0, residuos: 0, erroresFormula: 0 };
    var compMonth = {}; // compId|mes → centavos calculados
    var allCompMonth = {}; // mes → total calculado
    secs.forEach(function (s) {
      var compId = s.comp ? s.comp.componenteId : null, unidadId = s.comp ? s.comp.unidadId : null;
      s.detalles.forEach(function (d) {
        stats.filasDetalle++;
        var rowSum = 0;
        monthNums.forEach(function (m) {
          var c = H.meses[m], raw = PC.cell(hoja, d.fila, c), pc = Money.parseCell(raw);
          var covered = cubiertos.indexOf(m) >= 0;
          var ev = { hoja: hoja.nombre, celda: PC.a1(d.fila, c) };
          if (pc.cls === 'ERROR_FORMULA') { stats.erroresFormula++; V.error('ERROR_FORMULA', 'Celda con error de fórmula (' + pc.original + ').', ev); return; }
          if (pc.cls === 'INVALIDO') { V.error('NUMERO_INVALIDO', 'Valor no numérico en detalle: "' + pc.original + '".', ev); return; }
          if (!covered) {
            if (pc.cls !== 'BLANCO' && pc.cents !== 0) V.warn('VALOR_MES_NO_CUBIERTO', 'Valor en mes no cubierto ignorado (' + Periods.nombreMes(m) + '): ' + Money.format(pc.cents), ev);
            return;
          }
          stats.celdasDetalle++;
          if (pc.cls === 'BLANCO') { stats.blancos++; return; }
          if (pc.cls === 'CERO') stats.ceros++;
          if (pc.cls === 'NEGATIVO') stats.negativos++;
          if (pc.cls === 'RESIDUO') stats.residuos++;
          rowSum += pc.cents;
          var sc = TextNorm.splitCodeLabel(d.etiqueta);
          res.observaciones.push({
            tipo: 'DETALLE', anio: anio, mes: m, unidadId: unidadId, componenteId: compId,
            codigo: d.codigo, etiquetaOriginal: d.etiqueta, etiquetaNormalizada: sc.label,
            valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls,
            hoja: hoja.nombre, fila: d.fila + 1, columna: PC.colLetter(c), celda: ev.celda,
            contexto: s.titulo
          });
          if (compId) {
            var k = compId + '|' + m;
            compMonth[k] = Money.add(compMonth[k] || 0, pc.cents);
          }
          allCompMonth[m] = Money.add(allCompMonth[m] || 0, pc.cents);
        });
        // Columna TOTAL anual de la fila
        if (H.totalCol >= 0) {
          var tv = Money.parseCell(PC.cell(hoja, d.fila, H.totalCol));
          if (tv.cls !== 'BLANCO' && tv.cls !== 'ERROR_FORMULA' && tv.cls !== 'INVALIDO' && tv.cents !== rowSum) {
            V.warn('TOTAL_FILA', 'Total anual de la fila (' + Money.format(tv.cents) + ') ≠ suma de meses cubiertos (' + Money.format(rowSum) + ').', { hoja: hoja.nombre, celda: PC.a1(d.fila, H.totalCol) });
          }
        }
      });

      // Subtotal declarado
      if (s.subtotal) {
        monthNums.forEach(function (m) {
          var c = H.meses[m], raw = PC.cell(hoja, s.subtotal.fila, c), pc = Money.parseCell(raw);
          var ev = { hoja: hoja.nombre, celda: PC.a1(s.subtotal.fila, c) };
          if (pc.cls === 'ERROR_FORMULA') { V.error('ERROR_FORMULA', 'Subtotal con error de fórmula (' + pc.original + ').', ev); return; }
          var covered = cubiertos.indexOf(m) >= 0;
          if (!covered) {
            if (pc.cents !== 0) V.error('SUBTOTAL_MES_NO_CUBIERTO', 'Subtotal distinto de cero en mes sin detalle (' + Periods.nombreMes(m) + ').', ev, { anulable: true });
            return;
          }
          if (pc.cls === 'BLANCO') return;
          if (PC.formula(hoja, s.subtotal.fila, c) === '' && hoja.formulas) V.warn('TOTAL_VALOR_FIJO', 'El subtotal es un valor fijo, no una fórmula.', ev);
          res.observaciones.push({
            tipo: 'SUBTOTAL_DECLARADO', anio: anio, mes: m, unidadId: s.comp ? s.comp.unidadId : null, componenteId: s.comp ? s.comp.componenteId : null,
            codigo: '', etiquetaOriginal: s.subtotal.etiqueta, etiquetaNormalizada: TextNorm.clean(s.subtotal.etiqueta),
            valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls, hoja: hoja.nombre, fila: s.subtotal.fila + 1,
            columna: PC.colLetter(c), celda: ev.celda, contexto: s.titulo
          });
          if (s.comp) {
            var calc = compMonth[s.comp.componenteId + '|' + m] || 0;
            PC.compareTotals(V, s.titulo + ' ' + Periods.nombreMes(m), calc, pc.cents, s.detalles.length, ev);
          }
        });
      }
      res.secciones.push({ titulo: s.titulo, componenteId: compId, unidadId: unidadId, filas: s.detalles.length, fila: s.fila + 1, notas: s.notas });
    });

    // ---- Total general declarado
    if (grand) {
      monthNums.forEach(function (m) {
        if (cubiertos.indexOf(m) < 0) return;
        var c = H.meses[m], pc = Money.parseCell(PC.cell(hoja, grand.fila, c));
        var ev = { hoja: hoja.nombre, celda: PC.a1(grand.fila, c) };
        if (pc.cls === 'ERROR_FORMULA') { V.error('ERROR_FORMULA', 'Total general con error de fórmula.', ev); return; }
        if (pc.cls === 'BLANCO') return;
        if (hoja.formulas && PC.formula(hoja, grand.fila, c) === '') V.warn('TOTAL_VALOR_FIJO', 'El total general de ' + Periods.nombreMes(m) + ' es un valor fijo (' + Money.format(pc.cents) + '), no una fórmula; se compara contra la suma de detalle.', ev);
        res.observaciones.push({
          tipo: 'TOTAL_DECLARADO', anio: anio, mes: m, unidadId: null, componenteId: null, codigo: '',
          etiquetaOriginal: grand.etiqueta || '(total general)', etiquetaNormalizada: 'TOTAL GENERAL',
          valorOriginal: pc.original, centavos: pc.cents, clase: pc.cls, hoja: hoja.nombre, fila: grand.fila + 1,
          columna: PC.colLetter(c), celda: ev.celda, contexto: 'TOTAL'
        });
        PC.compareTotals(V, 'Total general ' + Periods.nombreMes(m), allCompMonth[m] || 0, pc.cents, stats.filasDetalle, ev);
      });
      if (H.totalCol >= 0) {
        var gt = Money.parseCell(PC.cell(hoja, grand.fila, H.totalCol));
        var calcAll = Money.sum(cubiertos.map(function (m) { return allCompMonth[m] || 0; }));
        if (gt.cls !== 'BLANCO' && gt.cls !== 'ERROR_FORMULA') {
          PC.compareTotals(V, 'Total anual declarado', calcAll, gt.cents, stats.filasDetalle, { hoja: hoja.nombre, celda: PC.a1(grand.fila, H.totalCol) });
        }
      }
    } else {
      V.warn('SIN_TOTAL_GENERAL', 'No se encontró fila de total general; no se puede validar el total declarado.', null);
    }

    // ---- Cobertura de unidades y componentes
    var compPresent = {};
    secs.forEach(function (s) { if (s.comp) compPresent[s.comp.componenteId] = true; });
    cat.unidadIds.forEach(function (u) {
      var comps = cat.componentesDe(u, 'TESORERIA');
      var missing = comps.filter(function (c) { return !compPresent[c.id]; });
      if (missing.length === comps.length) V.warn('UNIDAD_AUSENTE', 'La unidad ' + cat.unidad(u).nombre + ' no aparece en el reporte (estado PARCIAL).', null);
      else if (missing.length) V.error('UNIDAD_INCOMPLETA', 'La unidad ' + cat.unidad(u).nombre + ' está incompleta: falta(n) ' + missing.map(function (c) { return c.nombre; }).join(', ') + '.', null, { anulable: true });
    });
    stats.secciones = secs.length;
    res.estadisticas = stats;
    if (stats.residuos) V.info('RESIDUOS', stats.residuos + ' celda(s) con residuo de precisión binaria (|v|<0.005) normalizadas a 0.00; el valor original se conserva.', null);
    if (stats.negativos) V.info('NEGATIVOS', stats.negativos + ' celda(s) con importe negativo real conservadas.', null);

    res.agregados = PC.aggregate(res.observaciones, cat.unidadIds);
    validateAux_(libro, hoja, res, V, cat);
    return finish_(res, V);
  }

  /** Hojas auxiliares: Resumen (acumulados por componente) y Hoja1 (último mes). Solo validación. */
  function validateAux_(libro, principal, res, V, cat) {
    var compCum = {}, compLast = {}, last = res.mesesCubiertos[res.mesesCubiertos.length - 1];
    res.observaciones.forEach(function (o) {
      if (o.tipo !== 'DETALLE' || !o.componenteId) return;
      compCum[o.componenteId] = Money.add(compCum[o.componenteId] || 0, o.centavos);
      if (o.mes === last) compLast[o.componenteId] = Money.add(compLast[o.componenteId] || 0, o.centavos);
    });
    var totalCum = Money.sum(Object.keys(compCum).map(function (k) { return compCum[k]; }));
    var totalLast = Money.sum(Object.keys(compLast).map(function (k) { return compLast[k]; }));

    libro.hojas.forEach(function (h) {
      if (h === principal) return;
      var kname = TextNorm.key(h.nombre);
      var checks = 0, mism = 0, isResumen = kname === 'RESUMEN';
      var tipoAlias = isResumen ? 'RESUMEN' : 'SUBTOTAL';
      var ref = isResumen ? compCum : compLast, refTotal = isResumen ? totalCum : totalLast;
      for (var r = 0; r < h.valores.length; r++) {
        var row = h.valores[r] || [];
        var label = null, num = null, numCol = -1;
        for (var c = 0; c < row.length; c++) {
          if (label === null && typeof row[c] === 'string' && row[c].trim() && !/^\d+$/.test(row[c].trim())) label = row[c];
          if (typeof row[c] === 'number' && c > 0) { num = row[c]; numCol = c; }
        }
        if (num === null) continue;
        var pc = Money.parseCell(num);
        var ev = { hoja: h.nombre, celda: PC.a1(r, numCol) };
        if (label && PC.textKey(label) !== 'TOTAL') {
          var rs = cat.resolve('TESORERIA', tipoAlias, label) || cat.resolve('TESORERIA', 'SUBTOTAL', label) || cat.resolve('TESORERIA', 'SECCION', label);
          if (!rs) continue;
          checks++;
          var exp = ref[rs.componenteId] || 0;
          if (exp !== pc.cents) { mism++; V.warn('AUX_DIFERENCIA', 'Hoja auxiliar "' + h.nombre + '": ' + TextNorm.clean(label) + ' = ' + Money.format(pc.cents) + ' vs calculado ' + Money.format(exp) + '.', ev); }
        } else if (pc.cents !== 0) {
          checks++;
          if (pc.cents !== refTotal) { mism++; V.warn('AUX_DIFERENCIA', 'Hoja auxiliar "' + h.nombre + '": total ' + Money.format(pc.cents) + ' vs calculado ' + Money.format(refTotal) + '.', ev); }
        }
      }
      if (checks) {
        res.hojasAuxiliares.push({ hoja: h.nombre, uso: isResumen ? 'Validación de acumulados (no se suma)' : 'Validación del último mes cubierto (no se suma)', comprobaciones: checks, diferencias: mism });
        V.info('AUX_VALIDADA', 'Hoja "' + h.nombre + '" usada solo para validación: ' + checks + ' comprobaciones, ' + mism + ' diferencia(s). No se suma al detalle.', { hoja: h.nombre });
      }
    });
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
