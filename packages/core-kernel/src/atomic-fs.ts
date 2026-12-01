import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * C15: Atomic file write (write temp -> fsync -> atomic rename).
 * Prevents half-written JSON or corrupted snapshots on power loss or crash.
 */
export function atomicWriteFileSync(
  targetPath: string,
  content: string | Buffer
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(targetPath)}.${process.pid}.${crypto
    .randomBytes(6)
    .toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const fd = fs.openSync(tmpPath, 'w');
  try {
    if (typeof content === 'string') {
      fs.writeFileSync(fd, content, 'utf8');
    } else {
      fs.writeFileSync(fd, content);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return sha256Hex(buf);
}

/**
 * Ensures resolvedPath is strictly contained inside rootDir (prevents path traversal).
 */
export function assertContainedPath(
  rootDir: string,
  relativePath: string
): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(
      `Path containment violation: "${relativePath}" escapes "${resolvedRoot}"`
    );
  }
  return resolvedTarget;
}

/**
 * Recursively list all files under a directory as forward-slash relative paths.
 */
export function listFilesRecursive(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(rootDir);
  return results.sort();
}
