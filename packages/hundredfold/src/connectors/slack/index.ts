import { App } from "@slack/bolt";
import type {
  Connector,
  ConnectorCapabilities,
  ConnectorHealth,
  IncomingMessage,
  ReplyContext,
  SlackConnectorConfig,
  Target,
} from "../../shared/types.js";
import { buildReplyContext, deriveSessionKey, isCommand, isOldSlackMessage, mentionsUser, stripMentions, type SlackMessageEventLike } from "./threads.js";
import { formatResponse, downloadAttachment } from "./format.js";
import { TMP_DIR } from "../../shared/paths.js";
import { logger } from "../../shared/logger.js";

type SlackInboundEvent = SlackMessageEventLike & {
  ts: string;
  user: string;
  text?: string;
  team?: string;
  files?: Array<{ name: string; url_private: string; mimetype: string }>;
};

export interface SlackConnectorOptions {
  /** Whether the gateway already holds a session under this key. */
  hasSession?: (sessionKey: string) => boolean;
}

export class SlackConnector implements Connector {
  name = "slack";
  id: string;
  private app: App;
  private handler: ((msg: IncomingMessage) => void) | null = null;
  private readonly allowedUsers: Set<string> | null;
  private readonly ignoreOldMessagesOnBoot: boolean;
  private readonly bootTimeMs = Date.now();
  private started = false;
  private lastError: string | null = null;
  private channelNameCache = new Map<string, { name: string; cachedAt: number }>();
  private botUserId: string | null = null;
  private readonly hasSession: (sessionKey: string) => boolean;
  /** `channel:ts` of the messages already handed on: Slack can deliver one as both `message` and `app_mention`. */
  private readonly handled = new Set<string>();
  private static HANDLED_MAX_ENTRIES = 1000;
  private static THREAD_SCAN_MAX_PAGES = 10;
  private static CHANNEL_CACHE_TTL_MS = 3600_000; // 1 hour
  private static CHANNEL_CACHE_MAX_ENTRIES = 1000;

  private readonly capabilities: ConnectorCapabilities = {
    threading: true,
    messageEdits: true,
    reactions: true,
    attachments: true,
  };

  /**
   * Set the AI assistant typing status in a thread.
   * Uses Slack's assistant.threads.setStatus API for native animated indicator.
   */
  async setTypingStatus(channelId: string, threadTs: string | undefined, status: string): Promise<void> {
    if (!threadTs) return;
    const payload = {
      channel_id: channelId,
      thread_ts: threadTs,
      status,
    };
    try {
      const client = this.app.client as any;
      if (client.assistant?.threads?.setStatus) {
        await client.assistant.threads.setStatus(payload);
      } else if (typeof client.apiCall === "function") {
        await client.apiCall("assistant.threads.setStatus", payload);
      }
    } catch (err) {
      logger.debug(`Slack typing status failed: ${err}`);
    }
  }

  constructor(config: SlackConnectorConfig, options: SlackConnectorOptions = {}) {
    this.id = config.id || "slack";
    this.hasSession = options.hasSession ?? (() => false);
    this.app = new App({
      token: config.botToken, appToken: config.appToken, socketMode: true, tokenVerificationEnabled: false,
    });
    this.ignoreOldMessagesOnBoot = config.ignoreOldMessagesOnBoot !== false;
    const allowFrom = Array.isArray(config.allowFrom)
      ? config.allowFrom
      : typeof config.allowFrom === "string"
        ? config.allowFrom.split(",").map((value) => value.trim()).filter(Boolean)
        : [];
    this.allowedUsers = allowFrom.length > 0 ? new Set(allowFrom) : null;
  }

  private async resolveChannelName(channelId: string): Promise<string | undefined> {
    const cached = this.channelNameCache.get(channelId);
    if (cached && Date.now() - cached.cachedAt < SlackConnector.CHANNEL_CACHE_TTL_MS) {
      return cached.name;
    }
    try {
      const result = await this.app.client.conversations.info({ channel: channelId });
      const name = result.channel?.name;
      if (name) {
        // Bound the cache: evict oldest entries (Map preserves insertion order)
        while (this.channelNameCache.size >= SlackConnector.CHANNEL_CACHE_MAX_ENTRIES) {
          const oldestKey = this.channelNameCache.keys().next().value;
          if (oldestKey === undefined) break;
          this.channelNameCache.delete(oldestKey);
        }
        this.channelNameCache.set(channelId, { name, cachedAt: Date.now() });
        return name;
      }
    } catch (err) {
      logger.debug(`Failed to resolve channel name for ${channelId}: ${err}`);
    }
    return undefined;
  }

