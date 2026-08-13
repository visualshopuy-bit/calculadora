#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWorker } from "tesseract.js";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const execFileAsync = promisify(execFile);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"]);
const PDF_EXTS = new Set([".pdf"]);
const DEFAULT_INPUT = "facturas";
const DEFAULT_OUTPUT = path.join("outputs", "facturas-import.csv");
const DOLAR_A_PESOS = 42;

const ARMADO_SI = [
  "aparador", "biblioteca", "butaca", "cama", "comoda", "comodin", "consola",
  "desayunador", "despensero", "escritorio", "estanteria", "mesa", "modular",
  "mueble", "multiuso", "placard", "rack", "repisa", "ropero", "silla",
  "vajillero", "zapatero", "buffet", "comedor", "cristalero", "cucheta",
  "cajonera"
];

const ARMADO_NO = [
  "aire acondicionado", "anafe", "aspiradora", "batidora", "cafetera", "calefon",
  "cocina", "electrodomestico", "freezer", "heladera", "horno", "lavarropas",
  "licuadora", "microondas", "parlante", "secadora", "sillon", "sofa", "tv",
  "televisor", "tostadora", "ventilador"
];

const LINEAS_IGNORADAS = [
  "subtotal", "total", "iva", "rut", "r.u.t", "factura", "boleta", "credito",
  "debito", "descuento", "redondeo", "vendedor", "fecha", "direccion",
  "telefono", "moneda", "importe", "precio", "cantidad", "descripcion",
  "pagina", "solicitud de cotizacion", "uruguay", "http://", "https://",
  "terminos de pago"
];

function sinAcentos(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalizar(value) {
  return sinAcentos(value).toLowerCase();
}

function parseNumero(value) {
  const raw = String(value || "").replace(/[^\d,.-]/g, "");
  if (!raw) return 0;
  const hasComma = raw.includes(",");
  const hasDot = raw.includes(".");
  let clean = raw;
  if (hasComma && hasDot) {
    clean = raw.lastIndexOf(",") > raw.lastIndexOf(".")
      ? raw.replace(/\./g, "").replace(",", ".")
      : raw.replace(/,/g, "");
  } else if (hasComma) {
    clean = raw.replace(/\./g, "").replace(",", ".");
  }
  return Number(clean) || 0;
}

function moneyMatches(linea) {
  const matches = [...linea.matchAll(/(?:\$|U\$S|USD|UYU)?\s*-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?/gi)];
  return matches
    .map((match) => ({ text: match[0], value: parseNumero(match[0]), index: match.index || 0 }))
    .filter((entry) => entry.value > 0);
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function inferirProveedor(texto, archivo) {
  const lineas = texto.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const candidata = lineas.find((line) => {
    const n = normalizar(line);
    return line.length >= 4 && !LINEAS_IGNORADAS.some((word) => n.includes(word)) && !/\d{6,}/.test(line);
  });
  return (candidata || path.basename(archivo, path.extname(archivo))).slice(0, 80);
}

function inferirCantidad(linea, importes = []) {
  const start = linea.match(/^\s*(\d{1,3})(?:[,.]0+)?\s+[A-Za-z]/);
  if (start) return Math.max(1, Number(start[1]) || 1);
  const xQty = linea.match(/\bx\s*(\d{1,3})\b/i) || linea.match(/\b(\d{1,3})\s*(?:un|uni|unidad|unidades)\b/i);
  if (xQty) return Math.max(1, Number(xQty[1]) || 1);

  if (importes.length >= 2) {
    const possibleQty = importes[importes.length - 2].value;
    if (Number.isInteger(possibleQty) && possibleQty > 0 && possibleQty <= 99) return possibleQty;
  }

  return 1;
}

function limpiarNombre(linea) {
  return linea
    .replace(/(?:\$|U\$S|USD|UYU)?\s*-?\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?/gi, " ")
    .replace(/-?\d+(?:[.,]\d{1,2})/g, " ")
    .replace(/\b(cod|codigo|ref|sku|un|uni|unidad|unidades|x)\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "")
    .slice(0, 80);
}

function llevaArmado(nombre) {
  const n = normalizar(nombre);
  if (ARMADO_NO.some((word) => n.includes(word))) return false;
  if (ARMADO_SI.some((word) => n.includes(word))) return true;
  return false;
}

function extraerItems(texto, archivo) {
  const proveedor = inferirProveedor(texto, archivo);
  const lineas = texto.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const items = [];

  for (const linea of lineas) {
    const n = normalizar(linea);
    if (linea.length < 8) continue;
    if (LINEAS_IGNORADAS.some((word) => n.includes(word))) continue;
    if (!/[a-zA-ZáéíóúÁÉÍÓÚñÑ]/.test(linea)) continue;

    const importes = moneyMatches(linea);
    if (!importes.length) continue;

    const qty = inferirCantidad(linea, importes);
    const importeElegido = importes[importes.length - 1].value;
    const nombre = limpiarNombre(linea);
    if (nombre.length < 3) continue;

    items.push({
      nombre,
      proveedor,
      costo_unitario: Math.round((importeElegido / qty) * 100) / 100,
      cantidad: qty,
      armado: llevaArmado(nombre) ? "si" : "no",
      flete_unitario: 0,
      nota: `OCR: revisar contra ${path.basename(archivo)}`
    });
  }

  return items;
}

function limpiarDescripcionProducto(value) {
  return String(value || "")
    .replace(/^\s*\[[^\]]+\]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 80);
}

function extraerProductosSinCostoDesdeTextoPdf(texto, archivo) {
  const lineas = texto.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const productos = [];

  for (const linea of lineas) {
    const match = linea.match(/^\[[^\]]+\]\s+(.+?)(?:\s+\d{1,2}\/\d{1,2}\/\d{4})?\s+(\d+(?:[,.]\d+)?)\s*$/);
    if (!match) continue;
    const nombre = limpiarDescripcionProducto(match[1]);
    if (!nombre) continue;
    productos.push({
      archivo: path.basename(archivo),
      observacion: "Producto detectado, pero el PDF no trae costo/precio para importar",
      nombre,
      cantidad: Math.max(1, Math.floor(parseNumero(match[2]) || 1))
    });
  }

  return productos;
}

