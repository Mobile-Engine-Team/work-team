import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {EmojiPicker} from "frimousse";
import {Smile} from "lucide-react";

type Pack = {id: string; label: string; icon: string; emojis: string[]};

/** Curated unicode packs — same glyphs on the wire so agents can read them. */
export const stickerPacks: Pack[] = [
  {
    id: "faces",
    label: "表情",
    icon: "😀",
    emojis: [
      "😀","😃","😄","😁","😆","😅","🤣","😂","🙂","😉","😊","😇","🥰","😍","🤩","😘",
      "😗","😚","😋","😜","🤪","😝","🤑","🤗","🤭","🤫","🤔","🤐","🤨","😐","😑","😶",
      "😏","😒","🙄","😬","🤥","😌","😔","😪","🤤","😴","😷","🤒","🤕","🤢","🤮","🥵",
      "🥶","🥴","😵","🤯","🤠","🥳","😎","🤓","🧐","😕","😟","🙁","☹️","😮","😯","😲",
      "😳","🥺","😦","😧","😨","😰","😥","😢","😭","😱","😖","😣","😞","😓","😩","😫",
      "🥱","😤","😡","😠","🤬","😈","👿","💀","☠️","💩","🤡","👹","👺","👻","👽","🤖",
    ],
  },
  {
    id: "gestures",
    label: "手势",
    icon: "👍",
    emojis: [
      "👋","🤚","🖐️","✋","🖖","👌","🤌","🤏","✌️","🤞","🤟","🤘","🤙","👈","👉","👆",
      "🖕","👇","☝️","👍","👎","✊","👊","🤛","🤜","👏","🙌","👐","🤲","🤝","🙏","✍️",
      "💅","🤳","💪","🦾","🦵","🦶","👂","👃","👀","👁️","👅","👄","💋","🩸",
    ],
  },
  {
    id: "hearts",
    label: "心情",
    icon: "❤️",
    emojis: [
      "❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💔","❣️","💕","💞","💓","💗","💖",
      "💘","💝","💟","💯","💢","💥","💫","💦","💨","🕳️","💬","💭","💤","💢","🔥","✨",
    ],
  },
  {
    id: "work",
    label: "协作",
    icon: "✅",
    emojis: [
      "✅","❌","⚠️","❗","❓","💬","📝","📌","📍","📎","📋","📁","📂","📅","📆","📈",
      "📉","📊","💼","🖥️","💻","⌨️","🖱️","📱","📧","📦","🏷️","🔒","🔓","🔑","🛠️","⚙️",
      "🔧","🔨","💡","🧭","⏱️","⏰","⏳","🎯","🚀","🏆","🥇","🎫","🗂️","🧾",
    ],
  },
  {
    id: "celebrate",
    label: "庆祝",
    icon: "🎉",
    emojis: [
      "🎉","🎊","🎈","🎁","🎀","🎂","🍰","🧁","🥳","🍾","🥂","🍻","🍺","🍷","🍸","🍹",
      "🧃","☕","🍵","🧋","✨","🌟","⭐","🌠","🎇","🎆","🏆","🥇","🥈","🥉","🏅","🎖️",
    ],
  },
  {
    id: "animals",
    label: "动物",
    icon: "🐱",
    emojis: [
      "🐶","🐱","🐭","🐹","🐰","🦊","🐻","🐼","🐨","🐯","🦁","🐮","🐷","🐸","🐵","🙈",
      "🙉","🙊","🐔","🐧","🐦","🐤","🦆","🦅","🦉","🦇","🐺","🦄","🐝","🦋","🐢","🐙",
    ],
  },
  {
    id: "food",
    label: "食物",
    icon: "🍜",
    emojis: [
      "🍎","🍊","🍋","🍌","🍉","🍇","🍓","🍑","🍍","🥝","🍅","🥑","🌽","🥕","🍞","🧀",
      "🍳","🥓","🍔","🍟","🍕","🌭","🥪","🌮","🌯","🥗","🍜","🍝","🍣","🍱","🥟","🍦",
    ],
  },
  {
    id: "travel",
    label: "出行",
    icon: "✈️",
    emojis: [
      "🚗","🚕","🚌","🏎️","🚓","🚑","🚒","🚲","🛵","🏍️","✈️","🛫","🛬","🚀","🛸","🚢",
      "⛵","🚁","🚂","🚄","🚅","🚇","🚉","🏠","🏢","🏰","🗽","🗼","🗻","⛱️","🏖️","🗺️",
    ],
  },
];

const recentKey = "mobilework.recentEmojis";
const recentLimit = 16;

function readRecent() {
  try {
    const raw = JSON.parse(localStorage.getItem(recentKey) || "[]");
    return Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === "string").slice(0, recentLimit)
      : [];
  } catch {
    return [];
  }
}

