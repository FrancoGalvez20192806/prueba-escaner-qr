# Instrucciones de implementación: nuevo escáner QR (zxing-wasm) en GPS Ubicaciones

> **Para Adrian:** este documento está escrito para que lo lea Claude (Claude Code u otro asistente)
> y haga la implementación en el repositorio de la app web. Abre Claude **dentro del repositorio de
> la app** y pégale este mensaje:
>
> ```text
> Lee completo https://github.com/FrancoGalvez20192806/prueba-escaner-qr/blob/main/INSTRUCCIONES-IMPLEMENTACION.md
> y sigue sus instrucciones para reemplazar el escáner QR de esta app. Trabaja en una rama nueva,
> no toques main y no hagas merge. Antes de escribir código, muéstrame el plan con los archivos
> que vas a cambiar.
> ```
>
> Si Claude no puede abrir enlaces, clona el repositorio de referencia
> (`git clone https://github.com/FrancoGalvez20192806/prueba-escaner-qr`) y dile que lea este archivo.

---

## 0. Instrucciones para Claude (léelas primero)

Eres el ingeniero que implementa este cambio en la app web **GPS Ubicaciones** (Next.js, desplegada
en Vercel en `https://gps-ubicaciones-app.vercel.app`). El repositorio donde estás trabajando es el
de esa app. Este documento vive en otro repositorio, `FrancoGalvez20192806/prueba-escaner-qr`, que
contiene el **prototipo ya validado en iPhone** y el **código de referencia** que debes reutilizar.

Reglas de trabajo:

1. **Crea una rama nueva** (por ejemplo `feat/escaner-qr-zxing`). **No hagas commit en `main`,
   no hagas merge y no despliegues a producción.** El merge lo decide el equipo después de probar
   la vista previa de Vercel.
2. **Antes de escribir código**, ubica los archivos reales (sección 4), y presenta a Adrian un plan
   breve: qué archivos cambias, cuáles agregas y cuáles no tocas. Espera su visto bueno.
3. **Cambia solo el escáner QR.** Todo lo demás debe comportarse exactamente igual (sección 3).
4. **Reutiliza el código de referencia tal cual** (sección 5). Está probado. No reescribas el
   algoritmo de lectura, no cambies las constantes de `PASSES` y no cambies las opciones del worker
   sin una razón medida.
5. Si algo de este documento no coincide con lo que encuentras en el código (nombres, estructura,
   versión de Next o React), **adapta la integración, no el motor**, y explícale a Adrian la
   diferencia. Si una decisión es de producto (por ejemplo, bloquear QR que no sean VIN), **pregunta;
   no la inventes**.
6. No agregues dependencias de npm para el escáner. El motor va como archivos estáticos en `public/`.

---

## 1. Contexto y problema

Los operarios escanean un QR pegado en el canto interno de la puerta de cada vehículo. El QR contiene
el **VIN** (17 caracteres). Con el VIN, la app guarda la ubicación GPS del vehículo
(`POST /api/scans/save`) o, en modo manual, permite completar zona y fila.

- Los operarios con **iPhone** usan esta app web. Los de Android usan una APK aparte (Flutter + ML
  Kit), que **no** forma parte de este cambio.
- Problema: el escáner actual solo lee si el teléfono está **recto, de frente y a la distancia
  justa**. Inclinado, lejos o cerca, no lee o tarda muchos segundos.

Causas (verificadas en el código publicado de la app):

| Causa | Efecto |
|---|---|
| Librería `html5-qrcode` 2.3.8 (sin mantenimiento desde 2023), motor ZXing-js | Decodificador débil ante perspectiva, desenfoque y tinta corrida |
| `qrbox: { width: 250, height: 250 }` | Solo analiza un cuadro pequeño del centro; QR lejano queda chico, QR cercano se sale |
| Sin `videoConstraints` de resolución | El navegador entrega video de baja resolución |
| `fps: 10` | Pocos intentos por segundo |
| `aspectRatio: 1` | Recorta aún más la imagen útil |

