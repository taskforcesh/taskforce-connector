import { Queue, Job } from "bullmq-v6";

import { respond } from "./respond";
import { getJobCounts, getRateLimitStatus } from "./rate-limit";
import { WebSocketClient } from "../ws-autoreconnect";

function paginate(
  ws: WebSocketClient,
  queue: Queue,
  messageId: string,
  start: number,
  end: number,
  method: string,
  opts?: {
    excludeData: boolean;
  }
) {
  start = start ?? 0;
  end = end ?? -1;
  return (<any>queue)[method](start, end, opts).then(function (jobs: Job[]) {
    respond(ws, Date.now(), messageId, jobs);
  });
}

async function respondJobCommand(ws: WebSocketClient, queue: Queue, msg: any) {
  const data = msg.data;
  const startTime = Date.now();
  const job = await queue.getJob(data.jobId);

  if (!job) {
    respond(ws, startTime, msg.id, { error: "Job not found" });
    return;
  }

  switch (data.cmd) {
    case "retry":
      await job.retry();
      break;
    case "promote":
      await job.promote();
      break;
    case "remove":
      await job.remove();
      break;
    case "discard":
      // discard() was removed in v6; move to failed achieves the same effect
      await job.moveToFailed(new Error("Discarded"), "0");
      break;
    case "moveToFailed":
      await job.moveToFailed(new Error("Failed manually"), "0");
      break;
    case "update":
      await job.updateData(data.data);
      break;
    default:
      console.error(
        `Missing command ${data.cmd}. Too old version of taskforce-connector?`
      );
  }
  respond(ws, startTime, msg.id);
}

async function respondQueueCommand(
  ws: WebSocketClient,
  queue: Queue,
  msg: any
) {
  const data = msg.data;
  const startTime = Date.now();
  switch (data.cmd) {
    case "getJob":
      const job = await queue.getJob(data.jobId);
      respond(ws, startTime, msg.id, job);
      break;
    case "getJobCounts":
      const jobCounts = await getJobCounts(queue, data);
      respond(ws, startTime, msg.id, jobCounts);
      break;
    case "getMetrics":
      const metrics = await (<any>queue).getMetrics(
        data.type,
        data.start,
        data.end
      );
      respond(ws, startTime, msg.id, metrics);
      break;
    case "getDependencies":
      const dependencies = await queue.getDependencies(
        data.parentId,
        data.type,
        data.start,
        data.end
      );
      respond(ws, startTime, msg.id, dependencies);
      break;

    case "getWaitingChildren":
    case "getWaiting":
    case "getActive":
    case "getDelayed":
    case "getCompleted":
    case "getFailed":
    case "getJobSchedulers":
    case "getWorkers":
      await paginate(ws, queue, msg.id, data.start, data.end, data.cmd, data.opts);
      break;

    case "getJobLogs":
      const logs = await queue.getJobLogs(data.jobId, data.start, data.end);
      respond(ws, startTime, msg.id, logs);
      break;

    case "getJobSchedulersCount": {
      const count = await queue.getJobSchedulersCount();
      respond(ws, startTime, msg.id, count);
      break;
    }

    case "getWaitingChildrenCount":
    case "getWaitingCount":
    case "getActiveCount":
    case "getDelayedCount":
    case "getCompletedCount":
    case "getFailedCount":
    case "getPrioritizedCount":
      const count = await (<any>queue)[data.cmd]();
      respond(ws, startTime, msg.id, count);
      break;
    case "getWorkersCount":
      const workers = await queue.getWorkers();
      respond(ws, startTime, msg.id, workers.length);
      break;
    case "removeRepeatableByKey":
    case "removeJobScheduler":
      // In BullMQ v6, removeRepeatableByKey was replaced by removeJobScheduler
      await queue.removeJobScheduler(data.key);
      respond(ws, startTime, msg.id);
      break;
    case "add":
      const [name, jobData, opts] = data.args as [string, object, object];
      await queue.add(name, jobData, opts);
      respond(ws, startTime, msg.id);
      break;
    case "empty":
      await queue.drain();
      respond(ws, startTime, msg.id);
      break;
    case "pause":
      await queue.pause();
      respond(ws, startTime, msg.id);
      break;
    case "resume":
      await queue.resume();
      respond(ws, startTime, msg.id);
      break;
    case "isPaused":
      const isPaused = await queue.isPaused();
      respond(ws, startTime, msg.id, isPaused);
      break;
    case "getRateLimitStatus":
      respond(ws, startTime, msg.id, await getRateLimitStatus(queue));
      break;
    case "obliterate":
      await queue.obliterate();
      respond(ws, startTime, msg.id);
      break;
    case "clean":
      await queue.clean(data.grace, data.limit, data.status);
      respond(ws, startTime, msg.id);
      break;
    case "retryJobs":
      await (<any>queue).retryJobs({
        status: data.status,
        count: data.count,
      });
      respond(ws, startTime, msg.id);
      break;
    default:
      console.error(
        `Missing command ${data.cmd}. Too old version of taskforce-connector?`
      );
      respond(ws, startTime, msg.id, null);
  }
}

export const BullMQV6Responders = {
  respondJobCommand,
  respondQueueCommand,
};
