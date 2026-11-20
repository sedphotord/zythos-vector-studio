# Perfiles con motores aislados

Petición del usuario: conservar la versión actual en un perfil aparte y devolver los cinco perfiles existentes al motor anterior.

## Selección visible

- Logo Nítido, Ilustración Pro, Tinta Monocromo, Póster Pop y Contorno Técnico usan el motor de `5b8ec9f` (17/11/2026 19:51).
- **Versión reciente** usa el motor conservado de `5e7be99`, publicado de nuevo en `331ec83`. Empieza con los ajustes de Ilustración Pro, que era el perfil seleccionado en la captura del usuario. Los controles habituales siguen permitiendo ajustar sus valores.
- Ambos procesan la imagen completa. No hay selección manual, detección por logos ni recomposición regional.
- El escáner, las cargas y la caché son compartidos. La clave incluye el perfil original, por lo que «Ilustración Pro» y «Versión reciente» no reutilizan indebidamente el SVG del otro aunque sus valores iniciales coincidan.

La selección no promete mejora universal. El 20/11 el usuario autorizó una calibración acotada del clásico: blancos interiores y detalles en ilustraciones cromáticas sin fondo, y limpieza de JPEG neutros pequeños en Logo Nítido. Se documenta en `CONTINUIDAD_IA.md`; no se sustituyó el clásico por el reciente. Los tonos del símbolo de Cursor todavía quedan más simplificados que en Vectorizer.AI.

Los hashes de los helpers y pesos compartidos también se comprueban. Si una mejora futura necesita cambiarlos solo para el motor reciente, primero separar la dependencia clásica; no actualizar ese hash para ocultar que cambió el motor preservado.

## Código

`src/engine/profileEngine.ts` es el punto de selección del motor que usa `cachedVectorizer.ts`, tanto en el worker como en el respaldo sin worker. El perfil `recent` se traduce internamente a `illustration` al llamar al motor reciente, conservando sus condiciones específicas. Los cinco identificadores anteriores van al motor clásico.

`src/engine/classic/` conserva la base de cinco módulos de `5b8ec9f`. Se adaptaron imports, progreso y liberación de buffers. `provenance.json` mantiene los hashes de origen y fija por separado la calibración autorizada de `vectorizer.ts`; los cuatro módulos restantes conservan la comprobación histórica. `compactMark.ts` solo se usa por el clásico bajo condiciones explícitas de imagen y parámetros. Canvas, primitivas y pesos compartidos no cambiaron; no hubo entrenamiento.

El módulo `src/engine/vectorizer.ts` sigue siendo el motor reciente. Sus consumidores de desarrollo directos no pasan automáticamente al clásico; la aplicación entra por `profileEngine.ts`. Mantener esta distinción al evaluar versiones.

Al calcular con otro motor se liberan los buffers de cuantización del que queda inactivo. Los SVG finales guardados siguen disponibles en la caché común, sin retener dos juegos grandes de buffers de trabajo. Esta adaptación de memoria tampoco modifica la geometría del clásico y se excluye expresamente de su comprobación de identidad.

## Comprobaciones

```powershell
npm test
npm run benchmark
node dev-tests/check-benchmark.cjs
npm run benchmark:classic
node dev-tests/check-benchmark.cjs dev-tests/profiles/classic-structure.json
npm run build
```

- Identidad de los módulos históricos y hash explícito de la calibración autorizada; siete SVG completos no afectados idénticos a `d12742c`.
- Los cinco perfiles producen el mismo SVG que una llamada directa al motor clásico con esos parámetros.
- Versión reciente produce el mismo SVG que el motor reciente con Ilustración Pro; se comprueba una entrada que diferencia los motores para evitar una prueba vacía.
- Cambiar entre motores y estados de fondo mantiene cachés independientes.
- DOM real: seis radios en el mismo grupo, selección exclusiva y cambio de ida/vuelta que envía el perfil correcto al worker.
- Dos bancos de 60 SVG, con los presupuestos existentes intactos. El banco habitual evalúa el motor reciente y el adicional evalúa el clásico. Las referencias no se sustituyeron para acomodar el cambio.

Las cinco tarjetas existentes y la nueva mantienen el sistema visual del panel. La última tarjeta solo ocupa toda la fila cuando el número de etiquetas es impar; con seis opciones quedan tres filas de dos.
