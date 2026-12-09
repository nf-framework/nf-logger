function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDate(value) {
    return value instanceof Date;
}

function isBuffer(value) {
    return typeof Buffer !== 'undefined' && Buffer.isBuffer(value);
}

function serializeArray(values, state, pathSegments, depth) {
    if (state.seen.has(values)) {
        return '[Circular]';
    }

    if (depth >= state.maxDepth) {
        return '[Truncated]';
    }

    state.seen.add(values);
    const result = values.map((item, index) => {
        const nextPath = [...pathSegments, String(index)];
        if (state.redactor.shouldRedact(nextPath, String(index))) {
            return state.redactor.remove ? null : state.redactor.censor;
        }
        return serializeValue(item, state, nextPath, depth + 1);
    });
    state.seen.delete(values);
    return result;
}

function serializeObject(objectValue, state, pathSegments, depth) {
    if (state.seen.has(objectValue)) {
        return '[Circular]';
    }

    if (depth >= state.maxDepth) {
        return '[Truncated]';
    }

    state.seen.add(objectValue);
    const result = {};
    const isError = objectValue instanceof Error;
    const ownKeys = Object.keys(objectValue);
    const keys = isError
        ? new Set(['name', 'message', 'stack', 'code', 'cause', ...ownKeys])
        : ownKeys;

    for (const key of keys) {
        const errorStack = isError && key === 'stack';
        if (isError && (!(key in objectValue) || (errorStack && !state.includeStack))) {
            continue;
        }
        const nextPath = [...pathSegments, key];
        if (state.redactor.shouldRedact(nextPath, key)) {
            if (!state.redactor.remove) {
                result[key] = state.redactor.censor;
            }
            continue;
        }

        const value = objectValue[key];
        if (errorStack && typeof value !== 'string') {
            continue;
        }
        const serializedValue = serializeValue(value, state, nextPath, depth + 1);
        if (serializedValue !== undefined) {
            result[key] = serializedValue;
        }
    }

    state.seen.delete(objectValue);
    return result;
}

function serializeValue(value, state, pathSegments, depth) {
    if (value === null || value === undefined) {
        return value;
    }

    if (typeof value === 'bigint') {
        return value.toString();
    }

    if (typeof value === 'symbol') {
        return value.toString();
    }

    if (typeof value === 'function') {
        return `[Function ${value.name || 'anonymous'}]`;
    }

    if (isDate(value)) {
        return value.toISOString();
    }

    if (isBuffer(value)) {
        return {
            type: 'Buffer',
            length: value.length
        };
    }

    if (Array.isArray(value)) {
        return serializeArray(value, state, pathSegments, depth);
    }

    if (isObject(value)) {
        return serializeObject(value, state, pathSegments, depth);
    }

    return value;
}

function toLogSafeObject(value, { redactor, maxDepth = 8, includeStack = true }) {
    const state = {
        redactor,
        maxDepth,
        includeStack,
        seen: new WeakSet()
    };
    return serializeValue(value, state, [], 0);
}

export {
    toLogSafeObject
};
