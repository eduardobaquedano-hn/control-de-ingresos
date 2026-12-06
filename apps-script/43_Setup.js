/**
 * Setup y migración — IDEMPOTENTES (v0.1.1). Ejecutar setup() varias veces no
 * duplica hojas, carpetas, semillas ni disparadores, y nunca borra fuentes,
 * reportes, usuarios ni historial. Si la instalación es anterior (v0.1.0), se
 * crea un RESPALDO del libro principal y se aplican las migraciones pendientes.
 * Todas estas funciones exigen el propietario en el editor (Access.requireOwnerContext);
 * la Web App las rechaza aunque un visitante conozca su nombre.
 */
var SETUP_VERSION = '0.1.3';
/** Disparadores propios de esta aplicación (solo estos se crean o retiran). */
var APP_TRIGGERS = Object.freeze({ cola: 'procesarColaTrabajos_', antiguos: ['procesarColaTrabajos', 'pruebaConcurrenciaEjecutar'] });

/**
 * Instala, repara o actualiza la plataforma.
 * @param {string=} carpetaRaizId ID de una carpeta existente para usar como raíz (opcional, solo primera instalación).
 */
function setup(carpetaRaizId) {
  Access.requireOwnerContext('setup');
  var log = [];
  var owner = String(Session.getEffectiveUser().getEmail()).toLowerCase();
  if (!Config.prop(Config.PROP.OWNER)) Config.setProp(Config.PROP.OWNER, owner);
  var previa = Config.prop(Config.PROP.SETUP_VERSION);

  // 1. Carpetas
  var rootId = Config.prop(Config.PROP.ROOT_ID), root = null;
  if (rootId) { try { root = DriveApp.getFolderById(rootId); if (root.isTrashed()) root = null; } catch (e) { root = null; } }
  if (!root && carpetaRaizId) root = DriveApp.getFolderById(carpetaRaizId);
  if (!root) { root = DriveApp.createFolder(Config.prop(Config.PROP.ROOT_NAME) || 'MSPS Control de Ingresos'); log.push('Carpeta raíz creada'); }
  Config.setProp(Config.PROP.ROOT_ID, root.getId());
  var folders = {};
  Config.FOLDER_TREE.forEach(function (n) { folders[n] = DriveStore.ensureChild(root, n).getId(); });
  DriveStore.ensureChild(DriveApp.getFolderById(folders.Originales), '_Recepcion');
  Config.setProp(Config.PROP.FOLDERS, JSON.stringify(folders));
  log.push('Carpetas verificadas: ' + Config.FOLDER_TREE.join(', '));

  // 2. Libro principal (+ respaldo previo si es una actualización de versión)
  var dbId = Config.prop(Config.PROP.DB_ID), ss = null;
  if (dbId) { try { ss = SpreadsheetApp.openById(dbId); if (DriveApp.getFileById(dbId).isTrashed()) ss = null; } catch (e) { ss = null; } }
  if (!ss) {
    if (dbId) throw appError_('DB_NO_ACCESIBLE', 'El libro principal registrado no es accesible (' + dbId + '). No se crea uno nuevo para no perder historial: restaure el archivo o corrija MSPS_DB_ID.');
    ss = SpreadsheetApp.create('MSPS_Ingresos_DB');
    DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(folders.Datos));
    Config.setProp(Config.PROP.DB_ID, ss.getId());
    log.push('Libro principal creado');
  } else if (previa && previa !== SETUP_VERSION) {
    log.push(respaldoMigracion_(previa, SETUP_VERSION));
  }
  ss.setSpreadsheetTimeZone(Config.TZ);
  Object.keys(Config.SCHEMA).forEach(function (name) { Repo.ensureSheet(ss, name, Config.SCHEMA[name]); });
  var def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
  Repo.resetMemo();
  log.push('Hojas verificadas (esquema ' + APP_INFO.esquemaDatos + '): ' + Object.keys(Config.SCHEMA).length);

  // 3. Semillas (solo si faltan)
  var now = Util.nowIso();
  var tU = Repo.table('UNIDADES');
  var haveU = {}; tU.all().forEach(function (u) { haveU[u.id] = true; });
  tU.append(Catalog.DEFAULT_CATALOG.unidades.filter(function (u) { return !haveU[u.id]; }).map(function (u) { return { id: u.id, nombre: u.nombre, orden: u.orden, activo: true }; }));
  var tC = Repo.table('COMPONENTES');
  var haveC = {}; tC.all().forEach(function (c) { haveC[c.id] = true; });
  tC.append(Catalog.DEFAULT_CATALOG.componentes.filter(function (c) { return !haveC[c.id]; }).map(function (c) { return { id: c.id, unidad: c.unidad, nombre: c.nombre, fuente: c.fuente, activo: true }; }));
  var tA = Repo.table('ALIAS');
  var haveA = {}; tA.all().forEach(function (a) { haveA[a.fuente + '|' + a.tipo + '|' + TextNorm.key(a.texto)] = true; });
  tA.append(Catalog.DEFAULT_CATALOG.alias.filter(function (a) { return !haveA[a.fuente + '|' + a.tipo + '|' + TextNorm.key(a.texto)]; })
    .map(function (a) { return { id: 'ALI-SEMILLA-' + a.fuente.charAt(0) + '-' + a.tipo + '-' + TextNorm.key(a.texto).replace(/\s+/g, '_'), fuente: a.fuente, tipo: a.tipo, texto: a.texto, componente: a.componente, activo: true, creadoPor: 'setup', creadoEn: now }; }));
  var tCfg = Repo.table('CONFIGURACION');
  var haveCfg = {}; tCfg.all().forEach(function (r) { haveCfg[r.clave] = true; });
  tCfg.append(Object.keys(Config.DEFAULTS).filter(function (k) { return !haveCfg[k]; }).map(function (k) { return { clave: k, valor: Config.DEFAULTS[k][0], descripcion: Config.DEFAULTS[k][1], actualizadoPor: 'setup', actualizadoEn: now }; }));
  var tUs = Repo.table('USUARIOS_ROLES');
  if (!tUs.where(function (u) { return u.rol === 'ADMIN' && u.activo; }).length && !tUs.all().length) {
    tUs.append([{ email: owner, nombre: 'Propietario', rol: 'ADMIN', activo: true, unidades: '*', creadoPor: 'setup', creadoEn: now, actualizadoPor: '', actualizadoEn: '' }]);
    log.push('Administrador inicial: propietario');
  } else if (!tUs.where(function (u) { return u.rol === 'ADMIN' && u.activo; }).length) {
    log.push('ATENCIÓN: no hay Administrador activo. Use registrarUsuario(correo, "ADMIN") desde el editor; no se reactivan usuarios automáticamente.');
  }

  // 4. Propiedades pequeñas (el secreto nunca se imprime)
  if (!Config.prop(Config.PROP.TICKET_SECRET)) { Config.setProp(Config.PROP.TICKET_SECRET, nuevoSecreto_()); log.push('Secreto de identidad generado (ver README: copiarlo desde Propiedades del script)'); }
  if (!Config.prop(Config.PROP.DATA_REV)) Config.setProp(Config.PROP.DATA_REV, '1');

  // 5. Migraciones pendientes (idempotentes, registradas)
  ejecutarMigraciones_(log);

  // 6. Disparadores propios (solo los de esta aplicación)
  log.push(instalarDisparadores_());

  // 7. Partición del año en curso
  Repo.observaciones(Number(Util.todayIso().slice(0, 4)), true);
  Repo.agregados(Number(Util.todayIso().slice(0, 4)), true);
  Config.setProp(Config.PROP.SETUP_VERSION, SETUP_VERSION);
  Config.bumpRevision();
  Audit.log({ accion: 'SETUP', entidad: 'SISTEMA', email: owner, detalle: { version: SETUP_VERSION, previa: previa || null, log: log } });
  Audit.flush();
  log.push('Listo (' + SETUP_VERSION + '). Carpeta raíz: ' + root.getUrl());
  console.log(log.join('\n'));
  return log;
}

