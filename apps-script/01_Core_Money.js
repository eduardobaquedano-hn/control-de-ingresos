/**
 * Core_Money — importes en centavos enteros (HNL).
 *
 * Política de redondeo (documentada en docs/ESQUEMA_DATOS.md §Redondeo):
 *  1. Cada celda numérica original se convierte UNA vez a centavos con
 *     redondeo "mitad alejándose de cero" sobre su representación decimal de
 *     15 dígitos significativos (determinista, independiente de la plataforma).
 *  2. Los subtotales/totales del motor se obtienen sumando centavos de
 *     DETALLE ya redondeados (enteros, sin error binario).
 *  3. Se comparan contra los totales declarados en la fuente; cualquier
 *     diferencia se reporta, nunca se fuerza el cuadre.
 *  4. Un valor distinto de 0 cuyo redondeo a centavos es 0 se clasifica
 *     RESIDUO (p. ej. -9.09e-13). Un negativo con centavos != 0 es NEGATIVO
 *     real y se conserva.
 */
var Money = (function () {
  'use strict';

  var CLASES = Object.freeze({
    BLANCO: 'BLANCO', CERO: 'CERO', NUMERO: 'NUMERO', NEGATIVO: 'NEGATIVO',
    RESIDUO: 'RESIDUO', ERROR_FORMULA: 'ERROR_FORMULA', INVALIDO: 'INVALIDO'
  });

  /** Redondea una cadena de dígitos (sin signo) desplazada `shift` posiciones
   *  decimales a la derecha (puede ser negativo) → entero con mitad hacia arriba. */
  function digitsToInt_(digits, shift) {
    // valor = digits × 10^shift
    if (shift >= 0) {
      var s = digits + new Array(shift + 1).join('0');
      return toSafe_(s);
    }
    var k = -shift;
    if (k > digits.length) return 0; // < 0.1 tras desplazar: siempre redondea a 0
    var intPart = digits.slice(0, digits.length - k) || '0';
    var firstDropped = digits.charAt(digits.length - k);
    var n = toSafe_(intPart);
    if (firstDropped >= '5') n += 1;
    if (!Number.isSafeInteger(n)) throw new Error('Importe fuera de rango seguro');
    return n;
  }

  function toSafe_(s) {
    s = s.replace(/^0+(?=\d)/, '');
    var n = parseInt(s, 10);
    if (!Number.isSafeInteger(n)) throw new Error('Importe fuera de rango seguro: ' + s);
    return n;
  }

  /** Número JS → centavos enteros (determinista). */
  function numberToCents(n) {
    if (typeof n !== 'number' || !isFinite(n)) throw new Error('Número inválido');
    if (n === 0) return 0;
    var neg = n < 0;
    var e = Math.abs(n).toExponential(14); // d.dddddddddddddde±x  (15 sig.)
    var m = /^(\d)\.(\d{14})e([+-]\d+)$/.exec(e);
    if (!m) throw new Error('Formato exponencial inesperado: ' + e);
    var digits = m[1] + m[2];
    var exp = parseInt(m[3], 10);
    // valor = digits × 10^(exp-14); centavos = valor × 100
    var c = digitsToInt_(digits, exp - 14 + 2);
    return neg ? (c === 0 ? 0 : -c) : c;
  }

  /** Cadena decimal "1,234.56", "-L 12.5", "(1,000.00)" → centavos. null si no es número. */
  function stringToCents(str) {
    var s = String(str).trim();
    if (s === '') return null;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/^-?\s*L\.?\s*/i, function (x) { if (x.indexOf('-') >= 0) neg = !neg; return ''; });
    s = s.replace(/[,\s]/g, '');
    if (s.charAt(0) === '-') { neg = !neg; s = s.slice(1); }
    if (s.charAt(0) === '+') s = s.slice(1);
    if (/^\d+(\.\d+)?[eE][+-]?\d+$/.test(s)) return numberToCents((neg ? -1 : 1) * parseFloat(s));
    var mm = /^(\d*)(?:\.(\d*))?$/.exec(s);
    if (!mm || (mm[1] === '' && !mm[2])) return null;
    var ip = mm[1] || '0', fp = mm[2] || '';
    var digits = ip + fp;
    var c = digitsToInt_(digits, 2 - fp.length);
    return neg ? (c === 0 ? 0 : -c) : c;
  }

  /**
   * Clasifica e interpreta una celda tal como la devuelve getValues():
   * '' = blanco; número; cadena '#REF!' = error de fórmula; cadena numérica.
   * @return {{cls:string, cents:number, original:string}}
   */
  function parseCell(v) {
    if (v === null || v === undefined || v === '') return { cls: CLASES.BLANCO, cents: 0, original: '' };
    if (typeof v === 'number') {
      if (!isFinite(v)) return { cls: CLASES.INVALIDO, cents: 0, original: String(v) };
      var c = numberToCents(v);
      return { cls: classify_(v, c), cents: c, original: originalString(v) };
    }
    if (v instanceof Date) return { cls: CLASES.INVALIDO, cents: 0, original: String(v) };
    var s = String(v).trim();
    if (s === '') return { cls: CLASES.BLANCO, cents: 0, original: '' };
    if (/^#(REF!|VALUE!|DIV\/0!|N\/A|NAME\?|NUM!|NULL!|ERROR!)/i.test(s)) {
      return { cls: CLASES.ERROR_FORMULA, cents: 0, original: s };
    }
    var cs = stringToCents(s);
    if (cs === null) return { cls: CLASES.INVALIDO, cents: 0, original: s };
    var num = parseFloat(s.replace(/[^0-9eE.+-]/g, '')) || 0;
    return { cls: classify_(cs < 0 ? -1 : num, cs), cents: cs, original: s };
  }

  function classify_(raw, cents) {
    if (cents === 0) return raw === 0 ? CLASES.CERO : CLASES.RESIDUO;
    return cents < 0 ? CLASES.NEGATIVO : CLASES.NUMERO;
  }

  /** Representación original exacta (17 dígitos) para trazabilidad. */
  function originalString(n) {
    if (typeof n !== 'number') return String(n);
    return String(n); // JS ya produce la representación más corta que reconstruye el double
  }

  function add(a, b) {
    var r = a + b;
    if (!Number.isSafeInteger(r)) throw new Error('Suma fuera de rango seguro');
    return r;
  }

  function sum(arr) {
    var t = 0;
    for (var i = 0; i < arr.length; i++) t = add(t, arr[i] || 0);
    return t;
  }

  /** 'L 1,234,567.89' / '-L 1,234,567.89' */
  function format(cents, opts) {
    if (cents === null || cents === undefined || typeof cents !== 'number') return 'N/D';
    opts = opts || {};
    var neg = cents < 0;
    var a = Math.abs(cents);
    var ip = Math.floor(a / 100), dp = a % 100;
    var s = String(ip).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + (dp < 10 ? '0' : '') + dp;
    var pref = opts.sinSimbolo ? '' : 'L ';
    if (opts.signoExplicito && !neg && cents > 0) return '+' + pref + s;
    return (neg ? '-' : '') + pref + s;
  }

  /** Centavos → número con 2 decimales (para exportar como número). */
  function toNumber(cents) { return cents / 100; }

  /**
   * Cociente porcentual A/B×100 con reglas oficiales.
   * @return {{ok:boolean, value:(number|null), display:string, motivo:(string|null), advertencia:(string|null)}}
   */
  function ratioPct(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) {
      return { ok: false, value: null, display: 'N/D', motivo: 'Falta importe actual o base', advertencia: null };
    }
    if (b === 0) return { ok: false, value: null, display: 'N/D', motivo: 'Base cero: el porcentaje no está definido', advertencia: null };
    var v = (a / b) * 100;
    return {
      ok: true, value: v, display: formatPct(v), motivo: null,
      advertencia: b < 0 ? 'Base negativa: el porcentaje no se interpreta como cumplimiento' : null
    };
  }

  /** Variación interanual ((A−B)/B)×100 */
  function variationPct(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) {
      return { ok: false, value: null, display: 'N/D', motivo: 'Falta importe actual o base', advertencia: null };
    }
    if (b === 0) return { ok: false, value: null, display: 'N/D', motivo: 'Base cero: la variación no está definida', advertencia: null };
    var v = ((a - b) / b) * 100;
    return { ok: true, value: v, display: formatPct(v), motivo: null, advertencia: b < 0 ? 'Base negativa' : null };
  }

  /** Formato de porcentaje a 2 decimales con redondeo determinista. */
  function formatPct(v) {
    if (v === null || v === undefined || !isFinite(v)) return 'N/D';
    var c = numberToCents(v); // centésimas de punto porcentual
    return format(c, { sinSimbolo: true }) + '%';
  }

  return {
    CLASES: CLASES,
    numberToCents: numberToCents,
    stringToCents: stringToCents,
    parseCell: parseCell,
    add: add,
    sum: sum,
    format: format,
    toNumber: toNumber,
    ratioPct: ratioPct,
    variationPct: variationPct,
    formatPct: formatPct
  };
})();
