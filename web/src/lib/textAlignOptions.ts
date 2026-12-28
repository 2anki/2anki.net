export interface TextAlignOption {
  key: string;
  value: string;
}

export const TEXT_ALIGN_OPTIONS: readonly TextAlignOption[] = [
  { key: 'default', value: '' },
  { key: 'left', value: 'left' },
  { key: 'center', value: 'center' },
  { key: 'right', value: 'right' },
];
