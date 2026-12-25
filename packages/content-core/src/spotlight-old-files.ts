/** The path of a WordPress file below its uploads folder, or null for another address. */
export function uploadPath(url: string): string | null {
  let path = /\/uploads\/(?:sites\/\d+\/)?([^?#]+)/.exec(url)?.[1];
  if (!path) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A stray percent sign is part of the file name.
  }
  path = path.trim();
  return path.split(/[\\/]/).includes("..") ? null : path;
}

/** The paths that a file address can stand for: the file itself, then its original. */
export function uploadKeys(url: string): string[] {
  const path = uploadPath(url);
  if (!path) return [url];
  const original = path.replace(/-\d+x\d+(?=\.\w+$)/, "");
  return [...new Set([path, original, original.replace(/(?=\.\w+$)/, "-scaled")])];
}

/** The keys of a file by its path on the old site: in WordPress, or on the site before 2020. */
export function oldFileKeys(pathname: string): string[] {
  if (pathname.length > 1024) return [];
  if (/^\/(?:assets|news\/files)\/./.test(pathname)) return [pathname.replace(/\/$/, "")];
  return pathname.startsWith("/wp-content/uploads/") && uploadPath(pathname) ? uploadKeys(pathname) : [];
}