Las etiquetas son de impresión térmica, pequeñas (~2 cm), y algunas tienen la tinta corrida.

## 2. Evidencia: por qué este cambio

### Prueba de campo en iPhone (iOS 26.2.1, Safari), mismos vehículos con los dos motores

| Condición | Motor | Leídos | Tiempo mediano | Peor tiempo |
|---|---|---|---|---|
| Inclinado | **Nuevo (zxing-wasm)** | 9 de 9 | **0,13 s** | 1,40 s |
| Inclinado | Actual (html5-qrcode) | 9 de 9 | 4,92 s | 14,35 s |
| Lejos (más de 50 cm) | **Nuevo (zxing-wasm)** | 4 de 4 | 1,65 s | 2,87 s |
| Normal | Nuevo / Actual (mismo vehículo) | 1 / 1 | 1,29 s / 8,19 s | — |

Las 16 lecturas del motor nuevo dieron VIN válido (17 caracteres y dígito verificador correcto),
en varias marcas (prefijos LVT, LVM, WAU, VSS). Conclusión del equipo: el motor nuevo resuelve el
problema y se aprueba su implementación.

### Pruebas automáticas (cámara simulada en Chromium con fotos reales de etiquetas)

| Escenario | Actual | Nuevo |
|---|---|---|
| Etiqueta normal / inclinada ~45° / lejos + inclinada | 0 de 3 (15 s cada uno) | 3 de 3 (~0,1 s) |
| Etiqueta con tinta corrida: normal / inclinada / lejos + inclinada | 0 de 3 | 3 de 3 |
| Control: QR limpio y grande | lee | lee |

El código de referencia de la sección 5 además se probó así:
- TypeScript estricto con React 18 y con React 19: sin errores.
- Build de producción de **Next.js 16.5** (`next build` + `next start`): `/qr/zxing_reader.wasm` se
  sirve como `application/wasm`, y el hook lee la etiqueta difícil sin errores.
- Flujo GPS simulado (leer → guardar → `resume()` → leer otra vez, 3 ciclos), flujo manual
  (leer → `stop()` apaga la cámara) y permiso de cámara denegado (mensaje claro, sin "undefined").

## 3. Alcance

**Se cambia:**
- El motor del escáner: `html5-qrcode` → `zxing-wasm` 3.1.9 en un Web Worker, mediante el hook
  `useQrScanner` (código de referencia).
- La vista de la cámara (el `<div id="qr-reader">` que llenaba html5-qrcode) pasa a ser un `<video>`
  controlado por el hook, con un marco guía visual.
- El mensaje de error al abrir la cámara: hoy muestra **"❌ undefined"** (ver 4.3). Debe mostrar
  `scanner.error`, que ya viene en español y explica qué hacer.
- Se agrega: validación visual del VIN (aviso, sin bloquear; ver 6.6) y linterna donde el
  dispositivo la soporte (Android; iOS Safari no la expone).

**NO se cambia (debe quedar idéntico):**
- La API y lo que se envía: `POST /api/scans/save` con el mismo cuerpo (`qr`, `lat`, `lng`, `acc`,
  `usuario`, o `zonaManual` en modo manual). El valor `qr` sigue siendo el texto leído del QR.
- Los modos **GPS / Manual** y **Rápido (1x) / Alta Precisión (5x)** (este último es de GPS, no del
  escáner), el cálculo del promedio GPS, los mensajes de estado, el historial (`gps_scans_history`),
  el aviso de despacho/picking.
- El ingreso manual del VIN ("O Escribir VIN Manualmente"), la búsqueda en inventario
  (`/api/inventario/buscar`), y las pestañas **Buscar**, **Mapa** y **Zonas**.
- El login y la sesión.
- La APK de Android.

## 4. Cómo funciona hoy el escáner (para ubicarlo en el código)

### 4.1 Cómo encontrarlo

Busca en el repositorio:

