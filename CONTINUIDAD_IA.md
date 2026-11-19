# Zythos: continuidad de la versión recuperada

## Estado vigente — 18 de noviembre de 2026

El usuario aclaró que había comparado imágenes de distinta calidad y pidió recuperar todos los cambios anteriores a la conversación de hoy, **excepto el análisis independiente por logos**.

Se recuperó el producto de `5e7be9910e72211a9c490f7179ea5b91c672f42f`, del 18/11/2026 a las 00:41:36 (America/La_Paz), estado que existía antes de la restauración histórica y de las investigaciones de hoy. Esa revisión ya procesa la imagen completa, sin división por logos. No se aplican a producción los controles de diagnóstico ni los motores reconstruidos durante la auditoría.

## Funciones recuperadas

- Motor completo y pesos de la revisión indicada, restaurador, paletas, tipografías, primitivas y protección estructural que ya existían en ella.
- Procesamiento de la imagen completa mediante `src/engine/cachedVectorizer.ts`; no hay `automaticVectorizer.ts`, `regionDetection.ts`, selector manual ni recomposición por logos.
- Escáner de actividad sobre la imagen actual y mensajes de etapas reales: colores, fondo, contornos y ajuste. No hay recuadros ni contador de logos.
- Mensajes de «Eliminando fondo» y «Restaurando fondo».
- Caché en memoria de cuatro variantes por fuente/IA. Cada estado del fondo se calcula una primera vez y después se reutiliza al alternar. Cambiar fuente o IA la invalida; muchas combinaciones pueden desplazar resultados. No persiste al recargar la página.
- Carga coordinada de imágenes, ocultación de resultados anteriores e invalidación de trabajos obsoletos.
- Correcciones de pico, pupila y blanco interior del colibrí al quitar el fondo en modo ilustración.
- Zythos, favicon transparente, sidebar, descargas SVG/PDF/EPS/DXF/PNG y opciones de Illustrator mediante PDF y CorelDRAW mediante SVG; zoom hasta 2000 %.
- Ajuste de tonos grises de cromados de la revisión recuperada. `jointRepeats` y `generalSharedBoundaries` conservan su comportamiento opcional; no activarlos por defecto solo porque sus módulos existen.

No se cambiaron los pesos por candidatos experimentales ni se inició entrenamiento. No presentar los controles de precisión/tolerancia de la auditoría como correcciones publicadas.

## Pruebas vigentes

```powershell
$env:RAYON_NUM_THREADS='2'
npm ci
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run build
```

`npm test` vuelve a ejecutar el conjunto completo de métricas de bordes, fronteras compartidas opcionales, círculos repetidos opcionales, topología, muestras, cargas, cancelación, mensajes y caché del procesamiento global. `check-automatic.cjs` conserva un nombre histórico, pero en esta revisión comprueba procesamiento de imagen completa y caché, sin regiones por logo.

Las pruebas `check-restored-release.cjs`, `check-restored-samples.cjs` y el manifiesto de `dev-tests/restored-release/` corresponden a la recuperación temporal de la revisión `5b8ec9f`; **no son el contrato del producto actual**. No ejecutarlas como criterio de aceptación de esta versión ni modificar su manifiesto para fingir que coincide.

Comprobado localmente antes de publicar esta recuperación: `npm test`, 60 SVG del benchmark, sus presupuestos de regresión y `npm run build` pasan. El producto preparado coincide con `5e7be99` en fuentes, recursos públicos, HTML, dependencias y configuración. Los recursos generados son `index-B6Kejopy.js`, `index-wqKueaMe.css` y `vectorize.worker-B6Vyyy7m.js`; verificar su coincidencia al comprobar el dominio publicado.

El aviso de tamaño del módulo ESRGAN en Vite es conocido; no equivale a un fallo de compilación. Las pruebas de opciones experimentales no implican que estén activadas por defecto.

## Investigación de hoy, conservada como diagnóstico

El historial completo permanece intacto. La rama `archive/refinement-before-restore-2026-11-18` conserva `5e7be99`; `archive/restored-8pm-before-reapply-2026-11-18` conserva `195ebf0`.

Los informes y reconstrucciones locales están en `dev-tests/history-audit/`, y la continuidad anterior se copió a `dev-tests/history-audit/CONTINUIDAD_POST_AUDITORIA.md`. Son material de diagnóstico local; no forman parte de la aplicación ni de esta publicación.

Se probaron el PNG `C:/Users/Dell/Downloads/logos-reconstruido.png` (1200 × 700) y `av_28077.webp` (5000 × 2813), copias antiguas y seis motores anteriores a Git recuperados del registro de trabajo. El mismo motor conserva mejor las curvas de Colgate en la lámina de mayor resolución. En el PNG pequeño se aisló un efecto de las tolerancias de ajuste sobre las letras. Estos resultados no identificaron con certeza una versión universalmente «casi perfecta» y no justifican nuevas restauraciones ni cambiar parámetros de producción sin validar.

El usuario decidió volver al estado previo a las investigaciones de hoy para probarlo por su cuenta. Esperar su evaluación antes de modificar otra vez el motor basándose en las hipótesis de la auditoría.

## Repositorio y publicación

- Carpeta: `C:/Users/Dell/Downloads/zythoscodex`.
- GitHub privado: `https://github.com/sedphotord/zythos-vector-studio`, rama `main`.
- Producción: `https://zythos.vercel.app`.
- Equipo Vercel: `willksoft`, ID `team_eKsWFs5njxrH6T1PlAVHwQlp`.
- Proyecto: `zythos-vector-studio`, ID `prj_YDaTtzX3z9bH885wKz52FL7wJE9k`.
- La conexión Git funciona: el push a main publica automáticamente. Probar antes, comprobar después el SHA desplegado, READY, dominio principal y recursos. GitHub Actions se ejecuta por separado y no bloquea automáticamente la publicación.
- La recuperación se registra como un commit nuevo; no se reescribe el historial ni se usa push forzado.

## Límites de las verificaciones

Comparar siempre el mismo archivo, tamaño, preset y parámetros antes de atribuir una diferencia al motor. Distinguir el SVG de referencia de Vectorizer de una captura rasterizada de ese SVG. No afirmar perfección ni porcentajes de cercanía a Vectorizer sin evidencia. El entorno de automatización visual del navegador ha fallado al iniciar; las pruebas DOM, Canvas nativo y recursos publicados no sustituyen una revisión visual completa en navegador real.
