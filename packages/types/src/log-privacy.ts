const errorCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'ERR_NETWORK', 'ERR_BAD_REQUEST', 'ERR_BAD_RESPONSE', 'ER_DUP_ENTRY',
  'ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'ER_PARSE_ERROR', 'ER_ACCESS_DENIED_ERROR',
]);

/** Driver errors can carry SQL, result rows and HTTP clients with credentials. */
function errorSummary(value: unknown) {
  const error = value as {code?: unknown; status?: unknown} | null;
  const result: {type: string; message: string; code?: string; status?: number} = {type: 'Error', message: 'Service dependency failed'};
  if (typeof error?.code === 'string' && errorCodes.has(error.code)) {
    result.code = error.code;
    result.message = error.code;
  }
  if (typeof error?.status === 'number' && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
    result.status = error.status;
    if (!result.code) result.message = 'HTTP ' + error.status;
  }
  return result;
}

const privateFields = ['sql', 'sqlMessage', 'initialSql', 'sqlParams', 'params', 'query', 'values', 'data', 'body', 'payload', 'cache_value', 'headers', 'config', 'request', 'response', 'targetURL', 'password', 'token', 'authorization', 'Authorization', 'cookie', 'Cookie', 'access_token', 'refresh_token', 'client_secret'];

export const serviceLogPrivacy = {
  serializers: {
    err: errorSummary,
    error: errorSummary,
    req: (request: {method?: string}) => ({method: request.method}),
    res: (response: {statusCode?: number}) => ({statusCode: response.statusCode}),
  },
  redact: {paths: privateFields.flatMap(field => [field, '*.' + field]), remove: true},
  hooks: {
    logMethod(this: unknown, args: unknown[], method: (...args: any[]) => void) {
      const [record, message, ...rest] = args;
      if (record instanceof Error) {
        return method.call(this, {err: errorSummary(record)}, typeof message === 'string' ? message : 'Operation failed', ...rest);
      }
      // Pino derives msg from err.message before applying serializers.
      if (record && typeof record === 'object' && 'err' in record && message === undefined) {
        return method.call(this, record, 'Operation failed');
      }
      return method.apply(this, args);
    },
  },
};
