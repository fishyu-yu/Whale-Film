// Pure helpers for sync folders: path validation and exclusion rules.
import { CloudError } from "./errors";

const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Normalises a folder path coming from a client ("/a//b/" → "a/b"). Rejects
 * traversal segments and control characters; the provider decides whether the
 * folder really exists.
 */
export function normalizeFolderPath(input: string): string {
  if (CONTROL.test(input) || input.includes("\\")) throw new CloudError("BAD_REQUEST", "目录路径包含非法字符。");
  const parts = input.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === "..")) throw new CloudError("BAD_REQUEST", "目录路径不能包含 “..”。");
  const path = parts.join("/");
  if (path.length > 1024) throw new CloudError("BAD_REQUEST", "目录路径过长。");
  return path;
}

/** Cleans exclusion entries: folder names ("Trash") or path prefixes ("Movies/Old"). */
export function normalizeExcludes(list: string[]): string[] {
  const out = new Set<string>();
  for (const raw of list.slice(0, 50)) {
    const e = normalizeFolderPath(raw.trim()).toLowerCase();
    if (e) out.add(e);
  }
  return [...out];
}

/** True when the file sits inside an excluded folder. Matching ignores case. */
export function isExcluded(filePath: string, excludes: string[]): boolean {
  if (excludes.length === 0) return false;
  const dirs = filePath.toLowerCase().split("/").slice(0, -1);
  const dirPath = dirs.join("/");
  return excludes.some((raw) => {
    const e = raw.toLowerCase();
    if (e.includes("/")) return dirPath === e || dirPath.startsWith(`${e}/`);
    return dirs.includes(e);
  });
}
