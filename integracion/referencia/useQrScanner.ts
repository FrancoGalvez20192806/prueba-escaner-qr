"use client";
/**
 * useQrScanner — escáner QR con zxing-wasm para la app GPS Ubicaciones (Next.js).
 *
 * CÓDIGO DE REFERENCIA probado (TypeScript estricto + prueba en navegador con cámara simulada).
 * Es la misma lógica del prototipo validado en iPhone (app.js de este repositorio), empaquetada
 * como hook de React. Requiere en public/qr/: qr-worker.js, zxing-reader.js, zxing_reader.wasm.
 *
 * Ciclo de vida:
 *   start()  -> abre la cámara trasera y empieza a decodificar.
 *   Al leer  -> deja de decodificar (la cámara sigue encendida), status = "paused",
 *               y llama UNA vez a onDetected(texto).
 *   resume() -> vuelve a decodificar (siguiente vehículo) sin reabrir la cámara.
 *   stop()   -> apaga la cámara y libera el stream.
 * Al desmontar el componente se apaga la cámara y se termina el worker.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";

export type QrScannerStatus = "idle" | "starting" | "scanning" | "paused" | "error";

export interface UseQrScannerOptions {
  /** Se llama una sola vez por lectura, con el texto del QR sin espacios en los extremos. */
  onDetected: (text: string) => void;
  /** Ruta pública del worker. Por defecto "/qr/qr-worker.js". */
  workerUrl?: string;
}

export interface UseQrScannerResult {
  /** Pásalo a <video ref={videoRef} playsInline muted autoPlay />. Compatible con React 18 y 19. */
  videoRef: MutableRefObject<HTMLVideoElement | null>;
  status: QrScannerStatus;
  /** Mensaje de error en español, listo para mostrar. null si no hay error. */
  error: string | null;
  start: () => Promise<void>;
  resume: () => void;
  stop: () => void;
  torchSupported: boolean;
  torchOn: boolean;
  toggleTorch: () => Promise<void>;
}

/**
 * Pasadas que se alternan cuadro a cuadro. NO cambiar sin volver a medir:
 * - crop 0   = imagen completa reducida a 1280 px (QR grande o fuera del centro).
 * - crop 0.8 / 0.5 = recorte central de ese % del lado menor, AMPLIADO up veces
 *   (QR lejano, pequeño o con la tinta corrida: sin ampliar no se leía la etiqueta real).
 * - bin = binarizador de zxing; denoise = filtro de ruido de zxing.
 */
const PASSES = [
  { crop: 0, up: 1, bin: "LocalAverage", denoise: false },
  { crop: 0.8, up: 1.5, bin: "LocalAverage", denoise: false },
  { crop: 0, up: 1, bin: "GlobalHistogram", denoise: false },
  { crop: 0.5, up: 2, bin: "LocalAverage", denoise: true },
  { crop: 0.8, up: 1.5, bin: "GlobalHistogram", denoise: true },
] as const;

const MAX_FULL_SIDE = 1280; // lado mayor de la pasada de imagen completa
const MAX_CROP_SIDE = 1600; // lado máximo del recorte ampliado

interface WorkerReply {
  id: number;
  text?: string | null;
  error?: string;
}

type TorchConstraint = MediaTrackConstraintSet & { torch?: boolean; focusMode?: string };
type ExtendedCapabilities = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };

export function cameraErrorMessage(e: unknown): string {
  const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
      return "Permiso de cámara denegado. En iPhone: Ajustes › Safari › Cámara › Permitir. En Android: permisos del sitio en el navegador.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No se encontró una cámara trasera en este dispositivo.";
    case "NotReadableError":
    case "AbortError":
      return "La cámara está en uso por otra app o pestaña. Ciérrala e inténtalo de nuevo.";
    case "SecurityError":
      return "El navegador bloqueó la cámara. La página debe abrirse con https://.";
    case "NotSupportedError":
    case "TypeError":
      return "Este navegador no permite usar la cámara aquí. Abre la app en Safari (iPhone) o Chrome (Android).";
    default: {
      const msg = e instanceof Error && e.message ? e.message : String(e ?? "");
      return `No se pudo abrir la cámara${name ? ` (${name})` : ""}${msg ? `: ${msg}` : "."}`;
    }
  }
}

