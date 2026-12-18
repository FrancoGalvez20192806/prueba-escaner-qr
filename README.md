# Prueba de escáner QR (prototipo)

> **¿Vas a implementar el escáner en la app?** Lee
> [INSTRUCCIONES-IMPLEMENTACION.md](INSTRUCCIONES-IMPLEMENTACION.md). Los archivos listos para
> copiar están en [`integracion/`](integracion/): el motor en `integracion/public/qr/` y el hook de React
> de referencia en `integracion/referencia/`.

Página independiente para comparar, en teléfonos reales, el escáner QR que usa hoy la app web de
GPS Ubicaciones con uno nuevo basado en **zxing-wasm**. No inicia sesión, no llama a ninguna API y
no guarda nada en el sistema real: solo lee el QR y muestra el VIN.

## Qué compara

| | Actual | Nuevo |
|---|---|---|
| Librería | html5-qrcode 2.3.8 (motor ZXing-js) | zxing-wasm 3.1.9 (zxing-cpp en WebAssembly) |
| Configuración | La misma de la app: `fps: 10`, recuadro de 250×250, `aspectRatio: 1` | Video 1080p, imagen completa + recorte central ampliado, en un Web Worker |
| Binarización | Una sola | Alterna LocalAverage / GlobalHistogram y filtro de ruido |
| Extras | — | Zoom y linterna donde el teléfono lo permite, selector de cámara, validación del VIN con dígito verificador |

## Cómo probar (en el iPhone)

1. Abre el enlace `https://…github.io/…` en **Safari** y toca **Abrir cámara**. Acepta el permiso.
2. Elige la **condición** de la lectura (normal, inclinado, lejos, cerca, poca luz, reflejo).
3. Escanea el QR del vehículo. El cronómetro se detiene solo al leer.
   Si en ~10 s no lee, toca **No pude leerlo** para registrar el fallo.
4. Toca **Escanear siguiente** y repite. Cambia de motor con el selector de arriba y repite
   las mismas condiciones con los mismos vehículos.
5. Al terminar, **Copiar CSV** o **Descargar CSV** para armar la tabla de resultados.

Sugerencia: 10 vehículos × 2 motores × varias condiciones, en 2 iPhone y 2 Android de gama media.
Los resultados se guardan en el propio teléfono hasta que toques **Borrar resultados**.

En iPhone con varias cámaras, prueba también el **selector de cámara** (por ejemplo, la cámara
gran angular doble o triple): algunas enfocan mejor de cerca.

## Pruebas hechas antes de publicar

Cámara simulada en Chromium con las dos fotos reales de etiquetas, en 6 escenarios
(normal, inclinado ~45° y girado, lejos + inclinado):

| Escenario | Actual | Nuevo |
|---|---|---|
| Etiqueta 1 normal | no leyó (15 s) | leyó (0,1 s) |
| Etiqueta 1 inclinada | no leyó | leyó |
| Etiqueta 1 lejos + inclinada | no leyó | leyó |
| Etiqueta 2 (tinta corrida) normal | no leyó | leyó |
| Etiqueta 2 inclinada | no leyó | leyó |
| Etiqueta 2 lejos + inclinada | no leyó | leyó |

Control: con un QR limpio y grande, los dos motores leen; la prueba del motor actual es justa.
Estas pruebas no reemplazan la prueba con teléfonos reales.

## Archivos

- `index.html`, `styles.css`, `app.js`: la página.
- `worker.js`: decodificador zxing-wasm en segundo plano.
- `vendor/`: librerías incluidas localmente (sin depender de CDN), con sus licencias.
- `integracion/`: archivos para implementar el escáner en la app (ver INSTRUCCIONES-IMPLEMENTACION.md).

Es un sitio estático: se publica con GitHub Pages sin compilar nada.
