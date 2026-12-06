/**
 * WebApp — punto de entrada. Despliegue recomendado:
 *   Ejecutar como: Yo (propietario)  ·  Acceso: Cualquier usuario con cuenta de Google
 *   (o "Usuarios de <dominio>" en Workspace).
 * Los datos (Sheets/Drive) quedan privados del propietario; los usuarios no
 * necesitan acceso a las fuentes. La identidad se verifica según Access.identify.
 */
function doGet(e) { return entrada_(e, false); }
/** El ticket de identidad llega por POST (formulario de la app de identidad): no queda en la URL ni en el historial. */
function doPost(e) { return entrada_(e, true); }

function entrada_(e, viaPost) {
  Repo.resetMemo(); Config.resetMemo();
  try { Config.dbId(); } catch (err) { return simplePage_('Plataforma no instalada', 'El propietario debe ejecutar setup() desde el editor de Apps Script.'); }
  var idn = Access.identify(e, viaPost);
  if (!idn.email) {
    Audit.log({ accion: 'IDENTIDAD_NO_VERIFICADA', resultado: 'DENEGADO', detalle: { modo: idn.modo, motivo: idn.motivo } }); Audit.flush();
    var t = HtmlService.createTemplateFromFile('Login');
    t.identidadUrl = Config.prop(Config.PROP.IDENTITY_URL) || '';
    t.motivo = idn.motivo || '';
    t.logo = DriveStore.logoDataUri(false);
    return t.evaluate().setTitle('Ingreso — Control de Ingresos MSPS').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var ses = Access.createSession(idn.email, idn.modo);
  if (!ses) {
    Audit.log({ accion: 'ACCESO_DENEGADO', email: idn.email, resultado: 'DENEGADO', detalle: { modo: idn.modo, motivo: 'Usuario no registrado o inactivo' } }); Audit.flush();
    return simplePage_('Acceso no autorizado', 'La cuenta ' + idn.email + ' no tiene acceso a la plataforma. Solicite al Administrador que la registre.');
  }
  Audit.log({ accion: 'SESION_ABIERTA', email: idn.email, rol: ses.usuario.rol, sesion: ses.hash, detalle: { modoIdentidad: idn.modo } }); Audit.flush();
  var tpl = HtmlService.createTemplateFromFile('Index');
  tpl.boot = JSON.stringify({ token: ses.token, email: idn.email, nombre: ses.usuario.nombre, rol: ses.usuario.rol, app: APP_INFO, inactividadMin: Config.getNum('INACTIVIDAD_MIN'), identidadUrl: Config.prop(Config.PROP.IDENTITY_URL) || '' })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  tpl.logo = DriveStore.logoDataUri(false);
  return tpl.evaluate().setTitle('Control de Ingresos MSPS').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

function simplePage_(titulo, mensaje) {
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  return HtmlService.createHtmlOutput('<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:Inter,Arial,sans-serif;background:#ECEFF2;color:#1A1E23;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}.c{background:#fff;border-radius:12px;padding:32px;max-width:480px;border-top:4px solid #FF6B3D}h1{font-family:Montserrat,Arial;font-size:20px}</style></head><body><div class="c"><h1>' + esc(titulo) + '</h1><p>' + esc(mensaje) + '</p></div></body></html>')
    .setTitle(titulo).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
