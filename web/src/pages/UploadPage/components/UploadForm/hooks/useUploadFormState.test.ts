// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useUploadFormState } from './useUploadFormState';

describe('useUploadFormState', () => {
  it('starts every converting screen without the slow line left from an earlier run', () => {
    const { result } = renderHook(() => useUploadFormState(vi.fn()));

    act(() => {
      result.current.setZoneState('converting');
      result.current.setProgressSlow(true);
    });
    act(() => result.current.setZoneState('error'));
    expect(result.current.progressSlow).toBe(true);

    act(() => result.current.setZoneState('converting'));

    expect(result.current.zoneState).toBe('converting');
    expect(result.current.progressSlow).toBe(false);
  });

  it('forgets the files being uploaded when the form starts over', () => {
    const { result } = renderHook(() => useUploadFormState(vi.fn()));
    const file = new File(['x'], 'notes.pdf');

    act(() => result.current.setUploadingFiles([file]));
    expect(result.current.uploadingFiles).toEqual([file]);

    act(() => result.current.resetForm());

    expect(result.current.uploadingFiles).toEqual([]);
  });
});
