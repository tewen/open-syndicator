// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Local docker-compose defaults; CI overrides these with its own service URLs.
    env: {
      TEST_DATABASE_OWNER_URL:
        process.env.TEST_DATABASE_OWNER_URL ??
        "postgres://os_owner:os_owner_dev_password@localhost:5433/open_syndicator_test",
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ??
        "postgres://os_app:os_app_dev_password@localhost:5433/open_syndicator_test",
    },
    fileParallelism: false,
  },
});