```bash
grep -rn "html5-qrcode\|Html5Qrcode\|qr-reader\|qrbox" --include=*.{ts,tsx,js,jsx} . | grep -v node_modules
grep -rn "Apunta al código QR\|VIN capturado\|/api/scans/save" --include=*.{ts,tsx,js,jsx} . | grep -v node_modules
```

Debe aparecer un componente cliente (pestaña **Scanner**) que importa `html5-qrcode` de forma
dinámica (`await import("html5-qrcode")`) y renderiza
`<div id="qr-reader" className="w-full rounded-lg overflow-hidden bg-gray-900 mb-4" style={{ minHeight: 300 }} />`.

### 4.2 Flujo actual (reconstruido del bundle publicado; los nombres reales pueden variar)

Refs y estado que usa el componente (nombres aproximados):
- `scannerRef` — instancia de `Html5Qrcode`.
- `isRunningRef` — si la cámara está corriendo.
- `processingRef` — cerrojo para procesar una sola lectura a la vez.
- `mountedRef` — si el componente sigue montado (se revisa después de cada `await`).
- `modeRef` — `"gps"` o `"manual"`.
- `setScanning(bool)`, `setMessage(text)`, `setVin(text)`.

Función `startScanner()` (en el bundle se llama `es`):

```js
const { Html5Qrcode } = await import("html5-qrcode");
// si ya había instancia: stop() y clear()
const scanner = new Html5Qrcode("qr-reader");
await scanner.start(
  { facingMode: "environment" },
  { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1 },
  async (decodedText) => {
    if (processingRef.current) return;
    processingRef.current = true;
    await scanner.stop();                          // apaga la cámara
    setScanning(false);
    if (modeRef.current === "manual") {
      setVin(decodedText);
      setMessage("✓ VIN capturado. Completa zona y fila.");
      processingRef.current = false;
      await scanner.clear();                       // queda apagada hasta que el usuario guarde
    } else {
      setVin(decodedText);
      saveWithGps(decodedText).finally(() => {     // obtiene GPS (1 o 5 lecturas) y POST /api/scans/save
        processingRef.current = false;
        if (mountedRef.current) startScanner();    // vuelve a abrir la cámara para el siguiente
      });
    }
  },
  () => {}
);
setScanning(true);
setMessage("📷 Apunta al código QR");
// catch (e) { setMessage(`❌ ${e.message}`); setScanning(false); }
```

### 4.3 El error "undefined"

En el `catch` de `startScanner()`, `html5-qrcode` lanza a veces un **string** (no un `Error`). Entonces
`e.message` es `undefined` y la pantalla muestra **"❌ undefined"** (pasa, por ejemplo, en una PC sin
cámara trasera). El hook nuevo resuelve esto: expone `scanner.error` con un mensaje en español.

## 5. Archivos de referencia (repositorio `prueba-escaner-qr`)

| Archivo en `prueba-escaner-qr` | Destino en la app | Qué es |
|---|---|---|
| `integracion/public/qr/qr-worker.js` | `public/qr/qr-worker.js` | Web Worker que decodifica con zxing-wasm |
| `integracion/public/qr/zxing-reader.js` | `public/qr/zxing-reader.js` | zxing-wasm 3.1.9, build IIFE del lector (sin modificar) |
| `integracion/public/qr/zxing_reader.wasm` | `public/qr/zxing_reader.wasm` | Motor zxing-cpp compilado (≈ 940 KB, sin modificar) |
| `integracion/public/qr/LICENSE-zxing-wasm` | `public/qr/LICENSE-zxing-wasm` | Licencia MIT (conservarla) |
| `integracion/referencia/useQrScanner.ts` | p. ej. `lib/qr/useQrScanner.ts` | Hook de React: cámara + bucle de lectura + errores |
| `integracion/referencia/vin.ts` | p. ej. `lib/qr/vin.ts` | `normalizeVin`, `isVinFormat`, `vinCheckDigitOk` |
| `app.js`, `worker.js`, `index.html` (raíz) | — (no copiar) | Prototipo probado en iPhone, solo como referencia |

