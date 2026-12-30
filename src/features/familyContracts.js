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
const { contractChannelId, contractResultChannelId } = require('../utils/config');
const { readJson, writeJson } = require('../utils/store');
const { brandEmbed, errorReply, successEmbed, BRAND } = require('../utils/style');
const { getFamilyCard, apiErrorText, familyTag } = require('../utils/ngApi');
const {
  recordContractEntries,
  handleStatsInteraction,
  registerContractStats,
} = require('./contractStats');

const FILE = 'contracts.json';
const REPORT_MODAL_ID = 'contract:report';
const CALC_MODAL_ID = 'contract:calc';
const OPEN_BUTTON_ID = 'contract:open';
const SAVE_PREFIX = 'contract:save:';
const PICK_PREFIX = 'contract:pick:';
const ADD_BUTTON_ID = 'contract:add';
const DONE_BUTTON_ID = 'contract:done';
const CANCEL_BUTTON_ID = 'contract:cancel';
const MEMBER_MODAL_ID = 'contract:member';
const CUSTOM_MODAL_ID = 'contract:custom';
const PANEL_BUTTON_LABEL = 'Внести контракт';
const pendingCalcs = new Map();
const drafts = new Map();
const PENDING_MS = 10 * 60 * 1000;
const CONTRACT_CHOICES = [
  { id: 'p1', label: 'Пограбування I' },
  { id: 'p2', label: 'Пограбування II' },
  { id: 'p3', label: 'Пограбування III' },
  { id: 'v1', label: 'Викрадення I' },
  { id: 'v2', label: 'Викрадення II' },
  { id: 'v3', label: 'Викрадення III' },
  { id: 'v4', label: 'Викрадення IV' },
  { id: 'v5', label: 'Викрадення V' },
];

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
      channelId: contractResultChannelId(),
      nextNumber: 1,
      items: [],
    };
  }
  store[guildId].channelId = contractResultChannelId() || store[guildId].channelId;
  if (!Array.isArray(store[guildId].items)) store[guildId].items = [];
  if (!Number.isFinite(store[guildId].nextNumber) || store[guildId].nextNumber < 1) {
    store[guildId].nextNumber = 1;
  }
  return store[guildId];
}

function parseParticipants(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];

  const chunks = text
    .split(/\n|;/)
    .flatMap((line) => line.split(/,(?![^(]*\))/))
    .map((part) => part.trim())
    .filter(Boolean);

  return chunks
    .map((chunk) => {
      const match = chunk.match(/^(.*?)(?:\s*[(\[]\s*(\d+)\s*[)\]])?$/);
      const name = String(match?.[1] || chunk).trim();
      const points = match?.[2] != null ? Number(match[2]) : null;
      return {
        name: name.slice(0, 64),
        points: Number.isFinite(points) ? points : null,
        amount: Number.isFinite(points) ? points : null,
        percent: null,
        staticId: null,
      };
    })
    .filter((item) => item.name);
}

function unitForContract(name, amounts) {
  const title = String(name || '');
  if (/викраден/i.test(title)) return 'угон';
  if (/пограбуванн/i.test(title) && /iii|3/i.test(title)) return 'внесок';
  if (amounts.some((n) => n >= 1000)) return 'внесок';
  if (/пограбуванн/i.test(title)) return 'дія';
  return 'внесок';
}

function unitLabel(unit, total) {
  if (unit === 'угон') return total === 1 ? 'угон' : 'угонів';
  if (unit === 'дія') return total === 1 ? 'дія' : 'дій';
  return 'внеску';
}

function normalizeLogText(raw) {
  return String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[«»""]/g, '"')
    .replace(/\r/g, '');
}

