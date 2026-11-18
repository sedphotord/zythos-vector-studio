# CoverageNet: candidatos con minería de fallos

`train_hard.py` mide dónde falla el refinador de producción en 9.000 muestras sintéticas nuevas y en los iconos de entrenamiento, conserva el 30 % más difícil (error de borde, componentes/huecos, IoU) y afina dos candidatos repitiendo esos fallos. Las diez marcas no se usan para minar, entrenar ni elegir checkpoint. La validación difícil usa semillas distintas. Arquitectura sin cambios; CPU.

## Fallos de producción (muestras con topología distinta de la referencia, a 64 px)

Puntos 99,7 %, anillos 98,9 %, trazos y esquinas 95,3 %, texto manuscrito/serif 50,9 %, letras 48,2 %, separaciones estrechas 27,1 %. En Tabler solo 2,1 %. Parte de estos fallos ya está en la entrada degradada (piezas fundidas a baja resolución); no se midió cuánto.

## Resultado

| | Borde duro (validación) | IoU duro | Tabler MAE | Error SVG medio /255 | Chamfer | F-score borde | Nodos | Estructuras OK /30 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Producción | 0,2393 | 0,522 | 0,02160 | 3,9217 | 0,5321 | 0,9266 | 129,7 | 14 |
| hard-conservative | 0,2392 | 0,523 | 0,02160 | no evaluado | | | | |
| hard-structure | 0,2369 | 0,532 | 0,02174 | 3,9177 | 0,5294 | 0,9272 | 131,1 | 14 |

La topología de las muestras difíciles casi no cambia (100 % → 99,7 % con error). Las mejoras son del orden del 0,1–1 % y suben 1,4 nodos de media. **No sustituyen los pesos de producción.** La red de tres convoluciones no tiene capacidad para corregir la fusión de piezas densas; haría falta otra arquitectura o resolución de entrada.
