import { AIProviderError } from '../../utils/application-error';
import { GeminiAnalysisInterpreter } from '../../modules/ai/analysis-interpreter';
import type { GeminiJsonGenerator, SectionInputs } from '../../modules/ai/ai.types';

const input: SectionInputs['performance'] = {
  activityMetrics: {
    submissionCount: 20,
    acceptedSubmissionCount: 10,
    failedSubmissionCount: 8,
    unjudgedSubmissionCount: 2,
    nonAcceptedSubmissionCount: 10,
    uniqueProblemsAttempted: 8,
    uniqueProblemsSolved: 5,
    activeDays: 4,
    observedDays: 7,
    submissionAcceptanceRate: 0.5,
    uniqueProblemSolveRate: 0.625,
  },
  performanceMetrics: {
    averageAcceptedAttemptsPerSolvedProblem: 2,
    medianAcceptedAttemptsPerSolvedProblem: 2,
    averageSolveDurationSeconds: 100,
    contestCount: 3,
  },
};

describe('GeminiAnalysisInterpreter', () => {
  it('validates section output and retries invalid references once', async () => {
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn()
        .mockResolvedValueOnce({
          text: JSON.stringify({
            summary: 'The available results show steady progress.',
            observations: [{ metricPath: 'invented.metric', observation: 'This should be rejected.' }],
          }),
          model: 'gemini-test',
        })
        .mockResolvedValueOnce({
          text: JSON.stringify({
            summary: 'The available results show steady progress.',
            observations: [{ metricPath: 'performanceMetrics.contestCount', observation: 'Three contests are recorded.' }],
          }),
          model: 'gemini-test-v2',
        }),
    };
    const sleep = jest.fn().mockResolvedValue(undefined);
    const interpreter = new GeminiAnalysisInterpreter(generator, { sleep, random: () => 0.5 });

    await expect(interpreter.generateSection('performance', input, new AbortController().signal))
      .resolves.toEqual({
        content: {
          summary: 'The available results show steady progress.',
          observations: [{
            metricPath: 'performanceMetrics.contestCount',
            observation: 'Three contests are recorded.',
          }],
        },
        provider: 'google-genai',
        model: 'gemini-test-v2',
        promptVersion: '1.1.0',
      });
    expect(generator.generateJson).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(125, expect.any(AbortSignal));
  });

  it('stops after the bounded retry count for malformed JSON', async () => {
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockResolvedValue({ text: '{', model: 'gemini-test' }),
    };
    const interpreter = new GeminiAnalysisInterpreter(generator, {
      sleep: jest.fn().mockResolvedValue(undefined),
    });

    await expect(interpreter.generateSection('performance', input, new AbortController().signal))
      .rejects.toMatchObject<Partial<AIProviderError>>({ code: 'AI_INVALID_OUTPUT' });
    expect(generator.generateJson).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-retryable provider errors', async () => {
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockRejectedValue(new AIProviderError('AI_RATE_LIMITED', 429, false)),
    };
    const interpreter = new GeminiAnalysisInterpreter(generator);

    await expect(interpreter.generateSection('performance', input, new AbortController().signal))
      .rejects.toMatchObject({ code: 'AI_RATE_LIMITED' });
    expect(generator.generateJson).toHaveBeenCalledTimes(1);
  });

  it('reports AI_PROVIDER_TIMEOUT when the generator aborts on timeout after retries', async () => {
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockImplementation(
        (_prompt: string, _schema: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ),
    };
    const sleep = jest.fn().mockResolvedValue(undefined);
    const interpreter = new GeminiAnalysisInterpreter(generator, {
      timeoutMs: 5,
      sleep,
      random: () => 0,
    });

    await expect(interpreter.generateSection('performance', input, new AbortController().signal))
      .rejects.toMatchObject<Partial<AIProviderError>>({
        code: 'AI_PROVIDER_TIMEOUT',
        status: 502,
        retryable: true,
      });
    expect(generator.generateJson).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('throws the request abort reason without retrying when the request signal cancels', async () => {
    const reason = new Error('client disconnected');
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockImplementation(
        (_prompt: string, _schema: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ),
    };
    const sleep = jest.fn().mockResolvedValue(undefined);
    const interpreter = new GeminiAnalysisInterpreter(generator, { sleep });
    const controller = new AbortController();

    const result = interpreter.generateSection('performance', input, controller.signal);
    controller.abort(reason);

    await expect(result).rejects.toBe(reason);
    expect(generator.generateJson).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it('does not refund quota when the client aborts after provider dispatch', async () => {
    const refund = jest.fn().mockResolvedValue(undefined);
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockImplementation(
        (_prompt: string, _schema: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ),
      refund,
    };
    const interpreter = new GeminiAnalysisInterpreter(generator, {
      sleep: jest.fn().mockResolvedValue(undefined),
    });
    const controller = new AbortController();
    const reason = new Error('client disconnected');

    const pending = interpreter.generateSection('performance', input, controller.signal);
    await Promise.resolve();
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(generator.generateJson).toHaveBeenCalledTimes(1);
    expect(refund).not.toHaveBeenCalled();
  });

  it('still refunds quota on provider timeout after dispatch', async () => {
    const refund = jest.fn().mockResolvedValue(undefined);
    const generator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockImplementation(
        (_prompt: string, _schema: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      ),
      refund,
    };
    const interpreter = new GeminiAnalysisInterpreter(generator, {
      timeoutMs: 5,
      sleep: jest.fn().mockResolvedValue(undefined),
      random: () => 0,
    });

    await expect(interpreter.generateSection('performance', input, new AbortController().signal))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT' });
    expect(refund).toHaveBeenCalledTimes(2);
  });

  it('refunds the generator quota on provider errors and invalid output', async () => {
    const failingRefund = jest.fn().mockResolvedValue(undefined);
    const failingGenerator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockRejectedValue(new AIProviderError('AI_RATE_LIMITED', 429, false)),
      refund: failingRefund,
    };
    const failingInterpreter = new GeminiAnalysisInterpreter(failingGenerator);
    await expect(failingInterpreter.generateSection(
      'performance',
      input,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'AI_RATE_LIMITED' });
    expect(failingRefund).toHaveBeenCalledTimes(1);

    const invalidRefund = jest.fn().mockResolvedValue(undefined);
    const invalidGenerator: GeminiJsonGenerator = {
      generateJson: jest.fn().mockResolvedValue({ text: '{', model: 'gemini-test' }),
      refund: invalidRefund,
    };
    const invalidInterpreter = new GeminiAnalysisInterpreter(invalidGenerator, {
      sleep: jest.fn().mockResolvedValue(undefined),
    });
    await expect(invalidInterpreter.generateSection(
      'performance',
      input,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'AI_INVALID_OUTPUT' });
    expect(invalidGenerator.generateJson).toHaveBeenCalledTimes(2);
    expect(invalidRefund).toHaveBeenCalledTimes(2);
  });

});
