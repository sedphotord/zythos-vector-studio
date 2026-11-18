# Zythos: estado y esquema de trabajo para continuar

Actualizado con regiones automáticas, escáner de progreso y caché de ambos estados del fondo. Idioma del usuario: español.

Este documento describe trabajo realizado, limitaciones comprobadas y un plan pendiente. No sustituye las instrucciones del usuario ni las reglas del entorno de la IA que continúe. Las propuestas indicadas como pendientes todavía no están implementadas.

## 1. Objetivo del usuario

Mejorar la vectorización de logos hasta acercarse a Vectorizer.AI, especialmente letras, rectas, curvas limpias, huecos, círculos, simetrías y formas repetidas. Debe funcionar con imágenes nuevas, no mediante excepciones para marcas concretas.

El usuario quiere trabajo autónomo: revisar resultados, detectar defectos, corregir, repetir pruebas y publicar los cambios comprobados. Le frustran las afirmaciones de perfección y las mejoras pequeñas que no se siguen verificando.

Prioridades expresadas:

1. Tipografías y trazos: Samsung, Colgate, Zara, Dell, Cartier, Tiffany y demás logos.
2. Eliminar bultos y nodos redundantes sin deformar letras ni perder elementos.
3. Detectar círculos pequeños y patrones repetidos, especialmente Thomson Reuters.
4. Preservar piezas, huecos interiores y separación entre letras.
5. Entrenar y evaluar pesos con resultados reales de SVG, si las pruebas justifican sustituirlos.
6. Dejar degradados y acabados metálicos para el final; se aceptan colores planos mientras tanto.

La eliminación del fondo blanco de Samsung es intencional. La queja del usuario era la calidad de las letras, no la transparencia de sus calados. No rellenarlas automáticamente por interpretar el damero como un defecto.

## 2. Ubicación, repositorio y producción

| Elemento | Valor |
| --- | --- |
| Carpeta local | `C:/Users/Dell/Downloads/zythoscodex` |
| Sistema y terminal usados | Windows, PowerShell |
| Repositorio privado | `https://github.com/sedphotord/zythos-vector-studio` |
| Rama | `main` |
| Último commit de implementación verificado | `1d12fd578c28caeccf517e57182ac5bb5920d274` |
| Commit de la auditoría geométrica anterior | `8aa04b9cf0917e9fb04c93447d897db0eeb6bbf9` |
| Producción | `https://zythos.vercel.app` |
| Equipo Vercel | `willksoft` / WillkSoft |
| Proyecto Vercel | `zythos-vector-studio` |
| ID del proyecto | `prj_YDaTtzX3z9bH885wKz52FL7wJE9k` |
| ID del equipo | `team_eKsWFs5njxrH6T1PlAVHwQlp` |
| Despliegue verificado del cambio funcional | `dpl_8mVpUABoiuDYvxia1L3pKQLCxzz5` |
| URL de ese despliegue | `https://zythos-vector-studio-edo89vrhu-willksoft.vercel.app` |
| Ejecución de pruebas del último cambio funcional | `https://github.com/sedphotord/zythos-vector-studio/actions/runs/44226086044` |

El despliegue funcional terminó en `READY` desde Git, con el SHA esperado. Se verificó HTTP 200 en el dominio principal, escáner presente y selector manual ausente. JavaScript, CSS y worker publicados coinciden por SHA-256 con los compilados locales. Los commits posteriores de documentación pueden generar nuevos despliegues con los mismos recursos; comprobar el estado actual antes de afirmar qué ID es el último.

GitHub Actions del cambio funcional terminó con `success`: muestras, estructura, carga, cancelación, regiones/caché, banco de 60 SVG, presupuestos de regresión y compilación. La revisión visual de la interfaz en navegador sigue pendiente por el error de inicio descrito en la sección 5; las pruebas DOM y la revisión de imágenes no sustituyen esa comprobación.

Recursos de la compilación publicada: `index-CvqyQN_K.js`, `index-BNDtgNAq.css` y `vectorize.worker-Cjyk5Wni.js`. Estos nombres cambiarán en futuras compilaciones; no fijarlos en el código.

SHA-256: JS `E5CDA02823071B036071902AA1C1A161CC80B6E21C3108FBC9413EA7109E222A`; CSS `7271F3D30F29431E0FDB145376370264B039A25358DB2619F1E606A4408964A8`; worker `BAAFC7BB0F1F73C1530DB5FD4C8295B0AF2EE2400FECD5645067075E12F0874F`.

Este archivo incluye también experimentos de entrenamiento posteriores a ese commit de producción. Revisar `git log` y `git status`, y conservar cualquier cambio nuevo del usuario. Un commit con candidatos experimentales no significa que esos pesos se hayan desplegado.

## 3. Lo que existe realmente

Aplicación Vite + TypeScript que procesa imágenes principalmente en el navegador, con un worker para evitar bloquear la interfaz. No hay un servicio propio de entrenamiento ejecutándose continuamente en producción.

