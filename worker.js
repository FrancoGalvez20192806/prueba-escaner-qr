// Decodificador QR en segundo plano (Web Worker) con zxing-wasm (zxing-cpp compilado a WebAssembly).
// Recibe cuadros de la cámara como ImageData y devuelve el texto leído.
importScripts("vendor/zxing-reader.js");

ZXingWASM.prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) =>
      path.endsWith(".wasm") ? new URL("vendor/" + path, self.location.href).href : prefix + path,
  },
  fireImmediately: true,
});

const BASE = {
  formats: ["QRCode"],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 1,
};

self.onmessage = async (ev) => {
  const { id, image, binarizer, denoise } = ev.data;
  const t0 = performance.now();
  try {
    const res = await ZXingWASM.readBarcodes(image, { ...BASE, binarizer, tryDenoise: !!denoise });
    const ok = res.find((r) => r.isValid);
    self.postMessage({
      id,
      ms: performance.now() - t0,
      text: ok ? ok.text : null,
      position: ok ? ok.position : null,
    });
  } catch (e) {
    self.postMessage({ id, ms: performance.now() - t0, error: String(e && e.message ? e.message : e) });
  }
};
