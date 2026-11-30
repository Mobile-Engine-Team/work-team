import { TeamMarkdown } from "../team/markdown";

/** Shared chat Markdown; remote image loading stays disabled for model output. */
export function AnswerMarkdown({ content }: { content: string }) {
  return <div className="a2-prose"><TeamMarkdown content={content} images={false}/></div>;
}
