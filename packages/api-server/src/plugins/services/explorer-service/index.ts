import {hasExplorerPermission} from '../../../utils/explorer-permissions';
import {MySQLPromisePool} from "@fastify/mysql";
import {RefreshBudget, REFRESH_LIMIT} from "./refresh-budget";
import {Job, Queue} from "bullmq";
import {randomUUID} from "crypto";
import {FastifyBaseLogger} from "fastify";
import fp from "fastify-plugin";
import {DateTime, Duration} from "luxon";
import {Connection, PoolConnection, ResultSetHeader, RowDataPacket} from "mysql2/promise";
import crypto from "node:crypto";
import {TiDBPlaygroundQueryExecutor} from "../../../core/executor/query-executor/TiDBPlaygroundQueryExecutor";
import {MAX_EXPLORER_HOURLY_QUESTIONS} from '../../../env';
import {enforceSQLPolicy} from '../../../core/playground/sql-policy';
import {describeSQL, PUBLIC_USER_VIEW, SQLPolicyError} from '@ossinsight/sql-policy';
import {withConnection, withTransaction} from "../../../utils/db";
import {
    APIError,
    BotResponseGenerateError,
    BotResponseParseError,
    ExplorerCancelRecommendQuestionError,
    ExplorerCreateQuestionError,
    ExplorerPrepareQuestionError,
    ExplorerRecommendQuestionError,
    ExplorerResolveQuestionError,
    ExplorerSetQuestionTagsError,
    ExplorerTooManyRequestError,
    ValidateSQLError
} from "../../../utils/error";
import sleep from "../../../utils/sleep";
import {BotService} from "../bot-service";
import {
    BarChart,
    ChartNames,
    LineChart,
    MapChart,
    NumberCard,
    PersonalCard,
    PieChart,
    QuestionTag,
    RecommendedChart,
    RecommendQuestion,
    RepoCard,
    Table
} from "../bot-service/types";
import {
    PlanStep,
    Question,
    QuestionFeedback,
    QuestionFeedbackType,
    QuestionQueryResult,
    QuestionQueryResultWithChart,
    QuestionQueueNames,
    QuestionSQLResult,
    QuestionStatus,
    ValidateSQLResult
} from "./types";

interface HourlyQuestionRow extends RowDataPacket {
    retrySeconds: number;
}

declare module 'fastify' {
    interface FastifyInstance {
        explorerService: ExplorerService;
    }
}

export const SYSTEM_USER_ID = 0;

export default fp(async (app: any) => {
    app.decorate('explorerService', new ExplorerService(
      app.log.child({service: 'explorer-service'}),
      app.mysql,
      app.botService,
      app.playgroundQueryExecutor,
      app.explorerLowConcurrentQueue,
      app.explorerHighConcurrentQueue,
      {
          userMaxQuestionsPerHour: app.config.EXPLORER_USER_MAX_QUESTIONS_PER_HOUR,
          userMaxQuestionsOnGoing: app.config.EXPLORER_USER_MAX_QUESTIONS_ON_GOING,
          trustedUsersMaxQuestionsPerHour: 200,
          generateSQLCacheTTL: app.config.EXPLORER_GENERATE_SQL_CACHE_TTL,
          querySQLCacheTTL: app.config.EXPLORER_QUERY_SQL_CACHE_TTL,
          outputAnswerInStream: app.config.EXPLORER_OUTPUT_ANSWER_IN_STREAM
      },
      new RefreshBudget(app.redis)
    ));
}, {
    name: '@ossinsight/explorer-service',
    dependencies: [
        '@fastify/env',
        '@ossinsight/redis',
        '@ossinsight/bot-service',
        '@ossinsight/explorer-high-concurrent-queue',
        '@ossinsight/explorer-low-concurrent-queue'
    ]
});

export interface ExplorerOption {
    userMaxQuestionsPerHour: number;
    userMaxQuestionsOnGoing: number;
    trustedUsersMaxQuestionsPerHour: number;
    generateSQLCacheTTL: number;
    querySQLCacheTTL: number;
    querySQLTimeout: number;
    outputAnswerInStream: boolean;
}

const activeQuestionStatuses = [QuestionStatus.New, QuestionStatus.AnswerGenerating, QuestionStatus.SQLValidating,
    QuestionStatus.Waiting, QuestionStatus.Running, QuestionStatus.Summarizing];

class QuestionStateChanged extends APIError {
    constructor() { super(409, 'The question is no longer in the expected state.'); }
}

const readableFeedbackQuestion = 'q.id = UUID_TO_BIN(?) AND (q.user_id = ? OR q.recommended = 1)';

export class ExplorerService {
    private options: ExplorerOption;

    constructor(
      private readonly logger: FastifyBaseLogger,
      private readonly tidb: Pick<MySQLPromisePool, 'query' | 'getConnection'>,
      private readonly botService: Pick<BotService, "questionToAnswerInStream" | "questionToAnswerInNonStream">,
      private readonly playgroundQueryExecutor: TiDBPlaygroundQueryExecutor,
      private readonly lowConcurrentQueue: Queue,
      private readonly highConcurrentQueue: Queue,
      options?: Partial<ExplorerOption>,
      private readonly refreshBudget = new RefreshBudget()
    ) {
        this.options = Object.assign({}, {
            userMaxQuestionsPerHour: 20,
            userMaxQuestionsOnGoing: 3,
            trustedUsersMaxQuestionsPerHour: 200,
            generateSQLCacheTTL: 60 * 60 * 24 * 7,
            querySQLCacheTTL: 60 * 60 * 24,
            querySQLTimeout: 30 * 1000,
            outputAnswerInStream: false
        }, options || {});
    }

    async newQuestion(userId: number, q: string, ignoreCache = false): Promise<Question> {
        return this.createSubmittedQuestion(userId, q, ignoreCache, null);
    }

