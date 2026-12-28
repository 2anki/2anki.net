const TABLE = 'mindmap_storage_cleanups';
const MAP_ROW_INDEX = 'mindmap_storage_cleanups_mindmap_id_map_row_unique';

// A row with a null object_key still means "erase every image of this deleted
// map". A row with an object_key names one image that an edit removed from a
// map that still exists, so only that object is erased, and only once no map
// refers to it. One map can now hold several rows, so mindmap_id is unique
// only among the whole-map rows. No new table, so no grants to apply: the
// read-only role already reads every column of this one.
exports.up = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropUnique(['mindmap_id']);
    table.text('object_key').nullable().unique();
  });
  await knex.raw(
    'CREATE UNIQUE INDEX ?? ON ?? (mindmap_id) WHERE object_key IS NULL',
    [MAP_ROW_INDEX, TABLE]
  );
};

// Going down forgets the queued single images: those objects are then left in
// storage until a separate sweep removes them. Whole-map rows are kept.
exports.down = async (knex) => {
  await knex.raw("SET LOCAL lock_timeout = '5s'");
  await knex(TABLE).whereNotNull('object_key').del();
  await knex.raw('DROP INDEX IF EXISTS ??', [MAP_ROW_INDEX]);
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn('object_key');
    table.unique(['mindmap_id']);
  });
};
