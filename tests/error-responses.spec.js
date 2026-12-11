// Errors while answering a request (e.g. a Redis ACL refusing CLIENT LIST)
// must be reported back to Taskforce, not crash the process or leave the
// request unanswered.
const { WebSocketServer } = require("ws");

jest.mock("../dist/queues-cache", () => {
  const actual = jest.requireActual("../dist/queues-cache");
  return {
    ...actual,
    getCache: jest.fn(),
    updateQueuesCache: jest.fn().mockResolvedValue([]),
  };
});

const queuesCache = require("../dist/queues-cache");
const { Socket } = require("../dist/socket");
const { BullMQResponders } = require("../dist/responders/bullmq-responders");
const { BullMQV6Responders } = require("../dist/responders/bullmqv6-responders");
const { BullResponders } = require("../dist/responders/bull-responders");

const noperm = () =>
  new Error(
    "NOPERM User taskforce has no permissions to run the 'client|list' command"
  );

const responders = [
  ["bullmq", BullMQResponders],
  ["bullmq v6", BullMQV6Responders],
  ["bull", BullResponders],
];

describe.each(responders)("%s responders", (_name, { respondQueueCommand, respondJobCommand }) => {
  it("rejects when a paginated command fails, instead of an unhandled rejection", async () => {
    const ws = { send: jest.fn() };
    const queue = { getWorkers: jest.fn().mockRejectedValue(noperm()) };

    await expect(
      respondQueueCommand(ws, queue, {
        id: "m1",
        data: { cmd: "getWorkers", start: 0, end: 10 },
      })
    ).rejects.toThrow("NOPERM");
    expect(ws.send).not.toHaveBeenCalled();
  });

  it("answers getJobLogs once", async () => {
    const ws = { send: jest.fn() };
    const queue = {
      getJobLogs: jest.fn().mockResolvedValue({ count: 1, logs: ["a"] }),
      getRepeatableCount: jest.fn().mockResolvedValue(3),
      getJobSchedulersCount: jest.fn().mockResolvedValue(3),
      keys: { repeat: "bull:q:repeat" },
      client: Promise.resolve({ zcard: jest.fn().mockResolvedValue(3) }),
    };

    await respondQueueCommand(ws, queue, {
      id: "m2",
      data: { cmd: "getJobLogs", jobId: "1" },
    });

    expect(ws.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
      id: "m2",
      data: { count: 1, logs: ["a"] },
    });
  });

  it("updates a job without reporting a missing command", async () => {
    const ws = { send: jest.fn() };
    const job = {
      update: jest.fn().mockResolvedValue(undefined),
      updateData: jest.fn().mockResolvedValue(undefined),
    };
    const queue = { getJob: jest.fn().mockResolvedValue(job) };
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      await respondJobCommand(ws, queue, {
        id: "m3",
        data: { cmd: "update", jobId: "1", data: { a: 1 } },
      });
      expect(consoleError).not.toHaveBeenCalled();
      expect(ws.send).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("Socket", () => {
  let server;
  let port;

  beforeEach(async () => {
    server = new WebSocketServer({ port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    port = server.address().port;
  });

  afterEach(async () => {
    // A normal closure: the connector doesn't try to reconnect
    await Promise.all(
      [...server.clients].map(
        (client) =>
          new Promise((resolve) => {
            client.once("close", resolve);
            client.close(1000);
          })
      )
    );
    await new Promise((resolve) => server.close(resolve));
  });

  it("answers a failed request with its error and keeps running", async () => {
    const queue = { getWorkers: jest.fn().mockRejectedValue(noperm()) };
    queuesCache.getCache.mockReturnValue({
      "bull:q": { queue, responders: BullMQResponders },
    });
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});

    const connected = new Promise((resolve) => server.once("connection", resolve));
    Socket("test", `ws://localhost:${port}`, "token", {
      host: "localhost",
      port: 6379,
    });
    const client = await connected;

    const answers = [];
    client.on("message", (raw) => answers.push(JSON.parse(raw.toString())));
    const nextAnswer = () =>
      new Promise((resolve) => {
        const check = () =>
          answers.length ? resolve(answers.shift()) : setTimeout(check, 5);
        check();
      });

    const request = (id, cmd) =>
      client.send(
        JSON.stringify({
          id,
          data: { res: "queues", queueName: "q", queuePrefix: "bull", cmd },
        })
      );

    request("r1", "getWorkers");
    expect(await nextAnswer()).toEqual({
      id: "r1",
      err: "NOPERM User taskforce has no permissions to run the 'client|list' command",
    });

    // Still answering after the error
    queue.getWorkers.mockResolvedValue([{ id: "w1" }]);
    request("r2", "getWorkers");
    expect(await nextAnswer()).toEqual({ id: "r2", data: [{ id: "w1" }] });

    jest.restoreAllMocks();
  });
});
