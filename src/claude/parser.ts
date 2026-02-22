// Types for Claude CLI stream-json events

export interface SystemEvent {
  type: "system";
  subtype: string;
  session_id: string;
  tools?: unknown[];
  data?: Record<string, unknown>;
}

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ThinkingBlock {
  type: "thinking";
  thinking: string;
  signature: string;
}

export type ContentBlock = TextBlock | ToolUseBlock | ThinkingBlock;

export interface AssistantEvent {
  type: "assistant";
  message: {
    content: ContentBlock[];
    model?: string;
  };
}

export interface ToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string | unknown[];
  is_error?: boolean;
}

export interface UserEvent {
  type: "user";
  message: {
    content: ToolResultBlock[];
  };
}

export interface ResultEvent {
  type: "result";
  subtype: string;
  is_error: boolean;
  duration_ms: number;
  duration_api_ms: number;
  num_turns: number;
  result: string | null;
  session_id: string;
  total_cost_usd: number | null;
  usage?: Record<string, unknown>;
}

export type ClaudeEvent = SystemEvent | AssistantEvent | UserEvent | ResultEvent;

export function parseEvent(line: string): ClaudeEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed) as ClaudeEvent;
  } catch {
    return null;
  }
}

export interface ParsedOutput {
  text: string;
  toolUses: { name: string; input: Record<string, unknown> }[];
  toolResults: { toolName?: string; content: string; isError: boolean }[];
}

export function extractAssistantContent(event: AssistantEvent): ParsedOutput {
  const output: ParsedOutput = { text: "", toolUses: [], toolResults: [] };

  for (const block of event.message.content) {
    if (block.type === "text") {
      output.text += block.text;
    } else if (block.type === "tool_use") {
      output.toolUses.push({ name: block.name, input: block.input });
    }
  }

  return output;
}

export function extractToolResults(event: UserEvent): ParsedOutput {
  const output: ParsedOutput = { text: "", toolUses: [], toolResults: [] };

  for (const block of event.message.content) {
    if (block.type === "tool_result") {
      const content =
        typeof block.content === "string"
          ? block.content
          : JSON.stringify(block.content);
      output.toolResults.push({
        content,
        isError: block.is_error ?? false,
      });
    }
  }

  return output;
}
