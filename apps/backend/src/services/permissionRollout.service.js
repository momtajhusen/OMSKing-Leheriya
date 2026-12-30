const Tenant = require('../models/Tenant');
const Role = require('../models/Role');
const User = require('../models/User');
const { PERMISSION_ROLLOUTS, ROLE_DEFAULT_PERMISSIONS, TENANT_ROLE_SEED } = require('../constants/permissions');

const ROLLOUT_KEYS = Object.keys(PERMISSION_ROLLOUTS);
const STAFF_SEED = TENANT_ROLE_SEED.find((item) => item.code === 'staff');

/** Adds the Staff role to a merchant that was created before Staff existed. Leaves an edited Staff role as the owner saved it. */
async function ensureStaffRole(tenantId) {
  const tenant = await Tenant.findById(tenantId).select('kind').lean();
  if (!tenant || tenant.kind === 'platform') {
    const stray = await Role.findOne({ tenantId, code: 'staff' }).setOptions({ skipTenantFilter: true });
    if (stray) {
      const assigned = await User.countDocuments({ tenantId, roleId: stray._id }).setOptions({ skipTenantFilter: true });
      if (!assigned) await Role.deleteOne({ _id: stray._id }).setOptions({ skipTenantFilter: true });
    }
    return null;
  }
  const existing = await Role.findOne({ tenantId, code: 'staff' }).setOptions({ skipTenantFilter: true });
  if (existing) return existing;
  try {
    return await Role.create({
      tenantId,
      code: STAFF_SEED.code,
      name: STAFF_SEED.name,
      description: STAFF_SEED.description,
      permissions: [...(ROLE_DEFAULT_PERMISSIONS.staff || [])],
      permissionRollouts: ROLLOUT_KEYS,
      isSystem: true,
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return Role.findOne({ tenantId, code: 'staff' }).setOptions({ skipTenantFilter: true });
    }
    throw err;
  }
}

async function ensureStaffRoles() {
  const tenants = await Tenant.find({}, { _id: 1, kind: 1 }).lean();
  for (const tenant of tenants) {
    await ensureStaffRole(tenant._id);
  }
}

/** Gives each new permission key once to the roles that had that access before; an owner's later removal is kept. */
async function applyPermissionRollouts() {
  await ensureStaffRoles();
  const tenants = await Tenant.find({}, { _id: 1 }).lean();
  for (const tenant of tenants) {
    for (const [key, codes] of Object.entries(PERMISSION_ROLLOUTS)) {
      await Role.updateMany(
        { tenantId: tenant._id, code: { $in: codes }, permissionRollouts: { $ne: key } },
        { $addToSet: { permissions: key, permissionRollouts: key } },
      ).setOptions({ skipTenantFilter: true });
    }
  }
}

module.exports = { applyPermissionRollouts, ensureStaffRole, ensureStaffRoles, ROLLOUT_KEYS };
