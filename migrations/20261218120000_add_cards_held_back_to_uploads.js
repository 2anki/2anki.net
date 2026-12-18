exports.up = async (knex) => {
  await knex.schema.alterTable('uploads', (table) => {
    table.integer('cards_held_back');
  });
};

// Lossy: dropping the column loses every held-back count recorded since the
// deploy. After a revert, cut uploads on My decks read as uncut again, so the
// where-did-you-hear question and the deck rating prompt return for them.
exports.down = async (knex) =>
  knex.schema.alterTable('uploads', (table) => {
    table.dropColumn('cards_held_back');
  });
