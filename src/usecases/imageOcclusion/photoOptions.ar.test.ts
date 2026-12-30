import {
  buildPhotoDirectionPrompt,
  buildPhotoReadPrompt,
} from './photoOptions';

describe('photo prompts in Arabic', () => {
  it('asks the read prompt for Arabic', () => {
    expect(buildPhotoReadPrompt('ar')).toContain(
      'Write "seen", every "title", every "description" and the back of every sample card in the language with the BCP-47 code "ar".'
    );
  });

  it('writes the meanings of a vocabulary build in Arabic', () => {
    expect(
      buildPhotoDirectionPrompt(
        { choices: ['vocabulary'], instruction: null },
        'ar'
      )
    ).toContain(
      'Write the meanings on the back of the cards in the language with the BCP-47 code "ar".'
    );
  });
});