Flujo principal:

```text
Imagen raster
  → preparación y límite de resolución de trabajo
  → detección geométrica de regiones cuando la lámina es compatible
  → refinador neuronal opcional para un dominio limitado
  → restauración y reconstrucción de paleta/cobertura
  → separación de regiones y contornos subpíxel
  → ajuste de rectas, curvas y primitivas
  → simplificación y protecciones geométricas
  → comparación global/local y recomposición completa cuando corresponde
  → SVG, previsualización, nodos y exportaciones
```

Hay geometría determinista y una red pequeña de refinamiento de cobertura. No afirmar que existe una U-Net, HRNet, OCR entrenado o un equivalente completo del Vector Graph de Vectorizer.AI. Las hipótesis del usuario sobre la arquitectura del competidor no demuestran su implementación interna.

### Mapa de archivos

| Archivo o carpeta | Responsabilidad |
| --- | --- |
| `src/engine/vectorizer.ts` | Orquestación, cuantización, contornos, capas, ajustes y SVG |
| `src/engine/regionDetection.ts` | Detección geométrica de regiones de láminas claras/transparente |
| `src/engine/automaticVectorizer.ts` | Comparación global/local, recomposición y caché de cuatro variantes |
| `src/engine/lowResRestore.ts` | Restauración, paleta, mezclas de borde y aumento de resolución |
| `src/engine/tracer.ts` | Trazado, ajuste Bézier, rectas y simplificación |
| `src/engine/shapeFit.ts` | Elipses, rectángulos redondeados y arcos parciales |
| `src/engine/sharedRegions.ts` | Reconstrucción de determinadas regiones con fronteras compartidas |
| `src/engine/coverageRefiner.ts` | Inferencia de la red pequeña de cobertura |
| `src/engine/coverageTopology.ts` | Protección estructural de las propuestas de esa red |
| `src/engine/coverageWeights.json` | Pesos utilizados por el navegador |
| `src/engine/vectorizeClient.ts` y `vectorize.worker.ts` | Comunicación y ejecución en segundo plano |
| `src/engine/presets.ts` | Presets y generación de las cuatro muestras |
| `src/engine/exporters.ts` | SVG, PDF vectorial, EPS y DXF |
| `src/main.ts`, `src/styles/`, `index.html` | Interfaz y previsualización |
| `src/downloadPosition.ts` | Posicionamiento del desplegable de descargas |
| `dev-tests/check-image-loading.cjs` | Integración del HTML y `main.ts` para cargas simultáneas, errores y resultados obsoletos |
| `dev-tests/` | Bancos de pruebas, comparadores y entrenamiento |
| `.github/workflows/quality.yml` | Pruebas y compilación automáticas |

### Protecciones que hay que conservar

- `quantizeFlatArtwork`: conserva colores planos reales y blancos interiores de las muestras; evita que una paleta global mezcle detalles importantes.
- `recoverNeutralHairlines`: recupera ciertos trazos finos neutros de la lámina.
- `protectGlyphSpacing`: limita extrapolaciones de contornos que pueden unir letras cercanas.
- Ajustes específicos de geometría, no de nombres de marca: paneles rectos, chevrones, arcos y círculos pequeños corroborados por patrones vecinos.
- Simplificación de logos de 32–160 px, limitada según la ampliación de trabajo. Conserva el ajuste inicial de las esquinas.
- La red puede ser descartada cuando altere la estructura estable observada en la entrada. Esto no protege automáticamente todas las etapas posteriores del motor.
- En modo `illustration`, la eliminación del fondo conserva los rellenos interiores blancos. Mantener esta distinción respecto a los calados de logos.
- La cuantización conserva regiones claras con interior plano y soporte local; excluirlas de la paleta puede destruir indirectamente detalles oscuros.

## 4. Estado de la interfaz que no debe perderse

### Procesamiento de logos por separado

**La selección manual se retiró por petición del usuario**, incluido `src/regionPicker.ts`. No restaurar botones ni campos de recorte. Las láminas compatibles se dividen automáticamente por agrupación geométrica y espacios en blanco. Se clasifica cada región por complejidad, se prueba resolución local, se valida contra el raster y se recompone la imagen completa. Donde no hay mejora suficiente o un trazado cruza un límite se conserva el resultado global. No hay exportación de archivos por lote.

Se conserva una fuente de hasta 6000 px de lado y 16 millones de píxeles; las imágenes mayores se reducen. El visor usa como máximo 1600 px y el escáner 800 px. El procesamiento global mantiene su límite de 3200 px/5,76 millones. El modo interno `localProcessing` conserva la evidencia nativa de los recortes dentro de los límites del restaurador. La detección no reconoce marcas por nombre: puede separar textos/símbolos o fragmentos y recurre al global si la lámina es ambigua, oscura, densa o demasiado pequeña.

