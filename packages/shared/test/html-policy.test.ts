import { describe, expect, it } from "vitest";
import { buildMessageDocument, sanitizeHtml } from "../src/html-policy";

describe("sanitizeHtml", () => {
  it("removes script elements with their contents", () => {
    const result = sanitizeHtml('<p>hello</p><script>alert("xss")</script><p>world</p>');
    expect(result.html).toBe("<p>hello</p><p>world</p>");
    expect(result.html).not.toContain("alert");
  });

  it("removes nested dangerous elements", () => {
    const result = sanitizeHtml("<div><iframe src=\"https://evil.example\"></iframe>safe</div>");
    expect(result.html).toBe("<div>safe</div>");
  });

  it("strips event handler attributes", () => {
    const result = sanitizeHtml('<img src="cid:logo" onerror="alert(1)" alt="logo">');
    expect(result.html).not.toContain("onerror");
    expect(result.html).toContain('src="cid:logo"');
  });

  it("drops javascript: links", () => {
    const result = sanitizeHtml('<a href="javascript:alert(1)">click</a>');
    expect(result.html).toBe("<a>click</a>");
  });

  it("drops protocol-confusion links", () => {
    const result = sanitizeHtml('<a href="https://example.com@evil.example/">click</a>');
    expect(result.html).toBe("<a>click</a>");
  });

  it("keeps safe links and hardens them", () => {
    const result = sanitizeHtml('<a href="https://example.com/page">site</a>');
    expect(result.html).toContain('href="https://example.com/page"');
    expect(result.html).toContain('target="_blank"');
    expect(result.html).toContain('rel="nofollow noopener noreferrer"');
  });

  it("blocks remote images by default and records them", () => {
    const result = sanitizeHtml('<img src="https://tracker.example/pixel.gif" alt="pixel">');
    expect(result.blockedImages).toEqual(["https://tracker.example/pixel.gif"]);
    expect(result.html).toContain('data-blocked-image="true"');
    expect(result.html).toContain('data-blocked-src="https://tracker.example/pixel.gif"');
    expect(result.html).not.toContain(' src="https://tracker.example/pixel.gif"');
  });

  it("keeps remote images when explicitly allowed", () => {
    const result = sanitizeHtml('<img src="https://cdn.example/logo.png">', { allowRemoteImages: true });
    expect(result.blockedImages).toEqual([]);
    expect(result.html).toContain('src="https://cdn.example/logo.png"');
  });

  it("allows inline data images", () => {
    const result = sanitizeHtml('<img src="data:image/png;base64,iVBORw0KGgo=">');
    expect(result.html).toContain("data:image/png;base64");
    expect(result.blockedImages).toEqual([]);
  });

  it("reduces inline CSS to a safe allowlist", () => {
    const result = sanitizeHtml(
      '<p style="background-image: url(https://evil.example/x.png); color: red; position: fixed">text</p>',
    );
    expect(result.html).toContain('style="color: red"');
    expect(result.html).not.toContain("url(");
    expect(result.html).not.toContain("position");
  });

  it("removes dangerous CSS expressions", () => {
    const result = sanitizeHtml('<p style="width: expression(alert(1))">text</p>');
    expect(result.html).not.toContain("expression");
  });

  it("drops unknown tags but keeps their text", () => {
    const result = sanitizeHtml("<marquee>hello</marquee>");
    expect(result.html).toBe("hello");
  });

  it("escapes text that looks like markup", () => {
    const result = sanitizeHtml("5 < 6 & 7 > 3");
    expect(result.html).toBe("5 &lt; 6 &amp; 7 &gt; 3");
  });

  it("balances unclosed tags", () => {
    const result = sanitizeHtml("<b><i>bold italic");
    expect(result.html).toBe("<b><i>bold italic</i></b>");
  });

  it("truncates oversized input", () => {
    const result = sanitizeHtml("<p>abcdefghij</p>", { maxLength: 12 });
    expect(result.truncated).toBe(true);
    expect(result.html.length).toBeLessThanOrEqual(64);
  });

  it("ignores comments and declarations", () => {
    const result = sanitizeHtml("<!-- hidden --><!DOCTYPE html><?xml version=\"1.0\"?><p>ok</p>");
    expect(result.html).toBe("<p>ok</p>");
  });

  it("does not throw on malformed markup", () => {
    expect(() => sanitizeHtml("<p <a href=>test")).not.toThrow();
    expect(() => sanitizeHtml("<<<>>>")).not.toThrow();
  });
});

describe("buildMessageDocument", () => {
  it("wraps content in a sandbox-friendly document with a strict CSP", () => {
    const doc = buildMessageDocument({ html: "<p>hello</p>" });
    expect(doc).toContain("<!doctype html>");
    expect(doc).toContain("default-src 'none';");
    expect(doc).toContain("img-src data: cid:;");
    expect(doc).toContain("form-action 'none'");
    expect(doc).toContain("frame-ancestors 'none'");
    expect(doc).toContain("<p>hello</p>");
  });

  it("permits remote images only when opted in", () => {
    const doc = buildMessageDocument({ html: '<img src="https://cdn.example/a.png">', allowRemoteImages: true });
    expect(doc).toContain("img-src data: cid: blob: https: http:;");
    expect(doc).toContain('src="https://cdn.example/a.png"');
  });

  it("uses a dark palette when requested", () => {
    expect(buildMessageDocument({ html: "", dark: true })).toContain('content="dark"');
  });
});
