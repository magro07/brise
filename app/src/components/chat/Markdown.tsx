import { memo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, CodeXml } from "lucide-react";
import { useStore } from "../../lib/store";

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return "";
}

const LANG_NAME: Record<string, string> = { js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript", tsx: "TSX", jsx: "JSX", py: "Python", python: "Python", rs: "Rust", rust: "Rust", sh: "Shell", bash: "Shell", json: "JSON", html: "HTML", css: "CSS", lua: "Lua", luau: "Luau", toml: "TOML", yaml: "YAML", md: "Markdown" };

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const lang = /language-(\w+)/.exec(className ?? "")?.[1];
  return (
    <div className="my-3 overflow-hidden rounded-2xl bg-code">
      <div className="flex h-9 items-center gap-2 px-4 text-[0.88em] text-fg-2">
        <CodeXml className="h-4 w-4" />
        <span className="flex-1">{LANG_NAME[lang ?? ""] ?? lang ?? "Code"}</span>
        <button
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          onClick={() => {
            navigator.clipboard.writeText(textOf(children));
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
          aria-label="Code kopieren"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
      <pre className="!my-0">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [[rehypeHighlight, { detect: false, ignoreMissing: true }] as [typeof rehypeHighlight, { detect: boolean; ignoreMissing: boolean }]];
const EMPTY_PLUGINS: never[] = [];
const MD_COMPONENTS = {
  pre: ({ children }: { children?: ReactNode }) => {
    const child = Array.isArray(children) ? children[0] : children;
    const props = (child as { props?: { className?: string; children?: ReactNode } })?.props ?? {};
    return <CodeBlock className={props.className}>{props.children}</CodeBlock>;
  },
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (!href) return;
        // Lokale und LAN-Seiten öffnen sich direkt im eingebauten Browser.
        if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)([:/]|$)/i.test(href)) {
          useStore.setState({ previewUrl: href, panel: "preview" });
        } else {
          openUrl(href);
        }
      }}
    >
      {children}
    </a>
  ),
};

export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className="prose-chat selectable">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={streaming ? EMPTY_PLUGINS : REHYPE_PLUGINS}
        components={MD_COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
