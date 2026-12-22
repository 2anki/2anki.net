import { isResumableNotionRequest } from './ResumeInterruptedNotionJobsUseCase';

describe('isResumableNotionRequest for app jobs', () => {
  it('still resumes a job the app queued, although the marker is not kept', () => {
    expect(
      isResumableNotionRequest({
        id: 'page-1',
        owner: '42',
        isPaying: false,
        type: 'page',
        title: 'Notes',
        jobDbId: 1,
        client: 'app',
      })
    ).toBe(true);
  });
});
