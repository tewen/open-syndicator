// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from "next/navigation";

/** Entry point: the login screen routes signed-in users to /app or /portal. */
export default function Home() {
  redirect("/login");
}