function parseContributionLine(line) {
  const text = normalizeLogText(line).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (/взяв контракт/i.test(text)) return { type: 'take', raw: text };
  if (/виконав контракт/i.test(text)) {
    const contract = (text.match(/"([^"]+)"/) || [])[1] || null;
    const when = (text.match(/(\d{2}\.\d{2}\.\d{4}\s+\d{1,2}:\d{2})/) || [])[1] || null;
    return { type: 'done', contract, when, raw: text };
  }

  const contrib = text.match(
    /^(.*?)\s+(\d{1,8}|—|-)\s+.*?внесок у контракт.*?"([^"]+)".*?внесок\s+(\d+)\s*\((\d+(?:[.,]\d+)?)\s*%\)(?:\s+(\d{2}\.\d{2}\.\d{4}\s+\d{1,2}:\d{2}))?/i,
  );
  if (contrib) {
    return {
      type: 'contrib',
      name: contrib[1].replace(/[|]/g, ' ').trim(),
      staticId: /^\d+$/.test(contrib[2]) ? contrib[2] : null,
      contract: contrib[3].trim(),
      amount: Number(contrib[4]),
      percent: Number(String(contrib[5]).replace(',', '.')),
      when: contrib[6] || null,
      raw: text,
    };
  }

  const loose = text.match(
    /^(.*?)\s+(\d{1,8})\s+(\d+)\s*(?:\((\d+(?:[.,]\d+)?)\s*%\))?$/,
  );
  if (loose) {
    return {
      type: 'contrib',
      name: loose[1].trim(),
      staticId: loose[2],
      contract: null,
      amount: Number(loose[3]),
      percent: loose[4] != null ? Number(String(loose[4]).replace(',', '.')) : null,
      when: null,
      raw: text,
    };
  }

  return null;
}

function parseTabletLog(raw, fallbackContract = '') {
  const lines = normalizeLogText(raw)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const groups = new Map();
  const completed = new Set();

  const touch = (contract, when) => {
    const key = `${contract || fallbackContract || 'контракт'}|${when || ''}`;
    if (!groups.has(key)) {
      groups.set(key, {
        name: contract || fallbackContract || 'контракт',
        when: when || null,
        people: [],
        completed: false,
      });
    }
    return groups.get(key);
  };

  for (const line of lines) {
    const parsed = parseContributionLine(line);
    if (!parsed) continue;
    if (parsed.type === 'done' && parsed.contract) {
      completed.add(`${parsed.contract}|${parsed.when || ''}`);
      const group = touch(parsed.contract, parsed.when);
      group.completed = true;
      continue;
    }
    if (parsed.type !== 'contrib') continue;
    const group = touch(parsed.contract, parsed.when);
    const existing = group.people.find(
      (person) =>
        (parsed.staticId && person.staticId === parsed.staticId) ||
        (!parsed.staticId && person.name === parsed.name),
    );
    if (existing) {
      existing.amount += parsed.amount;
      if (parsed.percent != null) existing.percent = parsed.percent;
    } else {
      group.people.push({
        name: parsed.name.slice(0, 64),
        staticId: parsed.staticId,
        amount: parsed.amount,
        percent: parsed.percent,
        points: parsed.amount,
      });
    }
  }

  const contracts = [...groups.values()]
    .filter((group) => group.people.length)
    .map((group) => {
      const total = group.people.reduce((sum, person) => sum + person.amount, 0);
      const unit = unitForContract(group.name, group.people.map((person) => person.amount));
      const people = group.people
        .map((person) => ({
          ...person,
          share: total > 0 ? Math.round((person.amount / total) * 1000) / 10 : 0,
        }))
        .sort((a, b) => {
          const ap = Number.isFinite(a.percent) ? a.percent : a.share;
          const bp = Number.isFinite(b.percent) ? b.percent : b.share;
          return bp - ap || b.amount - a.amount || a.name.localeCompare(b.name, 'uk');
        });
      const gamePercent = people.reduce(
        (sum, person) => sum + (Number.isFinite(person.percent) ? person.percent : 0),
        0,
      );
      const percentMismatch = people.some(
        (person) =>
          Number.isFinite(person.percent) && Math.abs(person.percent - person.share) > 3,
      );
      return {
        ...group,
        people,
        total,
        unit,
        gamePercent: Math.round(gamePercent * 10) / 10,
        percentMismatch,
        incomplete: gamePercent > 0 && gamePercent < 95,
        completed: group.completed || completed.has(`${group.name}|${group.when || ''}`),
      };
    });

  return { contracts, lines: lines.length };
}

