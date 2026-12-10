/**
 * Environment configuration for FloorOps.
 * Supports both local standalone/Docker (DynamoDB Local) and AWS Amplify Gen 3 runtime.
 */
export function loadConfig(overrides = {}) {
  const port = Number(overrides.port ?? process.env.PORT ?? 3000);
  const host = overrides.host ?? process.env.HOST ?? '0.0.0.0';
  const region =
    overrides.region ??
    process.env.DDB_REGION ??
    process.env.AWS_REGION ??
    process.env.AWS_DEFAULT_REGION ??
    'us-east-2';

  const dynamodbEndpoint =
    overrides.dynamodbEndpoint ?? process.env.DYNAMODB_ENDPOINT ?? '';

  return {
    appName: 'FloorOps',
    port,
    host,
    region,
    dynamodbEndpoint,
    isLocalEmulator: Boolean(dynamodbEndpoint),
    storageMode: overrides.storageMode ?? process.env.FLOOROPS_STORAGE ?? 'dynamodb',
    tablesTable: overrides.tablesTable ?? process.env.DDB_TABLES_TABLE ?? 'floorops-tables',
    reservationsTable:
      overrides.reservationsTable ??
      process.env.DDB_RESERVATIONS_TABLE ??
      'floorops-reservations',
    stateTable: overrides.stateTable ?? process.env.DDB_STATE_TABLE ?? 'floorops-state',
    authSecret:
      overrides.authSecret ??
      process.env.FLOOROPS_AUTH_SECRET ??
      'floorops-local-dev-secret-change-in-prod',
    managerPasscode:
      overrides.managerPasscode ??
      process.env.FLOOROPS_MANAGER_PASSCODE ??
      'floorops-manager-2026',
    opsPasscode:
      overrides.opsPasscode ??
      process.env.FLOOROPS_OPS_PASSCODE ??
      'floorops-ops-2026',
    defaultCapacity: Number(overrides.defaultCapacity ?? process.env.FLOOROPS_DEFAULT_CAPACITY ?? 200),
    defaultTableCount: Number(overrides.defaultTableCount ?? process.env.FLOOROPS_DEFAULT_TABLES ?? 20),
    serveStatic: overrides.serveStatic ?? process.env.SERVE_STATIC === 'true',
    nodeEnv: process.env.NODE_ENV ?? 'development',
  };
}
