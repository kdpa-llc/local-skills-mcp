import { PassThrough } from "node:stream";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import { StdioTransport } from "./stdio.js";

describe("stdio transport", () => {
  let input: PassThrough;
  let transport: StdioTransport;
  let closed: Mock<() => void>;

  const write = (...messages: object[]) => {
    for (const message of messages)
      input.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    input.end();
    return vi.advanceTimersByTimeAsync(0);
  };
  const answer = (id: number) =>
    transport.send({ jsonrpc: "2.0", id, result: {} });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    input = new PassThrough();
    transport = new StdioTransport(input, new PassThrough().resume(), 1000);
    closed = vi.fn<() => void>();
    transport.onclose = closed;
    transport.onmessage = vi.fn();
    await transport.start();
  });
  afterEach(async () => {
    await transport.close();
    vi.useRealTimers();
  });

  it("closes at once when nothing is running", async () => {
    await write({ method: "notifications/initialized" });
    expect(transport.onmessage).toBeDefined();
    expect(closed).toHaveBeenCalledOnce();
  });

  it("closes after the last answer", async () => {
    await write({ id: 1, method: "a" }, { id: 2, method: "b" });
    await answer(2);
    expect(closed).not.toHaveBeenCalled();
    await answer(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("answers a last request without a line break", async () => {
    input.end('{"jsonrpc":"2.0","id":1,"method":"a"}');
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).not.toHaveBeenCalled();
    await answer(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("tells the server that nobody sends anything any more", async () => {
    const ended = (transport.oninputend = vi.fn());
    await write({ id: 1, method: "a" });
    expect(ended).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();
    await answer(1);
    expect(closed).toHaveBeenCalledOnce();
  });

  it("ignores half a request at the end", async () => {
    transport.onerror = vi.fn();
    input.end('{"jsonrpc":"2.0","id":1,"me');
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toHaveBeenCalledOnce();
    expect(transport.onerror).not.toHaveBeenCalled();
  });

  it("does not wait for cancelled requests or open subscriptions", async () => {
    await write(
      { id: 1, method: "a" },
      { id: 2, method: "subscriptions/listen" },
      { method: "notifications/cancelled", params: { requestId: 1 } }
    );
    expect(closed).toHaveBeenCalledOnce();
  });

  it("gives up after a while and closes at once when asked to", async () => {
    await write({ id: 1, method: "a" });
    await vi.advanceTimersByTimeAsync(999);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toHaveBeenCalledOnce();

    input = new PassThrough();
    transport = new StdioTransport(input, new PassThrough());
    transport.onclose = closed;
    await transport.start();
    await write({ id: 1, method: "a" });
    await transport.close();
    expect(closed).toHaveBeenCalledTimes(2);
  });
});
