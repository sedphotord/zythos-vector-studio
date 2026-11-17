# PRD: Zythos Vector Studio

**Versión:** 2.0  
**Fecha:** 14 de noviembre de 2026  
**Estado:** Aprobado para implementación  
**Estética de Diseño:** Apple Minimalist Light Mode (Cupertino Studio)

---

## 1. Visión y Resumen del Producto

**Zythos Vector Studio** vectoriza imágenes **PNG, JPG, GIF y WebP** para obtener vectores limpios en **SVG, PDF, EPS y DXF** en línea. Un motor geométrico meticuloso ajusta **círculos reales**, **líneas rectas perfectas ("todo derecho")**, **esquinas nítidas** y **curvas suaves**, para entregar un resultado matemáticamente puro y listo para imprimir o cortar de inmediato, íntegramente en el navegador del usuario sin enviar archivos a servidores externos.

La experiencia gira en torno a un **comparador interactivo Antes / Después en tiempo real**, que permite inspeccionar lado a lado o mediante cortina deslizante la diferencia entre los píxeles de la imagen original ("Antes · Raster") y las primitivas vectoriales reconstruidas ("Después · Vector"), todo enmarcado en una interfaz luminosa, táctil y minimalista inspirada en las herramientas creativas de Cupertino.

---

## 2. Objetivos y Métricas de Éxito

| Objetivo | Métrica / Criterio de Aceptación |
| :--- | :--- |
| **Fidelidad Geométrica ("Sin Deformar")** | Ajuste algebraico de **círculos reales** (Kåsa + alineación concéntrica), detección de **tramos rectos exactos** con alineación ortogonal (`0°`/`90°`) y **esquinas nítidas** con intersección de rectas. |
| **Velocidad de Respuesta** | Tiempo de vectorización **< 400 ms** para imágenes estándar. |
| **Compresión Geométrica** | Reducción de nodos **> 65%** sustituyendo escaleras de píxeles por rectas `L`, círculos/arcos exactos y splines de Bézier cúbicas `C` con continuidad tangencial **G1**. |
| **Fidelidad Perceptual** | Cuantización cromática en espacio **OKLab** muestreando interiores planos + limpieza de bordes anti-aliaseados (*Edge De-Aliasing*). |
| **Estándares Web Modernos** | Cumplimiento **100%** con `modern-web-guidance`: WCAG AA, `@layer` en CSS sin reset global `*`, controles nativos accesibles (`<input type="range">`, `<dialog closedby="any">`, Invoker Commands API) con sus respectivos fallbacks progresivos. |
| **Exportación Lista para Imprimir** | Descarga directa 100% client-side en **`.svg`**, **`.pdf`** (Vector 1.4), **`.eps`** (PostScript 3.0), **`.dxf`** (AutoCAD `CIRCLE` + `LWPOLYLINE`), **`.tsx`** (React) y **`.png` @4x**. |

---

## 3. Arquitectura del Motor Geométrico ("Meticulous Robot Fit")

El núcleo computacional de Zythos (`src/engine/vectorizer.ts` y `src/engine/exporters.ts`) opera en seis fases deterministas:

### Fase 1: Cuantización OKLab sin Contaminación de Bordes + De-Aliasing de Frontera
- Pre-procesamiento bilateral opcional (`preBlur`) y eliminación automática de fondo por flood-fill BFS en OKLab desde el perímetro + limpieza de halo anti-aliaseado de 1 px.
- Muestreo prioritario de píxeles interiores de gradiente bajo (`grad <= 45`) para descubrir los colores puros reales mediante **K-Means++ determinista** en OKLab (o umbral óptimo de Otsu en modo Monocromo).
- **2 pasadas de Edge De-Aliasing**: los píxeles de borde entre dos regiones sólidas asignados erróneamente a un tercer color intermedio de transición se reasignan al color puro dominante de su vecindad `3×3`, eliminando bandas fantasma en los bordes.
- Limpieza morfológica anti-motas (`minArea`).

