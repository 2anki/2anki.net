import { parentPort } from 'node:worker_threads';

import { ownValue } from '../misc/ownValue';
import { htmlReadTasks } from './htmlReadTasks';
import type { HtmlReadReply, HtmlReadRequest } from './readHtmlOffThread';

const tasks: Readonly<Record<string, (html: string) => unknown>> =
  htmlReadTasks;

function replyTo(request: HtmlReadRequest): HtmlReadReply {
  const read = ownValue(tasks, request.task);
  if (read == null) {
    return {
      type: 'failed',
      id: request.id,
      name: 'Error',
      message: 'unknown html read task',
    };
  }
  try {
    return { type: 'done', id: request.id, value: read(request.html) };
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    return {
      type: 'failed',
      id: request.id,
      name: failure.name,
      message: failure.message,
    };
  }
}

if (parentPort != null) {
  const port = parentPort;
  port.on('message', (request: HtmlReadRequest) => {
    port.postMessage(replyTo(request));
  });
  port.postMessage({ type: 'ready' } satisfies HtmlReadReply);
}
