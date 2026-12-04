import {Pool, RowDataPacket} from 'mysql2/promise';

type ExplorerPermission = 'curate_questions' | 'extended_model_quota';

export async function hasExplorerPermission(
  pool: Pick<Pool, 'query'>, userId: number, permission: ExplorerPermission,
): Promise<boolean> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT 1 FROM explorer_user_permissions WHERE user_id = ? AND permission = ? LIMIT 1',
      [userId, permission],
    );
    return rows.length > 0;
  } catch (error) {
    if (error instanceof Error && 'code' in error &&
      (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_TABLEACCESS_DENIED_ERROR')) {
      // Before the grants table or its SELECT grant is installed, nobody has an elevated permission.
      return false;
    }
    throw error;
  }
}
