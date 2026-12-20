import { migrateCiDatabase, openCiKnex } from '../src/data_layer/ciMigrate';

migrateCiDatabase(process.env, openCiKnex)
  .then((applied) => {
    console.info(`[ci-migrate] applied ${applied} migrations`);
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
