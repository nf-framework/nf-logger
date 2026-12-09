import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { ConsoleBackend, Loggers } from '../index.js';

function captureLogs(config = {}) {
    const backend = new ConsoleBackend({ config });
    const streams = { stdout: [], stderr: [] };
    for (const [name, events] of Object.entries(streams)) {
        backend[name] = {
            write(line) {
                events.push(JSON.parse(line));
                return true;
            }
        };
    }
    return { backend, ...streams };
}

test('redacts standard Error fields and preserves the remaining error structure', () => {
    const config = {
        console: { redact: ['err.message', 'err.stack', 'err.cause.message', 'err.password'] }
    };
    const { backend, stderr } = captureLogs(config);
    const loggers = new Loggers({ config, backend });
    const error = new Error('outer', { cause: new TypeError('inner') });
    Object.defineProperty(error, 'code', { value: 42n });
    error.password = 'fixture';

    loggers.get('app').error(error, 'explicit message');

    const { msg, err } = stderr[0];
    assert.equal(msg, 'explicit message');
    assert.equal(err.name, 'Error');
    assert.equal(err.message, '[REDACTED]');
    assert.equal(err.stack, '[REDACTED]');
    assert.equal(err.code, '42');
    assert.equal(err.cause.name, 'TypeError');
    assert.equal(err.cause.message, '[REDACTED]');
    assert.equal(err.password, '[REDACTED]');
});

test('removes a masked cause and honors includeStack for Error metadata', () => {
    const config = { console: { includeStack: false, redact: { paths: ['err.cause'], remove: true } } };
    const { backend, stderr } = captureLogs(config);
    const logger = new Loggers({ config, backend }).get('app');

    logger.log('error', 'explicit message', new Error('outer', { cause: new Error('inner') }));

    assert.deepEqual(stderr[0].err, { name: 'Error', message: 'outer' });
});

test('handles Error cycles and applies maxDepth to nested Error values', () => {
    const config = { console: { includeStack: false, maxDepth: 2 } };
    const { backend, stderr } = captureLogs(config);
    const logger = new Loggers({ config, backend }).get('app');
    const circular = new Error('circular');
    circular.cause = circular;

    logger.error(circular);
    logger.error(new Error('outer', { cause: new Error('inner') }));

    assert.equal(stderr[0].err.cause, '[Circular]');
    assert.equal(stderr[1].err.cause, '[Truncated]');
});

test('reports a failing interceptor match and continues processing the event', () => {
    const { backend, stdout, stderr } = captureLogs();
    const loggers = new Loggers({ backend });
    loggers.addInterceptor({
        name: 'broken-match',
        match() { throw new Error('fixture'); },
        beforeWrite() { return false; }
    });
    loggers.addGlobalInterceptor({ beforeWrite: () => ({ meta: { processed: true } }) });

    loggers.get('app').info('event');

    assert.equal(stderr.length, 1);
    assert.equal(stderr[0].interceptor, 'broken-match');
    assert.equal(stderr[0].error.message, 'fixture');
    assert.equal(stdout.length, 1);
    assert.equal(stdout[0].msg, 'event');
    assert.equal(stdout[0].processed, true);
});

test('protects configured event keys from base fields, child bindings and metadata', () => {
    const fields = { timestamp: 'invalid', severity: 'fatal', namespace: 'wrong', text: 'wrong' };
    const config = {
        console: {
            timeKey: 'timestamp', levelKey: 'severity', loggerKey: 'namespace', messageKey: 'text',
            base: { ...fields, source: 'base' }
        }
    };
    const { backend, stdout, stderr } = captureLogs(config);
    const logger = new Loggers({ config, backend }).get('app').child({ ...fields, source: 'child' });

    logger.info({ ...fields, source: 'meta' }, 'actual message');
    logger.info({ text: 'wrong' });

    assert.equal(stderr.length, 0);
    assert.equal(stdout.length, 2);
    const { timestamp, ...event } = stdout[0];
    assert.equal(typeof timestamp, 'number');
    assert.deepEqual(event, { severity: 'info', namespace: 'app', text: 'actual message', source: 'meta' });
    assert.equal(stdout[1].source, 'child');
    assert.equal(Object.hasOwn(stdout[1], 'text'), false);
});

test('merges namespace rules from the nearest ancestors and respects prefix boundaries', () => {
    const config = {
        policy: {
            default: { enabled: true, level: 'info' },
            rules: {
                'app.jobs.audit': { enabled: true },
                'app.jobs': { level: 'warn' },
                app: { enabled: false, level: 'error' }
            }
        }
    };
    const { backend, stdout, stderr } = captureLogs(config);
    const loggers = new Loggers({ config, backend });

    loggers.get('app.jobs').error('suppressed by parent');
    loggers.get('app.jobs.audit').info('suppressed by inherited level');
    loggers.get('app.jobs.audit.runner').warn('enabled by child');
    loggers.get('application').info('unrelated namespace');

    assert.deepEqual(loggers.getResolvedPolicy('app.jobs'), { enabled: false, level: 'warn' });
    assert.deepEqual(stderr.map(event => event.msg), ['enabled by child']);
    assert.deepEqual(stdout.map(event => event.msg), ['unrelated namespace']);
});

test('switches retained loggers, child bindings, local hooks and interceptor errors to the new backend', () => {
    const original = captureLogs();
    const replacement = captureLogs();
    const loggers = new Loggers({ backend: original.backend });
    const root = loggers.get('app');
    const child = root.child({ requestId: 'fixture' }).child({ part: 'worker' })
        .withBeforeWrite(() => ({ message: 'child event' }));
    loggers.addGlobalInterceptor({ beforeWrite() { throw new Error('fixture'); } });

    root.info('before switch');
    loggers.setBackend(replacement.backend);
    root.info('after switch');
    child.info('original child message');

    assert.deepEqual(original.stdout.map(event => event.msg), ['before switch']);
    assert.equal(original.stderr.length, 1);
    assert.deepEqual(replacement.stdout.map(event => event.msg), ['after switch', 'child event']);
    assert.equal(replacement.stdout[1].requestId, 'fixture');
    assert.equal(replacement.stdout[1].part, 'worker');
    assert.deepEqual(replacement.stderr.map(event => event.logger_name), ['logger.interceptor', 'logger.interceptor']);
});

test('resumes both streams after drain without repeating a record', async () => {
    const backend = new ConsoleBackend();
    const logger = new Loggers({ backend }).get('app');

    for (const [level, output] of [['info', 'stdout'], ['warn', 'stderr']]) {
        const messages = [];
        let completeWrite;
        const stream = new Writable({
            highWaterMark: 256,
            write(chunk, encoding, callback) {
                messages.push(JSON.parse(chunk.toString()).msg);
                completeWrite = callback;
            }
        });
        backend[output] = stream;

        const first = 'A'.repeat(1024);
        const second = 'B'.repeat(1024);
        logger[level](first);
        logger[level](second);
        logger[level]('last');

        assert.equal(stream.writableNeedDrain, true);
        assert.deepEqual(messages, [first]);
        completeWrite();
        await setImmediate();
        assert.deepEqual(messages, [first, second]);
        completeWrite();
        await setImmediate();
        assert.deepEqual(messages, [first, second, 'last']);
        completeWrite();
        stream.end();
        await finished(stream);
    }
});
