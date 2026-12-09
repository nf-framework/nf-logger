import { ConsoleBackend } from './backends/console-backend.js';
import { LoggerPolicy, normalizeLevel } from './policy.js';

function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isObjectWithKeys(value) {
    return isObject(value) && Object.keys(value).length > 0;
}

function normalizeStringArray(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .map((item) => (item === undefined || item === null ? '' : String(item).trim()))
        .filter((item) => item.length > 0);
}

function applyBeforeWriteResult(current, result) {
    if (result === false || result?.drop === true) {
        return null;
    }

    if (!isObject(result)) {
        return current;
    }

    const next = {
        ...current
    };

    if (Object.prototype.hasOwnProperty.call(result, 'level')) {
        next.level = normalizeLevel(result.level);
    }
    if (Object.prototype.hasOwnProperty.call(result, 'message')) {
        next.message = result.message;
    }
    if (Object.prototype.hasOwnProperty.call(result, 'meta')) {
        next.meta = result.meta;
    }

    return next;
}

function normalizeArgs(metaOrMessage, message) {
    if (typeof metaOrMessage === 'string') {
        return {
            message: metaOrMessage,
            meta: null
        };
    }
    if (metaOrMessage instanceof Error) {
        return {
            message: message || metaOrMessage.message,
            meta: { err: metaOrMessage }
        };
    }
    if (isObjectWithKeys(metaOrMessage)) {
        return {
            message,
            meta: metaOrMessage
        };
    }
    return {
        message,
        meta: null
    };
}

function bindBackendLogger(manager, createLogger) {
    let revision = manager.backendRevision;
    let logger = createLogger();
    return () => {
        if (revision !== manager.backendRevision) {
            const currentRevision = manager.backendRevision;
            logger = createLogger();
            revision = currentRevision;
        }
        return logger;
    };
}

class LoggerAdapter {
    constructor({ name, resolveBackendLogger, manager, beforeWrite = null }) {
        this.name = name;
        this.resolveBackendLogger = resolveBackendLogger;
        this.manager = manager;
        this.beforeWrite = typeof beforeWrite === 'function' ? beforeWrite : null;
    }

    get backendLogger() {
        return this.resolveBackendLogger();
    }

    withBeforeWrite(beforeWrite) {
        if (typeof beforeWrite !== 'function') {
            return this;
        }
        if (!this.beforeWrite) {
            return new LoggerAdapter({
                name: this.name,
                resolveBackendLogger: this.resolveBackendLogger,
                manager: this.manager,
                beforeWrite
            });
        }

        const chained = (ctx) => {
            const first = this.beforeWrite(ctx);
            const prepared = applyBeforeWriteResult(ctx, first);
            if (!prepared) {
                return false;
            }
            return beforeWrite(prepared);
        };

        return new LoggerAdapter({
            name: this.name,
            resolveBackendLogger: this.resolveBackendLogger,
            manager: this.manager,
            beforeWrite: chained
        });
    }

    child(bindings = {}) {
        const resolveBackendLogger = bindBackendLogger(this.manager, () => {
            const parentLogger = this.backendLogger;
            return parentLogger?.child ? parentLogger.child(bindings) : parentLogger;
        });

        return new LoggerAdapter({
            name: this.name,
            resolveBackendLogger,
            manager: this.manager,
            beforeWrite: this.beforeWrite
        });
    }

    scope(subScope, bindings = undefined) {
        const scopeName = typeof subScope === 'string' && subScope.length > 0
            ? `${this.name}.${subScope}`
            : this.name;
        let logger = this.manager.get(scopeName);
        if (this.beforeWrite) {
            logger = logger.withBeforeWrite(this.beforeWrite);
        }
        return bindings ? logger.child(bindings) : logger;
    }

    log(level, message, meta = undefined) {
        const normalizedLevel = normalizeLevel(level);
        this._emit({
            level: normalizedLevel,
            message,
            meta
        });
    }

