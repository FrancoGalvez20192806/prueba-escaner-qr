/**
 * Utilidades de VIN (ISO 3779 / dígito verificador en la posición 9).
 * Todas las etiquetas probadas (prefijos LVT, LVM, WAU, VSS) traen dígito verificador válido.
 */

const TRANSLIT: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/** Quita espacios y saltos de línea en los extremos y pasa a mayúsculas. */
export function normalizeVin(raw: string): string {
  return raw.trim().toUpperCase();
}

/** 17 caracteres, sin I, O ni Q. */
export function isVinFormat(vin: string): boolean {
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);
}

/** true si el dígito verificador (posición 9) coincide. Requiere isVinFormat(vin). */
export function vinCheckDigitOk(vin: string): boolean {
  if (!isVinFormat(vin)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = vin[i];
    sum += (c >= "0" && c <= "9" ? Number(c) : TRANSLIT[c]) * WEIGHTS[i];
  }
  const r = sum % 11;
  return (r === 10 ? "X" : String(r)) === vin[8];
}
