import type {
  JSONRPCMessage,
  MessageExtraInfo,
  Transport,
  TransportSendOptions,
} from "@modelcontextprotocol/client";

/** What an `initialize` reply must have for the official client to accept it. */
const REPLY_FIELDS = ["protocolVersion", "capabilities", "serverInfo"] as const;
type ReplyField = (typeof REPLY_FIELDS)[number];

/**
 * A transport as the official client sees it, with two things this SDK needs on the way.
 *
 * Every inbound message goes to `onInbound` first: the official client keeps some notifications to
 * itself. And an `initialize` reply is completed: minimal servers leave out `capabilities`,
 * `serverInfo` or even the revision, and the official client refuses them. `omitted` says what was
 * filled in, so nothing invented here is reported as the server's word.
 *
 * @internal
 */
export class ServerLink<T extends Transport> implements Transport {
  readonly omitted = new Set<ReplyField>();
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
  private initialize: { id: unknown; protocolVersion: unknown } | undefined;

  constructor(
    readonly inner: T,
    private readonly onInbound: (message: JSONRPCMessage) => void,
  ) {
    inner.onclose = () => this.onclose?.();
    inner.onerror = (error) => this.onerror?.(error);
    inner.onmessage = (message: JSONRPCMessage, extra?: MessageExtraInfo) =>
      this.receive(message, extra);
  }

  get hasPerRequestStream(): boolean {
    return this.inner.hasPerRequestStream === true;
  }

  get sessionId(): string | undefined {
    return this.inner.sessionId;
  }

  start(): Promise<void> {
    return this.inner.start();
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if ("method" in message && "id" in message && message.method === "initialize") {
      this.initialize = { id: message.id, protocolVersion: message.params?.protocolVersion };
    }
    return this.inner.send(message, options);
  }

  /** A server that named no revision gets no revision header either. */
  setProtocolVersion(version: string): void {
    if (!this.omitted.has("protocolVersion")) this.inner.setProtocolVersion?.(version);
  }

  /** Hands a message on as if the transport had received it. */
  receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    this.onInbound(message);
    this.onmessage?.(this.completed(message), extra);
  }

  private completed(message: JSONRPCMessage): JSONRPCMessage {
    const { initialize } = this;
    if (initialize === undefined || !("result" in message) || message.id !== initialize.id) {
      return message;
    }
    this.initialize = undefined;
    const given = message.result as Partial<Record<ReplyField, unknown>>;
    for (const field of REPLY_FIELDS) if (given[field] === undefined) this.omitted.add(field);
    return {
      ...message,
      result: {
        protocolVersion: initialize.protocolVersion,
        capabilities: {},
        serverInfo: { name: "unknown", version: "unknown" },
        ...given,
      },
    };
  }
}

/** The link to a server process. The client reads these two fields to know it talks over stdio. */
export class ProcessLink<
  T extends Transport & { readonly pid: number | null; readonly stderr: unknown },
> extends ServerLink<T> {
  get pid(): number | null {
    return this.inner.pid;
  }

  get stderr(): unknown {
    return this.inner.stderr;
  }
}
