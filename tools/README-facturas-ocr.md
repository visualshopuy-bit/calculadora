# Importar facturas con OCR

1. Crear una carpeta `facturas` en la raiz de la calculadora.
2. Poner ahi las facturas: `.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.tif` o `.tiff`.
3. Ejecutar:

```powershell
node tools/importar_facturas_ocr.mjs facturas outputs/facturas-import.csv
```

4. Revisar `outputs/facturas-import.csv`.
5. Abrir la calculadora y usar `Importar CSV facturas`.

El importador deja `flete_unitario` en `0` para cargarlo despues desde la calculadora.

Si el archivo es PDF, el script primero intenta leer texto directo. Si no encuentra articulos claros, convierte las paginas del PDF a imagen y usa OCR.

## Columnas generadas

- `nombre`
- `proveedor`
- `costo_unitario`
- `cantidad`
- `armado`
- `flete_unitario`
- `nota`

## Regla de armado

El script marca `armado = si` cuando el articulo parece un mueble, por ejemplo mesa, silla, rack, placard, biblioteca, escritorio, cama, ropero o modular.

Marca `armado = no` cuando parece sofa/sillon o electrodomestico, por ejemplo sofa, sillon, heladera, lavarropas, microondas, horno, cocina, freezer, aire acondicionado o TV.

Las listas se pueden ajustar en `tools/importar_facturas_ocr.mjs`, en `ARMADO_SI` y `ARMADO_NO`.

## Dudas del OCR

Si una foto no tiene lineas claras de productos, el script crea tambien `outputs/facturas-import-revisar.csv` con los archivos que conviene mirar a mano.

La primera vez puede demorar mas porque Tesseract prepara los datos de idioma.
