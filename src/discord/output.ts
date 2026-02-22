import { Message, TextChannel, WebhookClient } from "discord.js";
import { ChannelMessage } from "../sessions/manager.js";

const MAX_LENGTH = 2000;

export function formatChannelMessage(msg: ChannelMessage): string[] {
  const parts: string[] = [];

  // Tool uses
  for (const tool of msg.toolUses) {
    const inputStr = formatToolInput(tool.name, tool.input);
    parts.push(`\u2699\ufe0f \`${tool.name}\`\n${inputStr}`);
  }

  // Tool results (abbreviated)
  for (const result of msg.toolResults) {
    if (result.isError) {
      parts.push(`\u274c Error:\n\`\`\`\n${truncate(result.content, 500)}\n\`\`\``);
    }
    // Skip non-error tool results to avoid noise — the assistant text summarizes them
  }

  // Error
  if (msg.error) {
    parts.push(`\u274c **Error:** ${msg.error}`);
  }

  // Assistant text
  if (msg.text) {
    parts.push(msg.text);
  }

  // Join and chunk
  const full = parts.filter(Boolean).join("\n\n");
  if (!full) return [];
  return chunkMessage(full);
}

function formatToolInput(
  name: string,
  input: Record<string, unknown>
): string {
  // Show a brief representation of what the tool is doing
  switch (name) {
    case "Bash":
      return `\`\`\`bash\n${truncate(String(input.command ?? ""), 300)}\n\`\`\``;
    case "Read":
      return `\`${input.file_path}\``;
    case "Write":
      return `\`${input.file_path}\``;
    case "Edit":
      return `\`${input.file_path}\``;
    case "Grep":
      return `\`${input.pattern}\` in ${input.path ?? "."}`;
    case "Glob":
      return `\`${input.pattern}\``;
    default:
      return `\`\`\`json\n${truncate(JSON.stringify(input, null, 2), 200)}\n\`\`\``;
  }
}

function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, max) + "...";
}

export function chunkMessage(text: string): string[] {
  if (text.length <= MAX_LENGTH) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= MAX_LENGTH) {
      chunks.push(remaining);
      break;
    }

    // Try to split at a newline near the limit
    let splitIdx = remaining.lastIndexOf("\n", MAX_LENGTH);
    if (splitIdx < MAX_LENGTH * 0.5) {
      // If no good newline, split at space
      splitIdx = remaining.lastIndexOf(" ", MAX_LENGTH);
    }
    if (splitIdx < MAX_LENGTH * 0.3) {
      // Hard split as last resort
      splitIdx = MAX_LENGTH;
    }

    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }

  return chunks;
}

export async function sendTyping(channel: TextChannel): Promise<void> {
  try {
    await channel.sendTyping();
  } catch {
    // Ignore typing indicator failures
  }
}

export async function sendChunked(
  channel: TextChannel,
  text: string
): Promise<Message[]> {
  const chunks = chunkMessage(text);
  const messages: Message[] = [];
  for (const chunk of chunks) {
    messages.push(await channel.send(chunk));
  }
  return messages;
}

export async function sendViaWebhook(
  webhook: WebhookClient,
  msg: ChannelMessage
): Promise<void> {
  const chunks = formatChannelMessage(msg);
  for (const chunk of chunks) {
    await webhook.send(chunk);
  }
}
