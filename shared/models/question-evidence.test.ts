import { describe, expect, it } from 'vitest';
import { requiresSourceCheck, stagingEvidenceStatus, storedHoldReasons } from './question-evidence';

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