Prueba automática actual: 67 regiones candidatas en `av_28077.webp`, cinco alternativas aceptadas. Nodos 30.710 → 29.612, SVG 949.559 → 920.686 bytes. Frente al SVG aportado, error medio de 64 marcas 3,88640 → 3,81659/255: cuatro mejoran, Santander empeora ligeramente y 59 se mantienen. No es una mejora uniforme ni una garantía de igualdad con Vectorizer. Tiempo nativo observado: 57,9 s. Leer `dev-tests/automatic/README.md`, decisiones y comparaciones. `dev-tests/regions/README.md` es histórico. Las coordenadas conocidas solo sirven para evaluación, nunca para reconocer marcas en producción.

Código: `regionDetection.ts`, `automaticVectorizer.ts`, worker/cliente y `main.ts`. Caché LRU de cuatro variantes de parámetros de la misma fuente en memoria: se calcula cada estado del fondo una primera vez y luego se reutiliza al alternar. No persiste al recargar la página. Cambiar fuente/IA invalida; muchas combinaciones pueden expulsar entradas. Las copias devueltas aíslan las ediciones de paleta del resultado guardado.

El escáner usa la imagen actual, marca la región activa y recibe etapas reales del worker. La línea de barrido indica actividad, no un recorrido de píxeles. El progreso determinado cuenta regiones terminadas; no inventar porcentajes por tiempo. «Sin fondo» muestra «Eliminando fondo» y al desactivar, «Restaurando fondo». Se prueban cancelación, fuente 4000×2000, recomposición con cambios reales, huecos, círculos, PDF/EPS/DXF, caché de ambas variantes, paleta explícita y mensajes. La revisión visual de la interfaz en navegador sigue pendiente por el error de inicio del entorno.

### Opciones generales

- Marca visible: **Zythos**. Cabecera con logo y nombre, sin textos adicionales «Vector Studio», PNG, etc.
- Sidebar de opciones; no restaurar el botón «Menú» sin una función real.
- Un botón «Descarga» con icono convencional y desplegable nativo `popover`, colocado dentro del área visible.
- Opciones: SVG, PDF, EPS, Illustrator mediante PDF vectorial, CorelDRAW mediante SVG editable, DXF y PNG.
- No existe exportación nativa `.ai` ni `.cdr`. No cambiar la extensión de un PDF o SVG para fingir esos formatos.
- Zoom máximo de 2000 %.
- Favicon SVG y PNG cuadrados de 32 × 32, con transparencia fuera de las esquinas redondeadas, sin margen blanco.
- La muestra inicial del colibrí usa su preset recomendado de ilustración. Su pico negro, la pupila y el anillo blanco del ojo no deben desaparecer al activar «Sin fondo».
- Al subir una imagen se muestra «Cargando imagen…» y después el estado de vectorización. Los visores y el resultado anterior permanecen ocultos hasta terminar; no mezclar el archivo nuevo con el colibrí anterior.
- Mientras cambia la imagen se vacían el SVG, los nodos, la paleta, el código y las estadísticas; las exportaciones quedan deshabilitadas hasta obtener el resultado nuevo.
- Las cargas y los resultados de procesamiento antiguos se invalidan. Un archivo lento no puede reemplazar una selección posterior ni una muestra elegida después.
- Un archivo que no se puede abrir muestra un error recuperable. Cambiar parámetros después de ese error no debe resucitar la imagen anterior; subir otro archivo o elegir una muestra permite continuar.
- El indicador es indeterminado durante etapas sin total conocido y cuenta regiones cuando existe ese total. El barrido queda estático con movimiento reducido. No mostrar porcentajes inventados.

### Última corrección: fondo y cambio de imagen

**Problema reproducido:** al activar «Sin fondo» en el colibrí, desaparecían el pico y la pupila, y se perdía el blanco del ojo. Al subir un archivo podía verse su original junto al vector de la muestra anterior.

**Causa del pico y la pupila:** la exclusión de colores próximos al fondo quitaba el azul claro del círculo de las muestras de paleta. La protección de trazos neutros podía asignar esa región al centroide oscuro y el promedio de ese centroide quedaba lavado. El pico no estaba simplemente marcado como fondo. Se conservaron los colores claros que tienen un interior plano retenido y evidencia vecina.

**Causa del blanco del ojo:** el motor trataba ciertos blancos interiores como huecos de un logo. `detectAndRemoveBackground` ahora acepta `preserveInteriorFills`; en modo Ilustración elimina por conectividad solo el fondo exterior. `labelsFromRestoration` respeta también esa opción para no volver transparentes todas las entradas de paleta del color del fondo.

**Carga corregida en `src/main.ts`:** `beginSourceLoad`, `imageLoadToken`, `vectorizeToken` y `sourceDecodePending` coordinan la transición. El estado del visor usa `data-source-state="loading|ready|error"`. Se cancelan peticiones programadas y ejecuciones IA previas, se ignoran decodificaciones obsoletas y se revocan las URL temporales. El error de decodificación bloquea el procesamiento de la fuente anterior; el error de vectorización permite reintentar ajustando la imagen válida actual.

