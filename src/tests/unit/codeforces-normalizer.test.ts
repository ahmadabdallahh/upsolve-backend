import { normalizeSubmission } from '../../modules/codeforces/normalizer';

describe('normalizeSubmission', () => {
  it('uses the composite problem identity and deduplicated lowercase tags', () => {
    const submission = normalizeSubmission({
      id: 12,
      contestId: 1900,
      creationTimeSeconds: 1_700_000_000,
      problem: {
        index: 'A',
        rating: 800,
        tags: ['DP', 'dp', 'Implementation'],
      },
      verdict: 'OK',
      programmingLanguage: ' GNU C++20 ',
    });

    expect(submission).toMatchObject({
      id: 12,
      problemIdentity: '1900:A',
      tags: ['dp', 'implementation'],
      verdict: 'accepted',
      language: 'GNU C++20',
      participantType: null,
    });
  });

  it('preserves author participantType and treats missing or null values as null', () => {
    const base = {
      id: 16,
      creationTimeSeconds: 1_700_000_004,
      problem: { index: 'A', tags: [] },
    };

    expect(normalizeSubmission({
      ...base,
      author: { participantType: 'PRACTICE', ghost: true },
    }).participantType).toBe('PRACTICE');
    expect(normalizeSubmission({ ...base, author: { participantType: null } }).participantType).toBeNull();
    expect(normalizeSubmission({ ...base, author: null }).participantType).toBeNull();
    expect(normalizeSubmission(base).participantType).toBeNull();
  });

  it('distinguishes known failed verdicts from unjudged submissions', () => {
    const base = {
      id: 13,
      creationTimeSeconds: 1_700_000_001,
      problem: { index: 'B', tags: [] },
    };

    expect(normalizeSubmission({ ...base, verdict: 'WRONG_ANSWER' }).verdict).toBe('failed');
    expect(normalizeSubmission({ ...base, verdict: null }).verdict).toBe('unjudged');
  });

  it('leaves unavailable rating and problem identity nullable', () => {
    const submission = normalizeSubmission({
      id: 14,
      creationTimeSeconds: 1_700_000_002,
      problem: { tags: [] },
    });

    expect(submission).toMatchObject({
      problemIdentity: null,
      rating: null,
      language: null,
      verdict: 'unjudged',
    });
  });

  it('rejects unknown upstream verdicts instead of counting them as failures', () => {
    expect(() => normalizeSubmission({
      id: 15,
      creationTimeSeconds: 1_700_000_003,
      problem: { index: 'C', tags: [] },
      verdict: 'UNKNOWN_VERDICT',
    })).toThrow();
  });
});
