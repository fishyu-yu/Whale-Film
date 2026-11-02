/** Input validation helpers shared by routes. */

export class InputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function str(value: unknown, max: number, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value).trim().slice(0, max);
}

export function integer(sp: URLSearchParams, key: string, fallback: number, max: number): number {
  const raw = sp.get(key);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new InputError(key + ' 超出有效范围');
  return n;
}

export function toStrArray(value: unknown, max = 12): string[] {
  const v = Array.isArray(value) ? value.join(',') : String(value ?? '');
  return v.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean).slice(0, max);
}

export const likeEscape = (s: string): string => s.replace(/[\\%_]/g, '\\$&');

export function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}
