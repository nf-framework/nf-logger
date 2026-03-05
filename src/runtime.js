let loggers = null;

function setLoggersInternal(instance) {
  loggers = instance || null;
}

function getLogger(name = 'default', options = {}) {
  if (!loggers || typeof loggers.get !== 'function') {
    throw new Error('@nfjs/logger is not initialized');
  }
  return loggers.get(name || 'default', options);
}

function addLoggerInterceptor(interceptor, options = {}) {
  if (!loggers || typeof loggers.addInterceptor !== 'function') {
    throw new Error('@nfjs/logger is not initialized');
  }
  return loggers.addInterceptor(interceptor, options);
}

function addGlobalLoggerInterceptor(interceptor, options = {}) {
  if (!loggers || typeof loggers.addGlobalInterceptor !== 'function') {
    throw new Error('@nfjs/logger is not initialized');
  }
  return loggers.addGlobalInterceptor(interceptor, options);
}

export {
  setLoggersInternal,
  getLogger,
  addLoggerInterceptor,
  addGlobalLoggerInterceptor
};