function tieneColumnaDeCosto(texto) {
  const n = normalizar(texto);
  return /\b(precio|importe|costo|unitario|subtotal|valor|monto)\b/.test(n);
}

async function listarFacturas(carpeta) {
  const entries = await fs.readdir(carpeta, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(carpeta, entry.name);
    const ext = path.extname(entry.name).toLowerCase();
    if (entry.isDirectory()) files.push(...await listarFacturas(fullPath));
    else if (IMAGE_EXTS.has(ext) || PDF_EXTS.has(ext)) files.push(fullPath);
  }
  return files;
}

async function extraerTextoPdf(pdfPath) {
  const data = new Uint8Array(await fs.readFile(pdfPath));
  const pdf = await getDocument({ data, disableWorker: true }).promise;
  const pages = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const lines = new Map();
    for (const item of content.items) {
      const y = Math.round((item.transform?.[5] || 0) / 3) * 3;
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push({
        x: item.transform?.[4] || 0,
        text: item.str || ""
      });
    }
    const pageLines = [...lines.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, parts]) => parts
        .sort((a, b) => a.x - b.x)
        .map((part) => part.text)
        .join(" ")
        .trim())
      .filter(Boolean);
    pages.push(pageLines.join("\n"));
  }

  return pages.join("\n");
}

async function extraerItemsPdfEstructurado(pdfPath) {
  const data = new Uint8Array(await fs.readFile(pdfPath));
  const pdf = await getDocument({ data, disableWorker: true }).promise;
  const items = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const lines = new Map();

    for (const item of content.items) {
      const text = String(item.str || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const y = Math.round((item.transform?.[5] || 0) / 3) * 3;
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push({
        x: item.transform?.[4] || 0,
        text
      });
    }

    let current = null;
    const orderedLines = [...lines.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([y, parts]) => ({
        y,
        parts: parts.sort((a, b) => a.x - b.x)
      }));

    for (const line of orderedLines) {
      const descParts = line.parts.filter((part) => part.x < 230).map((part) => part.text);
      const desc = descParts.join(" ").trim();
      const qtyText = line.parts.find((part) => part.x >= 235 && part.x < 295)?.text || "";
      const unitText = line.parts.find((part) => part.x >= 295 && part.x < 350)?.text || "";
      const startsProduct = /^\[[^\]]+\]\s+/.test(desc);

      if (startsProduct) {
        if (current && current.name && current.cost) items.push(current);
        current = {
          name: limpiarDescripcionProducto(desc),
          qty: Math.max(1, Math.floor(parseNumero(qtyText) || 1)),
          cost: parseNumero(unitText),
          lastY: line.y
        };
        continue;
      }

      if (!current) continue;

      const descIgnorada = LINEAS_IGNORADAS.some((word) => normalizar(desc).includes(word));
      if (desc && !descIgnorada && !qtyText && !unitText && line.y >= current.lastY - 24) {
        current.name = `${current.name} ${desc}`.replace(/\s{2,}/g, " ").trim().slice(0, 80);
        current.lastY = line.y;
        continue;
      }

      if (qtyText && !current.qty) current.qty = Math.max(1, Math.floor(parseNumero(qtyText) || 1));
      if (unitText && !current.cost) current.cost = parseNumero(unitText);
      current.lastY = line.y;
    }

    if (current && current.name && current.cost) items.push(current);
  }

  return items.map((item) => ({
    nombre: item.name,
    proveedor: "Visual Shop",
    costo_unitario: Math.round(item.cost * DOLAR_A_PESOS * 100) / 100,
    cantidad: item.qty || 1,
    armado: llevaArmado(item.name) ? "si" : "no",
    flete_unitario: 0,
    nota: `PDF: USD ${item.cost} x ${DOLAR_A_PESOS}. Revisar contra ${path.basename(pdfPath)}`
  }));
}

