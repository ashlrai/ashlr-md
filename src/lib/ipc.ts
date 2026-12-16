/**
 * Document reads through the app's IPC commands (`read_markdown_file` and
 * `read_image_data_url` in src-tauri/src/document.rs). One wrapper each, so
 * the command name and its payload shape live in one place.
 */
import { invoke } from "@tauri-apps/api/core";

/** What `read_markdown_file` returns for the document it read. */
export interface MarkdownFile {
  path: string;
  file_name: string;
  content: string;
  size: number;
  /** What the read saw; handed back to `write_markdown_file` as `expected`. */
  version?: string;
  /** `path` with links resolved: which file this is (see `fileKey`). */
  canonical_path?: string;
  /** The file's filesystem ignores case. */
  case_insensitive?: boolean;
  /** The file's filesystem ignores Unicode normalization (macOS). */
  normalization_insensitive?: boolean;
}

/** Read a document's text and identity through `read_markdown_file`. */
export function readMarkdownFile(path: string): Promise<MarkdownFile> {
  return invoke<MarkdownFile>("read_markdown_file", { path });
}

/** Read a local image as a `data:` URL through `read_image_data_url`. */
export function readImageDataUrl(path: string): Promise<string> {
  return invoke<string>("read_image_data_url", { path });
}
