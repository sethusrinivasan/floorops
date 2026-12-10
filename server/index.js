import { loadConfig } from './config/env.js';
import { createDynamoClients, ensureLocalTables } from './db/client.js';
import { DynamoRepository, MemoryRepository } from './db/repository.js';
import { createApp } from './app.js';

const config = loadConfig();

let repo;
if (config.storageMode === 'memory') {
  repo = new MemoryRepository();
} else {
  const { rawClient, docClient } = createDynamoClients(config);
  repo = new DynamoRepository(docClient, config);
  if (config.isLocalEmulator) {
    await ensureLocalTables(rawClient, config);
  }
}

const { app, floorService, metrics } = createApp({ config, repo });

// Pre-seed initial M=20 tables / N=200 capacity in background if absent
floorService.ensureInitialized().catch((err) => {
  metrics.log('ERROR', 'startup', 'Failed initial floor seed', { error: err.message });
});

// Listen immediately on HOST and PORT as required by @aws-amplifygen3/adapter-nodejs
const server = app.listen(config.port, config.host, () => {
  metrics.log('INFO', 'startup', `FloorOps listening on http://${config.host}:${config.port}`, {
    region: config.region,
    localEmulator: config.isLocalEmulator,
    serveStatic: config.serveStatic,
  });
});

export { app, server };
