import { useLayoutEffect, useRef } from 'react';

export const PREVIEW_MESSAGE_TYPE = '2anki-template-preview';

export const PREVIEW_READY_TYPE = `${PREVIEW_MESSAGE_TYPE}-ready`;

export const PREVIEW_SHELL = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>addEventListener('message',function(event){var data=event.data;if(event.source!==parent||data===null||typeof data!=='object'||data.type!=='${PREVIEW_MESSAGE_TYPE}'||typeof data.html!=='string'){return;}document.open();document.write(data.html);document.close();});parent.postMessage({type:'${PREVIEW_READY_TYPE}'},'*');</script></body></html>`;

interface PreviewFrameProps {
  readonly previewDocument: string;
  readonly title: string;
  readonly className: string;
  readonly describedBy?: string;
}

const isReadyMessage = (data: unknown) =>
  typeof data === 'object' &&
  data !== null &&
  'type' in data &&
  data.type === PREVIEW_READY_TYPE;

function ShellFrame({
  previewDocument,
  title,
  className,
  describedBy,
}: PreviewFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);

  useLayoutEffect(() => {
    let delivered = false;
    const deliverOnReady = (event: MessageEvent) => {
      const target = frameRef.current?.contentWindow;
      if (delivered || target == null || event.source !== target) return;
      if (!isReadyMessage(event.data)) return;
      delivered = true;
      target.postMessage(
        { type: PREVIEW_MESSAGE_TYPE, html: previewDocument },
        '*'
      );
    };
    window.addEventListener('message', deliverOnReady);
    return () => window.removeEventListener('message', deliverOnReady);
  }, [previewDocument]);

  return (
    <iframe
      ref={frameRef}
      title={title}
      aria-describedby={describedBy}
      className={className}
      sandbox="allow-scripts"
      srcDoc={PREVIEW_SHELL}
    />
  );
}

export function PreviewFrame(props: PreviewFrameProps) {
  return <ShellFrame key={props.previewDocument} {...props} />;
}
