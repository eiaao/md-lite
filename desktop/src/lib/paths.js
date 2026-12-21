/**
 * The file a relative Markdown link in `docPath` points to, as a native path (Windows or POSIX,
 * following `docPath`). `.` and `..` are resolved; absolute links are taken as they are.
 */
export function linkedPath(docPath, link) {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(docPath);
  const separator = windows ? '\\' : '/';
  const absolute = windows ? /^[a-z]:[\\/]|^[\\/]{2}/i.test(link) : link.startsWith('/');
  const base = absolute ? [] : docPath.split(/[\\/]/).slice(0, -1);
  const parts = [...base];
  for (const part of link.split(/[\\/]/)) {
    if (part === '..') { if (parts.length > 1) parts.pop(); } else if (part !== '.' && part !== '') parts.push(part);
  }
  return absolute && !windows ? '/' + parts.join('/') : parts.join(separator);
}
