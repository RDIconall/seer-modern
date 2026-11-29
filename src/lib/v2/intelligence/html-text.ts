/**
 * Turn an email's HTML into the text a person would actually read.
 *
 * The naive `replace(/<[^>]+>/g, "")` removes tags but keeps the CONTENT of
 * <style> and <script>, so the model ends up reading CSS rules as if they were
 * the message. It also leaves entities raw ("&gt;", "&nbsp;"). The standard we
 * hold this to: what you would see if you pasted the email into a chat.
 *
 * The HTML is parsed the way a browser parses it, not pattern-matched. An
 * unclosed <style>, <script> or comment runs to the end of the document in a
 * browser, so the reading pane never paints it; any text derived here must
 * agree, or a sender can hide instructions that only the model reads.
 */
import { parse, type DefaultTreeAdapterTypes } from "parse5";

type TreeNode = DefaultTreeAdapterTypes.Node;
type TreeElement = DefaultTreeAdapterTypes.Element;

const BLOCK_LEVEL = new Set([
  "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "blockquote", "table", "section", "article",
]);

/** Elements whose contents a mail reader never paints as message text. */
const UNPAINTED = new Set([
  "head", "title", "script", "style", "noscript", "template", "iframe",
  "noembed", "noframes", "xmp", "plaintext", "audio", "video", "desc",
]);

const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none\b/i;

function isElement(node: TreeNode): node is TreeElement {
  return "tagName" in node;
}

function isUnpainted(element: TreeElement): boolean {
  if (UNPAINTED.has(element.tagName.toLowerCase())) return true;
  return element.attrs.some(
    (attr) =>
      attr.name === "hidden" || (attr.name === "style" && DISPLAY_NONE.test(attr.value)),
  );
}

export function htmlToText(html: string): string {
  const out: string[] = [];
  // Iterative so a deeply nested body cannot exhaust the call stack.
  const stack: (TreeNode | string)[] = [parse(html)];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (typeof item === "string") {
      out.push(item);
      continue;
    }
    if (item.nodeName === "#text") {
      out.push((item as DefaultTreeAdapterTypes.TextNode).value);
      continue;
    }
    // Comments and doctypes carry no message text.
    if (!("childNodes" in item)) continue;
    let edge = "";
    if (isElement(item)) {
      const tag = item.tagName.toLowerCase();
      if (isUnpainted(item)) {
        out.push(" ");
        continue;
      }
      if (tag === "br") {
        out.push("\n");
        continue;
      }
      // Preserve document structure as line breaks so sentences don't fuse.
      edge = BLOCK_LEVEL.has(tag) ? "\n" : " ";
    }
    if (edge) stack.push(edge);
    for (let i = item.childNodes.length - 1; i >= 0; i--) stack.push(item.childNodes[i]);
    if (edge) out.push(edge);
  }
  return out
    .join("")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

/**
 * Persistable plain text for a message. Prefers the provider's text part;
 * otherwise derives it from HTML so later reads do not have to detoast
 * `body_html`. Empty HTML (style-only mail) falls through to the original
 * text part, which may still be null.
 */
export function storedBodyText(message: {
  bodyText: string | null;
  bodyHtml: string | null;
}): string | null {
  const text = message.bodyText?.trim();
  if (text) return message.bodyText;
  if (message.bodyHtml) {
    const converted = htmlToText(message.bodyHtml);
    if (converted) return converted;
  }
  return message.bodyText;
}

/** The readable body of a message, preferring real text over derived text. */
export function readableBody(message: {
  bodyText: string | null;
  bodyHtml: string | null;
  snippet: string;
}): string {
  const text = storedBodyText(message)?.trim();
  if (text) return text;
  return message.snippet ?? "";
}
