import { describe, expect, it } from 'vitest';
import {
  invalidateEvidenceAfterEdit,
  requiresSourceCheck,
  stagingEvidenceStatus,
  storedHoldReasons,
} from './question-evidence';

describe('staging evidence status (STE-308)', () => {
  it('only a stored pass decision is a pass', () => {
    expect(stagingEvidenceStatus({ evidence: { decision: 'pass' } })).toBe('pass');
    expect(stagingEvidenceStatus({ evidence: { decision: 'hold' } })).toBe('hold');
    expect(stagingEvidenceStatus({ evidence: { decision: 'fail' } })).toBe('hold');
    expect(stagingEvidenceStatus({ evidence: { decision: 'PASS' } })).toBe('hold');
    expect(stagingEvidenceStatus({ evidence: {} })).toBe('hold');
  });

  it('treats questions staged before the check as unchecked, not as a pass', () => {
    expect(stagingEvidenceStatus(null)).toBe('unchecked');
    expect(stagingEvidenceStatus(undefined)).toBe('unchecked');
    expect(stagingEvidenceStatus({ qaFindings: [], factCheck: { verdict: 'pass' } })).toBe(
      'unchecked'
    );
    expect(requiresSourceCheck(null)).toBe(true);
    expect(requiresSourceCheck({ evidence: { decision: 'hold' } })).toBe(true);
    expect(requiresSourceCheck({ evidence: { decision: 'pass' } })).toBe(false);
  });

  it('returns only known hold reasons', () => {
    expect(
      storedHoldReasons({
        evidence: { decision: 'hold', holdReasons: ['time_sensitive', 'made_up', 7] },
      })
    ).toEqual(['time_sensitive']);
    expect(storedHoldReasons(null)).toEqual([]);
  });
});

describe('invalidateEvidenceAfterEdit (STE-308)', () => {
  const now = new Date('2026-11-29T00:00:00Z');
  const analysis = { qaFindings: [], evidence: { decision: 'pass', holdReasons: [], quote: 'Q' } };

  it('turns a pass into a hold after a checked field changes, keeping the evidence', () => {
    const updated = invalidateEvidenceAfterEdit(analysis, ['answer'], now);
    expect(stagingEvidenceStatus(updated)).toBe('hold');
    expect(updated?.evidence).toMatchObject({
      decision: 'hold',
      holdReasons: ['edited_after_check'],
      quote: 'Q',
      editedAfterCheckAt: now.toISOString(),
    });
    expect(updated?.qaFindings).toEqual([]);
  });

  it('does not repeat the reason on a second edit', () => {
    const once = invalidateEvidenceAfterEdit(analysis, ['question'], now);
    const twice = invalidateEvidenceAfterEdit(once, ['question'], now);
    expect((twice?.evidence as { holdReasons: string[] }).holdReasons).toEqual([
      'edited_after_check',
    ]);
  });

  it('changes nothing for unrelated fields or questions without evidence', () => {
    expect(invalidateEvidenceAfterEdit(analysis, ['difficulty', 'tags'], now)).toBeNull();
    expect(invalidateEvidenceAfterEdit(null, ['answer'], now)).toBeNull();
    expect(invalidateEvidenceAfterEdit({ qaFindings: [] }, ['answer'], now)).toBeNull();
  });
});
