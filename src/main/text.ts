/** Control characters, line breaks, and characters that reverse the text after them. */
const unsafe = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** What can be seen. A text of joiners and other marks without a letter looks like no text. */
const visible = /[^\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\s\u2800]/u;

/** Makes a text from outside safe to show in one line, with no more than `limit` characters. */
export function cleanText(text: string, limit: number): string {
  const clean = text.replace(unsafe, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, limit).join('').trim();
}

export function isVisible(text: string): boolean {
  return visible.test(text);
}
