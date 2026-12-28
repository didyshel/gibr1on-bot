const { SlashCommandBuilder } = require('discord.js');
const { brandEmbed, errorReply, BRAND } = require('../utils/style');
const { getFamilyCard, apiErrorText, serverId } = require('../utils/ngApi');

function rankLine(row) {
  if (!row) return '—';
  const prev = row.prevRank == null ? '' : ` · було #${row.prevRank}`;
  return `#${row.rank} · ${row.rating} реп.${prev}`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('family')
    .setDescription('Картка сім\'ї Nemiroff з API NG')
    .setDMPermission(false),

  async execute(interaction) {
    let card;
    try {
      card = await getFamilyCard();
    } catch (error) {
      return interaction.reply(errorReply(apiErrorText(error)));
    }

    const family = card.family || {};
    const current = (card.rating || []).find((row) => row.currentSeason) || card.rating?.[0];
    const wars = card.warSummary || {};
    const territories = Array.isArray(card.territories) ? card.territories : [];
    const color = Number.parseInt(String(family.color || '').replace('#', ''), 16);

    const seasonLines = (card.rating || [])
      .slice(0, 3)
      .map((row) => `${row.season}: ${rankLine(row)}`)
      .join('\n');

    const warLines = (card.wars || []).slice(0, 5).map((war) => {
      const vs =
        war.attacker?.id === family.id
          ? `vs ${war.defender?.name || '?'}`
          : `vs ${war.attacker?.name || '?'}`;
      const won = war.winnerFamilyId === family.id ? 'перемога' : 'поразка';
      return `${vs} · ${won}`;
    });

    await interaction.reply({
      embeds: [
        brandEmbed({
          title: `${family.name || 'Nemiroff'} [${family.tag || 'NMRF'}]`,
          color: Number.isFinite(color) ? color : BRAND.color,
          thumbnail: family.logoUrl || undefined,
          description: `сервер **${card.serverName || serverId()}** · id \`${family.id}\``,
          fields: [
            { name: 'склад', value: `\`${family.members ?? '—'}\``, inline: true },
            { name: 'рейтинг', value: current ? rankLine(current) : '—', inline: true },
            { name: 'території', value: `\`${territories.length}\``, inline: true },
            {
              name: 'війни 14 днів',
              value: `зіграно \`${wars.played ?? 0}\` · W \`${wars.won ?? 0}\` · L \`${wars.lost ?? 0}\`\nкіли \`${wars.kills ?? 0}\` · смерті \`${wars.deaths ?? 0}\``,
            },
            { name: 'сезони', value: seasonLines || '—' },
            { name: 'останні війни', value: warLines.join('\n') || 'немає' },
          ],
          footer: 'Nemiroff App · API NG',
        }),
      ],
    });
  },
};