function nuevoSecreto_() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); }

/** Retira solo los disparadores ANTIGUOS de esta app y deja exactamente uno del trabajador privado. */
function instalarDisparadores_() {
  var all = ScriptApp.getProjectTriggers(), quitados = 0;
  all.forEach(function (t) { if (APP_TRIGGERS.antiguos.indexOf(t.getHandlerFunction()) >= 0) { ScriptApp.deleteTrigger(t); quitados++; } });
  var cur = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === APP_TRIGGERS.cola; });
  for (var i = 1; i < cur.length; i++) ScriptApp.deleteTrigger(cur[i]);
  var creado = false;
  if (!cur.length) { ScriptApp.newTrigger(APP_TRIGGERS.cola).timeBased().everyMinutes(5).create(); creado = true; }
  return 'Disparadores: ' + (creado ? 'creado ' + APP_TRIGGERS.cola + ' (cada 5 min)' : APP_TRIGGERS.cola + ' ya existía') + (quitados ? '; retirados ' + quitados + ' antiguo(s)' : '') + (cur.length > 1 ? '; eliminados ' + (cur.length - 1) + ' duplicado(s)' : '');
}

/** Copia de seguridad del libro principal antes de migrar (una por transición de versión). */
function respaldoMigracion_(desde, hacia) {
  var key = 'respaldo:' + desde + '>' + hacia;
  var hechos = JSON.parse(Config.prop(Config.PROP.MIGRACIONES) || '{}');
  if (hechos[key]) return 'Respaldo de migración ya existente (' + hechos[key] + ')';
  var stamp = Util.nowIso().replace(/[^0-9]/g, '').slice(0, 14);
  var dest = DriveStore.path('Respaldos', ['migracion_' + desde + '_a_' + hacia + '_' + stamp]);
  var c = DriveApp.getFileById(Config.dbId()).makeCopy('MSPS_DB_respaldo_previo_' + hacia + '_' + stamp, dest);
  hechos[key] = c.getId();
  Config.setProp(Config.PROP.MIGRACIONES, JSON.stringify(hechos));
  return 'Respaldo previo a la migración ' + desde + ' → ' + hacia + ' creado en Respaldos/';
}

