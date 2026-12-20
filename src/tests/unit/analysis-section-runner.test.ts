import { AIProviderError } from '../../utils/application-error';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { AnalysisSectionName } from '../../modules/ai/section-schemas';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import type { DeterministicAnalysis } from '../../modules/analysis/engine/analysis.types';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';

const deterministic: DeterministicAnalysis = new DeterministicAnalysisEngine().analyze({
  profile: {
    handle: 'tourist',
    rank: null,
    maxRank: null,
    rating: null,
    maxRating: null,
    contribution: null,
    friendOfCount: null,
    registrationTimeSeconds: null,
  },
  submissions: [],
  ratingChanges: [],
});

const sections: AnalysisSections = {
  performance: { summary: 'Performance ready.', observations: [] },
  topics: { summary: 'Topics ready.', insights: [] },
  difficulty: { summary: 'Difficulty ready.', insights: [] },
  consistency: { summary: 'Consistency ready.', observations: [] },
  recommendations: { items: [] },
};

function interpreter(
  model: string,
  failAt: AnalysisSectionName | undefined,
  calls: AnalysisSectionName[],
  label = false,
): AnalysisInterpreter {
  return {
    async generateSection(section) {
      calls.push(section);
      if (section === failAt) throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
      const base = sections[section];
      const content = label && 'summary' in base
        ? { ...base, summary: `${model}:${section}` }
        : base;
      return {
        content,
        provider: 'google-genai',
        model,
        promptVersion: '1.1.0',
      };
    },
  };
}