    private async createSubmittedQuestion(userId: number, q: string, ignoreCache: boolean, batchJobId: string | null): Promise<Question> {
        if (batchJobId) {
            if (userId !== SYSTEM_USER_ID) throw new APIError(403, 'Invalid refresh owner.');
            await this.refreshBudget.update(batchJobId, 'claim');
        }
        const questionId = randomUUID();
        const logger = this.logger.child({ questionId: questionId });
        const normalizedQuestion = this.normalizeQuestion(q);
        if (normalizedQuestion.length > 512) {
            const message = `The question is too long, please shorten it.`;
            throw new ExplorerPrepareQuestionError(message, QuestionFeedbackType.ErrorQuestionIsTooLong, {
                message: message
            });
        }

        // Prepare the new question.
        logger.info({event: 'answer_create', actorId: userId}, 'Creating question');
        const questionHash = this.getQuestionHash(normalizedQuestion);

        // Check if the question is cached.
        if (!ignoreCache) {
          const cachedQuestion = await this.getLatestQuestionByHash(questionHash, this.options.generateSQLCacheTTL, userId);
          if (cachedQuestion && cachedQuestion.userId === userId && this.normalizeQuestion(cachedQuestion.title) === normalizedQuestion) {
            logger.info('Using cached question');

            return {
              ...cachedQuestion,
              hitCache: true
            };
          }
        }

        // Create the new question.
        const question: Question = {
          id: questionId,
          hash: questionHash,
          userId: userId,
          status: QuestionStatus.New,
          title: q,
          recommendedQuestions: [],
          batchJobId: batchJobId,
          needReview: batchJobId !== null,
          recommended: false,
          createdAt: DateTime.utc(),
          hitCache: false,
          preceding: 0
        }
        const limit = !batchJobId && await this.hasExtendedModelQuota(userId)
          ? this.options.trustedUsersMaxQuestionsPerHour : this.options.userMaxQuestionsPerHour;
        await withTransaction(this.tidb, async (conn: Connection) => {
          if (!batchJobId) {
            const [users] = await conn.query<any[]>('SELECT id FROM sys_users WHERE id = ? FOR UPDATE', [userId]);
            if (users.length !== 1) throw new APIError(401, 'User account unavailable.');
            // Locking the stable user row also serializes the first-ever requests.
            if (limit === 0 || this.options.userMaxQuestionsOnGoing === 0) {
              throw new ExplorerTooManyRequestError('New Explorer questions are disabled for this account.', 60);
            }
            const previousQuestions = await this.getUserPastHourQuestionsWithLock(conn, userId, limit);
            if (previousQuestions.length === limit) {
              // When the allowance has been lowered, enough of the newest questions must expire.
              const seconds = previousQuestions[limit - 1].retrySeconds;
              const waitMinutes = Duration.fromObject({seconds}).shiftTo("minutes", "seconds");
              const waitMinutesText = waitMinutes.toHuman();
              throw new ExplorerTooManyRequestError(`Too many questions request in the past hour, please wait ${waitMinutesText}.`, Math.max(1, Math.ceil(waitMinutes.as("minutes"))));
            }

            const activeLimit = this.options.userMaxQuestionsOnGoing;
            if (!Number.isSafeInteger(activeLimit) || activeLimit < 1 || activeLimit > MAX_EXPLORER_HOURLY_QUESTIONS) {
              throw new APIError(500, 'Invalid Explorer concurrency configuration.');
            }
            // A current read includes admissions committed while this request waited for the user lock.
            const [full] = await conn.query<RowDataPacket[]>(`
              SELECT 1 FROM explorer_questions WHERE user_id = ? AND status IN (?)
              LIMIT 1 OFFSET ? FOR UPDATE
            `, [userId, activeQuestionStatuses, activeLimit - 1]);
            if (full.length) throw new ExplorerTooManyRequestError('Wait for an active Explorer question to finish.', 1);
          }

          question.preceding = await this.countPrecedingQuestions(question.id, conn);
          await this.createQuestion(conn, question);
        }, {
          onError: (conn, err) => {
            logger.error('Failed to create question');
            if (err instanceof ExplorerTooManyRequestError) {
              throw err;
            } else if (err instanceof APIError) {
              throw new ExplorerCreateQuestionError(err.statusCode, err.message, question, err);
            } else {
              throw new ExplorerCreateQuestionError(500, 'Failed to create the question', question);
            }
          }
        });

        return question;
    }

    async prepareQuestion(question: Question, outputAnswerInStream?: boolean): Promise<Question> {
        if (question.hitCache) return question;
        const { id: questionId } = question;
        const logger = this.logger.child({ questionId: questionId });

        let phase = QuestionStatus.New;
        try {
            // Update question status.
            question.status = QuestionStatus.AnswerGenerating;
            await this.updateQuestion(question, phase);
            phase = QuestionStatus.AnswerGenerating;

            // Generate the SQL by OpenAI.
            let outputInStream = outputAnswerInStream ?? this.options.outputAnswerInStream;
            await this.generateAnswer(logger, question, outputInStream);
            if (!question.sqlCanAnswer || typeof question.querySQL !== 'string' || question.querySQL.length === 0) {
                const message = 'Failed to generate SQL, the question may exceed the scope of what can be answered.';
                throw new ExplorerPrepareQuestionError(message, QuestionFeedbackType.ErrorSQLCanNotAnswer, {
                    message: message
                });
            }

            // Update question status.
            question.status = QuestionStatus.SQLValidating;
            await this.updateQuestion(question, phase);
            phase = QuestionStatus.SQLValidating;

            // Validate the generated SQL.
            let statementType;
            try {
                logger.info('Validating generated SQL');
                const res = this.validateSQL(question.querySQL!);
                question.querySQL = res.sql;
                question.queryHash = this.getQueryHash(res.sql);
                statementType = res.statementType;
            } catch (err: any) {
                if (err instanceof ValidateSQLError) {
                    throw new ExplorerPrepareQuestionError(err.message, QuestionFeedbackType.ErrorValidateSQL, {
                        message: err.message
                    });
                } else {
                    const message = 'Failed to validate the generated SQL.';
                    throw new ExplorerPrepareQuestionError(message, QuestionFeedbackType.ErrorValidateSQL, {
                        message: err.message
                    });
                }
            }

            // Try to get SQL result from cache.
            const cachedResult = await this.getCachedSQLResult(question.queryHash, question.querySQL, question.userId, this.options.querySQLCacheTTL);
            if (cachedResult) {
                logger.info('Using cached query result');
                question = {
                    ...question,
                    ...cachedResult,
                    status: QuestionStatus.Success,
                    hitCache: true,
                }
                await this.updateQuestion(question, phase);
                return question;
            }

            // Get the storage engines that will be used in the SQL execution.
            question.engines = [];
            if (statementType === 'select') {
                [question.engines, question.plan] = await this.getSQLExecutionPlanAndEngines(logger, question.querySQL);
            }
            question.queueName = question.engines?.includes('tiflash') ? QuestionQueueNames.Low : QuestionQueueNames.High;
            question.queueJobId = randomUUID();
            question.requestedAt = DateTime.utc();
            question.status = QuestionStatus.Waiting;
            await this.updateQuestion(question, phase);
            phase = QuestionStatus.Waiting;

            // Push the question to the queue.
            await this.pushJobToQueue(logger, question);

            return question;
        } catch (err: any) {
            if (err instanceof QuestionStateChanged) throw err;
            const known = err instanceof ExplorerPrepareQuestionError;
            const type = known ? err.feedbackType : QuestionFeedbackType.ErrorUnknown;
            await this.updateQuestion({...question, errorType: type, status: QuestionStatus.Error,
                error: this.wrapperTheErrorMessage(err.message)}, phase);
            await this.addSystemQuestionFeedback(questionId, type, JSON.stringify(known ? err.feedbackPayload : {message: err.message}));
            throw err;
        }
    }

