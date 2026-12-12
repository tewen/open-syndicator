// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo } from "react";
import { encodeQr, qrSvgPath } from "@/lib/qr";

/** Renders text as a QR code SVG. Always dark-on-white for reliable scanning in dark mode. */
export function QrCode({ value, label, size = 200 }: { value: string; label: string; size?: number }) {
  const { d, size: dim } = useMemo(() => qrSvgPath(encodeQr(value)), [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${dim} ${dim}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="rounded-lg border border-border"
    >
      <rect width={dim} height={dim} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
