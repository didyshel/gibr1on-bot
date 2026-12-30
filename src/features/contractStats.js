const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
} = require('discord.js');
const { isAllowedGuild, allowedGuildIds } = require('../utils/security');
const {
  contractStatsChannelId,
  contractRobberyStatsChannelId,
  contractStatsResultChannelId,
} = require('../utils/config');
const { readJson, writeJson } = require('../utils/store');
const { brandEmbed, errorReply, BRAND } = require('../utils/style');

const FILE = 'contract-stats.json';
const CONTRACTS_FILE = 'contracts.json';
const THEFT_OPEN_ID = 'contract:stats:thefts';
const THEFT_DATES_ID = 'contract:stats:thefts:dates';
const ROBBERY_OPEN_ID = 'contract:stats:robberies';
const ROBBERY_DATES_ID = 'contract:stats:robberies:dates';
const LEGACY_OPEN_ID = 'contract:stats:open';
const LEGACY_DATES_ID = 'contract:stats:dates';
const TZ = 'Europe/Kyiv';

const REPORTS = {
  thefts: {
    kind: 'thefts',
    openId: THEFT_OPEN_ID,
    datesId: THEFT_DATES_ID,
    channelId: contractStatsChannelId,
    resultChannelId: contractStatsResultChannelId,
    panelKey: 'theftsPanelMessageId',
    buttonLabel: 'Підрахунок Викрадень',
    panelTitle: 'Статистика Викрадень',
    panelLines: [
      'натисни кнопку і вкажи дати **з** і **до**.',
      'у канал прийде загальний підрахунок **угонів**.',
      'формат дати: `28.12.2026`',
    ],
    reportTitle: 'Звіт контракту "Викрадення"',
    emptyText: 'за ці дати немає гравців з угонами більше 1.',
    legacyChannelIds: ['1587106140506955796'],
  },
  robberies: {
    kind: 'robberies',
    openId: ROBBERY_OPEN_ID,
    datesId: ROBBERY_DATES_ID,
    channelId: contractRobberyStatsChannelId,
    resultChannelId: contractStatsResultChannelId,
    panelKey: 'robberiesPanelMessageId',
    buttonLabel: 'Підрахунок пограбувань',
    panelTitle: 'Статистика пограбувань',
    panelLines: [
      'натисни кнопку і вкажи дати **з** і **до**.',
      'у канал прийде загальний підрахунок **пограбувань**.',
      'формат дати: `28.12.2026`',
    ],
    reportTitle: 'Звіт контракту "Пограбування"',
    emptyText: 'за ці дати немає гравців з пограбуваннями більше 1.',
    legacyChannelIds: ['1587116296544329889'],
  },
};

function loadStore() {
  const raw = readJson(FILE, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function saveStore(store) {
  writeJson(FILE, store);
}

function guildState(store, guildId) {
  if (!store[guildId] || typeof store[guildId] !== 'object') {
    store[guildId] = {
      users: {},
      ingested: {},
      theftsPanelMessageId: null,
      robberiesPanelMessageId: null,
    };
  }
  if (!store[guildId].users || typeof store[guildId].users !== 'object') {
    store[guildId].users = {};
  }
  if (!store[guildId].ingested || typeof store[guildId].ingested !== 'object') {
    store[guildId].ingested = {};
  }
  if (!store[guildId].theftsPanelMessageId && store[guildId].panelMessageId) {
    store[guildId].theftsPanelMessageId = store[guildId].panelMessageId;
  }
  return store[guildId];
}

function kyivDate(ts = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ts));
}

function parseDateInput(raw) {
  const text = String(raw || '').trim();
  let year;
  let month;
  let day;

  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    year = Number(match[1]);
    month = Number(match[2]);
    day = Number(match[3]);
  } else {
    match = text.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/);
    if (!match) return null;
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
    if (year < 100) year += 2000;
  }

  const stamp = Date.UTC(year, month - 1, day);
  const check = new Date(stamp);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatUaDate(iso) {
  const [year, month, day] = String(iso).split('-');
  return `${day}.${month}.${year}`;
}

function classifyContract(entry) {
  const name = String(entry?.name || '');
  const unit = String(entry?.unit || '');
  if (unit === 'угон' || /викраден/i.test(name)) return 'thefts';
  if (unit === 'внесок' || (/пограбуванн/i.test(name) && /iii|\b3\b/i.test(name))) {
    return 'contribution';
  }
  if (/пограбуванн/i.test(name) || unit === 'дія') return 'robberies';
  return 'robberies';
}