    // TODO: refactor it, make it more readable.
    async generateAnswer(logger: FastifyBaseLogger, question: Question, outputInStream: boolean): Promise<string | null> {
        let responseText: string | null = null;
        const {title} = question;
        for (let i = 1; i <= 3; i++) {
            try {
                if (outputInStream) {
                    // Update the field one by one.
                    [question.answer, responseText] = await this.botService.questionToAnswerInStream(title, async (answer, key, value) => {
                        // @ts-ignore
                        question[key] = value;
                        question.answer = answer;
                        try {
                            await this.updateQuestion(question, QuestionStatus.AnswerGenerating);
                            logger.info('Updated answer field');
                        } catch (e) {
                            if (e instanceof QuestionStateChanged) throw e;
                            logger.error('Failed to update answer field');
                        }
                    });
                } else {
                    // Update all the fields at once.
                    [question.answer, responseText] = await this.botService.questionToAnswerInNonStream(title);
                    question.revisedTitle = question.answer?.revisedTitle;
                    question.notClear = question.answer?.notClear;
                    question.assumption = question.answer?.assumption;
                    question.combinedTitle = question.answer?.combinedTitle;
                    question.sqlCanAnswer = question.answer?.sqlCanAnswer;
                    question.querySQL = question.answer?.querySQL;
                    question.chart = question.answer?.chart;
                    await this.updateQuestion(question, QuestionStatus.AnswerGenerating);
                    logger.info(`Updating question with all field.`)
                }

                // Check if there are an answer been returned.
                if (!question.answer || Object.keys(question.answer).length === 0) {
                    const message = 'Generated an empty answer.';
                    throw new BotResponseGenerateError(message, responseText);
                }

                return responseText;
            } catch (e: any) {
                if (e instanceof QuestionStateChanged) throw e;
                // Reset the question and answer, and try again.
                if (i < 3) {
                    logger.warn({attempt: i + 1}, 'Retrying answer generation');

                    question.revisedTitle = undefined;
                    question.notClear = undefined;
                    question.assumption = undefined;
                    question.combinedTitle = undefined;
                    question.sqlCanAnswer = undefined;
                    question.querySQL = undefined;
                    question.chart = undefined;

                    // Wait for a while before retrying.
                    await sleep(1000 * i);
                    await this.updateQuestion(question, QuestionStatus.AnswerGenerating);

                    // Notice: Disable the output in stream mode if it failed.
                    outputInStream = false;
                    continue;
                }

                if (e instanceof BotResponseParseError) {
                    throw new ExplorerPrepareQuestionError(e.message, QuestionFeedbackType.ErrorAnswerParse, {
                        message: e.message,
                        responseText: e.responseText,
                    }, e);
                } else if (e instanceof BotResponseGenerateError) {
                    throw new ExplorerPrepareQuestionError(e.message, QuestionFeedbackType.ErrorAnswerGenerate, {
                        message: e.message,
                        responseText: e.responseText,
                    }, e);
                } else {
                    const message = 'Failed to generate answer, please try again later';
                    throw new ExplorerPrepareQuestionError(message, QuestionFeedbackType.ErrorAnswerGenerate, {
                        message: e.message
                    }, e);
                }
            }
        }
        return responseText;
    }

    async getSQLExecutionPlanAndEngines(logger: FastifyBaseLogger, querySQL: string): Promise<[string[], Record<string, string>[]]> {
        try {
            logger.info('Requesting query execution plan');
            const plan = await this.getSQLExecutionPlan(querySQL);
            return [this.getStorageEnginesFromPlan(plan), plan];
        } catch (err: any) {
            if (err.sqlMessage) {
                throw new ExplorerPrepareQuestionError(err.sqlMessage, QuestionFeedbackType.ErrorValidateSQL, {
                    sqlMessage: err.sqlMessage,
                    message: err.message,
                    sql: querySQL
                });
            } else {
                const message = 'Failed to validate the generated SQL.';
                throw new ExplorerPrepareQuestionError(message, QuestionFeedbackType.ErrorValidateSQL, {
                    message: err.message,
                    sql: querySQL
                });
            }
        }
    }

    async pushJobToQueue(logger: FastifyBaseLogger, question: Question) {
        if (!question.queueJobId) {
            logger.warn("No job id provided, the question will not be executed.");
            return;
        }

        const log = this.logger.child({ jobId: question.queueJobId });
        if (!question.queueName) {
            log.warn("No queue name provided, the question will not be executed.");
            return;
        }


        // In the pinned BullMQ 3.x, prioritized interactive jobs precede the FIFO refresh backlog.
        const options = question.userId === SYSTEM_USER_ID && question.needReview && question.batchJobId
            ? {jobId: question.queueJobId} : {jobId: question.queueJobId, priority: 1};

        switch (question.queueName) {
            case QuestionQueueNames.Low:
                log.info("Pushing the question to the low concurrent queue.");
                await this.lowConcurrentQueue.add(QuestionQueueNames.Low, {id: question.id}, options);
                break;
            case QuestionQueueNames.High:
                log.info("Pushing the question to the high concurrent queue.");
                await this.highConcurrentQueue.add(QuestionQueueNames.High, {id: question.id}, options);
                break;
            default:
                log.warn("No queue name provided, the question will not be executed.");
                break;
        }
    }

    private normalizeQuestion(question: string): string {
        return question.replaceAll(/\s+/g, ' ');
    }

    private validateSQL(sql: string): ValidateSQLResult {
        return {
            sql: enforceSQLPolicy(sql),
            statementType: 'select'
        };
    }

    async getSQLExecutionPlan(sql: string) {
        const [rows] = await this.playgroundQueryExecutor.execute<any[]>('explain:explorer', sql);
        if (this.playgroundQueryExecutor.accountPolicyVersion) {
            // Operator info can contain bound account identifiers. Only physical task classes are public.
            return rows.filter(row => /^(root|(?:cop|batchCop|mpp)\[(?:tikv|tiflash)\])$/.test(row.task))
                .map(row => ({task: row.task}));
        }
        return rows;
    }

    getStorageEnginesFromPlan(steps: PlanStep[]):string[] {
        if (!Array.isArray(steps)) return [];

        const engines = new Set<string>();
        for (const step of steps) {
            if (step.task.includes('tiflash')) {
                engines.add('tiflash');
            } else if (step.task.includes('tikv')) {
                engines.add('tikv');
            }
        }

        const engineValues = [];
        for (const engine of engines) {
            engineValues.push(engine);
        }

        return engineValues;
    }

    private getQueryHash(sql: string, format: 'v2' | 'v3' = 'v3'): string {
        const hash = crypto.createHash('sha256').update(`explorer:sql:${format}\0`);
        const version = this.playgroundQueryExecutor.accountPolicyVersion;
        if (version) hash.update('account-visibility\0').update(version).update('\0');
        return hash.update(sql, 'utf8').digest('hex');
    }

    private getQuestionHash(title: string): string {
        return crypto.createHash('sha256').update('explorer:question:v2\0').update(title, 'utf8').digest('hex');
    }

    // A legacy digest is only a lookup hint. Its original title must match
    // before an existing recommendation can be reused.
    private legacyQuestionHash(title: string): string {
        return crypto.createHash('sha256').update(title, 'latin1').digest('hex');
    }

    // CRUD.

