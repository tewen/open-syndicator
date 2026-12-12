import type { Metadata } from "next";
import { LpHome } from "@/components/lp/LpHome";
import { PageHeader } from "@/components/shell/PageHeader";

export const metadata: Metadata = { title: "Home" };

export default function PortalHomePage() {
  return (
    <>
      <PageHeader title="Home" description="A summary of your investments." />
      <LpHome />
    </>
  );
}