/** Migraciones de datos. Cada una es idempotente y se registra una sola vez. */
function ejecutarMigraciones_(log) {
  var hechos = JSON.parse(Config.prop(Config.PROP.MIGRACIONES) || '{}');
  var lista = [
    ['M001_ROLES_ADMIN_GERENTE', migracionRoles_],
    ['M002_EVENTOS_ESTADO', migracionEventosEstado_],
    ['M003_PROCEDENCIA_IMPORTACIONES', migracionProcedencia_]
  ];
  lista.forEach(function (m) {
    if (hechos[m[0]]) return;
    var res = m[1]();
    hechos[m[0]] = Util.nowIso();
    Config.setProp(Config.PROP.MIGRACIONES, JSON.stringify(hechos));
    Repo.table('CATALOGO_HISTORIAL').append([{ ts: Util.nowIso(), usuario: 'setup', entidad: 'MIGRACION', entidadId: m[0], accion: 'APLICAR', antes: '', despues: JSON.stringify(res), motivo: 'Actualización a ' + SETUP_VERSION }]);
    Audit.log({ accion: 'MIGRACION_APLICADA', entidad: 'SISTEMA', entidadId: m[0], email: Config.prop(Config.PROP.OWNER), detalle: res });
    log.push('Migración ' + m[0] + ': ' + JSON.stringify(res));
  });
}

