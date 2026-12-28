import type { JSONRPCMessage, RequestId } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import type { Readable, Writable } from "node:stream";

const ANSWER_TIMEOUT_MS = 10_000;

/**
 * Answers the requests that are still running when the input ends, and a last
 * one without a line break. The SDK drops them, so a script that writes its
 * requests and closes the pipe would get no reply. Any other reason to close
 * still takes effect at once.
 */
export class StdioTransport extends StdioServerTransport {
  /** Called when the input ends, before waiting for the last answers. */
  oninputend?: () => void;
  private unanswered = new Set<RequestId>();
  private waiting: (() => void)[] = [];

  constructor(
    input?: Readable,
    output?: Writable,
    timeout = ANSWER_TIMEOUT_MS
  ) {
    super(input, output);
    const close = this._onstdinclose;
    this._onstdinclose = () => {
      this._ondata(Buffer.from("\n"));
      this.oninputend?.();
      this.oninputend = undefined; // "end" and "close" both lead here.
      if (!this.unanswered.size) return close();
      this.waiting.push(close);
      // Only a request that is still running keeps the process alive.
      setTimeout(close, timeout).unref();
    };
  }

  override start(): Promise<void> {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      // A subscription stays open, and a cancelled request gets no answer.
      if ("method" in message) {
        if ("id" in message && message.method !== "subscriptions/listen")
          this.unanswered.add(message.id);
        else if (message.method === "notifications/cancelled")
          this.settle(message.params?.requestId as RequestId);
      }
      receive?.(message);
    };
    return super.start();
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    try {
      await super.send(message);
    } finally {
      if (!("method" in message) && message.id !== undefined)
        this.settle(message.id);
    }
  }

  private settle(id: RequestId): void {
    this.unanswered.delete(id);
    if (this.unanswered.size) return;
    for (const close of this.waiting.splice(0)) close();
  }
}
