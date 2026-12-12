// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";

export function BackLink({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="mb-2 inline-flex min-h-tap items-center text-sm font-medium">
      <span aria-hidden="true">←&nbsp;</span>
      {children}
    </Link>
  );
}