Copia los cuatro archivos de `public/qr/` **byte por byte**: no los minifiques, no los pases por el
bundler y no los cargues desde un CDN.

Funcionamiento del hook (`useQrScanner`):

- `start()`: abre la cámara trasera con `facingMode: { ideal: "environment" }` y
  `width/height: { ideal: 1920/1080 }`. Si el equipo rechaza la resolución (`OverconstrainedError`),
  reintenta solo con la cámara trasera. Activa el enfoque continuo si existe. Empieza a decodificar.
- Bucle de lectura: en cada vuelta toma un cuadro del `<video>`, lo dibuja en un canvas y lo envía al
  worker. **Hay como máximo un cuadro en proceso**: el siguiente se toma cuando el worker responde.
  Las vueltas alternan 5 pasadas (`PASSES`):
  - imagen completa reducida a 1280 px;
  - recorte central del 80 % ampliado 1,5×;
  - recorte central del 50 % ampliado 2×;
  - binarizadores `LocalAverage` / `GlobalHistogram`, con y sin filtro de ruido.

  **El recorte ampliado es lo que permite leer las etiquetas lejanas o con la tinta corrida**: no
  lo quites.
- Al leer: deja de decodificar (la cámara **sigue encendida**), pone `status = "paused"`, vibra donde
  se pueda y llama **una sola vez** a `onDetected(texto)`. El texto llega sin espacios en los
  extremos, con el contenido original del QR.
- `resume()`: vuelve a decodificar sin reabrir la cámara. Es más rápido que el `stop` + `start` de
  hoy y evita que Safari muestre de nuevo el indicador de cámara.
- `stop()`: apaga la cámara (detiene los tracks y quita el `srcObject`).
- Al pasar a segundo plano (`visibilitychange`), apaga la cámara. Al volver, la reabre si estaba
  escaneando.
- Al desmontar el componente: apaga la cámara y termina el worker.
- `status`: `"idle" | "starting" | "scanning" | "paused" | "error"`. `error`: texto en español o `null`.
- `torchSupported`, `torchOn`, `toggleTorch()`: linterna, solo donde el navegador la expone.

## 6. Pasos de implementación

### 6.1 Rama
```bash
git checkout main && git pull
git checkout -b feat/escaner-qr-zxing
```

### 6.2 Archivos estáticos del motor
Copia `integracion/public/qr/*` a `public/qr/` de la app. Luego, con `npm run dev`, verifica:
- `http://localhost:3000/qr/qr-worker.js` → 200, JavaScript.
- `http://localhost:3000/qr/zxing_reader.wasm` → 200, `Content-Type: application/wasm`.

**Revisa lo que podría bloquear esas rutas** (la app tiene login):
- **`middleware.ts`**: si protege rutas o redirige al login, asegúrate de que `/qr/*` quede
  excluido del `matcher`, como suelen estarlo `_next/static` y los archivos estáticos. Si el worker
  recibe un HTML de login en lugar del JS, el escáner no arranca.
- **`basePath` en `next.config`**: si existe, la URL del worker debe incluirlo. Pásala con la opción
  `workerUrl` del hook.
- **Content-Security-Policy** (en `next.config` headers, en el middleware o en `vercel.json`): si
  existe, debe permitir `worker-src 'self'` y `script-src 'self' 'wasm-unsafe-eval'`. Sin esto, el
  WebAssembly no compila en Safari ni en Chrome.

### 6.3 Código del hook
Copia `useQrScanner.ts` y `vin.ts` a una carpeta de utilidades de la app (por ejemplo `lib/qr/`).
Ajusta solo las rutas de importación al alias del proyecto (`@/lib/qr/...`). Si el proyecto es
JavaScript sin TypeScript, convierte los dos archivos quitando los tipos, **sin cambiar la lógica**.
El archivo ya trae `"use client"` y no toca `window` ni `navigator` durante el render, así que es
seguro con SSR y con el App Router.

### 6.4 Reemplazar el escáner en el componente de la pestaña Scanner