No sustituir estas correcciones por excepciones ligadas al nombre «hummingbird». No se cambiaron los pesos del modelo.

## 5. Referencias y muestras

### Lámina principal del usuario

- Entrada: `av_28077.webp`, 5000 × 2813 px, en la raíz; existe también una copia pública.
- Referencia SVG real aportada por el usuario: `C:/Users/Dell/Downloads/logos-reconstruido.svg`.
- Esa referencia está fuera del repositorio. Comprobar que exista antes de usarla; no sustituirla silenciosamente por otra imagen.
- Coordenadas de 64 logos y una franja recortada: `dev-tests/logo-grid.ts`.
- Comparación actual guardada: `dev-tests/vai/current/page-1.png` a `page-5.png`.
- SVG de Zythos y recuentos: `dev-tests/vai/current/zythos.svg` y `audit.json`.
- Informes: `dev-tests/auditoria-av-28077.md` y `dev-tests/edge-training/quality-report.md`.

La lámina se procesa actualmente a 3200 × 1800. El límite de trabajo es 3200 px de lado y 5.760.000 píxeles. Esta reducción y la paleta compartida siguen siendo candidatos importantes a explicar la pérdida de detalle frente al procesamiento por logo.

### Banco independiente

`dev-tests/edge-training/brands/`: diez marcas de Simple Icons 16.38.0, con referencias y entradas degradadas a 32, 48 y 80 px. Se prueban con y sin el refinador: 60 SVG.

Estas referencias no son salidas de Vectorizer.AI. No mezclar las conclusiones de este banco con la comparación de la lámina.

### Comparación con Vectorizer.AI

El usuario pide comparación visual en modo **Esquemas**, incluyendo geometría, huecos, repeticiones y cantidad de nodos.

En sesiones previas se inspeccionaron algunas marcas en su web. En la última sesión el acceso de automatización al navegador falló al iniciar con:

```text
failed to write kernel assets: El sistema no puede encontrar la ruta especificada. (os error 3)
```

Por eso la última auditoría se hizo renderizando el SVG real que compartió el usuario. No afirmar que se abrió el sitio en esa sesión. Si el acceso vuelve a funcionar, comparar la misma entrada y los mismos recortes en Esquemas. Una diferencia visual respecto a su SVG no revela por sí sola cómo funciona su red.

## 6. Resultados medidos y límites

La auditoría de rendimiento del commit `8aa04b9` midió menos nodos redundantes en logos pequeños y protección estructural del refinador. La corrección posterior del fondo y de las cargas está en `1fa503b`; no se cambiaron los pesos en ninguno de esos ajustes.

| Variante, 30 casos cada una | Error RGB anterior → actual | Nodos medios anteriores → actuales |
| --- | --- | --- |
| Sin refinador | 4,5491 → 4,5714 | 128,63 → 100,30 |
| Refinador opcional | 3,9116 → 3,9217 | 153,23 → 129,70 |

Error medido sobre 255 al renderizar a 192 px. La reducción de nodos es del 22,0 % y 15,4 %. Hay una pequeña pérdida numérica de fidelidad dentro del presupuesto de regresión; no presentarla como mejora del error ni como porcentaje de cercanía a Vectorizer.

Solo 14/30 casos de cada variante coinciden con el número de piezas y huecos de su referencia en los tres umbrales del banco. Los restantes no están resueltos. Los recuentos raster son diagnósticos, no una prueba exacta de topología vectorial.

La nueva protección neuronal no cambió esos 60 resultados. Se verificó con casos estructurales controlados; no atribuirle mejoras observadas en marcas donde no intervino.

Tras corregir el fondo se repitió el banco de 60 SVG: mantuvo los mismos valores de la tabla y pasó el control de regresiones. Las cuatro muestras pasaron con la eliminación de fondo activada y desactivada. Además, se comprobó el pico, la pupila, el blanco opaco del ojo y el fondo exterior transparente en versiones del colibrí de 256, 512, 768 y 960 px; esto cubre la muestra nativa y las rutas de restauración de imágenes cargadas.

La carga se comprobó con el HTML real y `main.ts` en un DOM simulado con Happy DOM, controlando el orden de decodificación y las respuestas del procesador. No es una prueba visual en un navegador real. El acceso de automatización visual volvió a fallar por el mismo error de archivos del entorno; la revisión visual del navegador sigue pendiente.

Defectos pendientes comprobados visualmente:

- Letras pequeñas: Coca-Cola y FedEx a baja resolución pierden trazos y huecos.
- Remates y curvas de letras todavía difieren del SVG de referencia, incluidos Samsung, Colgate y Zara.
- Thomson Reuters: algunos puntos pequeños siguen sin reconstruirse como círculos limpios.
- Nestlé, Hermès, Porsche y Jack Daniel’s: detalles finos y estructuras complejas.
- Honda, Volkswagen, Audi y Ford: demasiados contornos por metales/degradados; abordar después de letras y geometría.

