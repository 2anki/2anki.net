import type { NodeProps } from '@xyflow/react';
import { createContext, useContext, type RefObject } from 'react';
import { MindmapNode } from './MindmapNode';

export interface MindmapNodeActions {
  commitLabel: (nodeId: string, label: string) => void;
  cancelEdit: (nodeId: string) => void;
  startRename: (nodeId: string) => void;
  centerOnNode: (nodeId: string) => void;
  setNodeColor: (nodeId: string, color: string | null) => void;
  deleteNode: (nodeId: string) => void;
  setNodeSize: (nodeId: string, width: number, height: number) => void;
  replaceNodeImage: (nodeId: string, file: File) => void;
}

export const MindmapNodeActionsContext = createContext<
  RefObject<MindmapNodeActions | null>
>({ current: null });

function ConnectedMindmapNode(props: NodeProps) {
  const latestActions = useContext(MindmapNodeActionsContext);
  const { id } = props;
  return (
    <MindmapNode
      {...props}
      data={{
        ...props.data,
        onCommit: (label: string) =>
          latestActions.current?.commitLabel(id, label),
        onCancel: () => latestActions.current?.cancelEdit(id),
        onStartRename: () => latestActions.current?.startRename(id),
        onCenter: () => latestActions.current?.centerOnNode(id),
        onSetColor: (color: string | null) =>
          latestActions.current?.setNodeColor(id, color),
        onDelete: () => latestActions.current?.deleteNode(id),
        onResizeEnd: (width: number, height: number) =>
          latestActions.current?.setNodeSize(id, width, height),
        onReplaceImage: (file: File) =>
          latestActions.current?.replaceNodeImage(id, file),
      }}
    />
  );
}

export const mindmapNodeTypes = { mindmap: ConnectedMindmapNode };
