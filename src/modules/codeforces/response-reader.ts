import { CodeforcesError } from '../../utils/application-error';
import { readBoundedText as readBounded, ResponseTooLargeError } from '../../utils/read-bounded-text';

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  try {
    return await readBounded(response, maxBytes);
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new CodeforcesError('CODEFORCES_RESPONSE_TOO_LARGE');
    }
    throw error;
  }
}
