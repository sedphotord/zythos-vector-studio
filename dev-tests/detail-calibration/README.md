# Regresión de detalles y JPEG compactos

- `cursor-source.jpg`: archivo `descarga.jpg` proporcionado por el usuario; 188 × 177 px. Se usa como entrada raster, sin un SVG de sustitución ni una plantilla por marca.
- `unchanged.json`: SHA-256 de siete SVG completos generados por el motor clásico de `d12742c30b33ce5372d64771741af66d42bf574c`, con las muestras y estados de fondo indicados. Se excluye únicamente el colibrí sin fondo, que es el fallo corregido. No sustituir estas referencias para admitir una regresión.
- `check-detail-calibration.cjs` también genera composiciones independientes y sus JPEG a calidad 70/90 para verificar contraformas, trazos y puntos; comprueba explícitamente que un círculo no se convierta en polígono.

Los PNG/SVG de comparación y los informes locales de este directorio son artefactos diagnósticos. Las pruebas de CI solo necesitan el JPEG y los hashes de referencia. El resultado de Vectorizer.AI se inspeccionó visualmente en su modo Outlines; su SVG no se descargó ni se utilizó como dato de entrenamiento.
