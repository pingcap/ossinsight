import { DateTime } from "luxon";
import type {RowDataPacket} from "mysql2/promise";
import {TiDBPlaygroundQueryExecutor} from "../../executor/query-executor/TiDBPlaygroundQueryExecutor";

export class SQLRunner {

    constructor(private readonly executor: TiDBPlaygroundQueryExecutor) {}
  
    async run(sql: string) {
        const start = DateTime.now();
        const [data, fields] = await this.executor.execute<RowDataPacket[]>('playground-sql', sql);
        const end = DateTime.now();

        return {
            requestedAt: start,
            finishedAt: end,
            spent: end.diff(start).as("seconds"),
            sql: sql,
            fields,
            data,
        };
    }

}
  