/**
 * M001: ADMIN se conserva; ANALISTA/CONSULTA → GERENTE conservando activo/inactivo.
 * No eleva privilegios ni reactiva usuarios. Roles desconocidos NO se tocan: quedan
 * sin acceso (Access rechaza el rol) hasta revisión del Administrador.
 */
function migracionRoles_() {
  return Util.withLock(function () {
    var t = Repo.table('USUARIOS_ROLES'), cambios = [], desconocidos = [];
    t.all().forEach(function (u) {
      if (u.rol === 'ADMIN' || u.rol === 'GERENTE') return;
      var nuevo = Config.ROLES_ANTIGUOS[u.rol];
      if (!nuevo) { desconocidos.push(u.email + ' (' + u.rol + ')'); return; }
      var antes = { rol: u.rol, activo: u.activo };
      u.rol = nuevo; u.actualizadoPor = 'migracion-0.1.1'; u.actualizadoEn = Util.nowIso();
      t.update(u);
      cambios.push(u.email);
      Repo.table('CATALOGO_HISTORIAL').append([{ ts: Util.nowIso(), usuario: 'migracion-0.1.1', entidad: 'USUARIO', entidadId: u.email, accion: 'MIGRAR_ROL', antes: JSON.stringify(antes), despues: JSON.stringify({ rol: nuevo, activo: u.activo }), motivo: 'Regla v0.1.1: solo ADMIN y GERENTE' }]);
    });
    return { migrados: cambios.length, usuarios: cambios, rolesDesconocidosPendientesDeRevision: desconocidos };
  });
}

/**
 * M002: siembra el historial de estados de importaciones y referencias existentes
 * (APROBADA en aprobadoEn; REVOCADA en la fecha registrada en la nota o, si no existe,
 * en actualizadoEn, marcada como aproximada). No altera las importaciones.
 */
