import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'deploy', 'nas-bundle');

const SERVER_PACKAGES = [
  'protocol',
  'core-kernel',
  'master',
  'plugin-sleep-distiller',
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

// 1. Copy compiled server workspace packages into packages/ and node_modules/@lan-memory/
const resolvedExternalDeps = new Map(); // pkgName -> realDirPath
const queue = [];

for (const pkgFolder of SERVER_PACKAGES) {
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

  // Also materialize under node_modules/@lan-memory/* with real files (no symlinks)
  const nmPkgDir = path.join(outDir, 'node_modules', pkgMeta.name);
  fs.mkdirSync(nmPkgDir, { recursive: true });
  fs.copyFileSync(srcPkgJson, path.join(nmPkgDir, 'package.json'));
  copyDirDereferenced(srcDist, path.join(nmPkgDir, 'dist'));

  for (const depName of Object.keys(pkgMeta.dependencies ?? {})) {
    if (!depName.startsWith('@lan-memory/')) {
      queue.push({ depName, fromPkgJson: srcPkgJson });
    }
  }
}

// 2. Recursively resolve & copy pure-JS third-party runtime dependencies
while (queue.length > 0) {
  const { depName, fromPkgJson } = queue.shift();
  if (resolvedExternalDeps.has(depName)) continue;

  const req = createRequire(fromPkgJson);
  let depPkgJsonPath;
  try {
    depPkgJsonPath = req.resolve(`${depName}/package.json`);
  } catch {
    // Fallback if package.json is not in exports map
    const mainEntry = req.resolve(depName);
    let cur = path.dirname(mainEntry);
    while (cur !== path.dirname(cur)) {
      const candidate = path.join(cur, 'package.json');
      if (fs.existsSync(candidate)) {
        const meta = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (meta.name === depName) {
          depPkgJsonPath = candidate;
          break;
        }
      }
      cur = path.dirname(cur);
    }
    if (!depPkgJsonPath) {
      throw new Error(`Unable to resolve package.json for dependency "${depName}" from ${fromPkgJson}`);
    }
  }

  const realDepDir = fs.realpathSync(path.dirname(depPkgJsonPath));
  resolvedExternalDeps.set(depName, realDepDir);

  const dstDepDir = path.join(outDir, 'node_modules', ...depName.split('/'));
  copyDirDereferenced(realDepDir, dstDepDir);

  const depMeta = JSON.parse(fs.readFileSync(depPkgJsonPath, 'utf8'));
  for (const childDep of Object.keys(depMeta.dependencies ?? {})) {
    if (!resolvedExternalDeps.has(childDep)) {
      queue.push({ depName: childDep, fromPkgJson: depPkgJsonPath });
    }
  }
}

// 3. Emit bundle root package.json, Dockerfile, docker-compose.yml & .env.example
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify(
    {
      name: 'lan-memory-master-bundle',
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
  path.join(outDir, 'Dockerfile'),
  `ARG NODE_IMAGE=node:22-slim
FROM \${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production
COPY . /app
EXPOSE 7788
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \\
  CMD node -e "fetch('http://127.0.0.1:7788/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "packages/plugin-sleep-distiller/dist/master-entry.js"]
`,
  'utf8'
);

fs.writeFileSync(
  path.join(outDir, 'docker-compose.yml'),
  `services:
  mem-master:
    build:
      context: .
      dockerfile: Dockerfile
      args:
        NODE_IMAGE: \${NODE_IMAGE:-node:22-slim}
    container_name: lan-memory-master
    restart: unless-stopped
    ports:
      - "\${MASTER_PORT:-7788}:7788"
    environment:
      - TZ=\${TZ:-Asia/Shanghai}
      - MASTER_HOST=0.0.0.0
      - MASTER_PORT=7788
      - MASTER_ID=\${MASTER_ID:-nas-dxp4800-plus}
      - MASTER_NVME_DIR=/data/nvme
      - MASTER_RAW_DIR=/data/raw
      - MASTER_STAGING_DIR=/data/staging
      - MASTER_PUBLISHED_DIR=/data/published
      - MASTER_ADMIN_TOKEN=\${MASTER_ADMIN_TOKEN:-change-me-admin-token}
      - TEACHER_API_BASE_URL=\${TEACHER_API_BASE_URL:-}
      - TEACHER_API_KEY=\${TEACHER_API_KEY:-}
      - TEACHER_MODEL=\${TEACHER_MODEL:-gpt-4o-mini}
      - DAILY_MAX_TEACHER_USD=\${DAILY_MAX_TEACHER_USD:-0.50}
      - DAILY_MAX_TEACHER_TOKENS=\${DAILY_MAX_TEACHER_TOKENS:-200000}
      - SLEEP_CRON_HOUR=\${SLEEP_CRON_HOUR:-2}
      - SLEEP_FLUSH_WAIT_MS=\${SLEEP_FLUSH_WAIT_MS:-15000}
      - PUBLISH_AUTO_MODE=\${PUBLISH_AUTO_MODE:-tiered}
    volumes:
      - \${NVME_DATA_DIR:-./data/nvme}:/data/nvme
      - \${HDD_DATA_DIR:-./data}/raw:/data/raw
      - \${HDD_DATA_DIR:-./data}/staging:/data/staging
      - \${HDD_DATA_DIR:-./data}/published:/data/published
`,
  'utf8'
);

fs.writeFileSync(
  path.join(outDir, '.env.example'),
  `TZ=Asia/Shanghai
NODE_IMAGE=node:22-slim
MASTER_ID=nas-dxp4800-plus
MASTER_PORT=7788
MASTER_ADMIN_TOKEN=replace-with-strong-token
NVME_DATA_DIR=/volume2/docker/lan-memory/nvme
HDD_DATA_DIR=/volume1/docker/lan-memory/data
TEACHER_API_BASE_URL=
TEACHER_API_KEY=
TEACHER_MODEL=gpt-4o-mini
DAILY_MAX_TEACHER_USD=0.50
DAILY_MAX_TEACHER_TOKENS=200000
SLEEP_CRON_HOUR=2
SLEEP_FLUSH_WAIT_MS=15000
PUBLISH_AUTO_MODE=tiered
`,
  'utf8'
);

const stats = collectStats(outDir);
console.log(
  `[build-nas-bundle] Ready at ${outDir}\n` +
    `  Workspace packages: ${SERVER_PACKAGES.join(', ')}\n` +
    `  External runtime deps: ${[...resolvedExternalDeps.keys()].join(', ')}\n` +
    `  Total files: ${stats.fileCount}, Total size: ${(stats.totalBytes / 1024).toFixed(1)} KB`
);
