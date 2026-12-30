const { hashPassword, assertStrongPassword } = require('../lib/password');
const User = require('../models/User');
const Role = require('../models/Role');
const RefreshSession = require('../models/RefreshSession');
const PasswordReset = require('../models/PasswordReset');
const AuditLog = require('../models/AuditLog');
const InventoryLedger = require('../models/InventoryLedger');
const Product = require('../models/Product');
const MasterSku = require('../models/MasterSku');
const SupportMessage = require('../models/SupportMessage');
const { HttpError } = require('../utils/httpError');
const { successResponse, paginatedResponse } = require('../utils/response');
const { pageOf } = require('../utils/page');
const { sessionTenantId, assertSameTenant } = require('../lib/tenantAccess');
const { sendMail, mailboxOf } = require('../lib/mailer');
const { accountCreatedEmail } = require('../lib/mailTemplates');
const { recordFromReq } = require('../services/auditLog.service');
const { ensureStaffRole } = require('../services/permissionRollout.service');

function userSnap(row) {
  return {
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
  };
}

function statusLabel(status, lastLoginAt) {
  if (status === 'disabled') return 'Inactive';
  if (status === 'invited' && !lastLoginAt) return 'Invited';
  return 'Active';
}

function mapUser(row) {
  return {
    id: String(row._id),
    name: row.fullName,
    email: row.email,
    role: row.roleId?.code,
    status: statusLabel(row.status, row.lastLoginAt),
    lastLogin: row.lastLoginAt || 'Never',
    tenant: row.tenantId?.name,
    createdAt: row.createdAt,
  };
}

async function listUsers(req, res) {
  const q = (req.query.q || '').toLowerCase();
  const filter = { tenantId: sessionTenantId(req) };
  if (!filter.tenantId) throw new HttpError(400, 'No tenant on this session');
  const users = await User.find(filter)
    .populate(['roleId', 'tenantId'])
    .sort({ createdAt: -1 })
    .setOptions({ skipTenantFilter: true });
  let data = users.map(mapUser);
  if (q) {
    data = data.filter((u) => u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q));
  }
  const paged = pageOf(data, req.query);
  return paginatedResponse(res, paged.rows, paged.page, paged.limit, paged.total, 'Users');
}

async function assertNotLastSuperAdmin(user, nextRoleCode, disabling = false) {
  const populated = user.roleId?.code
    ? user
    : await User.findById(user._id).populate('roleId').setOptions({ skipTenantFilter: true });
  const currentCode = populated.roleId?.code;
  if (currentCode !== 'super_admin') return;
  if (!disabling && nextRoleCode && nextRoleCode === 'super_admin') return;
  const superRole = await Role.findOne({ tenantId: user.tenantId, code: 'super_admin' }).setOptions({ skipTenantFilter: true });
  if (!superRole) return;
  const count = await User.countDocuments({
    tenantId: user.tenantId,
    roleId: superRole._id,
    status: { $ne: 'disabled' },
  }).setOptions({ skipTenantFilter: true });
  if (count <= 1) {
    throw new HttpError(400, 'Cannot remove or disable the last Super Admin');
  }
}

async function createUser(req, res) {
  const { name, email, role, password } = req.body;
  const tenantId = sessionTenantId(req);
  if (!tenantId) throw new HttpError(400, 'No tenant on this session');
  if (role === 'staff') await ensureStaffRole(tenantId);
  const roleDoc = await Role.findOne({ tenantId, code: role }).setOptions({ skipTenantFilter: true });
  if (!roleDoc) throw new HttpError(400, 'Unknown role');
  if (roleDoc.code === 'platform_admin' && req.user.role !== 'platform_admin') {
    throw new HttpError(400, 'Cannot assign Platform Admin');
  }
  if (roleDoc.code === 'platform_admin' && !req.skipTenantFilter) {
    throw new HttpError(400, 'Cannot assign Platform Admin on a merchant');
  }
  const exists = await User.findOne({ tenantId, email: email.toLowerCase() }).setOptions({ skipTenantFilter: true });
  if (exists) throw new HttpError(409, 'Email already exists on this tenant');
  if (!(await mailboxOf(tenantId))) {
    throw new HttpError(503, 'Save this company Gmail in Settings before inviting a user. Another company mailbox is not used.');
  }
  if (password) assertStrongPassword(password);
  const temp = password || `Invite-${Math.random().toString(36).slice(2, 10)}A1`;
  const user = await User.create({
    tenantId,
    fullName: name,
    email: email.toLowerCase(),
    passwordHash: await hashPassword(temp),
    roleId: roleDoc._id,
    status: password ? 'active' : 'invited',
  });
  const populated = await User.findById(user._id).populate(['roleId', 'tenantId']).setOptions({ skipTenantFilter: true });
  const mail = accountCreatedEmail({
    name,
    email: email.toLowerCase(),
    password: temp,
    roleLabel: roleDoc.name || role,
  });
  await sendMail({ to: email.toLowerCase(), tenantId, ...mail });
  const dto = mapUser(populated);
  await recordFromReq(req, {
    tenantId,
    action: 'user.created',
    resourceType: 'users',
    resourceId: populated._id,
    resourceDisplay: dto.email,
    before: null,
    after: userSnap(dto),
  });
  return successResponse(res, {
    ...mapUser(populated),
    temporaryPassword: password ? undefined : temp,
    emailSent: true,
  }, 'User invited. Password sent to Gmail.', 201);
}

