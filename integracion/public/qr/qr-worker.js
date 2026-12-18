// Decodificador QR en segundo plano (Web Worker) con zxing-wasm 3.1.9 (zxing-cpp en WebAssembly).
// Va en public/qr/ junto a zxing-reader.js y zxing_reader.wasm. Lo usa components/QrScanner.tsx.
importScripts("zxing-reader.js");

ZXingWASM.prepareZXingModule({
  overrides: {
    locateFile: (path, prefix) =>
      path.endsWith(".wasm") ? new URL(path, self.location.href).href : prefix + path,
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
  try {
    const res = await ZXingWASM.readBarcodes(image, { ...BASE, binarizer, tryDenoise: !!denoise });
    const ok = res.find((r) => r.isValid);
    self.postMessage({ id, text: ok ? ok.text : null, position: ok ? ok.position : null });
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message ? e.message : e) });
  }
};
