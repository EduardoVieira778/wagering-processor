import { defineConfig } from "@mikro-orm/postgresql";
import { Migrator } from "@mikro-orm/migrations";

export default defineConfig({
  clientUrl: process.env.DATABASE_URL,
  entities: [], // o mapeamento das entidades entra na próxima etapa
  discovery: { warnWhenNoEntities: false },
  extensions: [Migrator],
  migrations: {
    path: "./src/migrations",
    pathTs: "./src/migrations",
    transactional: true, // cada migration roda dentro de uma transação
    allOrNothing: true,
    snapshot: false, // escrevemos o SQL à mão
  },
});