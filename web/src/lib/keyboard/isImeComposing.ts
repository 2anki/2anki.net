interface KeyEventLike {
  nativeEvent?: { isComposing?: boolean };
  isComposing?: boolean;
  keyCode?: number;
}

const IME_PROCESS_KEY_CODE = 229;

export function isImeComposing(event: KeyEventLike): boolean {
  return (
    event.nativeEvent?.isComposing === true ||
    event.isComposing === true ||
    event.keyCode === IME_PROCESS_KEY_CODE
  );
}
