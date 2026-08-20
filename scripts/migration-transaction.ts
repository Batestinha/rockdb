const transactionStatementPatterns = [
  /^\s*(?:BEGIN|COMMIT|ROLLBACK)(?:\s+(?:WORK|TRANSACTION))?\s*;\s*$/imu,
  /^\s*(?:START|SET)\s+TRANSACTION\b[^;]*;\s*$/imu,
  /^\s*(?:SAVEPOINT|RELEASE(?:\s+SAVEPOINT)?)\s+[^;]+;\s*$/imu,
  /^\s*(?:PREPARE\s+TRANSACTION|(?:COMMIT|ROLLBACK)\s+PREPARED)\s+[^;]+;\s*$/imu,
];

function containsTransactionControl(sql: string): boolean {
  return transactionStatementPatterns.some((pattern) => pattern.test(sql));
}

/**
 * Returns SQL that is safe to execute inside the migration runner's transaction.
 *
 * RockDB migration files never contain transaction control. The runner owns
 * one transaction per immutable migration.
 */
export function sqlForRunnerTransaction(version: string, sql: string): string {
  if (containsTransactionControl(sql)) {
    throw new Error(
      `migration ${version} contains transaction control; scripts/migrate.ts owns the transaction`,
    );
  }
  return sql;
}
