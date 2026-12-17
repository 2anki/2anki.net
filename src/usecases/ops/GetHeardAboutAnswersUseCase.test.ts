import { GetHeardAboutAnswersUseCase } from './GetHeardAboutAnswersUseCase';

const useCaseOver = () =>
  new GetHeardAboutAnswersUseCase(
    {
      countByMonthAndCountry: async () => [
        { month: '2026-12', country: 'NO', source: 'search', count: '3' },
        { month: '2026-12', country: null, source: null, count: '1' },
      ],
      listNotes: async (limit: number) => [
        {
          month: '2026-12',
          country: 'NO',
          source: 'other',
          detail: `limit ${limit}`,
        },
      ],
    },
    () => new Date('2026-12-17T10:00:00.000Z')
  );

describe('GetHeardAboutAnswersUseCase', () => {
  it('returns numeric counts and keeps unknown country and closed answers as null', async () => {
    await expect(useCaseOver().execute()).resolves.toEqual({
      counts: [
        { month: '2026-12', country: 'NO', source: 'search', count: 3 },
        { month: '2026-12', country: null, source: null, count: 1 },
      ],
      notes: [
        {
          month: '2026-12',
          country: 'NO',
          source: 'other',
          detail: 'limit 200',
        },
      ],
      as_of: '2026-12-17T10:00:00.000Z',
    });
  });
});
