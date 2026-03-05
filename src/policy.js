const LEVEL_RANK = {
    trace: 10,
    debug: 20,
    info: 30,
    warn: 40,
    error: 50,
    fatal: 60
};

function normalizeLevel(level) {
    if (typeof level !== 'string') {
        return 'info';
    }
    const value = level.toLowerCase();
    if (value === 'warning') {
        return 'warn';
    }
    return LEVEL_RANK[value] ? value : 'info';
}

function normalizeRule(rule, fallback) {
    return {
        enabled: typeof rule?.enabled === 'boolean' ? rule.enabled : fallback.enabled,
        level: normalizeLevel(rule?.level || fallback.level)
    };
}

class LoggerPolicy {
    constructor(config = {}) {
        const policyConfig = config?.policy || {};
        const defaultRule = policyConfig?.default || config?.default || {};
        this.defaultRule = normalizeRule(defaultRule, {
            enabled: true,
            level: 'info'
        });

        const rulesSource = policyConfig?.rules || config?.rules || {};
        this.rules = Object
            .entries(rulesSource)
            .map(([scope, rule]) => ({
                scope,
                ...normalizeRule(rule, this.defaultRule)
            }))
            .sort((a, b) => b.scope.length - a.scope.length);

        this.resolvedCache = new Map();
    }

    resolve(scope = 'default') {
        const name = typeof scope === 'string' && scope.length > 0
            ? scope
            : 'default';
        if (this.resolvedCache.has(name)) {
            return this.resolvedCache.get(name);
        }
        const matched = this.rules.find((rule) => name === rule.scope || name.startsWith(`${rule.scope}.`));
        const resolved = matched
            ? { enabled: matched.enabled, level: matched.level }
            : { ...this.defaultRule };
        this.resolvedCache.set(name, resolved);
        return resolved;
    }

    shouldLog(scope, level) {
        const resolved = this.resolve(scope);
        if (!resolved.enabled) {
            return false;
        }
        return LEVEL_RANK[normalizeLevel(level)] >= LEVEL_RANK[resolved.level];
    }
}

export {
    LoggerPolicy,
    normalizeLevel
};
