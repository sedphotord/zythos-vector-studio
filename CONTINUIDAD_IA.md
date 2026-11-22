# Zythos: continuidad de motores, interfaz e historial

## Ajuste estructural a partir de la referencia de contornos — 22 de noviembre de 2026

El usuario mostró el trazado esperado de Cursor y señaló específicamente el cubo. Se continúa desde `58018c3`, manteniendo el detector compacto y el procesamiento de imagen completa.

- `compactPrimitives.ts` propone arcos elípticos emparejados y terminales planos para contornos abiertos, y formas con pared recta y medio óvalo para contraformas pequeñas. Los parámetros salen del contorno raster; no se almacenan letras ni marcas. Se prueban cuatro orientaciones. Se rechazan extremos semicirculares, discrepancias de área >4% y contornos que se apartan >0,75 px (arcos abiertos) o >0,45 px (contraformas). El ajuste previo sigue como respaldo.
- `compactPolygons.ts` corrige emblemas grises pequeños con un recorte poligonal. Ajusta contra los píxeles originales con hipótesis de color recuperadas, y exige al menos 20% de mejora del error rasterizado. Conserva orientación, polígonos simples, contención y área dentro del 10%. Consolida quiebres de menos de 10° dentro de 0,8 px, propone encuentros compartidos dentro de 1,25 px y alinea tramos próximos a horizontal/vertical dentro de 0,75 px. Estas propuestas están sometidas al presupuesto de error de fuente, no se aplican por nombre del archivo.
- Los vértices validados viajan hasta el exportador como polígonos exactos. No vuelven a ajustarse al trazar otra capa. Las caras recuperadas se mueven con los mismos vértices/lados; no se pierde el gris claro ni se abre una separación entre caras.
- Cursor con fondo: 123 → 105 nodos respecto a `58018c3`, manteniendo 13 trazos y cuatro colores. El cubo tiene seis lados exteriores, cuatro lados en el recorte y tres en la cara clara. La punta de las tres regiones coincide y el borde interior es vertical. C/U y las contraformas de R reciben ajuste geométrico; S y otras curvas conservan sus trazados cuando no hay un modelo respaldado.
- `check-compact-primitives.cjs` usa vectores independientes: arcos abiertos rotados y con sentido invertido, extremos planos/redondos, contraformas frente a óvalos, triángulos y polígonos con separaciones estrechas. La regresión real verifica los vértices compartidos, los lados del cubo, curvas/terminales de C, paleta, contraformas y controles anteriores.
- Caché: `engines-classic-compact-geometry-2026-11-22-v4.1`. Se conservan imágenes e historial, recalculando resultados antiguos. Comparación: `node dev-tests/render-compact-refinement.cjs 58018c3 v4`. El render congela también los helpers del commit anterior para que la columna de referencia no incorpore cambios nuevos.
- La prueba real del navegador detectó que una irregularidad del JPEG hacía rechazar el extremo superior de C. La validación distingue un dato aislado de la curvatura coherente: límite de residuo de 0,15 px, RMS de 0,10 px y rechazo de arqueo central. Se añadió un caso independiente con un dato perturbado y una regresión de C con/sin fondo. En el navegador se confirmó C con cuatro curvas/seis rectas, el cubo con punta compartida y el resultado de 13 trazos/105 nodos. Se retiró toda instrumentación temporal del worker y cliente.
- No se entrenaron pesos ni se usó la salida de Vectorizer como objetivo de entrenamiento. Sus capturas sirven de referencia visual. Queda pendiente demostrar la misma calidad en una variedad más amplia de logos; no afirmar perfección ni paridad universal.

## Curvas y terminales de marcas compactas — 22 de noviembre de 2026

El usuario pidió mejorar Cursor tras comparar visualmente Vectorizer.AI en Vector y Esquemas. El ajuste se aplica por geometría, dentro de la calibración compacta existente de Logo Nítido, sin reconocer marcas ni sustituir fuentes.

