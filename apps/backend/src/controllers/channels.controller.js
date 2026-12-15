const { successResponse } = require('../utils/response');
const { HttpError } = require('../utils/httpError');
const { sessionTenantId } = require('../lib/tenantAccess');
const {
  getConnection, upsertConnection, credsOf, toDto, recordTest,
} = require('../services/channelConnection.service');
const { pingChannel } = require('../services/channelPing.service');
const shopify = require('../adapters/shopify');
const { shopifyCreds } = require('../services/shopifyAuth.service');
const { recordFromReq } = require('../services/auditLog.service');

function channelSnap(dto) {
  if (!dto) return null;
  const creds = dto.credentials || {};
  return {
    status: dto.status,
    warehouseCode: dto.warehouseCode || '',
    importOrdersFrom: dto.importOrdersFrom || null,
    credentialFields: Object.keys(creds).filter((key) => String(creds[key] || '').trim()).sort(),
    hasSecrets: Boolean(dto.hasSecrets),
  };
}

function merchantTenant(req) {
  const tenantId = sessionTenantId(req);
  if (!tenantId || req.skipTenantFilter) throw new HttpError(400, 'Open a merchant tenant first');
  return tenantId;
}

async function listStatus(req, res) {
  const tenantId = merchantTenant(req);
  const ChannelConnection = require('../models/ChannelConnection');
  const rows = await ChannelConnection.find({ tenantId }).setOptions({ skipTenantFilter: true });
  const data = rows.map((row) => {
    const dto = toDto(row);
    return {
      channel: dto.channel,
      status: dto.status,
      lastTestOk: Boolean(dto.lastTestOk),
      lastTestMode: dto.lastTestMode || '',
      credentials: { apiMode: dto.credentials?.apiMode || '' },
    };
  });
  return successResponse(res, data, 'Channel status');
}

async function listConnections(req, res) {
  const tenantId = merchantTenant(req);
  const ChannelConnection = require('../models/ChannelConnection');
  const rows = await ChannelConnection.find({ tenantId }).setOptions({ skipTenantFilter: true });
  return successResponse(res, rows.map((row) => toDto(row)), 'Channel connections');
}

async function saveConnection(req, res) {
  const tenantId = merchantTenant(req);
  const channel = String(req.params.channel || '').toLowerCase();
  const { isKnownChannel } = require('../channels/registry');
  if (!isKnownChannel(channel)) {
    throw new HttpError(400, 'Unknown channel');
  }
  const existing = await getConnection(tenantId, channel);
  const before = channelSnap(toDto(existing));
  const row = await upsertConnection(tenantId, req.user.id, channel, req.body);
  const after = channelSnap(toDto(row));
  const touchedSecret = Object.entries(req.body?.credentials || {}).some(([, value]) => String(value || '').trim());
  after.secretsUpdated = touchedSecret;
  await recordFromReq(req, {
    tenantId,
    action: 'channel.updated',
    resourceType: 'channels',
    resourceId: row._id,
    resourceDisplay: channel,
    before: before ? { ...before, secretsUpdated: false } : null,
    after,
  });
  return successResponse(res, toDto(row), 'Channel saved');
}

async function disconnectChannel(req, res) {
  const tenantId = merchantTenant(req);
  const channel = String(req.params.channel || '').toLowerCase();
  const { isKnownChannel } = require('../channels/registry');
  if (!isKnownChannel(channel)) throw new HttpError(400, 'Unknown channel');
  const existing = await getConnection(tenantId, channel);
  if (!existing) throw new HttpError(404, 'This channel is not connected');
  const before = channelSnap(toDto(existing));
  const ChannelConnection = require('../models/ChannelConnection');
  await ChannelConnection.deleteOne({ _id: existing._id, tenantId }).setOptions({ skipTenantFilter: true });
  await recordFromReq(req, {
    tenantId,
    action: 'channel.disconnected',
    resourceType: 'channels',
    resourceId: existing._id,
    resourceDisplay: channel,
    before,
    after: null,
  });
  return successResponse(res, { channel, disconnected: true }, 'Channel disconnected. Its saved keys were removed.');
}