function formatPerson(person, unit, preferLogPercent) {
  const id = person.staticId ? ` · ${person.staticId}` : '';
  const pct = preferLogPercent && Number.isFinite(person.percent) ? person.percent : person.share;
  return `**${person.name}**${id} — **${person.amount}** · ${pct}%`;
}

function calcEmbeds(result) {
  return result.contracts.map((contract) => {
    const preferLogPercent = contract.percentMismatch || contract.gamePercent > 0;
    const lines = contract.people.map((person) =>
      formatPerson(person, contract.unit, preferLogPercent),
    );
    const percentNote =
      contract.gamePercent > 0
        ? `сума відсотків з логу: **${contract.gamePercent}%**`
        : 'відсотки пораховані від суми внеску';
    return brandEmbed({
      title: `Підрахунок «${contract.name}»`,
      color: BRAND.color,
      description: [
        contract.when ? `час логу: ${contract.when}` : null,
        contract.completed ? 'у логу є відмітка **Виконав контракт**' : null,
        `учасників: **${contract.people.length}** · разом: **${contract.total}** ${unitLabel(contract.unit, contract.total)}`,
        percentNote,
        contract.incomplete ? 'схоже, вставлені не всі рядки цього контракту' : null,
        contract.percentMismatch
          ? 'для цього контракту дивись відсоток з планшета: сирі числа не складаються в ту саму шкалу'
          : null,
        '',
        ...lines,
      ]
        .filter((line) => line != null)
        .join('\n')
        .slice(0, 4000),
      footer: `Nemiroff · ${familyTag()}`,
    });
  });
}

function formatParticipants(participants) {
  return participants
    .map((item) => {
      const amount = item.amount ?? item.points;
      const id = item.staticId ? ` [${item.staticId}]` : '';
      if (amount == null) return `${item.name}${id}`;
      const pct = Number.isFinite(item.percent) ? `, ${item.percent}%` : '';
      return `${item.name}${id} (${amount}${pct})`;
    })
    .join(', ');
}

function sumPoints(participants) {
  return participants.reduce(
    (sum, item) => sum + (Number.isFinite(item.amount ?? item.points) ? item.amount ?? item.points : 0),
    0,
  );
}

function contractKindLabel(entry) {
  const name = String(entry?.name || '');
  const unit = String(entry?.unit || '');
  if (unit === 'угон' || /викраден/i.test(name)) return 'Викрадення';
  return 'Пограбування';
}

function contractEmbed(entry) {
  const mention = entry.reporterId ? `<@${entry.reporterId}>` : entry.reporterName || 'невідомо';
  const staticPart = entry.staticId ? ` | ${entry.staticId}` : '';
  const when = Math.floor((entry.at || Date.now()) / 1000);
  const unit = entry.unit || 'внесок';
  const people = (entry.participants || [])
    .map((item) => {
      const amount = item.amount ?? item.points;
      const id = item.staticId ? ` · ${item.staticId}` : '';
      const pct = Number.isFinite(item.percent)
        ? ` · ${item.percent}%`
        : Number.isFinite(item.share)
          ? ` · ${item.share}%`
          : '';
      return `**${item.name}**${id} — ${amount ?? '—'}${pct}`;
    })
    .join('\n');

  return brandEmbed({
    title: `Звіт контракту "${contractKindLabel(entry)}" №${entry.number}`,
    color: 0x3ba55d,
    description: [
      `**${entry.name}**`,
      `🟢 **Виконано.** Разом **${entry.points}** ${unitLabel(unit, entry.points)}.`,
      people,
      '',
      `Результати вніс ${mention}${staticPart}.`,
      `Контракт №${entry.number} · <t:${when}:f>`,
    ].join('\n'),
    footer: `Nemiroff · ${familyTag()}`,
  });
}