export function useQrScanner({ onDetected, workerUrl = "/qr/qr-worker.js" }: UseQrScannerOptions): UseQrScannerResult {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<QrScannerStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // Estado mutable del bucle (refs para no re-renderizar en cada cuadro).
  const streamRef = useRef<MediaStream | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const decodingRef = useRef(false); // true mientras se buscan QR
  const busyRef = useRef(false); // true mientras el worker procesa un cuadro (máximo 1 en vuelo)
  const passRef = useRef(0);
  const msgIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeOnVisibleRef = useRef(false);
  const onDetectedRef = useRef(onDetected);
  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  const schedule = useCallback((fn: () => void, ms: number) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(fn, ms);
  }, []);

  const grabAndDecode = useCallback((): void => {
    const video = videoRef.current;
    const worker = workerRef.current;
    if (!decodingRef.current || busyRef.current || !video || !worker) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) {
      schedule(grabAndDecode, 50);
      return;
    }
    const p = PASSES[passRef.current++ % PASSES.length];
    let sx = 0, sy = 0, sw = vw, sh = vh, dw: number, dh: number;
    if (p.crop) {
      const side = Math.round(Math.min(vw, vh) * p.crop);
      sx = Math.round((vw - side) / 2);
      sy = Math.round((vh - side) / 2);
      sw = sh = side;
      dw = dh = Math.min(MAX_CROP_SIDE, Math.round(side * p.up));
    } else {
      const k = Math.min(1, MAX_FULL_SIDE / Math.max(vw, vh));
      dw = Math.round(vw * k);
      dh = Math.round(vh * k);
    }
    const canvas = (canvasRef.current ??= document.createElement("canvas"));
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
    const image = ctx.getImageData(0, 0, dw, dh);
    busyRef.current = true;
    worker.postMessage(
      { id: ++msgIdRef.current, image, binarizer: p.bin, denoise: p.denoise },
      [image.data.buffer],
    );
  }, [schedule]);

  const ensureWorker = useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;
    const w = new Worker(workerUrl);
    w.onmessage = (ev: MessageEvent<WorkerReply>) => {
      busyRef.current = false;
      if (!decodingRef.current) return;
      const text = ev.data.text?.trim();
      if (text) {
        decodingRef.current = false; // cerrojo: una sola lectura por activación
        setStatus("paused");
        try {
          navigator.vibrate?.(120);
        } catch {
          /* iOS no tiene vibrate */
        }
        onDetectedRef.current(text);
        return;
      }
      if (ev.data.error) console.warn("[useQrScanner] worker:", ev.data.error);
      schedule(grabAndDecode, 0);
    };
    w.onerror = (ev) => {
      console.error("[useQrScanner] no se pudo cargar el worker", ev.message);
      busyRef.current = false;
      decodingRef.current = false;
      setError("No se pudo cargar el lector de QR. Recarga la página.");
      setStatus("error");
    };
    workerRef.current = w;
    return w;
  }, [workerUrl, grabAndDecode, schedule]);

  const releaseCamera = useCallback(() => {
    decodingRef.current = false;
    if (timerRef.current) clearTimeout(timerRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (typeof window === "undefined" || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("La cámara requiere abrir la página con https:// en un navegador compatible.");
      setStatus("error");
      return;
    }
    releaseCamera();
    setStatus("starting");
    ensureWorker();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
    } catch (e) {
      // Algunos equipos rechazan la resolución pedida: reintentar solo con la cámara trasera.
      const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
      if (name !== "OverconstrainedError") {
        setError(cameraErrorMessage(e));
        setStatus("error");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment" } });
      } catch (e2) {
        setError(cameraErrorMessage(e2));
        setStatus("error");
        return;
      }
    }
    streamRef.current = stream;
    const video = videoRef.current;
    if (!video) {
      releaseCamera();
      setStatus("idle");
      return;
    }
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.srcObject = stream;
    try {
      await video.play();
    } catch (e) {
      setError(cameraErrorMessage(e));
      setStatus("error");
      releaseCamera();
      return;
    }
    const track = stream.getVideoTracks()[0];
    const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
    if (caps.focusMode?.includes("continuous")) {
      try {
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as TorchConstraint] });
      } catch {
        /* no soportado: se ignora */
      }
    }
    setTorchSupported(!!caps.torch);
    decodingRef.current = true;
    setStatus("scanning");
    grabAndDecode();
  }, [ensureWorker, grabAndDecode, releaseCamera]);

  const resume = useCallback(() => {
    if (!streamRef.current) return;
    decodingRef.current = true;
    setStatus("scanning");
    grabAndDecode();
  }, [grabAndDecode]);

  const stop = useCallback(() => {
    releaseCamera();
    setStatus("idle");
  }, [releaseCamera]);

  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as TorchConstraint] });
      setTorchOn(next);
    } catch {
      setTorchOn(false);
    }
  }, [torchOn]);

  // iOS corta la cámara al pasar a segundo plano: se apaga y se vuelve a abrir al regresar.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) {
        resumeOnVisibleRef.current = !!streamRef.current && decodingRef.current;
        if (streamRef.current) {
          releaseCamera();
          setStatus("idle");
        }
      } else if (resumeOnVisibleRef.current) {
        resumeOnVisibleRef.current = false;
        void start();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [releaseCamera, start]);

  // Limpieza al desmontar: cámara apagada y worker terminado.
  useEffect(() => {
    return () => {
      releaseCamera();
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [releaseCamera]);

  return { videoRef, status, error, start, resume, stop, torchSupported, torchOn, toggleTorch };
}
