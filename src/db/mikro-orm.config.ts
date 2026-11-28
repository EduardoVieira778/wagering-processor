import { defineConfig } from "@mikro-orm/postgresql";
import { Migrator } from "@mikro-orm/migrations";
import { allSchemas } from "../infrastructure/persistence/schemas";

export default defineConfig({
  clientUrl: process.env.DATABASE_URL,
  entities: allSchemas,
  extensions: [Migrator],
  migrations: {
    path: "./src/migrations",
    pathTs: "./src/migrations",
    transactional: true, // cada migration roda dentro de uma transação
    allOrNothing: true,
    snapshot: false, // escrevemos o SQL à mão
  },
});