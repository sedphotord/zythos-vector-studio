# Zythos: continuidad de perfiles y motores

## Estado vigente — 19 de noviembre de 2026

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
- `src/engine/classic/` conserva cinco módulos de la revisión `5b8ec9fb1b7869cb55ebc010048176e4b72aca20` (17/11 19:51). Solo se adaptaron imports, notificaciones de progreso y liberación de buffers inactivos. `provenance.json` y `check-profile-engine.cjs` verifican la identidad del código original retirando únicamente esas adaptaciones.
- `src/engine/vectorizer.ts` y sus módulos habituales siguen siendo el motor reciente recuperado anteriormente de `5e7be9910e72211a9c490f7179ea5b91c672f42f` (18/11 00:41). No se aplicaron controles de precisión/tolerancia de la auditoría al producto.
- Canvas, primitivas y pesos sin cambios son compartidos. No se duplicaron pesos ni se entrenaron otros.
- `cachedVectorizer.ts` usa el selector de perfiles. Worker y respaldo sin worker recorren la misma ruta.
- La caché conserva hasta cuatro variantes por fuente/IA e incluye el identificador del perfil; dos perfiles con los mismos números no comparten indebidamente resultados. Cambiar fuente/IA invalida; muchas combinaciones pueden expulsar entradas. No persiste al recargar la página.
- Al calcular con otro motor se liberan los buffers de cuantización del inactivo; sus SVG terminados pueden seguir en la caché común sin conservar dos juegos grandes de memoria de trabajo.

**No hay análisis por logos separados**, selección manual ni recomposición regional. Ambos motores procesan la imagen completa. El modo interno `localProcessing` heredado no constituye una selección por logo en la interfaz.

## Interfaz que se conserva

Zythos, favicon transparente, sidebar, descargas SVG/PDF/EPS/DXF/PNG, Illustrator mediante PDF y CorelDRAW mediante SVG; zoom hasta 2000 %. Carga coordinada e invalidación de respuestas obsoletas. Escáner de actividad y fases reales de colores/fondo/contornos/ajuste. «Eliminando fondo», «Restaurando fondo» y recuperación de resultados guardados.

El panel usa radios nativos bajo el mismo fieldset y legend. Seis tarjetas quedan en tres filas de dos. Solo una queda seleccionada; no se recarga la página al cambiar perfil.

Cada motor conserva su comportamiento histórico, incluido el tratamiento de blancos interiores o detalles al quitar fondo. Las correcciones recientes del pico/pupila/anillo del colibrí pertenecen al motor reciente. No afirmar que todas las correcciones algorítmicas recientes se aplican también al clásico ni mezclar los dos motores silenciosamente.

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

## Interfaz y escáner — 19 de noviembre

Última petición: ajuste permanente al ancho. El lienzo a 100% ocupa todo el ancho del visor (`100cqw`, sin límite por altura), conservando proporciones; cada panel de «Lado a lado» usa todo su propio ancho. Las imágenes más altas que la ventana se pueden arrastrar incluso a 100%; el tirador sigue moviendo la cortina. El zoom se aplica sobre ese ancho base.

`syncScanViewport()` toma el rectángulo real de la imagen renderizada (incluidos zoom y desplazamiento) y posiciona el escáner exactamente sobre él. Se actualiza al cargar, cambiar zoom, arrastrar, cambiar vista y redimensionar. `scan-clip` limita el dibujo al panel correspondiente para que un zoom alto en «Lado a lado» no invada el otro panel. El texto de estado y el zoom permanecen fijos sobre el visor. El overlay de proceso mantiene siempre el mismo origen, también antes del siguiente frame.

Se corrigió además que el viewport individual quedaba con `display:grid` aunque tuviera `hidden`; ahora se oculta explícitamente al cambiar a «Lado a lado». Pruebas DOM: alineación al rectángulo real con zoom/desplazamiento y recorte de panel. Comprobado en Chrome: ancho total y coincidencia de rectángulos al 400% en ambas vistas (desviación menor de 0.02 px por redondeo). La carga por la extensión está bloqueada por su permiso de archivos locales; no afirmar que se completó una carga manual real. Las pruebas automatizadas de carga y las comprobaciones visuales se realizaron por separado, usando la muestra en el navegador.


Actualización posterior: el usuario pidió retirar los trazos decorativos y el exceso de redondeado, conservando los botones. Sidebar, visor, inspector, menús, métricas, paleta y cortina quedan sin marcos con radio de 4 px; se retiraron separadores interiores. Los botones, tarjetas de perfil seleccionables y contornos de foco conservan su estilo.

El nuevo `src/scanDrawing.ts` anima el recorrido de cada path real mediante `pathLength=1` y guiones SVG. El mapa raster pasa a segundo plano al llegar los vectores. Al terminar el cálculo, el mensaje es «Resultado listo · dibujando contornos…» durante el recorrido pendiente (650 ms por path, simultáneos; espera máxima de 750 ms). No se retrasa la caché. Sin soporte de animación o con movimiento reducido se presenta el trazo completo de inmediato. Una nueva pasada cancela las animaciones y un token impide que su finalización antigua oculte la carga nueva. No se alteraron motores, parámetros ni pesos.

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
