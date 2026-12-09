/**
 * Parser for the `lilto-choices` fenced block an assistant reply may end with (Issue #58).
 * Shared between main (choice extraction for a completed turn, history projection) and
 * renderer (rendering the same contract for live and restored messages).
 */

export type ParsedChoiceBlock = {
  /** The reply body with the block (and the whitespace separating it) removed. */
  displayText: string;
  /** 2-4 validated labels, in presentation order. */
  choices: string[];
};

const FENCE_OPEN_RE = /^```lilto-choices[ \t]*$/;
const FENCE_CLOSE_RE = /^```[ \t]*$/;
const GENERIC_FENCE_OPEN_RE = /^(`{3,}|~{3,})/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MIN_CHOICES = 2;
const MAX_CHOICES = 4;
const MIN_LABEL_LENGTH = 1;
const MAX_LABEL_LENGTH = 40;

/**
 * Parses the one allowed trailing `lilto-choices` block. Returns null whenever the text has no
 * such block, or has anything that makes the whole candidate invalid (wrong position, more than
 * one top-level block, an unclosed fence, invalid JSON, or a label outside the allowed shape) -
 * callers must then show the original text unchanged.
 */
export function parseChoiceBlock(rawText: string): ParsedChoiceBlock | null {
  if (typeof rawText !== "string" || !rawText) {
    return null;
  }

  const lines = rawText.split(/\r\n|\r|\n/);
  const blocks: { startLine: number; endLine: number; bodyLines: string[] }[] = [];
  let unclosedCandidate = false;

  let i = 0;
  let openFence: RegExp | null = null;
  while (i < lines.length) {
    const line = lines[i];
    if (openFence) {
      if (openFence.test(line)) {
        openFence = null;
      }
      i += 1;
      continue;
    }
    if (FENCE_OPEN_RE.test(line)) {
      const bodyLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (FENCE_CLOSE_RE.test(lines[j])) {
          closed = true;
          break;
        }
        bodyLines.push(lines[j]);
        j += 1;
      }
      if (!closed) {
        unclosedCandidate = true;
        break;
      }
      blocks.push({ startLine: i, endLine: j, bodyLines });
      i = j + 1;
      continue;
    }
    const generic = line.match(GENERIC_FENCE_OPEN_RE);
    if (generic) {
      const marker = generic[1][0];
      const length = generic[1].length;
      openFence = new RegExp(`^${marker}{${length},}[ \\t]*$`);
    }
    i += 1;
  }

  if (unclosedCandidate || blocks.length !== 1) {
    return null;
  }
  const block = blocks[0];

  const before = lines.slice(0, block.startLine).join("\n");
  if (!before.trim()) {
    return null;
  }
  const after = lines.slice(block.endLine + 1).join("\n");
  if (after.trim()) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(block.bodyLines.join("\n"));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length < MIN_CHOICES || parsed.length > MAX_CHOICES) {
    return null;
  }

  const choices: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") {
      return null;
    }
    const trimmed = entry.trim();
    const codePointLength = Array.from(trimmed).length;
    if (codePointLength < MIN_LABEL_LENGTH || codePointLength > MAX_LABEL_LENGTH) {
      return null;
    }
    if (CONTROL_CHAR_RE.test(trimmed)) {
      return null;
    }
    choices.push(trimmed);
  }
  if (new Set(choices).size !== choices.length) {
    return null;
  }

  return { displayText: before.replace(/\s+$/, ""), choices };
}
