import { censusFromHtml } from '../../infrastracture/adapters/fileConversion/censusFromHtml';
import { prepareDocument } from '../claude/prepareDocument';
import { attachmentTextOf, previewTextOf } from './htmlReaders';

export const htmlReadTasks = {
  previewText: previewTextOf,
  attachmentText: attachmentTextOf,
  census: censusFromHtml,
  claudeDocument: prepareDocument,
};

export type HtmlReadTask = keyof typeof htmlReadTasks;

export type HtmlReadResult<Task extends HtmlReadTask> = ReturnType<
  (typeof htmlReadTasks)[Task]
>;
