# Prueba de bordes en marcas públicas

Usé diez siluetas de [Simple Icons 16.38.0](https://github.com/simple-icons/simple-icons), independientes de los iconos de entrenamiento de Tabler. Rastericé cada SVG a 192 px para tener una referencia y generé entradas de 32, 48 y 80 px con desenfoque y compresión JPEG. El banco compara las salidas SVG sobre blanco con esa referencia. Los diseños son reales y la degradación es controlada. La prueba no mide logos multicolor, fotografías, degradados ni imágenes animadas.

## Resultado

En la primera prueba ejecuté 90 vectorizaciones, tres versiones de cada entrada. Los pesos redujeron el error medio de cobertura del borde frente al reescalado bicúbico en 26 de 30 casos, pero el SVG final empeoró en algunos casos a 32 px. Por ejemplo, Dell subió de 9,28 a 13,43 al procesar el raster con los pesos.

En la prueba integrada, mantuve el perfil Logo nítido a precisión 8 en el control y usé el refinador con precisión 6 en la variante. A 48 y 80 px, los 20 SVG redujeron el error. El promedio bajó de 3,05 a 2,12 en una escala de 0 a 255. Diecisiete SVG añadieron nodos, por eso el refinador se ofrece como opción.

| Marca a 48 px | Error original | Error con la variante | Nodos antes | Nodos con la variante |
| --- | ---: | ---: | ---: | ---: |
| Adidas | 1,66 | 0,87 | 70 | 97 |
| Audi | 5,79 | 3,19 | 316 | 154 |
| Coca-Cola | 10,84 | 7,74 | 311 | 293 |
| Dell | 3,50 | 2,20 | 92 | 132 |
| FedEx | 5,46 | 4,33 | 163 | 201 |
| GitHub | 2,11 | 1,64 | 68 | 120 |
| IKEA | 4,72 | 3,28 | 159 | 199 |
| Intel | 2,70 | 2,15 | 112 | 147 |
| Nike | 0,78 | 0,72 | 57 | 67 |
| Samsung | 5,80 | 3,01 | 288 | 165 |

Envié los mismos PNG públicos de Audi, Dell y Coca-Cola a [Vectorizer.AI](https://vectorizer.ai/). En su vista de contornos pude inspeccionar las uniones de los cuatro aros, el anillo y las letras de Dell y los remates de Coca-Cola. La opción de descarga solicitó una suscripción. Los números de la tabla miden Zythos contra el diseño de referencia y no incluyen resultados de Vectorizer.AI.

## Repetir las pruebas

Tras el ajuste de contornos, repetí los mismos 20 pares con el refinador. El total de nodos de la variante bajó de 3.913 a 3.791 y el error medio fue 2,116, frente a 3,049 del control, con mejora en los 20 casos. Aun así, el control generó 3.411 nodos y el refinador sigue siendo opcional. En Samsung ovalado y Shell a 48 y 80 px, el selector activó el motor geométrico para las entradas en color y conservó el resultado del control.

```powershell
$cache = Join-Path $env:TEMP 'zythos-brand-benchmark'
npm install --prefix $cache simple-icons@16.38.0 @resvg/resvg-js@2.6.2
node dev-tests/edge-training/brand-fixtures.mjs $cache dev-tests/edge-training/brands
python -B dev-tests/edge-training/evaluate_brands.py dev-tests/edge-training/brands dev-tests/edge-training
```

[Abrir la comparación de SVG](http://127.0.0.1:5173/dev-tests/harness.html?fixtures=brands&ext=png&fit=6&set=adidas,audi,cocacola,dell,fedex,github,ikea,intel,nike,samsung&sizes=48,48runtime,80,80runtime)

## Entrenamiento para trazos finos

El SVG de Vectorizer.AI sirvió como referencia visual para identificar serifas, huecos estrechos y puntos pequeños. Para el entrenamiento usé 2.100 máscaras sintéticas de esos detalles y 1.800 iconos de Tabler. Reservé 450 máscaras de detalle y 871 iconos para validación. La segunda ronda mantuvo las predicciones de los pesos anteriores como referencia adicional en la parte general del entrenamiento.

En la época 5, el error de borde de detalle pasó de 0,17541 a 0,17034 y la coincidencia de máscaras pasó de 79,53 % a 79,99 %. En Tabler, la coincidencia pasó de 95,702 % a 95,693 %. Los diez logos públicos se reservaron para probar la generación de SVG. [Métricas de entrenamiento](detail-candidate/metrics.json)

En los 20 SVG reservados, la variante bajó el error medio de 2,070 a 2,033 y mejoró 13 casos. El promedio de nodos subió de 189,55 a 192,75 y Adidas a 48 px empeoró de 0,86 a 1,05. Probé además un promedio al 50 % de ambos juegos de pesos. Mejoró 12 casos y dio un error medio de 2,060 con 192,25 nodos. La web conserva los pesos anteriores. Los resultados SVG se midieron en el mismo motor con Canvas nativo y el mismo rasterizador, y el modelo sigue restringido a sus entradas monocromas de 48–80 px. [SVG con pesos nuevos](detail-candidate/brand-svg-metrics.json) · [SVG con mezcla de pesos](detail-candidate/brand-svg-blend-metrics.json)

### Prueba de separación de tintas

Probé los pesos nuevos en máscaras por tinta con paletas fijas del Samsung ovalado y Shell a 48 y 80 px. Frente al reescalado bicúbico, el error del SVG subió en los cuatro casos: Samsung de 5,851 a 6,218 y de 11,039 a 11,131, y Shell de 3,681 a 4,108 y de 24,270 a 24,471. Se mantuvo el motor de producción. El banco de pruebas reproduce la separación de tintas y el trazado por separado.

```powershell
$cache = Join-Path $env:TEMP 'zythos-edge-training'
$color = Join-Path $cache 'color-fixtures'
python -B dev-tests/edge-training/evaluate_color_masks.py av_28077.webp dev-tests/edge-training/detail-candidate/coverage-refiner.pt $color
node dev-tests/edge-training/bench-weights.cjs $cache $color --color
```

```powershell
$cache = Join-Path $env:TEMP 'zythos-edge-training'
npm install --prefix $cache @napi-rs/canvas @resvg/resvg-js@2.6.2
python -B dev-tests/edge-training/train_details.py $cache dev-tests/edge-training/coverage-refiner.pt dev-tests/edge-training/detail-candidate --epochs 5
$weights = Join-Path $cache 'detail-candidate.json'
python -B dev-tests/edge-training/export_weights.py dev-tests/edge-training/detail-candidate/coverage-refiner.pt $weights
node dev-tests/edge-training/bench-weights.cjs $cache $weights
```
