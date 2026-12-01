import fs from 'node:fs';
import path from 'node:path';
import type {
  PublishedManifest,
  SnapshotBundleResponse,
} from '@lan-memory/protocol';
import {
  assertContainedPath,
  atomicWriteFileSync,
  listFilesRecursive,
  sha256File,
  sha256Hex,
} from '@lan-memory/core-kernel';

/**
 * C01 & C10: Worker Read-Only Snapshot Cache, SHA-256 Tamper Self-Repair,
 * and Static base.md vs Dynamic Model-Overlay Skill Resolver.
 */
export class ReadOnlySnapshotCache {
  private readonly manifestPath: string;
  private cachedManifest: PublishedManifest | null = null;
  private manifestMtimeMs = -1;
  private manifestSize = -1;
  private manifestIno = -1;

  constructor(public readonly cacheDir: string) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    this.manifestPath = path.join(this.cacheDir, 'manifest.json');
    this.reloadIfChanged();
  }

  /**
   * Hot-reloads `manifest.json` from disk whenever its mtime, size, or inode changes
   * (e.g. updated atomically by live memd while an offline-fallback MCP process holds a cache instance).
   */
  public reloadIfChanged(): void {
    if (!fs.existsSync(this.manifestPath)) {
      this.cachedManifest = null;
      this.manifestMtimeMs = -1;
      this.manifestSize = -1;
      this.manifestIno = -1;
      return;
    }
    try {
      const stat = fs.statSync(this.manifestPath);
      if (
        stat.mtimeMs === this.manifestMtimeMs &&
        stat.size === this.manifestSize &&
        stat.ino === this.manifestIno &&
        this.cachedManifest
      ) {
        return;
      }
      this.cachedManifest = JSON.parse(
        fs.readFileSync(this.manifestPath, 'utf8')
      ) as PublishedManifest;
      this.manifestMtimeMs = stat.mtimeMs;
      this.manifestSize = stat.size;
      this.manifestIno = stat.ino;
    } catch {
      this.cachedManifest = null;
      this.manifestMtimeMs = -1;
      this.manifestSize = -1;
      this.manifestIno = -1;
    }
  }

  public getCurrentRevision(): string | null {
    this.reloadIfChanged();
    return this.cachedManifest?.revision ?? null;
  }

  public getManifest(): PublishedManifest | null {
    this.reloadIfChanged();
    return this.cachedManifest;
  }

  /**
   * Verifies every file hash in the incoming snapshot bundle and atomically syncs local cache.
   */
  public applyBundle(bundle: SnapshotBundleResponse): {
    revision: string;
    fileCount: number;
  } {
    const { manifest, files } = bundle;
    // Verify SHA-256 of every file in the bundle BEFORE writing
    for (const [rel, meta] of Object.entries(manifest.files)) {
      const content = files[rel];
      if (content === undefined) {
        throw new Error(`Snapshot bundle missing file: ${rel}`);
      }
      if (sha256Hex(content) !== meta.sha256) {
        throw new Error(`Snapshot SHA-256 mismatch for file: ${rel}`);
      }
    }

    // Remove local files that are no longer in the manifest
    const existing = listFilesRecursive(this.cacheDir);
    for (const rel of existing) {
      if (rel === 'manifest.json') continue;
      if (!manifest.files[rel]) {
        const abs = assertContainedPath(this.cacheDir, rel);
        try {
          fs.unlinkSync(abs);
        } catch {
          // ignore
        }
      }
    }

    // Atomically write verified files
    for (const [rel, content] of Object.entries(files)) {
      const abs = assertContainedPath(this.cacheDir, rel);
      atomicWriteFileSync(abs, content);
    }

    atomicWriteFileSync(this.manifestPath, JSON.stringify(manifest, null, 2));
    this.cachedManifest = manifest;
    try {
      const st = fs.statSync(this.manifestPath);
      this.manifestMtimeMs = st.mtimeMs;
      this.manifestSize = st.size;
      this.manifestIno = st.ino;
    } catch {
      this.manifestMtimeMs = Date.now();
      this.manifestSize = -1;
      this.manifestIno = -1;
    }
    return {
      revision: manifest.revision,
      fileCount: Object.keys(manifest.files).length,
    };
  }

  /**
   * C01: Detects local tampering or missing files against manifest SHA-256 hashes.
   */
  public checkIntegrity(): { intact: boolean; tamperedFiles: string[] } {
    this.reloadIfChanged();
    if (!this.cachedManifest) {
      return { intact: true, tamperedFiles: [] };
    }
    const tamperedFiles: string[] = [];
    for (const [rel, meta] of Object.entries(this.cachedManifest.files)) {
      const abs = assertContainedPath(this.cacheDir, rel);
      if (!fs.existsSync(abs) || sha256File(abs) !== meta.sha256) {
        tamperedFiles.push(rel);
      }
    }
    return { intact: tamperedFiles.length === 0, tamperedFiles };
  }

  public readFile(relPath: string): string | null {
    this.reloadIfChanged();
    const abs = assertContainedPath(this.cacheDir, relPath);
    if (!fs.existsSync(abs)) return null;
    return fs.readFileSync(abs, 'utf8');
  }

  public listPaths(prefix?: string): string[] {
    this.reloadIfChanged();
    const all = listFilesRecursive(this.cacheDir).filter(
      (f) => f !== 'manifest.json'
    );
    if (!prefix) return all;
    const norm = prefix.replace(/\\/g, '/');
    return all.filter((f) => f.startsWith(norm));
  }

  /**
   * C10: Exports ONLY model-agnostic base.md into a static skills/<name>/SKILL.md directory
   * (used by Antigravity native skill discovery so concurrent chats with different models never clash).
   * Tracks NAS-managed skill names in `.managed-skills.json` so user-added custom skills are NEVER deleted.
   */
  public exportStaticBaseSkills(targetSkillsDir: string): string[] {
    this.reloadIfChanged();
    fs.mkdirSync(targetSkillsDir, { recursive: true });
    const managedPath = path.join(targetSkillsDir, '.managed-skills.json');
    const previouslyManaged = new Set<string>();
    if (fs.existsSync(managedPath)) {
      try {
        const raw = fs.readFileSync(managedPath, 'utf8').replace(/^\uFEFF/, '');
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item.trim()) {
              previouslyManaged.add(item.trim());
            }
          }
        }
      } catch {
        // Ignore corrupted tracking file; err on the side of preserving existing dirs
      }
    }

    const exported: string[] = [];
    const baseFiles = this.listPaths('skills/').filter((p) =>
      p.endsWith('/base.md')
    );

    const activeSkillNames = new Set<string>();
    for (const rel of baseFiles) {
      const parts = rel.split('/');
      if (parts.length !== 3) continue;
      const skillName = parts[1];
      activeSkillNames.add(skillName);
      const baseContent = this.readFile(rel) ?? '';
      const outPath = assertContainedPath(
        targetSkillsDir,
        `${skillName}/SKILL.md`
      );
      const header = baseContent.startsWith('---')
        ? baseContent
        : `---\nname: ${skillName}\ndescription: Read-only distilled best practice skill (${this.cachedManifest?.revision ?? 'local'})\n---\n\n${baseContent}`;
      atomicWriteFileSync(outPath, header);
      exported.push(skillName);
    }

    // Only clean up stale skill folders that were previously exported by NAS snapshot sync!
    // Non-managed / user-added skill directories are strictly preserved.
    for (const oldSkill of previouslyManaged) {
      if (!activeSkillNames.has(oldSkill)) {
        const oldDir = assertContainedPath(targetSkillsDir, oldSkill);
        if (fs.existsSync(oldDir)) {
          fs.rmSync(oldDir, {
            recursive: true,
            force: true,
          });
        }
      }
    }

    atomicWriteFileSync(
      managedPath,
      JSON.stringify([...activeSkillNames].sort(), null, 2) + '\n'
    );

    return exported;
  }

  /**
   * C10: Dynamically resolves `base.md` + model-specific overlay `models/{modelFamily}.md`
   * in memory per session without mutating shared disk files.
   */
  public resolveSkillForModel(
    skillName: string,
    modelId: string
  ): {
    skillName: string;
    revision: string | null;
    matchedModelOverlay: string | null;
    content: string;
  } | null {
    const base = this.readFile(`skills/${skillName}/base.md`);
    if (base === null) return null;

    const normalizedModel = modelId.toLowerCase();
    const overlayCandidates = this.listPaths(`skills/${skillName}/models/`);
    let matchedFile: string | null = null;
    for (const rel of overlayCandidates) {
      const family = path.basename(rel, '.md').toLowerCase();
      if (normalizedModel.includes(family)) {
        matchedFile = rel;
        break;
      }
    }

    if (!matchedFile) {
      return {
        skillName,
        revision: this.getCurrentRevision(),
        matchedModelOverlay: null,
        content: base,
      };
    }

    const overlayContent = this.readFile(matchedFile) ?? '';
    return {
      skillName,
      revision: this.getCurrentRevision(),
      matchedModelOverlay: path.basename(matchedFile, '.md'),
      content: `${base.trimEnd()}\n\n## Model-Specific Guidance (${path.basename(matchedFile, '.md')})\n\n${overlayContent.trim()}`,
    };
  }
}
