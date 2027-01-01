import TelegramBot, { type SendMessageParams } from "node-telegram-bot-api";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Attachment,
  Connector,
  ConnectorCapabilities,
  ConnectorHealth,
  IncomingMessage,
  ReplyContext,
  Target,
  TelegramConnectorConfig,
} from "../../shared/types.js";
import { deriveSessionKey, buildReplyContext, isOldTelegramMessage } from "./threads.js";
import { escapeTelegramMarkdown, formatResponse, stripTelegramMarkdown } from "./format.js";
import { AlbumGate, type Album, type Lookup } from "./album.js";
import { boardsSentWith, recordSender, senderOf, type BotChat, type SentMessage } from "../shared/sent-by.js";
import { ChatTyping, TurnTyping, type Typing } from "./typing.js";
import { addressesEmployees, leadingAddress } from "../shared/address.js";
import { logger } from "../../shared/logger.js";
import { TMP_DIR } from "../../shared/paths.js";
import { DictationError, liveDictationUnavailableReason, transcribeAudioFile } from "../../voice/dictation.js";

import { createTelegramAuth, type TelegramAuth } from "./auth.js";
import { scrubUnauthorizedTelegramAuth } from "./auth-message.js";
type SendMessageOptions = Omit<SendMessageParams, "chat_id" | "text">;

/** What heads the first message of an addressed employee's answer, as Markdown and as plain text. */
function heading(label: string | undefined): { markdown: string; plain: string } {
  return label ? { markdown: `${escapeTelegramMarkdown(label)}\n`, plain: `${label}\n` } : { markdown: "", plain: "" };
}

/** `forward_origin` since Bot API 7.0, `forward_date` before it. */
function isForwarded(message: { forward_origin?: unknown; forward_date?: number }): boolean {
  return message.forward_origin !== undefined || message.forward_date !== undefined;
}

export class TelegramConnector implements Connector {
  name = "telegram";
  id: string;
  private bot: TelegramBot;
  private handler: ((msg: IncomingMessage) => void) | null = null;
  private readonly allowedUsers: Set<number> | null;
  private readonly ignoreOldMessagesOnBoot: boolean;
  private readonly bootTimeMs = Date.now();
  private started = false;
  private lastError: string | null = null;
  private readonly typing: Typing;
  private readonly auth?: TelegramAuth;
  /** Whether a message may name the employee it is for. */
  private readonly addressEmployees: boolean;
  /** The bot's own name, which is not an employee's address. */
  private username: string | undefined;
  /** The bot's own id, without which there is no saying which bot a message id is from. */
  private botId: number | undefined;
  private readonly albums = new AlbumGate();

  private readonly capabilities: ConnectorCapabilities = {
    threading: false,
    messageEdits: true,
    reactions: false,
    attachments: true,
  };

  private sttChain: Promise<unknown> = Promise.resolve();
  private sttPending = 0;

  constructor(config: TelegramConnectorConfig) {
    this.id = config.id || "telegram";
    this.bot = new TelegramBot(config.botToken, { polling: false });
    this.ignoreOldMessagesOnBoot = config.ignoreOldMessagesOnBoot !== false;
    this.addressEmployees = addressesEmployees(config);
    const show = (chat: string) => this.bot.sendChatAction(chat, "typing");
    this.typing = this.addressEmployees ? new TurnTyping(show) : new ChatTyping(show);
    this.allowedUsers =
      config.allowFrom && config.allowFrom.length > 0
        ? new Set(config.allowFrom)
        : null;
    if (config.telegramAuth?.enabled === true) {
      this.auth = createTelegramAuth(this.bot, config.telegramAuth, this.allowedUsers);
    }
  }

