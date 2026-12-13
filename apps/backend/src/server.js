const app = require('./app');
const config = require('./config');
const connectDB = require('./db/connect');
const { startJobWorker } = require('./services/jobQueue.service');
const { startChannelScheduler } = require('./services/channelScheduler.service');
const { fillMissingStorefrontImages } = require('./services/storefrontImages.service');
const { applyPermissionRollouts } = require('./services/permissionRollout.service');

const startServer = async () => {
  await connectDB();
  await applyPermissionRollouts();
  const host = process.env.HOST || '0.0.0.0';
  // Listen before BullMQ workers so a Redis backlog cannot wedge /health on boot.
  await new Promise((resolve, reject) => {
    const server = app.listen(config.port, host, () => {
      console.log(`[SERVER] OMSKing backend listening on ${host}:${config.port}`);
      console.log(`[SERVER] Environment: ${config.nodeEnv}`);
      console.log(`[SERVER] Health: http://127.0.0.1:${config.port}/health`);
      console.log(`[SERVER] API:    http://127.0.0.1:${config.port}/api/v1`);
      resolve(server);
    });
    server.on('error', reject);
  });
  try {
    const queue = await startJobWorker();
    console.log(`[SERVER] Job queue: ${queue}`);
    await startChannelScheduler();
    fillMissingStorefrontImages().catch((err) => console.error(`[images] ${err.message}`));
  } catch (err) {
    console.error(`[SERVER] Background start failed: ${err.message}`);
  }
};

startServer();
