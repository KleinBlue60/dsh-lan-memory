import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const opts = {
    patchFile: '',
    entryPath: '',
    memdUrl: 'http://127.0.0.1:7799',
    uninstall: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--patch-file') opts.patchFile = argv[++i] ?? '';
    else if (arg === '--entry-path') opts.entryPath = argv[++i] ?? '';
    else if (arg === '--memd-url') opts.memdUrl = argv[++i] ?? opts.memdUrl;
    else if (arg === '--uninstall') opts.uninstall = true;
  }
  return opts;
}

const BEGIN_MARKER = '# BEGIN LAN-MEMORY-DSH';
const END_MARKER = '# END LAN-MEMORY-DSH';
const PLUGIN_ID_RE = /^(\s*)-\s+id:\s*['"]?lan-memory-dsh['"]?(?:\s*(?:#.*)?)?$/;
const INSERT_HEADER_RE = /^(\s*)-\s+insert:\s*(?:#.*)?$/;

function leadingSpaces(line) {
  const m = /^(\s*)/.exec(line);
  return m ? m[1].length : 0;
}

function stripMarkedBlocks(lines) {
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    const t = line.trim();
    if (t === BEGIN_MARKER) {
      inBlock = true;
      continue;
    }
    if (inBlock) {
      if (t === END_MARKER) {
        inBlock = false;
      }
      continue;
    }
    out.push(line);
  }
  return out;
}

function nextNonEmptyIndent(lines, fromIndex) {
  for (let i = fromIndex; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '' || t.startsWith('#')) continue;
    return leadingSpaces(lines[i]);
  }
  return -1;
}

/**
 * Structurally remove any `- id: lan-memory-dsh` entry even when dsh Desktop
 * rewrites `cordis.patch.yml` and strips `# BEGIN/# END` comments.
 */
function stripPluginEntries(text) {
  let lines = stripMarkedBlocks(text.split(/\r?\n/));

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < lines.length; i++) {
      const m = PLUGIN_ID_RE.exec(lines[i]);
      if (!m) continue;

      const itemIndent = m[1].length;
      let end = i + 1;
      while (end < lines.length) {
        const line = lines[end];
        const t = line.trim();
        if (t === '') {
          // Include trailing blank lines only if the block clearly continues deeper
          if (nextNonEmptyIndent(lines, end + 1) > itemIndent) {
            end += 1;
            continue;
          }
          break;
        }
        if (leadingSpaces(line) > itemIndent) {
          end += 1;
          continue;
        }
        break;
      }

      lines.splice(i, end - i);
      changed = true;

      // If this item lived inside a `- insert:` wrapper that is now empty, remove that wrapper line too.
      for (let j = i - 1; j >= 0; j--) {
        const prev = lines[j];
        const pt = prev.trim();
        if (pt === '' || pt.startsWith('#')) continue;
        const ins = INSERT_HEADER_RE.exec(prev);
        if (ins && ins[1].length < itemIndent) {
          const insertIndent = ins[1].length;
          const nextIndent = nextNonEmptyIndent(lines, j + 1);
          if (nextIndent <= insertIndent) {
            lines.splice(j, 1);
          }
        }
        break;
      }
      break;
    }
  }

  return lines.join('\n');
}

function hasExistingPluginEntry(text) {
  return text.split(/\r?\n/).some((line) => PLUGIN_ID_RE.test(line)) || text.includes(BEGIN_MARKER);
}

function hasNonCommentContent(text) {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line === '[]') continue;
    return true;
  }
  return false;
}

function removeBareEmptyArray(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '[]')
    .join('\n');
}

function escapeSingleQuotedYaml(str) {
  return str.replace(/'/g, "''");
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.patchFile) {
  console.error(
    'Usage: node patch-dsh-config.mjs --patch-file <path> --entry-path <path> [--memd-url <url>] [--uninstall]'
  );
  process.exit(2);
}

const patchFile = path.resolve(opts.patchFile);
const exists = fs.existsSync(patchFile);
const original = exists ? fs.readFileSync(patchFile, 'utf8') : '';

if (opts.uninstall) {
  if (!exists || !hasExistingPluginEntry(original)) {
    console.log(`[patch-dsh-config] Not present in ${patchFile}; skipped.`);
    process.exit(0);
  }
  fs.copyFileSync(patchFile, `${patchFile}.bak`);
  const cleaned = stripPluginEntries(original).trimEnd();
  const nextText = hasNonCommentContent(cleaned)
    ? `${cleaned}\n`
    : cleaned
      ? `${cleaned}\n[]\n`
      : '[]\n';
  fs.writeFileSync(patchFile, nextText, 'utf8');
  console.log(`[patch-dsh-config] Removed lan-memory-dsh from ${patchFile}`);
  process.exit(0);
}

if (!opts.entryPath) {
  console.error('Missing --entry-path when installing.');
  process.exit(2);
}

const entryUrl = pathToFileURL(path.resolve(opts.entryPath)).href;
const block = [
  BEGIN_MARKER,
  '- insert:',
  '    - id: lan-memory-dsh',
  `      name: '${escapeSingleQuotedYaml(entryUrl)}'`,
  '      config:',
  `        memdUrl: '${escapeSingleQuotedYaml(opts.memdUrl)}'`,
  END_MARKER,
].join('\n');

fs.mkdirSync(path.dirname(patchFile), { recursive: true });
if (exists) {
  fs.copyFileSync(patchFile, `${patchFile}.bak`);
}

const base = stripPluginEntries(original);

let nextContent;
if (!hasNonCommentContent(base)) {
  const headerOnly = removeBareEmptyArray(base).trimEnd();
  nextContent = headerOnly ? `${headerOnly}\n${block}\n` : `${block}\n`;
} else {
  nextContent = `${base.trimEnd()}\n${block}\n`;
}

fs.writeFileSync(patchFile, nextContent, 'utf8');
console.log(`[patch-dsh-config] Patched ${patchFile} -> ${entryUrl}`);
