# Banco de logos planos

Se seleccionaron 500 referencias del catálogo [gilbarbara/logos](https://github.com/gilbarbara/logos/tree/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183). El manifiesto conserva el nombre de origen, la revisión, el SVG y su SHA-256. La selección usa un orden determinista y excluye SVG con texto que requiere fuentes, imágenes incrustadas y degradados. Se retiene un diseño por prefijo de identificador y se excluyen duplicados de render exactos. Esto reduce duplicados pero dos marcas emparentadas pueden usar nombres distintos.

Los primeros 200 diseños pertenecen a calibración. Los otros 300 se reservan para evaluar candidatos ya elegidos. Todas las variantes de un mismo SVG están en el mismo grupo. Este catálogo tiene un sesgo hacia marcas tecnológicas. Las muestras difíciles del proyecto, como Cursor y Colgate, siguen siendo controles adicionales.

Desde la raíz del proyecto, con las dependencias instaladas:

- `node dev-tests/logo-bank/generate.cjs` verifica los SVG del manifiesto y genera los 10 000 archivos de entrada en `inputs/`.
- `node dev-tests/logo-bank/measure.cjs calibration 3 80 jpeg55` vectoriza tres diseños con el perfil Logo Nítido. Emite una fila JSON por resultado con error de color, métricas de borde y número de nodos.
- Para medir otra combinación, usar el grupo, número de diseños, tamaño y variante en ese orden. El resultado se compara sobre blanco con la referencia SVG en el mismo encuadre a 256 px. La medida de borde usa un umbral de luminosidad y puede omitir transiciones entre colores de brillo parecido. No sustituye la revisión de nodos, huecos o transparencia.

Cada diseño tiene cinco tamaños de lienzo (32, 48, 80, 160, 320 px) y cuatro condiciones (PNG transparente, PNG blanco, PNG blanco con margen amplio y JPEG sobre blanco de calidad 55). El número de entradas es el número de diseños multiplicado por veinte.

## Selección automática de paleta en Logo Nítido

La comparación usa la paleta automática y genera una candidata de dos a cuatro colores cuando el raster tiene fondo claro opaco y de una a tres tintas visualmente firmes. Las mezclas de antialiasing y los bordes JPEG se descartan antes de contar colores, para que no se conviertan en tintas falsas. El selector renderiza las capas y su trazo anti-gap, compara cambios locales de color y silueta, y cuenta huecos y componentes a dos umbrales. Cada candidato debe ahorrar al menos el 15 % de los nodos. Por debajo de 64 px se conserva el trazado de partida. Al eliminar fondo, se conserva también cuando hay blanco opaco en primer plano.

Para reproducir la auditoría, generar primero las entradas y ejecutar `node dev-tests/logo-bank/check-adaptive.cjs calibration` y `node dev-tests/logo-bank/check-adaptive.cjs evaluation`. Cada diseño recibe una condición asignada antes de medir, alternando tres tamaños, cuatro preparaciones y ambas opciones de fondo. Solo las imágenes elegibles requieren ejecutar los dos trazados. Los informes guardan las diferencias de resultado con respecto al perfil clásico. Las métricas de borde usan un umbral y se interpretan junto con los contornos visibles.
