import {
  Client,
  GatewayIntentBits,
  Events,
  Message,
  REST,
  Routes,
  TextChannel,
  ChatInputCommandInteraction,
} from "discord.js";
import { SessionManager, ChannelMessage } from "./sessions/manager.js";
import { SessionStore } from "./sessions/store.js";
import { commands, handleCommand, initWebhookClients } from "./discord/commands.js";
import { formatChannelMessage, sendChunked, sendTyping } from "./discord/output.js";

export interface BotOptions {
  token: string;
  store: SessionStore;
  agentName: string;
  agentDescription?: string;
}

export class Bot {
  private client: Client;
  private manager: SessionManager;
  private store: SessionStore;
  private token: string;
  private agentName: string;

  constructor(options: BotOptions) {
    this.token = options.token;
    this.store = options.store;
    this.agentName = options.agentName;
    this.manager = new SessionManager(options.store, options.agentDescription);

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    this.setupEvents();
  }

  private setupEvents(): void {
    this.client.on(Events.ClientReady, (c) => {
      console.log(`Logged in as ${c.user.tag}`);
    });

    this.client.on(Events.MessageCreate, async (message) => {
      // Ignore own messages
      if (message.author.id === this.client.user?.id) return;

      // Only handle text channels
      if (!(message.channel instanceof TextChannel)) return;

      // Only respond when @mentioned
      if (!message.mentions.has(this.client.user!)) return;

      // Strip the @mention from the prompt
      const userMessage = message.content
        .replace(new RegExp(`<@!?${this.client.user!.id}>`, "g"), "")
        .trim();
      if (!userMessage) return;

      const channel = message.channel;
      const channelId = channel.id;

      // Fetch recent channel history for context
      const history = await this.getChannelContext(channel, message);
      const prompt = history
        ? `[Recent channel messages]\n${history}\n[End of channel messages]\n\n${userMessage}`
        : userMessage;

      // Start typing
      await sendTyping(channel);
      const typingInterval = setInterval(() => sendTyping(channel), 8000);

      try {
        await this.manager.handleMessage(
          channelId,
          prompt,
          async (msg: ChannelMessage) => {
            const chunks = formatChannelMessage(msg);
            for (const chunk of chunks) {
              await channel.send(chunk);
            }
          }
        );
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await channel.send(`\u274c **Error:** ${errorMsg}`);
      } finally {
        clearInterval(typingInterval);
      }
    });

    this.client.on(Events.InteractionCreate, async (interaction) => {
      if (!interaction.isChatInputCommand()) return;

      handleCommand(
        interaction as ChatInputCommandInteraction,
        this.manager,
        this.store,
        this.agentName,
        (channel: TextChannel) => this.getChannelContext(channel)
      );
    });
  }

  private async getChannelContext(
    channel: TextChannel,
    beforeMessage?: Message
  ): Promise<string | null> {
    try {
      const fetchOpts: { limit: number; before?: string } = { limit: 50 };
      if (beforeMessage) fetchOpts.before = beforeMessage.id;
      const messages = await channel.messages.fetch(fetchOpts);
      if (messages.size === 0) return null;

      const lines = messages
        .reverse()
        .map((m) => {
          const name = m.author.displayName || m.author.username;
          const content = m.content || "(embed/attachment)";
          return `${name}: ${content}`;
        });

      return lines.join("\n");
    } catch {
      return null;
    }
  }

  async start(): Promise<void> {
    // Reconnect webhook clients for existing agents
    initWebhookClients(this.store);

    // Register slash commands
    const rest = new REST().setToken(this.token);
    const commandData = commands.map((c) => c.toJSON());

    console.log("Registering slash commands...");
    await rest.put(Routes.applicationCommands(await this.getAppId(rest)), {
      body: commandData,
    });
    console.log("Slash commands registered.");

    // Login
    await this.client.login(this.token);
  }

  private async getAppId(rest: REST): Promise<string> {
    const app = (await rest.get(Routes.currentApplication())) as { id: string };
    return app.id;
  }

  async shutdown(): Promise<void> {
    console.log("Shutting down...");
    this.manager.abortAll();
    this.client.destroy();
  }
}
