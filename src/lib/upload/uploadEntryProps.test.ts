import { uploadEntryProps } from './uploadEntryProps';

describe('uploadEntryProps', () => {
  it.each(['home', 'upload', 'landing', 'answers', 'deck_tool', 'docs'])(
    'keeps upload_page %s',
    (page) => {
      expect(uploadEntryProps({ upload_page: page })).toEqual({
        upload_page: page,
      });
    }
  );

  it.each(['drag', 'choose', 'handoff'])('keeps file_input %s', (input) => {
    expect(uploadEntryProps({ file_input: input })).toEqual({
      file_input: input,
    });
  });

  it('keeps both when both are sent', () => {
    expect(
      uploadEntryProps({ upload_page: 'home', file_input: 'drag' })
    ).toEqual({ upload_page: 'home', file_input: 'drag' });
  });

  it.each([
    [
      'a path',
      { upload_page: '/upload', file_input: 'drag' },
      { file_input: 'drag' },
    ],
    [
      'a filename',
      { upload_page: 'home', file_input: 'notes.pdf' },
      { upload_page: 'home' },
    ],
    ['an object', { upload_page: { a: 1 }, file_input: ['drag'] }, {}],
    [
      'a prototype key',
      { upload_page: 'toString', file_input: 'constructor' },
      {},
    ],
  ])('drops a value off the list (%s)', (_label, body, expected) => {
    expect(uploadEntryProps(body)).toEqual(expected);
  });

  it.each([undefined, null, 'text', []])(
    'returns nothing for a body of %j',
    (body) => {
      expect(uploadEntryProps(body)).toEqual({});
    }
  );
});
