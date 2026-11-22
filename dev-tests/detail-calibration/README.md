# Regresión de detalles y JPEG compactos

- `cursor-source.jpg`: archivo `descarga.jpg` proporcionado por el usuario; 188 × 177 px. Se usa como entrada raster, sin un SVG de sustitución ni una plantilla por marca.
- `unchanged.json`: SHA-256 de siete SVG completos generados por el motor clásico de `d12742c30b33ce5372d64771741af66d42bf574c`, con las muestras y estados de fondo indicados. Se excluye únicamente el colibrí sin fondo, que es el fallo corregido. No sustituir estas referencias para admitir una regresión.
- `check-detail-calibration.cjs` también genera composiciones independientes y sus JPEG a calidad 70/90 para verificar contraformas, trazos y puntos; comprueba explícitamente que un círculo no se convierta en polígono.

Los PNG/SVG de comparación y los informes locales de este directorio son artefactos diagnósticos. Las pruebas de CI solo necesitan el JPEG y los hashes de referencia. El resultado de Vectorizer.AI se inspeccionó visualmente en su modo Outlines; su SVG no se descargó ni se utilizó como dato de entrenamiento.

Segunda calibración: el mismo JPEG se comprueba con y sin fondo, con sus grises y contraformas; un caso sintético independiente cubre el consenso de letras repetidas sin sustituir figuras diferentes. En desarrollo se puede abrir `/?test=cursor&preset=logo` para recorrer la carga/worker/caché reales. Esa entrada se elimina del bundle de producción.

## Revisión de terminales y curvas — 22/11/2026

`node dev-tests/render-compact-refinement.cjs` compara el mismo JPEG con la revisión `97dc31f` y el árbol actual. Genera `cursor-v3-comparison.png`, los dos SVG y medidas; incluye nodos reales en los esquemas. Con fondo: 133 → 123 nodos, 13 trazos y cuatro colores. Las elipses de O y los terminales de U tienen regresiones explícitas. Esto no equivale a paridad con Vectorizer.

`node dev-tests/check-compact-curves.cjs` usa trazos vectoriales propios con extremos planos y semicirculares, a tres escalas y dos orientaciones. Ninguna salida de Vectorizer se utiliza como objetivo de entrenamiento o plantilla.

## Referencia de contornos y cubo — 22/11/2026

`node dev-tests/render-compact-refinement.cjs 58018c3 v4` congela vectorizador y helpers de la versión anterior y genera `cursor-v4-comparison.png` y sus SVG/medidas. El ajuste estructural conserva los cuatro colores y 13 trazos, con 105 nodos. Se verifican seis lados exteriores, cuatro en el recorte, tres en la cara clara y una punta compartida exacta. `check-compact-primitives.cjs` añade vectores independientes rotados/invertidos, extremos redondos, óvalos y separadores estrechos para cubrir rechazos.