  async start(): Promise<void> {
    try {
      const me = await this.bot.getMe();
      this.username = me.username;
      this.botId = me.id;
      logger.info(`[telegram] Bot started: @${me.username} (id: ${me.id})`);
      this.bot.startPolling();
      this.started = true;
      this.lastError = null;
      this.auth?.start();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      logger.error(`[telegram] Failed to start: ${msg}`);
      return;
    }

    this.bot.on("message", async (telegramMsg) => {
      // Skip bot messages
      if (telegramMsg.from?.is_bot) {
        logger.debug("[telegram] Skipping bot message");
        return;
      }

      if (!this.auth && !this.handler) {
        logger.debug("[telegram] No handler registered, dropping message");
        return;
      }
      if (
        this.ignoreOldMessagesOnBoot &&
        isOldTelegramMessage(telegramMsg.date, this.bootTimeMs)
      ) {
        logger.debug(`[telegram] Ignoring old message ${telegramMsg.message_id}`);
        return;
      }

      const userId = telegramMsg.from?.id;
      const rawMessageText = this.auth
        ? messageTextFromTelegram(telegramMsg)
        : undefined;
      const allowedUser = !this.allowedUsers
        || (userId !== undefined && this.allowedUsers.has(userId));
      if (!allowedUser) {
        await scrubUnauthorizedTelegramAuth(this.auth, telegramMsg, rawMessageText ?? "");
        logger.debug(`[telegram] Ignoring message from unauthorized user ${userId}`);
        return;
      }

      if (this.auth && await this.auth.handleIncoming(userId ?? "", telegramMsg.chat.type, telegramMsg.chat.id, telegramMsg.message_id, rawMessageText ?? "")) return;

      if (!this.handler) {
        logger.debug("[telegram] No handler registered, dropping message");
        return;
      }

      const sessionKey = deriveSessionKey(telegramMsg, this.id);
      const replyContext = buildReplyContext(telegramMsg);

      const username =
        telegramMsg.from?.username || telegramMsg.from?.first_name || "unknown";

      let messageText: string =
        rawMessageText ?? messageTextFromTelegram(telegramMsg);

      // Read before anything is awaited: the parts of an album must all have joined before the first is let through.
      let addressText: string | undefined;
      let answersEmployee: string | undefined;
      let answeredText: string | undefined;
      let answeredBoards: string[] | null | undefined;
      let lookup: Lookup | undefined;
      let album: Promise<Album> | undefined;
      let albumKey: string | undefined;
      if (this.addressEmployees) {
        // Never the transcript of a recording, nor somebody else's forwarded words.
        addressText = isForwarded(telegramMsg) ? "" : this.withoutOwnName(messageTextFromTelegram(telegramMsg));
        const repliedTo = telegramMsg.reply_to_message;
        if (repliedTo) {
          try {
            const answered = this.answered(String(telegramMsg.chat.id), repliedTo);
            answersEmployee = answered?.employee;
            answeredText = answered?.text;
            answeredBoards = answered?.boards;
            lookup = "done";
          } catch (err) {
            logger.error(`[telegram] Could not look up who sent message ${repliedTo.message_id}: ${err instanceof Error ? err.message : err}`);
            lookup = "failed";
          }
        }
        if (telegramMsg.media_group_id) {
          albumKey = `${telegramMsg.chat.id}:${telegramMsg.media_group_id}`;
          album = this.albums.join(albumKey, {
            messageId: telegramMsg.message_id,
            addressText,
            answers: answersEmployee,
            lookup,
          });
        }
      }

      // File attachments: download via bot token and push to msg.attachments.
      // sessions/manager.ts pulls localPath and engines auto-inject
      // "Attached files: …" — no manual text formatting needed here.
      const tg = telegramMsg as any;
      type Spec = { file_id: string; kind: string; name?: string; mime?: string };
      const specs: Spec[] = [];
      // An animation also arrives as `document`: the same file, so only one of them is taken.
      if (tg.document && tg.document.file_id !== tg.animation?.file_id) {
        specs.push({
          file_id: tg.document.file_id,
          kind: "document",
          name: tg.document.file_name,
          mime: tg.document.mime_type,
        });
      }
      if (tg.photo && tg.photo.length > 0) {
        // Telegram returns size variants; the last is the largest.
        specs.push({
          file_id: tg.photo[tg.photo.length - 1].file_id,
          kind: "photo",
          mime: "image/jpeg",
        });
      }
      if (tg.video) {
        specs.push({
          file_id: tg.video.file_id,
          kind: "video",
          name: tg.video.file_name,
          mime: tg.video.mime_type || "video/mp4",
        });
      }
      // video_note is intentionally NOT attached here — the STT block below
      // transcribes it instead (avoids double-handling the same message).
      if (tg.animation) {
        specs.push({
          file_id: tg.animation.file_id,
          kind: "animation",
          name: tg.animation.file_name,
          mime: tg.animation.mime_type || "video/mp4",
        });
      }
      if (tg.sticker) {
        specs.push({
          file_id: tg.sticker.file_id,
          kind: "sticker",
          mime: tg.sticker.is_animated
            ? "application/x-tgsticker"
            : "image/webp",
        });
      }

      const attachments: Attachment[] = [];
      const failedAttachments: string[] = [];
      if (specs.length > 0) {
        fs.mkdirSync(TMP_DIR, { recursive: true });
        for (const spec of specs) {
          try {
            const downloaded: string = await (this.bot as any).downloadFile(
              spec.file_id,
              TMP_DIR,
            );
            // Rename to a UUID so repeat Telegram basenames don't collide
            // (matches the Slack connector's downloadAttachment pattern).
            const ext =
              path.extname(downloaded) ||
              (spec.name ? path.extname(spec.name) : "");
            const localPath = path.join(TMP_DIR, `${randomUUID()}${ext}`);
            fs.renameSync(downloaded, localPath);
            attachments.push({
              name: spec.name || path.basename(localPath),
              url: localPath,
              mimeType: spec.mime || "application/octet-stream",
              localPath,
            });
          } catch (err) {
            const name = spec.name || `unnamed ${spec.kind}`;
            logger.warn(
              `[telegram] Failed to download attachment ${JSON.stringify(name)}: ${err instanceof Error ? err.message : err}`,
            );
            failedAttachments.push(name);
          }
        }
      }

      // Voice / audio / video_note → transcribe via STT module.
      // If STT can't run for any reason, drop the message with a user-facing
      // explanation rather than forwarding empty text downstream (which would
      // crash session resume — see #54).
      const voiceLike =
        (telegramMsg as any).voice ||
        (telegramMsg as any).audio ||
        (telegramMsg as any).video_note;

      if (voiceLike) {
        const unavailable = liveDictationUnavailableReason();

        if (unavailable) {
          logger.warn(`[telegram] Dropping voice message: ${unavailable}`);
          try {
            await this.bot.sendMessage(
              telegramMsg.chat.id,
              `⚠️ Couldn't transcribe your voice message — ${unavailable.charAt(0).toLowerCase()}${unavailable.slice(1)}. Please type instead.`,
            );
          } catch {
            /* non-fatal */
          }
          return;
        }

        // Serialize transcriptions: the local speech engine decodes one recording at a time.
        // If another transcription is already in flight, send a one-line ack so
        // the user doesn't sit through ~duration × queue position in silence.
        this.sttPending++;
        if (this.sttPending > 1) {
          try {
            await this.bot.sendMessage(
              telegramMsg.chat.id,
              "⏳ Transcribing a previous voice message — yours is queued.",
            );
          } catch {
            /* non-fatal */
          }
        }

        const myTurn = this.sttChain.then(async () => {
          try {
            await this.bot.sendChatAction(telegramMsg.chat.id, "typing");
          } catch {
            /* non-fatal */
          }
          logger.info(
            `[telegram] Transcribing voice message (${voiceLike.duration}s)`,
          );
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-stt-"));
          try {
            const localPath = await (this.bot as any).downloadFile(
              voiceLike.file_id,
              tmpDir,
            );
            return await transcribeAudioFile(localPath);
          } finally {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {
              /* non-fatal */
            }
          }
        });
        this.sttChain = myTurn
          .catch(() => undefined)
          .finally(() => {
            this.sttPending = Math.max(0, this.sttPending - 1);
          });

        let transcript: string | undefined;
        try {
          transcript = await myTurn;
        } catch (err) {
          logger.error(
            `[telegram] STT failed: ${err instanceof Error ? err.message : err}`,
          );
          try {
            await this.bot.sendMessage(
              telegramMsg.chat.id,
              err instanceof DictationError
                ? `⚠️ Couldn't transcribe your voice message — ${err.message}. Please type instead.`
                : "⚠️ Couldn't transcribe your voice message. Please try again or type instead.",
            );
          } catch {
            /* non-fatal */
          }
          return;
        }

        if (transcript) {
          messageText = messageText
            ? `${messageText}\n\n${transcript}`
            : transcript;
          logger.info(`[telegram] Transcribed ${transcript.length} chars`);
        } else {
          logger.warn("[telegram] Transcription returned empty text");
          try {
            await this.bot.sendMessage(
              telegramMsg.chat.id,
              "⚠️ Couldn't make out anything in your voice message. Please try again or type instead.",
            );
          } catch {
            /* non-fatal */
          }
          return;
        }
      }

      const whole = await album;

      const msg: IncomingMessage = {
        connector: this.id,
        source: "telegram",
        sessionKey,
        replyContext,
        messageId: String(telegramMsg.message_id),
        channel: String(telegramMsg.chat.id),
        user: username,
        userId: String(userId ?? "unknown"),
        ...(telegramMsg.chat.type === "private" && userId === telegramMsg.chat.id ? { directSender: String(userId) } : {}),
        text: messageText,
        // A forwarded message is somebody else's words.
        typedText: isForwarded(telegramMsg) ? undefined : messageText,
        attachments,
        failedAttachments,
        raw: telegramMsg,
        transportMeta: {
          chatType: telegramMsg.chat.type,
        },
        ...(this.addressEmployees ? {
          addressText: whole?.addressText ?? addressText,
          answersEmployee: whole?.answers ?? answersEmployee,
          answeredText,
          answeredBoards,
          lookupFailed: (whole ?? { lookup }).lookup === "failed",
          album: albumKey,
        } : {}),
      };

      this.handler(msg);
    });
  }