  private async selfId(): Promise<string | null> {
    if (this.botUserId) return this.botUserId;
    try {
      const authResult = await this.app.client.auth.test();
      this.botUserId = authResult.user_id ?? null;
    } catch (err) {
      logger.warn(`[slack] Failed to get bot user ID: ${err}`);
    }
    return this.botUserId;
  }

  /**
   * Whether the app already takes part in a channel thread: a session exists for it, or the thread holds
   * a message the app posted or one that mentions it. Both outlive a restart.
   */
  private async isPartOfThread(channel: string, threadTs: string, sessionKey: string): Promise<boolean> {
    if (this.hasSession(sessionKey)) return true;
    const me = await this.selfId();
    if (!me) return false;
    try {
      let cursor: string | undefined;
      for (let page = 0; page < SlackConnector.THREAD_SCAN_MAX_PAGES; page++) {
        const result = await this.app.client.conversations.replies({ channel, ts: threadTs, limit: 200, ...(cursor ? { cursor } : {}) });
        if (result.messages?.some((message) => message.user === me || mentionsUser(message.text, me))) return true;
        cursor = result.response_metadata?.next_cursor || undefined;
        if (!cursor) break;
      }
    } catch (err) {
      logger.warn(`[slack] Not answering a thread reply in ${channel}: the thread could not be read to see whether the app is part of it (${err})`);
    }
    return false;
  }

  /** Claims a message for handling; false when another event for it got there first. */
  private claim(channel: string, ts: string): boolean {
    const key = `${channel}:${ts}`;
    if (this.handled.has(key)) return false;
    if (this.handled.size >= SlackConnector.HANDLED_MAX_ENTRIES) {
      this.handled.delete(this.handled.values().next().value!);
    }
    this.handled.add(key);
    return true;
  }

  /** The thread's first message, quoted ahead of a reply so the session has its context. */
  private async parentContext(channel: string, threadTs: string): Promise<string> {
    try {
      const result = await this.app.client.conversations.replies({ channel, ts: threadTs, limit: 1, inclusive: true });
      const text = result.messages?.[0]?.text;
      return text ? `[Thread context — parent message: "${text}"]\n\n` : "";
    } catch (err) {
      logger.debug(`Failed to fetch parent message: ${err}`);
      return "";
    }
  }

  private async downloadFiles(event: SlackInboundEvent): Promise<Pick<IncomingMessage, "attachments" | "failedAttachments">> {
    const attachments: IncomingMessage["attachments"] = [];
    const failedAttachments: string[] = [];
    for (const file of event.files ?? []) {
      try {
        const localPath = await downloadAttachment(file.url_private, this.app.client.token!, TMP_DIR);
        attachments.push({ name: file.name, url: file.url_private, mimeType: file.mimetype, localPath });
      } catch (err) {
        const name = file.name || "unnamed file";
        logger.warn(`[slack] Failed to download attachment ${JSON.stringify(name)}: ${err instanceof Error ? err.message : err}`);
        failedAttachments.push(name);
      }
    }
    return { attachments, failedAttachments };
  }

  /** Turn a `message` or `app_mention` event from an allowed sender into one incoming message. */
  private async deliver(event: SlackInboundEvent, fromMention: boolean): Promise<void> {
    const rawText = event.text || "";
    const isDirect = event.channel_type === "im";
    const threadTs = event.thread_ts;
    const isReply = Boolean(threadTs && threadTs !== event.ts);
    const me = isDirect ? null : await this.selfId();
    const mention = fromMention || Boolean(me && mentionsUser(rawText, me));

    const sessionKey = deriveSessionKey(event, this.id);
    if (!isDirect && !mention && threadTs && !(await this.isPartOfThread(event.channel, threadTs, sessionKey))) {
      logger.debug(`[slack] Skipping a reply in a thread the app is not part of`);
      return;
    }

    const stripped = mention ? stripMentions(rawText, me) : rawText;
    // A bare mention in a thread asks about the thread; on its own in a channel it only hands over its files, if any.
    const bareChannelMention = mention && !stripped && !isReply;
    if (bareChannelMention && !event.files?.length) {
      logger.debug(`[slack] Empty mention text after stripping @, ignoring`);
      return;
    }
    const typedText = bareChannelMention ? "" : stripped || rawText;
    if (!this.claim(event.channel, event.ts)) return;

    // A command is matched on the whole text, so nothing is quoted ahead of one.
    const quoteParent = isReply && !(mention && isCommand(typedText));
    const parentContext = threadTs && quoteParent ? await this.parentContext(event.channel, threadTs) : "";
    const files = await this.downloadFiles(event);
    const channelName = await this.resolveChannelName(event.channel);

    this.handler?.({
      connector: this.id,
      source: "slack",
      sessionKey,
      replyContext: buildReplyContext(event),
      messageId: event.ts,
      channel: event.channel,
      thread: threadTs,
      user: event.user,
      userId: event.user,
      ...(isDirect ? { directSender: event.user } : {}),
      text: parentContext + typedText,
      typedText,
      ...files,
      raw: event,
      transportMeta: {
        channelType: event.channel_type || "channel",
        team: event.team || null,
        channelName: channelName || null,
      },
    });
  }

