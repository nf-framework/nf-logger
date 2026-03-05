import { config } from '@nfjs/core';
import { Loggers } from './src/loggers.js';
import { setLoggersInternal } from './src/runtime.js';

async function init() {
    const loggerConfig = config?.['@nfjs/logger'] || {};
    const instance = new Loggers({
        config: loggerConfig
    });
    setLoggersInternal(instance);
}

export {
    init
};
