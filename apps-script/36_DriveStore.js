/**
 * DriveStore — carpetas, originales inmutables, conversión XLSX→Sheets con
 * Drive API v3 (servicio avanzado "Drive", versión v3), lectura del libro
 * normalizado y limpieza SOLO de temporales propios.
 * Nunca se usa acceso "cualquiera con el enlace". Los tokens OAuth del
 * propietario nunca salen del servidor.
 */
var DriveStore = (function () {
  'use strict';
  var MIME_SHEET = 'application/vnd.google-apps.spreadsheet';
  var MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var TAG_TEMP = 'MSPS-TEMP';

  function folder(name) { return DriveApp.getFolderById(Config.folders()[name]); }

  function ensureChild(parent, name) {
    var it = parent.getFoldersByName(name);
    if (it.hasNext()) return it.next();
    return parent.createFolder(name);
  }
  /** Carpeta anidada desde una raíz conocida: ['TESORERIA', '2026'] */
  function path(rootName, parts) {
    var f = folder(rootName);
    parts.forEach(function (p) { f = ensureChild(f, String(p)); });
    return f;
  }

  /** Guarda el original recibido del navegador en Originales/_Recepcion. */
  function saveIncoming(blob, hash) {
    var f = path('Originales', ['_Recepcion']).createFile(blob);
    f.setDescription('MSPS original inmutable · SHA-256 ' + hash + ' · recibido ' + Util.nowIso());
    return f;
  }
  /** Mueve el original a Originales/<FUENTE>/<AÑO> (no modifica contenido). */
  function fileOriginal(fileId, fuente, anio) {
    var file = DriveApp.getFileById(fileId);
    file.moveTo(path('Originales', [fuente, String(anio)]));
    return file;
  }

  /** ¿El archivo está dentro de una carpeta autorizada para importación? */
  function isAuthorized(file) {
    var allowed = {};
    allowed[Config.folders().Entrada] = true;
    allowed[Config.folders().Originales] = true;
    String(Config.get('CARPETAS_AUTORIZADAS') || '').split(',').map(function (s) { return s.trim(); }).filter(String).forEach(function (id) { allowed[id] = true; });
    var queue = [], seen = {}, it = file.getParents();
    while (it.hasNext()) queue.push({ f: it.next(), d: 0 });
    while (queue.length) {
      var x = queue.shift();
      if (allowed[x.f.getId()]) return true;
      if (x.d >= 6 || seen[x.f.getId()]) continue;
      seen[x.f.getId()] = true;
      var p = x.f.getParents();
      while (p.hasNext()) queue.push({ f: p.next(), d: x.d + 1 });
    }
    return false;
  }

  /** IDs de carpetas autorizadas para importar (Entrada, Originales y CARPETAS_AUTORIZADAS). */
  function authorizedIds_() {
    var allowed = {};
    allowed[Config.folders().Entrada] = true;
    allowed[Config.folders().Originales] = true;
    String(Config.get('CARPETAS_AUTORIZADAS') || '').split(',').map(function (s) { return s.trim(); }).filter(String).forEach(function (id) { allowed[id] = true; });
    return allowed;
  }
  /** ¿La carpeta es autorizada o está dentro de una autorizada? (v0.1.3: raíz de un lote histórico) */
  function isAuthorizedFolder(folderObj) {
    var allowed = authorizedIds_();
    if (allowed[folderObj.getId()]) return true;
    var queue = [], seen = {}, it = folderObj.getParents();
    while (it.hasNext()) queue.push({ f: it.next(), d: 0 });
    while (queue.length) {
      var x = queue.shift();
      if (allowed[x.f.getId()]) return true;
      if (x.d >= 10 || seen[x.f.getId()]) continue;
      seen[x.f.getId()] = true;
      var p = x.f.getParents();
      while (p.hasNext()) queue.push({ f: p.next(), d: x.d + 1 });
    }
    return false;
  }

  var CAMPOS_META = 'id,name,mimeType,md5Checksum,modifiedTime,size,version,parents,trashed,shortcutDetails';
  /**
   * Una página de hijos directos de una carpeta (Drive API v3 files.list, paginado con pageToken).
   * Devuelve también incompleteSearch para no ocultar resultados parciales.
   */
  function listChildren(folderId, pageToken, pageSize) {
    if (typeof Drive === 'undefined' || !Drive.Files) throw appError_('DRIVE_API', 'El servicio avanzado Drive API (v3) no está habilitado en el proyecto.');
    var q = "'" + String(folderId).replace(/'/g, '') + "' in parents and trashed = false";
    var params = { q: q, pageSize: Math.max(1, Math.min(Number(pageSize) || 100, 1000)), fields: 'nextPageToken,incompleteSearch,files(' + CAMPOS_META + ')', orderBy: 'name', supportsAllDrives: true, includeItemsFromAllDrives: true };
    if (pageToken) params.pageToken = pageToken;
    try { return Drive.Files.list(params); }
    catch (e) { throw appError_('DRIVE_LISTADO', 'No se pudo listar la carpeta en Drive: ' + e.message, { transitorio: /internal|backend|rate|timeout|try again|limit/i.test(e.message) }); }
  }
  /** Metadatos actuales de un archivo (para detectar cambios después del inventario). */
  function fileMeta(fileId) {
    try { return Drive.Files.get(fileId, { fields: CAMPOS_META, supportsAllDrives: true }); }
    catch (e) { return null; }
  }

  /**
   * Convierte un archivo de Drive (XLSX/CSV) a Google Sheets en Temporales con
   * Drive API v3 (files.copy con mimeType destino). El original no se altera.
   */
  function convertToSheet(fileId, nombre) {
    if (typeof Drive === 'undefined' || !Drive.Files) throw appError_('DRIVE_API', 'El servicio avanzado Drive API (v3) no está habilitado en el proyecto. Ver README §Instalación.');
    var tmp = Config.folders().Temporales;
    var res;
    try {
      res = Drive.Files.copy({ name: 'TMP_' + nombre, mimeType: MIME_SHEET, parents: [tmp], description: TAG_TEMP }, fileId, { supportsAllDrives: true, fields: 'id' });
    } catch (e) {
      throw appError_('CONVERSION', 'Google no pudo convertir el archivo a Hojas de cálculo: ' + e.message, { transitorio: /backend|internal|rate|timeout|try again/i.test(e.message) });
    }
    return res.id;
  }

  /** Exporta una hoja de cálculo nativa de Google como .xlsx real (Drive API v3 files.export, autenticado en servidor). */
  function exportXlsxBlob(fileId, nombre) {
    var url = 'https://www.googleapis.com/drive/v3/files/' + fileId + '/export?mimeType=' + encodeURIComponent(MIME_XLSX);
    var resp = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) throw appError_('EXPORTACION', 'Google no pudo exportar a XLSX (HTTP ' + resp.getResponseCode() + ').', { transitorio: resp.getResponseCode() >= 500 || resp.getResponseCode() === 429 });
    return resp.getBlob().setContentType(MIME_XLSX).setName(nombre);
  }

  /** Lee todas las hojas de la copia convertida (bloques getValues/getFormulas). */
  function readLibro(ssId, nombreArchivo) {
    var ss = SpreadsheetApp.openById(ssId);
    Util.countCall();
    var hojas = ss.getSheets().map(function (sh) {
      var r = sh.getDataRange();
      Util.countCall(3);
      return { nombre: sh.getName(), valores: r.getValues(), formulas: r.getFormulas() };
    });
    return { nombreArchivo: nombreArchivo, hojas: hojas };
  }

  /** Elimina (papelera) SOLO temporales propios identificados por carpeta y etiqueta. */
  function trashTemp(fileId) {
    if (!fileId) return false;
    try {
      var f = DriveApp.getFileById(fileId);
      var inTmp = false, it = f.getParents();
      while (it.hasNext()) if (it.next().getId() === Config.folders().Temporales) inTmp = true;
      if (!inTmp || String(f.getDescription() || '').indexOf(TAG_TEMP) < 0) return false;
      f.setTrashed(true);
      return true;
    } catch (e) { return false; }
  }

  /** Primer archivo NO eliminado con ese nombre exacto en la carpeta (búsqueda determinista para reanudar). */
  function findFileByName(folderObj, name) {
    var it = folderObj.getFilesByName(name);
    while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
    return null;
  }

  /** Envía a la papelera los temporales propios de un reporte (TMP_<reporteId>, etiqueta MSPS-TEMP). */
  function trashOwnTemps(reporteId) {
    var n = 0, it = folder('Temporales').getFilesByName('TMP_' + reporteId);
    while (it.hasNext()) { var f = it.next(); if (!f.isTrashed() && String(f.getDescription() || '').indexOf(TAG_TEMP) >= 0) { f.setTrashed(true); n++; } }
    return n;
  }

  /** Limpieza de temporales propios con más de N horas (nunca otros archivos). */
  function cleanupTemp(horas) {
    var lim = new Date(Date.now() - (horas || 24) * 3600000), n = 0;
    var it = folder('Temporales').getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (f.getDateCreated() < lim && String(f.getDescription() || '').indexOf(TAG_TEMP) >= 0) { f.setTrashed(true); n++; }
    }
    return n;
  }

  function saveJson(rootName, parts, name, obj) {
    var f = path(rootName, parts).createFile(Utilities.newBlob(JSON.stringify(obj), 'application/json', name));
    return f.getId();
  }
  function readJson(fileId) { return JSON.parse(DriveApp.getFileById(fileId).getBlob().getDataAsString('UTF-8')); }

  /** Logo como data URI (archivo configurado o recurso embebido Asset_Logo.html). */
  function logoDataUri(secundario) {
    var id = Config.prop(secundario ? Config.PROP.LOGO2_FILE_ID : Config.PROP.LOGO_FILE_ID);
    if (id) {
      try { var b = DriveApp.getFileById(id).getBlob(); return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes()); } catch (e) { /* usa embebido */ }
    }
    if (secundario) return null;
    return HtmlService.createHtmlOutputFromFile('Asset_Logo').getContent().trim();
  }

  /** Verifica que una carpeta no esté compartida públicamente. */
  function sharingStatus(folderId) {
    var f = DriveApp.getFolderById(folderId);
    var acc = f.getSharingAccess();
    return { acceso: String(acc), publico: acc === DriveApp.Access.ANYONE || acc === DriveApp.Access.ANYONE_WITH_LINK, editores: f.getEditors().map(function (u) { return u.getEmail(); }), lectores: f.getViewers().map(function (u) { return u.getEmail(); }) };
  }

  return {
    MIME_SHEET: MIME_SHEET, MIME_XLSX: MIME_XLSX, TAG_TEMP: TAG_TEMP, folder: folder, ensureChild: ensureChild, path: path,
    saveIncoming: saveIncoming, exportXlsxBlob: exportXlsxBlob, isAuthorizedFolder: isAuthorizedFolder, listChildren: listChildren, fileMeta: fileMeta, findFileByName: findFileByName, trashOwnTemps: trashOwnTemps, fileOriginal: fileOriginal, isAuthorized: isAuthorized, convertToSheet: convertToSheet,
    readLibro: readLibro, trashTemp: trashTemp, cleanupTemp: cleanupTemp, saveJson: saveJson, readJson: readJson,
    logoDataUri: logoDataUri, sharingStatus: sharingStatus
  };
})();
