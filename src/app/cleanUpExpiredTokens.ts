interface ExpiringTokenStore {
  label: string;
  deleteExpired(): Promise<number>;
}

async function cleanUpStore(store: ExpiringTokenStore): Promise<void> {
  try {
    const count = await store.deleteExpired();
    if (count > 0) {
      console.info(`Cleaned up ${count} expired ${store.label}(s)`);
    }
  } catch (error) {
    console.error(`[startup] expired ${store.label} cleanup failed`, error);
  }
}

export async function cleanUpExpiredTokens(
  stores: ExpiringTokenStore[]
): Promise<void> {
  await Promise.all(stores.map(cleanUpStore));
}
