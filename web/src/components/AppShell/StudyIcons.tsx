interface IconProps {
  width?: number;
  height?: number;
}

function PageTransferIcon({
  width,
  height,
  incoming,
}: Readonly<IconProps & { incoming: boolean }>) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M15 9V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-2M6.5 7h5M6.5 10h2" />
      <path d={incoming ? 'M21 13H10m4-4-4 4 4 4' : 'M10 13h11m-4-4 4 4-4 4'} />
    </svg>
  );
}

export function FromNotionIcon(props: Readonly<IconProps>) {
  return <PageTransferIcon {...props} incoming={false} />;
}

export function ToNotionIcon(props: Readonly<IconProps>) {
  return <PageTransferIcon {...props} incoming />;
}

export function MindMapIcon({ width, height }: Readonly<IconProps>) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 12h1a3 3 0 0 0 3-3V8a3 3 0 0 1 3-3h1M8 12h1a3 3 0 0 1 3 3v1a3 3 0 0 0 3 3h1" />
      <rect x="2" y="9" width="6" height="6" rx="2" />
      <rect x="16" y="2" width="6" height="6" rx="2" />
      <rect x="16" y="16" width="6" height="6" rx="2" />
    </svg>
  );
}
