const { SlashCommandBuilder, ChannelType } = require('discord.js');
const { errorReply, successEmbed } = require('../utils/style');
const { setupChannel } = require('../features/familyContracts');
const { familyTag } = require('../utils/ngApi');
const { contractChannelId } = require('../utils/config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('contract')
    .setDescription('Поставити кнопку контрактів Nemiroff')
    .setDMPermission(false)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Канал, де буде кнопка внесення контракту')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(false),
    ),

  async execute(interaction) {
    const channel =
      interaction.options.getChannel('channel') ||
      interaction.guild.channels.cache.get(contractChannelId()) ||
      (await interaction.guild.channels.fetch(contractChannelId()).catch(() => null));
    if (!channel?.isTextBased?.()) {
      return interaction.reply(errorReply(`канал кнопки ${contractChannelId()} не знайдено`));
    }
    const me = interaction.guild.members.me;
    const perms = channel.permissionsFor(me);
    if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
      return interaction.reply(errorReply('боту потрібні права писати і ставити embed у цей канал'));
    }

    const result = await setupChannel(interaction, channel);
    const extra = result.apiError ? `\nAPI: ${result.apiError}` : '';
    return interaction.reply({
      embeds: [
        successEmbed({
          title: 'кнопка контрактів',
          description: `${channel} · кнопка **Внести контракт**. Підсумки йдуть в окремий канал.${extra}`,
        }),
      ],
    });
  },
};
