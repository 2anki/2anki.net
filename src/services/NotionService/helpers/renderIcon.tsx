import { renderToStaticMarkup } from 'react-dom/server';

import instrumentedAxios from '../../observability/instrumentedAxios';
import { withDeadline } from '../blocks/media/BlockBookmark/hooks/withDeadline';

export const ICON_CHECK_DEADLINE_MS = 10_000;
export const ICON_CHECK_MAX_BYTES = 1024 * 1024;

export default async function renderIcon(icon?: string) {
  if (!icon) {
    return null;
  }
  if (icon.startsWith('http') || icon.startsWith('data:image')) {
    if (icon.startsWith('http')) {
      let validIcon = true;
      await withDeadline(ICON_CHECK_DEADLINE_MS, (signal) =>
        instrumentedAxios.get('notion', icon, {
          responseType: 'arraybuffer',
          maxContentLength: ICON_CHECK_MAX_BYTES,
          signal,
        })
      ).catch(function (error) {
        if (error.response && error.response.status === 404) {
          validIcon = false;
        }
      });
      if (!validIcon) {
        return null;
      }
    }
    return renderToStaticMarkup(<img src={icon} width="32" />);
  }

  return renderToStaticMarkup(<span className="icon">{icon}</span>);
}
