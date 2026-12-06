/**
 * Core_Text — normalización de textos para MAPEAR (el texto original se conserva
 * siempre en las observaciones).
 */
var TextNorm = (function () {
  'use strict';

  // Caracteres CP1252 0x80–0x9F → byte original
  var CP1252 = {
    '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86,
    '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C,
    'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
    '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B,
    'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F
  };

  /** Repara mojibake típico UTF-8 leído como CP1252/Latin-1 ("Ã“" → "Ó"). */
  function repairMojibake(s) {
    if (s === null || s === undefined) return '';
    s = String(s);
    if (!/[ÂÃ]/.test(s)) return s;
    var out = '', i = 0;
    while (i < s.length) {
      var ch = s.charAt(i);
      var code = s.charCodeAt(i);
      if ((code === 0xC2 || code === 0xC3) && i + 1 < s.length) {
        var nx = s.charAt(i + 1);
        var b2 = CP1252.hasOwnProperty(nx) ? CP1252[nx] : s.charCodeAt(i + 1);
        if (b2 >= 0x80 && b2 <= 0xBF) {
          out += String.fromCharCode(((code & 0x1F) << 6) | (b2 & 0x3F));
          i += 2;
          continue;
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  function stripDiacritics(s) {
    return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  /** Clave de comparación: sin mojibake, sin tildes, MAYÚSCULAS, alfanumérico. */
  function key(s) {
    var t = stripDiacritics(repairMojibake(s)).toUpperCase();
    t = t.replace(/\bX\b/g, ' POR ');          // "Contribucion x Mejoras"
    t = t.replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t;
  }

  /** Texto legible limpio (para mostrar) sin perder el original. */
  function clean(s) {
    return repairMojibake(s).replace(/\s+/g, ' ').trim();
  }

  /** Separa "1001 Bienes Inmuebles" → {code:'1001', label:'Bienes Inmuebles'} */
  function splitCodeLabel(s) {
    var t = clean(s);
    var m = /^(\d{2,6})\s+(.*)$/.exec(t);
    if (m) return { code: m[1], label: m[2] };
    return { code: null, label: t };
  }

  return { repairMojibake: repairMojibake, stripDiacritics: stripDiacritics, key: key, clean: clean, splitCodeLabel: splitCodeLabel };
})();
