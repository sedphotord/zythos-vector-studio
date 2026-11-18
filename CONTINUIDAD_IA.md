# Zythos: continuidad tras restaurar la versión anterior

## Estado vigente — 18 de noviembre de 2026

El usuario indicó que los resultados empeoraron y pidió volver a cómo estaba la web a las 8:00 p. m. del 17 de noviembre de 2026, zona America/La_Paz (UTC−04:00).

La última versión guardada antes de esa hora es `5b8ec9fb1b7869cb55ebc010048176e4b72aca20`, del 17/11 a las 19:51:37. Se restauraron exactamente sus 34 archivos de producto (`src`, `public`, `index.html`, `tsconfig.json`, `vite.config.ts`) y se comprobaron sus dependencias de ejecución. Las dependencias de desarrollo posteriores se conservan para verificar la recuperación.

Esto es una restauración histórica solicitada, no una nueva mejora de calidad. No reintroducir el análisis por logo ni los ajustes posteriores como predeterminados sin una comparación revisable y autorización del usuario.

## Qué se preservó

- Historial completo: no se reescribieron commits ni se hizo push forzado.
- Rama local `archive/refinement-before-restore-2026-11-18`, que apunta a `5e7be9910e72211a9c490f7179ea5b91c672f42f`, el estado anterior a esta restauración.
- Los experimentos, candidatos y mediciones de entrenamiento siguen en el historial y en las carpetas de desarrollo. No se borraron los datasets.
- El documento de continuidad anterior se puede recuperar con `git show archive/refinement-before-restore-2026-11-18:CONTINUIDAD_IA.md`. Sus descripciones del producto son históricas y no describen esta versión restaurada.

## Comportamiento de esta versión

- Procesamiento de la imagen completa, sin selección manual ni análisis automático independiente por logo.
- Motor, restaurador, trazador, paleta, fronteras, presets y pesos exactamente como en la revisión de las 19:51.
- Se conservan la marca Zythos, favicon corregido, sidebar, menú de descarga y formatos que ya existían a esa hora.
- También vuelve la interfaz de carga de aquella versión: no hay escáner ni caché de resultados completos añadidos posteriormente. No afirmar que se conservaron esas funciones.
- Las correcciones de fondo/carga de las 20:37 tampoco forman parte de esta restauración exacta. El colibrí con su preset recomendado se verifica; no afirmar que la eliminación de fondo conserva su pico/pupila/anillo blanco en todos los tamaños.
- No se entrenaron ni sustituyeron pesos durante esta restauración. `CoverageNet` sigue siendo el refinador pequeño propio del proyecto; no es una red semántica general de marcas.

## Verificaciones aplicables

```powershell
$env:RAYON_NUM_THREADS='2'
npm ci
npm test
npm run build
# Opcional: prueba con la lámina original; requiere av_28077.webp en la raíz.
node dev-tests/check-restored-samples.cjs . --sheet
```

`npm test` comprueba:

1. Identidad de los 34 archivos de producto y dependencias de ejecución con la revisión solicitada, mediante hashes SHA-256. Solo se normalizan saltos de línea en texto para admitir Windows/Linux. El manifiesto es `dev-tests/restored-release/source-manifest.json`; no necesita descargar el historial completo en CI.
2. Las cuatro muestras y los 40 posicionamientos del menú de descarga, usando los criterios que existían en la revisión restaurada. `check-restored-samples.cjs` adapta únicamente rutas de salida/defaults y añade la ejecución opcional de la lámina.

Las imágenes de comprobación se escriben en la carpeta temporal del sistema: `zythos-restored-samples.png` y, con `--sheet`, `zythos-restored-release/av_28077.png`, `.svg` y `.json`.

Verificación local de esta restauración: identidad de producto correcta, cuatro muestras y 40 posiciones del menú correctas, compilación TypeScript/Vite correcta. La lámina real `av_28077.webp` se procesó completa con Logo Nítido y la misma reducción que usa la carga histórica (3200 × 1800): 2160 trazados, 30.051 nodos, 48 colores, 893.115 bytes de SVG, 48,5 s en el entorno nativo observado. Se revisaron las imágenes renderizadas; copias de la lámina, las muestras y sus estadísticas están en `dev-tests/restored-release/`. Esto verifica ejecución de la versión recuperada, no una mejora frente a Vectorizer ni una prueba visual en navegador real.

Las pruebas posteriores de regiones, cancelación, topología y refinadores siguen como material experimental, pero no se incluyen en `npm test` porque verifican funciones posteriores retiradas. Tampoco se aplica el presupuesto del benchmark posterior como criterio de esta recuperación histórica. No se relajaron sus umbrales ni se sobrescribieron sus referencias para fingir que pasan. Si se retoman mejoras, comparar de nuevo contra esta base y validar estructura, calidad y tiempo antes de activarlas.

GitHub Actions ejecuta identidad, muestras y compilación. Un resultado correcto prueba la restauración y funcionamiento cubierto, no perfección ni equivalencia con Vectorizer.AI.

## Repositorio y publicación

- Carpeta: `C:/Users/Dell/Downloads/zythoscodex`.
- GitHub privado: `https://github.com/sedphotord/zythos-vector-studio`, rama `main`.
- Producción: `https://zythos.vercel.app`.
- Equipo Vercel: `willksoft`, ID `team_eKsWFs5njxrH6T1PlAVHwQlp`.
- Proyecto: `zythos-vector-studio`, ID `prj_YDaTtzX3z9bH885wKz52FL7wJE9k`.
- La conexión Git de Vercel funciona: un push a main publica automáticamente. Probar antes de subir y comprobar después el SHA desplegado, estado READY y recursos del dominio principal. GitHub Actions no bloquea automáticamente la publicación.
- La recuperación se publica como un commit nuevo encima del historial, sin alterar la autoría de los commits previos.

## Próximos cambios

Primero confirmar con el usuario la base visual recuperada. Mantener los experimentos fuera de la versión principal hasta tener evidencia visual y numérica por casos, incluidos logos que antes estaban correctos. Una media mejor no justifica empeorar casos visibles. No prometer perfección universal, un porcentaje de cercanía a Vectorizer ni que más entrenamiento resolverá por sí solo los defectos geométricos.