async function updateUser(req, res) {
  const user = await User.findById(req.params.id).populate('roleId').setOptions({ skipTenantFilter: true });
  if (!user) throw new HttpError(404, 'User not found');
  assertSameTenant(req, user.tenantId);
  const before = userSnap(mapUser(user));
  let roleChanged = false;
  if (req.body.role) {
    if (req.body.role === 'staff') await ensureStaffRole(user.tenantId);
    const roleDoc = await Role.findOne({ tenantId: user.tenantId, code: req.body.role }).setOptions({ skipTenantFilter: true });
    if (!roleDoc) throw new HttpError(400, 'Unknown role');
    if (roleDoc.code === 'platform_admin' && req.user.role !== 'platform_admin') {
      throw new HttpError(400, 'Cannot assign Platform Admin');
    }
    if (roleDoc.code === 'platform_admin' && !req.skipTenantFilter) {
      throw new HttpError(400, 'Cannot assign Platform Admin on a merchant');
    }
    await assertNotLastSuperAdmin(user, req.body.role);
    user.roleId = roleDoc._id;
    roleChanged = true;
  }
  if (req.body.name) user.fullName = req.body.name;
  if (req.body.email) user.email = req.body.email.toLowerCase();
  await user.save();
  const populated = await User.findById(user._id).populate(['roleId', 'tenantId']).setOptions({ skipTenantFilter: true });
  const after = userSnap(mapUser(populated));
  await recordFromReq(req, {
    tenantId: user.tenantId,
    action: roleChanged ? 'user.role_changed' : 'user.updated',
    resourceType: 'users',
    resourceId: user._id,
    resourceDisplay: after.email,
    before,
    after,
  });
  return successResponse(res, mapUser(populated), 'User updated');
}

async function patchUserStatus(req, res) {
  const user = await User.findById(req.params.id).populate('roleId').setOptions({ skipTenantFilter: true });
  if (!user) throw new HttpError(404, 'User not found');
  assertSameTenant(req, user.tenantId);
  const before = userSnap(mapUser(user));
  if (String(user._id) === String(req.user.id)) throw new HttpError(400, 'Cannot disable yourself');
  const nextStatus = req.body.status === 'disabled' || req.body.status === 'Inactive' ? 'disabled' : 'active';
  if (nextStatus === 'disabled') await assertNotLastSuperAdmin(user, null, true);
  user.status = nextStatus;
  await user.save();
  const populated = await User.findById(user._id).populate(['roleId', 'tenantId']).setOptions({ skipTenantFilter: true });
  const after = userSnap(mapUser(populated));
  await recordFromReq(req, {
    tenantId: user.tenantId,
    action: 'user.status_updated',
    resourceType: 'users',
    resourceId: user._id,
    resourceDisplay: after.email,
    before,
    after,
  });
  return successResponse(res, mapUser(populated), 'Status updated');
}

async function deleteImpact(user) {
  const count = (Model, filter) =>
    Model.countDocuments({ tenantId: user.tenantId, ...filter }).setOptions({ skipTenantFilter: true });
  const [sessions, resets, audit, ledger, products, skus, messages] = await Promise.all([
    count(RefreshSession, { userId: user._id }),
    count(PasswordReset, { userId: user._id }),
    count(AuditLog, { actorId: user._id }),
    count(InventoryLedger, { performedBy: user._id }),
    count(Product, { createdBy: user._id }),
    count(MasterSku, { createdBy: user._id }),
    count(SupportMessage, { senderId: user._id }),
  ]);
  const removed = [
    { key: 'sessions', label: 'Signed-in sessions (signed out everywhere)', count: sessions },
    { key: 'passwordResets', label: 'Password reset links', count: resets },
  ].filter((row) => row.count > 0);
  const kept = [
    { key: 'auditLogs', label: 'Audit log entries', count: audit },
    { key: 'stockMovements', label: 'Stock movements', count: ledger },
    { key: 'products', label: 'Products they created', count: products },
    { key: 'masterSkus', label: 'Master SKUs they created', count: skus },
    { key: 'supportMessages', label: 'Support chat messages', count: messages },
  ].filter((row) => row.count > 0);
  return { removed, kept, needsConfirm: removed.length + kept.length > 0 };
}

async function findUserToDelete(req) {
  const user = await User.findById(req.params.id).populate('roleId').setOptions({ skipTenantFilter: true });
  if (!user) throw new HttpError(404, 'User not found');
  assertSameTenant(req, user.tenantId);
  return user;
}

async function userDeleteImpact(req, res) {
  const user = await findUserToDelete(req);
  return successResponse(res, await deleteImpact(user));
}

async function deleteUser(req, res) {
  const user = await findUserToDelete(req);
  if (String(user._id) === String(req.user.id)) throw new HttpError(400, 'You cannot delete your own login');
  await assertNotLastSuperAdmin(user, null, true);
  const impact = await deleteImpact(user);
  if (impact.needsConfirm && req.body?.confirmLinkedData !== true) {
    throw new HttpError(409, 'This user has linked data. Tick the confirm box to delete.');
  }
  const before = userSnap(mapUser(user));
  await RefreshSession.deleteMany({ tenantId: user.tenantId, userId: user._id }).setOptions({ skipTenantFilter: true });
  await PasswordReset.deleteMany({ tenantId: user.tenantId, userId: user._id }).setOptions({ skipTenantFilter: true });
  await User.deleteOne({ _id: user._id }).setOptions({ skipTenantFilter: true });
  await recordFromReq(req, {
    tenantId: user.tenantId,
    action: 'user.deleted',
    resourceType: 'users',
    resourceId: user._id,
    resourceDisplay: before.email,
    before,
    after: null,
  });
  return successResponse(res, { id: String(user._id), deleted: true }, 'User deleted');
}

module.exports = { listUsers, createUser, updateUser, patchUserStatus, userDeleteImpact, deleteUser };
