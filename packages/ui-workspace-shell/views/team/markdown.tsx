import { displayProjectRequirements } from "./project-requirements";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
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
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

function appPath(href?: string) {
  if (!href) return "";
  if (href.startsWith("#/")) return href.slice(1);
  if (href.startsWith("/team/")) return href;
  return "";
}

function isTaskCardLabel(children: ReactNode) {
  const text = Array.isArray(children)
    ? children.map((part) =>
        typeof part === "string" || typeof part === "number" ? String(part) : "",
      ).join("")
    : typeof children === "string" || typeof children === "number"
      ? String(children)
      : "";
  return /任务/.test(text);
}

/** Older room messages used 【任务：…】(url) without [] — rewrite so Markdown links parse. */
function normalizeTaskCards(content: string) {
  return content.replace(
    /【任务[:：]([^】]*)】\((#\/team\/[^)\s]+)\)/g,
    "[【任务：$1】]($2)",
  );
}

/** Highlight @全体成员 / @所有人 / @all as mention chips. */
function highlightEveryone(content: string) {
  return content.replace(
    /(^|[\s\u3000])(@(?:全体成员|所有人|all))(?=$|[\s\u3000，。！？、,;:：；!?])/gu,
    "$1[$2](mention:everyone)",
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
          a: ({ href, children }) => {
            if (href?.startsWith("mention:")) {
              return <span className="team-mention">{children}</span>;
            }
            const path = appPath(href);
            if (path) {
              return (
                <Link
                  to={path}
                  className={
                    isTaskCardLabel(children)
                      ? "team-task-mention"
                      : "team-app-link"
                  }
                >
                  {children}
                </Link>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          pre: ({ children }) => {
            const child = Array.isArray(children) ? children[0] : children;
            if (
              child &&
              typeof child === "object" &&
              "props" in child &&
              (child as { props?: { children?: ReactNode } }).props
            ) {
              return (
                <CodeBlock className={(child as { props: { className?: string } }).props.className}>
                  {(child as { props: { children?: ReactNode } }).props.children}
                </CodeBlock>
              );
            }
            return <CodeBlock>{children}</CodeBlock>;
          },
        }}
        urlTransform={(url) =>
          /^(https?:|mention:|mailto:|#\/|\/team\/)/.test(url) ? url : ""
        }
      >
        {displayProjectRequirements(highlightEveryone(normalizeTaskCards(content)))}
      </ReactMarkdown>
    </div>
  );
}
