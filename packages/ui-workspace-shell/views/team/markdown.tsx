import { displayProjectRequirements } from "./project-requirements";
import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = String(children ?? "").replace(/\n$/, "");
  return (
    <div className="team-code-block">
      <button
        type="button"
        className="team-code-copy"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? "已复制" : "复制代码"}
      </button>
      <pre>
        <code>{children}</code>
      </pre>
    </div>
  );
}

export function TeamMarkdown({
  content,
  images = true,
}: {
  content: string;
  images?: boolean;
}) {
  return (
    <div className="team-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkBreaks]}
        skipHtml
        components={{
          ...(!images
            ? { img: ({ alt }: { alt?: string }) => <span>{alt}</span> }
            : {}),
          a: ({ href, children }) =>
            href?.startsWith("mention:") ? (
              <span className="team-mention">{children}</span>
            ) : (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
          pre: ({ children }) => {
            const child = Array.isArray(children) ? children[0] : children;
            if (
              child &&
              typeof child === "object" &&
              "props" in child &&
              (child as { props?: { children?: ReactNode } }).props
            ) {
              return (
                <CodeBlock>
                  {(child as { props: { children?: ReactNode } }).props.children}
                </CodeBlock>
              );
            }
            return <CodeBlock>{children}</CodeBlock>;
          },
        }}
        urlTransform={(url) =>
          /^(https?:|mention:|mailto:)/.test(url) ? url : ""
        }
      >
        {displayProjectRequirements(content)}
      </ReactMarkdown>
    </div>
  );
}
