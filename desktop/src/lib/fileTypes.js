// How a file is shown (FileTypes.swift, TextDetection.swift). Markdown is rendered; everything
// else is shown as it is, styled for its kind. A kind is a string, so it can be kept in a
// recovery record: markdown, text, csv, tsv, log, svg, notebook, code:<language>, or view:<viewer>
// for a file that is not text and is only looked at.

const markdown = new Set(['md', 'markdown', 'mdown', 'mkd']);

const code = {
  sql: 'sql', psql: 'sql',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', command: 'shell',
  json: 'json', jsonc: 'json', geojson: 'json',
  yaml: 'yaml', yml: 'yaml',
  toml: 'ini', ini: 'ini', conf: 'ini', cfg: 'ini', env: 'ini', properties: 'ini',
  xml: 'xml', plist: 'xml',
  py: 'python', rb: 'ruby', pl: 'perl', r: 'r',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  swift: 'swift', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', m: 'objectivec', cs: 'csharp',
  php: 'php', dart: 'dart', scala: 'scala', lua: 'lua', ex: 'elixir', exs: 'elixir',
  css: 'css', scss: 'css', less: 'css',
  html: 'html', htm: 'html', vue: 'html',
  graphql: 'graphql', gql: 'graphql',
  diff: 'diff', patch: 'diff',
  ps1: 'powershell', nix: 'nix', zig: 'zig', jl: 'julia',
};

const names = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', brewfile: 'ruby', procfile: 'shell',
  '.env': 'ini', '.gitignore': 'shell', '.gitattributes': 'shell', '.editorconfig': 'ini',
  '.zshrc': 'shell', '.bashrc': 'shell', '.bash_profile': 'shell', '.profile': 'shell',
};

/** What the web view shows, or Rust turns into something it does (picture.rs); `VIEWED` in disk.rs is the same list. */
const viewers = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'tif', 'tiff', 'heic', 'heif'],
  pdf: ['pdf'],
  media: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'mp4', 'm4v', 'mov', 'webm'],
};
const viewerKinds = Object.fromEntries(Object.entries(viewers).flatMap(([viewer, extensions]) => extensions.map((extension) => [extension, `view:${viewer}`])));

/** Opened with their own application: Windows has nothing to show them here. */
export const isOffice = (path) => /\.(docx?|xlsx?|pptx?|rtf|od[tsp])$/i.test(path);

/** The same rules as `kindOfName`, for the folder scan (folder.rs): it looks into any other file. */
export const knownNames = {
  extensions: [...markdown, 'csv', 'tsv', 'log', 'txt', 'text', 'svg', 'ipynb', ...Object.keys(viewerKinds), ...Object.keys(code)],
  names: Object.keys(names),
  prefixes: ['.env', 'dockerfile'],
};

/** Past this many characters highlighting would stall opening the file. */
export const HIGHLIGHT_LIMIT = 400_000;
const SAMPLE = 16_384;

export const fileName = (path) => path.split(/[\\/]/).pop();

/** The extension as written, without the dot; '' for "Makefile" and ".env". */
export function extensionOf(path) {
  return /.\.([^.]+)$/.exec(fileName(path))?.[1] ?? '';
}

export const isImage = (path) => /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(path);

/** The kind its name gives a file, or null when the name says nothing. */
export function kindOfName(path) {
  const name = fileName(path).toLowerCase();
  const extension = extensionOf(name);
  if (markdown.has(extension)) return 'markdown';
  if (extension === 'csv' || extension === 'tsv' || extension === 'log') return extension;
  if (extension === 'txt' || extension === 'text') return 'text';
  if (extension === 'svg') return 'svg';
  if (extension === 'ipynb') return 'notebook';
  if (Object.hasOwn(viewerKinds, extension)) return viewerKinds[extension];
  if (Object.hasOwn(code, extension)) return `code:${code[extension]}`;
  if (Object.hasOwn(names, name)) return `code:${names[name]}`;
  // ".env.local", "Dockerfile.dev" and friends (also in knownNames).
  if (name.startsWith('.env')) return 'code:ini';
  if (name.startsWith('dockerfile')) return 'code:dockerfile';
  return null;
}