- `compactCurves.ts` remuestrea en píxeles de fuente y busca tramos rectos con apoyo en varias escalas. Reconstruye extremos planos entre paredes opuestas y une las curvas con tangentes compatibles. La parte central del extremo debe tener apoyo plano; los extremos semicirculares se rechazan. Solo se usa si identifica al menos un extremo válido y conserva área (desviación máxima del 4%), contorno (0,65 px en ambas direcciones) y ausencia de cruces. Se mantiene el trazado previo cuando falla una comprobación. Los indicadores de esquinas distinguen uniones suaves y esquinas reales.
- Para el mismo caso compacto, el ajuste de elipses puede validar el contorno con tolerancias en píxeles de fuente. No se cambió `shapeFit.ts`, el trazador histórico ni sus umbrales para los demás casos.
- Cursor con fondo conservado: 133 → 123 nodos; 13 trazos y cuatro colores conservados. Se enderezan los terminales de U, se limpian remates de S y de las patas de R, y O pasa a dos elipses. **La mejora sigue siendo parcial:** quedan curvas y uniones del símbolo por afinar; no declarar paridad con Vectorizer ni perfección general.
- Se descartaron variantes que normalizaban todo el trazador a escala nativa, suavizados más agresivos y una reconstrucción directa desde cobertura JPEG: reducían nodos o recuperaban ruido pero empeoraban curvas. Solo se integra el ajuste con rechazos geométricos.
- `check-compact-curves.cjs` rasteriza vectores independientes con extremos planos y redondos, rotados y a 4/8/12×. Verifica recuperación de planos, rechazo de semicirculares e inmutabilidad de entrada. La regresión real comprueba los dos remates horizontales de U y las dos elipses de O, además de los controles anteriores de detalles, contraformas, colores y caché.
- Caché: `engines-classic-compact-curves-2026-11-22-v3`. Originales e historial se conservan; los SVG anteriores se recalculan. Hash de calibración fijado por separado en `provenance.json`.
- Comparación reproducible: `node dev-tests/render-compact-refinement.cjs`, frente a `97dc31f`, guarda SVG, medidas y `cursor-v3-comparison.png` con rellenos, contornos y nodos reales. Los recursos públicos de la investigación de Vectorizer permanecen separados del código del producto y no se usan para entrenamiento.
- QA real del navegador: el fixture recorre carga → worker → caché → visor; se comprobaron Solo Vector y Nodos (Rayos X). Con fondo muestra 13/123, cuatro colores y dos elipses; sin fondo 13/130 y tres tintas. La ida/vuelta de fondo anuncia «Resultado guardado recuperado». Capturas locales `cursor-v3-browser-vector.png` y `cursor-v3-browser-nodes.png`.
- Este cambio es geométrico; no modifica pesos ni entrena una red. Se conserva el procesamiento de imagen completa, sin análisis separado por logos.

## Segunda calibración de Cursor — 20 de noviembre de 2026

El usuario indicó que Cursor seguía insuficiente. Se inspeccionó su pestaña real: Logo Nítido, fondo conservado y paleta de tres colores. La primera limpieza se aplicaba solo con `bgInfo`; se extendió a ambos estados separando temporalmente la etiqueta del panel y restaurándola después. No se recargó ni se alteró su imagen/edición abierta.

- `compactPalette.ts`: conserva los contornos de la restauración original. Una pasada bilateral de 3×3 (sigma 18) se usa solo para estimar colores de un JPEG compacto ruidoso; las imágenes con tinta plana repetida se excluyen. No se usan los contornos de esa segunda restauración. Los tonos adicionales necesitan región sólida, polígono de 3–6 lados, mejora local de error ≥20%, contraformas libres y límites compatibles con los mismos lados/vértices ya ajustados. Las caras se añaden como capas superpuestas; el contorno exterior y el recorte no se sustituyen por las manchas del JPEG.
- `compactRepeats.ts`: detecta contornos oscuros repetidos con IoU ≥0.92, dimensiones próximas y la misma topología. Promedia sus campos de distancia en coordenadas locales antes de ajustar las curvas. La desviación queda limitada a 0.65 píxeles de fuente y el área al 4%; se conservan los huecos. Se clasifica el anidamiento por contención, porque el recorrido de marching squares no garantiza orientación. No hay OCR ni fuente/plantilla de Cursor.
- Cursor recupera tres tintas (negro, gris oscuro y gris claro), más el panel al conservar fondo. Las dos R comparten geometría. El colibrí y los SVG no afectados siguen sujetos a sus comprobaciones anteriores. Los nuevos tonos salen del raster: la paleta de Vectorizer se consultó visualmente para comparar, sin copiar su SVG ni entrenar con su salida.
- Caché actual: `engines-classic-compact-consensus-2026-11-20-v2`. No modificar pesos ni restauración histórica para resolver este caso. Las correcciones siguen limitadas al detector compacto y a Logo Nítido con sus condiciones documentadas.
- Pruebas añadidas: cuatro tonos al mantener fondo; ambas caras grises y recorte central al quitarlo; nodos acotados en ambos estados; tinta plana sin filtrar; consenso de letras con ruido, contraformas con orientación ambigua y figuras distintas intactas. Las composiciones JPEG independientes siguen cubiertas.
- QA de aplicación: ruta **solo de desarrollo** `?test=cursor&preset=logo`, que carga el JPEG de regresión por el flujo real File → decode → worker → caché → visor. No añade una muestra a la interfaz ni un asset/ruta de Cursor a producción. En Chrome se comprobaron el modo vector, cuatro colores con fondo y Rayos X; las capturas CDP volvieron a fallar. Los PNG de comparación se renderizan directamente desde los SVG reales.