## 7. Pruebas: primer paso obligatorio de la continuación

Desde la raíz del proyecto:

```powershell
git status --short
git log -3 --oneline
npm ci
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run build
```

En Windows se usó `RAYON_NUM_THREADS=2` para limitar los hilos de los rasterizadores nativos si el entorno tiene muchos procesos:

```powershell
$env:RAYON_NUM_THREADS='2'
```

Funciones de cada comprobación:

- `npm test`: casos estructurales, cuatro muestras con ambas posiciones de «Sin fondo», detalles pequeños, fondo exterior, colibrí restaurado a varios tamaños, 40 posiciones del desplegable, estructura de PDF/EPS/DXF y pruebas de carga de imágenes.
- `dev-tests/check-image-loading.cjs`: carga inicial, decodificaciones superpuestas, resultado obsoleto del procesador, cambios de parámetros mientras se decodifica, archivo inválido, recuperación eligiendo muestra y liberación de URL temporales. Usa `happy-dom@21.0.4` como dependencia de desarrollo, sin añadirlo al código de producción.
- `dev-tests/check-vectorize-client.cjs`: progreso con ID correcto, cancelación de ajustes, reutilización de píxeles, sustitución inmediata del worker al cambiar imagen y respaldo sin worker.
- `dev-tests/check-automatic.cjs`: detección y recomposición, extremos exactos de curvas, huecos, círculos y exportaciones, cancelación, copias aisladas, caché de ambos fondos, invalidación y límite de colores. `--sheet` regenera el SVG completo de la lámina. `compare-automatic.cjs` compara ese SVG con el anterior y con la referencia real aportada.
- `npm run benchmark`: genera `structure-current.json` y `structure-current-nodes.png`.
- `check-benchmark.cjs`: exige conservar los 60 casos, no subir más de 0,15/255 por caso ni más del 1 % de error medio, no perder estructuras antes correctas y no aumentar nodos medios.
- Esos umbrales son presupuestos del banco, no garantías universales. No relajarlos ni sustituir la referencia para ocultar una regresión.
- `npm run build`: TypeScript y compilación Vite. Existe un aviso conocido por el tamaño del módulo ESRGAN; no significa que falle la compilación.

Para repetir solo la regresión de carga:

```powershell
node dev-tests/check-image-loading.cjs
```

Comparación reproducible con la referencia del usuario:

```powershell
node dev-tests/compare-reference.cjs C:/Users/Dell/Downloads/logos-reconstruido.svg
```

Abrir y revisar las páginas generadas, no limitarse a leer el JSON. Los nodos aparecen en las columnas de Zythos; los contornos de referencia no incluyen una extracción de sus nodos originales.

Verificación independiente opcional del PDF, con PyMuPDF, Pillow y NumPy instalados:

```powershell
python dev-tests/check-pdf.py
```

Los cuatro PDF actuales son vectoriales y su diferencia renderizada respecto a SVG fue 0,119–0,377/255. No se verificaron las descargas mediante interacción real de navegador en la última sesión.

Para el comparador interactivo:

```powershell
npm run dev -- --host 127.0.0.1
```

Usar el puerto que informe Vite. Rutas útiles:

- `/dev-tests/compare.html?atlas&audit&xray`
- `/dev-tests/compare.html?atlas&logo=Colgate&xray`
- `/dev-tests/harness.html?fixtures=brands&ext=png&fit=6&set=adidas,audi,cocacola,dell,fedex,github,ikea,intel,nike,samsung&sizes=48,48runtime,80,80runtime`

El Canvas del navegador y el Canvas nativo pueden producir diferencias. Comparar A/B siempre con el mismo motor de rasterización; no mezclar números de ambos como si fueran idénticos.

## 8. Plan de trabajo pendiente, por orden

### Fase A. Procesamiento por regiones y preservación de detalle

Estado: implementadas detección automática, tratamiento local condicionado por complejidad, validación y recomposición. Selección manual eliminada. El respaldo global protege contra alternativas locales peores según error raster, estructura y nodos. Aún falta mejorar agrupación semántica, rendimiento y selectividad: Santander demuestra que mejorar frente al raster puede empeorar ligeramente frente a la interpretación del competidor. No aceptar todos los recortes automáticamente ni ocultar esa limitación.

1. Medir la diferencia de cada logo al procesarlo solo y dentro de la lámina, utilizando sus coordenadas conocidas para diagnóstico.
2. Separar qué errores nacen de la reducción de resolución, la paleta global, la restauración, el trazado y el ajuste final.
3. Mejorar la agrupación genérica de símbolos y textos, sin depender de `LOGO_GRID` ni de nombres de marcas en producción.
4. Mantener resolución local y paletas locales donde haga falta. Conservar coordenadas globales, superposiciones, huecos, márgenes y orden de capas al recomponer.
5. Limitar memoria y tiempo; evitar procesar toda la imagen enorme a máxima resolución como única solución.
6. Probar logos aislados, láminas, fondos transparentes y elementos que atraviesen un límite de región.