1. Elimina el import dinámico de `html5-qrcode`, la instancia (`scannerRef`) y las llamadas
   `start/stop/clear` de html5-qrcode.
2. Usa el hook:

```tsx
import { useQrScanner } from "@/lib/qr/useQrScanner";
import { normalizeVin, isVinFormat, vinCheckDigitOk } from "@/lib/qr/vin";

// dentro del componente:
const handleDetected = useCallback((text: string) => {
  // cerrojo existente: se puede mantener por seguridad, aunque el hook ya entrega una sola lectura
  if (processingRef.current) return;
  processingRef.current = true;
  setScanning(false);

  const vin = text; // enviar a la API exactamente el texto leído (ya viene con trim)
  // Aviso visual (no bloquea; ver 6.6):
  const n = normalizeVin(vin);
  const vinWarning = !isVinFormat(n)
    ? "⚠️ El QR no parece un VIN de 17 caracteres."
    : !vinCheckDigitOk(n) ? "⚠️ El dígito verificador del VIN no coincide." : null;

  if (modeRef.current === "manual") {
    setVin(vin);
    setMessage(vinWarning ?? "✓ VIN capturado. Completa zona y fila.");
    processingRef.current = false;
    scanner.stop();                    // equivale al stop() + clear() de hoy
  } else {
    setVin(vin);
    saveWithGps(vin).finally(() => {   // la misma función de hoy, sin cambios
      processingRef.current = false;
      if (mountedRef.current) {
        setScanning(true);
        scanner.resume();              // en lugar de volver a crear el escáner
      }
    });
  }
}, [/* dependencias reales: saveWithGps, setters estables, etc. */]);

const scanner = useQrScanner({ onDetected: handleDetected });
```

   Atención a la referencia circular: `handleDetected` usa `scanner`, que se crea después. Funciona
   porque `handleDetected` solo se ejecuta más tarde, pero el linter puede quejarse. La forma limpia
   es guardar el objeto en una ref (`const scannerRef = useRef(scanner); scannerRef.current = scanner;`)
   y usar `scannerRef.current.stop()` / `.resume()` dentro del callback. El hook guarda siempre la
   última versión de `onDetected`, así que no hace falta memorizarlo con dependencias perfectas.

3. Donde hoy se llama a `startScanner()` (al entrar a la pestaña, al cambiar de modo o al terminar
   un guardado manual), llama a `scanner.start()`. Si la cámara ya está abierta y solo hay que
   seguir leyendo, usa `scanner.resume()`.
4. Donde hoy se detiene el escáner (al salir de la pestaña, al cambiar de modo, al desmontar), llama
   a `scanner.stop()`. Si las pestañas no desmontan el componente (por ejemplo, si solo lo ocultan
   con CSS), **hay que llamar a `stop()` al salir de la pestaña Scanner**: la cámara no debe quedar
   encendida mientras se usa Buscar, Mapa o Zonas.
5. Reemplaza el `<div id="qr-reader" ...>` por:

```tsx
<div className="relative w-full rounded-lg overflow-hidden bg-gray-900 mb-4" style={{ minHeight: 300, aspectRatio: "3 / 4" }}>
  <video
    ref={scanner.videoRef}
    playsInline
    muted
    autoPlay
    className="absolute inset-0 h-full w-full object-cover"
  />
  {/* Marco guía: solo visual. El motor analiza TODA la imagen, no solo el marco. */}
  {scanner.status === "scanning" && (
    <div
      aria-hidden
      className="pointer-events-none absolute left-1/2 top-1/2 w-[62%] aspect-square -translate-x-1/2 -translate-y-1/2 rounded-2xl border-[3px] border-white/85"
      style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,.18)" }}
    />
  )}
  {scanner.torchSupported && (
    <button type="button" onClick={() => void scanner.toggleTorch()}
      className="absolute right-2 top-2 rounded-md bg-black/60 px-3 py-2 text-sm text-white">
      {scanner.torchOn ? "Apagar linterna" : "Linterna"}
    </button>
  )}
</div>
```

   El `<video>` debe estar **siempre en el DOM** mientras la pestaña Scanner esté visible, también
   antes de llamar a `start()`, porque el hook necesita `videoRef.current`. No lo renderices de forma
   condicional al estado del escáner. `playsInline` y `muted` son obligatorios en iOS: sin ellos,
   Safari abre el video en pantalla completa o no lo reproduce.

