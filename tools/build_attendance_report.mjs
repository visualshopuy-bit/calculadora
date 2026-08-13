import fs from "node:fs/promises";
import path from "node:path";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const inputJson = process.argv[2];
const outputDir = process.argv[3] || "outputs";
if (!inputJson) {
  throw new Error("Usage: node build_attendance_report.mjs report.json outputDir");
}

const report = JSON.parse(await fs.readFile(inputJson, "utf8"));
await fs.mkdir(outputDir, { recursive: true });

const workbook = Workbook.create();

function colName(n) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function writeTable(sheet, startRow, startCol, rows, name) {
  if (!rows.length) {
    return null;
  }
  const headers = Object.keys(rows[0]);
  const matrix = [headers, ...rows.map((row) => headers.map((h) => row[h]))];
  const range = sheet.getRangeByIndexes(startRow, startCol, matrix.length, headers.length);
  range.values = matrix;
  range.format.autofitColumns();
  range.format.autofitRows();
  const start = `${colName(startCol + 1)}${startRow + 1}`;
  const end = `${colName(startCol + headers.length)}${startRow + matrix.length}`;
  const table = sheet.tables.add(`${start}:${end}`, true, name);
  table.showFilterButton = true;
  table.style = "TableStyleMedium2";
  return { table, headers, range };
}

function title(sheet, text, width) {
  const endCol = colName(width);
  const range = sheet.getRange(`A1:${endCol}1`);
  range.merge();
  range.values = [[text]];
  range.format = {
    fill: "#1F4E79",
    font: { bold: true, color: "#FFFFFF", size: 14 },
    horizontalAlignment: "Left",
  };
  range.format.rowHeight = 28;
}

const summary = workbook.worksheets.add("Resumen");
summary.showGridLines = false;
title(summary, "Resumen de asistencia - julio 2026", 7);
const summaryRows = report.summary.map((r) => ({
  ID: r.ID,
  Nombre: r.Nombre,
  "Minutos tarde": r["Total minutos tarde"],
  "Horas tarde": Math.round((r["Total minutos tarde"] / 60) * 100) / 100,
  "Minutos extra": r["Total minutos extra"],
  "Horas extra": Math.round((r["Total minutos extra"] / 60) * 100) / 100,
  "Marcas faltantes": r["Marcas faltantes"],
  "Marcas a revisar": r["Marcas a revisar"],
  "Entradas fuera ventana": r["Entradas fuera de ventana"],
}));
writeTable(summary, 2, 0, summaryRows, "TablaResumen");
summary.freezePanes.freezeRows(3);
summary.getRange("C:D").format.numberFormat = "#,##0.00";
summary.getRange("E:F").format.numberFormat = "#,##0.00";

const detail = workbook.worksheets.add("Detalle");
detail.showGridLines = false;
title(detail, "Detalle por marca esperada", 10);
writeTable(detail, 2, 0, report.detail, "TablaDetalle");
detail.freezePanes.freezeRows(3);
detail.getRange("I:J").format.numberFormat = "#,##0";

const raw = workbook.worksheets.add("Marcas crudas");
raw.showGridLines = false;
title(raw, "Marcas importadas de los reportes", 4);
writeTable(raw, 2, 0, report.raw, "TablaMarcas");
raw.freezePanes.freezeRows(3);

const rules = workbook.worksheets.add("Reglas");
rules.showGridLines = false;
title(rules, "Pauta aplicada", 2);
rules.getRangeByIndexes(2, 0, 1, 2).values = [["Concepto", "Regla"]];
rules.getRangeByIndexes(3, 0, report.rules.length, 2).values = report.rules;
const rulesRange = rules.getRangeByIndexes(2, 0, report.rules.length + 1, 2);
rulesRange.format.autofitColumns();
rulesRange.format.borders = { preset: "all", style: "thin", color: "#D9E2F3" };
rules.getRange("A3:B3").format = { fill: "#EAF2F8", font: { bold: true } };

for (const sheet of [summary, detail, raw, rules]) {
  const used = sheet.getUsedRange();
  used.format.font = { name: "Calibri", size: 11 };
  used.format.autofitColumns();
}

const preview = await workbook.render({
  sheetName: "Resumen",
  autoCrop: "all",
  scale: 1,
  format: "png",
});
await fs.writeFile(path.join(outputDir, "resumen_preview.png"), new Uint8Array(await preview.arrayBuffer()));

const check = await workbook.inspect({
  kind: "table",
  sheetId: "Resumen",
  range: "A1:H25",
  tableMaxRows: 25,
  tableMaxCols: 10,
  maxChars: 4000,
});
console.log(check.ndjson);

const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A",
  options: { useRegex: true, maxResults: 100 },
  summary: "formula error scan",
});
console.log(errors.ndjson);

const output = await SpreadsheetFile.exportXlsx(workbook);
const outputPath = path.join(outputDir, "reporte_asistencia_julio_2026.xlsx");
await output.save(outputPath);
console.log(JSON.stringify({ outputPath }));