function migracionEventosEstado_() {
  var te = Repo.table('EVENTOS_ESTADO');
  var ya = {}; te.all().forEach(function (e) { ya[e.entidad + '|' + e.entidadId + '|' + e.estado] = true; });
  var nuevos = [];
  Repo.table('IMPORTACIONES').all().forEach(function (i) {
    if (i.aprobadoEn && !ya['IMPORTACION|' + i.id + '|APROBADA']) nuevos.push({ ts: i.aprobadoEn, entidad: 'IMPORTACION', entidadId: i.id, estado: 'APROBADA', usuario: i.aprobadoPor, motivo: '', origen: 'MIGRACION' });
    if (i.estado === 'REVOCADA' && !ya['IMPORTACION|' + i.id + '|REVOCADA']) {
      var m = /el (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(i.notas || '');
      nuevos.push({ ts: m ? m[1] : i.actualizadoEn, entidad: 'IMPORTACION', entidadId: i.id, estado: 'REVOCADA', usuario: '', motivo: '', origen: m ? 'MIGRACION' : 'MIGRACION (fecha aproximada: actualizadoEn)' });
    }
  });
  Repo.table('REFERENCIAS').all().forEach(function (r) {
    if (!ya['REFERENCIA|' + r.id + '|REFERENCIA_PDF']) nuevos.push({ ts: r.creadoEn, entidad: 'REFERENCIA', entidadId: r.id, estado: 'REFERENCIA_PDF', usuario: r.creadoPor, motivo: '', origen: 'MIGRACION' });
    if (r.estado !== 'REFERENCIA_PDF' && r.validadoEn && !ya['REFERENCIA|' + r.id + '|' + r.estado]) nuevos.push({ ts: r.validadoEn, entidad: 'REFERENCIA', entidadId: r.id, estado: r.estado, usuario: r.validadoPor, motivo: '', origen: 'MIGRACION' });
  });
  te.append(nuevos);
  return { eventos: nuevos.length };
}

/**
 * M003 (v0.1.3): las tablas LOTES_IMPORTACION y ARCHIVOS_LOTE y las columnas de procedencia de
 * IMPORTACIONES las crea ensureSheet (sin tocar datos). Aquí solo se rotula la procedencia de las
 * importaciones ANTERIORES como 'ANTERIOR_0.1.3' (no se inventa si fueron por navegador o Drive).
 */
function migracionProcedencia_() {
  return Util.withLock(function () {
    var t = Repo.table('IMPORTACIONES'), cambios = [];
    t.all().forEach(function (i) { if (!i.origen) { i.origen = 'ANTERIOR_0.1.3'; cambios.push(i); } });
    t.updateMany(cambios);
    return { rotuladas: cambios.length };
  });
}

/** Migración manual (equivale a setup() en una instalación existente). */
function migrar() {
  Access.requireOwnerContext('migrar');
  return setup();
}

/** Diagnóstico desde el editor (mismo contenido que Administración → Diagnóstico). */
function diagnostico() {
  Access.requireOwnerContext('diagnostico');
  var d = diagnosticoData_();
  d.pruebas.forEach(function (p) { console.log(p.estado + '  ' + p.prueba + ' — ' + p.detalle); });
  return d;
}

/**
 * Registra las URL de despliegue. NO imprime el secreto: cópielo desde
 * Configuración del proyecto → Propiedades del script (MSPS_TICKET_SECRET)
 * a las Propiedades del script del proyecto "MSPS Identidad" (clave SECRETO).
 */
function configurarIdentidad(urlIdentidad, urlAplicacion, modo) {
  Access.requireOwnerContext('configurarIdentidad');
  var reUrl = /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[A-Za-z0-9_-]+\/exec$/;
  if (urlIdentidad && !reUrl.test(urlIdentidad)) throw new Error('URL de identidad inválida (debe ser la URL /exec del despliegue).');
  if (urlAplicacion && !reUrl.test(urlAplicacion)) throw new Error('URL de la aplicación inválida (debe ser la URL /exec del despliegue).');
  if (urlIdentidad) Config.setProp(Config.PROP.IDENTITY_URL, urlIdentidad);
  if (urlAplicacion) Config.setProp(Config.PROP.WEBAPP_URL, urlAplicacion);
  if (modo) {
    if (['AUTO', 'WORKSPACE', 'TICKET'].indexOf(modo) < 0) throw new Error('Modo inválido');
    var t = Repo.table('CONFIGURACION'), r = t.find('clave', 'MODO_IDENTIDAD');
    if (r) { r.valor = modo; r.actualizadoEn = Util.nowIso(); r.actualizadoPor = 'editor'; t.update(r); }
  }
  console.log('URL registradas. Copie MSPS_TICKET_SECRET (Configuración del proyecto → Propiedades del script) al proyecto de identidad como SECRETO; no lo pegue en chats, correos ni repositorios.');
  Audit.log({ accion: 'IDENTIDAD_CONFIGURADA', entidad: 'SISTEMA', email: Config.prop(Config.PROP.OWNER), detalle: { identidad: !!urlIdentidad, app: !!urlAplicacion, modo: modo || null } }); Audit.flush();
  return { identidad: Config.prop(Config.PROP.IDENTITY_URL), app: Config.prop(Config.PROP.WEBAPP_URL) };
}

/**
 * Rota el secreto de identidad. El anterior sigue aceptándose durante `minutosGracia`
 * (por defecto 15) para dar tiempo a actualizar el proyecto de identidad. No afecta datos ni sesiones.
 */
function rotarSecretoIdentidad(minutosGracia) {
  Access.requireOwnerContext('rotarSecretoIdentidad');
  var g = Math.max(1, Math.min(120, Number(minutosGracia) || 15));
  var cur = Config.prop(Config.PROP.TICKET_SECRET);
  if (cur) { Config.setProp(Config.PROP.TICKET_SECRET_PREV, cur); Config.setProp(Config.PROP.TICKET_SECRET_PREV_HASTA, Util.addMinutesIso(g)); }
  Config.setProp(Config.PROP.TICKET_SECRET, nuevoSecreto_());
  Audit.log({ accion: 'SECRETO_IDENTIDAD_ROTADO', entidad: 'SISTEMA', email: Config.prop(Config.PROP.OWNER), detalle: { graciaMin: g } }); Audit.flush();
  console.log('Secreto rotado. Copie el nuevo MSPS_TICKET_SECRET al proyecto de identidad en los próximos ' + g + ' minutos.');
  return 'OK';
}

/** Alta o actualización de usuario desde el editor. rol: ADMIN | GERENTE. No reactiva inactivos salvo activo=true explícito. */
function registrarUsuario(email, rol, nombre, activo) {
  Access.requireOwnerContext('registrarUsuario');
  if ([Config.ROLES.ADMIN, Config.ROLES.GERENTE].indexOf(rol) < 0) throw new Error('Rol inválido: use ADMIN o GERENTE');
  var e = String(email).toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('Correo inválido');
  Util.withLock(function () {
    var t = Repo.table('USUARIOS_ROLES'), ex = t.find('email', e);
    if (ex) { ex.rol = rol; if (activo !== undefined) ex.activo = !!activo; ex.nombre = nombre || ex.nombre; ex.actualizadoPor = 'editor'; ex.actualizadoEn = Util.nowIso(); t.update(ex); }
    else t.append([{ email: e, nombre: nombre || '', rol: rol, activo: activo === undefined ? true : !!activo, unidades: '*', creadoPor: 'editor', creadoEn: Util.nowIso(), actualizadoPor: '', actualizadoEn: '' }]);
  });
  Config.bumpRevision();
  Audit.log({ accion: 'USUARIO_GUARDADO', entidad: 'USUARIO', entidadId: e, email: Config.prop(Config.PROP.OWNER), detalle: { rol: rol, origen: 'editor' } }); Audit.flush();
  return e + ' → ' + rol;
}

/** Usa un archivo de Drive como logo (opcional; por defecto se usa el logo embebido). */
function configurarLogo(fileIdPrincipal, fileIdSecundario) {
  Access.requireOwnerContext('configurarLogo');
  if (fileIdPrincipal !== undefined) Config.setProp(Config.PROP.LOGO_FILE_ID, fileIdPrincipal || '');
  if (fileIdSecundario !== undefined) Config.setProp(Config.PROP.LOGO2_FILE_ID, fileIdSecundario || '');
  return 'OK';
}

/** Punto manual autorizado para procesar la cola desde el editor (carga histórica). */
function procesarColaAhora() {
  Access.requireOwnerContext('procesarColaAhora');
  return procesarColaTrabajos_();
}

/**
 * Verificación REAL en Google de que un handler privado (terminado en "_") se ejecuta como
 * disparador: programa uno de un solo uso (≈1 min). Luego ejecute diagnostico(): la prueba
 * "Disparador privado" pasará a PASS cuando el handler haya escrito su marca.
 */
function probarDisparadorPrivado() {
  Access.requireOwnerContext('probarDisparadorPrivado');
  Config.setProp('MSPS_PRUEBA_DISPARADOR', JSON.stringify({ programado: Util.nowIso(), ejecutado: null }));
  ScriptApp.newTrigger('pruebaDisparadorPrivado_').timeBased().after(60 * 1000).create();
  return 'Programado. Ejecute diagnostico() en 2–3 minutos.';
}
function pruebaDisparadorPrivado_(e) {
  var st = JSON.parse(Config.prop('MSPS_PRUEBA_DISPARADOR') || '{}');
  st.ejecutado = Util.nowIso(); st.triggerUid = e && e.triggerUid ? String(e.triggerUid) : null;
  Config.setProp('MSPS_PRUEBA_DISPARADOR', JSON.stringify(st));
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'pruebaDisparadorPrivado_') ScriptApp.deleteTrigger(t); });
}
