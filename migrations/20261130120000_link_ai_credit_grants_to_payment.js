// A pack grant is linked to the payment intent Stripe charged for it, so a
// refund or a lost dispute on that charge can find the pack. refunded_cents
// is the cumulative refunded amount already applied to the pack and
// reversed_at marks a pack whose purchase was refunded in full or lost to a
// dispute, so a redelivered event changes nothing the second time. All three
// are nullable or carry a constant default, so adding them rewrites no rows.
exports.up = async (knex) => {
  await knex.schema.alterTable('ai_credit_grants', (t) => {
    t.text('payment_intent_id').nullable();
    t.integer('refunded_cents').notNullable().defaultTo(0);
    t.timestamp('reversed_at', { useTz: true }).nullable();
    t.index(['payment_intent_id'], 'ai_credit_grants_payment_intent_id_idx');
  });
};

// Rolling back deletes the record of applied refunds (refunded_cents,
// reversed_at, payment_intent_id). Before migrating up again, check which
// refunds were already applied (the credits_refunded events), or a
// redelivered refund or dispute event removes credits a second time.
exports.down = async (knex) => {
  await knex.schema.alterTable('ai_credit_grants', (t) => {
    t.dropIndex(
      ['payment_intent_id'],
      'ai_credit_grants_payment_intent_id_idx'
    );
    t.dropColumn('reversed_at');
    t.dropColumn('refunded_cents');
    t.dropColumn('payment_intent_id');
  });
};
