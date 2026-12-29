import { useRef } from 'react';

export const PREVIEW_MESSAGE_TYPE = '2anki-template-preview';

export const PREVIEW_SHELL = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>addEventListener('message',function(event){var data=event.data;if(event.source!==parent||data===null||typeof data!=='object'||data.type!=='${PREVIEW_MESSAGE_TYPE}'||typeof data.html!=='string'){return;}document.open();document.write(data.html);document.close();});</script></body></html>`;

interface PreviewFrameProps {
  readonly previewDocument: string;
  readonly title: string;
  readonly className: string;
  readonly describedBy?: string;
}

function ShellFrame({
  previewDocument,
  title,
  className,
  describedBy,
}: PreviewFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const delivered = useRef(false);

  const deliver = () => {
    const target = frameRef.current?.contentWindow;
    if (delivered.current || target == null) return;
    delivered.current = true;
    target.postMessage(
      { type: PREVIEW_MESSAGE_TYPE, html: previewDocument },
      '*'
    );
  };

  return (
    <iframe
      ref={frameRef}
      title={title}
      aria-describedby={describedBy}
      className={className}
      sandbox="allow-scripts"
      srcDoc={PREVIEW_SHELL}
      onLoad={deliver}
    />
  );
}

export function PreviewFrame(props: PreviewFrameProps) {
  return <ShellFrame key={props.previewDocument} {...props} />;
}
