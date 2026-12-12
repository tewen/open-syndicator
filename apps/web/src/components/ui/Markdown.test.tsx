// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./Markdown";

const html = (src: string) => renderToStaticMarkup(<Markdown source={src} />);

describe("Markdown", () => {
  it("renders basic structure", () => {
    const out = html("# Q3 update\n\nRevenue was **up** and _occupancy_ held.\n\n- one\n- two\n\n1. a\n2. b");
    expect(out).toContain("<h2");
    expect(out).toContain("<strong>up</strong>");
    expect(out).toContain("<em>occupancy</em>");
    expect(out).toContain("<ul");
    expect(out).toContain("<ol");
  });

  it("never renders raw HTML", () => {
    const out = html('<script>alert(1)</script><img src=x onerror="alert(1)">');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script&gt;");
  });

  it("only allows safe link targets", () => {
    expect(html("[ok](https://example.com)")).toContain('href="https://example.com"');
    expect(html("[bad](javascript:alert(1))")).not.toContain("href=");
    expect(html("[bad](data:text/html;base64,xx)")).not.toContain("href=");
    expect(html("[proto](//evil.example)")).not.toContain("href=");
  });
});
