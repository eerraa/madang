/** The rows of a query. */
export const all = (sql: SqlStorage, query: string, ...args: SqlStorageValue[]): Record<string, SqlStorageValue>[] => sql.exec(query, ...args).toArray();
/** Its first row, if there is one. */
export const one = (sql: SqlStorage, query: string, ...args: SqlStorageValue[]): Record<string, SqlStorageValue> | undefined => all(sql, query, ...args)[0];