function emptyDay() {
  return { thefts: 0, robberies: 0, contribution: 0 };
}

function addToUser(state, person, date, kind, amount) {
  const staticId = String(person?.staticId || '').trim();
  if (!/^\d{1,12}$/.test(staticId)) return false;
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return false;

  if (!state.users[staticId]) {
    state.users[staticId] = { name: '', days: {} };
  }
  const user = state.users[staticId];
  if (person.name) user.name = String(person.name).slice(0, 64);
  if (!user.days[date]) user.days[date] = emptyDay();
  user.days[date][kind] = (Number(user.days[date][kind]) || 0) + Math.round(value);
  return true;
}

function ingestEntry(state, entry) {
  const key = String(entry?.number || '');
  if (!key || state.ingested[key]) return false;

  const date = kyivDate(entry.at || Date.now());
  const kind = classifyContract(entry);
  for (const person of entry.participants || []) {
    addToUser(state, person, date, kind, person.amount ?? person.points);
  }
  state.ingested[key] = {
    at: entry.at || Date.now(),
    date,
    name: entry.name || '',
    messageId: entry.messageId || null,
  };
  return true;
}

function syncGuildFromContracts(guildId) {
  const contracts = readJson(CONTRACTS_FILE, {});
  const items = Array.isArray(contracts?.[guildId]?.items) ? contracts[guildId].items : [];
  const store = loadStore();
  const state = guildState(store, guildId);
  let added = 0;
  for (const entry of items) {
    if (ingestEntry(state, entry)) added += 1;
  }
  if (added) saveStore(store);
  return added;
}

function recordContractEntries(guildId, entries) {
  if (!guildId || !Array.isArray(entries) || !entries.length) return 0;
  const store = loadStore();
  const state = guildState(store, guildId);
  let added = 0;
  for (const entry of entries) {
    if (ingestEntry(state, entry)) added += 1;
  }
  if (added) saveStore(store);
  return added;
}

function sumRange(user, from, to) {
  const total = emptyDay();
  for (const [date, day] of Object.entries(user.days || {})) {
    if (date < from || date > to) continue;
    total.thefts += Number(day.thefts) || 0;
    total.robberies += Number(day.robberies) || 0;
    total.contribution += Number(day.contribution) || 0;
  }
  return total;
}

function reportValue(kind, total) {
  if (kind === 'thefts') return total.thefts;
  return total.robberies + total.contribution;
}

function userVisible(kind, total) {
  return reportValue(kind, total) > 1;
}

function buildReport(guildId, from, to, kind) {
  syncGuildFromContracts(guildId);
  const store = loadStore();
  const state = guildState(store, guildId);
  const rows = [];

  for (const [staticId, user] of Object.entries(state.users)) {
    const total = sumRange(user, from, to);
    if (!userVisible(kind, total)) continue;
    rows.push({
      staticId,
      name: user.name || staticId,
      ...total,
    });
  }

  rows.sort(
    (a, b) =>
      reportValue(kind, b) - reportValue(kind, a) || a.name.localeCompare(b.name, 'uk'),
  );

  const sums = rows.reduce(
    (acc, row) => {
      acc.thefts += row.thefts;
      acc.robberies += row.robberies;
      acc.contribution += row.contribution;
      return acc;
    },
    emptyDay(),
  );

  return { rows, sums };
}

function reportTitle(kind) {
  return REPORTS[kind].reportTitle;
}

function reportLines(kind, rows) {
  return rows.map((row, index) => {
    if (kind === 'thefts') {
      return `${index + 1}. **${row.name}** · \`${row.staticId}\` — **${row.thefts}**`;
    }
    const parts = [];
    if (row.robberies) parts.push(`пограбування **${row.robberies}**`);
    if (row.contribution) parts.push(`внесок **${row.contribution}**`);
    return `${index + 1}. **${row.name}** · \`${row.staticId}\` — ${parts.join(' · ') || '—'}`;
  });
}

function reporterLine(actor) {
  if (!actor?.id) return '';
  return `Результати вніс <@${actor.id}>`;
}

function appendReporter(embeds, actor) {
  const line = reporterLine(actor);
  if (!line || !embeds.length) return embeds;
  const last = embeds[embeds.length - 1];
  const current = String(last.data?.description || '');
  last.setDescription(`${current}\n\n${line}`.slice(0, 4096));
  return embeds;
}

