import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'deploy', 'worker-bundle');

const WORKER_PACKAGES = [
  'protocol',
  'core-kernel',
  'worker-daemon',
  'plugin-dsh',
  'plugin-antigravity',
];

function copyDirDereferenced(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirDereferenced(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    } else if (entry.isSymbolicLink()) {
      const targetStat = fs.statSync(srcPath);
      if (targetStat.isDirectory()) {
        copyDirDereferenced(srcPath, dstPath);
      } else {
        fs.copyFileSync(srcPath, dstPath);
      }
    }
  }
}

function resolvePackageRootJson(depName, fromPkgJson) {
  const req = createRequire(fs.realpathSync(fromPkgJson));
  let startFile;
  try {
    startFile = req.resolve(depName);
  } catch {
    startFile = req.resolve(`${depName}/package.json`);
  }
  let cur = path.dirname(fs.realpathSync(startFile));
  while (cur !== path.dirname(cur)) {
    const candidate = path.join(cur, 'package.json');
    if (fs.existsSync(candidate)) {
      try {
        const meta = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (meta.name === depName) {
          return candidate;
        }
      } catch {
        // ignore invalid json
      }
    }
    cur = path.dirname(cur);
  }
  throw new Error(`Unable to locate root package.json for "${depName}" from ${fromPkgJson}`);
}

function collectStats(dir) {
  let fileCount = 0;
  let totalBytes = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        totalBytes += fs.statSync(full).size;
      }
    }
  };
  walk(dir);
  return { fileCount, totalBytes };
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const resolvedExternalDeps = new Map();
const queue = [];

for (const pkgFolder of WORKER_PACKAGES) {
  const srcPkgDir = path.join(rootDir, 'packages', pkgFolder);
  const srcDist = path.join(srcPkgDir, 'dist');
  const srcPkgJson = path.join(srcPkgDir, 'package.json');

  if (!fs.existsSync(srcDist)) {
    throw new Error(
      `Missing compiled dist/ for packages/${pkgFolder}. Run TypeScript build first.`
    );
  }

  const pkgMeta = JSON.parse(fs.readFileSync(srcPkgJson, 'utf8'));

  const bundlePkgDir = path.join(outDir, 'packages', pkgFolder);
  fs.mkdirSync(bundlePkgDir, { recursive: true });
  fs.copyFileSync(srcPkgJson, path.join(bundlePkgDir, 'package.json'));
  copyDirDereferenced(srcDist, path.join(bundlePkgDir, 'dist'));

  if (pkgFolder === 'plugin-antigravity') {
    const agBundle = path.join(srcPkgDir, 'antigravity-bundle');
    if (fs.existsSync(agBundle)) {
      copyDirDereferenced(agBundle, path.join(bundlePkgDir, 'antigravity-bundle'));
    }
  }

  const nmPkgDir = path.join(outDir, 'node_modules', pkgMeta.name);
  fs.mkdirSync(nmPkgDir, { recursive: true });
  fs.copyFileSync(srcPkgJson, path.join(nmPkgDir, 'package.json'));
  copyDirDereferenced(srcDist, path.join(nmPkgDir, 'dist'));

  for (const depName of Object.keys(pkgMeta.dependencies ?? {})) {
    if (!depName.startsWith('@lan-memory/')) {
      queue.push({ depName, fromPkgJson: srcPkgJson, optional: false });
    }
  }
}

while (queue.length > 0) {
  const { depName, fromPkgJson, optional } = queue.shift();
  if (resolvedExternalDeps.has(depName)) continue;

  let depPkgJsonPath;
  try {
    depPkgJsonPath = resolvePackageRootJson(depName, fromPkgJson);
  } catch (err) {
    if (optional) continue;
    throw err;
  }

  const realDepDir = fs.realpathSync(path.dirname(depPkgJsonPath));
  resolvedExternalDeps.set(depName, realDepDir);

  const dstDepDir = path.join(outDir, 'node_modules', ...depName.split('/'));
  copyDirDereferenced(realDepDir, dstDepDir);

  const depMeta = JSON.parse(fs.readFileSync(depPkgJsonPath, 'utf8'));
  for (const childDep of Object.keys(depMeta.dependencies ?? {})) {
    if (!resolvedExternalDeps.has(childDep)) {
      queue.push({ depName: childDep, fromPkgJson: depPkgJsonPath, optional: false });
    }
  }
  for (const peerDep of Object.keys(depMeta.peerDependencies ?? {})) {
    if (!resolvedExternalDeps.has(peerDep)) {
      queue.push({ depName: peerDep, fromPkgJson: depPkgJsonPath, optional: true });
    }
  }
}

const scriptsOut = path.join(outDir, 'scripts');
fs.mkdirSync(scriptsOut, { recursive: true });
for (const s of [
  'install-worker.ps1',
  'worker-ctl.ps1',
  'start-worker.ps1',
  'install-antigravity-plugin.ps1',
  'install-dsh-plugin.ps1',
  'patch-dsh-config.mjs',
]) {
  fs.copyFileSync(
    path.join(rootDir, 'scripts', s),
    path.join(scriptsOut, s)
  );
}

fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify(
    {
      name: 'lan-memory-worker-bundle',
      version: '0.1.0',
      private: true,
      type: 'module',
      engines: { node: '>=22.12.0' },
    },
    null,
    2
  ) + '\n',
  'utf8'
);

fs.writeFileSync(
  path.join(outDir, 'README-WORKER.txt'),
  `LAN Memory Worker 绿色安装包（免 pnpm install，需 Node.js >= 22.12）

1. 在 NAS 控制台（例如 http://<NAS_IP>:7788/ ）生成一次性配对码 PAIR-XXXXXXXX
2. 在本目录打开 PowerShell 运行（修改 -MachineId 区分不同电脑，例如 worker-pc-2 或 worker-laptop）：
   powershell -ExecutionPolicy Bypass -File .\\scripts\\install-worker.ps1 -MasterUrl http://<MASTER_HOST>:7788 -MachineId worker-pc-2 -PairCode PAIR-XXXXXXXX
3. 若本机也使用 Antigravity，再运行一次：
   powershell -ExecutionPolicy Bypass -File .\\scripts\\install-antigravity-plugin.ps1
4. 若本机也使用 DeepSeek Harness (dsh)，再运行一次：
   powershell -ExecutionPolicy Bypass -File .\\scripts\\install-dsh-plugin.ps1
5. 日常查看状态或日志：
   powershell -ExecutionPolicy Bypass -File .\\scripts\\worker-ctl.ps1 status
   powershell -ExecutionPolicy Bypass -File .\\scripts\\worker-ctl.ps1 logs
`,
  'utf8'
);

const stats = collectStats(outDir);
console.log(
  `[build-worker-bundle] Ready at ${outDir}\n` +
    `  Workspace packages: ${WORKER_PACKAGES.join(', ')}\n` +
    `  External runtime deps (${resolvedExternalDeps.size}): ${[...resolvedExternalDeps.keys()].join(', ')}\n` +
    `  Total files: ${stats.fileCount}, Total size: ${(stats.totalBytes / 1024).toFixed(1)} KB`
);
