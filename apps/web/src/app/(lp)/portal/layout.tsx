import type { ReactNode } from "react";
import { StepUpProvider } from "@/components/auth/StepUpProvider";
import { LpShell } from "@/components/shell/LpShell";
import { SessionProvider } from "@/lib/session";

export default function LpLayout({ children }: { children: ReactNode }) {
  return (
    <SessionProvider audience="lp">
      <StepUpProvider>
        <LpShell>{children}</LpShell>
      </StepUpProvider>
    </SessionProvider>
  );
}
