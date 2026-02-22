import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
} from "discord.js";
import { SessionManager } from "../sessions/manager.js";
import { SessionStore } from "../sessions/store.js";

export const commands = [
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("List all active sessions with channel names and last activity"),

  new SlashCommandBuilder()
    .setName("sessions")
    .setDescription("Show all channel → session mappings"),

  new SlashCommandBuilder()
    .setName("reset")
    .setDescription("Clear session for a channel")
    .addChannelOption((opt) =>
      opt
        .setName("channel")
        .setDescription("Channel to reset (defaults to current)")
        .addChannelTypes(ChannelType.GuildText)
        .setRequired(false)
    ),
];

export function handleCommand(
  interaction: ChatInputCommandInteraction,
  manager: SessionManager,
  store: SessionStore,
  agentName: string
): void {
  switch (interaction.commandName) {
    case "status":
      handleStatus(interaction, store, manager, agentName);
      break;
    case "sessions":
      handleSessions(interaction, store);
      break;
    case "reset":
      handleReset(interaction, manager);
      break;
  }
}

async function handleStatus(
  interaction: ChatInputCommandInteraction,
  store: SessionStore,
  manager: SessionManager,
  agentName: string
): Promise<void> {
  const sessions = store.listSessions();
  if (sessions.length === 0) {
    await interaction.reply({ content: `**${agentName}** — No active sessions.`, ephemeral: true });
    return;
  }

  const lines = sessions.map((s) => {
    const processing = manager.isProcessing(s.channel_id) ? " (busy)" : "";
    const name = s.name ?? `<#${s.channel_id}>`;
    return `**${name}**${processing}\n  Session: \`${s.session_id.slice(0, 8)}...\`\n  Last used: ${s.last_used}`;
  });

  await interaction.reply({
    content: `**${agentName} — Active Sessions (${sessions.length})**\n\n${lines.join("\n\n")}`,
    ephemeral: true,
  });
}

async function handleSessions(
  interaction: ChatInputCommandInteraction,
  store: SessionStore
): Promise<void> {
  const sessions = store.listSessions();
  if (sessions.length === 0) {
    await interaction.reply({ content: "No sessions.", ephemeral: true });
    return;
  }

  const lines = sessions.map(
    (s) => `<#${s.channel_id}> → \`${s.session_id.slice(0, 12)}...\``
  );

  await interaction.reply({
    content: lines.join("\n"),
    ephemeral: true,
  });
}

async function handleReset(
  interaction: ChatInputCommandInteraction,
  manager: SessionManager
): Promise<void> {
  const channelOpt = interaction.options.getChannel("channel");
  const channelId = channelOpt?.id ?? interaction.channelId;

  manager.resetChannel(channelId);

  await interaction.reply({
    content: `Session for <#${channelId}> has been reset.`,
    ephemeral: true,
  });
}
