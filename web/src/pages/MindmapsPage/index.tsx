import { useParams } from 'react-router-dom';
import { MindmapList } from './MindmapList';
import { lazyWithRetry } from '../../lib/chunkReload';

const MindmapEditor = lazyWithRetry(
  () =>
    import('./MindmapEditor').then((module) => ({
      default: module.MindmapEditor,
    })),
  './pages/MindmapsPage/MindmapEditor'
);

export default function MindmapsPage() {
  const { id } = useParams<{ id?: string }>();

  if (id != null) {
    return <MindmapEditor />;
  }

  return <MindmapList />;
}
