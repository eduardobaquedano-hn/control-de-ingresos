/**
 * Plataforma de Control de Ingresos MSPS — MegaPlatinum / Institución demo
 * Versiones del motor, parsers y plantillas. Toda cifra persistida o exportada
 * registra estas versiones en su manifiesto.
 *
 * ARCHIVOS "Core_*" y "Parser_*": JavaScript puro sin servicios de Google.
 * Se ejecutan igual en Apps Script (V8) y en Node (pruebas locales con vm).
 */
var APP_INFO = Object.freeze({
  nombre: 'Plataforma de Control de Ingresos MSPS',
  organizacion: 'MegaPlatinum / Institución demo',
  version: '0.1.3',
  motorCalculo: 'calc-1.0.0',
  parserTesoreria: 'tesoreria-1.0.0',
  parserPowerBI: 'powerbi-1.0.0',
  plantillaReporte: 'municipal-1.1.0',
  motorSeleccion: 'seleccion-1.2.0',
  plantillaExcel: 'xlsx-1.1.0',
  esquemaDatos: 'schema-1.2.0',
  zonaHoraria: 'America/Tegucigalpa',
  moneda: 'HNL'
});