  async stop(): Promise<void> {
    this.auth?.stop();
    this.typing.clear();
    await this.bot.stopPolling();
    this.started = false;
    logger.info("[telegram] Connector stopped");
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
      channel: String(replyContext.chatId ?? ""),
      messageTs: replyContext.messageId != null ? String(replyContext.messageId) : undefined,
      replyContext,
    };
  }

  /** Nothing to look for in a message that starts with the bot's own `@name`, even if an employee shares it. */
  private withoutOwnName(text: string): string {
    const name = leadingAddress(text)?.name.toLowerCase();
    return name !== undefined && name === this.username?.toLowerCase() ? "" : text;
  }

  private botChat(channel: string): BotChat | undefined {
    return this.botId === undefined ? undefined : { connector: this.id, bot: String(this.botId), channel };
  }

  /** The employee whose message is replied to, its words without the name that heads it, and the private boards they carry. */
  private answered(channel: string, original: any): { employee: string; text?: string; boards: string[] | null } | undefined {
    const chat = this.botChat(channel);
    const sender = chat && senderOf(chat, String(original.message_id));
    if (!sender) return undefined;
    const words = messageTextFromTelegram(original);
    const headed = sender.labelled ? words.indexOf("\n") + 1 : 0;
    return { employee: sender.employee, text: (sender.labelled && !headed ? "" : words.slice(headed)) || undefined, boards: sender.boards };
  }

  /** The label a target's messages are headed with, on a connector that addresses employees. */
  private labelOf(target: Target): string | undefined {
    return this.addressEmployees ? target.label : undefined;
  }

  private async safeSend(
    chatId: string,
    text: string,
    opts: SendMessageOptions = {},
    label?: string,
    from?: Omit<SentMessage, "labelled">,
  ): Promise<string | undefined> {
    const head = heading(label);
    // Each chunk of a long answer is a message of its own, and a reply may be to any of them. The chat is the one
    // Telegram names, since a channel may be asked for by its public name.
    const landed = (result: { message_id: number; chat?: { id: number } }): string => {
      const id = String(result.message_id);
      const chat = from ? this.botChat(String(result.chat?.id ?? chatId)) : undefined;
      if (chat) recordSender(chat, id, { ...from!, labelled: Boolean(label) });
      return id;
    };
    try {
      const result = await this.bot.sendMessage(chatId, head.markdown + text, {
        parse_mode: "Markdown",
        ...opts,
      });
      return landed(result);
    } catch (err) {
      // On parse error, retry without Markdown formatting. Strip the markers we
      // added during conversion so users don't see literal asterisks/underscores.
      logger.warn(`[telegram] Send failed with Markdown, retrying as plain text: ${err}`);
      try {
        const result = await this.bot.sendMessage(chatId, head.plain + stripTelegramMarkdown(text), opts);
        return landed(result);
      } catch (retryErr) {
        logger.error(`[telegram] Send failed: ${retryErr}`);
        throw retryErr;
      }
    }
  }

  async sendMessage(target: Target, text: string): Promise<string | undefined> {
    if (!text || !text.trim()) return undefined;
    return this.sendChunks(target, text);
  }

  /** Send `text` in as many messages as it takes, the first headed by the target's label. */
  private async sendChunks(target: Target, text: string, opts: SendMessageOptions = {}): Promise<string | undefined> {
    let label = this.labelOf(target);
    const { sentBy } = target;
    const from = this.addressEmployees && sentBy ? { employee: sentBy.employee, boards: boardsSentWith(sentBy) } : undefined;
    let lastMessageId: string | undefined;
    for (const chunk of formatResponse(text, heading(label).markdown.length)) {
      if (!chunk.trim()) continue;
      const id = await this.safeSend(target.channel, chunk, opts, label, from);
      if (id) lastMessageId = id;
      label = undefined;
    }
    return lastMessageId;
  }

  async replyMessage(target: Target, text: string): Promise<string | undefined> {
    if (!text || !text.trim()) return undefined;
    const replyText = this.auth?.decorateReply(target.replyContext, text) ?? text;
    const replyToId =
      target.replyContext?.messageId != null
        ? Number(target.replyContext.messageId)
        : undefined;
    const opts: SendMessageOptions = {};
    if (replyToId) {
      opts.reply_parameters = { message_id: replyToId };
    }
    return this.sendChunks(target, replyText, opts);
  }

  async setTypingStatus(channelId: string, threadTs: string | undefined, status: string): Promise<void> {
    await this.typing.set(channelId, threadTs ?? "", Boolean(status));
  }

  turnEnded(target: Target): void {
    this.typing.turnEnded(target.channel, target.thread || target.messageTs || "");
  }

  async addReaction(_target: Target, _emoji: string): Promise<void> {
    // Telegram Bot API reaction support is limited; no-op for now
  }

  async removeReaction(_target: Target, _emoji: string): Promise<void> {
    // No-op
  }

  async editMessage(target: Target, text: string): Promise<void> {
    if (!target.messageTs) return;
    if (!text || !text.trim()) return;
    // Apply the same markdown conversion as sends; edits are single-message,
    // so keep only the first chunk (truncated to the platform limit).
    const head = heading(this.labelOf(target)).markdown;
    const [converted] = formatResponse(text, head.length);
    await this.bot.editMessageText(head + converted, {
      chat_id: target.channel,
      message_id: Number(target.messageTs),
      parse_mode: "Markdown",
    });
  }

  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }
}

function messageTextFromTelegram(telegramMsg: any): string {
  return telegramMsg.text || telegramMsg.caption || "";
}
