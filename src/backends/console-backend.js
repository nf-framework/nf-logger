import { normalizeLevel } from '../policy.js';
import { Redactor } from '../redact.js';
import { toLogSafeObject } from '../serialize.js';

class ConsoleBackendLogger {
    constructor({ name, bindings = {}, backend }) {
        this.name = name;
        this.bindings = bindings;
        this.backend = backend;
    }

    child(bindings = {}) {
        return new ConsoleBackendLogger({
            name: this.name,
            bindings: {
                ...this.bindings,
                ...(bindings && typeof bindings === 'object' && !Array.isArray(bindings) ? bindings : {})
            },
            backend: this.backend
        });
    }

    write(level, message, meta) {
        const normalizedLevel = normalizeLevel(level);
        const event = this.backend.createEvent({
            level: normalizedLevel,
            loggerName: this.name,
            bindings: this.bindings,
            message,
            meta
        });
        this.backend.writeEvent(normalizedLevel, event);
    }
}

class ConsoleBackend {
    constructor({ config = {} } = {}) {
        const consoleConfig = config?.console || {};
        this.config = consoleConfig;
        this.redactor = new Redactor(consoleConfig.redact || config?.redact || []);
        this.maxDepth = Number.isInteger(consoleConfig.maxDepth) ? consoleConfig.maxDepth : 8;
        this.includeStack = consoleConfig.includeStack !== false;
        this.messageKey = typeof consoleConfig.messageKey === 'string' ? consoleConfig.messageKey : 'msg';
        this.loggerKey = typeof consoleConfig.loggerKey === 'string' ? consoleConfig.loggerKey : 'logger_name';
        this.timeKey = typeof consoleConfig.timeKey === 'string' ? consoleConfig.timeKey : 'time';
        this.levelKey = typeof consoleConfig.levelKey === 'string' ? consoleConfig.levelKey : 'level';
        this.base = consoleConfig.base && typeof consoleConfig.base === 'object' && !Array.isArray(consoleConfig.base)
            ? consoleConfig.base
            : {};
        this.stderrLevels = new Set(Array.isArray(consoleConfig.stderrLevels) && consoleConfig.stderrLevels.length > 0
            ? consoleConfig.stderrLevels.map((value) => normalizeLevel(value))
            : ['warn', 'error', 'fatal']);
        this.stdout = process.stdout;
        this.stderr = process.stderr;
        this.maxBufferLines = Number.isInteger(consoleConfig.maxBufferLines) && consoleConfig.maxBufferLines > 0
            ? consoleConfig.maxBufferLines
            : 10000;
        this.stdoutState = { queue: [], draining: false, dropped: 0 };
        this.stderrState = { queue: [], draining: false, dropped: 0 };
    }

    createLogger(name = 'default') {
        return new ConsoleBackendLogger({ name, backend: this });
    }

    createEvent({ level, loggerName, bindings, message, meta }) {
        const event = {
            [this.timeKey]: Date.now(),
            [this.levelKey]: level,
            [this.loggerKey]: loggerName
        };

        Object.assign(event, this.base);
        if (bindings && typeof bindings === 'object' && !Array.isArray(bindings)) {
            Object.assign(event, bindings);
        }

        if (typeof message === 'string' && message.length > 0) {
            event[this.messageKey] = message;
        } else if (message !== undefined && message !== null) {
            event[this.messageKey] = String(message);
        }

        if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
            Object.assign(event, meta);
        } else if (meta instanceof Error) {
            event.err = meta;
        }

        return toLogSafeObject(event, {
            redactor: this.redactor,
            maxDepth: this.maxDepth,
            includeStack: this.includeStack
        });
    }

    writeEvent(level, event) {
        if (this.config.debugToStdout === false && (level === 'debug' || level === 'trace')) {
            return;
        }

        const line = `${JSON.stringify(event)}\n`;
        if (this.stderrLevels.has(level)) {
            this._writeWithBackpressure('stderr', line);
            return;
        }
        this._writeWithBackpressure('stdout', line);
    }

    _writeWithBackpressure(target, line) {
        const state = target === 'stderr' ? this.stderrState : this.stdoutState;
        const stream = target === 'stderr' ? this.stderr : this.stdout;

        if (state.queue.length >= this.maxBufferLines) {
            state.dropped += 1;
            return;
        }

        state.queue.push(line);
        this._flushQueue(stream, state);
    }

    _flushQueue(stream, state) {
        if (state.draining) {
            return;
        }

        while (state.queue.length > 0) {
            if (state.dropped > 0) {
                const droppedLine = `${JSON.stringify({
                    [this.timeKey]: Date.now(),
                    [this.levelKey]: 'warn',
                    [this.loggerKey]: 'logger',
                    [this.messageKey]: 'log lines dropped due to backpressure',
                    dropped: state.dropped
                })}\n`;
                state.dropped = 0;
                if (!stream.write(droppedLine)) {
                    state.draining = true;
                    stream.once('drain', () => {
                        state.draining = false;
                        this._flushQueue(stream, state);
                    });
                    return;
                }
            }

            const line = state.queue[0];
            if (!stream.write(line)) {
                state.draining = true;
                stream.once('drain', () => {
                    state.draining = false;
                    this._flushQueue(stream, state);
                });
                return;
            }

            state.queue.shift();
        }
    }
}

export {
    ConsoleBackend
};