### Fase 2: Extracción Topológica de Contornos + Suavizado de Escaleras entre Esquinas
- Extracción exacta de bucles cerrados dirigidos (exteriores horarios, huecos antihorarios para `fill-rule="evenodd"`).
- Detección multi-escala de **vértices de esquina real** mediante dirección cordal a ventana `k = 4..6` píxeles y máximos locales de curvatura angular.
- Suavizado gaussiano 1D de las escaleras de píxeles entre esquinas manteniendo fijos los vértices de esquina.

### Fase 3: Detector Algebraico de Círculos Reales (Kåsa + Alineación Concéntrica)
- Ajuste de círculo `(cx, cy, R)` por mínimos cuadrados algebraicos de Kåsa para bucles sin esquinas agudas.
- Verificación mediante error radial cuadrático medio (`rmsRadialError`) y desviación máxima (`maxRadialDev`).
- Alineación concéntrica de centros `(cx, cy)` cercanos (`< 2.2 px`).
- Emisión exacta mediante 4 curvas de Bézier cúbicas con `κ = 0.5522847498` (preservando sentido horario/antihorario para huecos) y registro de la primitiva `{ cx, cy, r }` para DXF y telemetría.

### Fase 4: Clasificador de Segmentos — Rectas Exactas ("Todo Derecho"), Arcos y Curvas Bézier G1
- **Líneas Rectas Exactas:** Si la desviación perpendicular máxima de la cadena entre dos esquinas `A` y `B` es `<= 1.15 px`, se colapsa en un único segmento recto `L`.
- **Alineación Ortogonal (`0°`/`90°`):** Los segmentos rectos dentro de `±2.2°` de la horizontal o vertical se nivelan matemáticamente y se recalculan las intersecciones exactas de las esquinas contiguas.
- **Arcos Circulares y Curvas Suaves G1:** Detección de arcos circulares en esquinas redondeadas o simplificación Ramer-Douglas-Peucker con cálculo de tangentes unitarias colineales (`G1`) para curvas de Bézier cúbicas `C` sin abolladuras ni zigzags.

### Fase 5: Primitivas Estructuradas y Telemetría
- Almacenamiento de comandos estructurados (`M`, `L`, `C`, `Z`), lista de círculos detectados, y métricas en tiempo real: **Círculos Reales**, **Rectas Exactas**, **Esquinas Nítidas**, **Curvas Bézier**, dimensiones, capas, peso y tiempo en ms.

### Fase 6: Exportación Vectorial Multi-Formato (`src/engine/exporters.ts`)
- **SVG (`.svg`)**: Limpio, con `fill-rule="evenodd"` y soporte opcional de unión anti-gap.
- **PDF (`.pdf`)**: Generador binario/ASCII PDF 1.4 puro con operadores vectoriales `m`, `l`, `c`, `h`, `f*`, `MediaBox` y tabla `xref` exacta en bytes.
- **EPS (`.eps`)**: Encapsulado PostScript 3.0 (`%%BoundingBox`, `%%HiResBoundingBox`, `eofill`) listo para preimpresión.
- **DXF (`.dxf`)**: AutoCAD Drawing Exchange con entidades nativas `CIRCLE` para círculos reales y `LWPOLYLINE` cerradas por capa.

---

## 4. Experiencia de Usuario y Sistema de Diseño (Apple Minimalist Light Mode)

### 4.1 Lenguaje Visual Cupertino Studio
- **Paleta Light Mode de Alto Contraste:**
  - Lienzo principal: `#F5F5F7`
  - Superficies translúcidas tipo Apple Glass: `rgba(255, 255, 255, 0.88)` con `backdrop-filter: blur(20px) saturate(180%)`
  - Tarjetas elevadas: `#FFFFFF`
  - Texto primario: `#1D1D1F` | Texto secundario: `#515154` (ratio >= 4.5:1)
  - Bordes de UI interactiva: `#86868B` (ratio >= 3:1 para WCAG 1.4.11)
  - Acento principal: `#0066CC` (hover `#0055B3`)