## Calibración autorizada — 20 de noviembre de 2026

El usuario reportó pérdida de pico y ojos en Colibrí Prisma al quitar fondo, y ruido/nodos excesivos en `descarga.jpg` (Cursor, 188 × 177). Se autorizó corregir estos tipos de casos conservando los otros resultados. **El clásico ya no es una copia exacta sin correcciones:** conserva su base `5b8ec9f` y una calibración explícita en `vectorizer.ts`; `provenance.json` mantiene los hashes históricos y registra el hash normalizado de la calibración por separado. Tracer, restauración, primitivas compartidas y pesos siguen intactos. No se trasladó todo el motor reciente ni se entrenó un modelo.

- Ilustración Pro con fondo eliminado y capas cromáticas: solo se elimina el exterior conectado. Se conservan blancos interiores y colores claros con interior sólido en la paleta, evitando que desaparezcan la pupila y el pico. Los logos neutros conservan el tratamiento de sus contraformas. Sin eliminar fondo, el colibrí da exactamente el SVG previo.
- Logo Nítido: `compactMark.ts` detecta marcas neutras pequeñas (160–400 px), opacas, dispersas y con borde uniforme a partir de sus píxeles, sin nombres de archivo ni plantillas de marcas. Solo actúa con colores automáticos, preblur 0, suavizado ≥60, precisión ≤8, simplificación habilitada y sin canvas de IA externo. Quita chips minoritarios de componentes con ≥90% de una tinta; preserva puntos separados y componentes realmente mixtos. Los pinholes eliminados deben ser interiores, menores de 4 píxeles de fuente y del 1% del componente que los rodea. El ajuste de rectas/polígonos usa coordenadas de fuente, con el detector existente que rechaza curvatura coherente. Las curvas siguen siendo Bézier.
- Cursor en Logo Nítido: 383 → 133 nodos; 25 → 11 trazos. Símbolo exterior y recorte más rectos; huecos de R/O retenidos. **No afirmar paridad con Vectorizer:** sus caras grises están mejor diferenciadas que la paleta plana actual. Se probaron y descartaron cambios de recuperación de grises que introducían manchas. La restauración histórica permanece intacta.
- `RESULT_CACHE_VERSION` cambia a `engines-classic-detail-calibration-2026-11-20`; se recalculan SVG antiguos, sin borrar originales ni historial. La caché del worker invalida también al cruzar los límites de precisión/suavizado/simplificación que activan la calibración.
- `check-detail-calibration.cjs` entra por el selector real de perfiles: pico/pupila/anillo blanco a 256/512/768/960 px, Cursor real, contraformas, fuente intacta, ida/vuelta de precisión y rechazo de imágenes cromáticas/transparentes. Pruebas de puntos, rellenos mixtos, pinholes, hexágono ruidoso y círculo auténtico. `detail-calibration/unchanged.json` conserva siete hashes de SVG tomados de `d12742c`: los otros casos de muestras/fondo deben seguir idénticos byte a byte. El banco de 60 por motor sigue con sus presupuestos originales.
- Comparación visual: el usuario abrió Cursor en Vectorizer.AI; se inspeccionó «Outlines» y el resultado ampliado. No se descargó ni se usó su SVG como plantilla o dato de entrenamiento.

## Selección de perfiles conservada

El usuario pidió guardar la versión actual en un perfil aparte y confirmó: **«Actual aparte; demás como antes»**.

Hay seis opciones en «Perfil de Estudio»:

| Perfil | Motor | Valores iniciales |
| --- | --- | --- |
| Logo Nítido | Clásico, base `5b8ec9f` | Los de siempre |
| Ilustración Pro | Clásico, base `5b8ec9f` | Los de siempre |
| Tinta Monocromo | Clásico, base `5b8ec9f` | Los de siempre |
| Póster Pop | Clásico, base `5b8ec9f` | Los de siempre |
| Contorno Técnico | Clásico, base `5b8ec9f` | Los de siempre |
| **Versión reciente** | Reciente, base `5e7be99` / `331ec83` | Ilustración Pro, que estaba seleccionada en la captura |

El nuevo perfil no está seleccionado por defecto. Los controles habituales permiten ajustar sus valores. El usuario puede comparar sin restaurar toda la aplicación ni perder la imagen cargada.

## Arquitectura

- `src/engine/profileEngine.ts` decide el motor. Solo `presetId: 'recent'` usa el reciente, traducido a la semántica interna de `illustration`. Los otros cinco identificadores usan el clásico.
- `src/engine/classic/` parte de cinco módulos de la revisión `5b8ec9fb1b7869cb55ebc010048176e4b72aca20` (17/11 19:51). Las adaptaciones originales son imports, progreso y liberación de buffers. La calibración autorizada del 20 de noviembre se documenta arriba y se fija con un hash separado; los otros cuatro módulos siguen idénticos al origen.
- `src/engine/vectorizer.ts` y sus módulos habituales siguen siendo el motor reciente recuperado anteriormente de `5e7be9910e72211a9c490f7179ea5b91c672f42f` (18/11 00:41). No se aplicaron controles de precisión/tolerancia de la auditoría al producto.
- Canvas, primitivas y pesos sin cambios son compartidos. No se duplicaron pesos ni se entrenaron otros.
- `cachedVectorizer.ts` usa el selector de perfiles. Worker y respaldo sin worker recorren la misma ruta.
- La caché interna del worker conserva hasta cuatro variantes por fuente/IA e incluye el identificador del perfil; la caché local de aplicación descrita arriba añade la persistencia y límites mayores; dos perfiles con los mismos números no comparten indebidamente resultados. Cambiar fuente/IA invalida; muchas combinaciones pueden expulsar entradas. El worker no persiste al recargar; `StudioCache` recupera los resultados ya guardados antes de usarlo.
- Al calcular con otro motor se liberan los buffers de cuantización del inactivo; sus SVG terminados pueden seguir en la caché común sin conservar dos juegos grandes de memoria de trabajo.

**No hay análisis por logos separados**, selección manual ni recomposición regional. Ambos motores procesan la imagen completa. El modo interno `localProcessing` heredado no constituye una selección por logo en la interfaz.

## Interfaz que se conserva

Zythos, favicon transparente, sidebar, descargas SVG/PDF/EPS/DXF/PNG, Illustrator mediante PDF y CorelDRAW mediante SVG; zoom hasta 2000 %. Carga coordinada e invalidación de respuestas obsoletas. Escáner de actividad y fases reales de colores/fondo/contornos/ajuste. «Eliminando fondo», «Restaurando fondo» y recuperación de resultados guardados.

El panel usa radios nativos bajo el mismo fieldset y legend. Seis tarjetas quedan en tres filas de dos. Solo una queda seleccionada; no se recarga la página al cambiar perfil.

Cada motor conserva su base. La corrección acotada del pico/pupila/anillo ya se aplica también a ilustraciones cromáticas del clásico, según la calibración documentada arriba. No afirmar que todas las correcciones del reciente se trasladaron al clásico.

## Pruebas vigentes

```powershell
$env:RAYON_NUM_THREADS='2'
npm ci
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run benchmark:classic
node dev-tests/check-benchmark.cjs dev-tests/profiles/classic-structure.json
npm run build
```

- `check-profile-engine.cjs`: identidad del clásico, paridad de los cinco perfiles con el motor anterior, paridad de Versión reciente con el motor reciente de Ilustración Pro, casos que distinguen realmente ambos y cachés de perfiles/fondo aisladas.
- `check-image-loading.cjs`: HTML y main reales con Happy DOM; seis radios, ida/vuelta de perfiles, petición correcta al worker, cargas, mensajes y resultados obsoletos.
- Banco habitual: 60 SVG del motor reciente. Banco adicional: 60 SVG del clásico. Se conservan referencias y presupuestos existentes; no se relajan para acomodar el cambio.
- Las pruebas directas de `src/engine/vectorizer.ts` prueban el motor reciente. Para probar lo que usa la aplicación entrar por `profileEngine.ts` o `cachedVectorizer.ts`.
- `check-restored-release.cjs`, `check-restored-samples.cjs` y `dev-tests/restored-release/` corresponden a la restauración temporal de toda la aplicación a `5b8ec9f`; no son el contrato actual. No modificar ese manifiesto histórico para que finja coincidir.