function buildPasteModal(customId, title) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('logs')
        .setLabel('Рядки з планшета сім\'ї')
        .setStyle(TextInputStyle.Paragraph)
        .setMinLength(8)
        .setMaxLength(4000)
        .setRequired(true)
        .setPlaceholder('Ezekiel Nemiroff 395 Внесок у контракт «Викрадення V» · внесок 21 (35%)'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('contract')
        .setLabel('Назва, якщо її немає в рядках')
        .setStyle(TextInputStyle.Short)
        .setMinLength(0)
        .setMaxLength(80)
        .setRequired(false)
        .setPlaceholder('Викрадення V'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('static')
        .setLabel('Твій static ID у грі')
        .setStyle(TextInputStyle.Short)
        .setMinLength(0)
        .setMaxLength(12)
        .setRequired(false)
        .setPlaceholder('395'),
    ),
  );
  return modal;
}

function panelRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(OPEN_BUTTON_ID)
      .setLabel(PANEL_BUTTON_LABEL)
      .setStyle(ButtonStyle.Danger),
  );
}

function panelPayload(family) {
  return {
    embeds: [
      brandEmbed({
        title: 'Внесення контракту',
        color: BRAND.color,
        thumbnail: family?.logoUrl || undefined,
        description: [
          family
            ? `сім'я **${family.name}** [${family.tag}]`
            : `сім'я Nemiroff [${familyTag()}]`,
          'натисни кнопку, обери контракт і додай учасників.',
          'для кожного: нік, static ID і значення з планшета.',
        ].join('\n'),
      }),
    ],
    components: [panelRow()],
  };
}

function messageHasContractButton(message) {
  return Boolean(
    message?.components?.some((row) =>
      row.components?.some((component) => component.customId === OPEN_BUTTON_ID),
    ),
  );
}

function buildReportModal() {
  return buildPasteModal(REPORT_MODAL_ID, 'результати контракту');
}

function buildCalcModal() {
  return buildPasteModal(CALC_MODAL_ID, 'підрахунок контракту');
}

function draftKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

function getDraft(guildId, userId) {
  const hit = drafts.get(draftKey(guildId, userId));
  if (!hit) return null;
  if (Date.now() - hit.at > PENDING_MS) {
    drafts.delete(draftKey(guildId, userId));
    return null;
  }
  return hit;
}

function putDraft(guildId, userId, draft) {
  drafts.set(draftKey(guildId, userId), { ...draft, at: Date.now() });
}

function clearDraft(guildId, userId) {
  drafts.delete(draftKey(guildId, userId));
}

