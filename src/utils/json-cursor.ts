import { createHash } from 'node:crypto';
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

export function cursorFilterHash(filters: unknown): string {
    return createHash('sha256')
        .update(stableSerialize(filters ?? null))
        .digest('base64url')
        .slice(0, 16);
}

export function encodeBoundCursor<T extends object>(
    value: T,
    filters: unknown,
): string {
    return encodeJsonCursor({ ...value, f: cursorFilterHash(filters) });
}

export function decodeBoundCursor<T extends object>(
    cursor: string,
    schema: CursorSchema<T & { f: string }>,
    message: string,
    canonicalize: (value: T) => T,
    filters: unknown,
): T {
    try {
        const expected = cursorFilterHash(filters);
        const json = Buffer.from(cursor, 'base64url').toString('utf8');
        const parsed = schema.safeParse(JSON.parse(json));
        if (!parsed.success) throw new Error('Invalid cursor.');
        const { f, ...rest } = parsed.data;
        if (f !== expected) throw new Error('Cursor filter mismatch.');
        const value = canonicalize(rest as T);
        if (encodeJsonCursor({ ...value, f: expected }) !== cursor) throw new Error('Invalid cursor.');
        return value;
    } catch {
        throw new HttpError(422, 'VALIDATION_ERROR', message);
    }
}

function stableSerialize(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entryValue]) => entryValue !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${stableSerialize(entryValue)}`).join(',')}}`;
}