Detalles: `dev-tests/profiles/README.md`. El aviso de tamaño de ESRGAN en Vite es conocido y no equivale a fallo de compilación.

## Historial y caché local — última petición

- Se sustituyó la barra inferior de cortina por un carrusel de miniaturas con selección y eliminación. La cortina del visor sigue funcionando y su tirador es un slider accesible por teclado (Inicio/Fin y flechas izquierda/derecha). El mensaje de procesamiento terminado permanece como anuncio accesible, sin ocupar otra barra visible.
- `src/studioCache.ts`: IndexedDB local, esquema 2 (`images`, `results`, `meta`), sin subir archivos a un servicio. Original normalizado en PNG (mismos límites de entrada), miniatura WebP de hasta 160 px y últimos parámetros/IA por imagen. La identidad se obtiene con SHA-256 del PNG normalizado para deduplicar imágenes iguales.
- Se recuperan la última imagen y sus ajustes al recargar; seleccionar una miniatura recupera el resultado completo (capas, paleta, nodos y exportación). Los parámetros de prueba de la URL se retiran al elegir otra imagen del historial, para que un reload no vuelva a abrir un fixture eliminado.
- Límites actuales: 20 imágenes, 128 resultados y 96 MiB en disco. Memoria de resultados: 24 entradas/24 MiB. Se retiran primero datos antiguos y se protege la imagen actual; los resultados consultados actualizan su antigüedad. El navegador también puede borrar almacenamiento local. No presentarlo como un archivo ilimitado ni como una copia de seguridad.
- Clave de resultados: versión de motor + hash de imagen + configuración geométrica completa + modo de IA efectivo. `localProcessing` se omite porque no existe análisis separado. Cambiar modelo/pesos o algoritmos exige actualizar `RESULT_CACHE_VERSION`; cambiar el esquema exige subir la versión de IndexedDB y mantener la migración. No se tocaron los motores ni sus pesos.
- `resultVariants.ts` reconstruye Anti-gap desde las mismas capas mediante el exportador correspondiente a cada motor; no vuelve a trazar. Las dos variantes se guardan juntas, sin permitir que la edición de paleta contamine la caché (copias independientes).
- Después de mostrar un resultado se prepara en segundo plano el fondo alternativo y, si corresponde, las variantes con IA desactivada; cada una incluye los dos estados Anti-gap. Se consulta la caché antes de cargar IA o iniciar un worker. Una configuración nueva necesita su primer cálculo: no se precalculan todas las posiciones posibles de los sliders ni se descargan todos los modelos.
- `vectorizeClient.ts`: la precarga solo usa el worker cuando está libre. Una acción del usuario la cancela inmediatamente, incluso terminando ese worker. Nunca se manda una precarga al hilo principal, tampoco si el worker falla. Los aciertos de caché no muestran escáner ni repiten su animación.
- Si falla un modelo de superresolución, el fallback determinista se guarda como IA desactivada; no se hace pasar por un resultado del modelo que falló. Una búsqueda asíncrona de caché cancela primero la IA anterior para que no pueda imponerse a una petición nueva.
- Eliminar una miniatura borra su original, miniatura y todos sus resultados de disco y memoria. El preview que ya está abierto puede seguir visible; no se vuelve a añadir automáticamente esa entrada. Una marca de inicialización permite distinguir un historial vacío por eliminación de un primer arranque. Las escrituras tardías no resucitan una entrada borrada y un error de eliminación se anuncia como error, no como éxito.
- Si el navegador rechaza almacenamiento, se conserva la sesión en memoria y la etiqueta indica que es temporal. No se pide permiso persistente extra. No hay sincronización entre dispositivos.
- Pruebas nuevas: `check-studio-cache.cjs` usa `fake-indexeddb` (solo dependencia de desarrollo) para recarga, blobs intactos, claves, clones, límites, eliminación tardía/fallida, historial vacío y cuota. Compara Anti-gap con un retrazado completo de ambos motores. `check-vectorize-client.cjs` cubre prioridad/cancelación y fallos de precarga. `check-image-loading.cjs` cubre la ausencia de la barra y el tirador por teclado, además de todas las carreras anteriores.
- Comprobado en Chrome local con archivos reales del repositorio cargados por los enlaces de prueba de la propia app: dos fondos preparados se recuperan como «guardado», el reload recupera imagen y parámetros, y seleccionar/eliminar miniaturas persiste. Esto no equivale a haber habilitado el permiso de archivos de la extensión: el selector automatizado sigue bloqueado, sin cambiar permisos del navegador.

