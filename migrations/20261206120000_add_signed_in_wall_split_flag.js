// Seeds the switch for the signed-in wall split (src/lib/upload/signedInWallArm.ts).
// It starts off, so nothing changes until it is flipped.
exports.up = async (knex) => {
  await knex('feature_flags')
    .insert({
      key: 'signed_in_wall_split',
      value: false,
      description:
        'Signed-in wall split test. On: free accounts on the web are split 50/50 by account id when an upload or Notion conversion would pass the monthly card limit with cards still left. One half keeps the cards that fit and the offer for the rest; the other half gets the limit wall and no deck. The connector, the native app, Word files uploaded on the page, paying accounts, signed-out visitors and decks already held or cut do not change. Off: everyone keeps the cards that fit. Flip from /ops.',
    })
    .onConflict('key')
    .ignore();
};

exports.down = async (knex) => {
  await knex('feature_flags').where({ key: 'signed_in_wall_split' }).del();
};
