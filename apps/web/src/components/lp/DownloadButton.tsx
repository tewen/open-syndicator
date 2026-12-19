// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { documentsApi, errorMessage, isApiError, lpApi } from "@/lib/api";
import { openSignedUrl } from "@/lib/download";

/** Requests a short-lived signed URL for a document and starts the download. */
export function DownloadButton({
  id,
  title,
  audience,
}: {
  id: string;
  title: string;
  audience: "lp" | "gp";
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      loading={busy}
      loadingLabel={`Preparing ${title}`}
      aria-label={`Download ${title}`}
      onClick={async () => {
        setBusy(true);
        try {
          const { url } =
            audience === "lp" ? await lpApi.downloadDocument(id) : await documentsApi.download(id);
          openSignedUrl(url);
        } catch (err) {
          if (!(isApiError(err) && err.redirecting))
            toast.show({ title: "Download failed", description: errorMessage(err), tone: "danger" });
        } finally {
          setBusy(false);
        }
      }}
    >
      Download
    </Button>
  );
}