Criterio de aceptación: mejoras visuales y de detalles frente al control, sin pérdida de piezas ni regresiones de las cuatro muestras y el banco independiente. Medir también coste de ejecución.

### Fase B. Protección estructural de todo el pipeline

Estado: parcialmente cubierto; la protección nueva solo rodea el refinador neuronal.

También están corregidas las pérdidas de colores claros y blancos interiores en Ilustración descritas en la sección 4. No confundir esa preservación de rellenos con una validación estructural general de todas las etapas.

1. Conservar evidencia de componentes, huecos y separaciones antes de operaciones destructivas.
2. Examinar eliminación de regiones pequeñas, reconstrucción de paleta, simplificación y ajuste de primitivas.
3. Detectar cruces propios, inversión o colapso de contornos, cierre de huecos y unión de letras.
4. Aplicar un ajuste conservador de respaldo al contorno afectado, no desactivar globalmente todas las mejoras.
5. Distinguir una apertura real de un ruido de compresión mediante evidencia local y varios umbrales.

Criterio de aceptación: arreglar casos concretos documentados y conservar las estructuras previamente correctas. Un menor error medio no compensa perder una letra.

### Fase C. Rectas, círculos, simetrías y repeticiones

Estado: hay detectores parciales; falta ajuste conjunto general.

1. Revisar rectas de Colgate, las A de Zara y la forma de la D de Dell a gran zoom y en nodos.
2. Separar esquinas reales de pasos del raster y preservar tangencias entre recta y curva.
3. Completar círculos pequeños de Thomson Reuters mediante corroboración de patrones, sin convertir arbitrariamente cualquier punto en círculo.
4. Probar ajuste conjunto de familias de formas: radios, centros, ejes, grosor y repetición.
5. Validar la hipótesis de simetría contra el raster y aceptar asimetrías reales del diseño.
6. Reducir nodos con error geométrico acotado; no usar el número mínimo de nodos como único objetivo.

### Fase D. Entrenamiento y selección de pesos

Estado: red experimental entrenada; candidatos recientes no aprobados para producción. Véase la sección 9.

Ampliar datos de letras, huecos, puntos, serifas, degradaciones y tamaños; separar familias entre entrenamiento y evaluación. Elegir candidatos por SVG final, estructura y coste, además de las métricas de máscara. No sustituir pesos hasta demostrar mejora general con casos reservados.

### Fase E. Verificación del producto y publicación

1. Recuperar acceso visual y probar carga, muestras, comparación, rayos X y zoom de 2000 %. La lógica de transición de archivos ya tiene pruebas simuladas; falta comprobar su presentación real en escritorio y móvil.
2. Probar sidebar y Descarga en móvil, horizontal y escritorio; confirmar que el menú queda visible.
3. Descargar archivos reales, abrirlos y revisar transparencia, colores, huecos y dimensiones.
4. Comprobar PDF en Illustrator y SVG en CorelDRAW si se dispone de esas aplicaciones; no afirmar compatibilidad probada sin abrirlos.
5. Conservar la conexión GitHub de Vercel, ahora verificada como operativa. Revisar el commit de cada despliegue y las pruebas: la publicación automática no espera por sí sola a GitHub Actions.
6. Publicar únicamente la variante que pase las pruebas y comprobar el dominio principal.

### Fase F. Degradados y metales

Estado: aplazado por preferencia del usuario. Después de tipografías y geometría, investigar regiones con sombreado, fronteras compartidas y simplificación de bandas. No introducir mejoras metálicas que deterioren los logos planos.

## 9. Entrenamiento: datos reales y comandos

### Tanda más reciente: tres candidatos con datos ampliados

Se completaron tres variantes (`conservative`, `balanced`, `structure`), tres épocas por variante, con 10.956 ejemplos: 6.000 detalles sintéticos y 4.956 iconos. Se reservaron 900 detalles y 871 iconos para validación. Se partió del checkpoint general estable y no se cambió la arquitectura. `CoverageNet` es el nombre dado a la red propia del proyecto, no un modelo base descargado con ese nombre.

Se evaluaron 180 ejecuciones de SVG, 60 por variante. **Ningún candidato se aprobó para producción**: el conservador reduce apenas el error medio pero empeora un diagnóstico estructural en Samsung a 80 px; el equilibrado empeora Dell; el estructural empeora Adidas y Audi en ciertas resoluciones. Todos aumentan algo los nodos medios. La mejora de máscaras no se tradujo en una mejora general del SVG.

Resultados, checkpoints, pesos exportados y láminas: `dev-tests/edge-training/candidates-v2/`. Leer su `README.md` y `svg-comparison.json` antes de continuar. Los pesos de `src/engine/coverageWeights.json` siguen intactos; no hay un entrenamiento activo al terminar esta tanda.

