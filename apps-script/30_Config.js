/**
 * Config — configuración centralizada. ÚNICO lugar con nombres de hojas,
 * esquemas, claves de propiedades y valores por defecto. Ningún otro archivo
 * contiene IDs de Drive/Sheets: se guardan en Script Properties al ejecutar
 * setup() y se leen desde aquí.
 *
 * PropertiesService: SOLO configuración pequeña (IDs, versión, secreto, revisión).
 * CacheService: SOLO resultados regenerables. Persistencia: Sheets + Drive.
 */
var Config = (function () {
  'use strict';

  var TZ = 'America/Tegucigalpa';

  var PROP = Object.freeze({
    DB_ID: 'MSPS_DB_ID', ROOT_ID: 'MSPS_ROOT_FOLDER_ID', FOLDERS: 'MSPS_FOLDERS', PARTICIONES: 'MSPS_PARTICIONES',
    DATA_REV: 'MSPS_DATA_REV', SETUP_VERSION: 'MSPS_SETUP_VERSION', TICKET_SECRET: 'MSPS_TICKET_SECRET',
    IDENTITY_MODE: 'MSPS_IDENTITY_MODE', IDENTITY_URL: 'MSPS_IDENTITY_URL', WEBAPP_URL: 'MSPS_WEBAPP_URL',
    OWNER: 'MSPS_OWNER_EMAIL', ROOT_NAME: 'MSPS_ROOT_FOLDER_NAME', LOGO_FILE_ID: 'MSPS_LOGO_FILE_ID', LOGO2_FILE_ID: 'MSPS_LOGO2_FILE_ID',
    MIGRACIONES: 'MSPS_MIGRACIONES', TICKET_SECRET_PREV: 'MSPS_TICKET_SECRET_ANTERIOR', TICKET_SECRET_PREV_HASTA: 'MSPS_TICKET_SECRET_ANTERIOR_HASTA',
    AUDIT_PENDIENTE: 'MSPS_AUDITORIA_PENDIENTE', AUDIT_PERDIDOS: 'MSPS_AUDITORIA_PERDIDOS'
  });

  // Tipos: s=texto, n=número, b=booleano, j=JSON, a=lista CSV de números
  var SCHEMA = {
    CONFIGURACION: [['clave', 's'], ['valor', 's'], ['descripcion', 's'], ['actualizadoPor', 's'], ['actualizadoEn', 's']],
    UNIDADES: [['id', 's'], ['nombre', 's'], ['orden', 'n'], ['activo', 'b']],
    COMPONENTES: [['id', 's'], ['unidad', 's'], ['nombre', 's'], ['fuente', 's'], ['activo', 'b']],
    ALIAS: [['id', 's'], ['fuente', 's'], ['tipo', 's'], ['texto', 's'], ['componente', 's'], ['activo', 'b'], ['creadoPor', 's'], ['creadoEn', 's']],
    EQUIVALENCIAS: [['id', 's'], ['codigoTesoreria', 's'], ['codigoPowerBI', 's'], ['unidadId', 's'], ['nota', 's'], ['activo', 'b'], ['creadoPor', 's'], ['creadoEn', 's']],
    CATALOGO_HISTORIAL: [['ts', 's'], ['usuario', 's'], ['entidad', 's'], ['entidadId', 's'], ['accion', 's'], ['antes', 's'], ['despues', 's'], ['motivo', 's']],
    IMPORTACIONES: [['id', 's'], ['hash', 's'], ['fuente', 's'], ['anio', 'n'], ['nombreArchivo', 's'], ['archivoOriginalId', 's'], ['copiaConvertidaId', 's'],
      ['previewFileId', 's'], ['fechaRecepcion', 's'], ['fechaEmision', 's'], ['fechaCorte', 's'], ['corteCertificado', 'b'], ['mesesCubiertos', 'a'],
      ['mesUltimo', 'n'], ['parser', 's'], ['revision', 'n'], ['estado', 's'], ['commitOk', 'b'], ['creadoPor', 's'], ['creadoEn', 's'],
      ['aprobadoPor', 's'], ['aprobadoEn', 's'], ['errores', 'n'], ['advertencias', 'n'], ['excepciones', 'j'], ['hojaPrincipal', 's'], ['modo', 's'],
      ['notas', 's'], ['filasObs', 'n'], ['filasAgg', 'n'], ['opciones', 'j'], ['actualizadoEn', 's'], ['bytes', 'n'], ['mimeType', 's'],
      // v0.1.3 — procedencia (columnas añadidas al final; migración no destructiva)
      ['origen', 's'], ['loteId', 's'], ['rutaOrigen', 's'], ['driveIdOrigen', 's']],
    VERSIONES_VIGENTES: [['id', 's'], ['anio', 'n'], ['mes', 'n'], ['unidadId', 's'], ['fuente', 's'], ['importId', 's'], ['modo', 's'], ['vigenteDesde', 's'], ['vigenteHasta', 's'], ['usuario', 's'], ['motivo', 's']],
    REFERENCIAS: [['id', 's'], ['anio', 'n'], ['tipo', 's'], ['mes', 'n'], ['unidadId', 's'], ['centavos', 'n'], ['origen', 's'], ['estado', 's'], ['creadoPor', 's'], ['creadoEn', 's'], ['validadoPor', 's'], ['validadoEn', 's'], ['nota', 's']],
    TRABAJOS: [['id', 's'], ['tipo', 's'], ['estado', 's'], ['idempotencia', 's'], ['payload', 'j'], ['progreso', 'n'], ['paso', 's'], ['checkpoint', 'j'],
      ['intentos', 'n'], ['maxIntentos', 'n'], ['proximoIntento', 's'], ['error', 's'], ['responsable', 's'], ['creadoEn', 's'], ['actualizadoEn', 's'], ['resultado', 'j'], ['bloqueoHasta', 's'], ['cancelar', 'b']],
    VISTAS_GUARDADAS: [['id', 's'], ['nombre', 's'], ['propietario', 's'], ['compartida', 'b'], ['aprobada', 'b'], ['filtros', 'j'], ['creadoEn', 's'], ['actualizadoEn', 's']],
    REPORTES_GENERADOS: [['id', 's'], ['tipo', 's'], ['formato', 's'], ['archivoId', 's'], ['nombreArchivo', 's'], ['manifiestoId', 's'], ['manifiestoHash', 's'], ['filtros', 'j'],
      ['autor', 's'], ['creadoEn', 's'], ['plantilla', 's'], ['motor', 's'], ['estado', 's'], ['trabajoId', 's'], ['bytes', 'n'], ['hashArchivo', 's'], ['graficaId', 's'], ['renderGrafica', 's'], ['nota', 's'],
      ['snapshotId', 's'], ['visibilidad', 's'], ['fase', 's']],
    MANIFIESTOS: [['id', 's'], ['hash', 's'], ['tipo', 's'], ['creadoEn', 's'], ['usuario', 's'], ['json', 's']],
    USUARIOS_ROLES: [['email', 's'], ['nombre', 's'], ['rol', 's'], ['activo', 'b'], ['unidades', 's'], ['creadoPor', 's'], ['creadoEn', 's'], ['actualizadoPor', 's'], ['actualizadoEn', 's']],
    SESIONES: [['sesionHash', 's'], ['email', 's'], ['rol', 's'], ['creadaEn', 's'], ['ultimaActividad', 's'], ['expiraEn', 's'], ['cerradaEn', 's'], ['motivoCierre', 's'], ['modoIdentidad', 's']],
    METRICAS: [['ts', 's'], ['operacion', 's'], ['ms', 'n'], ['filas', 'n'], ['llamadas', 'n'], ['usuario', 's'], ['ok', 'b'], ['cache', 's'], ['detalle', 's']],
    PRUEBAS: [['ts', 's'], ['suite', 's'], ['id', 's'], ['nombre', 's'], ['estado', 's'], ['evidencia', 's'], ['ms', 'n']],
    // v0.1.1 — uso único persistente de tickets de identidad (hash del nonce; nunca el ticket)
    NONCES: [['nonceHash', 's'], ['email', 's'], ['consumidoEn', 's'], ['expiraEn', 's']],
    // v0.1.1 — historial de estados para consultas "como se conocía a una fecha"
    EVENTOS_ESTADO: [['ts', 's'], ['entidad', 's'], ['entidadId', 's'], ['estado', 's'], ['usuario', 's'], ['motivo', 's'], ['origen', 's']],
    // v0.1.3 — importación histórica por lotes desde Drive
    LOTES_IMPORTACION: [['id', 's'], ['carpetaRaizId', 's'], ['carpetaRaizNombre', 's'], ['administrador', 's'], ['estado', 's'], ['fase', 's'], ['creadoEn', 's'], ['actualizadoEn', 's'],
      ['inventariadoEn', 's'], ['finalizadoEn', 's'], ['progreso', 'n'], ['contadores', 'j'], ['trabajoId', 's'], ['opciones', 'j'], ['nota', 's']],
    ARCHIVOS_LOTE: [['id', 's'], ['loteId', 's'], ['driveId', 's'], ['parentId', 's'], ['ruta', 's'], ['nombre', 's'], ['mimeType', 's'], ['bytes', 'n'], ['md5', 's'],
      ['modificadoDrive', 's'], ['versionDrive', 's'], ['hash', 's'], ['propuesta', 'j'], ['detectado', 'j'], ['metadatos', 'j'], ['importId', 's'], ['trabajoId', 's'],
      ['estado', 's'], ['motivo', 's'], ['errores', 'j'], ['advertencias', 'j'], ['duplicadoDe', 's'], ['inventariadoEn', 's'], ['actualizadoEn', 's'], ['intentos', 'n']]
  };
  // Tablas particionadas por año (hojas dentro de libros por año)
  var PART = {
    OBSERVACIONES: [['obsId', 's'], ['importId', 's'], ['fuente', 's'], ['tipo', 's'], ['anio', 'n'], ['mes', 'n'], ['unidadId', 's'], ['componenteId', 's'],
      ['codigo', 's'], ['etiquetaOriginal', 's'], ['etiquetaNormalizada', 's'], ['valorOriginal', 's'], ['centavos', 'n'], ['clase', 's'],
      ['hoja', 's'], ['fila', 'n'], ['columna', 's'], ['celda', 's'], ['contexto', 's']],
    AGREGADOS: [['importId', 's'], ['fuente', 's'], ['anio', 'n'], ['mes', 'n'], ['unidadId', 's'], ['centavos', 'n'], ['metodo', 's'], ['nDetalle', 'n'], ['componentes', 'j']],
    AUDITORIA: [['ts', 's'], ['correlationId', 's'], ['email', 's'], ['rol', 's'], ['sesion', 's'], ['accion', 's'], ['entidad', 's'], ['entidadId', 's'], ['resultado', 's'], ['detalle', 's'], ['ms', 'n']]
  };

  var DEFAULTS = {
    MAX_SUBIDA_MB: ['10', 'Tamaño máximo de archivo subido desde el navegador (MB). Archivos mayores: cargar desde Drive.'],
    MAX_DESCARGA_MB: ['20', 'Tamaño máximo de archivo entregado al navegador por la app (MB).'],
    INACTIVIDAD_MIN: ['30', 'Minutos de inactividad antes de expirar la sesión de la aplicación.'],
    SESION_MAX_HORAS: ['12', 'Duración máxima absoluta de una sesión (horas).'],
    POLITICA_REFERENCIAS: ['PERMITIR_ETIQUETADAS', 'PERMITIR_ETIQUETADAS: usar referencias no validadas con rótulo; SOLO_VALIDADAS: solo referencias validadas.'],
    PRESUPUESTO_TRABAJO_MS: ['270000', 'Tiempo máximo por ejecución de trabajo antes de guardar checkpoint (ms). Límite Apps Script: 6 min.'],
    MAX_INTENTOS: ['5', 'Reintentos máximos para errores transitorios.'],
    MARGEN_FASE_MS: ['45000', 'Tiempo mínimo restante (ms) para iniciar una fase costosa de un reporte (manifiesto, gráfica, publicación, exportación, registro). Si no alcanza, el trabajo guarda su progreso y queda PENDIENTE para reanudarse. Una llamada individual a Google no puede interrumpirse: este margen debe cubrir la fase más lenta medida en Google.'],
    CACHE_SEG: ['1800', 'Vigencia de la caché de dashboards (segundos). Se invalida al aprobar cambios (revisión de datos).'],
    LOTE_ESCRITURA: ['2000', 'Filas por bloque setValues al escribir observaciones.'],
    CARPETAS_AUTORIZADAS: ['', 'IDs de carpetas Drive (separadas por coma) desde las que se puede importar además de la carpeta Entrada.'],
    RESPONSABLE_REPORTE: ['', 'Nombre del responsable que aparece en el pie del reporte municipal (vacío = usuario que genera).'],
    RENDER_PDF: ['HTML_BLOB', 'HTML_BLOB: conversión directa HTML→PDF de Apps Script. DOCS: vía Google Docs con página A4 horizontal garantizada (requiere permiso de Documentos).'],
    GRAFICA_PDF: ['CHARTS_PNG', 'Gráfica del PDF: CHARTS_PNG (imagen PNG del servicio Charts, por defecto), SVG (imagen SVG con importes en cada barra; usar si el conversor PDF de Google la muestra correctamente) o HTML (barras HTML/CSS).'],
    LOTE_TAMANO_PAGINA: ['100', 'Importación histórica: elementos por página al explorar carpetas de Drive (files.list, máx. 1000).'],
    LOTE_MAX_ARCHIVOS: ['3000', 'Importación histórica: máximo de archivos por lote. Si se excede, el inventario se detiene con error explícito (no se omiten archivos en silencio).'],
    LOTE_PROFUNDIDAD_MAX: ['8', 'Importación histórica: profundidad máxima de subcarpetas. Las carpetas más profundas se registran como omitidas con su motivo.'],
    LOTE_MAX_MB: ['50', 'Importación histórica: tamaño máximo por archivo (MB).'],
    TICKET_POR_GET: ['NO', 'NO: el ticket de identidad solo se acepta por POST (no queda en la URL ni en el historial). SI: acepta también ?ticket= en la URL (solo si el POST no funciona en su despliegue).'],
    MODO_IDENTIDAD: ['AUTO', 'AUTO: usa Session.getActiveUser y, si está vacío, ticket firmado. WORKSPACE: solo getActiveUser. TICKET: exige ticket.']
  };

  var FOLDER_TREE = ['Datos', 'Entrada', 'Originales', 'Temporales', 'Previsualizaciones', 'Reportes', 'Manifiestos', 'Graficas', 'Respaldos'];

  // v0.1.1 — Regla definitiva: solo dos roles. Ambos consultan TODAS las unidades e históricos;
  // seleccionar unidades es un filtro de análisis, no una autorización.
  var ROLES = Object.freeze({ ADMIN: 'ADMIN', GERENTE: 'GERENTE' });
  var ROLES_ANTIGUOS = Object.freeze({ ANALISTA: 'GERENTE', CONSULTA: 'GERENTE' }); // migración (sin elevar privilegios)
  var PERMISOS = {
    VER_DASHBOARD: ['ADMIN', 'GERENTE'],
    GUARDAR_VISTA: ['ADMIN', 'GERENTE'],
    COMPARTIR_VISTA: ['ADMIN'],
    EXPORTAR: ['ADMIN', 'GERENTE'],
    GENERAR_REPORTE_MUNICIPAL: ['ADMIN', 'GERENTE'],
    VER_HISTORICO: ['ADMIN', 'GERENTE'],
    VER_CONCILIACION: ['ADMIN', 'GERENTE'],
    EMITIR_REPORTE: ['ADMIN'],               // marca institucional opcional; no condiciona descargas
    IMPORTAR: ['ADMIN'],
    APROBAR_IMPORTACION: ['ADMIN'],
    SELECCIONAR_VERSION: ['ADMIN'],
    GESTIONAR_CATALOGO: ['ADMIN'],
    GESTIONAR_REFERENCIAS: ['ADMIN'],
    GESTIONAR_USUARIOS: ['ADMIN'],
    VER_AUDITORIA: ['ADMIN'],
    ADMINISTRAR: ['ADMIN']
  };

  var _memo = {};
  function props_() { return PropertiesService.getScriptProperties(); }
  function prop(k) { return props_().getProperty(k); }
  function setProp(k, v) { props_().setProperty(k, String(v)); }

  /** Valor de política desde la hoja CONFIGURACION (memo por ejecución). */
  function get(clave) {
    if (_memo.cfg === undefined) {
      _memo.cfg = {};
      try { Repo.table('CONFIGURACION').all().forEach(function (r) { _memo.cfg[r.clave] = r.valor; }); } catch (e) { /* antes de setup */ }
    }
    if (_memo.cfg[clave] !== undefined && _memo.cfg[clave] !== '') return _memo.cfg[clave];
    return DEFAULTS[clave] ? DEFAULTS[clave][0] : null;
  }
  function getNum(clave) { return Number(get(clave)); }
  function resetMemo() { _memo = {}; }

  function folders() {
    var j = prop(PROP.FOLDERS);
    if (!j) throw appError_('NO_INSTALADO', 'La plataforma no está instalada: ejecute setup() desde el editor.');
    return JSON.parse(j);
  }
  function dbId() {
    var id = prop(PROP.DB_ID);
    if (!id) throw appError_('NO_INSTALADO', 'La plataforma no está instalada: ejecute setup() desde el editor.');
    return id;
  }
  function particiones() { var j = prop(PROP.PARTICIONES); return j ? JSON.parse(j) : {}; }
  function setParticiones(p) { setProp(PROP.PARTICIONES, JSON.stringify(p)); }

  function dataRevision() { return Number(prop(PROP.DATA_REV) || '1'); }
  /** Incrementa la revisión de datos (invalida todas las claves de caché). Llamar dentro de un lock. */
  function bumpRevision() { var r = dataRevision() + 1; setProp(PROP.DATA_REV, r); return r; }

  return {
    TZ: TZ, PROP: PROP, SCHEMA: SCHEMA, PART: PART, DEFAULTS: DEFAULTS, FOLDER_TREE: FOLDER_TREE, ROLES: ROLES, ROLES_ANTIGUOS: ROLES_ANTIGUOS, PERMISOS: PERMISOS,
    prop: prop, setProp: setProp, get: get, getNum: getNum, resetMemo: resetMemo, folders: folders, dbId: dbId,
    particiones: particiones, setParticiones: setParticiones, dataRevision: dataRevision, bumpRevision: bumpRevision
  };
})();

/** Error de aplicación con código (mensaje seguro para el usuario). */
function appError_(codigo, mensaje, extra) {
  var e = new Error(mensaje);
  e.codigo = codigo;
  e.esAplicacion = true;
  if (extra) e.extra = extra;
  return e;
}