## Interfaz y escáner — 19 de noviembre

Última petición: ajuste permanente al ancho. El lienzo a 100% ocupa todo el ancho del visor (`100cqw`, sin límite por altura), conservando proporciones; cada panel de «Lado a lado» usa todo su propio ancho. Las imágenes más altas que la ventana se pueden arrastrar incluso a 100%; el tirador sigue moviendo la cortina. El zoom se aplica sobre ese ancho base.

`syncScanViewport()` toma el rectángulo real de la imagen renderizada (incluidos zoom y desplazamiento) y posiciona el escáner exactamente sobre él. Se actualiza al cargar, cambiar zoom, arrastrar, cambiar vista y redimensionar. `scan-clip` limita el dibujo al panel correspondiente para que un zoom alto en «Lado a lado» no invada el otro panel. El texto de estado y el zoom permanecen fijos sobre el visor. El overlay de proceso mantiene siempre el mismo origen, también antes del siguiente frame.

Se corrigió además que el viewport individual quedaba con `display:grid` aunque tuviera `hidden`; ahora se oculta explícitamente al cambiar a «Lado a lado». Pruebas DOM: alineación al rectángulo real con zoom/desplazamiento y recorte de panel. Comprobado en Chrome: ancho total y coincidencia de rectángulos al 400% en ambas vistas (desviación menor de 0.02 px por redondeo). La carga por la extensión está bloqueada por su permiso de archivos locales; no afirmar que se completó una carga manual real. Las pruebas automatizadas de carga y las comprobaciones visuales se realizaron por separado, usando la muestra en el navegador.


Actualización posterior: el usuario pidió retirar los trazos decorativos y el exceso de redondeado, conservando los botones. Sidebar, visor, inspector, menús, métricas, paleta y cortina quedan sin marcos con radio de 4 px; se retiraron separadores interiores. Los botones, tarjetas de perfil seleccionables y contornos de foco conservan su estilo.

`src/scanDrawing.ts` anima el recorrido de cada path real mediante `pathLength=1` y guiones SVG. Los bordes raster se revelan con clip interpolado de 420 ms hasta las filas realmente calculadas, continuando desde la posición visible cuando llega otra franja. Los paths se dibujan en 900 ms lineales con arranques escalonados de 55 ms (retraso máximo de 350 ms); `fill: backwards` evita que se vean completos antes de su turno. El mapa raster pasa suavemente a segundo plano al llegar los vectores. Al terminar el cálculo, el mensaje es «Resultado listo · dibujando contornos…» durante el recorrido pendiente (espera máxima de 1400 ms). El estado `revealing` deja ver el resultado ya renderizado detrás del overlay, que se desvanece en 180 ms (espera máxima de 300 ms). No se retrasa la caché. Sin soporte de animación o con movimiento reducido se presenta el trazo completo de inmediato. Una nueva pasada cancela las animaciones y un token impide que su finalización antigua oculte la carga nueva, incluso durante el fundido. No se alteraron motores, parámetros ni pesos.

`check-scan-drawing.cjs` valida finalización, cancelación, movimiento reducido, fallback y espera acotada. `check-image-loading.cjs` incluye una carga nueva mientras termina la animación anterior. La prueba DOM habitual usa movimiento reducido para comprobar también el camino inmediato.


