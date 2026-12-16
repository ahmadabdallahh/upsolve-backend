import { GoogleGenAI } from '@google/genai';
import { env } from './env';

export const genai = new GoogleGenAI({
  apiKey: env.GOOGLE_GENAI_API_KEY,
});
