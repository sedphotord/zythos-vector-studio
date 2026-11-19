# Zythos: continuidad de perfiles y motores

## Estado vigente — 18 de noviembre de 2026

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

Detalles: `dev-tests/profiles/README.md`. El aviso de tamaño de ESRGAN en Vite es conocido y no equivale a fallo de compilación. La automatización visual del navegador sigue fallando al iniciar por un error de archivos del kernel; no confundir las pruebas DOM con una inspección visual real en escritorio/móvil.

Comprobado localmente: conjunto completo de pruebas, paridad/aislamiento de motores, banco clásico de 60 SVG con los presupuestos existentes y compilación pasan. El control habitual del banco reciente también pasa. Recursos de la compilación: `index-DV2tGDHy.js`, `index-D4NV2xB5.css`, `vectorize.worker-0j67Dfnk.js`. En publicación verificar identidad de estos recursos y presencia de las seis opciones; la revisión automática completa ejecuta ambos bancos de nuevo.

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
