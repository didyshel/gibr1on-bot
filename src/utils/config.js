function env(name) {
  const value = process.env[name];
  if (!value || /your_|_here|вставь/i.test(value)) return null;
  return value.trim();
}

function envFlag(name, defaultValue = false) {
  const value = process.env[name];
  if (value == null || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function envInt(name, defaultValue) {
  const value = process.env[name];
  if (value == null || value === '') return defaultValue;
  const n = Number(value);
  return Number.isFinite(n) ? n : defaultValue;
}

function envList(name) {
  const raw = process.env[name];
  if (!raw || /your_|_here|вставь/i.test(raw)) return [];
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d{17,20}$/.test(s));
}

function memberLogChannelId() {
  return env('MEMBER_LOG_CHANNEL_ID') || env('LOG_CHANNEL_ID');
}

function roleLogChannelId() {
  return env('ROLE_LOG_CHANNEL_ID') || env('LOG_CHANNEL_ID');
}

function serverLogChannelId() {
  return env('SERVER_LOG_CHANNEL_ID') || env('LOG_CHANNEL_ID');
}

function messageLogChannelId() {
  return env('MESSAGE_LOG_CHANNEL_ID') || env('LOG_CHANNEL_ID');
}

function allLogChannelIds() {
  return [
    ...new Set(
      [memberLogChannelId(), roleLogChannelId(), serverLogChannelId(), messageLogChannelId()].filter(
        Boolean,
      ),
    ),
  ];
}

function isLogChannelId(channelId) {
  return Boolean(channelId && allLogChannelIds().includes(channelId));
}

module.exports = {
  welcomeChannelId: () => env('WELCOME_CHANNEL_ID'),
  welcomeCard: () => envFlag('WELCOME_CARD', true),
  autoRoleId: () => env('AUTO_ROLE_ID'),
  /** @deprecated use member/role/server/message log channel helpers */
  logChannelId: () => env('LOG_CHANNEL_ID'),
  memberLogChannelId,
  roleLogChannelId,
  serverLogChannelId,
  messageLogChannelId,
  allLogChannelIds,
  isLogChannelId,
  infoUserChannelId: () => env('INFO_USER_CHANNEL_ID'),
  tempVoiceHubId: () => env('TEMP_VOICE_HUB_ID'),
  tempVoiceCategoryId: () => env('TEMP_VOICE_CATEGORY_ID'),
  statsMembersChannelId: () => env('STATS_MEMBERS_CHANNEL_ID'),
  statsOnlineChannelId: () => env('STATS_ONLINE_CHANNEL_ID'),
  birthdayChannelId: () => env('BIRTHDAY_CHANNEL_ID') || env('WELCOME_CHANNEL_ID'),
  /** Канал розгляду заявок (/apply) */
  applyReviewChannelId: () =>
    env('APPLY_REVIEW_CHANNEL_ID') || '1554237922343911576',
  /** Канал кнопки внесення контрактів Nemiroff */
  contractChannelId: () => env('CONTRACT_CHANNEL_ID') || '1587063101193453608',
  /** Канал підсумків після внесення учасників */
  contractResultChannelId: () => env('CONTRACT_RESULT_CHANNEL_ID') || '1587104094575796353',
  /** Канал кнопок підрахунку угонів і пограбувань за дати */
  contractStatsChannelId: () =>
    env('CONTRACT_STATS_CHANNEL_ID') || env('CONTRACT_CHANNEL_ID') || '1587063101193453608',
  /** Канал кнопки підрахунку пограбувань за дати */
  contractRobberyStatsChannelId: () =>
    env('CONTRACT_ROBBERY_STATS_CHANNEL_ID') ||
    env('CONTRACT_CHANNEL_ID') ||
    '1587063101193453608',
  /** Канал результатів підрахунку за дати */
  contractStatsResultChannelId: () =>
    env('CONTRACT_STATS_RESULT_CHANNEL_ID') || '1587116296544329889',
  /** Роль при прийнятті заявки — можна перевизначити в /apply setup */
  applyAcceptRoleId: () => env('APPLY_ACCEPT_ROLE_ID'),
  automodInvites: () => envFlag('AUTOMOD_INVITES', true),
  automodSpam: () => envFlag('AUTOMOD_SPAM', true),
  automodWords: () => envFlag('AUTOMOD_WORDS', true),
  automodCaps: () => envFlag('AUTOMOD_CAPS', true),
  automodLinks: () => envFlag('AUTOMOD_LINKS', true),
  automodRaid: () => envFlag('AUTOMOD_RAID', true),
  automodCapsPercent: () => envInt('AUTOMOD_CAPS_PERCENT', 70),
  automodCapsMinLen: () => envInt('AUTOMOD_CAPS_MIN_LEN', 8),
  automodLinksMax: () => envInt('AUTOMOD_LINKS_MAX', 3),
  automodRaidJoins: () => envInt('AUTOMOD_RAID_JOINS', 5),
  automodRaidWindowSec: () => envInt('AUTOMOD_RAID_WINDOW_SEC', 10),
  afkDetect: () => envFlag('AFK_DETECT', true),
  afkMinutes: () => envInt('AFK_MINUTES', 10),
  afkChannelId: () => env('AFK_CHANNEL_ID'),
  levelMessageXp: () => envFlag('LEVEL_MESSAGE_XP', true),
  levelVoiceXp: () => envFlag('LEVEL_VOICE_XP', true),
  /** XP за кожну хвилину у голосовому каналі (з кимось, не AFK) */
  levelVoiceXpAmount: () => envInt('LEVEL_VOICE_XP_AMOUNT', 5),
  backupEnabled: () => envFlag('BACKUP_ENABLED', true),
  backupKeepDays: () => envInt('BACKUP_KEEP_DAYS', 7),
  /** Після N варнів — timeout (0 = вимк.) */
  warnTimeoutAt: () => envInt('WARN_TIMEOUT_AT', 3),
  warnTimeoutMinutes: () => envInt('WARN_TIMEOUT_MINUTES', 60),
  /** Після N варнів — kick (0 = вимк.). Має пріоритет над timeout на тому ж порозі */
  warnKickAt: () => envInt('WARN_KICK_AT', 5),
  guildId: () => env('GUILD_ID'),
  ownerIds: () => envList('OWNER_IDS'),
  allowedGuildIds: () => {
    const list = envList('ALLOWED_GUILD_IDS');
    if (list.length) return list;
    const one = env('GUILD_ID');
    return one ? [one] : [];
  },
};