describe('AnalysisSectionRunner provider fallback', () => {
  it('re-runs and re-emits all sections on fallback so report provenance and client content match', async () => {
    const primaryCalls: AnalysisSectionName[] = [];
    const fallbackCalls: AnalysisSectionName[] = [];
    const runner = new AnalysisSectionRunner(interpreter('primary-model', undefined, primaryCalls));
    const events = { progress: jest.fn(), section: jest.fn() };

    const result = await runner.run(
      deterministic,
      new AbortController().signal,
      events,
      jest.fn(),
      {
        primary: interpreter('primary-model', 'difficulty', primaryCalls, true),
        fallback: interpreter('fallback-model', undefined, fallbackCalls, true),
      },
    );

    expect(primaryCalls).toEqual(['performance', 'topics', 'difficulty']);
    expect(fallbackCalls).toEqual(['performance', 'topics', 'difficulty', 'consistency', 'recommendations']);
    expect(events.section.mock.calls.map(([section]) => section)).toEqual([
      'performance', 'topics', 'performance', 'topics', 'difficulty', 'consistency', 'recommendations',
    ]);
    const sectionCalls = events.section.mock.calls as Array<[AnalysisSectionName, { summary?: string }]>;
    expect(sectionCalls.filter(([section]) => section === 'performance').at(-1)?.[1])
      .toMatchObject({ summary: 'fallback-model:performance' });
    expect(result.model).toBe('fallback-model');
    expect(result.interpretations.performance.summary).toBe('fallback-model:performance');
    expect(result.interpretations.topics.summary).toBe('fallback-model:topics');
    expect(result.interpretations.difficulty.summary).toBe('fallback-model:difficulty');
    expect(result.interpretations.consistency.summary).toBe('fallback-model:consistency');
  });

  it('resumes from checkpointed sections and persists each new section', async () => {
    const calls: AnalysisSectionName[] = [];
    const runner = new AnalysisSectionRunner(interpreter('model', undefined, calls));
    const onCheckpoint = jest.fn();
    const result = await runner.run(
      deterministic,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
      undefined,
      {
        initial: {
          outputs: { performance: sections.performance },
          model: 'model',
          provider: 'google-genai',
        },
        onCheckpoint,
      },
    );

    expect(calls).toEqual(['topics', 'difficulty', 'consistency', 'recommendations']);
    expect(onCheckpoint).toHaveBeenCalledTimes(4);
    expect(result.interpretations.performance).toEqual(sections.performance);
  });

  it('emits checkpointed sections and their progress upfront so SSE clients receive them', async () => {
    const calls: AnalysisSectionName[] = [];
    const progress: number[] = [];
    const sectionEvents: Array<[AnalysisSectionName, unknown]> = [];
    const runner = new AnalysisSectionRunner(interpreter('model', undefined, calls));

    await runner.run(
      deterministic,
      new AbortController().signal,
      {
        progress: jest.fn((event: { progress: number }) => { progress.push(event.progress); }),
        section: jest.fn((section, output) => { sectionEvents.push([section, output]); }),
      },
      jest.fn(),
      undefined,
      {
        initial: {
          outputs: { performance: sections.performance },
          model: 'model',
          provider: 'google-genai',
        },
      },
    );

    expect(calls).toEqual(['topics', 'difficulty', 'consistency', 'recommendations']);
    expect(progress).toEqual([30, 35, 40, 45, 50, 55, 60, 65, 70, 75]);
    expect(sectionEvents.map(([section]) => section)).toEqual([
      'performance', 'topics', 'difficulty', 'consistency', 'recommendations',
    ]);
    expect(sectionEvents[0]).toEqual(['performance', sections.performance]);
  });

  it('re-emits checkpointed sections on provider fallback after resetting primary state', async () => {
    const primaryCalls: AnalysisSectionName[] = [];
    const fallbackCalls: AnalysisSectionName[] = [];
    const sectionEvents: AnalysisSectionName[] = [];
    const runner = new AnalysisSectionRunner(interpreter('primary-model', undefined, primaryCalls));

    await runner.run(
      deterministic,
      new AbortController().signal,
      {
        progress: jest.fn(),
        section: jest.fn((section) => { sectionEvents.push(section); }),
      },
      jest.fn(),
      {
        primary: interpreter('primary-model', 'topics', primaryCalls),
        fallback: interpreter('fallback-model', undefined, fallbackCalls),
      },
      {
        initial: {
          outputs: { performance: sections.performance },
          model: 'primary-model',
          provider: 'google-genai',
        },
      },
    );

    expect(primaryCalls).toEqual(['topics']);
    expect(fallbackCalls).toEqual(['performance', 'topics', 'difficulty', 'consistency', 'recommendations']);
    expect(sectionEvents).toEqual([
      'performance', 'performance', 'topics', 'difficulty', 'consistency', 'recommendations',
    ]);
  });

  it('clears and rewrites the persisted checkpoint on provider fallback', async () => {
    const primaryCalls: AnalysisSectionName[] = [];
    const fallbackCalls: AnalysisSectionName[] = [];
    const onCheckpoint = jest.fn();
    const runner = new AnalysisSectionRunner(interpreter('primary-model', undefined, primaryCalls));

    const result = await runner.run(
      deterministic,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
      {
        primary: interpreter('primary-model', 'topics', primaryCalls),
        fallback: interpreter('fallback-model', undefined, fallbackCalls, true),
      },
      {
        initial: {
          outputs: { performance: sections.performance },
          model: 'primary-model',
          provider: 'google-genai',
        },
        onCheckpoint,
      },
    );

    expect(onCheckpoint.mock.calls[0]?.[0]).toEqual({ outputs: {} });
    const lastCheckpoint = onCheckpoint.mock.calls.at(-1)?.[0] as {
      outputs: Record<string, unknown>;
      model: string;
      provider: string;
    };
    expect(lastCheckpoint.model).toBe('fallback-model');
    expect(lastCheckpoint.provider).toBe('google-genai');
    expect(Object.keys(lastCheckpoint.outputs).sort()).toEqual([
      'consistency', 'difficulty', 'performance', 'recommendations', 'topics',
    ]);
    expect(lastCheckpoint.outputs.performance).toMatchObject({ summary: 'fallback-model:performance' });
    expect(result.model).toBe('fallback-model');
  });

  it('resets the persisted checkpoint and stores deterministic outputs on quota fallback', async () => {
    const onCheckpoint = jest.fn();
    const quotaInterpreter: AnalysisInterpreter = {
      async generateSection(section, input, signal) {
        if (section === 'performance') {
          return interpreter('model', 'topics', []).generateSection(section, input, signal);
        }
        throw new AIProviderError('AI_USER_BUDGET_EXCEEDED', 429, false);
      },
    };

    const result = await new AnalysisSectionRunner(quotaInterpreter).run(
      deterministic,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
      undefined,
      {
        initial: {
          outputs: { performance: sections.performance },
          model: 'model',
          provider: 'google-genai',
        },
        onCheckpoint,
      },
    );

    const lastCheckpoint = onCheckpoint.mock.calls.at(-1)?.[0] as {
      outputs: Record<string, unknown>;
      model: string;
      provider: string;
    };
    expect(lastCheckpoint.provider).toBe('deterministic');
    expect(lastCheckpoint.model).toBe('deterministic-fallback');
    expect(Object.keys(lastCheckpoint.outputs).sort()).toEqual([
      'consistency', 'difficulty', 'performance', 'recommendations', 'topics',
    ]);
    expect(lastCheckpoint.outputs.recommendations).toEqual(result.interpretations.recommendations);
  });

  it('falls back to deterministic sections when AI quota is exhausted', async () => {
    const runner = new AnalysisSectionRunner(interpreter('model', 'topics', ['topics']));
    const quotaInterpreter: AnalysisInterpreter = {
      async generateSection(section, input, signal) {
        if (section === 'performance') {
          return interpreter('model', 'topics', []).generateSection(section, input, signal);
        }
        throw new AIProviderError('AI_USER_BUDGET_EXCEEDED', 429, false);
      },
    };
    const result = await new AnalysisSectionRunner(quotaInterpreter).run(
      deterministic,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
    );

    expect(result.provider).toBe('deterministic');
    expect(result.model).toBe('deterministic-fallback');
    expect(result.interpretations.performance.summary).toContain('deterministic');
    expect(result.interpretations.topics.insights).toEqual([]);
    expect(runner).toBeDefined();
  });

  it('falls back to deterministic sections when the fallback provider quota is exhausted', async () => {
    const quotaInterpreter: AnalysisInterpreter = {
      async generateSection() {
        throw new AIProviderError('AI_BUDGET_EXCEEDED', 429, false);
      },
    };
    const result = await new AnalysisSectionRunner(quotaInterpreter).run(
      deterministic,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
      {
        primary: interpreter('primary', 'performance', []),
        fallback: quotaInterpreter,
      },
    );

    expect(result.provider).toBe('deterministic');
    expect(result.interpretations.recommendations).toEqual({ items: [] });
  });

  it('resets progress and re-emits fallback sections after a provider failure', async () => {
    const primaryCalls: AnalysisSectionName[] = [];
    const fallbackCalls: AnalysisSectionName[] = [];
    const progress: number[] = [];
    const runner = new AnalysisSectionRunner(interpreter('primary-model', undefined, primaryCalls));
    const events = {
      progress: jest.fn((event: { progress: number; stage?: string; section?: string }) => {
        progress.push(event.progress);
      }),
      section: jest.fn(),
    };

    await runner.run(
      deterministic,
      new AbortController().signal,
      events,
      jest.fn(),
      {
        primary: interpreter('primary-model', 'topics', primaryCalls),
        fallback: interpreter('fallback-model', undefined, fallbackCalls),
      },
    );

    expect(progress).toEqual([30, 35, 40, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75]);
    expect(events.progress.mock.calls.map(([event]) => `${event.stage}:${event.section ?? ''}`)).toEqual([
      'ai_section_started:performance',
      'ai_section_completed:performance',
      'ai_section_started:topics',
      'ai_section_started:performance',
      'ai_section_completed:performance',
      'ai_section_started:topics',
      'ai_section_completed:topics',
      'ai_section_started:difficulty',
      'ai_section_completed:difficulty',
      'ai_section_started:consistency',
      'ai_section_completed:consistency',
      'ai_section_started:recommendations',
      'ai_section_completed:recommendations',
    ]);
    expect(events.section).toHaveBeenCalledTimes(6);
  });

  it('emits deterministic replacement sections and fresh progress on quota fallback', async () => {
    const quotaInterpreter: AnalysisInterpreter = {
      async generateSection(section, input, signal) {
        if (section === 'performance') {
          return interpreter('model', 'topics', []).generateSection(section, input, signal);
        }
        throw new AIProviderError('AI_USER_BUDGET_EXCEEDED', 429, false);
      },
    };
    const progress: number[] = [];
    const sectionEvents: Array<[AnalysisSectionName, unknown]> = [];
    const result = await new AnalysisSectionRunner(quotaInterpreter).run(
      deterministic,
      new AbortController().signal,
      {
        progress: jest.fn((event: { progress: number }) => { progress.push(event.progress); }),
        section: jest.fn((section, output) => { sectionEvents.push([section, output]); }),
      },
      jest.fn(),
    );

    expect(result.provider).toBe('deterministic');
    expect(progress).toEqual([
      30, 35, 40, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75,
    ]);
    expect(sectionEvents.map(([section]) => section)).toEqual([
      'performance', 'performance', 'topics', 'difficulty', 'consistency', 'recommendations',
    ]);
    expect(sectionEvents.at(-1)?.[1]).toEqual(result.interpretations.recommendations);
  });
});