async function testConnection(req, res) {
  const tenantId = merchantTenant(req);
  const channel = String(req.params.channel || '').toLowerCase();
  const row = await getConnection(tenantId, channel);
  if (!row) throw new HttpError(404, 'Save credentials first');
  let result;
  let current = row;
  try {
    if (channel === 'shopify') {
      // Re-issue Admin token so newly granted Dev Dashboard scopes apply on this test.
      const { patchCreds } = require('../services/channelConnection.service');
      await patchCreds(row, { tokenExpiresAt: new Date(0).toISOString() });
      await shopifyCreds(tenantId);
      current = await getConnection(tenantId, channel);
    }
    result = await pingChannel(channel, credsOf(current));
    if (channel === 'shopify' && result?.ok) {
      const ready = credsOf(current);
      try {
        const hooks = await shopify.ensureShopifyWebhooks(ready);
        const created = (hooks.created || []).length;
        result.message = created
          ? `${result.message} Registered ${created} Shopify order webhook${created === 1 ? '' : 's'} for instant OMS sync.`
          : `${result.message} Shopify order webhooks already point at OMSKing.`;
      } catch (hookErr) {
        result.message = `${result.message} Instant webhooks not registered: ${hookErr.message || 'unknown error'}. Orders still arrive on the pull schedule.`;
      }
      try {
        const scopeCheck = await shopify.checkFulfillmentScopes(ready);
        if (!scopeCheck.ok) {
          // Keep connected — orders/products still work. Missing FO scopes only block AWB push.
          result.message = `Connected. Warning: tracking cannot be pushed yet. ${scopeCheck.hint}`;
        }
      } catch { /* scope probe is best-effort */ }
    }
  } catch (err) {
    result = { ok: false, message: err.message || 'Network error' };
  }
  const before = channelSnap(toDto(current));
  await recordTest(current, result);
  await recordFromReq(req, {
    tenantId,
    action: 'channel.tested',
    resourceType: 'channels',
    resourceId: current._id,
    resourceDisplay: channel,
    before,
    after: channelSnap(toDto(current)),
  });
  return successResponse(res, { ...toDto(current), ok: result.ok, incomplete: Boolean(result.incomplete) }, result.message);
}

async function startAmazonAuth(req, res) {
  const tenantId = merchantTenant(req);
  const { authorizeUrl } = require('../services/amazonAuth.service');
  return successResponse(res, { url: authorizeUrl(tenantId, req.user.id) }, 'Open Amazon to authorize OMSKing');
}

async function completeAmazonAuth(req, res) {
  const tenantId = merchantTenant(req);
  const { completeAuthorization } = require('../services/amazonAuth.service');
  const before = channelSnap(toDto(await getConnection(tenantId, 'amazon')));
  const row = await completeAuthorization(tenantId, req.user.id, req.body || {});
  await recordFromReq(req, {
    tenantId,
    action: 'channel.authorized',
    resourceType: 'channels',
    resourceId: row._id,
    resourceDisplay: 'amazon',
    before,
    after: { ...channelSnap(toDto(row)), secretsUpdated: true },
  });
  return successResponse(res, toDto(row), 'Amazon connected');
}

async function listShopifyVendors(req, res) {
  const tenantId = merchantTenant(req);
  const row = await getConnection(tenantId, 'shopify');
  if (!row || !shopify.hasShopifyAuth(credsOf(row))) {
    throw new HttpError(400, 'Save the Shopify shop URL and Client ID plus API secret in Settings → Channel Connections first');
  }
  let names;
  try {
    names = await shopify.listProductVendors(await shopifyCreds(tenantId));
  } catch (err) {
    throw new HttpError(err.statusCode || 502, err.message || 'Could not fetch Shopify vendors');
  }
  return successResponse(res, names, 'Shopify vendors');
}

module.exports = {
  listConnections, listStatus, saveConnection, disconnectChannel, testConnection, listShopifyVendors, startAmazonAuth, completeAmazonAuth,
};
