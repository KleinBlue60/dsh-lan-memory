import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventRecord, ProposalItem } from '@lan-memory/protocol';
import {
  checkProtocolCompatibility,
  isSafeIdSegment,
  isSafeRelativePublishPath,
  sanitizeIdSegment,
  validateEventRecord,
  validateProposalItem,
} from '@lan-memory/protocol';
import {
  BaselineRedactor,
  HardenedSqlite,
  HeuristicDeciderService,
  parseAntigravityTranscriptLines,
  resolvePrivacyScope,
} from '@lan-memory/core-kernel';
import {
  CausalEventStore,
  PublishEngine,
  isProposalEligibleForAutoPublish,
} from '@lan-memory/master';
import { trimToSkeleton } from '@lan-memory/plugin-sleep-distiller';

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const FIXTURES_DIR = path.join(ROOT_DIR, 'tests', 'fixtures');

function readJsonFixture<T>(fileName: string): T {
  const full = path.join(FIXTURES_DIR, fileName);
  return JSON.parse(fs.readFileSync(full, 'utf8')) as T;
}

const tempDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient cleanup locks
    }
  }
});

describe('Golden Fixture Data-Driven Validation (C05, C12, C13, C14, C16)', () => {
  it('C12: validates all redaction whitelist, secret patterns & LOCAL_ONLY fixtures', () => {
    const data = readJsonFixture<{
      whitelistTokens: Array<{ id: string; token: string }>;
      mustRedactStrings: Array<{
        id: string;
        input: string;
        mustNotContain: string[];
        mustContain: string[];
      }>;
      localOnlyCases: Array<{
        id: string;
        workspacePath: string;
        patterns: string[];
        expected: 'LOCAL_ONLY' | 'STANDARD';
      }>;
    }>('redaction-samples.json');

    const redactor = new BaselineRedactor();

    for (const item of data.whitelistTokens) {
      expect(redactor.isWhitelistedToken(item.token), item.id).toBe(true);
      expect(redactor.redactString(item.token), item.id).toBe(item.token);
      expect(redactor.detectPotentialLeak(item.token), item.id).toEqual([]);
    }

    for (const sample of data.mustRedactStrings) {
      const redacted = redactor.redactString(sample.input);
      for (const secret of sample.mustNotContain) {
        expect(redacted, `${sample.id} leaked ${secret}`).not.toContain(secret);
      }
      for (const expectedMarker of sample.mustContain) {
        expect(redacted, `${sample.id} missing ${expectedMarker}`).toContain(
          expectedMarker
        );
      }
      // After baseline redaction, detectPotentialLeak must report zero remaining leaks
      expect(redactor.detectPotentialLeak(redacted), sample.id).toEqual([]);
    }

    for (const loc of data.localOnlyCases) {
      expect(
        resolvePrivacyScope(loc.workspacePath, loc.patterns),
        loc.id
      ).toBe(loc.expected);
    }
  });

  it('C08 & C13: parses Antigravity transcript fixture accurately and trims >2KB log to skeleton', () => {
    const rawLines = fs
      .readFileSync(
        path.join(FIXTURES_DIR, 'antigravity-transcripts.jsonl'),
        'utf8'
      )
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);

    const parsed = parseAntigravityTranscriptLines(rawLines, 'auto');
    expect(parsed.detectedModel).toBe('gemini-2.5-pro');
    expect(parsed.hasError).toBe(true);
    expect(parsed.userCorrected).toBe(true);
    expect(parsed.steps.length).toBeGreaterThanOrEqual(5);

    // Line 3 has explicit exitCode: 0 with "error:" / "ENOENT" words in stdout -> must NOT mark error
    const benignZeroExitStep = parsed.steps.find((s) =>
      s.contentRedacted?.includes('ENOENT handled gracefully')
    );
    expect(benignZeroExitStep).toBeDefined();
    expect(benignZeroExitStep?.status).toBe('ok');
    expect(benignZeroExitStep?.errorMessage).toBeUndefined();

    // Line 4 has exitCode: 1 -> must mark error
    const realFailureStep = parsed.steps.find((s) =>
      s.contentRedacted?.includes('/app/packages/master/dist/cli.js')
    );
    expect(realFailureStep).toBeDefined();
    expect(realFailureStep?.status).toBe('error');

    // Line 7 (>3KB build output) -> C13 skeleton trim preserves ERROR/FATAL & stays <= 2048 chars
    const verboseStep = parsed.steps.find((s) =>
      s.contentRedacted?.includes('simulated compiler failure')
    );
    expect(verboseStep).toBeDefined();
    const rawVerbose = verboseStep!.contentRedacted!;
    expect(rawVerbose.length).toBeGreaterThan(2048);

    const trimmed = trimToSkeleton(rawVerbose, 2048);
    expect(trimmed.length).toBeLessThanOrEqual(2048);
    expect(trimmed).toContain('ERROR: simulated compiler failure');
    expect(trimmed).toContain('[skeleton trimmed');
  });

  it('C16 & Security: validates protocol version matrix, safe ID segments, publish paths & EventRecord', () => {
    const data = readJsonFixture<{
      versions: Array<{ version: string; expectedCompatible: boolean }>;
      idSegments: { valid: string[]; invalid: string[] };
      publishPaths: { valid: string[]; invalid: string[] };
      eventValidation: {
        validEvent: EventRecord;
        invalidCases: Array<{
          id: string;
          patch: Record<string, unknown>;
          expectedErrorIncludes: string;
        }>;
      };
    }>('protocol-compat.json');

    for (const v of data.versions) {
      expect(
        checkProtocolCompatibility(v.version).compatible,
        `version=${v.version}`
      ).toBe(v.expectedCompatible);
    }

    for (const seg of data.idSegments.valid) {
      expect(isSafeIdSegment(seg), seg).toBe(true);
    }
    for (const bad of data.idSegments.invalid) {
      expect(isSafeIdSegment(bad), bad).toBe(false);
      const sanitized = sanitizeIdSegment(bad, 'safe');
      expect(isSafeIdSegment(sanitized), `sanitized(${bad})=${sanitized}`).toBe(
        true
      );
    }

    for (const rel of data.publishPaths.valid) {
      expect(isSafeRelativePublishPath(rel), rel).toBe(true);
    }
    for (const badRel of data.publishPaths.invalid) {
      expect(isSafeRelativePublishPath(badRel), badRel).toBe(false);
    }

    expect(validateEventRecord(data.eventValidation.validEvent)).toEqual([]);
    for (const badCase of data.eventValidation.invalidCases) {
      const candidate = {
        ...data.eventValidation.validEvent,
        ...badCase.patch,
      } as EventRecord;
      const errs = validateEventRecord(candidate);
      expect(errs.length, badCase.id).toBeGreaterThan(0);
      expect(errs.join('; '), badCase.id).toContain(
        badCase.expectedErrorIncludes
      );
    }
  });

  it('C14: enforces PublishEngine 4-layer gates and tiered/full_auto eligibility against fixtures', () => {
    const outboxData = readJsonFixture<{
      idempotentEvent: EventRecord;
      poisonPillEvent: EventRecord;
      chineseDeciderSamples: {
        rubric: string;
        highValueChineseError: string;
        lowValueChitchat: string;
      };
    }>('outbox-events.json');

    const propData = readJsonFixture<{
      baselinePublishedFiles: Array<{ relPath: string; content: string }>;
      validLowRiskPitfall: Omit<ProposalItem, 'evidenceRefs'>;
      validSkillBase: Omit<ProposalItem, 'evidenceRefs'>;
      gate1MissingEvidence: ProposalItem;
      gate2SecretLeak: Omit<ProposalItem, 'evidenceRefs'>;
      gate3BlastRadiusDeletes: Array<Omit<ProposalItem, 'evidenceRefs'>>;
    }>('publish-proposals.json');

    // Poison pill fails protocol validation while valid event passes
    expect(validateEventRecord(outboxData.idempotentEvent)).toEqual([]);
    expect(
      validateEventRecord(outboxData.poisonPillEvent).length
    ).toBeGreaterThan(0);

    const tmp = makeTmpDir('lan-mem-fixture-pub-');
    const sqlite = new HardenedSqlite({
      dbPath: path.join(tmp, 'master.db'),
    });
    try {
      const causal = new CausalEventStore(sqlite, path.join(tmp, 'raw'));
      const redactor = new BaselineRedactor();
      const engine = new PublishEngine(
        path.join(tmp, 'staging'),
        path.join(tmp, 'published'),
        causal,
        redactor
      );

      // Ingest valid evidence event & test idempotent duplicate rejection
      const ingest1 = causal.ingestBatch({
        protocolVersion: '1.0',
        machineId: outboxData.idempotentEvent.machineId,
        events: [outboxData.idempotentEvent],
      });
      expect(ingest1.acceptedIds).toEqual([
        outboxData.idempotentEvent.idempotencyKey,
      ]);
      const ingest2 = causal.ingestBatch({
        protocolVersion: '1.0',
        machineId: outboxData.idempotentEvent.machineId,
        events: [outboxData.idempotentEvent],
      });
      expect(ingest2.duplicateIds).toEqual([
        outboxData.idempotentEvent.idempotencyKey,
      ]);

      const realEvidence = [
        {
          machineId: outboxData.idempotentEvent.machineId,
          sessionId: outboxData.idempotentEvent.sessionId,
          eventId: outboxData.idempotentEvent.eventId,
        },
      ];

      // Eligibility matrix checks
      const lowRisk: ProposalItem = {
        ...propData.validLowRiskPitfall,
        evidenceRefs: realEvidence,
      };
      const skillProp: ProposalItem = {
        ...propData.validSkillBase,
        evidenceRefs: realEvidence,
      };
      expect(isProposalEligibleForAutoPublish(lowRisk, 'manual').eligible).toBe(
        false
      );
      expect(isProposalEligibleForAutoPublish(lowRisk, 'tiered').eligible).toBe(
        true
      );
      expect(
        isProposalEligibleForAutoPublish(skillProp, 'tiered').eligible
      ).toBe(false);
      expect(
        isProposalEligibleForAutoPublish(skillProp, 'full_auto').eligible
      ).toBe(true);

      // Seed baseline 5 files into rev_0001
      for (let i = 0; i < propData.baselinePublishedFiles.length; i++) {
        const f = propData.baselinePublishedFiles[i];
        const seedProp: ProposalItem = {
          proposalId: `prop_seed_${i}`,
          kind: f.relPath.startsWith('timeline/') ? 'timeline_entry' : 'decision',
          title: `Seed ${i}`,
          summary: `Seed file ${f.relPath}`,
          content: f.content,
          featureTags: ['seed'],
          targetPath: f.relPath,
          operation: 'upsert',
          evidenceRefs: realEvidence,
          confidence: 0.9,
          status: 'pending',
          createdAt: '2026-11-30T09:00:00.000Z',
        };
        expect(validateProposalItem(seedProp)).toEqual([]);
        engine.submitProposal(seedProp);
        engine.reviewProposal(seedProp.proposalId, 'approved');
      }
      const seedPub = engine.publishApproved();
      expect(seedPub.ok).toBe(true);
      expect(seedPub.revision).toBe('rev_0001');

      // Gate 1: Missing raw evidence rejected
      engine.submitProposal(propData.gate1MissingEvidence);
      engine.reviewProposal(propData.gate1MissingEvidence.proposalId, 'approved');
      const g1Res = engine.publishApproved({
        onlyProposalIds: [propData.gate1MissingEvidence.proposalId],
      });
      expect(g1Res.ok).toBe(false);
      expect(g1Res.rejectedReasons.join(' ')).toContain('Evidence Gate');

      // Gate 2: Leaked secret in proposal body rejected
      const gate2Prop: ProposalItem = {
        ...propData.gate2SecretLeak,
        evidenceRefs: realEvidence,
      };
      engine.submitProposal(gate2Prop);
      engine.reviewProposal(gate2Prop.proposalId, 'approved');
      const g2Res = engine.publishApproved({
        onlyProposalIds: [gate2Prop.proposalId],
      });
      expect(g2Res.ok).toBe(false);
      expect(g2Res.rejectedReasons.join(' ')).toContain('Redaction Gate');

      // Gate 3: Deleting 2/5 (40% > 20%) trips blast-radius guard
      const delIds: string[] = [];
      for (const d of propData.gate3BlastRadiusDeletes) {
        const delProp: ProposalItem = { ...d, evidenceRefs: realEvidence };
        engine.submitProposal(delProp);
        engine.reviewProposal(delProp.proposalId, 'approved');
        delIds.push(delProp.proposalId);
      }
      const g3Res = engine.publishApproved({ onlyProposalIds: delIds });
      expect(g3Res.ok).toBe(false);
      expect(g3Res.trippedBlastRadius).toBe(true);

      // Valid low-risk proposal publishes cleanly as rev_0002
      engine.submitProposal(lowRisk);
      engine.reviewProposal(lowRisk.proposalId, 'approved');
      const okRes = engine.publishApproved({
        onlyProposalIds: [lowRisk.proposalId],
      });
      expect(okRes.ok).toBe(true);
      expect(okRes.revision).toBe('rev_0002');
      expect(engine.getPublishedFileContent(lowRisk.targetPath)).toContain(
        '\\uFEFF'
      );
    } finally {
      sqlite.close();
    }
  });

  it('System-1: HeuristicDeciderService ranks Chinese error fixture above chitchat', async () => {
    const outboxData = readJsonFixture<{
      chineseDeciderSamples: {
        rubric: string;
        highValueChineseError: string;
        lowValueChitchat: string;
      };
    }>('outbox-events.json');

    const decider = new HeuristicDeciderService();
    const errScore = await decider.score(
      outboxData.chineseDeciderSamples.highValueChineseError,
      outboxData.chineseDeciderSamples.rubric
    );
    const chatScore = await decider.score(
      outboxData.chineseDeciderSamples.lowValueChitchat,
      outboxData.chineseDeciderSamples.rubric
    );
    expect(errScore.score).toBeGreaterThan(chatScore.score);
    expect(errScore.score).toBeGreaterThan(0.15);
  });
});
