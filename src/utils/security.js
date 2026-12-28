const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');

/** Права, які не можна видавати через self-role */
const DANGEROUS_ROLE_PERMS =
  PermissionFlagsBits.Administrator |
  PermissionFlagsBits.ManageGuild |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.ModerateMembers |
  PermissionFlagsBits.ManageWebhooks |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.MentionEveryone |
  PermissionFlagsBits.ManageNicknames |
  PermissionFlagsBits.ManageGuildExpressions |
  PermissionFlagsBits.ManageEvents |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.ViewAuditLog;

const rateBuckets = new Map();

/** Команди, доступні всім (активність / утиліти). Рольовий гейт на них не діє. */
const PUBLIC_COMMANDS = new Set([
  'ping',
  'help',
  'level',
  'leaderboard',
  'remind',
  'bday',
  'server',
  'activity',
]);

/**
 * Топові команди — лише OWNER_IDS (gibr1on).
 * Решта модерів/адмінів Discord їх не виконає.
 */
const OWNER_ONLY_COMMANDS = new Set([
  'ban',
  'kick',
  'softban',
  'unban',
  'timeout',
  'warn',
  'warns',
  'case',
  'clear',
  'automod',
  'levelrole',
  'roles',
  'voice',
  'apply',
]);

function envList(name) {
  const raw = process.env[name];
  if (!raw || /your_|_here|вставь/i.test(raw)) return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d{17,20}$/.test(s));
}

function allowedGuildIds() {
  const fromList = envList('ALLOWED_GUILD_IDS');
  if (fromList.length) return fromList;
  const single = envList('GUILD_ID');
  return single;
}

function ownerIds() {
  return envList('OWNER_IDS');
}

/** Ролі, яким дозволено користуватися ботом. Порожньо = без обмеження за ролями */
function allowedRoleIds() {
  return envList('ALLOWED_ROLE_IDS');
}

/** Контракти / картка сім'ї — лише ці ролі (і OWNER_IDS). */
const DEFAULT_FAMILY_ROLE_IDS = ['1554200978020896828', '1554201020014403694'];
const FAMILY_COMMANDS = new Set(['contract', 'family']);

function familyRoleIds() {
  const fromEnv = envList('CONTRACT_ROLE_IDS');
  return fromEnv.length ? fromEnv : DEFAULT_FAMILY_ROLE_IDS;
}

function memberHasAnyRole(member, roleIds) {
  if (!member || !roleIds?.length) return false;

  if (member.roles?.cache?.has) {
    return roleIds.some((id) => member.roles.cache.has(id));
  }
  if (Array.isArray(member.roles)) {
    return roleIds.some((id) => member.roles.includes(id));
  }
  if (Array.isArray(member._roles)) {
    return roleIds.some((id) => member._roles.includes(id));
  }
  return false;
}

function memberHasFamilyRole(member) {
  return memberHasAnyRole(member, familyRoleIds());
}

function leaveUnknownGuilds() {
  const value = process.env.LEAVE_UNKNOWN_GUILDS;
  if (value == null || value === '') return true;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function isAllowedGuild(guildId) {
  const allowed = allowedGuildIds();
  if (!allowed.length) return false;
  return allowed.includes(String(guildId));
}

function isOwner(userId) {
  return ownerIds().includes(String(userId));
}

function memberHasAllowedRole(member) {
  const roles = allowedRoleIds();
  if (!roles.length) return true;
  if (!member) return false;

  // GuildMember: roles.cache
  if (member.roles?.cache?.has) {
    return roles.some((id) => member.roles.cache.has(id));
  }

  // APIInteractionGuildMember: roles = string[]
  if (Array.isArray(member.roles)) {
    return roles.some((id) => member.roles.includes(id));
  }

  // іноді _roles
  if (Array.isArray(member._roles)) {
    return roles.some((id) => member._roles.includes(id));
  }

  return false;
}

function isSafeToken(token) {
  if (!token || typeof token !== 'string') return false;
  if (token.length < 50) return false;
  if (/your_|_here|вставь|example/i.test(token)) return false;
  return true;
}

function isDangerousRole(role) {
  if (!role) return true;
  if (role.managed) return true;
  if (role.id === role.guild?.id) return true;
  return role.permissions.any(DANGEROUS_ROLE_PERMS);
}

function checkRateLimit(userId, { limit = 8, windowMs = 10_000 } = {}) {
  const now = Date.now();
  const key = String(userId);
  const hits = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now);
  rateBuckets.set(key, hits);
  if (hits.length > limit) {
    return { ok: false, reason: 'занадто швидко · зачекай пару секунд' };
  }
  return { ok: true };
}

