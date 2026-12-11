import { migrate } from "./migrate";

const url = process.env.DATABASE_OWNER_URL;
if (!url) {
  console.error("DATABASE_OWNER_URL is required");
  process.exit(1);
}
await migrate(url);
