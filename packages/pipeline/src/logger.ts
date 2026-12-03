import {serviceLogPrivacy} from '@ossinsight/types';
import type {LoggerOptions} from 'pino';

const opts: LoggerOptions = {
  ...serviceLogPrivacy,
  base: {
    service: 'pipeline'
  },
  transport: {
    targets: [
      {
        level: process.env.LOG_LEVEL || 'info',
        target: 'pino-pretty',
        options: {
          ignore: 'pid,hostname',
        }
      },
    ]
  },
};

// fastify-cli passes this module as Fastify's logger configuration.
module.exports = opts;
