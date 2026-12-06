/**
 * Parser_Detect — detecta la fuente por ESTRUCTURA (no por nombre de archivo)
 * y despacha al parser correspondiente.
 */
var ParserDetect = (function () {
  'use strict';

  function detect(libro) {
    var t = ParserTesoreria.detect(libro), b = ParserPowerBI.detect(libro);
    if (t && b) return { fuente: null, ambiguo: true, candidatos: [t, b] };
    return t || b || null;
  }

  /**
   * @param {Object} libro libro normalizado
   * @param {Object} opts {catalogo, fuenteForzada?, anio?, mesesCubiertos?}
   */
  function parse(libro, opts) {
    opts = opts || {};
    var d = opts.fuenteForzada ? { fuente: opts.fuenteForzada, confianza: 'USUARIO' } : detect(libro);
    if (!d || !d.fuente) {
      return {
        fuente: null, bloqueante: true, observaciones: [], agregados: [], pendientesMapeo: [],
        validaciones: [{ nivel: 'ERROR', codigo: d && d.ambiguo ? 'FUENTE_AMBIGUA' : 'ARCHIVO_INCOMPATIBLE',
          mensaje: d && d.ambiguo ? 'El archivo coincide con más de una estructura; indique la fuente manualmente.' : 'Archivo incompatible: no coincide con la estructura de Tesorería ni de Power BI.', evidencia: null }],
        resumenValidacion: { errores: 1, advertencias: 0, info: 0 }
      };
    }
    var r = d.fuente === 'TESORERIA' ? ParserTesoreria.parse(libro, opts) : ParserPowerBI.parse(libro, opts);
    r.deteccion = d;
    return r;
  }

  return { detect: detect, parse: parse };
})();
