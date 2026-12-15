import type {
  JSONRPCMessage,
  MessageExtraInfo,
  Transport,
  TransportSendOptions,
} from "@modelcontextprotocol/client";

/** Names, on a message of a long-lived request, the id of that request. */
const SUBSCRIPTION_KEY = "io.modelcontextprotocol/subscriptionId";

/** Hears the notifications of one long-lived request. */
export type StreamListener = (method: string, params: Record<string, unknown>) => void;

/** What an `initialize` reply must have for the official client to accept it. */
const REPLY_FIELDS = ["protocolVersion", "capabilities", "serverInfo"] as const;
type ReplyField = (typeof REPLY_FIELDS)[number];

/**
 * A transport as the official client sees it, with three things this SDK needs on the way.
 *
 * Every inbound message goes to `onInbound` first: the official client keeps some notifications to
 * itself. And an `initialize` reply is completed: minimal servers leave out `capabilities`,
 * `serverInfo` or even the revision, and the official client refuses them. `omitted` says what was
 * filled in, so nothing invented here is reported as the server's word. And the notifications of a
 * long-lived request reach the listener of that request, which only the request id tells apart.
 *
 * @internal
 */
export class ServerLink<T extends Transport> implements Transport {
  readonly omitted = new Set<ReplyField>();
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
  /** By the progress token of a request about to be sent. The official client picks the id. */
  private readonly expected = new Map<unknown, StreamListener>();
  private readonly streams = new Map<unknown, StreamListener>();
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
    if ("method" in message && "id" in message) this.bindStream(message);
    return this.inner.send(message, options);
  }

  /** Until the returned function runs, `listener` hears the request that carries `progressToken`. */
  expectStream(progressToken: string, listener: StreamListener): () => void {
    this.expected.set(progressToken, listener);
    return () => {
      this.expected.delete(progressToken);
      for (const [id, bound] of this.streams) if (bound === listener) this.streams.delete(id);
    };
  }

  private bindStream({ id, params }: { id: unknown; params?: { _meta?: object } }): void {
    const { progressToken } = (params?._meta ?? {}) as { progressToken?: unknown };
    const listener = this.expected.get(progressToken);
    if (listener !== undefined) this.streams.set(id, listener);
  }

  /** A server that named no revision gets no revision header either. */
  setProtocolVersion(version: string): void {
    if (!this.omitted.has("protocolVersion")) this.inner.setProtocolVersion?.(version);
  }

  /** Hands a message on as if the transport had received it. */
  receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    this.onInbound(message);
    if ("method" in message && !("id" in message)) {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const { [SUBSCRIPTION_KEY]: id } = (params._meta ?? {}) as Record<string, unknown>;
      this.streams.get(id)?.(message.method, params);
    }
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
