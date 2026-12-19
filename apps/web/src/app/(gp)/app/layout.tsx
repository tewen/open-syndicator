// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { StepUpProvider } from "@/components/auth/StepUpProvider";
import { GpShell } from "@/components/shell/GpShell";
import { SessionProvider } from "@/lib/session";

export default function GpLayout({ children }: { children: ReactNode }) {
  return (
    <SessionProvider audience="gp">
      <StepUpProvider>
        <GpShell>{children}</GpShell>
      </StepUpProvider>
    </SessionProvider>
  );
}