function reportEmbeds(kind, from, to, report, actor) {
  const meta = REPORTS[kind];
  const title = reportTitle(kind);
  const headerLines = [`період: **${formatUaDate(from)}** — **${formatUaDate(to)}**`, ''];
  if (kind === 'thefts') {
    headerLines.push(`доставлено автівок: **${report.sums.thefts}**`);
  } else {
    headerLines.push(`усього пограбувань: **${report.sums.robberies}**`);
    if (report.sums.contribution) {
      headerLines.push(`усього внеску: **${report.sums.contribution}**`);
    }
  }
  headerLines.push(`людей у звіті: **${report.rows.length}**`);
  const header = headerLines.join('\n');

  if (!report.rows.length) {
    return appendReporter(
      [
        brandEmbed({
          title,
          description: `${header}\n\n${meta.emptyText}`,
        }),
      ],
      actor,
    );
  }

  const lines = reportLines(kind, report.rows);
  const embeds = [];
  let chunk = [];
  let size = header.length + 2;

  const flush = (first) => {
    embeds.push(
      brandEmbed({
        title: first ? title : `${title} · далі`,
        description: first ? `${header}\n\n${chunk.join('\n')}` : chunk.join('\n'),
      }),
    );
    chunk = [];
    size = 0;
  };

  for (const line of lines) {
    if (chunk.length && size + line.length + 1 > 3900) flush(embeds.length === 0);
    chunk.push(line);
    size += line.length + 1;
  }
  if (chunk.length) flush(embeds.length === 0);
  return appendReporter(embeds.slice(0, 10), actor);
}

function panelPayload(kind) {
  const meta = REPORTS[kind];
  return {
    embeds: [
      brandEmbed({
        title: meta.panelTitle,
        color: BRAND.color,
        description: meta.panelLines.join('\n'),
      }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(meta.openId)
          .setLabel(meta.buttonLabel)
          .setStyle(ButtonStyle.Danger),
      ),
    ],
  };
}

function datesModal(kind) {
  const meta = REPORTS[kind];
  const modal = new ModalBuilder().setCustomId(meta.datesId).setTitle('дати підрахунку');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('from')
        .setLabel('З дати')
        .setStyle(TextInputStyle.Short)
        .setMinLength(8)
        .setMaxLength(10)
        .setRequired(true)
        .setPlaceholder('01.12.2026'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('to')
        .setLabel('До дати')
        .setStyle(TextInputStyle.Short)
        .setMinLength(8)
        .setMaxLength(10)
        .setRequired(true)
        .setPlaceholder('28.12.2026'),
    ),
  );
  return modal;
}

function messageHasStatsButton(message, openIds) {
  return Boolean(
    message?.components?.some((row) =>
      row.components?.some((component) => openIds.includes(component.customId)),
    ),
  );
}

async function findPanelMessage(channel, botId, panelMessageId, openIds) {
  if (panelMessageId) {
    const saved = await channel.messages.fetch(panelMessageId).catch(() => null);
    if (saved) return saved;
  }
  const recent = await channel.messages.fetch({ limit: 30 }).catch(() => null);
  if (!recent) return null;
  return (
    [...recent.values()].find(
      (message) => message.author?.id === botId && messageHasStatsButton(message, openIds),
    ) || null
  );
}

async function removeLegacyKindPanel(guild, kind, keepChannelId) {
  const meta = REPORTS[kind];
  const botId = guild.client.user?.id;
  const openIds = kind === 'thefts' ? [THEFT_OPEN_ID, LEGACY_OPEN_ID] : [ROBBERY_OPEN_ID];
  const store = loadStore();
  const state = guildState(store, guild.id);

  for (const channelId of meta.legacyChannelIds || []) {
    if (!channelId || channelId === keepChannelId) continue;
    const channel =
      guild.channels.cache.get(channelId) ||
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel?.isTextBased?.()) continue;
    const message = await findPanelMessage(channel, botId, state[meta.panelKey], openIds);
    if (!message) continue;
    await message.delete().catch((error) => {
      console.warn(`[stats-contract] не вдалося прибрати стару кнопку ${kind}: ${error.message}`);
    });
  }
}

