/**
 * The file a Markdown link in `docPath` points to, as a native path in the style of `docPath`
 * (Windows or POSIX). The root (/, a drive, a UNC share) is kept; . and .. are resolved after it.
 */
export function linkedPath(docPath, link) {
  const windows = /^[a-z]:[\\/]|^[\\/]{2}/i.test(docPath);
  const separator = windows ? '\\' : '/';
  const rootOf = (path) => (windows ? /^([a-z]:|[\\/]{2}[^\\/]+[\\/][^\\/]+)([\\/]|$)/i : /^\//).exec(path)?.[0] ?? '';
  const joined = rootOf(link) ? link : docPath.replace(/[^\\/]*$/, '') + link;
  const root = rootOf(joined);
  const parts = [];
  for (const part of joined.slice(root.length).split(/[\\/]/)) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const head = root.replace(/[\\/]/g, separator);
  return (head.endsWith(separator) ? head : head + separator) + parts.join(separator);
}