    trace(metaOrMessage, message) {
        this._writeByLevel('trace', metaOrMessage, message);
    }

    debug(metaOrMessage, message) {
        this._writeByLevel('debug', metaOrMessage, message);
    }

    info(metaOrMessage, message) {
        this._writeByLevel('info', metaOrMessage, message);
    }

    warn(metaOrMessage, message) {
        this._writeByLevel('warn', metaOrMessage, message);
    }

    error(metaOrMessage, message) {
        this._writeByLevel('error', metaOrMessage, message);
    }

    fatal(metaOrMessage, message) {
        this._writeByLevel('fatal', metaOrMessage, message);
    }

    _writeByLevel(level, metaOrMessage, message) {
        const normalized = normalizeArgs(metaOrMessage, message);
        this._emit({
            level,
            message: normalized.message,
            meta: normalized.meta
        });
    }

    _emit({ level, message, meta }) {
        if (!this.manager.shouldLog(this.name, level)) {
            return;
        }

        const payload = this.manager.applyInterceptors({
            loggerName: this.name,
            level,
            message,
            meta
        });
        if (!payload) {
            return;
        }

        if (!this.manager.shouldLog(this.name, payload.level)) {
            return;
        }

        const localPayload = this._applyLocalBeforeWrite(payload);
        if (!localPayload) {
            return;
        }

        if (!this.manager.shouldLog(this.name, localPayload.level)) {
            return;
        }

        this.backendLogger.write(localPayload.level, localPayload.message, localPayload.meta);
    }

    _applyLocalBeforeWrite(payload) {
        if (!this.beforeWrite) {
            return payload;
        }

        try {
            const result = this.beforeWrite(payload);
            return applyBeforeWriteResult(payload, result);
        } catch (error) {
            this.manager._logInterceptorError({
                name: `${this.name}.beforeWrite`
            }, error);
            return payload;
        }
    }
}

class Loggers {
    constructor({ config = {}, backend = null } = {}) {
        this.config = config || {};
        this.policy = new LoggerPolicy(this.config);
        this.backend = backend || new ConsoleBackend({ config: this.config });
        this.backendRevision = 0;
        this.instances = new Map();
        this.interceptors = [];
        this.interceptorId = 1;
        this.internalLogger = null;
    }

    setBackend(backend) {
        this.backend = backend || new ConsoleBackend({ config: this.config });
        this.backendRevision += 1;
        this.internalLogger = null;
    }

    get(name = 'default', options = {}) {
        const loggerName = typeof name === 'string' && name.length > 0
            ? name
            : 'default';
        let logger;
        if (this.instances.has(loggerName)) {
            logger = this.instances.get(loggerName);
        } else {
            logger = new LoggerAdapter({
                name: loggerName,
                resolveBackendLogger: bindBackendLogger(this, () => this.backend.createLogger(loggerName)),
                manager: this
            });
            this.instances.set(loggerName, logger);
        }

        const beforeWrite = options?.beforeWrite || options?.interceptor;
        return typeof beforeWrite === 'function'
            ? logger.withBeforeWrite(beforeWrite)
            : logger;
    }

    addInterceptor(interceptor, options = {}) {
        const normalized = this._normalizeInterceptor(interceptor, options);
        this.interceptors.push(normalized);

        return () => {
            const index = this.interceptors.findIndex((item) => item.id === normalized.id);
            if (index !== -1) {
                this.interceptors.splice(index, 1);
            }
        };
    }

    addGlobalInterceptor(interceptor, options = {}) {
        return this.addInterceptor(interceptor, {
            ...options,
            global: true
        });
    }

    getResolvedPolicy(name = 'default') {
        return this.policy.resolve(name);
    }

    shouldLog(name, level) {
        return this.policy.shouldLog(name, level);
    }