function pushRecent(emoji: string) {
  const next = [emoji, ...readRecent().filter((item) => item !== emoji)].slice(0, recentLimit);
  try {
    localStorage.setItem(recentKey, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

type Props = {
  disabled?: boolean;
  compact?: boolean;
  onPick: (emoji: string) => void;
};

export function ComposerEmojiButton({disabled, compact, onPick}: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"packs" | "all">("packs");
  const [packId, setPackId] = useState<"recent" | string>("faces");
  const [term, setTerm] = useState("");
  const [recent, setRecent] = useState<string[]>(() => readRecent());
  const [pos, setPos] = useState<{left: number; bottom: number} | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pack = stickerPacks.find((item) => item.id === packId);
  const shown = useMemo(() => {
    const q = term.trim().toLowerCase();
    if (q) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of stickerPacks) {
        const hit = item.label.includes(term) || item.id.includes(q);
        for (const emoji of item.emojis) {
          if (seen.has(emoji)) continue;
          if (hit || emoji.includes(term)) {
            seen.add(emoji);
            out.push(emoji);
          }
        }
      }
      return out;
    }
    if (packId === "recent") return recent;
    return pack?.emojis || [];
  }, [pack, packId, recent, term]);
  useLayoutEffect(() => {
    if (!open || !trigger.current) {
      setPos(null);
      return;
    }
    const place = () => {
      const box = trigger.current!.getBoundingClientRect();
      const width = Math.min(320, window.innerWidth - 16);
      let left = box.left;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      setPos({left, bottom: window.innerHeight - box.top + 8});
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const node = e.target;
      if (!(node instanceof Node)) return;
      if (trigger.current?.contains(node) || panel.current?.contains(node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const pick = (emoji: string) => {
    setRecent(pushRecent(emoji));
    onPick(emoji);
    setOpen(false);
  };
  return (
    <div className={"room-emoji" + (compact ? " is-compact" : "")} ref={root}>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        data-room-emoji-trigger
        aria-label="表情"
        title="表情"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) {
            const list = readRecent();
            setRecent(list);
            setTerm("");
            setPackId(list.length ? "recent" : "faces");
            setTab("packs");
          }
        }}
      >
        <Smile size={16} />
        {!compact && <span>表情</span>}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            className="room-emoji-panel"
            role="dialog"
            aria-label="选择表情"
            style={{left: pos.left, bottom: pos.bottom}}
          >
            <nav className="room-emoji-tabs" aria-label="表情模式">
              <button type="button" aria-pressed={tab === "packs"} onClick={() => setTab("packs")}>
                表情包
              </button>
              <button type="button" aria-pressed={tab === "all"} onClick={() => setTab("all")}>
                全部
              </button>
            </nav>
            {tab === "packs" ? (
              <>
                <div className="room-emoji-search">
                  <input
                    autoFocus
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    placeholder="搜索"
                    aria-label="搜索表情"
                  />
                </div>
                {!term && (
                  <nav className="room-emoji-packs" aria-label="分类">
                    <button
                      type="button"
                      aria-label="最近使用"
                      aria-pressed={packId === "recent"}
                      title="最近"
                      onClick={() => setPackId("recent")}
                    >
                      🕒
                    </button>
                    {stickerPacks.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.label}
                        aria-pressed={packId === item.id}
                        title={item.label}
                        onClick={() => setPackId(item.id)}
                      >
                        {item.icon}
                      </button>
                    ))}
                  </nav>
                )}
                <div
                  className="room-emoji-grid room-emoji-grid-main"
                  role="listbox"
                  aria-label={term ? "搜索结果" : packId === "recent" ? "最近使用" : pack?.label || "表情"}
                >
                  {shown.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      role="option"
                      aria-label={emoji}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                  {!shown.length && <p>{packId === "recent" && !term ? "还没有用过表情" : "没有匹配的表情"}</p>}
                </div>
              </>
            ) : (
              <EmojiPicker.Root
                className="room-emoji-frimousse"
                locale="zh"
                columns={8}
                onEmojiSelect={(item) => pick(item.emoji)}
              >
                <EmojiPicker.Search placeholder="搜索" aria-label="搜索全部表情" />
                <EmojiPicker.Viewport>
                  <EmojiPicker.Loading>加载中…</EmojiPicker.Loading>
                  <EmojiPicker.Empty>没有匹配的表情</EmojiPicker.Empty>
                  <EmojiPicker.List />
                </EmojiPicker.Viewport>
              </EmojiPicker.Root>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** True when the message is only a few emoji (sticker-like bubble). */
export function isEmojiStickerMessage(content: string) {
  const text = content.trim();
  if (!text || text.length > 32) return false;
  if (/[0-9A-Za-z\u4e00-\u9fff]/.test(text)) return false;
  const chars = Array.from(text.replace(/\s+/g, ""));
  return chars.length > 0 && chars.length <= 8;
}
