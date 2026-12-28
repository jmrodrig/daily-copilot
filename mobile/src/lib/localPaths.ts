/**
 * Whether text is a path on the backend's machine: `Y:\…`, `Y:/…`, `\\server\…`, `//host/…`, `file:…` or `smb:…`. The
 * companion never opens these (no `/api/local-files/*` call, ever); they are shown as plain, selectable text.
 */
const SERVER_PATH = /^(?:[a-z]:[\\/]|\\\\|\/\/(?!\/)|file:|smb:)/i;

export function isServerPath(text: string | null | undefined): text is string {
  return !!text && SERVER_PATH.test(text.trim());
}

/** A markdown link href as the parser leaves it: percent-encoded, with a UNC path's leading `\\` read as an escape. */
export function decodeServerPath(href: string): string {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    // a stray %: keep as is
  }
  if (/^\\(?=[^\\/\s]+[\\/])/.test(decoded)) decoded = `\\${decoded}`;
  return decoded;
}

/**
 * Bare server paths in running text (not inside a link or code): drive paths, UNC paths, file: and smb: URLs. Markdown has
 * already turned an escaped double backslash into a single one by the time this sees the text, so a UNC path may start
 * with one backslash as well as two.
 */
export const BARE_SERVER_PATH = /(?:\b[a-z]:[\\/][^\s<>"'`|*?]*|(?<![\w\\])\\{1,2}[\w.$-]+\\[^\s<>"'`]+|\bfile:\/\/\/?[^\s<>"'`]+|\bsmb:\/\/[^\s<>"'`]+)/gi;

/** A matched path without the punctuation that ends the sentence around it. */
export const trimPath = (path: string) => path.replace(/[.,;:!?)\]]+$/, "");
