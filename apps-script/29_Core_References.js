/**
 * Core_References — bases de referencia ficticias para demostrar el flujo original. NO son cierres fuente: se cargan con estado REFERENCIA_PDF y se
 * rotulan como "no contrastadas" hasta que el Administrador las valide frente a
 * los cierres de Tesorería de cada año. Nunca se convierten en meses.
 * Carga opcional: Administración → Referencias → "Cargar referencias del PDF ejemplo".
 */
var References = (function () {
  'use strict';
  var ORIGEN = 'Ejemplo ficticio de referencias';

  // [unidadId, centavos]
  var DATA = [[2025,'MES',8],[2025,'ACUM',8],[2025,'ANUAL',null],[2021,'ANUAL',null],[2022,'ANUAL',null],[2023,'ANUAL',null],[2024,'ANUAL',null]].map(function (period, i) {
    var rows = ['CAT','CPM','GM','IP','PC','PMU'].map(function (unit,j) {return [unit,10000*(j+1)*(i+1)];});
    if(i<3) rows.push(['TOTAL',rows.reduce(function(sum,row){return sum+row[1];},0)]);
    return {anio:period[0],tipo:period[1],mes:period[2],filas:rows};
  });

  function seedRows(usuario, ahora) {
    var out = [];
    DATA.forEach(function (d) {
      d.filas.forEach(function (f) {
        out.push({ id: 'REF-' + d.anio + '-' + d.tipo + (d.mes ? '-' + d.mes : '') + '-' + f[0], anio: d.anio, tipo: d.tipo, mes: d.mes, unidadId: f[0], centavos: f[1], origen: ORIGEN, estado: 'REFERENCIA_PDF', creadoPor: usuario, creadoEn: ahora, validadoPor: '', validadoEn: '', nota: 'Dato ficticio del ejemplo; contrastar con cierres fuente.' });
      });
    });
    return out;
  }

  return { ORIGEN: ORIGEN, DATA: DATA, seedRows: seedRows };
})();
