# Municipal revenue reporting and reconciliation

[Español](README.es.md)

**A prototype for answering a management question: how much revenue came in, which unit collected it, and which reporting cutoff does the figure represent?**

The idea for this prototype came from my time as Technical Director at Inversiones y Servicios Megaplatinum S. de R.L. (INSEMEP). Through the Proyecto de Modernización Delegada, the company managed municipal tax and fee collection for six operating units in San Pedro Sula. My role covered both technology and operations, so I knew the files supplied by Municipal Treasury and the municipal technology team, as well as the questions department heads needed those files to answer. I developed the prototype independently and did not present it to the company.

## Why one month could have two figures

The public-private project tracked collections across six operating units: **land registry, construction permits, improvement assessments, advertising and street furniture, personal tax, and arrears management**. Municipal Treasury and the municipal technology team supplied Excel reports. Asking for “April revenue” still left several things unresolved: which file had arrived, how much of the month it covered, whether it was a preliminary figure or a close, and which unit accounted for a discrepancy.

Power BI and Looker Studio were familiar options. I wanted to build a reporting product that a department head could use to inspect their unit, compare sources and produce a report without having to design a dashboard in a BI tool.

## Keeping a number traceable

The application preserves each source’s identity throughout import. Treasury and Power BI workbooks have separate parsers. Users can preview and approve an import, and the system keeps its versions. When an amount changes, a reviewer can trace it to a particular workbook and cutoff.

Calculations use integer cents. Generating a query captures its filters, source versions and results in a snapshot. If someone approves a newer workbook later, an export from the earlier query still reflects what the manager reviewed.

## A discrepancy you can reproduce

In the **fictional April 2026 dataset**, Treasury reports **L 8,400.00** and Power BI reports **L 8,568.00**. *Treasury minus BI* comes to **−L 168.00**. The land registry accounts for L 8.00 of the gap and advertising and street furniture accounts for L 48.00. The remaining units are visible in the same table. A reviewer can check dates, coverage and revisions before deciding whether an accounting figure needs correcting.

![April reconciliation with fictional Treasury and Power BI figures for each unit](docs/preview.png)

Run `node local.cjs` with Node.js 22 or later, or open `INICIAR.cmd` on Windows.

1. Open **Conciliación**, select April 2026 and click **Conciliar**.
2. In **Histórico de fuentes**, open **Detalle** on either report to inspect its months and amounts.
3. Open **Armar dashboard** and generate the management view for the same period.

**Development and scope.** I designed and developed the prototype with assistance from Claude. Codex assisted with the local portfolio edition, which retains all eight product sections and uses fictional data. The Apps Script source includes Excel import, batch processing and PDF/XLSX reports. Conversion and export through Google services require a test deployment.

<details>
<summary>Google deployment and test coverage</summary>

The local runner uses the Apps Script templates and server functions with in-memory storage. The Edge walkthrough covered eight sections, nine administration tabs, source previews, dashboard generation and reconciliation. Restart the process to restore the fixtures.

To test Excel conversion, PDF/XLSX exports and scheduled jobs, copy the scripts, HTML files and manifest from `apps-script/` into a private Apps Script project. Enable the advanced Drive v3 service, run `setup()` as owner and use an owner-only deployment. Optional identity tickets require a separate identity service. Workbook acceptance tests read their expected values from `ACEPTACION_ESPERADA_JSON`.

</details>