  async start() {
    this.app.message(async ({ event }) => {
      logger.info(`[slack] Received message event: user=${(event as any).user} channel=${(event as any).channel} text="${((event as any).text || "").slice(0, 50)}"`);
      // Skip bot's own messages
      if ((event as any).bot_id) {
        logger.info(`[slack] Skipping bot message`);
        return;
      }
      // Skip ghost events from URL unfurls (user=undefined, text="")
      if (!(event as any).user) {
        logger.debug(`[slack] Skipping event with no user (likely URL unfurl)`);
        return;
      }
      if (!this.handler) {
        logger.info(`[slack] No handler registered, dropping message`);
        return;
      }
      if (this.ignoreOldMessagesOnBoot && isOldSlackMessage((event as any).ts, this.bootTimeMs)) {
        logger.debug(`Ignoring old Slack message ${(event as any).ts}`);
        return;
      }
      if (this.allowedUsers && !this.allowedUsers.has((event as any).user)) {
        logger.debug(`Ignoring Slack message from unauthorized user ${(event as any).user}`);
        return;
      }

      // In channels, only process thread replies (continuing a conversation).
      // Root channel messages are handled by app_mention instead.
      if ((event as any).channel_type !== "im" && !(event as any).thread_ts) {
        logger.debug(`[slack] Skipping root channel message (use @mention instead)`);
        return;
      }

      await this.deliver(event as unknown as SlackInboundEvent, false);
    });

    // Handle @mentions in channels
    this.app.event("app_mention", async ({ event }) => {
      const userId = event.user;
      if (!userId) {
        logger.debug(`[slack] app_mention without user id, ignoring`);
        return;
      }
      logger.info(`[slack] Received app_mention: user=${userId} channel=${event.channel} text="${(event.text || "").slice(0, 50)}"`);

      if (!this.handler) {
        logger.info(`[slack] No handler registered, dropping mention`);
        return;
      }
      if (this.ignoreOldMessagesOnBoot && isOldSlackMessage(event.ts, this.bootTimeMs)) {
        logger.debug(`Ignoring old Slack mention ${event.ts}`);
        return;
      }
      if (this.allowedUsers && !this.allowedUsers.has(userId)) {
        logger.debug(`Ignoring Slack mention from unauthorized user ${userId}`);
        return;
      }

      await this.deliver(event as unknown as SlackInboundEvent, true);
    });

    // Fetch bot's own user ID for filtering self-reactions
    const botUserId = await this.selfId();
    if (botUserId) logger.info(`[slack] Bot user ID: ${botUserId}`);

    this.app.event("reaction_added", async ({ event }) => {
      // Only handle reactions on messages (not files, etc.)
      if (event.item.type !== "message") return;

      // Skip bot's own reactions
      if (this.botUserId && event.user === this.botUserId) return;

      if (!this.handler) return;

      // Check allowed users
      if (this.allowedUsers && !this.allowedUsers.has(event.user)) {
        logger.debug(`Ignoring reaction from unauthorized user ${event.user}`);
        return;
      }

      const channelId = event.item.channel;
      const messageTs = event.item.ts;
      const emoji = event.reaction;

      // Skip reactions that were replayed on boot. Gate on the REACTION's own event time
      // (event_ts), NOT the reacted-to message's age — a fresh reaction on an old message
      // (e.g. approving an approval card that has been waiting for hours) must still be honored.
      const reactionTs = (event as any).event_ts || messageTs;
      if (this.ignoreOldMessagesOnBoot && isOldSlackMessage(reactionTs, this.bootTimeMs)) {
        logger.debug(`Ignoring old (replayed-on-boot) Slack reaction event ${reactionTs}`);
        return;
      }

      logger.info(`[slack] Reaction :${emoji}: by ${event.user} on ${channelId}:${messageTs}`);

      // Instant ack so the user can see the gateway heard the reaction.
      try {
        await this.app.client.reactions.add({ channel: channelId, timestamp: messageTs, name: "eyes" });
      } catch (err) {
        logger.debug(`[slack] eyes ack skipped (likely already reacted): ${err}`);
      }

      // Fetch the reacted-to message text
      // Try conversations.history first (works for root messages),
      // fall back to conversations.replies (for threaded messages)
      let messageText = "";
      try {
        const histResult = await this.app.client.conversations.history({
          channel: channelId,
          latest: messageTs,
          oldest: messageTs,
          inclusive: true,
          limit: 1,
        });
        messageText = histResult.messages?.[0]?.text || "";

        // If not found in history, try as a threaded reply
        if (!messageText) {
          const replyResult = await this.app.client.conversations.replies({
            channel: channelId,
            ts: messageTs,
            limit: 1,
            inclusive: true,
          });
          messageText = replyResult.messages?.[0]?.text || "";
        }
      } catch (err) {
        logger.warn(`[slack] Failed to fetch reacted-to message: ${err}`);
        return;
      }

      if (!messageText) {
        logger.debug(`[slack] Reacted-to message has no text, skipping`);
        return;
      }

      // Resolve channel name
      const channelName = await this.resolveChannelName(channelId);
      const channelDisplay = channelName ? `#${channelName}` : channelId;

      // Build the prompt with reaction context
      const prompt = `[Reaction :${emoji}: on message in ${channelDisplay}]\n\nOriginal message:\n"${messageText}"\n\nThe user reacted with :${emoji}: to this message. Interpret and act on the reaction.`;

      const sessionKey = `${this.id}:reaction:${channelId}:${messageTs}`;

      const msg: IncomingMessage = {
        connector: this.id,
        source: "slack",
        sessionKey,
        replyContext: {
          channel: channelId,
          thread: messageTs,
          messageTs,
        },
        messageId: messageTs,
        channel: channelId,
        thread: messageTs,
        user: event.user,
        userId: event.user,
        text: prompt,
        attachments: [],
        raw: event,
        transportMeta: {
          channelType: "channel",
          team: null,
          channelName: channelName || null,
        },
      };

      this.handler(msg);
    });

    await this.app.start().catch((err: unknown) => {
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    });
    this.started = true;
    this.lastError = null;
    logger.info("Slack connector started (socket mode)");
  }