El entrenamiento se pausó por presión de memoria y se reanudó; la variante equilibrada reinició el optimizador después de la primera época. Se optimizó el cálculo de la señal geométrica y se verificó equivalencia de valores y gradientes. Los detalles están registrados en los informes. Ejecutar entrenamiento y evaluaciones por turnos si vuelve a faltar memoria.

Scripts nuevos: `train_candidates.py`, `check_training_geometry.py`, `compare_candidates.cjs` en `dev-tests/edge-training/`. `dev-tests/benchmark-structure.cjs` acepta ahora un cuarto argumento opcional con pesos candidatos para comprobar los 60 casos sin modificar los pesos publicados. No relajar los criterios de promoción para forzar una mejora.

### Arquitectura y experimentos anteriores

La red actual es residual, con tres convoluciones: `1→12` de 5 × 5, `12→12` de 3 × 3 y `12→1` de 3 × 3. No es un modelo general de reconocimiento tipográfico.

Su selector de producción está restringido a imágenes opacas, neutras, cuadradas, de 48–80 px, con borde claro y proporción de tinta limitada. Requiere activar `coverageRefinement`; no se aplica automáticamente a todo logo ni a toda la lámina.

Datos y resultados anteriores:

- Tabler Icons 3.49.0, licencia MIT; 5.827 iconos sin marcas, 4.956 de entrenamiento y 871 reservados por familias.
- Entrenamiento general: mejor época 9 dentro de 13; IoU de validación registrado aproximadamente 0,95556. Consultar `metrics.json` para los valores completos.
- Candidato de detalles: 2.100 máscaras sintéticas y 1.800 iconos; validación independiente de 450 detalles y 871 iconos.
- El candidato de detalles mejoró 13/20 SVG, pero subió nodos y empeoró Adidas a 48 px. No fue promovido.
- La mezcla al 50 % de pesos tampoco resolvió las regresiones.
- Las pruebas de máscaras por tinta en Samsung ovalado y Shell empeoraron frente al bicúbico; no se integraron.

Archivos:

- Checkpoint general: `dev-tests/edge-training/coverage-refiner.pt`.
- Candidato: `dev-tests/edge-training/detail-candidate/`.
- Scripts: `rasterize.mjs`, `train.py`, `train_details.py`, `export_weights.py`, `evaluate_brands.py`, `bench-weights.cjs`.
- Explicación y resultados: `dev-tests/edge-training/benchmark-marcas.md`.

Cache local utilizado, que puede desaparecer: `C:/Users/Dell/AppData/Local/Temp/zythos-edge-training`. Sus archivos `coverage.bin` y `manifest.json` no deben suponerse presentes en otra máquina.

Para regenerar el dataset de iconos en un cache separado:

```powershell
$trainingCache=Join-Path $env:TEMP 'zythos-edge-training'
npm install --prefix $trainingCache @tabler/icons@3.49.0 @resvg/resvg-js@2.6.2 @napi-rs/canvas@1.1.1 simple-icons@16.38.0
node dev-tests/edge-training/rasterize.mjs $trainingCache
```

Python necesita PyTorch, OpenCV y NumPy. Probar candidatos en una carpeta nueva para conservar el checkpoint estable:

```powershell
python -B dev-tests/edge-training/train_details.py $trainingCache dev-tests/edge-training/coverage-refiner.pt dev-tests/edge-training/next-candidate --epochs 5
$candidateWeights=Join-Path $trainingCache 'next-candidate.json'
python -B dev-tests/edge-training/export_weights.py dev-tests/edge-training/next-candidate/coverage-refiner.pt $candidateWeights
node dev-tests/edge-training/bench-weights.cjs $trainingCache $candidateWeights
```

`bench-weights.cjs` compara 20 casos de 48/80 px con los pesos candidatos, pero no sustituye las 60 evaluaciones estructurales. Para evaluar candidatos con el banco completo, extender la inyección temporal de pesos al nuevo banco o usar un checkout aislado. No sobrescribir los pesos de producción antes de evaluarlos.

Conservar licencias y procedencia de los nuevos datos. La referencia de Vectorizer aportada se usa para evaluar visualmente, no se ha usado como dataset de entrenamiento. No afirmar que se han entrenado «miles de logos de internet» si se han usado iconos y máscaras sintéticas.

## 10. Publicación: integración actual y respaldo histórico

El usuario autorizó repositorio y despliegue anteriormente. Revalidar la cuenta y el destino si el entorno o sus instrucciones han cambiado.

`gh` estaba conectado a `sedphotord`; Vercel CLI a `sedphotord-4173`, equipo WillkSoft. No guardar ni copiar tokens en este documento.

**La conexión Git directa ya funciona.** Se verificaron despliegues con `source: git` y SHA del repositorio privado: `7c5fb9a` y `1d12fd5`. El push a `main` publica automáticamente en WillkSoft. GitHub Actions ejecuta comprobaciones independientes y no bloquea por sí solo esa publicación; ejecutar las pruebas locales antes del push y revisar ambos estados después. No volver a pedir inicios de sesión ni duplicar un despliegue CLI si la integración sigue operativa.