async function renderizarPdf(pdfPath, outputDir) {
  await fs.mkdir(outputDir, { recursive: true });
  const prefix = path.join(outputDir, path.basename(pdfPath, path.extname(pdfPath)));
  await execFileAsync("pdftoppm", ["-png", "-r", "220", pdfPath, prefix]);
  const dir = path.dirname(prefix);
  const base = path.basename(prefix);
  const rendered = await fs.readdir(dir);
  return rendered
    .filter((name) => name.startsWith(`${base}-`) && name.toLowerCase().endsWith(".png"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => path.join(dir, name));
}

async function main() {
  const inputDir = process.argv[2] || DEFAULT_INPUT;
  const outputFile = process.argv[3] || DEFAULT_OUTPUT;

  const facturas = await listarFacturas(inputDir).catch(() => []);
  if (!facturas.length) {
    console.log(`No encontre facturas en "${inputDir}". Formatos: pdf, jpg, png, webp, bmp, tif.`);
    process.exitCode = 1;
    return;
  }

  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  const tmpDir = path.join(path.dirname(outputFile), "_facturas_ocr_tmp");

  let worker = null;
  const getWorker = async () => {
    if (!worker) worker = await createWorker("spa+eng");
    return worker;
  };
  const filas = [];
  const revisiones = [];

  for (const factura of facturas) {
    console.log(`Leyendo ${factura}...`);
    try {
      const ext = path.extname(factura).toLowerCase();
      let items = [];

      if (PDF_EXTS.has(ext)) {
        items = await extraerItemsPdfEstructurado(factura).catch(() => []);
        if (items.length) {
          filas.push(...items);
          continue;
        }

        const textoPdf = await extraerTextoPdf(factura).catch(() => "");
        const productosSinCosto = extraerProductosSinCostoDesdeTextoPdf(textoPdf, factura);
        if (productosSinCosto.length && !tieneColumnaDeCosto(textoPdf)) {
          revisiones.push(...productosSinCosto);
          items = [];
        } else {
          items = extraerItems(textoPdf, factura);
        }

        if (!items.length) {
          if (productosSinCosto.length && !revisiones.some((row) => row.archivo === path.basename(factura))) {
            revisiones.push(...productosSinCosto);
          }
        }

        if (!items.length && !revisiones.some((row) => row.archivo === path.basename(factura))) {
          const pageDir = path.join(tmpDir, path.basename(factura, ext));
          const paginas = await renderizarPdf(factura, pageDir);
          for (const pagina of paginas) {
            const ocr = await getWorker();
            const result = await ocr.recognize(pagina);
            items.push(...extraerItems(result.data.text || "", factura));
          }
        }
      } else {
        const ocr = await getWorker();
        const result = await ocr.recognize(factura);
        items = extraerItems(result.data.text || "", factura);
      }

      if (!items.length) {
        if (!revisiones.some((row) => row.archivo === path.basename(factura))) {
          revisiones.push({
            archivo: path.basename(factura),
            observacion: "No se detectaron lineas claras de productos con costo",
            nombre: "",
            cantidad: ""
          });
        }
      }
      filas.push(...items);
    } catch (error) {
      revisiones.push({
        archivo: path.basename(factura),
        observacion: error.message || String(error),
        nombre: "",
        cantidad: ""
      });
    }
  }

  if (worker) await worker.terminate();
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});

  const headers = ["nombre", "proveedor", "costo_unitario", "cantidad", "armado", "flete_unitario", "nota"];
  const csv = [
    headers.map(csvCell).join(","),
    ...filas.map((row) => headers.map((header) => csvCell(row[header])).join(","))
  ].join("\n");
  await fs.writeFile(outputFile, csv, "utf8");

  if (revisiones.length) {
    const errorFile = outputFile.replace(/\.csv$/i, "-revisar.csv");
    const errorCsv = [
      ["archivo", "observacion", "nombre", "cantidad"].map(csvCell).join(","),
      ...revisiones.map((row) => [row.archivo, row.observacion, row.nombre, row.cantidad].map(csvCell).join(","))
    ].join("\n");
    await fs.writeFile(errorFile, errorCsv, "utf8");
    console.log(`Listo: ${filas.length} filas en ${outputFile}. Revisar dudas en ${errorFile}.`);
  } else {
    await fs.rm(outputFile.replace(/\.csv$/i, "-revisar.csv"), { force: true }).catch(() => {});
    console.log(`Listo: ${filas.length} filas en ${outputFile}.`);
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
