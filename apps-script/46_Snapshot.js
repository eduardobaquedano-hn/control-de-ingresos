/**
 * Snapshot — instantánea INMUTABLE de una consulta generada en servidor (v0.1.1).
 * Cada dashboard/conciliación generado recibe un ID opaco (SNP-<32 hex>). La
 * exportación usa exclusivamente ese snapshot: mismas versiones, bases, periodos
 * y resultados que se mostraron, aunque después se apruebe otra versión.
 * El cliente solo envía el ID; nunca cifras ni manifiestos.
 * Almacenamiento: caché (6 h) al generarse; Drive (Manifiestos/<año>/snapshots)
 * al solicitar una exportación (el trabajo lo conserva durante reintentos).
 */
var Snapshot = (function () {
  'use strict';
  var TTL = 21600;

  /** Construye el contenido regenerable de una consulta (sin propietario ni ID). */
  function compute(f, opts) {
    opts = opts || {};
    var d = buildDashboardData_(f, { coberturaTributos: !!opts.cobertura, usuario: opts.usuario || '', tipo: opts.tipo || 'DASHBOARD', plantilla: opts.plantilla || null });
    return { dash: d.dash, manifiesto: d.manifiesto, datos: datosSeleccionados_(d, f), filtros: f, revisionDatos: Config.dataRevision(), motor: APP_INFO.motorCalculo, seleccion: APP_INFO.motorSeleccion };
  }

  /** Crea un snapshot con ID opaco a partir de un contenido calculado y lo guarda en caché. */
  function create(content, tipo, email) {
    var id = 'SNP-' + Utilities.getUuid().replace(/-/g, '') ;
    var snap = { id: id, tipo: tipo, propietario: email, creadoEn: Util.nowIso(), filtros: content.filtros, dash: content.dash, manifiesto: content.manifiesto,
      datos: content.datos, revisionDatos: content.revisionDatos, motor: content.motor, seleccion: content.seleccion };
    snap.huella = Util.sha256Hex(Manifest.canonical({ filtros: snap.filtros, versiones: snap.manifiesto.versiones, seleccionFuente: snap.manifiesto.seleccionFuente, datos: snap.datos }));
    if (!Util.cachePut('snap:' + id, snap, TTL)) throw appError_('SNAPSHOT', 'No se pudo conservar la vista generada; reintente.', { transitorio: true });
    return snap;
  }

  function load(id, ctx) {
    if (typeof id !== 'string' || !/^SNP-[0-9a-f]{32}$/.test(id)) throw appError_('SNAPSHOT_INVALIDO', 'Identificador de vista inválido.');
    var s = Util.cacheGet('snap:' + id);
    if (!s) throw appError_('SNAPSHOT_NO_DISPONIBLE', 'La vista generada ya no está disponible (expiró o se reinició la caché). Vuelva a generar el dashboard y exporte de nuevo; no se exportará otra consulta en su lugar.');
    if (s.propietario !== ctx.email && !ctx.permisos.ADMINISTRAR) throw appError_('DENEGADO', 'La vista pertenece a otro usuario.');
    return s;
  }

  /** Persiste el snapshot en Drive (idempotente por nombre). */
  function persist(snap) {
    var folder = DriveStore.path('Manifiestos', [String(snap.filtros.anio), 'snapshots']);
    var name = snap.id + '.json';
    var ex = DriveStore.findFileByName(folder, name);
    if (ex) return ex.getId();
    var f = folder.createFile(Utilities.newBlob(JSON.stringify(snap), 'application/json', name));
    f.setDescription('MSPS snapshot ' + snap.id + ' · huella ' + snap.huella.slice(0, 16));
    return f.getId();
  }

  return { compute: compute, create: create, load: load, persist: persist };
})();

/**
 * Filas de datos que respaldan la vista, SOLO de las unidades filtradas y con su propósito:
 *  PERIODO_SELECCIONADO / BASE_PERIODO       → lo que el usuario seleccionó (mes o meses)
 *  RESPALDO_ACUMULADO / BASE_RESPALDO_ACUMULADO → meses 1..M usados solo para el acumulado
 *  RESPALDO_META_ANUAL                         → enero–diciembre del año anterior usado para la meta
 */
function datosSeleccionados_(d, f) {
  var U = f.unidades && f.unidades.length ? f.unidades : d.catalogo.unidadIds;
  var M = f.mes, rows = [];
  var sel = f.meses && f.meses.length ? f.meses.slice() : (M ? [M] : []);
  var acum = M ? Periods.range(1, M) : [];
  var months = acum.concat(sel.filter(function (m) { return acum.indexOf(m) < 0; })).sort(function (a, b) { return a - b; });
  function push(prop, lado, res, m) {
    var mm = res && res.meses[m];
    if (!mm) return;
    U.forEach(function (u) {
      var c = mm.unidades[u];
      if (!c) return;
      rows.push([prop, lado, res.anio, m, u, c.centavos / 100, c.fuente, c.importId, mm.etiqueta, c.modoSeleccion]);
    });
  }
  months.forEach(function (m) { push(sel.indexOf(m) >= 0 ? 'PERIODO_SELECCIONADO' : 'RESPALDO_ACUMULADO', 'A', d.A, m); });
  months.forEach(function (m) { push(sel.indexOf(m) >= 0 ? 'BASE_PERIODO' : 'BASE_RESPALDO_ACUMULADO', 'B', d.B, m); });
  if (d.calc && d.calc.metaAnual && d.calc.metaAnual.filas.some(function (r) { return r.base.origen === 'OBSERVACIONES'; })) {
    Periods.range(1, 12).forEach(function (m) { push('RESPALDO_META_ANUAL', 'META', d.META, m); });
  }
  // Bases tomadas de REFERENCIAS (no de datos importados): se listan con su origen para que la
  // exportación muestre de dónde sale cada base usada, sin presentarlas como datos de fuente.
  var refRows = function (tabla, prop, lado, anio, mes) {
    if (!tabla) return;
    tabla.filas.forEach(function (r) {
      if (r.base.origen !== 'REFERENCIA' || U.indexOf(r.unidadId) < 0) return;
      rows.push([prop, lado, anio, mes, r.unidadId, r.base.centavos / 100, 'REFERENCIA', r.base.referenciaId || '', r.base.etiqueta, 'REFERENCIA']);
    });
  };
  if (d.calc) {
    refRows(d.calc.mensual, 'BASE_PERIODO', 'B', f.anioBase, sel.length === 1 ? sel[0] : sel.join(','));
    refRows(d.calc.acumulado, 'BASE_RESPALDO_ACUMULADO', 'B', f.anioBase, M ? '1-' + M : '');
    refRows(d.calc.metaAnual, 'RESPALDO_META_ANUAL', 'META', f.anio - 1, '1-12');
  }
  return rows;
}
