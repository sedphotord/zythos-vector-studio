# Procesamiento independiente por selección

**Documento histórico.** La selección manual descrita aquí fue retirada. El producto ahora detecta regiones y recompone la lámina automáticamente, conservando el resultado global cuando la alternativa no supera la validación. El estado vigente, las pruebas y sus límites están en [regiones automáticas](../automatic/README.md). Las medidas siguientes documentan el experimento anterior y no describen los controles actuales.

Se compararon Samsung, Oracle, Thomson Reuters, Citi, Dell, Zara, Colgate y Cartier con los mismos píxeles de `av_28077.webp`, procesando la lámina y cada recorte por separado. La referencia es el SVG de Vectorizer aportado por el usuario. Sus coordenadas de `logo-grid.ts` solo se usan en la prueba; el producto no reconoce marcas por nombre ni depende de esas coordenadas.

## Resultado y cambio de estrategia

El recorte estándar mejoraba tres de ocho casos y producía 2.739 nodos entre los ocho logos. Se descartó aplicar ese comportamiento a toda la lámina automáticamente. Se probó también una modificación de paleta por componentes: apenas cambió los resultados y añadió nodos en Colgate; no se incorporó.

El modo seleccionado mantiene la resolución nativa de las regiones de al menos 200 px dentro de los límites de memoria del restaurador. Esto conserva la evidencia original de bordes para las reconstrucciones de tinta plana, en lugar de volver a ampliar y suavizar la región antes de trazarlas. Las entradas menores siguen utilizando la restauración habitual. El modo general conserva su comportamiento anterior.

Con esta corrección regional:

| Logo | Error RGB frente a referencia, lámina | Error de región | Nodos de lámina | Nodos de región |
| --- | ---: | ---: | ---: | ---: |
| Samsung | 2,4256 | 1,0820 | 98 | 139 |
| Oracle | 2,3911 | 2,3106 | 136 | 145 |
| Thomson Reuters | 3,6770 | 1,2170 | 729 | 649 |
| Citi | 1,2928 | 1,2899 | 79 | 102 |
| Dell | 2,2945 | 2,4656 | 44 | 57 |
| Zara | 1,6157 | 1,0434 | 87 | 127 |
| Colgate | 4,5796 | 5,2744 | 96 | 118 |
| Cartier | 2,0560 | 1,5094 | 302 | 180 |

Media de error de estos ocho recortes: 2,54155 → 2,02403/255, reducción aproximada del 20,4 %. Mejoran seis de ocho casos. Nodos totales: 1.571 → 1.517, pero varias letras individuales siguen necesitando simplificación. Frente al recorte estándar descartado, el modo regional reduce los nodos aproximadamente un 44,6 %.

La prueba usa Logo Nítido, colores automáticos, suavizado 70, precisión 8, área mínima 8, ángulo 50, sin desenfoque, sin fondo y unión de capas. El selector conserva los parámetros que el usuario tenga activos; no cambia a Logo Nítido ni elimina el fondo por su cuenta.

Son medidas sobre esta muestra, con el mismo rasterizador; no son una garantía universal, ni una certificación de geometría o de igualdad con Vectorizer. Dell y Colgate siguen peores en este indicador respecto a la lámina. Por eso se ofrece selección explícita y retorno a la imagen completa; no se cambia automáticamente toda la lámina al resultado regional.

## Uso

1. Subir la imagen o lámina y esperar a que termine la carga.
2. Pulsar **Elegir un logo**.
3. Arrastrar un rectángulo dejando margen blanco, o escribir X, Y, ancho y alto en píxeles del original.
4. Pulsar **Vectorizar selección**. Se pueden ajustar parámetros y descargar ese logo.
5. **Imagen completa** restaura la lámina. **Elegir un logo** permite elegir otra región del original, incluso después de procesar una selección.

No hay división automática de todos los logos ni exportación de un lote en esta versión. La selección es independiente y reutiliza el original conservado; no encadena recortes sobre el resultado del recorte anterior.

Se conserva la imagen original decodificada hasta 24 millones de píxeles, para que recortar un logo de una lámina grande no use la vista reducida de 3200 px. Para imágenes mayores se utiliza la fuente de trabajo limitada. Las regiones grandes también respetan `artworkWorkingScale`. El original solo permanece en memoria de la sesión, sin subirlo a un servidor.

## Comprobaciones

- Banco habitual de 60 SVG y control de regresiones: mismos valores que antes del cambio.
- Muestras, transparencia, pico/pupila y blanco del ojo: pruebas pasan.
- Prueba DOM con carga de 4000×2000 reducida para el visor: la selección usa los píxeles y coordenadas del original.
- Arrastre con captura del puntero, límites de coordenadas, selección demasiado pequeña, cancelación y vuelta a imagen completa.
- Cambio de modo regional sobre la misma revisión de fuente invalida la caché; el anillo de una muestra sintética conserva su hueco y su pieza sólida.
- Compilación TypeScript/Vite.

El acceso visual al navegador sigue fallando al iniciar por el error de archivos del entorno. Se revisó la comparación renderizada de los logos; la interacción del selector se verificó con el HTML y `main.ts` en Happy DOM. Falta comprobar visualmente el selector en dispositivos reales.

## Reproducir

```powershell
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
node dev-tests/compare-local-regions.cjs C:/Users/Dell/Downloads/logos-reconstruido.svg
npm run build
```

`isolated-comparison.json` conserva las mediciones y `isolated-comparison.png` muestra original, lámina, región y referencia. El rasterizador nativo puede variar respecto al Canvas del navegador; mantener el mismo entorno en las comparaciones.
