import { Migration } from "@mikro-orm/migrations";

export class Migration20261128000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`ALTER TABLE wager_transactions ADD COLUMN resulting_balance numeric(19,2);`);
  }
  override async down(): Promise<void> {
    this.addSql(`ALTER TABLE wager_transactions DROP COLUMN resulting_balance;`);
  }
}