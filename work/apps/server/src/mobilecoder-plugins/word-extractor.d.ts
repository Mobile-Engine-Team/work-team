// word-extractor 没有提供类型声明（package.json 无 types 字段）。
// 这里只声明 read_document 用到的 API。
declare module "word-extractor" {
  export class Document {
    getBody(): string;
    getFootnotes(): string;
    getEndnotes(): string;
    getHeaders(options?: { includeFooters?: boolean }): string;
    getFooters(): string;
    getAnnotations(): string;
    getTextboxes(options?: { includeHeadersAndFooters?: boolean; includeBody?: boolean }): string;
  }

  export default class WordExtractor {
    extract(input: string | Buffer): Promise<Document>;
  }
}
