{
  "use strict";
  const $ = (id) => document.getElementById(id);
  const video = $("video"), overlay = $("overlay"), stage = $("stage"), statusEl = $("status");
  const LOG_KEY = "qrproto_log_v1";

  // ---------- Estado ----------
  let engine = "nuevo";          // "nuevo" (zxing-wasm) | "actual" (html5-qrcode)
  let stream = null, track = null;
  let h5 = null;                 // instancia Html5Qrcode
  let decoding = false;          // bucle de lectura activo
  let busy = false;              // worker ocupado
  let attemptStart = 0;          // inicio del cronómetro del intento
  let clockTimer = 0;
  let passIndex = 0;
  let frames = 0;
  let audioCtx = null;
  const pending = new Map();
  let msgId = 0;

  const setStatus = (t) => (statusEl.textContent = t || "");
  const errText = (e) => (e && (e.name || e.message) ? [e.name, e.message].filter(Boolean).join(": ") : String(e));

  // ---------- Worker zxing-wasm ----------
  const worker = new Worker("worker.js");
  worker.onmessage = (ev) => {
    const m = ev.data, ctx = pending.get(m.id);
    pending.delete(m.id);
    busy = false;
    if (m.error) setStatus("Error del decodificador: " + m.error);
    if (ctx && ctx.photo) return ctx.resolve(m);
    if (!decoding || engine !== "nuevo") return;
    frames++;
    if (m.text) {
      drawPosition(m.position, ctx);
      onRead(m.text);
    } else {
      setTimeout(grabAndDecode, 0);
    }
  };
  const decodeInWorker = (image, binarizer, extra) =>
    new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, { ...extra, photo: true, resolve });
      worker.postMessage({ id, image, binarizer }, [image.data.buffer]);
    });

  // ---------- Cámara (motor nuevo) ----------
  async function openCamera(deviceId) {
    stopCamera();
    const base = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    const video_c = deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: "environment" } };
    stream = await navigator.mediaDevices.getUserMedia({ video: video_c, audio: false });
    video.srcObject = stream;
    await video.play();
    track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    if (caps.focusMode && caps.focusMode.includes("continuous")) {
      try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch (e) {}
    }
    // Zoom
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      const z = $("zoom"), s = track.getSettings();
      z.min = caps.zoom.min; z.max = Math.min(caps.zoom.max, 8); z.step = caps.zoom.step || 0.1;
      z.value = s.zoom || caps.zoom.min;
      $("zoom-v").textContent = Number(z.value).toFixed(1) + "×";
      $("row-zoom").hidden = false;
    } else $("row-zoom").hidden = true;
    $("btn-torch").hidden = !caps.torch;
    await fillCameras();
    const s = track.getSettings();
    $("caminfo").textContent = `Cámara: ${track.label || "—"} · ${video.videoWidth}×${video.videoHeight}` +
      (s.focusMode ? ` · enfoque ${s.focusMode}` : "") + (caps.zoom ? "" : " · sin zoom por software");
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null; video.srcObject = null;
  }
  async function fillCameras() {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const sel = $("cam");
    const cur = track && track.getSettings().deviceId;
    sel.innerHTML = "";
    devs.forEach((d, i) => {
      const o = document.createElement("option");
      o.value = d.deviceId; o.textContent = d.label || "Cámara " + (i + 1);
      if (d.deviceId === cur) o.selected = true;
      sel.appendChild(o);
    });
    $("row-cam").hidden = devs.length < 2;
  }

  // ---------- Bucle de lectura (motor nuevo) ----------
  // Ciclo de pasadas sobre cuadros sucesivos de la cámara:
  //  - imagen completa (reducida a 1280 px) para QR grandes o fuera del centro;
  //  - recorte central AMPLIADO 1,5x-2x para QR lejanos, pequeños o con la tinta corrida
  //    (probado con las fotos reales de las etiquetas: sin ampliar no se leían);
  //  - alternando binarizadores LocalAverage / GlobalHistogram y el filtro de ruido.
  const grab = document.createElement("canvas");
  const gctx = grab.getContext("2d", { willReadFrequently: true });
  const PASSES = [
    { crop: 0,   up: 1,   bin: "LocalAverage" },
    { crop: 0.8, up: 1.5, bin: "LocalAverage" },
    { crop: 0,   up: 1,   bin: "GlobalHistogram" },
    { crop: 0.5, up: 2,   bin: "LocalAverage", denoise: true },
    { crop: 0.8, up: 1.5, bin: "GlobalHistogram", denoise: true },
  ];
  function grabAndDecode() {
    if (!decoding || busy || engine !== "nuevo") return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || video.readyState < 2) return void setTimeout(grabAndDecode, 50);
    const p = PASSES[passIndex++ % PASSES.length];
    let sx = 0, sy = 0, sw = vw, sh = vh, dw, dh;
    if (p.crop) {
      const side = Math.round(Math.min(vw, vh) * p.crop);
      sx = Math.round((vw - side) / 2); sy = Math.round((vh - side) / 2); sw = sh = side;
      dw = dh = Math.min(1600, Math.round(side * p.up));
    } else {
      const k = Math.min(1, 1280 / Math.max(vw, vh));
      dw = Math.round(vw * k); dh = Math.round(vh * k);
    }
    grab.width = dw; grab.height = dh;
    gctx.imageSmoothingEnabled = true; gctx.imageSmoothingQuality = "high";
    gctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
    const image = gctx.getImageData(0, 0, dw, dh);
    const id = ++msgId;
    pending.set(id, { sx, sy, sw, sh, dw, dh });
    busy = true;
    worker.postMessage({ id, image, binarizer: p.bin, denoise: !!p.denoise }, [image.data.buffer]);
  }

  function drawPosition(pos, c) {
    const ctx = overlay.getContext("2d");
    const W = (overlay.width = overlay.clientWidth * devicePixelRatio);
    const H = (overlay.height = overlay.clientHeight * devicePixelRatio);
    ctx.clearRect(0, 0, W, H);
    if (!pos || !c) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    const k = Math.max(W / vw, H / vh), ox = (W - vw * k) / 2, oy = (H - vh * k) / 2;
    const map = (p) => [ox + (c.sx + p.x * (c.sw / c.dw)) * k, oy + (c.sy + p.y * (c.sh / c.dh)) * k];
    const pts = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft].map(map);
    ctx.lineWidth = 6 * devicePixelRatio; ctx.strokeStyle = "#3ccf7d";
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
  }
  const clearOverlay = () => overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);

  // ---------- Motor actual: html5-qrcode con la configuración de la app ----------
  async function startH5() {
    if (!h5) h5 = new Html5Qrcode("h5reader");
    await h5.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1 },
      (text) => { if (decoding && engine === "actual") onRead(text); }, () => {});
  }
  async function stopH5() {
    if (h5 && h5.isScanning) { try { await h5.stop(); } catch (e) {} }
  }

  // ---------- Flujo de un intento ----------
  async function startSession() {
    ensureAudio();
    setStatus("Abriendo cámara…");
    try {
      if (engine === "nuevo") { await stopH5(); await openCamera($("cam").value || undefined); }
      else { stopCamera(); await startH5(); }
      $("idle").hidden = true;
      stage.classList.add("live");
      stage.classList.toggle("h5", engine === "actual");
      setStatus(engine === "nuevo" ? "Apunta al código QR." : "Apunta al código QR (escáner actual: dentro del recuadro).");
      beginAttempt();
    } catch (e) {
      setStatus("No se pudo abrir la cámara: " + errText(e));
      $("idle").hidden = false;
    }
  }
  function beginAttempt() {
    $("result").hidden = true;
    clearOverlay();
    attemptStart = performance.now();
    frames = 0;
    decoding = true;
    $("btn-fail").disabled = false;
    $("clock").hidden = false;
    clearInterval(clockTimer);
    clockTimer = setInterval(() => ($("clock").textContent = fmtS((performance.now() - attemptStart) / 1000) + " s"), 100);
    if (engine === "nuevo") grabAndDecode();
    else if (h5) { try { h5.resume(); } catch (e) {} }
  }
  function endAttempt() {
    decoding = false;
    clearInterval(clockTimer);
    $("btn-fail").disabled = true;
    if (engine === "actual" && h5) { try { h5.pause(true); } catch (e) {} }
  }

  function onRead(raw) {
    const secs = (performance.now() - attemptStart) / 1000;
    endAttempt();
    feedback();
    const text = raw.trim().toUpperCase();
    const v = checkVin(text);
    addLog({ ok: true, secs, vin: text, check: v.label });
    $("r-vin").textContent = text;
    $("r-meta").textContent = `${fmtS(secs)} s · ${engineName(engine)} · ${v.label}` + (engine === "nuevo" ? ` · ${frames + 1} cuadros analizados` : "");
    $("result").classList.toggle("warn", !v.ok);
    $("result").hidden = false;
    $("btn-next").focus();
    setStatus("");
  }
  function onFail() {
    if (!decoding) return;
    const secs = (performance.now() - attemptStart) / 1000;
    endAttempt();
    addLog({ ok: false, secs, vin: "", check: "" });
    setStatus("Fallo registrado. Toca «Escanear siguiente» para otro intento.");
    $("r-vin").textContent = "Sin lectura";
    $("r-meta").textContent = `${fmtS(secs)} s · ${engineName(engine)}`;
    $("result").classList.add("warn");
    $("result").hidden = false;
  }

  async function switchEngine(next) {
    if (next === engine) return;
    const wasLive = $("idle").hidden;
    endAttempt();
    engine = next;
    $("m-nuevo").setAttribute("aria-selected", engine === "nuevo");
    $("m-actual").setAttribute("aria-selected", engine === "actual");
    $("tools").hidden = engine !== "nuevo";
    $("clock").hidden = true;
    $("result").hidden = true;
    clearOverlay();
    if (wasLive) await startSession();
  }

  // ---------- VIN ----------
  const TR = { A:1,B:2,C:3,D:4,E:5,F:6,G:7,H:8,J:1,K:2,L:3,M:4,N:5,P:7,R:9,S:2,T:3,U:4,V:5,W:6,X:7,Y:8,Z:9 };
  const WT = [8,7,6,5,4,3,2,10,0,9,8,7,6,5,4,3,2];
  function checkVin(v) {
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return { ok: false, label: "no es un VIN de 17 caracteres" };
    let s = 0;
    for (let i = 0; i < 17; i++) s += (/\d/.test(v[i]) ? +v[i] : TR[v[i]]) * WT[i];
    const d = s % 11 === 10 ? "X" : String(s % 11);
    return d === v[8] ? { ok: true, label: "VIN válido (dígito verificador correcto)" }
                      : { ok: false, label: "dígito verificador no coincide" };
  }

  // ---------- Registro y resumen ----------
  const loadLog = () => { try { return JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch (e) { return []; } };
  const saveLog = (l) => { try { localStorage.setItem(LOG_KEY, JSON.stringify(l)); } catch (e) {} };
  let log = loadLog();
  function addLog(r) {
    log.push({
      n: log.length + 1, fecha: new Date().toLocaleString("es"), motor: engineName(engine),
      resultado: r.ok ? "leído" : "fallo", segundos: +r.secs.toFixed(2), vin: r.vin, validacion: r.check,
      condicion: $("cond").value, camara: engine === "nuevo" && track ? track.label : "(html5-qrcode)",
      resolucion: engine === "nuevo" ? `${video.videoWidth}x${video.videoHeight}` : "", dispositivo: deviceName(),
    });
    saveLog(log);
    renderLog();
  }
  function renderLog() {
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    document.querySelector("#log tbody").innerHTML = log.slice().reverse().map((r) =>
      `<tr><td>${r.n}</td><td>${esc(r.motor)}</td><td class="${r.resultado === "fallo" ? "fail" : "okc"}">${esc(r.resultado)}</td><td>${fmtS(r.segundos)}</td><td>${esc(r.vin)}</td><td>${esc(r.condicion)}</td></tr>`).join("");
    $("summary").innerHTML = ["Nuevo · zxing-wasm", "Actual · html5-qrcode"].map((m) => {
      const rows = log.filter((r) => r.motor === m), ok = rows.filter((r) => r.resultado === "leído");
      const t = ok.map((r) => r.segundos).sort((a, b) => a - b);
      const med = t.length ? t[Math.floor((t.length - 1) / 2)] : null;
      return `<div class="card"><h3>${m}</h3><div class="big">${rows.length ? Math.round((ok.length / rows.length) * 100) + " %" : "—"}</div>` +
        `<p>${ok.length} leídos de ${rows.length} intentos</p><p>Tiempo mediano: ${med === null ? "—" : fmtS(med) + " s"}</p></div>`;
    }).join("");
  }
  function toCsv() {
    const cols = ["n","fecha","motor","resultado","segundos","vin","validacion","condicion","camara","resolucion","dispositivo"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    return [cols.join(","), ...log.map((r) => cols.map((c) => q(r[c])).join(","))].join("\n");
  }

  // ---------- Foto ----------
  async function decodePhoto(file) {
    const out = $("photo-res");
    out.textContent = "Leyendo…";
    const bmp = await createImageBitmap(file);
    const c = document.createElement("canvas");
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.drawImage(bmp, 0, 0, c.width, c.height);
    let zx = null;
    for (const bin of ["LocalAverage", "GlobalHistogram"]) {
      const r = await decodeInWorker(cx.getImageData(0, 0, c.width, c.height), bin);
      if (r.text) { zx = `${r.text} (binarizador ${bin}, ${Math.round(r.ms)} ms)`; break; }
    }
    let h5r = null;
    try {
      const tmp = document.createElement("div"); tmp.id = "h5file"; tmp.hidden = true; document.body.appendChild(tmp);
      h5r = await new Html5Qrcode("h5file").scanFile(file, false);
      tmp.remove();
    } catch (e) { h5r = null; }
    const esc = (s) => String(s).replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch]));
    out.innerHTML = `<div><strong>Nuevo · zxing-wasm:</strong> ${zx ? esc(zx) : "no lo leyó"}</div>` +
      `<div><strong>Actual · html5-qrcode:</strong> ${h5r ? esc(h5r) : "no lo leyó"}</div>` +
      `<div class="small">Foto de ${bmp.width}×${bmp.height} px.</div>`;
  }

  // ---------- Utilidades ----------
  const fmtS = (s) => s.toFixed(1).replace(".", ",");
  const engineName = (e) => (e === "nuevo" ? "Nuevo · zxing-wasm" : "Actual · html5-qrcode");
  function deviceName() {
    const ua = navigator.userAgent;
    const m = ua.match(/iPhone OS [\d_]+|Android [\d.]+; [^;)]+/);
    return m ? m[0].replace(/_/g, ".") : ua.slice(0, 60);
  }
  function ensureAudio() {
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) {}
  }
  function feedback() {
    if (navigator.vibrate) navigator.vibrate(120);
    if (!audioCtx) return;
    try {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 1400; g.gain.value = 0.15;
      o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.12);
    } catch (e) {}
  }

  // ---------- Eventos ----------
  $("btn-start").addEventListener("click", startSession);
  $("btn-next").addEventListener("click", () => { $("result").classList.remove("warn"); beginAttempt(); });
  $("btn-fail").addEventListener("click", onFail);
  $("m-nuevo").addEventListener("click", () => switchEngine("nuevo"));
  $("m-actual").addEventListener("click", () => switchEngine("actual"));
  $("cam").addEventListener("change", async () => {
    try { await openCamera($("cam").value); } catch (e) { setStatus("No se pudo cambiar de cámara: " + errText(e)); }
  });
  $("zoom").addEventListener("input", async (e) => {
    $("zoom-v").textContent = Number(e.target.value).toFixed(1) + "×";
    try { await track.applyConstraints({ advanced: [{ zoom: Number(e.target.value) }] }); } catch (err) {}
  });
  let torchOn = false;
  $("btn-torch").addEventListener("click", async () => {
    torchOn = !torchOn;
    try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch (e) { torchOn = false; }
    $("btn-torch").textContent = torchOn ? "Apagar linterna" : "Linterna";
  });
  $("btn-copy").addEventListener("click", async () => {
    const csv = toCsv();
    try { await navigator.clipboard.writeText(csv); setStatus("CSV copiado."); $("btn-copy").textContent = "Copiado"; setTimeout(() => ($("btn-copy").textContent = "Copiar CSV"), 1500); }
    catch (e) { const t = $("csv-fallback"); t.value = csv; t.hidden = false; t.select(); }
  });
  $("btn-dl").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + toCsv()], { type: "text/csv" }));
    a.download = "prueba-escaner-qr.csv"; a.click();
  });
  $("btn-clear").addEventListener("click", () => {
    if ($("btn-clear").dataset.armed) { log = []; saveLog(log); renderLog(); $("btn-clear").textContent = "Borrar resultados"; delete $("btn-clear").dataset.armed; }
    else { $("btn-clear").dataset.armed = "1"; $("btn-clear").textContent = "Toca otra vez para borrar"; setTimeout(() => { delete $("btn-clear").dataset.armed; $("btn-clear").textContent = "Borrar resultados"; }, 3000); }
  });
  $("file").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) decodePhoto(f).catch((err) => ($("photo-res").textContent = "Error: " + errText(err))); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) endAttempt(); });

  if (!window.isSecureContext || !navigator.mediaDevices) setStatus("La cámara necesita HTTPS. Abre esta página desde su enlace https://.");
  renderLog();
  window.__proto = { get log() { return log; }, switchEngine, startSession };
}
