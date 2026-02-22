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
  description?: string;
  onMessage: MessageHandler;
  resolve: () => void;
  reject: (err: Error) => void;
}

export interface HandleMessageOptions {
  sessionKey: string;
  prompt: string;
  description?: string;
  onMessage: MessageHandler;
}

export class SessionManager {
  private store: SessionStore;
  private defaultDescription?: string;
  private queues = new Map<string, QueuedRequest[]>();
  private processing = new Set<string>();
  private abortControllers = new Map<string, AbortController>();

  constructor(store: SessionStore, defaultDescription?: string) {
    this.store = store;
    this.defaultDescription = defaultDescription;
  }

  async handleMessage(options: HandleMessageOptions): Promise<void>;
  async handleMessage(
    channelId: string,
    prompt: string,
    onMessage: MessageHandler
  ): Promise<void>;
  async handleMessage(
    optionsOrChannelId: HandleMessageOptions | string,
    prompt?: string,
    onMessage?: MessageHandler
  ): Promise<void> {
    let sessionKey: string;
    let actualPrompt: string;
    let description: string | undefined;
    let handler: MessageHandler;

    if (typeof optionsOrChannelId === "string") {
      sessionKey = optionsOrChannelId;
      actualPrompt = prompt!;
      handler = onMessage!;
    } else {
      sessionKey = optionsOrChannelId.sessionKey;
      actualPrompt = optionsOrChannelId.prompt;
      description = optionsOrChannelId.description;
      handler = optionsOrChannelId.onMessage;
    }

    return new Promise<void>((resolve, reject) => {
      const request: QueuedRequest = {
        prompt: actualPrompt,
        description,
        onMessage: handler,
        resolve,
        reject,
      };

      if (!this.queues.has(sessionKey)) {
        this.queues.set(sessionKey, []);
      }
      this.queues.get(sessionKey)!.push(request);

      if (!this.processing.has(sessionKey)) {
        this.processQueue(sessionKey);
      }
    });
  }

  private async processQueue(sessionKey: string): Promise<void> {
    if (this.processing.has(sessionKey)) return;
    this.processing.add(sessionKey);

    const queue = this.queues.get(sessionKey);
    while (queue && queue.length > 0) {
      const request = queue.shift()!;
      try {
        await this.processRequest(sessionKey, request);
        request.resolve();
      } catch (err) {
        request.reject(err instanceof Error ? err : new Error(String(err)));
      }
    }

    this.processing.delete(sessionKey);
  }

  private async runAndHandle(
    sessionKey: string,
    prompt: string,
    sessionId: string | undefined,
    onMessage: MessageHandler
  ): Promise<{ retryWithoutSession: boolean }> {
    const abortController = new AbortController();
    this.abortControllers.set(sessionKey, abortController);

    let gotError = false;
    let errorResult: string | null = null;
    let sentAssistantMessage = false;

    const events = runClaude({
      prompt,
      sessionId,
      abortSignal: abortController.signal,
    });

    for await (const event of events) {
      console.log(`[event] ${sessionKey}: type=${event.type}`);

      switch (event.type) {
        case "system": {
          const sys = event as SystemEvent;
          if (sys.subtype === "init" && sys.session_id) {
            this.store.setSession(sessionKey, sys.session_id);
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
            this.store.setSession(sessionKey, result.session_id);
          }
          this.store.touchSession(sessionKey);

          if (result.is_error) {
            gotError = true;
            errorResult = result.result;
          } else if (!sentAssistantMessage && result.result) {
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

  private prependDescription(prompt: string, description?: string): string {
    const desc = description ?? this.defaultDescription;
    if (desc) {
      return `[You are ${desc}]\n\n${prompt}`;
    }
    return prompt;
  }

  private async processRequest(
    sessionKey: string,
    request: QueuedRequest
  ): Promise<void> {
    const session = this.store.getSession(sessionKey);
    const sessionId = session?.session_id;
    const prompt = sessionId
      ? request.prompt
      : this.prependDescription(request.prompt, request.description);

    try {
      const { retryWithoutSession } = await this.runAndHandle(
        sessionKey,
        prompt,
        sessionId,
        request.onMessage
      );

      if (retryWithoutSession) {
        console.log(`[session] ${sessionKey}: resume failed, starting fresh`);
        this.store.deleteSession(sessionKey);
        await request.onMessage({
          text: "Previous session expired. Starting fresh.",
          toolUses: [],
          toolResults: [],
          isResult: false,
        });

        await this.runAndHandle(
          sessionKey,
          this.prependDescription(request.prompt, request.description),
          undefined,
          request.onMessage
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      if (sessionId) {
        console.log(`[session] ${sessionKey}: resume threw error, starting fresh: ${message}`);
        this.store.deleteSession(sessionKey);
        await request.onMessage({
          text: "Previous session expired. Starting fresh.",
          toolUses: [],
          toolResults: [],
          isResult: false,
        });

        try {
          await this.runAndHandle(
            sessionKey,
            this.prependDescription(request.prompt, request.description),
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
      this.abortControllers.delete(sessionKey);
    }
  }

  abortChannel(sessionKey: string): boolean {
    const controller = this.abortControllers.get(sessionKey);
    if (controller) {
      controller.abort();
      return true;
    }
    return false;
  }

  resetChannel(sessionKey: string): void {
    this.abortChannel(sessionKey);
    this.store.deleteSession(sessionKey);
    this.queues.delete(sessionKey);
  }

  isProcessing(sessionKey: string): boolean {
    return this.processing.has(sessionKey);
  }

  abortAll(): void {
    for (const [, controller] of this.abortControllers) {
      controller.abort();
    }
  }
}
