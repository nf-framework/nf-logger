function isString(value) {
    return typeof value === 'string' && value.length > 0;
}

function normalizeRulePath(path) {
    return path
        .split('.')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
}

function parseRedactConfig(redactConfig) {
    if (Array.isArray(redactConfig)) {
        return {
            paths: redactConfig.filter(isString),
            censor: '[REDACTED]',
            remove: false
        };
    }

    if (redactConfig && typeof redactConfig === 'object') {
        return {
            paths: Array.isArray(redactConfig.paths) ? redactConfig.paths.filter(isString) : [],
            censor: typeof redactConfig.censor === 'string' ? redactConfig.censor : '[REDACTED]',
            remove: redactConfig.remove === true
        };
    }

    return {
        paths: [],
        censor: '[REDACTED]',
        remove: false
    };
}

function matchSegments(ruleSegments, pathSegments) {
    let ruleIndex = 0;
    let pathIndex = 0;

    while (ruleIndex < ruleSegments.length && pathIndex < pathSegments.length) {
        const rule = ruleSegments[ruleIndex];

        if (rule === '**') {
            if (ruleIndex === ruleSegments.length - 1) {
                return true;
            }
            const nextRule = ruleSegments[ruleIndex + 1];
            for (let i = pathIndex; i < pathSegments.length; i += 1) {
                if (nextRule === '*' || nextRule === '**' || nextRule === pathSegments[i]) {
                    if (matchSegments(ruleSegments.slice(ruleIndex + 1), pathSegments.slice(i))) {
                        return true;
                    }
                }
            }
            return false;
        }

        if (rule !== '*' && rule !== pathSegments[pathIndex]) {
            return false;
        }

        ruleIndex += 1;
        pathIndex += 1;
    }

    if (ruleIndex === ruleSegments.length && pathIndex === pathSegments.length) {
        return true;
    }

    return ruleIndex === ruleSegments.length - 1 && ruleSegments[ruleIndex] === '**';
}

class Redactor {
    constructor(redactConfig) {
        const parsed = parseRedactConfig(redactConfig);
        this.censor = parsed.censor;
        this.remove = parsed.remove;

        this.keyRules = new Set();
        this.pathRules = [];

        for (const path of parsed.paths) {
            if (!path.includes('.') && !path.includes('*')) {
                this.keyRules.add(path);
                continue;
            }

            const segments = normalizeRulePath(path);
            if (segments.length > 0) {
                const lastSegment = segments[segments.length - 1];
                const onlyWildcardsBeforeLast = segments
                    .slice(0, -1)
                    .every((segment) => segment === '*' || segment === '**');
                if (onlyWildcardsBeforeLast && lastSegment !== '*' && lastSegment !== '**') {
                    this.keyRules.add(lastSegment);
                }
                this.pathRules.push(segments);
            }
        }
    }

    shouldRedact(pathSegments, key) {
        if (this.keyRules.has(key)) {
            return true;
        }

        if (this.pathRules.length === 0) {
            return false;
        }

        return this.pathRules.some((ruleSegments) => matchSegments(ruleSegments, pathSegments));
    }
}

export {
    Redactor,
    parseRedactConfig
};