    applyInterceptors(payload) {
        if (this.interceptors.length === 0) {
            return payload;
        }

        const context = {
            loggerName: payload.loggerName,
            level: normalizeLevel(payload.level),
            message: payload.message,
            meta: payload.meta
        };

        for (const interceptor of this.interceptors) {
            try {
                if (!this._isInterceptorMatched(interceptor, context)) {
                    continue;
                }
                const result = interceptor.beforeWrite(context);
                const next = applyBeforeWriteResult(context, result);
                if (!next) {
                    return null;
                }
                Object.assign(context, next);
            } catch (error) {
                this._logInterceptorError(interceptor, error);
            }
        }

        return context;
    }

    _normalizeInterceptor(interceptor, options = {}) {
        const objectInterceptor = typeof interceptor === 'function'
            ? { beforeWrite: interceptor }
            : (interceptor || {});
        const beforeWrite = objectInterceptor.beforeWrite || objectInterceptor.intercept;
        if (typeof beforeWrite !== 'function') {
            throw new Error('Logger interceptor must provide beforeWrite/intercept function');
        }

        const levels = normalizeStringArray(options.levels !== undefined ? options.levels : objectInterceptor.levels)
            .map((level) => normalizeLevel(level));
        const loggerNames = normalizeStringArray(options.loggers !== undefined ? options.loggers : objectInterceptor.loggers);
        const scopes = normalizeStringArray(options.scopes !== undefined ? options.scopes : objectInterceptor.scopes);

        const singleLogger = options.logger !== undefined ? options.logger : objectInterceptor.logger;
        if (singleLogger !== undefined && singleLogger !== null && String(singleLogger).trim().length > 0) {
            loggerNames.push(String(singleLogger).trim());
        }

        const singleScope = options.scope !== undefined ? options.scope : objectInterceptor.scope;
        if (singleScope !== undefined && singleScope !== null && String(singleScope).trim().length > 0) {
            scopes.push(String(singleScope).trim());
        }

        const singleLevel = options.level !== undefined ? options.level : objectInterceptor.level;
        if (singleLevel !== undefined && singleLevel !== null && String(singleLevel).trim().length > 0) {
            levels.push(normalizeLevel(String(singleLevel).trim()));
        }

        return {
            id: this.interceptorId++,
            name: options.name || objectInterceptor.name || 'logger-interceptor',
            global: options.global === true || objectInterceptor.global === true,
            loggers: [...new Set(loggerNames)],
            scopes: [...new Set(scopes)],
            levels: [...new Set(levels)],
            match: options.match || objectInterceptor.match,
            beforeWrite
        };
    }

    _isInterceptorMatched(interceptor, context) {
        if (interceptor.levels.length > 0 && !interceptor.levels.includes(context.level)) {
            return false;
        }

        if (!interceptor.global) {
            if (interceptor.loggers.length > 0 && !interceptor.loggers.includes(context.loggerName)) {
                return false;
            }

            if (interceptor.scopes.length > 0) {
                const scoped = interceptor.scopes.some((scope) => (
                    context.loggerName === scope || context.loggerName.startsWith(`${scope}.`)
                ));
                if (!scoped) {
                    return false;
                }
            }

            if (interceptor.loggers.length === 0 && interceptor.scopes.length === 0 && typeof interceptor.match !== 'function') {
                return true;
            }
        }

        if (typeof interceptor.match === 'function') {
            return !!interceptor.match(context);
        }

        return true;
    }

    _logInterceptorError(interceptor, error) {
        try {
            if (!this.internalLogger) {
                this.internalLogger = this.backend.createLogger('logger.interceptor');
            }
            this.internalLogger.write('error', 'logger interceptor failed', {
                interceptor: interceptor.name,
                error
            });
        } catch {
            const line = JSON.stringify({
                time: Date.now(),
                level: 'error',
                logger_name: 'logger.interceptor',
                msg: 'logger interceptor failed',
                interceptor: interceptor.name,
                error: error?.message || String(error)
            });
            process.stderr.write(`${line}\n`);
        }
    }
}

export {
    Loggers
};
