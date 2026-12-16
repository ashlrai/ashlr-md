/// <reference types="vite/client" />

declare module "html-to-docx" {
  export interface HtmlToDocxOptions {
    title?: string;
    creator?: string;
    lang?: string;
    margins?: { top?: number; right?: number; bottom?: number; left?: number };
    font?: string;
    fontSize?: number;
  }

  export default function htmlToDocx(
    html: string,
    headerHtml?: string | null,
    options?: HtmlToDocxOptions,
  ): Promise<Blob | ArrayBuffer | Uint8Array>;
}
