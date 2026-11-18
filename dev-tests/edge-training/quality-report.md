# Verificación del 17 de noviembre de 2026

Se evaluaron diez marcas reservadas, degradadas a 32, 48 y 80 px: Adidas, Audi, Coca-Cola, Dell, FedEx, GitHub, IKEA, Intel, Nike y Samsung. Cada entrada se vectorizó con y sin el refinador opcional: 60 SVG. Las referencias de este banco proceden de Simple Icons; no son resultados de Vectorizer.AI. El error es la diferencia media RGB sobre 255, medida al renderizar el SVG a 192 px.

| Variante | Error anterior | Error actual | Nodos anteriores | Nodos actuales |
| --- | ---: | ---: | ---: | ---: |
| Motor sin refinador | 4,5491 | 4,5714 | 128,63 | 100,30 |
| Refinador opcional | 3,9116 | 3,9217 | 153,23 | 129,70 |

Se redujeron los nodos un 22,0 % y un 15,4 %, respectivamente. La pequeña variación de error es un coste de simplificación, no una mejora de fidelidad. Se descartó un ajuste más agresivo que reducía más nodos pero deformaba las letras, especialmente Dell.

Se conservan los 14/30 casos de cada variante que ya coincidían con la estructura de referencia en tres umbrales. Esto NO significa que los restantes estén resueltos. Coca-Cola y FedEx a baja resolución siguen perdiendo huecos y trazos; algunos defectos ya están presentes en la entrada degradada. Los recuentos sobre raster son un diagnóstico, no una demostración de la topología vectorial.

El refinador ahora rechaza cambios que unan, separen o cierren partes cuando la entrada proporciona evidencia estructural estable. No se sustituyeron los pesos: los candidatos anteriores aún tenían regresiones. La protección se comprueba con ejemplos de huecos, separaciones, trazos partidos y correcciones admisibles. No altera los 60 resultados de referencia de este banco: su utilidad aquí queda comprobada mediante casos estructurales controlados, no como una mejora observada en esas marcas.

## Comparación visual de la lámina

Se generaron y revisaron 65 regiones (64 logos y una franja recortada) de `av_28077.webp` contra el SVG que proporcionó el usuario. Cada página incluye original, resultado Zythos, contornos y nodos Zythos, y contornos del SVG de Vectorizer.AI:

- [Samsung, Oracle, Pepsi, IKEA y otros](../vai/current/page-1.png)
- [Citi, Dell, Zara, Thomson Reuters y otros](../vai/current/page-2.png)
- [Colgate, Nestlé, Audi, Ford y otros](../vai/current/page-3.png)
- [Cartier, Allianz, Tiffany, Shell y otros](../vai/current/page-4.png)
- [Franja recortada](../vai/current/page-5.png)

Persisten diferencias en remates y curvas de letras, puntos pequeños de Thomson Reuters y detalles de Nestlé, Hermès, Porsche y Jack Daniel’s. Las capas metálicas y degradadas siguen produciendo numerosos contornos en Honda, Volkswagen, Audi y Ford. La comparación no certifica igualdad con Vectorizer.AI. La automatización del navegador falló al iniciar por un error de archivos del entorno; se comparó el SVG real aportado, no una sesión nueva del sitio.

## Reproducir y detectar regresiones

```powershell
npm ci
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run build
node dev-tests/compare-reference.cjs C:/Users/Dell/Downloads/logos-reconstruido.svg
```

`npm test` verifica las cuatro muestras, sus detalles pequeños y el fondo exterior, 40 posiciones del menú y la estructura de PDF, EPS y DXF. `check-pdf.py` es una comprobación independiente opcional con PyMuPDF, Pillow y NumPy: los cuatro PDF siguen siendo vectoriales y su diferencia respecto al SVG está entre 0,119 y 0,377/255.

La comprobación del banco impide perder casos, empeorar más de 0,15/255 en una muestra, elevar el error medio más del 1 %, perder estructuras previamente correctas o aumentar el promedio de nodos. Los límites son presupuestos explícitos para este banco; no garantizan calidad universal. GitHub Actions ejecuta las pruebas y la compilación al subir cambios y en propuestas de cambios.

## Trabajo pendiente

Procesamiento independiente de regiones de láminas para conservar su resolución y paleta local; ajuste conjunto de formas repetidas que todavía no se reconocen; recuperación fiable de tipografías pequeñas; selección de pesos basada también en estructura y no solo en error visual; comprobación visual del navegador y descargas en dispositivos reales. Vercel todavía rechaza la conexión Git del repositorio privado por falta de acceso de su integración, por lo que la publicación actual se hace directamente con la cuenta autorizada.
