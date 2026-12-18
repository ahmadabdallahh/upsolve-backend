import { HttpError } from './application-error';

interface CursorSchema<T> {
    safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export function encodeJsonCursor<T>(value: T): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeJsonCursor<T>(
    cursor: string,
    schema: CursorSchema<T>,
    message: string,
    canonicalize: (value: T) => T = (value) => value,
): T {
    try {
        const json = Buffer.from(cursor, 'base64url').toString('utf8');
        const parsed = schema.safeParse(JSON.parse(json));
        if (!parsed.success) throw new Error('Invalid cursor.');
        const value = canonicalize(parsed.data);
        if (encodeJsonCursor(value) !== cursor) throw new Error('Invalid cursor.');
        return value;
    } catch {
        throw new HttpError(422, 'VALIDATION_ERROR', message);
    }
}
