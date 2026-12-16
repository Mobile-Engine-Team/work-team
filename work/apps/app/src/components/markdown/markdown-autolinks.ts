import { Tokenizer, type TokenizerObject } from "marked";

// 裸网址与中文正文的分界；网址自身含这些标点时，使用显式链接或百分号编码。
const CJK_LINK_BOUNDARY = /[，。！？；：、（）【】［］｛｝《》〈〉「」『』“”‘’…]/;

export const markdownAutolinkTokenizer: TokenizerObject = {
  url(src) {
    const token = Tokenizer.prototype.url.call(this, src);
    const boundary = token?.raw.search(CJK_LINK_BOUNDARY) ?? -1;
    // 仍由 marked 识别网址及英文标点；缩短 raw 后，剩余正文由 lexer 继续解析。
    return token && boundary >= 0
      ? Tokenizer.prototype.url.call(this, token.raw.slice(0, boundary))
      : token;
  },
};
