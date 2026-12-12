/** Formatting helpers shared by labels, "why" lines, stretch reasons and criteria texts. */

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** $520k, $1.25M, $35k. */
export function fmtMoney(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) {
    const m = Math.round(a / 10_000) / 100;
    return `$${m.toString()}M`;
  }
  if (a >= 1000) return `$${Math.round(a / 1000)}k`;
  return `$${Math.round(a)}`;
}

export function fmtAcres(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

export function fmtBaths(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

/** Word for a quality value on the 0..6 scale. */
export function qualityWord(v: number): string {
  if (v < 2.5) return "below average";
  if (v < 3.5) return "average";
  if (v < 4.5) return "above average";
  return "excellent";
}

export function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

export function joinList(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}
