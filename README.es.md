# Control y conciliación de ingresos municipales

[English](README.md)

**Prototipo para responder una pregunta de gerencia: cuánto se recaudó, en qué unidad y según qué corte.**

La idea de este prototipo surgió durante mi etapa como Director Técnico de Inversiones y Servicios Megaplatinum S. de R.L. (INSEMEP). Como parte del Proyecto de Modernización Delegada, la empresa gestionaba la recaudación de impuestos y tasas municipales de San Pedro Sula para seis unidades operativas. Mi cargo abarcaba tecnología y operaciones, así que conocía tanto los archivos que enviaban Tesorería y Tecnología Municipal como las preguntas que las jefaturas necesitaban responder con ellos. Desarrollé el prototipo por iniciativa propia y no lo presenté a la empresa.

## Por qué había dos cifras para un mismo periodo

En el esquema público-privado del proyecto se daba seguimiento a la recaudación de seis unidades: **Catastro, Permisos de Construcción, Contribución por Mejoras, Publicidad y Mobiliario Urbano, Impuesto Personal y Gestión de la Mora**. Tesorería Municipal y Tecnología Municipal entregaban reportes en Excel. Para una jefatura, pedir «el ingreso de abril» todavía dejaba abiertas varias preguntas: qué archivo se recibió, hasta cuándo cubría, si era un avance o un cierre y qué unidad explicaba una diferencia.

Power BI y Looker Studio eran alternativas conocidas. Mi interés era desarrollar una herramienta propia que permitiera a una jefatura consultar su unidad, comparar fuentes y preparar un reporte sin tener que aprender a construir tableros en otra plataforma.

## La decisión de diseño

Conservé la identidad de cada fuente durante la importación. El reporte de Tesorería y el de Power BI tienen lectores distintos, pasan por previsualización y aprobación y mantienen sus versiones. Así, cuando cambia un importe, se puede volver al archivo y al corte que lo produjeron.

El sistema calcula en centavos enteros. Cuando alguien genera una consulta, conserva una instantánea de los filtros, las versiones y los resultados. Si después se aprueba otro archivo, el reporte asociado a la primera consulta sigue correspondiendo a las cifras que la jefatura revisó.

## Un ejemplo que puedes comprobar

En los **datos ficticios de abril de 2026**, Tesorería registra **L 8,400.00** y Power BI **L 8,568.00**. La diferencia *Tesorería menos BI* es **−L 168.00**. Catastro explica L 8.00 de esa diferencia y Publicidad y Mobiliario Urbano explica L 48.00. El usuario puede revisar las demás unidades y llegar al total. Una diferencia abre una revisión de fechas, cobertura o versiones; por sí sola no demuestra un error contable.

![Conciliación de abril con importes ficticios de Tesorería y Power BI por unidad](docs/preview.png)

Para reproducirlo, ejecuta `node local.cjs` con Node.js 22 o posterior, o abre `INICIAR.cmd` en Windows.

1. En **Conciliación**, selecciona abril de 2026 y pulsa **Conciliar**.
2. En **Histórico de fuentes**, abre **Detalle** en uno de los informes y revisa los meses e importes que contiene.
3. En **Armar dashboard**, genera la vista del periodo para pasar del análisis de la diferencia al reporte de gerencia.

**Desarrollo y alcance.** Diseñé y desarrollé el prototipo con asistencia de Claude. La edición local, preparada con ayuda de Codex, conserva las ocho secciones del producto y utiliza datos ficticios. El código de Apps Script incluye la importación de Excel, los trabajos por lotes y los reportes PDF/XLSX. La conversión y exportación mediante servicios de Google requieren una implementación de prueba.

<details>
<summary>Instalación en Google y alcance de las pruebas</summary>

La ejecución local utiliza las plantillas y las funciones de Apps Script con almacenamiento en memoria. En Edge se probaron las ocho secciones, las nueve pestañas de administración, el detalle de una fuente, la generación del dashboard y la conciliación. Reiniciar el proceso restaura los datos.

Para probar conversiones de Excel, exportaciones PDF/XLSX y disparadores, copia los scripts, HTML y `appsscript.json` de `apps-script/` a un proyecto privado, habilita Drive API v3 como servicio avanzado y ejecuta `setup()` como propietario. Usa una implementación de prueba **Solo yo**. El modo opcional de tickets requiere configurar su servicio de identidad. Las pruebas de aceptación de libros propios leen sus valores esperados de `ACEPTACION_ESPERADA_JSON`.

</details>