  async stop() {
    await this.app.stop();
    this.started = false;
    logger.info("Slack connector stopped");
  }

  getCapabilities(): ConnectorCapabilities {
    return this.capabilities;
  }

  getHealth(): ConnectorHealth {
    return {
      status: this.lastError ? "error" : this.started ? "running" : "stopped",
      detail: this.lastError ?? undefined,
      capabilities: this.capabilities,
    };
  }

  reconstructTarget(replyContext: ReplyContext): Target {
    return {
      channel: typeof replyContext.channel === "string" ? replyContext.channel : "",
      thread: typeof replyContext.thread === "string" ? replyContext.thread : undefined,
      messageTs: typeof replyContext.messageTs === "string" ? replyContext.messageTs : undefined,
      replyContext,
    };
  }

  /**
   * Post the formatted chunks of `text`, optionally into a thread.
   * Resolves with the last chunk's ts (delivered); rejects if a chunk failed to land.
   */
  private async post(op: string, channel: string, text: string, threadTs?: string): Promise<string | undefined> {
    try {
      let lastTs: string | undefined;
      for (const chunk of formatResponse(text)) {
        if (!chunk.trim()) continue;
        const res = await this.app.client.chat.postMessage({
          channel, ...(threadTs ? { thread_ts: threadTs } : {}), text: chunk,
        });
        lastTs = res.ts;
      }
      this.lastError = null;
      return lastTs;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      logger.error(`Slack ${op} error: ${this.lastError}`);
      throw err;
    }
  }

  async sendMessage(target: Target, text: string): Promise<string | undefined> {
    if (!text || !text.trim()) return undefined;
    return this.post("sendMessage", target.channel, text, target.thread);
  }

  async replyMessage(target: Target, text: string): Promise<string | undefined> {
    if (!text || !text.trim()) return undefined;
    const threadTs = target.thread || target.messageTs;
    return this.post("replyMessage", target.channel, text, threadTs);
  }

  async addReaction(target: Target, emoji: string) {
    if (!target.messageTs) return;
    try {
      await this.app.client.reactions.add({
        channel: target.channel,
        timestamp: target.messageTs,
        name: emoji,
      });
    } catch (err) {
      logger.warn(`Failed to add reaction: ${err}`);
    }
  }

  async removeReaction(target: Target, emoji: string) {
    if (!target.messageTs) return;
    try {
      await this.app.client.reactions.remove({
        channel: target.channel,
        timestamp: target.messageTs,
        name: emoji,
      });
    } catch (err) {
      logger.warn(`Failed to remove reaction: ${err}`);
    }
  }

  async editMessage(target: Target, text: string) {
    if (!target.messageTs) return;
    if (!text || !text.trim()) return;
    // Apply the same mrkdwn conversion as sends; edits are single-message,
    // so keep only the first chunk (truncated to the platform limit).
    const [converted] = formatResponse(text);
    await this.app.client.chat.update({
      channel: target.channel,
      ts: target.messageTs,
      text: converted,
    });
  }

  onMessage(handler: (msg: IncomingMessage) => void) {
    this.handler = handler;
  }
}