- **Tipografía:** Pila nativa del sistema (`-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif`) y monoespaciada tabular para telemetría y código SVG.

### 4.2 Escenario de Comparación Antes / Después
- **4 Modos de Inspección:**
  1. **Comparar (Cortina Antes / Después):** Superposición directa donde el raster original (`clip-path: inset(...)`) se recorta dinámicamente sobre el vector SVG mediante un `<input type="range">` accesible.
  2. **Lado a Lado:** Vista simultánea sincronizada en zoom de Raster (izquierda) y Vector (derecha).
  3. **Solo Vector:** Lienzo despejado con el resultado SVG final.
  4. **Nodos & Trazos (Rayos X):** Muestra la geometría vectorial en alambre con los nodos de anclaje resaltados para auditar la calidad de las curvas.
- **Zoom de Inspección (50% – 800%):** A partir de 200%, la capa raster cambia a `image-rendering: pixelated` para evidenciar con claridad el escalonado del mapa de bits frente a la nitidez matemática infinita del vector SVG.
- **Muestras Integradas de Estudio:** 4 gráficos generados en alta definición en canvas al instante (*Colibrí Prisma*, *Isotipo Cupertino*, *Botánica Zen*, *Sello Tipográfico*) para probar la herramienta desde el segundo cero, además de subida por archivo, arrastrar y soltar (Drag & Drop) y pegado directo (`Ctrl+V`).

---

## 5. Requisitos Funcionales y No Funcionales (`modern-web-guidance`)

### 5.1 Requisitos Funcionales
- **RF-01:** Carga de imágenes PNG, JPG, GIF y WebP vía selector de archivos, Drag & Drop, portapapeles (`paste`) y 4 muestras de estudio instantáneas.
- **RF-02:** Vectorización automática con reactividad en vivo al ajustar presets, sliders o casillas de configuración.
- **RF-03:** Comparador Antes / Después interactivo tanto por arrastre visual como por teclado sobre el slider nativo.
- **RF-04:** Inspector lateral con edición en vivo de cada color de la paleta extraída (selector `<input type="color">` + visibilidad por capa).
- **RF-05:** Exportación multi-formato lista para imprimir: descarga **`.svg`**, **`.pdf`** (Vector 1.4), **`.eps`** (PostScript 3.0), **`.dxf`** (AutoCAD), **`.png` @4x** y modal nativo para inspeccionar/copiar código **SVG Limpio** o **Componente React (`.tsx`)**.

### 5.2 Requisitos No Funcionales y Estándares Web (`modern-web-guidance`)
- **RNF-01 (`css`):** Arquitectura de estilos organizada con `@layer reset, base, theme, components, utilities;` y **cero resets globales con `*`**. Uso de propiedades lógicas, `:has()`, `:not()`, y `button:hover:not(:disabled)`.
- **RNF-02 (`slider` & `brand-consistent-forms`):** Sliders construidos sobre `<input type="range">` nativo con pseudo-elementos WebKit y Firefox en reglas separadas, `progress()` con fallback `@supports not`, sincronización JS de `--control-value`, `--attr-min`, `--attr-max`, `aria-valuetext` y foco visible (`:focus-visible`). Checkboxes con `accent-color` y fallback `@supports not (accent-color: ...)` usando `.visually-hidden`.
- **RNF-03 (`visual-effects` & `color`):** Patrón de damero de transparencia con `repeating-conic-gradient`, gradientes interpolados con `--in-oklab` / `--in-oklch` progresivos, accesibilidad cromática (iconos + texto para estados) y soporte completo de `@media (forced-colors: active)`.
- **RNF-04 (`dialog`, `light-dismiss-a-dialog`, `declarative-dialog-popover-control`):** Modal de código implementado con `<dialog closedby="any">` abierto declarativamente con `commandfor` / `command="show-modal"` y cerrado con `command="close"`, contención de scroll en `dialog:modal` y `dialog::backdrop`, sin `role="dialog"` ni `aria-modal` redundantes, acompañado de detección condicional de `invokers-polyfill` y fallback por coordenadas para `closedBy`.