- Se quitaron las sombras decorativas de tarjetas, botones, menús, controles y visor. Se conservan bordes y contornos de foco.
- Solo queda **Colibrí Prisma** en las muestras de la interfaz; los otros generadores siguen como fixtures de pruebas.
- Los cuatro modos de vista están en el sidebar izquierdo; el zoom (hasta 2000%) está abajo, centrado dentro del visor. Las métricas pasan al inspector para dar altura a la imagen.
- En escritorio, a partir de 1001 px, la columna del visor usa `position: sticky`; en móvil los paneles se apilan. La imagen se ajusta al ancho disponible sin el antiguo tope de 440 px, conservando proporción; ver la última petición arriba. El ajuste también se aplica al modo lado a lado.
- El selector `param-ai-model` usa `appearance: base-select` con opciones personalizadas en navegadores compatibles; conserva un select nativo en los demás. No se reemplazó su interacción de teclado.
- `scanPreview.ts` calcula bordes RGB **y alfa** sobre una copia de como máximo 512 px; envía franjas reales completadas de 48 filas, con cancelación entre tareas. Es una previsualización para la interfaz, no un nuevo refiner ni una modificación de la imagen de entrada.
- Ambos motores emiten `vectorPreview` con el `pathData` real al terminar cada capa. `main.ts` acumula esos trazos sobre el mapa de bordes. No hay un barrido periódico simulado: la línea marca el avance real de las filas calculadas. Una imagen rápida puede completarse antes de que se perciban todas las actualizaciones.
- Se vacían las previsualizaciones y mensajes anteriores al comenzar; se mantiene el filtrado de progreso obsoleto por ID/token. Los aciertos de caché siguen siendo inmediatos, sin repetir la animación.
- La geometría, selección de motores, parámetros y pesos permanecen iguales. El guard de procedencia solo descuenta la nueva línea de notificación de trazos; no se relajaron hashes ni presupuestos.
- `check-scan-preview.cjs` comprueba bordes de rectángulos, fondo plano sin bordes inventados, transparencia (también blanco), cobertura de filas, límite de resolución, cancelación y entrada intacta. La prueba de perfiles verifica además que los trazos emitidos coinciden con los del SVG terminado; la de carga comprueba limpieza entre pasadas.
- Verificación real en Chrome: visor mantiene su posición al desplazar 541 px, selector nativo personalizado abierto, y vista móvil de 390 px sin desbordamiento horizontal. Se observó el mapa de bordes progresivo del colibrí. Las capturas CDP de pestañas de fondo pueden fallar; usar la pestaña creada y activa, con `tab.screenshot` y restablecer el viewport al terminar.

Comprobados: conjunto completo de pruebas, procedencia y paridad de motores, pruebas nuevas del escáner y compilación. No se entrena ningún modelo en este cambio de UI. La publicación se realiza por push a `main`; comprobar después READY y recursos del dominio principal.

## Investigación anterior

El usuario había aclarado que comparó archivos de distinta calidad. Después de recuperar la versión reciente completa, decidió conservarla como opción aparte y recuperar el motor anterior para los cinco perfiles habituales. Esta es la decisión vigente; no volver a sustituir todo el producto por fechas.

Los diagnósticos locales de hoy están en `dev-tests/history-audit/` y su continuidad archivada en `CONTINUIDAD_POST_AUDITORIA.md`. Se compararon el PNG `logos-reconstruido.png` (1200 × 700), `av_28077.webp` (5000 × 2813), copias antiguas y seis estados de motor anteriores a Git. No identificaron de forma concluyente una versión universalmente «casi perfecta». No activar sus controles experimentales en producción por una media ni presentarlos como una mejora publicada.

El historial permanece intacto, con las ramas locales `archive/refinement-before-restore-2026-11-18` y `archive/restored-8pm-before-reapply-2026-11-18`. No se reescribieron commits ni se usó push forzado.

## Repositorio y publicación

- Carpeta: `C:/Users/Dell/Downloads/zythoscodex`.
- GitHub privado: `https://github.com/sedphotord/zythos-vector-studio`, rama `main`.
- Producción: `https://zythos.vercel.app`.
- Equipo: `willksoft`, ID `team_eKsWFs5njxrH6T1PlAVHwQlp`.
- Proyecto: `zythos-vector-studio`, ID `prj_YDaTtzX3z9bH885wKz52FL7wJE9k`.
- Push a main publica automáticamente. Probar antes y verificar luego SHA, READY y recursos del dominio principal. GitHub Actions se ejecuta por separado y no bloquea automáticamente el despliegue.

Esperar la evaluación del usuario antes de cambiar de nuevo los motores. Comparar siempre el mismo archivo, tamaño, perfil y parámetros; no prometer perfección ni porcentajes de igualdad con Vectorizer.