Procedimiento histórico de respaldo, usado antes de que funcionara la integración: desde la carpeta con `.git`, Vercel rechazaba el despliegue CLI por acceso del autor del commit al equipo. No falsificar autores. La publicación directa desde un staging de fuentes sin `.git`, con la cuenta autorizada y el proyecto existente, funcionó:

```powershell
# Antes: pruebas, revisión del diff, commit y push de los cambios autorizados.
$publishStage=Join-Path $env:TEMP ('zythos-publish-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $publishStage | Out-Null
foreach($item in @('src','public','index.html','package.json','package-lock.json','tsconfig.json','vite.config.ts','.vercel')) {
  Copy-Item -LiteralPath (Join-Path (Get-Location) $item) -Destination $publishStage -Recurse
}
npx --yes vercel@latest deploy $publishStage --prod --yes --scope willksoft
```

El staging no incluye `dev-tests`: sus referencias son para desarrollo. Si se añaden archivos necesarios de producción, actualizar la lista de copia. Comprobar `.vercel/project.json` antes de publicar y no crear otro proyecto accidentalmente.

Esperar `READY`, verificar `https://zythos.vercel.app`, comprobar los recursos nuevos y, cuando sea posible, interactuar con el producto. Si hay protección de acceso, usar las herramientas autenticadas disponibles sin desactivarla arbitrariamente.

## 11. Criterio para entregar una mejora

Una iteración está lista cuando:

- El defecto se reproduce y su etapa de origen está identificada.
- La corrección es general y tiene evidencia A/B con las mismas entradas y parámetros.
- Se revisan relleno, esquemas, nodos, huecos, separación y piezas pequeñas.
- Pasan muestras, banco independiente, comprobaciones estructurales y compilación.
- Las regresiones se corrigen o se descarta el candidato; no se ocultan con métricas agregadas.
- Se actualizan resultados e informe con parámetros, referencias y limitaciones.
- Si se publica, se comprueba la versión realmente servida.

No declarar «perfecto», «calibrado para todo» o un porcentaje de igualdad con Vectorizer sin una evaluación que lo sustente. No confundir una propuesta, un entrenamiento terminado, unos pesos exportados y unos pesos realmente desplegados.

## 12. Primera tarea concreta para la siguiente IA

1. Leer este archivo y `dev-tests/edge-training/quality-report.md`.
2. Revisar cambios locales y reproducir el estado base sin modificarlo. Ejecutar las nuevas pruebas de fondo y carga antes de refinar geometría, para no reintroducir el pico perdido ni la mezcla de imágenes.
3. Abrir las páginas de comparación, especialmente Colgate, Zara, Samsung, Dell y Thomson Reuters.
4. Leer `dev-tests/automatic/README.md` y las decisiones por región. Revisar especialmente grupos texto/símbolo, regiones descartadas, Santander y coste de la lámina. La selección manual ya no existe: preservar detección automática, respaldo global, escáner y caché.
5. Implementar y probar una corrección general de la causa identificada, ampliando casos independientes; continuar con las fases pendientes según la evidencia.
6. Informar al usuario de qué mejoró, qué pruebas pasaron y qué sigue fallando, sin pedirle que encuentre todos los defectos manualmente.

## Corrección del 18 de noviembre de 2026: procesamiento solo de imagen completa

Por petición del usuario se eliminó el análisis independiente por logo (`automaticVectorizer.ts`, `regionDetection.ts`, escáner de regiones y sus comparaciones). Ahora `cachedVectorizer.ts` procesa la imagen completa y conserva la caché de ambos estados del fondo.

Causas medidas del resultado deficiente en la web (imagen de 1200 × 700 y la lámina av_28077 de 5000 px):

- `jointRepeats` (ajuste conjunto de círculos) subió el error de 4,555 a 4,686/255 en la imagen de 1200 px. Ahora es opcional (`jointRepeats: true`).
- `generalSharedBoundaries` en la lámina completa añadió unos 9.700 nodos y subió el error de 3,311 a 3,338. Ahora es opcional.
- En `lowResRestore.ts`, `resolveSmallObjects` explicaba el cromo gris de Audi como tinta negra sobre blanco. Se limitó a 2500 px en entradas HD y se omiten los objetos cuyos tonos intermedios forman mesetas (sombreado real, no borde suavizado).

Resultado (error medio RGB /255 contra la lámina; imagen de 1200 px contra sí misma):

| Entrada | Antes | Ahora |
| --- | ---: | ---: |
| Lámina 5000 px | 3,311 (30.710 nodos) | 3,188 (32.322 nodos) |
| Imagen 1200 px | 4,555 (12.002 nodos) | 4,206 (13.629 nodos) |

El SVG anterior `logos-reconstruido.svg` obtiene 3,580 sobre la lámina. Los aros de Audi vuelven a tener gris. No se ha medido con el navegador real ni se ha desplegado.
