# CoverageNet: segunda tanda de candidatos

Se entrenaron y evaluaron tres variantes de la red residual propia `CoverageNet`. No se cambió su arquitectura ni se entrenó ESRGAN. **Ningún candidato sustituye los pesos de producción.**

## Datos y procedimiento

- 6.000 ejemplos sintéticos de letras, serifas, puntos, anillos, esquinas, líneas y separaciones; 4.956 iconos de Tabler: **10.956 ejemplos de entrenamiento**. No son 10.956 logos nuevos descargados.
- Validación: 900 detalles y 871 iconos, con semillas distintas y familias de iconos separadas. Las dos fuentes manuscritas de OpenCV del nuevo grupo tipográfico solo aparecen en validación.
- Los diez logos del banco y el SVG aportado de Vectorizer no se usaron para entrenar ni seleccionar checkpoints.
- Tres épocas completas por candidato. Cada uno parte del checkpoint general estable, no de los otros candidatos. Se seleccionó su checkpoint con la validación de máscaras antes de evaluar sus SVG.
- Variantes: conservadora, equilibrada y estructural; diferentes tasas de aprendizaje y fuerzas de preservación de la respuesta anterior. Las dos últimas usan una señal suave de característica de Euler de conectividad 4. Esa señal no garantiza la topología del SVG.
- Ejecución CPU. Hubo una pausa por presión de memoria. La equilibrada se reanudó después de su primera época desde el checkpoint guardado, con optimizador nuevo; está registrado en sus métricas. Se simplificó algebraicamente el cálculo de Euler y se verificó la equivalencia de valores y gradientes.
- Licencia y versión de Tabler: MIT, 3.49.0. Letras sintéticas con trazos de fuentes Hershey de OpenCV; sin archivos de tipografías comerciales ni imágenes del competidor como datos de entrenamiento.

## Validación de máscaras

El error de borde base en el nuevo conjunto de detalles es 0,186658. Los mejores checkpoints según el criterio del script fueron:

| Candidato | Época elegida | Error de borde en detalles | IoU en detalles | IoU en Tabler |
| --- | ---: | ---: | ---: | ---: |
| Conservador | 2 | 0,186562 | 0,754954 | 0,956982 |
| Equilibrado | 3 | 0,185701 | 0,756030 | 0,956969 |
| Estructural | 3 | 0,186246 | 0,755449 | 0,956991 |

La mejor reducción de error de borde es aproximadamente 0,51 %. No es un porcentaje de mejora del SVG ni de cercanía a Vectorizer. No comparar directamente este conjunto ampliado con el antiguo conjunto de 450 detalles.

## SVG final: 180 ejecuciones

Cada variante se probó con diez marcas, tres resoluciones y refinador activado/desactivado: 60 ejecuciones por candidato, 180 en total. El selector del refinador mantiene su dominio limitado: solicitarlo no implica que se active en todas las entradas. La tabla resume las 30 solicitudes con refinador por candidato, incluidas las que el selector descarta.

| Pesos | Error medio RGB /255 | Nodos medios | Estructuras coincidentes en los tres umbrales /30 |
| --- | ---: | ---: | ---: |
| Producción | 3,921699 | 129,70 | 14 |
| Conservador | 3,916219 | 129,83 | 13 |
| Equilibrado | 3,923134 | 131,77 | 14 |
| Estructural | 3,931255 | 129,97 | 14 |

Los controles sin refinador dieron el mismo resultado en los tres experimentos. La comparación usa Canvas nativo y Resvg, no una sesión del navegador. Se inspeccionaron las tres láminas de rellenos, contornos y nodos generadas.

Motivos de descarte:

- **Conservador:** mejora media pequeña, aumento de nodos y un diagnóstico de huecos antes correcto que empeora en Samsung a 80 px, en el umbral 208. Esto es un diagnóstico raster, no una certificación de un agujero vectorial nuevo.
- **Equilibrado:** error medio y nodos mayores; Dell a 48 px pasa de 2,1661 a 2,3586 de error.
- **Estructural:** error medio y nodos mayores; empeoran Adidas y Audi a 48 px más de 0,15/255.

Los criterios de promoción se fijaron antes de leer los resultados: al menos 0,5 % de mejora del error medio SVG, sin aumentar nodos medios, sin perder estructuras antes correctas y sin regresiones individuales superiores a 0,15/255. Ninguno los cumple. No se ajustaron esos límites para aprobar un candidato.

Conclusión: esta tanda aporta nuevos checkpoints y evidencia, pero no una mejora general aprobada. No se alteró `src/engine/coverageWeights.json` ni se desplegaron pesos nuevos. Una siguiente investigación puede comparar mayor contexto/capacidad de red y mejoras de reconstrucción geométrica; este experimento no permite atribuir todos los fallos a una única causa.

## Archivos

- `metrics.json`: entrenamiento y validación de las tres variantes.
- Cada subcarpeta: checkpoint `.pt`, pesos JSON exportados, métricas y lámina de nodos.
- `svg-comparison.json`: decisión de promoción con razones y regresiones individuales.
- Los pesos exportados incluyen su hash en el JSON de evaluación para identificar el candidato probado.

## Repetir

Desde la raíz, usando el cache preparado según `CONTINUIDAD_IA.md`:

```powershell
python -B dev-tests/edge-training/check_training_geometry.py
python -B dev-tests/edge-training/train_candidates.py C:/Users/Dell/AppData/Local/Temp/zythos-edge-training dev-tests/edge-training/coverage-refiner.pt dev-tests/edge-training/next-experiment --epochs 3
```

Usar una carpeta nueva para otro experimento; `--resume` continúa checkpoints existentes con optimizador nuevo. Para cada variante, exportar y evaluar sin sobrescribir producción:

```powershell
python -B dev-tests/edge-training/export_weights.py dev-tests/edge-training/candidates-v2/conservative/coverage-refiner.pt dev-tests/edge-training/candidates-v2/conservative/weights.json
node dev-tests/benchmark-structure.cjs . dev-tests/edge-training/candidates-v2/conservative/svg-metrics.json dev-tests/edge-training/candidates-v2/conservative/weights.json
```

Repetir los dos últimos comandos con `balanced` y `structure`, y después:

```powershell
node dev-tests/edge-training/compare_candidates.cjs dev-tests/edge-training/candidates-v2
npm test
npm run build
```
