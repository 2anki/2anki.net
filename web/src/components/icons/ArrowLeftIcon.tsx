interface Props {
  width?: number;
  height?: number;
}

export default function ArrowLeftIcon({
  width = 20,
  height = 20,
}: Readonly<Props>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      width={width}
      height={height}
      aria-hidden="true"
      data-rtl-mirror=""
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18"
      />
    </svg>
  );
}
