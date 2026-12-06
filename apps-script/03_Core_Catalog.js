/**
 * Core_Catalog — seis unidades canónicas, componentes y alias por fuente.
 * El catálogo vivo está en las hojas UNIDADES / COMPONENTES / ALIAS (editable
 * por Administrador con historial). DEFAULT_CATALOG es la semilla de setup().
 * Mapeo por ID/alias/contexto de sección; NUNCA por posición de fila.
 */
var Catalog = (function () {
  'use strict';

  var FUENTES = Object.freeze({ TESORERIA: 'TESORERIA', POWERBI: 'POWERBI' });

  var DEFAULT_CATALOG = {
    unidades: [
      { id: 'CAT', nombre: 'Catastro', orden: 1 },
      { id: 'CPM', nombre: 'Contribución por Mejoras', orden: 2 },
      { id: 'GM', nombre: 'Gestión de la Mora', orden: 3 },
      { id: 'IP', nombre: 'Impuesto Personal', orden: 4 },
      { id: 'PC', nombre: 'Permisos de Construcción', orden: 5 },
      { id: 'PMU', nombre: 'Publicidad y Mobiliario Urbano', orden: 6 }
    ],
    componentes: [
      { id: 'CAT.CAT', unidad: 'CAT', nombre: 'Catastro', fuente: 'TESORERIA' },
      { id: 'CPM.CPM', unidad: 'CPM', nombre: 'Contribución por Mejoras', fuente: 'TESORERIA' },
      { id: 'GM.SP', unidad: 'GM', nombre: 'Servicios Públicos', fuente: 'TESORERIA' },
      { id: 'GM.ICS', unidad: 'GM', nombre: 'Industria, Comercio y Servicios', fuente: 'TESORERIA' },
      { id: 'GM.MORA', unidad: 'GM', nombre: 'Gestión de la Mora / Total de la Mora', fuente: 'TESORERIA' },
      { id: 'IP.IP', unidad: 'IP', nombre: 'Impuesto Personal', fuente: 'TESORERIA' },
      { id: 'PC.PC', unidad: 'PC', nombre: 'Permisos de Construcción', fuente: 'TESORERIA' },
      { id: 'PMU.PMU', unidad: 'PMU', nombre: 'Publicidad y Mobiliario Urbano', fuente: 'TESORERIA' },
      // En Power BI la unidad ya viene agrupada (GM incluye SP + ICS + Mora): un único componente por unidad.
      { id: 'CAT.BI', unidad: 'CAT', nombre: 'Catastro (BI)', fuente: 'POWERBI' },
      { id: 'CPM.BI', unidad: 'CPM', nombre: 'Contribución por Mejoras (BI)', fuente: 'POWERBI' },
      { id: 'GM.BI', unidad: 'GM', nombre: 'Gestión de la Mora (BI, ya agrupada)', fuente: 'POWERBI' },
      { id: 'IP.BI', unidad: 'IP', nombre: 'Impuesto Personal (BI)', fuente: 'POWERBI' },
      { id: 'PC.BI', unidad: 'PC', nombre: 'Permisos de Construcción (BI)', fuente: 'POWERBI' },
      { id: 'PMU.BI', unidad: 'PMU', nombre: 'Publicidad y Mobiliario Urbano (BI)', fuente: 'POWERBI' }
    ],
    // tipo: SECCION (encabezado de sección Tesorería), SUBTOTAL (fila "Total ..."),
    //       UNIDAD (columna Unidad de BI), RESUMEN (hoja Resumen / Hoja1 de Tesorería)
    alias: [
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'CATASTRO', componente: 'CAT.CAT' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'SERVICIOS PUBLICOS', componente: 'GM.SP' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'INDUSTRIA COMERCIO Y SERVICIOS', componente: 'GM.ICS' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'INDUSTRIA COMERICO Y SERVICIOS', componente: 'GM.ICS' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'CONTRIBUCION POR MEJORAS', componente: 'CPM.CPM' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'CONTRIBUCION POR MEJORA', componente: 'CPM.CPM' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'PERMISOS DE CONSTRUCCION', componente: 'PC.PC' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'PERMISO DE CONSTRUCCION', componente: 'PC.PC' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'IMPUESTO PERSONAL', componente: 'IP.IP' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'GESTION DE LA MORA', componente: 'GM.MORA' },
      { fuente: 'TESORERIA', tipo: 'SECCION', texto: 'PUBLICIDAD Y MOBILIARIO URBANO', componente: 'PMU.PMU' },

      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL CATASTRO', componente: 'CAT.CAT' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL SERVICIOS PUBLICOS', componente: 'GM.SP' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL INDUSTRIA COMERICO Y SERVICIOS', componente: 'GM.ICS' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL INDUSTRIA COMERCIO Y SERVICIOS', componente: 'GM.ICS' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL CONTRIBUCION POR MEJORAS', componente: 'CPM.CPM' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL PERMISOS DE CONSTRUCCION', componente: 'PC.PC' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL IMPUESTO PERSONAL', componente: 'IP.IP' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL DE LA MORA', componente: 'GM.MORA' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL GESTION DE LA MORA', componente: 'GM.MORA' },
      { fuente: 'TESORERIA', tipo: 'SUBTOTAL', texto: 'TOTAL PUBLICIDAD Y MOBILIARIO URBANO', componente: 'PMU.PMU' },

      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'CATASTRO', componente: 'CAT.CAT' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'CONTRIBUCION POR MEJORAS', componente: 'CPM.CPM' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'PERMISOS DE CONSTRUCCION', componente: 'PC.PC' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'IMPUESTO PERSONAL', componente: 'IP.IP' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'GESTION DE LA MORA', componente: 'GM.MORA' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'SERVICIOS PUBLICOS', componente: 'GM.SP' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'INDUSTRIA COMERCIO Y SERVICIOS', componente: 'GM.ICS' },
      { fuente: 'TESORERIA', tipo: 'RESUMEN', texto: 'PUBLICIDAD Y MOBILIARIO URBANO', componente: 'PMU.PMU' },

      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'CATASTRO', componente: 'CAT.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'CONTRIBUCION POR MEJORA', componente: 'CPM.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'CONTRIBUCION POR MEJORAS', componente: 'CPM.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'GESTION DE LA MORA', componente: 'GM.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'IMPUESTO PERSONAL', componente: 'IP.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'PERMISO DE CONSTRUCCION', componente: 'PC.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'PERMISOS DE CONSTRUCCION', componente: 'PC.BI' },
      { fuente: 'POWERBI', tipo: 'UNIDAD', texto: 'PUBLICIDAD Y MOBILIARIO URBANO', componente: 'PMU.BI' }
    ],
    // Equivalencias de tributos ENTRE fuentes: vacías por defecto. Solo el
    // Administrador las crea (p. ej. Tesorería 10 ↔ BI 1001), nunca el sistema.
    equivalencias: []
  };

  /** Construye un índice de resolución a partir de un catálogo (de hojas o semilla). */
  function build(cat) {
    cat = cat || DEFAULT_CATALOG;
    var unidades = cat.unidades.slice().sort(function (a, b) { return a.orden - b.orden; });
    var compById = {}, unitById = {}, aliasIdx = {};
    unidades.forEach(function (u) { unitById[u.id] = u; });
    cat.componentes.forEach(function (c) { compById[c.id] = c; });
    (cat.alias || []).forEach(function (a) {
      if (a.activo === false) return;
      var k = a.fuente + '|' + a.tipo + '|' + TextNorm.key(a.texto);
      aliasIdx[k] = a.componente;
    });
    var equivIdx = {};
    (cat.equivalencias || []).forEach(function (e) {
      if (e.activo === false) return;
      equivIdx['TESORERIA|' + e.codigoTesoreria] = e;
      equivIdx['POWERBI|' + e.codigoPowerBI] = e;
    });

    function resolve(fuente, tipo, texto) {
      var k = fuente + '|' + tipo + '|' + TextNorm.key(texto);
      var compId = aliasIdx[k];
      if (!compId) return null;
      var comp = compById[compId];
      if (!comp || !unitById[comp.unidad]) return null;
      return { componenteId: compId, unidadId: comp.unidad };
    }

    return {
      unidades: unidades,
      unidadIds: unidades.map(function (u) { return u.id; }),
      unidad: function (id) { return unitById[id] || null; },
      componente: function (id) { return compById[id] || null; },
      componentesDe: function (unidadId, fuente) {
        return cat.componentes.filter(function (c) { return c.unidad === unidadId && (!fuente || c.fuente === fuente); });
      },
      resolve: resolve,
      equivalencia: function (fuente, codigo) { return equivIdx[fuente + '|' + codigo] || null; },
      raw: cat
    };
  }

  return { FUENTES: FUENTES, DEFAULT_CATALOG: DEFAULT_CATALOG, build: build };
})();
