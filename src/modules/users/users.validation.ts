import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';

export const updateProfileSchema = z.strictObject({ username: usernameSchema });