async function ensureKindPanel(guild, kind) {
  const meta = REPORTS[kind];
  const channelId = meta.channelId();
  if (!guild || !channelId) return null;

  const channel =
    guild.channels.cache.get(channelId) ||
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel?.isTextBased?.()) {
    console.warn(`[stats-contract] канал ${channelId} не знайдено на ${guild.id}`);
    return null;
  }

  await removeLegacyKindPanel(guild, kind, channel.id);

  const store = loadStore();
  const state = guildState(store, guild.id);
  const payload = panelPayload(kind);
  const botId = guild.client.user?.id;
  const openIds = kind === 'thefts' ? [THEFT_OPEN_ID, LEGACY_OPEN_ID] : [ROBBERY_OPEN_ID];
  let message = await findPanelMessage(channel, botId, state[meta.panelKey], openIds);

  if (message) {
    await message.edit(payload).catch(() => null);
  } else {
    message = await channel.send(payload).catch((error) => {
      console.warn(`[stats-contract] не вдалося поставити кнопку: ${error.message}`);
      return null;
    });
  }

  if (message) state[meta.panelKey] = message.id;
  saveStore(store);
  return { channel, message };
}

async function ensureStatsPanel(guild) {
  syncGuildFromContracts(guild.id);
  const thefts = await ensureKindPanel(guild, 'thefts');
  const robberies = await ensureKindPanel(guild, 'robberies');
  return { thefts, robberies };
}

async function refreshStatsPanels(client) {
  const guildIds = new Set([...allowedGuildIds(), ...client.guilds.cache.keys()]);
  for (const guildId of guildIds) {
    if (!isAllowedGuild(guildId)) continue;
    const guild =
      client.guilds.cache.get(guildId) || (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) continue;
    const result = await ensureStatsPanel(guild);
    if (result?.thefts?.message) {
      console.log(`[stats-contract] угони · канал ${result.thefts.channel.id}`);
    }
    if (result?.robberies?.message) {
      console.log(`[stats-contract] пограбування · канал ${result.robberies.channel.id}`);
    }
  }
}

function kindFromCustomId(customId) {
  if (
    customId === THEFT_OPEN_ID ||
    customId === THEFT_DATES_ID ||
    customId === LEGACY_OPEN_ID ||
    customId === LEGACY_DATES_ID
  ) {
    return 'thefts';
  }
  if (customId === ROBBERY_OPEN_ID || customId === ROBBERY_DATES_ID) return 'robberies';
  return null;
}

async function sendReport(interaction, kind, embeds) {
  const channelId = REPORTS[kind].resultChannelId();
  const channel =
    interaction.guild.channels.cache.get(channelId) ||
    (await interaction.guild.channels.fetch(channelId).catch(() => null));

  if (!channel?.isTextBased?.()) {
    await interaction.reply(errorReply(`канал звіту ${channelId} не знайдено`));
    return;
  }

  for (const embed of embeds) {
    await channel.send({ embeds: [embed] });
  }

  if (interaction.channelId !== channelId) {
    await interaction.reply({
      embeds: [
        brandEmbed({
          title: 'підрахунок готовий',
          description: `звіт надіслано в ${channel}`,
        }),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({
    embeds: [
      brandEmbed({
        title: 'підрахунок готовий',
        description: `звіт надіслано в ${channel}`,
      }),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function handleStatsInteraction(interaction) {
  const id = interaction.customId || '';
  const kind = kindFromCustomId(id);
  if (!kind) return false;

  if (interaction.isButton() && (id === THEFT_OPEN_ID || id === ROBBERY_OPEN_ID || id === LEGACY_OPEN_ID)) {
    await interaction.showModal(datesModal(kind));
    return true;
  }

  if (
    interaction.isModalSubmit() &&
    (id === THEFT_DATES_ID || id === ROBBERY_DATES_ID || id === LEGACY_DATES_ID)
  ) {
    let from = parseDateInput(interaction.fields.getTextInputValue('from'));
    let to = parseDateInput(interaction.fields.getTextInputValue('to'));
    if (!from || !to) {
      await interaction.reply(errorReply('вкажи дати у форматі `28.12.2026`'));
      return true;
    }
    if (from > to) [from, to] = [to, from];

    const report = buildReport(interaction.guildId, from, to, kind);
    await sendReport(interaction, kind, reportEmbeds(kind, from, to, report, interaction.user));
    return true;
  }

  return false;
}

function registerContractStats(client) {
  client.once(Events.ClientReady, () => {
    setTimeout(() => {
      refreshStatsPanels(client).catch((err) =>
        console.warn('[stats-contract] refresh panel:', err.message),
      );
    }, 5_000);
  });
}

module.exports = {
  THEFT_OPEN_ID,
  ROBBERY_OPEN_ID,
  recordContractEntries,
  syncGuildFromContracts,
  handleStatsInteraction,
  registerContractStats,
  ensureStatsPanel,
};