### 6.5 Mensajes de error
- Donde hoy se muestra `` `❌ ${e.message}` `` al iniciar el escáner, muestra `` `❌ ${scanner.error}` ``
  cuando `scanner.status === "error"` (por ejemplo, con un `useEffect` que copie `scanner.error`
  al mensaje de estado existente).
- Revisa los otros `catch` del componente que hacen `` `❌ ${e.message}` ``. Si pueden recibir algo
  que no sea un `Error`, usa `e instanceof Error ? e.message : String(e)`. Así no vuelve a aparecer
  "undefined".

### 6.6 Validación del VIN: política
- **Por defecto, no bloquear** (el comportamiento de hoy no valida): si el texto no tiene formato
  de VIN o el dígito verificador no coincide, muestra el aviso y procesa igual que hoy.
- Todas las etiquetas probadas traen dígito verificador válido. Si el equipo decide **rechazar**
  QR que no sean VIN, hazlo detrás de una constante (`const REJECT_INVALID_VIN = false`). Al
  rechazar: no guardes, muestra el aviso y llama a `scanner.resume()`. **Pregunta antes de
  activarla.**
- No modifiques el texto que se envía a la API (ni mayúsculas, ni recortes extra). `normalizeVin`
  es solo para validar y mostrar.

### 6.7 Quitar html5-qrcode
Cuando ningún archivo lo use (`grep -rn "html5-qrcode" --include=*.{ts,tsx,js,jsx} . | grep -v node_modules`
no devuelve nada), quítalo con `npm uninstall html5-qrcode` (o el gestor que use el proyecto:
yarn, pnpm). Confirma que el lockfile se actualizó.

### 6.8 Lo que NO hay que hacer
- No volver a poner un `qrbox` ni recortar la imagen a un cuadro pequeño.
- No bajar la resolución pedida ni los `fps`. El bucle va a la velocidad del worker; no limitarlo con un intervalo fijo.
- No decodificar en el hilo principal: el worker evita que la pantalla se trabe.
- No usar la API nativa `BarcodeDetector` como motor principal: Safari en iPhone no la tiene.
- No cargar `zxing-wasm` desde un CDN: los archivos van locales en `public/qr/`.
- No cambiar `PASSES`, `MAX_FULL_SIDE`, `MAX_CROP_SIDE` ni las opciones del worker (`tryHarder`,
  `tryRotate`, `tryInvert`, `tryDownscale`, `tryDenoise`) sin volver a medir con teléfonos reales.
- No tocar endpoints, base de datos, autenticación ni las otras pestañas.

## 7. Verificación

### 7.1 Local
- El linter, el chequeo de tipos y el build del proyecto pasan sin errores nuevos (`npm run lint`,
  `npx tsc --noEmit` si el proyecto usa TypeScript, `npm run build`).
- `npm run dev` y abrir en la PC (localhost permite la cámara): con la webcam o con
  `chrome --use-fake-device-for-media-stream` el escáner arranca, y sin cámara aparece un mensaje
  claro, no "undefined".
- En la consola del navegador no hay errores de carga del worker ni del `.wasm`.

### 7.2 En teléfonos reales (vista previa de Vercel de la rama)
Haz push de la rama. Si el proyecto está conectado a Vercel por Git, Vercel genera una URL de vista previa con HTTPS. Si la vista previa está
protegida con Vercel Authentication, el equipo debe entrar con su cuenta o habilitar el acceso.
Pruébala en **iPhone (Safari)** y en un **Android de gama media (Chrome)**, con usuario real.

**Criterios de aceptación** (los valores salen de la prueba de campo de la sección 2):

