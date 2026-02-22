import { SessionStore } from "./store.js";
import { runClaude } from "../claude/process.js";
import {
  ClaudeEvent,
  extractAssistantContent,
  extractToolResults,
  AssistantEvent,
  UserEvent,
  ResultEvent,
  SystemEvent,
} from "../claude/parser.js";

export interface ChannelMessage {
  text: string;
  toolUses: { name: string; input: Record<string, unknown> }[];
  toolResults: { content: string; isError: boolean }[];
  isResult: boolean;
  sessionId?: string;
  error?: string;
}

type MessageHandler = (message: ChannelMessage) => Promise<void>;

interface QueuedRequest {
  prompt: string;
  onMessage: MessageHandler;
  resolve: () => void;
  reject: (err: Error) => void;
}

export class SessionManager {
  private store: SessionStore;
  private agentDescription?: string;
  private queues = new Map<string, QueuedRequest[]>();
  private processing = new Set<string>();
  private abortControllers = new Map<string, AbortController>();

  constructor(store: SessionStore, agentDescription?: string) {
    this.store = store;
    this.agentDescription = agentDescription;
  }

  async handleMessage(
    channelId: string,
    prompt: string,
    onMessage: MessageHandler
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const request: QueuedRequest = { prompt, onMessage, resolve, reject };

      if (!this.queues.has(channelId)) {
        this.queues.set(channelId, []);
      }
      this.queues.get(channelId)!.push(request);

      if (!this.processing.has(channelId)) {
        this.processQueue(channelId);
      }
    });
  }

  private async processQueue(channelId: string): Promise<void> {
    if (this.processing.has(channelId)) return;
    this.processing.add(channelId);

    const queue = this.queues.get(channelId);
    while (queue && queue.length > 0) {
      const request = queue.shift()!;
      try {
        await this.processRequest(channelId, request);
        request.resolve();
      } catch (err) {
        request.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }

    this.processing.delete(channelId);
  }

  private async runAndHandle(
    channelId: string,
    prompt: string,
    sessionId: string | undefined,
    onMessage: MessageHandler
  ): Promise<{ retryWithoutSession: boolean }> {
    const abortController = new AbortController();
    this.abortControllers.set(channelId, abortController);

    let gotError = false;
    let errorResult: string | null = null;
    let sentAssistantMessage = false;

    const events = runClaude({
      prompt,
      sessionId,
      abortSignal: abortController.signal,
    });

    for await (const event of events) {
      console.log(`[event] ${channelId}: type=${event.type}`);

      switch (event.type) {
        case "system": {
          const sys = event as SystemEvent;
          if (sys.subtype === "init" && sys.session_id) {
            this.store.setSession(channelId, sys.session_id);
          }
          break;
        }

        case "assistant": {
          const content = extractAssistantContent(event as AssistantEvent);
          if (content.text || content.toolUses.length > 0) {
            sentAssistantMessage = true;
            await onMessage({
              ...content,
              toolResults: [],
              isResult: false,
            });
          }
          break;
        }

        case "user": {
          const results = extractToolResults(event as UserEvent);
          if (results.toolResults.length > 0) {
            await onMessage({
              text: "",
              toolUses: [],
              toolResults: results.toolResults,
              isResult: false,
            });
          }
          break;
        }

        case "result": {
          const result = event as ResultEvent;
          if (result.session_id) {
            this.store.setSession(channelId, result.session_id);
          }
          this.store.touchSession(channelId);

          if (result.is_error) {
            gotError = true;
            errorResult = result.result;
          } else if (!sentAssistantMessage && result.result) {
            // Only send result text if no assistant messages were already sent
            // (avoids duplicate output since result.result echoes the last assistant message)
            await onMessage({
              text: result.result,
              toolUses: [],
              toolResults: [],
              isResult: true,
              sessionId: result.session_id,
            });
          }
          break;
        }
      }
    }

    // If we got an error result and were using a session, signal retry
    if (gotError && sessionId) {
      return { retryWithoutSession: true };
    }

    if (gotError) {
      await onMessage({
        text: "",
        toolUses: [],
        toolResults: [],
        isResult: true,
        error: errorResult ?? "Claude session ended with an error",
      });
    }

    return { retryWithoutSession: false };
  }

  private prependDescription(prompt: string): string {
    if (this.agentDescription) {
      return `[You are ${this.agentDescription}]\n\n${prompt}`;
    }
    return prompt;
  }

  private async processRequest(
    channelId: string,
    request: QueuedRequest
  ): Promise<void> {
    const session = this.store.getSession(channelId);
    const sessionId = session?.session_id;
    // Prepend agent description only for new sessions
    const prompt = sessionId ? request.prompt : this.prependDescription(request.prompt);

    try {
      const { retryWithoutSession } = await this.runAndHandle(
        channelId,
        prompt,
        sessionId,
        request.onMessage
      );

      if (retryWithoutSession) {
        console.log(`[session] ${channelId}: resume failed, starting fresh`);
        this.store.deleteSession(channelId);
        await request.onMessage({
          text: "Previous session expired. Starting fresh.",
          toolUses: [],
          toolResults: [],
          isResult: false,
        });

        await this.runAndHandle(
          channelId,
          this.prependDescription(request.prompt),
          undefined,
          request.onMessage
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      // If we were using a session and it failed, retry without resume
      if (sessionId) {
        console.log(`[session] ${channelId}: resume threw error, starting fresh: ${message}`);
        this.store.deleteSession(channelId);
        await request.onMessage({
          text: "Previous session expired. Starting fresh.",
          toolUses: [],
          toolResults: [],
          isResult: false,
        });

        try {
          await this.runAndHandle(
            channelId,
            this.prependDescription(request.prompt),
            undefined,
            request.onMessage
          );
          return;
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          await request.onMessage({
            text: "",
            toolUses: [],
            toolResults: [],
            isResult: true,
            error: retryMsg,
          });
          return;
        }
      }

      await request.onMessage({
        text: "",
        toolUses: [],
        toolResults: [],
        isResult: true,
        error: message,
      });
    } finally {
      this.abortControllers.delete(channelId);
    }
  }

  abortChannel(channelId: string): boolean {
    const controller = this.abortControllers.get(channelId);
    if (controller) {
      controller.abort();
      return true;
    }
    return false;
  }

  resetChannel(channelId: string): void {
    this.abortChannel(channelId);
    this.store.deleteSession(channelId);
    this.queues.delete(channelId);
  }

  isProcessing(channelId: string): boolean {
    return this.processing.has(channelId);
  }

  abortAll(): void {
    for (const [, controller] of this.abortControllers) {
      controller.abort();
    }
  }
}
