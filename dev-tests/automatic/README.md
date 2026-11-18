# Regiones automáticas, escáner y caché de fondo

La selección manual fue retirada por petición del usuario. Una lámina compatible se analiza automáticamente, se prueban tratamientos locales y se recompone un único SVG con las dimensiones originales. El resultado global se conserva donde la alternativa local no supera las comprobaciones. No hay recortes por nombres de marca ni uso de las coordenadas del banco en producción.

## Funcionamiento y límites

- `regionDetection.ts` agrupa tinta mediante componentes y espacios en blanco. Está orientado a láminas de fondo claro o transparente, con separación suficiente. Devuelve respaldo global en entradas pequeñas, densas, oscuras o ambiguas. Las regiones son candidatas geométricas: pueden separar un texto de su símbolo o incluir un fragmento; no equivalen a un reconocimiento semántico perfecto de logos.
- `automaticVectorizer.ts` distingue paneles, tipografía, formas repetidas y conjuntos mixtos mediante diagnósticos geométricos. Conserva resolución local y reduce el filtro de área para patrones pequeños. Compara la alternativa con el raster original y el trazado global, midiendo error, piezas, huecos y nodos. Los trazados que cruzan límites se conservan globalmente.
- Los límites de curvas usan extremos reales de Bézier, no su polígono de control. La recomposición conserva orden de pintura, huecos, círculos, nodos y coordenadas. Un límite explícito de colores se aplica a toda la imagen.
- Fuente de carga: hasta 6000 px de lado y 16 millones de píxeles. El procesamiento global mantiene su límite de 3200 px/5,76 millones; las regiones parten de la fuente conservada. No se procesa toda la lámina a resolución máxima sin límite.
- El worker informa etapas reales y la región activa. La línea de barrido comunica actividad; no representa una lectura fila por fila del algoritmo. La barra solo cuenta regiones terminadas cuando se conoce el total. La opción de movimiento reducido detiene el barrido.
- Eliminar y restaurar fondo tienen mensajes propios. Se guardan hasta cuatro combinaciones de parámetros por fuente en memoria de la sesión. La primera ejecución de cada estado todavía se calcula; al alternar después se recupera su resultado. Cambiar imagen o IA invalida esa caché; cambios de parámetros pueden desplazar entradas antiguas. No persiste después de recargar la página.
- No se cambiaron pesos neuronales. La clasificación regional es determinista. El SVG de referencia se usa únicamente en la evaluación, nunca para tomar decisiones en producción.

## Prueba real: av_28077.webp

Entrada original de 5000 × 2813 px. Parámetros: Logo Nítido, colores automáticos, suavizado 70, precisión 8, área mínima 8, ángulo 50, sin desenfoque, sin fondo y unión de capas. Referencia: SVG aportado por el usuario, `C:/Users/Dell/Downloads/logos-reconstruido.svg`.

| Medida | Global anterior | Automático |
| --- | ---: | ---: |
| Nodos | 30.710 | 29.612 |
| Tamaño SVG, bytes | 949.559 | 920.686 |
| Error RGB medio de 64 marcas frente a referencia, sobre 255 | 3,88640 | 3,81659 |

Se detectaron 67 regiones candidatas y se aceptaron cinco tratamientos locales: Samsung, Heinz, Audi, Allianz y Santander. El resto conserva sus trazados globales. La media de error frente a la referencia baja aproximadamente 1,8 %; cuatro marcas mejoran, una empeora ligeramente y 59 mantienen el resultado. Santander pasa de 6,18119 a 6,25743: la selección contra el raster no garantiza una mejora contra la interpretación del competidor. No ocultar esa diferencia ni presentar este banco como igualdad con Vectorizer.

Tiempo observado de ejecución nativa por CPU: 57,9 s, incluyendo análisis y alternativas locales; depende de máquina y rasterizador. El coste de analizar una lámina grande sigue siendo un punto de mejora. Las cuatro páginas principales se revisaron en color y esquemas frente al SVG real. Persisten diferencias en letras pequeñas, metales y dibujos complejos; esta función no los resuelve por sí sola.

Las pruebas de 60 SVG independientes conservan los mismos resultados y pasan sus límites de regresión. Las muestras mantienen pico, pupila y anillo blanco del colibrí con/sin fondo. Las comprobaciones nuevas cubren recomposición no vacía, huecos, círculos sin duplicación DXF, PDF/EPS, paleta global explícita, cancelación, mensajes, regiones activas y caché de ambos fondos. La interacción se probó sobre HTML real con Happy DOM y Canvas nativo. La revisión visual de la interfaz en navegador sigue pendiente: su entorno de automatización no pudo iniciar por un error de archivos del kernel.

## Reproducir

```powershell
$env:RAYON_NUM_THREADS='2'
npm test
node dev-tests/check-automatic.cjs --sheet
node dev-tests/compare-automatic.cjs C:/Users/Dell/Downloads/logos-reconstruido.svg
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run build
```

`result.svg`, `result.png` y `stats.json` conservan la salida y decisiones. `detected.png/json` ilustran las regiones. `comparison-1.png` a `comparison-5.png` y `reference-comparison.json` comparan salida anterior, automática y esquemas de referencia. El grosor y color de los contornos del comparador son de diagnóstico, no atributos del SVG exportado. Las coordenadas conocidas de la lámina solo pertenecen al comparador de desarrollo.