function requiredPermissions(command) {
  try {
    const json = command?.data?.toJSON?.() || {};
    const raw = json.default_member_permissions;
    if (raw == null || raw === '') return null;
    return new PermissionsBitField(BigInt(raw));
  } catch {
    return null;
  }
}

/**
 * Єдина перевірка доступу до команди / кнопки.
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function assertInteractionAccess(interaction, command = null) {
  if (!interaction.guildId) {
    return { ok: false, reason: 'лише на сервері' };
  }

  if (!isAllowedGuild(interaction.guildId)) {
    return { ok: false, reason: 'сервер не дозволений' };
  }

  const rate = checkRateLimit(interaction.user.id);
  if (!rate.ok) return rate;

  const cmdName = command?.data?.name || interaction.commandName || null;
  const customId = interaction.customId || '';
  const isPublicCmd = cmdName && PUBLIC_COMMANDS.has(cmdName);
  const isOwnerCmd = cmdName && OWNER_ONLY_COMMANDS.has(cmdName);
  const isFamilyCmd = cmdName && FAMILY_COMMANDS.has(cmdName);
  const isFamilyUi = customId.startsWith('contract:');
  const isPublicUi =
    customId.startsWith('help:') ||
    customId.startsWith('selfrole:') ||
    customId.startsWith('tv:') ||
    customId.startsWith('tvmodal:') ||
    customId.startsWith('tvselect:') ||
    customId === 'apply:open' ||
    customId === 'apply:modal' ||
    customId.startsWith('apply:accept:') ||
    customId.startsWith('apply:reject:');

  // Топові slash-команди — суворо OWNER_IDS
  if (isOwnerCmd) {
    if (!isOwner(interaction.user.id)) {
      return { ok: false, reason: 'лише для gibr1on (OWNER_IDS)' };
    }
    return { ok: true };
  }

  if (isOwner(interaction.user.id)) return { ok: true };

  if (isFamilyCmd || isFamilyUi) {
    if (!memberHasFamilyRole(interaction.member)) {
      return { ok: false, reason: 'контракти сім\'ї лише для дозволених ролей' };
    }
    return { ok: true };
  }

  if (isPublicCmd || isPublicUi) {
    return { ok: true };
  }

  // Решта (напр. /vc): рольовий гейт + Discord permissions
  const roleGate = allowedRoleIds();
  if (roleGate.length && !memberHasAllowedRole(interaction.member)) {
    return { ok: false, reason: 'потрібна дозволена роль' };
  }

  if (command) {
    const need = requiredPermissions(command);
    if (need && !interaction.memberPermissions?.has(need)) {
      return { ok: false, reason: 'недостатньо прав' };
    }
  }

  return { ok: true };
}

module.exports = {
  DANGEROUS_ROLE_PERMS,
  PUBLIC_COMMANDS,
  OWNER_ONLY_COMMANDS,
  allowedGuildIds,
  allowedRoleIds,
  familyRoleIds,
  ownerIds,
  leaveUnknownGuilds,
  isAllowedGuild,
  isOwner,
  memberHasAllowedRole,
  memberHasFamilyRole,
  isSafeToken,
  isDangerousRole,
  checkRateLimit,
  assertInteractionAccess,
  requiredPermissions,
};
