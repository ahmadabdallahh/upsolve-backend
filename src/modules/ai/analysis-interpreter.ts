import { AIProviderError } from '../../utils/application-error';
import type {
  AnalysisInterpreter,
  GeneratedSection,
  SectionInputs,
  SectionOutput,
} from './ai.types';
import type { AnalysisSectionName } from './section-schemas';
import { outputSchemas } from './section-schemas';
import { googleOutputSchemas } from './google-output-schemas';
import type { GeminiJsonGenerator } from './ai.types';
import { buildSectionPrompt } from './section-prompts';
import { areSectionReferencesValid } from './section-reference.validator';

const MAX_ATTEMPTS = 2;
const PROMPT_VERSION = '1.1.0' as const;

export interface AnalysisInterpreterConfig {
  timeoutMs?: number;
  random?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

export class GeminiAnalysisInterpreter implements AnalysisInterpreter {
  private readonly timeoutMs: number;
  private readonly random: () => number;
  private readonly sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>;

  constructor(
    private readonly generator: GeminiJsonGenerator,
    config: AnalysisInterpreterConfig = {},
  ) {
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.random = config.random ?? Math.random;
    this.sleep = config.sleep ?? abortableSleep;
  }

  async generateSection<K extends AnalysisSectionName>(
    section: K,
    input: SectionInputs[K],
    signal: AbortSignal,
  ): Promise<GeneratedSection<K>> {
    for (let attempt = 0; ; attempt += 1) {
      if (signal.aborted) throw signal.reason;
      const timeout = AbortSignal.timeout(this.timeoutMs);
      const combined = AbortSignal.any([signal, timeout]);
      let refunded = false;
      let refundCall: (() => Promise<void>) | undefined;
      const refundOnce = async (): Promise<void> => {
        if (refunded) return;
        refunded = true;
        const refund = refundCall ?? this.generator.refund?.bind(this.generator);
        try {
          await refund?.();
        } catch {
          // Best effort: quota refund failures must not mask the provider error.
        }
      };
      try {
        const response = await this.generator.generateJson(
          buildSectionPrompt(section, input),
          googleOutputSchemas[section],
          combined,
        );
        refundCall = response.refund ?? this.generator.refund?.bind(this.generator);
        try {
          if (timeout.aborted && !signal.aborted) {
            throw new AIProviderError('AI_PROVIDER_TIMEOUT', 502, true);
          }
          const content = parseOutput(section, response.text);
          assertReferences(section, content, input);
          return {
            content,
            provider: this.generator.provider ?? 'google-genai',
            model: response.model,
            promptVersion: PROMPT_VERSION,
          };
        } catch (error) {
          await refundOnce();
          throw error;
        }
      } catch (error) {
        // Why: abort-farming: a client abort after dispatch must not refund consumed provider quota.
        if (!signal.aborted) await refundOnce();
        if (signal.aborted) throw signal.reason ?? error;
        const failure = timeout.aborted
          ? new AIProviderError('AI_PROVIDER_TIMEOUT', 502, true)
          : error;
        const retryable = !(failure instanceof AIProviderError) || failure.retryable;
        if (!retryable || attempt + 1 >= MAX_ATTEMPTS) {
          throw failure instanceof AIProviderError
            ? failure
            : new AIProviderError('AI_PROVIDER_UNAVAILABLE');
        }
        await this.sleep(Math.floor(this.random() * Math.min(2_000, 250 * 2 ** attempt)), signal);
      }
    }
  }
}

function parseOutput<K extends AnalysisSectionName>(
  section: K,
  text: string | undefined,
): SectionOutput<K>;
function parseOutput(
  section: AnalysisSectionName,
  text: string | undefined,
): SectionOutput<AnalysisSectionName> {
  if (!text?.trim()) throw new AIProviderError('AI_INVALID_OUTPUT', 502, true);
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new AIProviderError('AI_INVALID_OUTPUT', 502, true);
  }
  const parsed = outputSchemas[section].safeParse(decoded);
  if (!parsed.success) throw new AIProviderError('AI_INVALID_OUTPUT', 502, true);
  return parsed.data;
}

function assertReferences<K extends AnalysisSectionName>(
  section: K,
  output: unknown,
  input: SectionInputs[K],
): void {
  const result = areSectionReferencesValid(section, output, input);
  if (!result) throw new AIProviderError('AI_INVALID_OUTPUT', 502, true);
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