    private async createQuestion(conn: Connection, question: Question) {
        const {
            id, hash, userId, status, title, querySQL, queryHash, engines = [],
            batchJobId = null, needReview, recommended, createdAt, queueName, queueJobId = null, chart, recommendedQuestions = [], error = null
        } = question;
        const enginesValue = JSON.stringify(engines);
        const chartValue = chart !== undefined ? JSON.stringify(chart) : null;
        const recommendedQuestionsValue = JSON.stringify(recommendedQuestions);
        const [rs] = await conn.query<ResultSetHeader>(`
            INSERT INTO explorer_questions(
                id, hash, user_id, status, title, query_sql, query_hash, engines,
                batch_job_id, need_review, recommended, created_at, queue_name, queue_job_id, chart, recommended_questions, error
            ) VALUES (UUID_TO_BIN(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            id, hash, userId, status, title, querySQL, queryHash, enginesValue,
            batchJobId, needReview, recommended, createdAt.toSQL(), queueName, queueJobId, chartValue, recommendedQuestionsValue, error
        ]);
        if (rs.affectedRows !== 1) {
            throw new APIError(500, 'Failed to create a new question.');
        }
    }

    private async markQuestionRunning(questionId: string, executedAt?: DateTime) {
        const [rs] = await this.tidb.query<ResultSetHeader>(`
            UPDATE explorer_questions SET status = ?, executed_at = ? WHERE id = UUID_TO_BIN(?) AND status IN (?)
        `, [QuestionStatus.Running, executedAt?.toSQL() || null, questionId, [QuestionStatus.Waiting, QuestionStatus.Running]]);
        if (rs.affectedRows !== 1) {
            throw new QuestionStateChanged();
        }
    }

    private async updateQuestion(question: Question, expected: QuestionStatus) {
        const {
            id, answer = null, revisedTitle = null, notClear = null, assumption = null, combinedTitle = null, status, recommended, sqlCanAnswer = true,
            querySQL, queryHash, engines = [], plan , result = null, chart = null, recommendedQuestions = [],
            queueName = null, queueJobId = null, requestedAt, executedAt, finishedAt, spent, errorType = null, error = null
        } = question;

        // A worker stamps the result only after filtered execution. Old workers finishing a queued
        // job during a rolling deployment must not inherit evidence from preparation.
        const persistedQueryHash = result ? queryHash : null;
        const answerValue = answer !== undefined ? JSON.stringify(answer) : null;
        const planValue = result !== undefined ? JSON.stringify(plan) : null;
        const enginesValue = JSON.stringify(engines);
        const resultValue = result !== undefined ? JSON.stringify(result) : null;
        const chartValue = chart !== undefined ? JSON.stringify(chart) : null;
        const recommendedQuestionsValue = JSON.stringify(recommendedQuestions);
        const requestedAtValue = requestedAt ? requestedAt.toSQL() : null;
        const executedAtValue = executedAt ? executedAt.toSQL() : null;
        const finishedAtValue = finishedAt ? finishedAt.toSQL() : null;

        await withTransaction(this.tidb, async (conn) => {
            const [rs] = await conn.query<ResultSetHeader>(`
                UPDATE explorer_questions
                SET
                    answer = ?, revised_title = ?, not_clear = ?, assumption = ?, combined_title = ?, status = ?, recommended = ?, sql_can_answer = ?, 
                    query_sql = ?, query_hash = ?, engines = ?, plan = ?, result = ?, chart = ?, recommended_questions = ?, 
                    queue_name = ?, queue_job_id = ?, requested_at = ?, executed_at = ?, finished_at = ?, spent = ?, error_type = ?, error = ?, hit_cache = ?
                WHERE id = UUID_TO_BIN(?) AND status = ?
            `, [
                answerValue, revisedTitle, notClear, assumption, combinedTitle, status, recommended, sqlCanAnswer,
                querySQL, persistedQueryHash, enginesValue, planValue, resultValue, chartValue, recommendedQuestionsValue,
                queueName, queueJobId, requestedAtValue, executedAtValue, finishedAtValue, spent, errorType, error, question.hitCache, id, expected
            ]);

            if (rs.affectedRows !== 1) {
                throw new QuestionStateChanged();
            }
        });
    }

    private async saveQuestionResult(questionId: string, sql: string, questionResult: QuestionQueryResult) {
        const { result, executedAt, finishedAt, spent } = questionResult;
        const [rs] = await this.tidb.query<ResultSetHeader>(`
            UPDATE explorer_questions
            SET status = ?, result = ?, answer_summary = NULL, query_hash = ?, executed_at = ?, finished_at = ?, spent = ?, hit_cache = ?
            WHERE id = UUID_TO_BIN(?) AND status = ?
        `, [
            QuestionStatus.Success,
            JSON.stringify(result),
            this.getQueryHash(sql),
            executedAt.toSQL(),
            finishedAt.toSQL(),
            spent,
            false,
            questionId, QuestionStatus.Running
        ]);
        if (rs.affectedRows !== 1) {
            throw new QuestionStateChanged();
        }
    }

    private async saveQuestionError(
      questionId: string, errorType: QuestionFeedbackType, message: string, expected: QuestionStatus
    ) {
        const [rs] = await this.tidb.query<ResultSetHeader>(`
            UPDATE explorer_questions SET status = ?, error_type = ?, error = ? WHERE id = UUID_TO_BIN(?) AND status = ?
        `, [QuestionStatus.Error, errorType, message, questionId, expected]);
        if (rs.affectedRows !== 1) {
            throw new QuestionStateChanged();
        }
    }

    private hasCurrentResultPolicy(row: {result?: unknown; answerSummary?: unknown; status?: string; queryHash?: string; querySQL?: string}): boolean {
        if (row.status !== QuestionStatus.Success && !row.result && !row.answerSummary) return true;
        if (typeof row.querySQL !== 'string') return false;
        if (row.queryHash === this.getQueryHash(row.querySQL)) return true;
        if (row.queryHash !== this.getQueryHash(row.querySQL, 'v2')) return false;

        // An older worker used the same account policy but could read the base profile table.
        // Keep unrelated saved answers only when the parser can identify all their data sources.
        try {
            const {tables} = describeSQL(row.querySQL);
            return !tables.includes('github_users') && !tables.includes(PUBLIC_USER_VIEW);
        } catch (error) {
            if (error instanceof SQLPolicyError) return false;
            throw error;
        }
    }

    async getQuestionById(questionId: string): Promise<Question | null> {
        const [rows] = await this.tidb.query<any[]>(`
            SELECT
                BIN_TO_UUID(id) AS id, hash, user_id AS userId, status, title, answer, revised_title AS revisedTitle, not_clear AS notClear, 
                assumption, combined_title AS combinedTitle, sql_can_answer AS sqlCanAnswer, query_sql AS querySQL, query_hash AS queryHash, engines, plan,
                queue_name AS queueName, queue_job_id AS queueJobId, recommended_questions AS recommendedQuestions, 
                result, chart, answer_summary AS answerSummary, recommended, hit_cache AS hitCache,
                batch_job_id AS batchJobId, need_review AS needReview,
                created_at AS createdAt, requested_at AS requestedAt, executed_at AS executedAt, finished_at AS finishedAt, 
                spent, error_type AS errorType, error
            FROM explorer_questions
            WHERE id = UUID_TO_BIN(?)
        `, [questionId]);
        if (rows.length !== 1 || !this.hasCurrentResultPolicy(rows[0])) {
            return null;
        }
        return this.mapRecordToQuestion(rows[0]);
    }

    async getQuestionByIdOrError(questionId: string): Promise<Question> {
        const question = await this.getQuestionById(questionId);
        if (question === null) {
            throw new APIError(404, 'Question not found.');
        }
        return question;
    }

    async getLatestQuestionByHash(questionHash: string, ttl: number, userId: number): Promise<Question | null> {
        const [rows] = await this.tidb.query<any[]>(`
            SELECT
                BIN_TO_UUID(id) AS id, hash, user_id AS userId, status, title, answer, revised_title AS revisedTitle, not_clear AS notClear,
                assumption, combined_title AS combinedTitle, sql_can_answer AS sqlCanAnswer, query_sql AS querySQL, query_hash AS queryHash, engines, plan,
                queue_name AS queueName, queue_job_id AS queueJobId, recommended_questions AS recommendedQuestions,
                result, chart, answer_summary AS answerSummary, recommended, hit_cache AS hitCache,
                created_at AS createdAt, requested_at AS requestedAt, executed_at AS executedAt, finished_at AS finishedAt,
                spent, error_type AS errorType, error
            FROM explorer_questions
            WHERE
                hash = ?
                AND user_id = ?
                AND status IN (?)
                AND created_at > DATE_SUB(NOW(), INTERVAL ? SECOND)
            ORDER BY created_at DESC
            LIMIT 1
        `, [questionHash, userId, QuestionStatus.Success, ttl]);
        if (rows.length !== 1 || !this.hasCurrentResultPolicy(rows[0])) {
            return null;
        }
        return this.mapRecordToQuestion(rows[0]);
    }

    private async getRecommendedIdsForTitle(conn: Connection, question: Question): Promise<string[]> {
        const title = this.normalizeQuestion(question.title);
        const hashes = [this.getQuestionHash(title), this.legacyQuestionHash(title), question.hash];
        const [rows] = await conn.query<any[]>(`
            SELECT BIN_TO_UUID(id) AS id, title FROM explorer_questions
            WHERE hash IN (?) AND recommended = 1
        `, [hashes]);
        return rows.filter(row => this.normalizeQuestion(row.title) === title).map(row => row.id);
    }

    async getCachedSQLResult(queryHash: string, sql: string, userId: number, ttl: number): Promise<QuestionQueryResultWithChart | null> {
        if (queryHash !== this.getQueryHash(sql)) return null;
        const [rows] = await this.tidb.query<any[]>(`
            SELECT result, chart, spent, executed_at AS executedAt, finished_at AS finishedAt
            FROM explorer_questions
            WHERE query_hash = ? AND user_id = ? AND BINARY query_sql = BINARY ?
                AND status = ? AND created_at > DATE_SUB(NOW(), INTERVAL ? SECOND)
            ORDER BY created_at DESC
            LIMIT 1
        `, [queryHash, userId, sql, QuestionStatus.Success, ttl]);
        if (!rows.length) return null;
        const row = rows[0];
        return {
            result: row.result,
            chart: row.chart,
            spent: row.spent,
            executedAt: DateTime.fromJSDate(row.executedAt),
            finishedAt: DateTime.fromJSDate(row.finishedAt),
        };
    }

    private async getUserPastHourQuestionsWithLock(conn: Connection, userId: number, limit: number): Promise<HourlyQuestionRow[]> {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EXPLORER_HOURLY_QUESTIONS) {
            throw new APIError(500, 'Invalid Explorer hourly quota configuration.');
        }
        const [rows] = await conn.query<HourlyQuestionRow[]>(`
            SELECT TIMESTAMPDIFF(SECOND, NOW(), created_at + INTERVAL 1 HOUR) AS retrySeconds
            FROM explorer_questions
            WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            FOR UPDATE
        `, [userId, limit]);
        return rows;
    }

    mapRecordToQuestion(row: any): Question {
        return {
            ...row,
            sqlCanAnswer: row.sqlCanAnswer === 1,
            recommended: row.recommended === 1,
            needReview: row.needReview === 1,
            hitCache: row.hitCache === 1,
            createdAt: row.createdAt instanceof Date ? DateTime.fromJSDate(row.createdAt) : undefined,
            requestedAt: row.createdAt instanceof Date ? DateTime.fromJSDate(row.requestedAt) : undefined,
            executedAt: row.createdAt instanceof Date ? DateTime.fromJSDate(row.executedAt) : undefined,
            finishedAt: row.createdAt instanceof Date ? DateTime.fromJSDate(row.finishedAt) : undefined,
        }
    }

    async countPrecedingQuestions(questionId: string, conn?: Connection): Promise<number> {
        const connection = conn || this.tidb;
        const [rows] = await connection.query<any[]>(`
            SELECT COUNT(*) AS count
            FROM explorer_questions eq
            WHERE
                status IN (?)
                AND created_at < (SELECT created_at FROM explorer_questions WHERE id = UUID_TO_BIN(?))
                AND queue_name = (SELECT queue_name FROM explorer_questions WHERE id = UUID_TO_BIN(?))
        `, [[QuestionStatus.Running, QuestionStatus.Waiting], questionId, questionId]);
        return rows[0].count;
    }

    // Resolve questions.

    async resolveQuestion(job: Job, question: Question): Promise<QuestionQueryResult> {
        const { id: questionId, querySQL } = question;
        try {
            const questionResult = await this.executeQuery(questionId, querySQL!);

            await this.saveQuestionResult(questionId, querySQL!, questionResult);

            // Check chart if match the result.
            if (!this.checkChart(question.chart, questionResult.result)) {
                await this.addSystemQuestionFeedback(questionId, QuestionFeedbackType.ErrorValidateChart, JSON.stringify(question.chart));
            }

            // Check if the result is empty.
            const hasQueryResult = Array.isArray(questionResult.result.rows) && questionResult.result.rows.length > 0;
            if (!hasQueryResult) {
                await this.addSystemQuestionFeedback(questionId, QuestionFeedbackType.ErrorEmptyResult, JSON.stringify(questionResult.result));
            }

            return questionResult;
        } catch (err: any) {
            if (err instanceof QuestionStateChanged) throw err;
            const known = err instanceof ExplorerResolveQuestionError;
            const type = known ? err.feedbackType : QuestionFeedbackType.ErrorUnknown;
            const message = known ? err.message : 'Failed to resolve question, please try again later.';
            await this.saveQuestionError(questionId, type, message, QuestionStatus.Running);
            await this.addSystemQuestionFeedback(questionId, type, JSON.stringify(known ? err.feedbackPayload : {message: err.message}));
            throw err;
        }
    }

    private async executeQuery(questionId: string, querySQL: string): Promise<QuestionQueryResult> {
        const executedAt = DateTime.now();
        await this.markQuestionRunning(questionId, executedAt);
        try {
            this.logger.info('⏳ Start query executing for question <%s>, start: %s', questionId, executedAt.toISO());

            const markedSQL = `/* questionId: ${questionId} */ ${querySQL}`;
            const res = await withConnection(this.playgroundQueryExecutor.pool, async (conn: PoolConnection) => {
                // Get Connection ID (cast int64 to char).
                const result = await conn.query('SELECT CAST(CONNECTION_ID() AS CHAR) AS connectionId;');
                const connections = result[0] as { connectionId: string }[];
                const connectionId = connections[0].connectionId;

                try {
                    return await this.playgroundQueryExecutor.executeWithConn(conn, 'explorer-sql', {
                        sql: markedSQL,
                        timeout: this.options.querySQLTimeout
                    }) as [any[], any[]];
                } catch (err: any) {
                    // If the query times out, the connection is terminated by the KILL command,
                    // preventing the heavy query from continuing.
                    if (err.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
                        try {
                            await this.tidb.query(`KILL ${connectionId};`);
                            conn.destroy();
                            this.logger.info(`Killed the connection: ${connectionId}`);
                        } catch (err2) {
                            this.logger.error({questionId}, 'Failed to terminate timed-out query');
                        }
                    }
                    throw err;
                }
            });
            const [rows, fields] = res!;
            const finishedAt = DateTime.now();
            const spent = finishedAt.diff(executedAt).as("seconds");
            this.logger.info(
              '✅ Finished query executing for question <%s>, start: %s, end: %s, cost: %d s',
              questionId, executedAt.toISO(), finishedAt.toISO(), spent
            );

            return {
                result: {
                    fields,
                    rows
                },
                executedAt,
                finishedAt,
                spent,
            }
        } catch (err: any) {
            if (err.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
                throw new ExplorerResolveQuestionError(err.sqlMessage || err.message, QuestionFeedbackType.ErrorQueryTimeout,{
                    querySQL,
                    message: err.message
                });
            } else if (err.sqlMessage) {
                throw new ExplorerResolveQuestionError(err.sqlMessage, QuestionFeedbackType.ErrorQueryExecute,{
                    querySQL,
                    sqlMessage: err.sqlMessage,
                    message: err.message
                });
            } else {
                throw new ExplorerResolveQuestionError(err.message, QuestionFeedbackType.ErrorQueryExecute,{
                    querySQL,
                    message: err.message
                });
            }
        }
    }

    private checkChart(chart: RecommendedChart | undefined | null, result: QuestionSQLResult): boolean {
        if (chart === null || chart === undefined) {
            return false;
        }

        const columnNames = result.fields.map((f) => f.name);

        switch (chart.chartName) {
            case ChartNames.TABLE:
                const table: Table = chart as any;
                if (Array.isArray(table.columns) && table.columns.length > 0) {
                    return table.columns.every((column) => this.isValidColumn(column, columnNames));
                } else {
                    return false;
                }
            case ChartNames.NUMBER_CARD:
                const numberCard: NumberCard = chart as any;

                // Notice: the label column is optional.
                if (numberCard.label && !this.isValidColumn(numberCard.label, columnNames)) {
                    return false;
                }

                return this.isValidColumn(numberCard.value, columnNames);
            case ChartNames.BAR_CHART:
                const barChart: BarChart = chart as any;

                if (!this.isValidColumn(barChart.x, columnNames)) {
                    return false;
                }

                if (Array.isArray(barChart.y) && barChart.y.length > 0) {
                    return barChart.y.every((column) => this.isValidColumn(column, columnNames));
                } else if (typeof barChart.y === 'string') {
                    return this.isValidColumn(barChart.y, columnNames);
                } else {
                    return false;
                }
            case ChartNames.LINE_CHART:
                const lineChart: LineChart = chart as any;

                if (!this.isValidColumn(lineChart.x, columnNames)) {
                    return false;
                }

                if (Array.isArray(lineChart.y) && lineChart.y.length > 0) {
                    return lineChart.y.every((column) => this.isValidColumn(column, columnNames));
                } else if (typeof lineChart.y === 'string') {
                    return this.isValidColumn(lineChart.y, columnNames);
                } else {
                    return false;
                }
            case ChartNames.PIE_CHART:
                const pieChart: PieChart = chart as any;
                return this.isValidColumn(pieChart.label, columnNames) && this.isValidColumn(pieChart.value, columnNames);
            case ChartNames.MAP_CHART:
                const mapChart: MapChart = chart as any;
                return this.isValidColumn(mapChart.country_code, columnNames) && this.isValidColumn(mapChart.value, columnNames);
            case ChartNames.PERSONAL_CARD:
                const personalCard: PersonalCard = chart as any;
                return this.isValidColumn(personalCard.user_login, columnNames);
            case ChartNames.REPO_CARD:
                const repoCard: RepoCard = chart as any;
                return this.isValidColumn(repoCard.repo_name, columnNames);
            default:
                return false;
        }
    }

    private isValidColumn(column: any, columns: string[]): boolean {
        return typeof column === 'string' && columns.includes(column);
    }

    // Error handling.

    wrapperTheErrorMessage(message?: string | null): string {
        if (typeof message !== 'string') {
            return '';
        }

        if (message.includes('denied for user')) {
            message = 'Failed to execute SQL: commend access denied';
        } else if (message.includes('connect ECONNREFUSED')) {
            message = 'Failed to connect database, please try again later.';
        } else if (message.includes('rpc error: code = Unavailable')) {
            message= 'Failed to execute SQL, some of TiFlash nodes are unavailable, please try again later.';
        }

        return message;
    }

    // Recommend questions.

    async getTags(): Promise<QuestionTag[]> {
        const [rows] = await this.tidb.query<any[]>(`
            SELECT id, label, color, sort, created_at AS createdAt
            FROM explorer_question_tags eqt
            ORDER BY eqt.sort
        `);
        return this.mapQuestionTags(rows);
    }

    async getQuestionTags(conn: Connection, questionId: string): Promise<QuestionTag[]> {
        const [rows] = await conn.query<any[]>(`
            SELECT id, label, color, sort, created_at AS createdAt
            FROM explorer_question_tags eqt
            JOIN explorer_question_tag_rel eqtr ON eqtr.tag_id = eqt.id
            WHERE eqtr.question_id = UUID_TO_BIN(?)
        `, [questionId]);
        return this.mapQuestionTags(rows);
    }

    mapQuestionTags(rows: any[]): QuestionTag[] {
        return rows.map((r) => {
            return {
                ...r,
                createdAt: r.createdAt instanceof Date ? DateTime.fromJSDate(r.createdAt) : null,
            }
        });
    }

    async setQuestionTags(conn: Connection, questionId: string, newTagIds: number[]): Promise<void> {
      try {
        // Got existed tags.
        const existedTags = await this.getQuestionTags(conn, questionId);
        const existedTagIds = existedTags.map((t) => t.id);

        // Remove tags didn't exist in newTagIds.
        const needRemoveTagIds = existedTagIds.filter((id) => !newTagIds.includes(id));
        if (Array.isArray(needRemoveTagIds) && needRemoveTagIds.length > 0) {
          await conn.query(`
              DELETE
              FROM explorer_question_tag_rel eqtr
              WHERE eqtr.question_id = UUID_TO_BIN(?)
                AND eqtr.tag_id IN (?)
          `, [questionId, needRemoveTagIds]);
        }

        // Add tags didn't exist in existedTagIds.
        const needAddTags = newTagIds.filter((id) => !existedTagIds.includes(id));
        if (Array.isArray(needAddTags) && needAddTags.length > 0) {
          await conn.query(`
              INSERT INTO explorer_question_tag_rel (question_id, tag_id)
              VALUES ${needAddTags.map(() => '(UUID_TO_BIN(?), ?)').join(',')}
          `, needAddTags.map((id) => {
            return [questionId, id];
          }).flat());
        }
      } catch (err: any) {
        const message = 'Failed to set question tags.';
        this.logger.error({
          questionId: questionId,
          tagCount: newTagIds.length,
        }, message);
        throw new ExplorerSetQuestionTagsError(500, message, err);
      }
    }

    // Recommend questions.

    async getRecommendQuestionsByRandom(n: number, aiGenerated?: boolean): Promise<RecommendQuestion[]> {
        let questions = [];
        try {
            if (aiGenerated !== undefined) {
                [questions] = await this.tidb.query<any[]>(`
                SELECT hash, title, ai_generated AS aiGenerated, BIN_TO_UUID(question_id) AS questionId, created_at AS createdAt
                FROM explorer_recommend_questions erq
                WHERE ai_generated = ?
                ORDER BY RAND()
                LIMIT ?
            `, [aiGenerated, n]);
            } else {
                [questions] = await this.tidb.query<any[]>(`
                SELECT hash, title, ai_generated AS aiGenerated, BIN_TO_UUID(question_id) AS questionId, created_at AS createdAt
                FROM explorer_recommend_questions erq
                ORDER BY RAND()
                LIMIT ?
            `, [n]);
            }
        } catch (err: any) {
            this.logger.error('Failed to get recommended questions');
        }

        return this.mapToRecommendQuestions(questions);
    }

    async getRecommendQuestionsByTag(n: number = 40, tagId: number | null = null): Promise<RecommendQuestion[]> {
        let questions: any[];
        if (tagId) {
            [questions] = await this.tidb.query<any[]>(`
                SELECT eq.hash, eq.title, false AS aiGenerated, BIN_TO_UUID(eq.id) AS questionId, eq.created_at AS createdAt
                FROM explorer_questions eq
                JOIN explorer_question_tag_rel eqtr ON eqtr.question_id = eq.id
                WHERE
                    recommended = 1
                    AND tag_id = ?
                ORDER BY RAND()
                LIMIT ?
            `, [tagId, n])
        } else {
            [questions] = await this.tidb.query<any[]>(`
                SELECT eq.hash, eq.title, false AS aiGenerated, BIN_TO_UUID(eq.id) AS questionId, eq.created_at AS createdAt
                FROM explorer_questions eq
                WHERE
                    recommended = 1
                ORDER BY RAND()
                LIMIT ?
            `, [n])
        }

        const questionIds = questions.map((q) => q.questionId);
        if (questionIds.length > 0) {
            const [questionTags] = await this.tidb.query<any[]>(`
                SELECT BIN_TO_UUID(question_id) AS questionId, eqt.id, eqt.label, eqt.color
                FROM explorer_question_tag_rel eqtr
                JOIN explorer_question_tags eqt ON eqt.id = eqtr.tag_id
                WHERE question_id IN (${
                  questionIds.map((id) => `UUID_TO_BIN('${id}')`).join(',')
                })
            `);

            questions.forEach((q) => {
                q.tags = questionTags.filter((qt) => qt.questionId === q.questionId).map((qt) => {
                    return {
                        id: qt.id,
                        label: qt.label,
                        color: qt.color,
                    }
                });
            });
        }

        return this.mapToRecommendQuestions(questions);
    }

    async mapToRecommendQuestions(rows: any[]): Promise<RecommendQuestion[]> {
        return rows.map((row) => ({
            hash: row.hash,
            title: row.title,
            aiGenerated: row.aiGenerated === 1,
            questionId: row.questionId,
            createdAt: DateTime.fromJSDate(row.createdAt),
            tags: row.tags || [],
        }));
    }

    async saveRecommendQuestions(questions: RecommendQuestion[]): Promise<void> {
        const entries = questions.filter(q => q.title !== '').map(q => ({
            title: q.title,
            aiGenerated: q.aiGenerated || false,
            key: this.getQuestionHash(q.title),
            candidates: [q.hash, this.legacyQuestionHash(q.title)].filter(Boolean),
        }));
        if (entries.length === 0) return;
        const candidates = [...new Set(entries.flatMap(q => [q.key, ...q.candidates]))];
        const [rows] = await this.tidb.query<any[]>(
            'SELECT hash, title FROM explorer_recommend_questions WHERE hash IN (?)', [candidates],
        );
        const storedTitles = new Map<string, string>(rows.map(row => [row.hash, row.title]));
        const values = entries.map(({key, title, candidates, aiGenerated}) => {
            const existing = [key, ...candidates].find(hash => storedTitles.get(hash) === title);
            return [existing ?? key, title, aiGenerated];
        });
        await this.tidb.query(`
            INSERT INTO explorer_recommend_questions(hash, title, ai_generated) VALUES ?
            ON DUPLICATE KEY UPDATE ai_generated = IF(BINARY title = BINARY VALUES(title), VALUES(ai_generated), ai_generated)
        `, [values]);
    }

    private requireVerifiedOperator(audit: {userId: number; requestId: string}) {
        if (!audit || !Number.isSafeInteger(audit.userId) || audit.userId <= 0 || !audit.requestId) {
            throw new APIError(401, 'A verified operator identity is required.');
        }
    }

    private async auditPrivilegedOperation(action: string, resource: string, audit: {userId: number; requestId: string}, run: () => Promise<void>, changes?: {tagIds: number[]}): Promise<void> {
        this.requireVerifiedOperator(audit);
        const record = {event: 'explorer_privileged_operation', actor: `user:${audit.userId}`, userId: audit.userId,
            requestId: audit.requestId, action, resource, ...changes};
        this.logger.info({...record, outcome: 'started'});
        try {
            await run();
            this.logger.info({...record, outcome: 'completed'});
        } catch (error) {
            this.logger.error({...record, outcome: 'failed'});
            throw error;
        }
    }

    async recommendQuestion(questionId: string, audit: {userId: number; requestId: string}): Promise<void> {
        return this.auditPrivilegedOperation('recommend', `question:${questionId}`, audit, () => this.recommendQuestionInternal(questionId));
    }

    async cancelRecommendQuestion(questionId: string, audit: {userId: number; requestId: string}): Promise<void> {
        return this.auditPrivilegedOperation('cancel_recommendation', `question:${questionId}`, audit, () => this.cancelRecommendQuestionInternal(questionId));
    }

    async updateQuestionTags(questionId: string, tagIds: number[], audit: {userId: number; requestId: string}): Promise<void> {
        if (!Array.isArray(tagIds) || tagIds.length > 100 || tagIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
            throw new APIError(400, 'Invalid tag IDs.');
        }
        return this.auditPrivilegedOperation('replace_tags', `question:${questionId}`, audit, async () => {
            await withTransaction(this.tidb, conn => this.setQuestionTags(conn, questionId, tagIds));
        }, {tagIds});
    }

    async refreshRecommendQuestions(audit: {userId: number; requestId: string}) {
        this.requireVerifiedOperator(audit);
        const admission = await this.refreshBudget.start(randomUUID());
        if (admission.status !== 'started') return admission;

        const {batchJobId} = admission;
        const completion = this.auditPrivilegedOperation('refresh_recommendations', 'all_recommended_questions', audit, async () => {
            // Keep a live, slow preparation exclusive; a terminated API process stops renewing.
            const heartbeat = setInterval(() => {
                void this.refreshBudget.update(batchJobId, 'renew').catch(() => {
                    this.logger.error({event: 'explorer_refresh_lease_unavailable', batchJobId});
                });
            }, 5 * 60_000);
            heartbeat.unref();
            try {
                await this.refreshRecommendQuestionsInternal(batchJobId, audit);
            } catch (error) {
                await this.refreshBudget.update(batchJobId, 'failed');
                throw error;
            } finally {
                clearInterval(heartbeat);
            }
            await this.refreshBudget.update(batchJobId, 'completed');
        });
        return {...admission, completion};
    }

    private async recommendQuestionInternal(questionId: string): Promise<void> {
        const question = await this.getQuestionByIdOrError(questionId);

        await withTransaction(this.tidb, async (conn) => {
          const hash = question?.hash;
          if (!hash) {
            throw new ExplorerRecommendQuestionError(401, 'Question hash is empty.');
          }

          const oldQuestionIds = await this.getRecommendedIdsForTitle(conn, question);
          let oldTagIds: number[] = [];
          if (oldQuestionIds.length > 0) {
            // Get the old question tags.
            const [oldTagRows] = await conn.query<any[]>(`
              SELECT DISTINCT eqtr.tag_id AS tagId
              FROM explorer_question_tag_rel eqtr
              JOIN explorer_questions eq ON eq.id = eqtr.question_id
              WHERE
                eq.recommended = 1
                AND eqtr.question_id IN (${oldQuestionIds.map(() => `UUID_TO_BIN(?)`).join(',')})
            `, oldQuestionIds);
            oldTagIds = oldTagRows.map((row) => row.tagId);
            this.logger.info({questionId, hash, oldTagIds}, 'Get %d old question tags.', oldTagIds.length);

            // Unrecommended the old questions.
            const [rs] = await conn.query<ResultSetHeader>(`
              UPDATE explorer_questions eq
              SET recommended = 0
              WHERE
                recommended = 1
                AND eq.id IN (${oldQuestionIds.map(() => `UUID_TO_BIN(?)`).join(',')})
            `, oldQuestionIds);
            this.logger.info({questionId, hash}, 'Unrecommended the %d / %d old questions.', rs.affectedRows, oldQuestionIds.length);
          }

          // Recommended the new question.
          await conn.query(`
                UPDATE explorer_questions eq
                SET recommended = 1
                WHERE eq.id = UUID_TO_BIN(?)
            `, [questionId]);
          this.logger.info({questionId}, 'Recommended the new question.');

          // Migration the question tags.
          const questionTags = await this.getQuestionTags(conn, questionId);
          const existedTagIds = questionTags.map((qt) => qt.id);
          if (existedTagIds.length === 0 && oldTagIds.length > 0) {
            await this.setQuestionTags(conn, questionId, oldTagIds);
            this.logger.info({questionId, oldTagIds}, 'Migration the question tags.');
          }
        }, {
          onError: (con, err) => {
            if (err instanceof ExplorerRecommendQuestionError) {
              throw err;
            } else {
              const message = `Failed to recommended question.`;
              this.logger.error({questionId}, message);
              throw new ExplorerRecommendQuestionError(500, message, err);
            }
          }
        });
    }

    private async cancelRecommendQuestionInternal(questionId: string): Promise<void> {
        await withConnection(this.tidb, async (conn) => {
          const question = await this.getQuestionByIdOrError(questionId);
          await conn.query(`
              UPDATE explorer_questions eq
              SET recommended = 0
              WHERE eq.id = UUID_TO_BIN(?)
          `, question.id);
        }, {
          onError: (con, err) => {
            if (err instanceof APIError) {
              throw new ExplorerCancelRecommendQuestionError(err.statusCode, err.message, err.cause);
            } else {
              const message = `Failed to cancel recommended question.`;
              this.logger.error({questionId}, message);
              throw new ExplorerCancelRecommendQuestionError(500, message, err);
            }
          }
        });
    }

    private async refreshRecommendQuestionsInternal(batchJobId: string, audit: {userId: number; requestId: string}) {
        const [questions] = await this.tidb.query<(RowDataPacket & {questionId: string; title: string})[]>(
            'SELECT BIN_TO_UUID(id) AS questionId, title FROM explorer_questions WHERE recommended = 1 ORDER BY RAND() LIMIT ?',
            [REFRESH_LIMIT],
        );
        let failed = 0;
        for (const oldQuestion of questions) {
            const record = {event: 'explorer_privileged_refresh', actor: `user:${audit.userId}`, requestId: audit.requestId,
                batchJobId, questionId: oldQuestion.questionId};
            try {
                const question = await this.createSubmittedQuestion(SYSTEM_USER_ID, oldQuestion.title, true, batchJobId);
                try {
                    await this.refreshBudget.update(batchJobId, 'renew');
                } catch (error) {
                    await this.saveQuestionError(question.id, QuestionFeedbackType.ErrorUnknown, 'Refresh reservation unavailable.', QuestionStatus.New);
                    throw error;
                }
                await this.prepareQuestion(question);
                this.logger.info({...record, newQuestionId: question.id, outcome: 'submitted'});
            } catch {
                failed++;
                this.logger.error({...record, outcome: 'failed'});
            }
        }
        this.logger.info({event: 'explorer_privileged_batch', actor: `user:${audit.userId}`, requestId: audit.requestId,
            batchJobId, total: questions.length, failed, outcome: failed ? 'failed' : 'completed'});
        if (failed) throw new Error('Some recommended questions could not be refreshed.');
    }

    // Question feedback.

    async addSystemQuestionFeedback(questionId: string, feedbackType: QuestionFeedbackType, feedbackContent?: string) {
        await withConnection(this.tidb, async (conn) => {
          await this.addQuestionFeedback(conn, {
            userId: SYSTEM_USER_ID,
            questionId,
            satisfied: false,
            feedbackType,
            feedbackContent,
          });
        });
    }

    private async lockFeedbackQuestion(conn: Connection, userId: number, questionId: string) {
        const [rows] = await conn.query<any[]>(`
            SELECT 1 FROM explorer_questions q WHERE ${readableFeedbackQuestion} FOR UPDATE
        `, [questionId, userId]);
        if (!rows.length) throw new APIError(404, 'Question not found');
    }

    async cancelUserQuestionFeedback(userId: number, questionId: string, satisfied: boolean) {
        await withTransaction(this.tidb, async conn => {
            await this.lockFeedbackQuestion(conn, userId, questionId);
            const [rs] = await conn.query<ResultSetHeader>(`
                DELETE FROM explorer_question_feedbacks
                WHERE question_id = UUID_TO_BIN(?) AND user_id = ? AND satisfied = ?
                LIMIT 1
            `, [questionId, userId, satisfied]);
            if (rs.affectedRows !== 1) throw new APIError(500, 'Failed to cancel the question feedback.');
        });
    }

    async replaceUserQuestionFeedback(userId: number, questionId: string, satisfied: boolean, feedbackContent: string) {
        await withTransaction(this.tidb, async conn => {
            await this.lockFeedbackQuestion(conn, userId, questionId);
            await conn.query(`
                DELETE FROM explorer_question_feedbacks
                WHERE user_id = ? AND question_id = UUID_TO_BIN(?)
            `, [userId, questionId]);
            await this.addQuestionFeedback(conn, {
                userId, questionId, satisfied, feedbackContent,
                feedbackType: satisfied ? QuestionFeedbackType.AnswerSatisfied : QuestionFeedbackType.AnswerUnsatisfied,
            });
        });
    }

    async getUserQuestionFeedbacks(userId: number, questionId: string): Promise<QuestionFeedback[]> {
        const [rows] = await this.tidb.query<any[]>(`
            SELECT f.id, f.user_id AS userId, BIN_TO_UUID(f.question_id) AS questionId,
                   f.satisfied, f.feedback_type AS feedbackType, f.feedback_content AS feedbackContent,
                   f.created_at AS createdAt
            FROM explorer_questions q
            LEFT JOIN explorer_question_feedbacks f ON f.question_id = q.id AND f.user_id = ?
            WHERE ${readableFeedbackQuestion}
        `, [userId, questionId, userId]);
        if (!rows.length) throw new APIError(404, 'Question not found');
        return rows[0].id === null ? [] : rows;
    }

    async addQuestionFeedback(conn: Connection, feedback: Omit<QuestionFeedback, "id" | "createdAt">) {
        const { userId = 0, questionId, satisfied = false, feedbackType, feedbackContent = null } = feedback;
        const [rs] = await conn.query<ResultSetHeader>(`
            INSERT INTO explorer_question_feedbacks(user_id, question_id, satisfied, feedback_type, feedback_content)
            VALUES (?, UUID_TO_BIN(?), ?, ?, ?)
        `, [userId, questionId, satisfied, feedbackType, feedbackContent]);
        if (rs.affectedRows !== 1) {
            throw new APIError(500, 'Failed to add the question feedback.');
        }
    }

    async hasExtendedModelQuota(userId: number): Promise<boolean> {
        return hasExplorerPermission(this.tidb, userId, 'extended_model_quota');
    }

    async requireQuestionCuration(userId: number) {
        const canCurate = await hasExplorerPermission(this.tidb, userId, 'curate_questions');
        if (!canCurate) {
            throw new APIError(403, 'Has no permission to do this operation.');
        }
    }
}
