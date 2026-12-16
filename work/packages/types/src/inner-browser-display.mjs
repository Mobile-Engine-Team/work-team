import { z } from 'zod';

export const DEFAULT_BROWSER_CONNECTION_POLICY = Object.freeze({
    blockUserInput: true,
});

const queryBoolean = z.enum(['true', 'false']).transform(value => value === 'true');
const ConnectionQuerySchema = z.object({
    blockUserInput: queryBoolean.optional(),
});

export function parseBrowserConnectionPolicy(params) {
    const read = key => {
        const values = params.getAll(key);
        if (values.length > 1) throw new TypeError(`Duplicate parameter: ${key}`);
        return values.length === 0 ? undefined : values[0];
    };
    const parsed = ConnectionQuerySchema.parse({
        blockUserInput: read('blockUserInput'),
    });
    return {
        blockUserInput: parsed.blockUserInput ?? DEFAULT_BROWSER_CONNECTION_POLICY.blockUserInput,
    };
}

export function resolveBrowserInteraction(policies, hasConnection, phase) {
    return {
        inputBlocked: phase === 'requesting-manual' ||
            (phase !== 'manual' && policies.some(policy => policy.blockUserInput)),
        takeoverButtonVisible: hasConnection && phase !== 'manual' && phase !== 'requesting-manual',
    };
}