function scriptLanguage(shebang) {
  const words = shebang.trim().split(/\s+/);
  let interpreter = words[0].split('/').pop();
  // Covers env -S python3 -u and environment assignments before the interpreter.
  if (interpreter === 'env') interpreter = (words.slice(1).find((word) => !word.startsWith('-') && !word.includes('=')) ?? '').split('/').pop();
  const name = interpreter.toLowerCase().replace(/^[\d.]+|[\d.]+$/g, '');
  if (['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'fish'].includes(name)) return 'shell';
  if (['python', 'pypy'].includes(name)) return 'python';
  if (['node', 'nodejs', 'bun'].includes(name)) return 'javascript';
  if (['deno', 'ts-node'].includes(name)) return 'typescript';
  if (['ruby', 'perl', 'php', 'swift', 'lua', 'julia'].includes(name)) return name;
  if (['pwsh', 'powershell'].includes(name)) return 'powershell';
  return name === 'rscript' ? 'r' : null;
}

// Only distinctive syntax at the start of lines. A single keyword in prose is insufficient.
const signatures = [
  ['python', /^[ \t]*(?:(?:async )?def \w+\([^\n]*\)[^\n]*:|from [\w.]+ import \w+|if __name__\s*==\s*['"]__main__['"])/m],
  ['shell', /^[ \t]*(?:set -[a-zA-Z]*[eu][a-zA-Z]*\b|(?:export|local) \w+=|(?:if|while) \[\[? .*\];[ \t]*(?:then|do)\b)/m],
  ['javascript', /^[ \t]*(?:(?:const|let|var) \w+\s*=\s*(?:require\(|.*=>)|(?:export )?(?:async )?function \w+\(.*\)\s*\{|console\.(?:log|warn|error)\()/m],
  ['sql', /^[ \t]*(?:select\b.+\bfrom\s+\w|create\s+table\s+\w|insert\s+into\s+\w)/im],
  ['ini', /^\[[\w .-]+\][ \t]*\r?\n[ \t]*[\w.-]+[ \t]*=/m],
  ['yaml', /^[ \t]*[\w.-]+:[ \t][^\n]*\n[ \t]*[\w.-]+:[ \t]/m],
];

function isJSON(text) {
  try { JSON.parse(text); return true; } catch { return false; }
}

/** The kind of a file from its name, or from its text when the name says nothing. */
export function kindOf(path, text) {
  const known = kindOfName(path);
  if (known) return known;
  const sample = text.slice(0, SAMPLE).replace(/^[\s\ufeff]+/, '');
  const line = sample.split(/\r?\n/, 1)[0];
  if (line.startsWith('#!')) {
    const language = scriptLanguage(line.slice(2));
    if (language) return `code:${language}`;
  }
  if (/^[{[]/.test(sample) && isJSON(text)) return 'code:json';
  const header = line.toLowerCase();
  if (header.startsWith('<!doctype html') || header.startsWith('<html')) return 'code:html';
  if (header.startsWith('<?xml') || header.startsWith('<svg')) return 'code:xml';
  if (header.startsWith('<?php')) return 'code:php';
  if (header.startsWith('diff --git ')) return 'code:diff';
  const match = signatures.find(([, pattern]) => pattern.test(sample));
  return match ? `code:${match[0]}` : 'text';
}

/** Highlighting language for the editor and the page. */
export const languageOf = (kind) => ({ svg: 'xml', notebook: 'json' }[kind] ?? (kind.startsWith('code:') ? kind.slice(5) : null));

/** 'image', 'pdf' or 'media' for a file that is not text; otherwise null. */
export const viewerOf = (kind) => (kind?.startsWith('view:') ? kind.slice(5) : null);

/** Logs are only read, and viewed files have no text at all. */
export const isReadOnly = (kind) => kind === 'log' || !!viewerOf(kind);

export function fileSize(bytes) {
  const power = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  return `${(bytes / 1024 ** power).toFixed(power ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][power]}`;
}

/** Short label for the status bar, "SQL" or "CSV"; null for Markdown. */
export function labelOf(kind) {
  if (kind === 'markdown') return null;
  if (kind === 'notebook') return 'IPYNB';
  return kind === 'text' ? 'TXT' : (kind.startsWith('code:') ? kind.slice(5) : kind).toUpperCase();
}

/** Prose is counted in words, everything else in lines. */
export const isProse = (kind) => kind === 'markdown' || kind === 'text';

export function iconOf(kind) {
  if (kind.startsWith('code:')) return 'code';
  return { text: 'text', csv: 'table', tsv: 'table', log: 'list', svg: 'image', notebook: 'book', 'view:image': 'image', 'view:pdf': 'pdf', 'view:media': 'media' }[kind] ?? 'file';
}

/** Code, data and documents from the web have no live Markdown editor. */
export function allowedMode(kind, mode, web = false) {
  if (isReadOnly(kind)) return 'read';
  return (web || kind !== 'markdown') && mode === 'edit' ? 'source' : mode;
}

// ---------------------------------------------------------------- turning files into something to read

/** RFC 4180: quoted fields may hold separators, line breaks and doubled quotes. */
export function parseDelimited(text, separator) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (quoted) {
      if (character !== '"') field += character;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (character === '"' && !field) {
      quoted = true;
    } else if (character === separator) {
      row.push(field); field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += character;
    }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.length > 1 || cells[0]);
}

const escapeCell = (cell) => cell.replace(/\r?\n/g, ' ').replace(/[\\`*_{}[\]<>#|~&$]/g, '\\$&').trim();

/** Markdown for a CSV/TSV file: a GitHub table, capped so very large files stay quick. */
export function markdownTable(text, separator, limit = 1000) {
  const rows = parseDelimited(text, separator);
  if (!rows.length) return '';
  const body = rows.slice(1);
  const shown = [rows[0], ...body.slice(0, limit)];
  const width = Math.max(...shown.map((cells) => cells.length));
  const line = (cells) => `| ${Array.from({ length: width }, (_, i) => escapeCell(cells[i] ?? '')).join(' | ')} |`;
  const lines = [line(shown[0]), '|' + ' --- |'.repeat(width), ...shown.slice(1).map(line)];
  if (body.length > limit) lines.push('', `*${limit} / ${body.length}*`);
  return lines.join('\n');
}

/**
 * Minified JSON gets line breaks and indentation, keeping every key where it was.
 * Already formatted or invalid JSON is returned untouched.
 */
export function prettyJSON(text) {
  if (text.length <= 200 || text.slice(0, 2000).includes('\n') || !isJSON(text)) return text;
  let depth = 0;
  const newline = () => '\n' + '  '.repeat(depth);
  // Strings, empty containers, then single characters; text between them is numbers and words.
  return text.replace(/"(?:[^"\\]|\\.)*"|\{\s*\}|\[\s*\]|[{}[\],:]|\s+/g, (token) => {
    if (token[0] === '"') return token;
    if (/^\s/.test(token)) return '';
    if (token.length > 1) return token[0] + token.at(-1);
    if (token === '{' || token === '[') { depth++; return token + newline(); }
    if (token === '}' || token === ']') { depth--; return newline() + token; }
    return token === ',' ? ',' + newline() : ': ';
  });
}
