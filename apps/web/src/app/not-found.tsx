// SPDX-License-Identifier: AGPL-3.0-only
import { ButtonLink } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center"
    >
      <p className="num text-sm font-semibold text-fg-muted">404</p>
      <h1 className="mt-2 text-2xl font-semibold">Page not found</h1>
      <p className="mt-2 text-fg-muted">The page you are looking for does not exist or has moved.</p>
      <ButtonLink href="/" className="mt-6">
        Go to start
      </ButtonLink>
    </main>
  );
}
