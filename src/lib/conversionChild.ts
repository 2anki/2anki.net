import { startChild } from './conversionChildRuntime';
import { runConversionInWorker } from './conversionTasks';
import { runUploadGenerationInWorker } from '../usecases/uploads/worker';
import { createConversionChildHandler } from './conversionChildHandler';
import { getEventsSink } from '../services/events/eventsSinkInstance';
import { getDatabase } from '../data_layer';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';

const handle = createConversionChildHandler({
  runConversion: runConversionInWorker,
  runUpload: runUploadGenerationInWorker,
});

async function onRetire(): Promise<void> {
  try {
    await getEventsSink().drain();
  } finally {
    await getDatabase().destroy();
  }
}

startChild({ handle, onRetire, notionCooldowns: notionTokenCooldowns });