function summarizeDraft(draft) {
  const total = draft.people.reduce((sum, person) => sum + person.amount, 0);
  const unit = unitForContract(
    draft.contract,
    draft.people.map((person) => person.amount),
  );
  const people = draft.people
    .map((person) => ({
      ...person,
      points: person.amount,
      share: total > 0 ? Math.round((person.amount / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'uk'));
  return {
    contracts: [
      {
        name: draft.contract,
        when: null,
        people,
        total,
        unit,
        gamePercent: people.reduce(
          (sum, person) => sum + (Number.isFinite(person.percent) ? person.percent : 0),
          0,
        ),
        percentMismatch: false,
        incomplete: false,
        completed: false,
      },
    ],
  };
}

function pickerPayload() {
  const robbery = CONTRACT_CHOICES.filter((item) => item.id.startsWith('p')).map((item) =>
    new ButtonBuilder()
      .setCustomId(`${PICK_PREFIX}${item.id}`)
      .setLabel(item.label)
      .setStyle(ButtonStyle.Danger),
  );
  const theft = CONTRACT_CHOICES.filter((item) => item.id.startsWith('v')).map((item) =>
    new ButtonBuilder()
      .setCustomId(`${PICK_PREFIX}${item.id}`)
      .setLabel(item.label)
      .setStyle(ButtonStyle.Secondary),
  );
  return {
    embeds: [
      brandEmbed({
        title: 'новий контракт',
        description: 'обери контракт, потім додай учасників по одному.',
      }),
    ],
    components: [
      new ActionRowBuilder().addComponents(...robbery),
      new ActionRowBuilder().addComponents(...theft),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`${PICK_PREFIX}other`)
          .setLabel('Інша назва')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(CANCEL_BUTTON_ID)
          .setLabel('Скасувати')
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
    flags: MessageFlags.Ephemeral,
  };
}

function draftPayload(draft) {
  const lines = draft.people.length
    ? draft.people.map(
        (person, index) =>
          `${index + 1}. **${person.name}** · ${person.staticId} · **${person.amount}**${
            Number.isFinite(person.percent) ? ` · ${person.percent}%` : ''
          }`,
      )
    : ['ще нікого не додано'];
  return {
    embeds: [
      brandEmbed({
        title: `Контракт «${draft.contract}»`,
        description: [
          'додавай учасників по одному: нік, static ID і значення.',
          '',
          ...lines,
        ].join('\n'),
      }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(ADD_BUTTON_ID)
          .setLabel('Додати учасника')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(DONE_BUTTON_ID)
          .setLabel('Порахувати')
          .setStyle(ButtonStyle.Success)
          .setDisabled(!draft.people.length),
        new ButtonBuilder()
          .setCustomId(CANCEL_BUTTON_ID)
          .setLabel('Скасувати')
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function buildMemberModal() {
  const modal = new ModalBuilder().setCustomId(MEMBER_MODAL_ID).setTitle('учасник контракту');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('nick')
        .setLabel('Нік у грі')
        .setStyle(TextInputStyle.Short)
        .setMinLength(2)
        .setMaxLength(32)
        .setRequired(true)
        .setPlaceholder('Ezekiel Nemiroff'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('static')
        .setLabel('Static ID')
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(12)
        .setRequired(true)
        .setPlaceholder('395'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('amount')
        .setLabel('Значення з планшета')
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(10)
        .setRequired(true)
        .setPlaceholder('21'),
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('percent')
        .setLabel('Відсоток, якщо є в планшеті')
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(6)
        .setRequired(false)
        .setPlaceholder('35'),
    ),
  );
  return modal;
}

function buildCustomContractModal() {
  const modal = new ModalBuilder().setCustomId(CUSTOM_MODAL_ID).setTitle('назва контракту');
  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('name')
        .setLabel('Назва контракту')
        .setStyle(TextInputStyle.Short)
        .setMinLength(2)
        .setMaxLength(80)
        .setRequired(true)
        .setPlaceholder('Викрадення V'),
    ),
  );
  return modal;
}

function pendingKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

function putPending(guildId, userId, payload) {
  pendingCalcs.set(pendingKey(guildId, userId), { ...payload, at: Date.now() });
}

function takePending(guildId, userId) {
  const key = pendingKey(guildId, userId);
  const hit = pendingCalcs.get(key);
  if (!hit) return null;
  pendingCalcs.delete(key);
  if (Date.now() - hit.at > PENDING_MS) return null;
  return hit;
}

function saveRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${SAVE_PREFIX}${userId}`)
      .setLabel('Записати в історію')
      .setStyle(ButtonStyle.Success),
  );
}

async function resolveLogChannel(guild, channelId) {
  if (!channelId) return null;
  const channel =
    guild.channels.cache.get(channelId) ||
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel?.isTextBased?.()) return null;
  return channel;
}

async function familyCardSafe() {
  try {
    return await getFamilyCard();
  } catch (error) {
    return { error };
  }
}

function readPaste(interaction) {
  const logs = interaction.fields.getTextInputValue('logs');
  const fallback = String(interaction.fields.getTextInputValue('contract') || '').trim();
  const staticRaw = String(interaction.fields.getTextInputValue('static') || '').trim();
  const staticId = /^\d{1,12}$/.test(staticRaw) ? staticRaw : null;
  return { logs, fallback, staticId, staticRaw };
}

async function postContracts(interaction, contracts, staticId) {
  const store = loadStore();
  const state = guildState(store, interaction.guildId);
  const channelId = contractResultChannelId() || state.channelId;
  if (!channelId) {
    return { error: 'канал підсумків ще не поставлений' };
  }
  const channel = await resolveLogChannel(interaction.guild, channelId);
  if (!channel) {
    return { error: 'канал підсумків не знайдено' };
  }

  const saved = [];
  for (const contract of contracts) {
    const entry = {
      number: state.nextNumber,
      name: String(contract.name || 'контракт').slice(0, 80),
      points: contract.total,
      unit: contract.unit,
      participants: contract.people,
      reporterId: interaction.user.id,
      reporterName: interaction.member?.displayName || interaction.user.username,
      staticId,
      at: Date.now(),
    };
    const sent = await channel.send({ embeds: [contractEmbed(entry)] }).catch(() => null);
    if (!sent) return { error: 'не вдалося написати в канал підсумків', saved };
    entry.messageId = sent.id;
    state.items.push(entry);
    state.nextNumber += 1;
    saved.push(entry);
  }

  if (state.items.length > 300) state.items = state.items.slice(-300);
  saveStore(store);
  recordContractEntries(interaction.guildId, saved);
  return { channel, saved };
}

async function handleContractsInteraction(interaction) {
  if (String(interaction.customId || '').startsWith('contract:stats')) {
    return handleStatsInteraction(interaction);
  }

  if (interaction.isButton() && interaction.customId === OPEN_BUTTON_ID) {
    clearDraft(interaction.guildId, interaction.user.id);
    await interaction.reply(pickerPayload());
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith(PICK_PREFIX)) {
    const choice = interaction.customId.slice(PICK_PREFIX.length);
    if (choice === 'other') {
      await interaction.showModal(buildCustomContractModal());
      return true;
    }
    const picked = CONTRACT_CHOICES.find((item) => item.id === choice);
    if (!picked) {
      await interaction.reply(errorReply('невідомий контракт'));
      return true;
    }
    const draft = { contract: picked.label, people: [] };
    putDraft(interaction.guildId, interaction.user.id, draft);
    await interaction.update(draftPayload(draft));
    return true;
  }

  if (interaction.isButton() && interaction.customId === ADD_BUTTON_ID) {
    const draft = getDraft(interaction.guildId, interaction.user.id);
    if (!draft) {
      await interaction.reply(errorReply('чернетка застаріла · натисни кнопку ще раз'));
      return true;
    }
    await interaction.showModal(buildMemberModal());
    return true;
  }

  if (interaction.isButton() && interaction.customId === CANCEL_BUTTON_ID) {
    clearDraft(interaction.guildId, interaction.user.id);
    await interaction.update({
      embeds: [brandEmbed({ title: 'скасовано', description: 'контракт не записано' })],
      components: [],
    });
    return true;
  }

  if (interaction.isButton() && interaction.customId === DONE_BUTTON_ID) {
    const draft = getDraft(interaction.guildId, interaction.user.id);
    if (!draft?.people?.length) {
      await interaction.reply(errorReply('спочатку додай хоча б одного учасника'));
      return true;
    }
    const parsed = summarizeDraft(draft);
    const embeds = calcEmbeds(parsed).slice(0, 10);
    const posted = await postContracts(interaction, parsed.contracts, null);
    if (posted.error) {
      embeds.push(
        brandEmbed({
          title: 'в історію не записано',
          color: BRAND.warn,
          description: posted.error,
        }),
      );
    }
    clearDraft(interaction.guildId, interaction.user.id);
    await interaction.update({
      embeds: embeds.slice(0, 10),
      components: [],
    });
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId === CUSTOM_MODAL_ID) {
    const name = interaction.fields.getTextInputValue('name').trim();
    if (name.length < 2) {
      await interaction.reply(errorReply('вкажи назву контракту'));
      return true;
    }
    const draft = { contract: name.slice(0, 80), people: [] };
    putDraft(interaction.guildId, interaction.user.id, draft);
    if (interaction.isFromMessage()) {
      await interaction.update(draftPayload(draft));
    } else {
      await interaction.reply({ ...draftPayload(draft), flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (interaction.isModalSubmit() && interaction.customId === MEMBER_MODAL_ID) {
    const draft = getDraft(interaction.guildId, interaction.user.id);
    if (!draft) {
      await interaction.reply(errorReply('чернетка застаріла · натисни кнопку ще раз'));
      return true;
    }

    const name = interaction.fields.getTextInputValue('nick').trim();
    const staticId = interaction.fields.getTextInputValue('static').trim();
    const amountRaw = interaction.fields.getTextInputValue('amount').trim().replace(',', '.');
    const percentRaw = String(interaction.fields.getTextInputValue('percent') || '')
      .trim()
      .replace(',', '.')
      .replace('%', '');

    if (!/^\d{1,12}$/.test(staticId)) {
      await interaction.reply(errorReply('static ID має бути числом'));
      return true;
    }
    const amount = Number(amountRaw);
    if (!Number.isFinite(amount) || amount < 0) {
      await interaction.reply(errorReply('значення має бути числом'));
      return true;
    }
    let percent = null;
    if (percentRaw) {
      percent = Number(percentRaw);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        await interaction.reply(errorReply('відсоток має бути від 0 до 100'));
        return true;
      }
    }

    const person = {
      name: name.slice(0, 32),
      staticId,
      amount: Math.round(amount),
      percent,
    };
    const existing = draft.people.findIndex((item) => item.staticId === staticId);
    if (existing >= 0) draft.people[existing] = person;
    else draft.people.push(person);
    putDraft(interaction.guildId, interaction.user.id, draft);

    if (interaction.isFromMessage()) {
      await interaction.update(draftPayload(draft));
    } else {
      await interaction.reply({ ...draftPayload(draft), flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  if (interaction.isModalSubmit() && (interaction.customId === REPORT_MODAL_ID || interaction.customId === CALC_MODAL_ID)) {
    const { logs, fallback, staticId, staticRaw } = readPaste(interaction);
    if (staticRaw && !staticId) {
      await interaction.reply(errorReply('static ID має бути числом'));
      return true;
    }

    const parsed = parseTabletLog(logs, fallback);
    if (!parsed.contracts.length) {
      await interaction.reply(
        errorReply(
          'не знайшов внесків. Встав рядки виду: `Нік 395 Внесок у контракт «Викрадення V» · внесок 21 (35%)`',
        ),
      );
      return true;
    }

    if (interaction.customId === CALC_MODAL_ID) {
      putPending(interaction.guildId, interaction.user.id, { contracts: parsed.contracts, staticId });
      const store = loadStore();
      const canSave = Boolean(contractResultChannelId() || guildState(store, interaction.guildId).channelId);
      await interaction.reply({
        embeds: calcEmbeds(parsed).slice(0, 10),
        components: canSave ? [saveRow(interaction.user.id)] : [],
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const embeds = calcEmbeds(parsed).slice(0, 10);
    if (contractResultChannelId()) {
      const posted = await postContracts(interaction, parsed.contracts, staticId);
      if (posted.error) {
        embeds.push(
          brandEmbed({
            title: 'в історію не записано',
            color: BRAND.warn,
            description: posted.error,
          }),
        );
      }
    }

    await interaction.reply({
      embeds: embeds.slice(0, 10),
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (interaction.isButton() && interaction.customId.startsWith(SAVE_PREFIX)) {
    const ownerId = interaction.customId.slice(SAVE_PREFIX.length);
    if (ownerId !== interaction.user.id) {
      await interaction.reply(errorReply('цей підрахунок відкрив інший користувач'));
      return true;
    }
    const pending = takePending(interaction.guildId, interaction.user.id);
    if (!pending) {
      await interaction.reply(errorReply('підрахунок застарів · натисни кнопку ще раз'));
      return true;
    }
    const posted = await postContracts(interaction, pending.contracts, pending.staticId);
    if (posted.error) {
      await interaction.reply(errorReply(posted.error));
      return true;
    }
    await interaction.update({
      embeds: [
        successEmbed({
          title: 'контракт записано',
          description: posted.saved
            .map((entry) => `№${entry.number} · **${entry.name}** · ${entry.points}`)
            .concat([`підсумок: ${posted.channel}`])
            .join('\n'),
        }),
      ],
      components: [],
    });
    return true;
  }

  return false;
}

async function findPanelMessage(channel, botId, panelMessageId) {
  if (panelMessageId) {
    const saved = await channel.messages.fetch(panelMessageId).catch(() => null);
    if (saved) return saved;
  }
  const recent = await channel.messages.fetch({ limit: 30 }).catch(() => null);
  if (!recent) return null;
  return [...recent.values()].find(
    (message) => message.author?.id === botId && messageHasContractButton(message),
  ) || null;
}

async function ensureContractPanel(guild, channelOverride = null) {
  const channelId = channelOverride?.id || contractChannelId();
  if (!guild || !channelId) return null;

  const channel =
    channelOverride ||
    guild.channels.cache.get(channelId) ||
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel?.isTextBased?.()) {
    console.warn(`[contract] канал ${channelId} не знайдено на ${guild.id}`);
    return null;
  }

  const store = loadStore();
  const state = guildState(store, guild.id);
  state.channelId = contractResultChannelId() || channel.id;
  state.panelChannelId = channel.id;

  const card = await familyCardSafe();
  const family = card.family || null;
  const payload = panelPayload(family);
  const botId = guild.client.user?.id;
  let message = await findPanelMessage(channel, botId, state.panelMessageId);

  if (message) {
    await message.edit(payload).catch(() => null);
  } else {
    message = await channel.send(payload).catch((error) => {
      console.warn(`[contract] не вдалося поставити кнопку: ${error.message}`);
      return null;
    });
  }

  if (message) state.panelMessageId = message.id;
  saveStore(store);
  return { channel, message, family, apiError: card.error ? apiErrorText(card.error) : null };
}

async function setupChannel(interaction, channel) {
  const store = loadStore();
  const state = guildState(store, interaction.guildId);
  state.channelId = contractResultChannelId() || channel.id;
  state.panelChannelId = channel.id;
  saveStore(store);
  return ensureContractPanel(interaction.guild, channel);
}

async function refreshContractPanels(client) {
  const guildIds = new Set([...allowedGuildIds(), ...client.guilds.cache.keys()]);
  for (const guildId of guildIds) {
    if (!isAllowedGuild(guildId)) continue;
    const guild = client.guilds.cache.get(guildId) || (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) continue;
    const result = await ensureContractPanel(guild);
    if (result?.message) {
      console.log(`[contract] кнопка в каналі ${result.channel.id}`);
    }
  }
}

function registerFamilyContracts(client) {
  registerContractStats(client);
  client.once(Events.ClientReady, () => {
    setTimeout(() => {
      refreshContractPanels(client).catch((err) =>
        console.warn('[contract] refresh panel:', err.message),
      );
    }, 4_000);
  });
}

function listRecent(guildId, limit = 8) {
  const store = loadStore();
  const state = guildState(store, guildId);
  return {
    channelId: state.channelId,
    nextNumber: state.nextNumber,
    items: state.items.slice(-limit).reverse(),
  };
}

module.exports = {
  REPORT_MODAL_ID,
  CALC_MODAL_ID,
  loadStore,
  guildState,
  parseParticipants,
  parseTabletLog,
  contractEmbed,
  buildReportModal,
  buildCalcModal,
  handleContractsInteraction,
  setupChannel,
  registerFamilyContracts,
  listRecent,
  familyCardSafe,
};
