const mongoose = require('mongoose');
const config = require('../config');
const { assertTransactionSupport } = require('../lib/withTransaction');

// Mongoose defaults to 100 pooled connections; on the shared VPS that saturates the local mongod.
const MONGOOSE_OPTIONS = {
  maxPoolSize: 15,
  minPoolSize: 2,
  maxIdleTimeMS: 30000,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
};

const redactMongoUri = (uri) => String(uri || '').replace(/\/\/[^@/]*@/, '//***@');

const connectDB = async () => {
  try {
    await mongoose.connect(config.mongodbUri, MONGOOSE_OPTIONS);
    console.log(`[DB] Connected to MongoDB: ${redactMongoUri(config.mongodbUri)}`);
  } catch (err) {
    console.error('[DB] Connection failed:', err.message);
    process.exit(1);
  }
  try {
    await assertTransactionSupport();
  } catch {
    process.exit(1);
  }
};

module.exports = connectDB;
module.exports.MONGOOSE_OPTIONS = MONGOOSE_OPTIONS;
module.exports.redactMongoUri = redactMongoUri;
