import type {LoggerOptions} from 'pino';
import {serviceLogPrivacy} from './utils/log-privacy';

const opts: LoggerOptions = {
  ...serviceLogPrivacy,
  base: {
    service: 'api-server'
  },
  transport: {
    targets: [
      {
        level: process.env.LOG_LEVEL || 'info',
        target: 'pino-pretty',
        options: {
          ignore: 'pid,hostname,service',
        }
      },
      {
        level: 'warn',
        target: 'pino-sentry-transport',
        options: {
          sentry: {
            dsn: process.env.SENTRY_DSN,
            environment: process.env.NODE_ENV || 'production',
            tracesSampleRate: 1.0,
          },
          tags: ['service'],
          withLogRecord: false,
        }
      }
    ]
  },
};

// fastify-cli passes this module as Fastify's logger configuration.
module.exports = opts;
