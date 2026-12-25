import { MindmapData } from '../../../usecases/mindmaps/MindmapData';
import { MindmapFileUnreadableError } from './MindmapFileUnreadableError';

interface RawNode {
  id: string;
  label: string;
}

interface RawEdge {
  source: string;
  target: string;
}

interface RawGraph {
  nodes: RawNode[];
  edges: RawEdge[];
}

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const EXPORT_AGAIN =
  'Export the map again from Brainstorms using the JSON export option, then upload the new file.';

function assertShape(value: unknown): asserts value is RawGraph {
  if (!isObject(value)) {
    throw new MindmapFileUnreadableError(
      `This file isn't a Brainstorms map. ${EXPORT_AGAIN}`
    );
  }
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v['nodes'])) {
    throw new MindmapFileUnreadableError(
      `This Brainstorms file is missing its nodes. ${EXPORT_AGAIN}`
    );
  }
  if (!Array.isArray(v['edges'])) {
    throw new MindmapFileUnreadableError(
      `This Brainstorms file is missing its connections. ${EXPORT_AGAIN}`
    );
  }
  if (!v['nodes'].every(isObject)) {
    throw new MindmapFileUnreadableError(
      `This Brainstorms file has a node 2anki can't read. ${EXPORT_AGAIN}`
    );
  }
  if (!v['edges'].every(isObject)) {
    throw new MindmapFileUnreadableError(
      `This Brainstorms file has a connection 2anki can't read. ${EXPORT_AGAIN}`
    );
  }
}

export function parseBrainstormsJson(text: string): MindmapData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MindmapFileUnreadableError(
      `Couldn't read this Brainstorms file. ${EXPORT_AGAIN}`
    );
  }
  assertShape(parsed);
  return {
    nodes: parsed.nodes.map((n) => ({
      id: String(n.id),
      label: String(n.label),
    })),
    edges: parsed.edges.map((e) => ({
      source: String(e.source),
      target: String(e.target),
    })),
  };
}
