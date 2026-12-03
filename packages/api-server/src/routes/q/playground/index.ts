import { FastifyPluginAsync } from 'fastify';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { SqlParser } from '../../../core/playground/playground';

const root: FastifyPluginAsync = async (app, opts) => {
  app.post<{
    Body: {
      sql: string,
      type: 'repo' | 'user',
      id: string,
    }
  }>('/', {
    preValidation: app.authenticate,
    config: {rateLimit: {max: 60, timeWindow: '1 minute'}},
    schema: {body: {
      type: 'object', additionalProperties: false, required: ['sql', 'type', 'id'],
      properties: {
        sql: {type: 'string', minLength: 1, maxLength: 20000},
        type: {type: 'string', enum: ['repo', 'user']},
        id: {type: 'string', pattern: '^[1-9][0-9]{0,15}$'},
      },
    }},
  }, async (request, reply) => {
    const {sql, type, id} = request.body;
    const startedAt = performance.now();
    const log = app.log.child({
      event: 'playground_sql', requestId: request.id, actor: request.securityActor,
      scopeType: type, scopeId: id,
      statementSha256: createHash('sha256').update(sql, 'utf8').digest('hex'),
    });
    let tables: string[] | undefined;
    try {
      const statement = new SqlParser(type, id, sql).describe();
      tables = statement.tables;
      log.info({outcome: 'started', tables});
      const result = await app.sqlRunner.run(statement.sql);
      log.info({outcome: 'completed', tables, durationMs: performance.now() - startedAt,
        rowCount: result.data.length});
      return reply.send(result);
    } catch (error) {
      log.info({outcome: tables === undefined ? 'rejected' : 'failed', tables,
        durationMs: performance.now() - startedAt});
      throw error;
    }
  });
};

export default root;
