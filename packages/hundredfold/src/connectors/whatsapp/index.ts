import makeWASocketImport, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
  downloadMediaMessage,
  normalizeMessageContent,
  proto,
  type WASocket,
  type WAMessage,
} from "@whiskeysockets/baileys";
// Handle ESM/CJS interop — Baileys may export as .default in some environments
const makeWASocket = ((makeWASocketImport as any).default ?? makeWASocketImport) as typeof makeWASocketImport;
import type {
  Connector,
  ConnectorCapabilities,
  ConnectorHealth,
  IncomingMessage,
  Target,
} from "../../shared/types.js";
import { logger } from "../../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import { holdsAHome, markCredentialDir } from "../../shared/credential-dir.js";
import { formatResponse } from "./format.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs";

export interface WhatsAppConnectorConfig {
  /** Unique instance identifier (e.g. "whatsapp-main") */
  id?: string;
  /** Where to store session credentials (default: HUNDREDFOLD_HOME/.whatsapp-auth) */
  authDir?: string;
  /** Who besides your own note-to-self chat may message, as JIDs (e.g. "447700900000@s.whatsapp.net") — empty = nobody else */
  allowFrom?: string[];
  ignoreOldMessagesOnBoot?: boolean;
}

// Minimal ILogger implementation that routes Baileys noise to silence
const silentLogger = {
  level: "silent",
  child: () => silentLogger,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

type MessageContent = ReturnType<typeof normalizeMessageContent>;

function isForwarded(content: MessageContent): boolean {
  return [content?.extendedTextMessage, content?.imageMessage, content?.documentMessage, content?.videoMessage, content?.audioMessage]
    .some((part) => part?.contextInfo?.isForwarded === true);
}

const { AssociationType } = proto.MessageAssociation;
/** Extra uploads of a photo or video that has its own message (its HD or motion version). */
const SECOND_UPLOADS: ReadonlySet<number> = new Set([
  AssociationType.HD_IMAGE_DUAL_UPLOAD,
  AssociationType.HD_VIDEO_DUAL_UPLOAD,
  AssociationType.HEVC_VIDEO_DUAL_UPLOAD,
  AssociationType.MOTION_PHOTO,
]);

function isSecondUpload(...contents: MessageContent[]): boolean {
  return contents.some((content) => SECOND_UPLOADS.has(content?.messageContextInfo?.messageAssociation?.associationType ?? 0));
}

// A Map: the type is the sender's to choose, and an object would answer to "constructor".
const AUDIO_EXTENSIONS = new Map([["audio/ogg", "ogg"], ["audio/mp4", "m4a"], ["audio/mpeg", "mp3"], ["audio/aac", "aac"], ["audio/amr", "amr"]]);

const DOCUMENT_EXTENSIONS = new Map([
  ...AUDIO_EXTENSIONS,
  ["application/pdf", "pdf"],
  ["application/msword", "doc"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.ms-excel", "xls"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.ms-powerpoint", "ppt"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.oasis.opendocument.text", "odt"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"],
  ["application/vnd.oasis.opendocument.presentation", "odp"],
  ["application/rtf", "rtf"],
  ["application/json", "json"],
  ["application/xml", "xml"],
  ["application/zip", "zip"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
  ["text/markdown", "md"],
  ["text/html", "html"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/heic", "heic"],
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
]);

/** A media type as the tables above spell it: the sender's may be in any case, and carry parameters. */
function mediaType(mimetype: string | null | undefined): string {
  return mimetype?.split(";")[0]!.trim().toLowerCase() ?? "";
}

/** How the file a message carries is saved and, should it not arrive, named; null when it carries none. */
function mediaOf(content: MessageContent): { ext: string; mimeType: string; name: string } | null {
  if (content?.imageMessage) return { ext: "jpg", mimeType: "image/jpeg", name: "unnamed image" };
  if (content?.videoMessage) return { ext: "mp4", mimeType: "video/mp4", name: "unnamed video" };
  if (content?.audioMessage) {
    const mimeType = mediaType(content.audioMessage.mimetype) || "audio/ogg";
    return { ext: AUDIO_EXTENSIONS.get(mimeType) ?? "bin", mimeType, name: "unnamed audio" };
  }
  if (content?.documentMessage) {
    const mimeType = mediaType(content.documentMessage.mimetype) || "application/octet-stream";
    return { ext: DOCUMENT_EXTENSIONS.get(mimeType) ?? "bin", mimeType, name: content.documentMessage.fileName || "unnamed document" };
  }
  return null;
}

export class WhatsAppConnector implements Connector {
  name = "whatsapp";
  id: string;
  private sock: WASocket | null = null;
  private config: WhatsAppConnectorConfig;
  private handler: ((msg: IncomingMessage) => void) | null = null;
  private bootTimeMs = Date.now();
  private allowedJids: Set<string>;
  private connectionStatus: "starting" | "running" | "stopped" | "error" | "qr_pending" = "starting";
  private lastError: string | null = null;
  private authDir: string;
  private latestQr: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private typingIntervals = new Map<string, ReturnType<typeof setInterval>>();

  private readonly capabilities: ConnectorCapabilities = {
    threading: false,
    messageEdits: false,
    reactions: false,
    attachments: true,
  };

  constructor(config: WhatsAppConnectorConfig) {
    this.id = config.id || "whatsapp";
    this.config = config;
    const defaultAuthDir = path.join(HUNDREDFOLD_HOME, ".whatsapp-auth");
    this.authDir = config.authDir ?? (this.id === "whatsapp" ? defaultAuthDir : path.join(defaultAuthDir, this.id));
    this.allowedJids = new Set(config.allowFrom ?? []);
    if (holdsAHome(this.authDir)) {
      throw new Error(`WhatsApp authDir "${this.authDir}" holds your home or the instance folder: give it a folder of its own`);
    }
    fs.mkdirSync(this.authDir, { recursive: true });
    markCredentialDir(this.authDir);
  }

  onMessage(handler: (msg: IncomingMessage) => void): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    await this.connect();
  }

  private scheduleReconnect(): void {
    if (this.connectionStatus === "stopped") return;
    // Exponential backoff: 5s, 10s, 20s, 40s, 60s max
    const delay = Math.min(5000 * Math.pow(2, this.reconnectAttempts), 60000);
    this.reconnectAttempts++;
    logger.info(`WhatsApp reconnecting in ${delay / 1000}s (attempt ${this.reconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private async connect(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);

    // Fetch latest WA Web version to avoid 405 rejections from outdated version
    const { version } = await fetchLatestWaWebVersion().catch(() => ({ version: undefined }));

    this.sock = makeWASocket({
      auth: state,
      printQRInTerminal: false,
      logger: silentLogger as never,
      browser: Browsers.macOS("Chrome"),
      ...(version ? { version } : {}),
    });

    this.sock.ev.on("creds.update", saveCreds);

    this.sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        this.latestQr = qr;
        this.connectionStatus = "qr_pending";
        logger.info("WhatsApp QR code generated — scan with your WhatsApp app to connect");
      }
      if (connection === "open") {
        this.latestQr = null;
        this.connectionStatus = "running";
        this.lastError = null;
        this.reconnectAttempts = 0;
        logger.info("WhatsApp connector connected");
      }
      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        logger.info(`WhatsApp connection closed (${statusCode}), reconnecting: ${!isLoggedOut}`);
        if (!isLoggedOut && this.connectionStatus !== "stopped") {
          this.connectionStatus = "starting";
          this.scheduleReconnect();
        } else {
          this.connectionStatus = "stopped";
        }
      }
    });

    this.sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const message of messages) {
        try {
          await this.handleMessage(message);
        } catch (err) {
          logger.error(`WhatsApp message handler error: ${err instanceof Error ? err.message : err}`);
        }
      }
    });
  }

  async stop(): Promise<void> {
    this.connectionStatus = "stopped";
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const interval of this.typingIntervals.values()) {
      clearInterval(interval);
    }
    this.typingIntervals.clear();
    await this.sock?.end(undefined);
    logger.info("WhatsApp connector stopped");
  }

  getCapabilities(): ConnectorCapabilities {
    return this.capabilities;
  }

  getQrCode(): string | null {
    return this.latestQr;
  }

  getHealth(): ConnectorHealth {
    let status: ConnectorHealth["status"] = "stopped";
    if (this.connectionStatus === "running") status = "running";
    else if (this.connectionStatus === "qr_pending") status = "qr_pending";
    return {
      status,
      detail: this.connectionStatus === "qr_pending"
        ? "Scan QR code in settings to connect"
        : (this.lastError ?? undefined),
      capabilities: this.capabilities,
    };
  }

  reconstructTarget(replyContext: Record<string, unknown> | null | undefined): Target {
    const ctx = (replyContext ?? {}) as Record<string, string | null>;
    return {
      channel: (typeof ctx.channel === "string" ? ctx.channel : "") ?? "",
      thread: undefined,
      messageTs: typeof ctx.messageTs === "string" ? ctx.messageTs : undefined,
    };
  }

  async sendMessage(target: Target, text: string): Promise<string | undefined> {
    return this.replyMessage(target, text);
  }

  async replyMessage(target: Target, text: string): Promise<string | undefined> {
    if (!this.sock || this.connectionStatus !== "running") {
      throw new Error("WhatsApp connector is not connected");
    }
    const chunks = formatResponse(text);
    let lastId: string | undefined;
    for (const chunk of chunks) {
      const result = await this.sock.sendMessage(target.channel, { text: chunk });
      if (result?.key?.id) lastId = result.key.id;
    }
    return lastId;
  }

  async editMessage(_target: Target, _text: string): Promise<void> {
    // WhatsApp doesn't support editing via Baileys reliably — no-op
  }

  async addReaction(_target: Target, _emoji: string): Promise<void> {
    // No-op: reactions are supported in WA but complex to map from Slack emoji names
  }

  async removeReaction(_target: Target, _emoji: string): Promise<void> {
    // No-op
  }

  async setTypingStatus(channelId: string, _threadTs: string | undefined, status: string): Promise<void> {
    // Cleared before the connection check: a turn can end while the socket is reconnecting.
    const existing = this.typingIntervals.get(channelId);
    if (existing) {
      clearInterval(existing);
      this.typingIntervals.delete(channelId);
    }
    if (!this.sock || this.connectionStatus !== "running") return;
    if (status) {
      // Show "typing..." and refresh every 20s (WhatsApp composing expires ~25s)
      await this.sock.sendPresenceUpdate("composing", channelId).catch(() => {});
      const interval = setInterval(() => {
        this.sock?.sendPresenceUpdate("composing", channelId).catch(() => {});
      }, 20_000);
      this.typingIntervals.set(channelId, interval);
    } else {
      await this.sock.sendPresenceUpdate("paused", channelId).catch(() => {});
    }
  }

  turnEnded(target: Target): void {
    // A turn that answered has already said it is no longer typing: say it only for one that did not.
    if (this.typingIntervals.has(target.channel)) void this.setTypingStatus(target.channel, undefined, "");
  }

  private async isAllowed(message: WAMessage, jid: string): Promise<boolean> {
    if (this.allowedJids.size === 0) return false;
    if (this.allowedJids.has(jid)) return true;
    // A linked ID (`@lid`) stands in for a phone number, which is what allowFrom lists.
    if (!jid.endsWith("@lid")) return false;
    const phone = await this.phoneJidFor(message, jid);
    if (!phone) {
      logger.warn(`WhatsApp message from ${jid} refused: no phone number is known for this linked ID, so it cannot be matched against allowFrom`);
      return false;
    }
    return this.allowedJids.has(phone);
  }

  /** The sender's phone JID as the library reports it: beside the message, or in its stored mapping. */
  private async phoneJidFor(message: WAMessage, lid: string): Promise<string | null> {
    const isPhone = (jid: string | null | undefined): jid is string => Boolean(jid?.endsWith("@s.whatsapp.net"));
    let phone: string | null | undefined = message.key.remoteJidAlt;
    if (!isPhone(phone)) {
      try {
        phone = await this.sock?.signalRepository.lidMapping.getPNForLID(lid);
      } catch (err) {
        logger.debug(`WhatsApp linked ID lookup failed: ${err}`);
        return null;
      }
    }
    // A mapping can name one of the person's devices (`number:device@...`).
    return isPhone(phone) ? phone.replace(/:\d+(?=@)/, "") : null;
  }

  private async handleMessage(message: WAMessage): Promise<void> {
    const jid = message.key.remoteJid;
    const ownJid = this.sock?.user?.id ?? "";
    const ownJidBare = ownJid.split(":")[0] + "@s.whatsapp.net";
    // WhatsApp now uses LID (Linked ID) format — extract from sock.user.lid
    const ownLid = (this.sock?.user as any)?.lid ?? "";
    const ownLidBare = ownLid ? ownLid.split(":")[0] + "@lid" : "";

    if (!jid) return;
    if (jid.endsWith("@g.us")) return;
    if (jid.endsWith("@newsletter")) return;
    if (jid.endsWith("@broadcast")) return;

    // Allow "note to self" — matches own phone JID or own LID
    const isSelfChat = message.key.fromMe && (
      jid === ownJidBare || jid === ownJid ||
      jid === ownLidBare || jid === ownLid
    );

    if (message.key.fromMe && !isSelfChat) return;

    const msgTimestampMs = Number(message.messageTimestamp ?? 0) * 1000;
    if (
      this.config.ignoreOldMessagesOnBoot !== false &&
      msgTimestampMs < this.bootTimeMs
    ) return;

    // If no allowFrom configured, only self-chat is allowed.
    // If allowFrom is set, also allow those specific JIDs.
    if (!isSelfChat && !(await this.isAllowed(message, jid))) return;
    if (!this.handler) return;

    // Disappearing, view-once and captioned-document messages hold the words and the file inside a wrapper.
    const content = normalizeMessageContent(message.message);
    if (isSecondUpload(message.message ?? undefined, content)) return;

    const text =
      content?.conversation ||
      content?.extendedTextMessage?.text ||
      content?.imageMessage?.caption ||
      content?.documentMessage?.caption ||
      content?.videoMessage?.caption ||
      "";
    const media = mediaOf(content);

    // A file counts without words: a voice note never has any.
    if (!text.trim() && !media) return;
    logger.info(`WhatsApp message received from ${jid}`);

    // Download media attachment if present
    const attachments: Array<{ name: string; localPath: string; mimeType: string; url: string }> = [];
    const failedAttachments: string[] = [];
    if (media && this.sock) {
      try {
        const buffer = await downloadMediaMessage(message, "buffer", {}, {
          logger: silentLogger as never,
          reuploadRequest: this.sock.updateMediaMessage,
        });
        const filename = `wa-attachment-${randomUUID()}.${media.ext}`;
        const tmpDir = path.join(HUNDREDFOLD_HOME, "tmp");
        const localPath = path.join(tmpDir, filename);
        fs.mkdirSync(tmpDir, { recursive: true });
        fs.writeFileSync(localPath, buffer as Buffer);
        // The sender's name for a document is for reading only; it never becomes part of a path.
        const name = content?.documentMessage?.fileName || filename;
        attachments.push({ name, localPath, mimeType: media.mimeType, url: localPath });
      } catch (err) {
        // Non-fatal: the turn runs without the file and is told it is missing.
        logger.warn(`[whatsapp] Failed to download attachment ${JSON.stringify(media.name)}: ${err instanceof Error ? err.message : err}`);
        failedAttachments.push(media.name);
      }
    }

    const sessionKey = `${this.id}:${jid}`;
    const replyContext = { channel: jid, thread: null, messageTs: message.key.id ?? null };

    const incomingMessage: IncomingMessage = {
      connector: this.id,
      source: "whatsapp",
      sessionKey,
      channel: jid,
      thread: undefined,
      user: jid.replace("@s.whatsapp.net", ""),
      userId: jid,
      text,
      // A forwarded message is somebody else's words.
      typedText: isForwarded(content) ? undefined : text,
      attachments,
      failedAttachments,
      replyContext,
      messageId: message.key.id ?? undefined,
      transportMeta: { jid },
      raw: message,
    };

    this.handler(incomingMessage);
  }
}
