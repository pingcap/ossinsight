import {isGitHubOwner, isGitHubRepository} from '@ossinsight/types';
import {MySQLPromisePool} from "@fastify/mysql";
import {createRepositoryVisibilityFilter, RepositoryOwner} from '../../../utils/repository-visibility';
import {ResultSetHeader} from "mysql2";
import fp from "fastify-plugin";
import {APIError} from "../../../utils/error";
import {Connection, RowDataPacket} from "mysql2/promise";
import {withTransaction} from "../../../utils/db";

declare module 'fastify' {
    interface FastifyInstance {
        repoService: RepoService;
    }
}

export default fp(async (app) => {
    app.decorate('repoService', new RepoService(app.mysql));
}, {
    name: '@ossinsight/repo-service',
    dependencies: [
        '@ossinsight/tidb'
    ]
});

export interface SubscribedRepo extends RowDataPacket{
    userId: number;
    repoId: number;
    repoName: string;
    subscribed: boolean;
    subscribedAt: Date;
}

export interface RepoOnlyId extends RowDataPacket {
    repoId: number;
}

export class RepoService {

    private readonly visibleRepo = createRepositoryVisibilityFilter();

    constructor(readonly tidb: MySQLPromisePool) {}

    // Add repo into subscribed repo list.
    async subscribeRepo(userId: number, owner: string, repo: string): Promise<void> {
        await withTransaction(this.tidb, async conn => {
            const repoId = await this.getRepoId(owner, repo, conn);
            const [rs] = await conn.query<ResultSetHeader>(`
                INSERT INTO sys_subscribed_repos (user_id, repo_id) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE subscribed_at = CURRENT_TIMESTAMP(), subscribed = true;
            `, [userId, repoId]);

            // Notice: With ON DUPLICATE KEY UPDATE, the affected-rows value per row is 1 if the row is inserted as a
            // new row, 2 if an existing row is updated, and 0 if an existing row is set to its current values.
            // Reference: https://dev.mysql.com/doc/refman/8.0/en/insert-on-duplicate.html
            if (rs.affectedRows !== 2 && rs.affectedRows !== 1) {
                throw new APIError(500, `Failed to subscribe repo ${owner}/${repo} for user ${userId}`);
            }
        });
    }

    // Mark repo as unsubscribed.
    async unsubscribeRepo(userId: number, owner: string, repo: string): Promise<void> {
        await withTransaction(this.tidb, async conn => {
            const repoId = await this.getRepoId(owner, repo, conn);
            const [rs] = await conn.query<ResultSetHeader>(`
                UPDATE sys_subscribed_repos
                SET subscribed = false
                WHERE user_id = ? AND repo_id = ? AND subscribed = true;
            `, [userId, repoId]);

            if (rs.affectedRows !== 1) {
                throw new APIError(409, `Repo ${owner}/${repo} has not been subscribed by user ${userId}`);
            }
        });
    }

    // Get repository id by owner and repo name.
    async getRepoId(owner: string, repo: string, conn?: Connection): Promise<number> {
        if (!isGitHubOwner(owner) || !isGitHubRepository(repo)) throw new APIError(400, 'Invalid GitHub repository.');
        const fullName = `${owner}/${repo}`;
        if (!this.visibleRepo(fullName, {})) {
            throw new APIError(404, `Repo ${fullName} not found`);
        }
        const [repos] = await (conn ?? this.tidb).query<(RepoOnlyId & RepositoryOwner & {repoName: string})[]>(`
            SELECT repo_id AS repoId, repo_name AS repoName, owner_id, owner_login
            FROM github_repos
            WHERE repo_name = ? AND is_deleted = 0
            LIMIT 1 ${conn ? 'FOR UPDATE' : ''};
        `, [fullName]);

        const match = repos[0];
        if (!match || !this.visibleRepo(match.repoName, match)) {
            throw new APIError(404, `Repo ${fullName} not found`);
        }
        return match.repoId;
    }

    // TODO: support pagination.
    async getUserSubscribedRepos(userId: number): Promise<SubscribedRepo[]> {
        const [rows] = await this.tidb.query<(SubscribedRepo & RepositoryOwner)[]>(`
            SELECT
                user_id AS userId,
                gr.repo_id AS repoId, gr.repo_name AS repoName, gr.owner_id, gr.owner_login,
                subscribed, subscribed_at AS subscribedAt
            FROM sys_subscribed_repos swr
            LEFT JOIN github_repos gr ON swr.repo_id = gr.repo_id
            WHERE user_id = ? AND subscribed = true
            ORDER BY subscribed_at DESC;
        `, [userId]);
        return rows.filter(row => this.visibleRepo(row.repoName, row))
            .map(({owner_id, owner_login, ...row}) => ({...row, subscribed: Boolean(row.subscribed)}));
    }

}
