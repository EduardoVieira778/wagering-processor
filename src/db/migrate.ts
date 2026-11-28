import { MikroORM } from "@mikro-orm/postgresql";
import config from "./mikro-orm.config";

async function main(): Promise<void> {
  const command = process.argv[2];
  const orm = await MikroORM.init(config);
  try {
    if (command === "up") {
      await orm.migrator.up();
    } else if (command === "down") {
      await orm.migrator.down(); // desfaz só a última migration
    } else {
      throw new Error('Use: "up" ou "down"');
    }
  } finally {
    await orm.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});