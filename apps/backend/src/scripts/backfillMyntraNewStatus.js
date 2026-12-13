/**
 * Move stuck Myntra Processing → New when channel lines are still pre-pack (WP/Q/RFR).
 *   node src/scripts/backfillMyntraNewStatus.js <tenant-slug>            (dry run: list only)
 *   node src/scripts/backfillMyntraNewStatus.js <tenant-slug> --apply
 * Do not run --apply on production without confirmation.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const config = require('../config');
const Tenant = require('../models/Tenant');
const { backfillMyntraNewStatus } = require('../services/myntraNewStatusBackfill.service');

async function main() {
  const [slug, flag] = process.argv.slice(2);
  if (!slug) throw new Error('Usage: node src/scripts/backfillMyntraNewStatus.js <tenant-slug> [--apply]');
  await mongoose.connect(config.mongodbUri);
  const tenant = await Tenant.findOne({ slug }).setOptions({ skipTenantFilter: true });
  if (!tenant) throw new Error(`Tenant ${slug} not found`);
  const result = await backfillMyntraNewStatus(tenant._id, { dryRun: flag !== '--apply' });
  console.log(JSON.stringify({
    tenant: tenant.name,
    slug: tenant.slug,
    apply: flag === '--apply',
    ...result,
  }, null, 2));
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
