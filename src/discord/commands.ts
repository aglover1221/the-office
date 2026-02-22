import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ChannelType,
  TextChannel,
  WebhookClient,
} from "discord.js";
import { randomUUID } from "crypto";
import { SessionManager, ChannelMessage } from "../sessions/manager.js";
import { SessionStore } from "../sessions/store.js";
import { formatChannelMessage, sendTyping, sendViaWebhook } from "./output.js";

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

  new SlashCommandBuilder()
    .setName("spawn")
    .setDescription("Spawn a new agent in this channel")
    .addStringOption((opt) =>
      opt
        .setName("name")
        .setDescription("Agent name (displayed in Discord)")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("description")
        .setDescription("Agent description / system context")
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("despawn")
    .setDescription("Remove an agent from this channel")
    .addStringOption((opt) =>
      opt
        .setName("name")
        .setDescription("Agent name to remove")
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Send a message to a specific agent")
    .addStringOption((opt) =>
      opt
        .setName("agent")
        .setDescription("Agent name")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("message")
        .setDescription("Message to send")
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("agents")
    .setDescription("List all agents in this channel"),
];

// Cache of active webhook clients, keyed by agent ID
const webhookClients = new Map<string, WebhookClient>();

export function getWebhookClient(agentId: string, webhookId: string, webhookToken: string): WebhookClient {
  let client = webhookClients.get(agentId);
  if (!client) {
    client = new WebhookClient({ id: webhookId, token: webhookToken });
    webhookClients.set(agentId, client);
  }
  return client;
}

export function initWebhookClients(store: SessionStore): void {
  const agents = store.listAgents();
  for (const agent of agents) {
    getWebhookClient(agent.id, agent.webhook_id, agent.webhook_token);
  }
  if (agents.length > 0) {
    console.log(`Reconnected ${agents.length} webhook client(s)`);
  }
}

export function handleCommand(
  interaction: ChatInputCommandInteraction,
  manager: SessionManager,
  store: SessionStore,
  agentName: string,
  getChannelContext?: (channel: TextChannel) => Promise<string | null>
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
    case "spawn":
      handleSpawn(interaction, store);
      break;
    case "despawn":
      handleDespawn(interaction, store, manager);
      break;
    case "ask":
      handleAsk(interaction, store, manager, getChannelContext);
      break;
    case "agents":
      handleAgents(interaction, store, manager);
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

async function handleSpawn(
  interaction: ChatInputCommandInteraction,
  store: SessionStore
): Promise<void> {
  const name = interaction.options.getString("name", true);
  const description = interaction.options.getString("description") ?? undefined;
  const channelId = interaction.channelId;

  // Check for duplicate
  const existing = store.getAgentByName(name, channelId);
  if (existing) {
    await interaction.reply({
      content: `Agent **${name}** already exists in this channel.`,
      ephemeral: true,
    });
    return;
  }

  // Must be a text channel to create webhooks
  const channel = interaction.channel;
  if (!(channel instanceof TextChannel)) {
    await interaction.reply({
      content: "Agents can only be spawned in text channels.",
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  try {
    // Create Discord webhook
    const webhook = await channel.createWebhook({ name });
    const agentId = randomUUID();

    // Store in DB
    store.createAgent({
      id: agentId,
      name,
      description,
      channelId,
      webhookId: webhook.id,
      webhookToken: webhook.token!,
    });

    // Cache the webhook client
    getWebhookClient(agentId, webhook.id, webhook.token!);

    const descLine = description ? `\nDescription: *${description}*` : "";
    await interaction.editReply({
      content: `Spawned agent **${name}** in this channel.${descLine}\n\nUse \`/ask agent:${name} message:...\` to talk to them.`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await interaction.editReply({ content: `Failed to spawn agent: ${msg}` });
  }
}

async function handleDespawn(
  interaction: ChatInputCommandInteraction,
  store: SessionStore,
  manager: SessionManager
): Promise<void> {
  const name = interaction.options.getString("name", true);
  const channelId = interaction.channelId;

  const agent = store.getAgentByName(name, channelId);
  if (!agent) {
    await interaction.reply({
      content: `No agent named **${name}** in this channel.`,
      ephemeral: true,
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  try {
    // Delete the Discord webhook
    const webhookClient = webhookClients.get(agent.id);
    if (webhookClient) {
      await webhookClient.delete().catch(() => {});
      webhookClients.delete(agent.id);
    }

    // Clear the agent's session
    const sessionKey = `agent:${agent.id}:${channelId}`;
    manager.resetChannel(sessionKey);

    // Remove from DB
    store.deleteAgent(agent.id);

    await interaction.editReply({
      content: `Agent **${name}** has been despawned.`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await interaction.editReply({ content: `Failed to despawn agent: ${msg}` });
  }
}

async function handleAsk(
  interaction: ChatInputCommandInteraction,
  store: SessionStore,
  manager: SessionManager,
  getChannelContext?: (channel: TextChannel) => Promise<string | null>
): Promise<void> {
  const agentName = interaction.options.getString("agent", true);
  const userMessage = interaction.options.getString("message", true);
  const channelId = interaction.channelId;

  const agent = store.getAgentByName(agentName, channelId);
  if (!agent) {
    await interaction.reply({
      content: `No agent named **${agentName}** in this channel. Use \`/agents\` to see available agents.`,
      ephemeral: true,
    });
    return;
  }

  const webhookClient = getWebhookClient(agent.id, agent.webhook_id, agent.webhook_token);
  const sessionKey = `agent:${agent.id}:${channelId}`;

  // Acknowledge the interaction publicly so the user's question is visible
  await interaction.reply({
    content: userMessage,
  });

  const channel = interaction.channel;
  if (!(channel instanceof TextChannel)) return;

  // Fetch channel context
  let prompt = userMessage;
  if (getChannelContext) {
    const history = await getChannelContext(channel);
    if (history) {
      prompt = `[Recent channel messages]\n${history}\n[End of channel messages]\n\n${userMessage}`;
    }
  }

  // Start typing indicator on the channel (webhook can't type)
  await sendTyping(channel);
  const typingInterval = setInterval(() => sendTyping(channel), 8000);

  try {
    await manager.handleMessage({
      sessionKey,
      prompt,
      description: agent.description ?? undefined,
      onMessage: async (msg: ChannelMessage) => {
        await sendViaWebhook(webhookClient, msg);
      },
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await webhookClient.send(`\u274c **Error:** ${errorMsg}`);
  } finally {
    clearInterval(typingInterval);
  }
}

async function handleAgents(
  interaction: ChatInputCommandInteraction,
  store: SessionStore,
  manager: SessionManager
): Promise<void> {
  const channelId = interaction.channelId;
  const agents = store.listAgents(channelId);

  if (agents.length === 0) {
    await interaction.reply({
      content: "No agents in this channel. Use `/spawn` to create one.",
      ephemeral: true,
    });
    return;
  }

  const lines = agents.map((a) => {
    const sessionKey = `agent:${a.id}:${channelId}`;
    const busy = manager.isProcessing(sessionKey) ? " (busy)" : "";
    const desc = a.description ? ` — *${a.description}*` : "";
    const session = a.session_id ? ` | Session: \`${a.session_id.slice(0, 8)}...\`` : " | No session yet";
    return `**${a.name}**${busy}${desc}${session}`;
  });

  await interaction.reply({
    content: `**Agents in this channel (${agents.length})**\n\n${lines.join("\n")}`,
    ephemeral: true,
  });
}
