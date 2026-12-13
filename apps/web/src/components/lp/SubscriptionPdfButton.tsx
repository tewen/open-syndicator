// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import {
  errorMessage,
  isApiError,
  lpSubscriptionsApi,
  saveFile,
  subscriptionsApi,
  type Subscription,
} from "@/lib/api";
import { openSignedUrl } from "@/lib/download";

/**
 * Download the subscription agreement PDF: the signed (or countersigned) copy, or for an investor
 * who hasn't signed yet, an unsigned preview.
 */
export function SubscriptionPdfButton({
  subscription: s,
  audience,
  mode,
}: {
  subscription: Subscription;
  audience: "lp" | "gp";
  mode: "signed" | "preview";
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const what = `${s.offeringName} subscription${s.entityLegalName ? ` for ${s.entityLegalName}` : ""}`;
  const label = mode === "preview" ? "Preview PDF" : "Download PDF";
  return (
    <Button
      variant="secondary"
      loading={busy}
      loadingLabel={`Preparing ${what}`}
      aria-label={`${label}: ${what}`}
      onClick={async () => {
        setBusy(true);
        try {
          if (mode === "preview") {
            saveFile(await lpSubscriptionsApi.previewPdf(s.id));
          } else {
            const { url } =
              audience === "lp"
                ? await lpSubscriptionsApi.downloadPdf(s.id)
                : await subscriptionsApi.downloadPdf(s.id);
            openSignedUrl(url);
          }
        } catch (err) {
          if (!(isApiError(err) && err.redirecting))
            toast.show({ title: "Download failed", description: errorMessage(err), tone: "danger" });
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </Button>
  );
}