| # | Prueba | Resultado esperado |
|---|---|---|
| 1 | QR inclinado (~30–45°), 10 vehículos | Lee los 10. Mediana ≤ 1 s, ninguno > 3 s |
| 2 | QR a más de 50 cm, 5 vehículos | Lee los 5, cada uno en ≤ 3 s |
| 3 | QR cerca (10–15 cm) | Lee. Si el iPhone no enfoca, alejar un poco debe bastar |
| 4 | Modo **GPS**: leer → guarda → mensaje "✓ … → zona" → listo para el siguiente sin tocar nada | Igual que hoy, pero sin reabrir la cámara |
| 5 | Modo **Manual**: leer → "✓ VIN capturado. Completa zona y fila." → cámara apagada → guardar | Igual que hoy |
| 6 | **Rápido (1x) / Alta Precisión (5x)** | Igual que hoy (1 o 5 lecturas GPS) |
| 7 | El VIN guardado en el backend | Idéntico al texto del QR (comparar con la etiqueta) |
| 8 | Cambiar a Buscar / Mapa / Zonas y volver | La cámara se apaga al salir (desaparece el indicador de cámara de iOS) y vuelve a funcionar al regresar |
| 9 | Bloquear la pantalla o cambiar de app y volver | La cámara se reabre y sigue leyendo |
| 10 | Negar el permiso de cámara | Mensaje en español con la ruta de Ajustes; nunca "undefined" |
| 11 | Ingreso manual del VIN y búsqueda en inventario | Igual que hoy |
| 12 | Escanear 20 vehículos seguidos | Sin trabas ni recalentamiento notable; memoria estable |

Si el criterio 1 o el 2 no se cumple en algún teléfono, anota el modelo y la condición y avisa.
**No toques las constantes del motor para "arreglarlo" sin medir.** Como comparación, el prototipo
de `https://francogalvez20192806.github.io/prueba-escaner-qr/` usa exactamente el mismo motor.

## 8. Entrega
1. Commits pequeños y claros, por ejemplo:
   - `feat(scanner): agregar motor zxing-wasm en public/qr`;
   - `feat(scanner): hook useQrScanner y utilidades de VIN`;
   - `feat(scanner): reemplazar html5-qrcode en la pestaña Scanner`;
   - `fix(scanner): mostrar error de cámara legible en lugar de undefined`;
   - `chore: quitar html5-qrcode`.
2. Push de la rama y **pull request** contra `main`, con:
   - el resumen del cambio;
   - el enlace a este documento;
   - la URL de vista previa de Vercel;
   - la tabla de criterios de la sección 7.2 con el resultado de cada uno;
   - capturas del iPhone leyendo un QR inclinado.
3. **No hacer merge.** Lo aprueban Franco e Ivan después de probar la vista previa.
4. Plan de vuelta atrás: si algo falla en producción, se revierte el merge o se vuelve al deploy
   anterior con *Instant Rollback* en Vercel. El cambio no toca datos ni la API, así que revertirlo
   no tiene efectos secundarios.

## 9. Datos técnicos de referencia

- zxing-wasm **3.1.9** (MIT, https://github.com/Sec-ant/zxing-wasm), build `reader` IIFE. Es
  zxing-cpp compilado a WebAssembly.
- Opciones del lector (en `qr-worker.js`): `formats: ["QRCode"]`, `tryHarder`, `tryRotate`,
  `tryInvert`, `tryDownscale`, `maxNumberOfSymbols: 1`. Por pasada: `binarizer` y `tryDenoise`.
- Las etiquetas son QR de versión baja con corrección de errores nivel M y contienen solo el VIN.
- iPhone: con `facingMode: environment`, Safari eligió en la prueba la cámara
  **"Cámara trasera dual con gran angular"** a 1080×1920, que funcionó bien. No fuerces otra cámara
  con `deviceId`.
- La APK de Android ya usa Google ML Kit (mobile_scanner) y no necesita este cambio.
- Preguntas sobre el prototipo o las mediciones: Franco.
