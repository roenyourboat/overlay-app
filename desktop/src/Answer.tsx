import { type ReactNode, useLayoutEffect, useRef } from "react";
import temml from "temml";
import "temml/dist/Temml-Local.css";

export type Block = { kind: "text" | "math" | "code"; body: string };

// Code between ``` marks, or a line of working between $$ or \[ \] marks.
const WORKING = /(```[^]*?(?:```|$)|\$\$[^]+?\$\$|\\\[[^]+?\\\])/;

// What may still turn into maths or another mark, at the end of an answer that is still coming:
// working on its own lines up to a blank one, maths on the last line, a last line of nothing but
// marks, or half a mark or symbol. `Code` comes first, because the marks inside it are only text.
const UNFINISHED =
  /(`[^`\n]+(?:`|$))|(?:^|\n)[ \t]*(?:\\\[|\$\$)(?![^]*\n[ \t]*\n)[^]*$|(?:\\\[|\$\$|\\\((?![^\n]*\\\)))[^\n]*$|(?:^|\n)[-*_#>` \t]+$|\\(?:[a-zA-Z]+(?:\{[^{}\n]*\}?)*)?$|[$^]$/g;

// An escaped symbol, `code`, \(maths\), $maths$ (but not $5 or $6), **bold** or *italics*.
const MARKS =
  /\\[$%#&*_]|`[^`]+`|\\\([^]+?\\\)|\$(?:[^\s$\\]|\\.)(?:(?:[^$\\]|\\.)*(?:[^\s$\\]|\\.))?\$(?!\d)|\*\*.+?\*\*|\*[^\s*](?:[^*]*[^\s*])?\*/g;

// Maths that came without its marks, like 16\pi or 3x^2, up to the next space or comma.
const UNMARKED =
  /(?:[^\s\\{}$`*,;:.^]|\.(?=\d))*(?:\\[a-zA-Z]{2,}|[\w)\]]\^(?=-?[\w{\\]))(?:[^\s\\{}$`*,;:.]|\.(?=\d)|\\[a-zA-Z]+|\{(?:[^{}]|\{[^{}]*\})*\})*/;
const MARKED_OR_NOT = new RegExp(`${MARKS.source}|(${UNMARKED.source})`, "g");

// Puts the missing marks in. A power like 10^23 also gets the braces that keep it whole.
const markMaths = (text: string) =>
  text.replace(MARKED_OR_NOT, (found, maths?: string) =>
    maths ? `\\(${maths.replace(/\^(-?(?:\d+|[a-zA-Z]))/g, "^{$1}")}\\)` : found,
  );

// While more is `coming`, leaves out an unfinished end, so its marks don't show.
export function toBlocks(answer: string, coming: boolean): Block[] {
  const parts = answer.split(WORKING);
  const last = parts.length - 1;
  if (coming) parts[last] = parts[last].replace(UNFINISHED, (_, code) => code ?? "");
  return parts.flatMap((part, i): Block[] => {
    if (i % 2 === 0) {
      return part
        .split("\n")
        // A heading like "Steps" says nothing here, unless it holds the answer itself.
        .filter((line, n) => (i === 0 && n === 0) || !/^\s*#{1,6}\s/.test(line))
        .map((line) => line.trim().replace(/^(?:#{1,6}|>|[-*•]|\d+[.)])\s+/, ""))
        .filter((line) => line && !/^(?:[.,;:]|[-*_]{3,})$/.test(line))
        .map((body) => ({ kind: "text", body }));
    }
    if (part.startsWith("```")) {
      const body = part.replace(/^```.*\n?/, "").replace(coming ? /\s*`{1,3}$/ : /\s*```$/, "");
      return body ? [{ kind: "code", body }] : [];
    }
    return [{ kind: "math", body: part.slice(2, -2).trim() }];
  });
}

function Maths({ tex, working = false }: { tex: string; working?: boolean }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!place.current) return;
    try {
      temml.render(tex, place.current, { displayMode: working, throwOnError: true });
    } catch {
      place.current.textContent = tex;
    }
  }, [tex, working]);
  return <span ref={place} />;
}

function withMarks(text: string): ReactNode[] {
  const shown: ReactNode[] = [];
  // Gives -5 a real minus sign, which is easier to see than a hyphen.
  const plain = (part: string) => part.replace(/(^|[\s(=])-(?=\d)/g, "$1\u2212");
  let from = 0;
  for (const found of text.matchAll(MARKS)) {
    const mark = found[0];
    const at = found.index;
    const bold = mark.startsWith("**");
    // The stars in 2*a*b multiply.
    if (mark[0] === "*" && !bold && /\w/.test(text[at - 1] ?? "")) continue;
    shown.push(plain(text.slice(from, at)));
    from = at + mark.length;
    if (mark.startsWith("\\(")) shown.push(<Maths key={at} tex={mark.slice(2, -2)} />);
    else if (mark[0] === "$") shown.push(<Maths key={at} tex={mark.slice(1, -1)} />);
    else if (mark[0] === "`") shown.push(<code key={at}>{mark.slice(1, -1)}</code>);
    else if (bold) shown.push(<strong key={at}>{withMarks(mark.slice(2, -2))}</strong>);
    else if (mark[0] === "*") shown.push(<em key={at}>{withMarks(mark.slice(1, -1))}</em>);
    else shown.push(mark[1]);
  }
  shown.push(plain(text.slice(from)));
  return shown;
}

// Shows the answer large, then the steps that explain it. src-tauri/src/answer.rs asks for
// the answer on the first line.
export default function Answer({ blocks }: { blocks: Block[] }) {
  const isLead = (i: number) => i === 0 && blocks[0].kind !== "code" && blocks[0].body.length <= 140;
  const steps = blocks.filter((block, i) => block.kind === "text" && !isLead(i));
  return blocks.map((block, i) => {
    const { kind, body } = block;
    if (kind === "code") return <pre key={i} className="working">{body}</pre>;
    if (isLead(i)) {
      const lead = body.replace(/\*\*/g, "").replace(/^(?:the |final )*answer:\s*/i, "");
      return (
        <p key={i} className={lead.length <= 60 ? "lead short" : "lead"}>
          {kind === "math" ? <Maths tex={lead} working /> : withMarks(markMaths(lead))}
        </p>
      );
    }
    if (kind === "math") return <div key={i} className="working"><Maths tex={body} working /></div>;
    if (steps.length < 2) return <p key={i}>{withMarks(body)}</p>;
    return (
      <p key={i} className="step">
        <span className="number">{steps.indexOf(block) + 1}</span>
        {withMarks(body)}
      </p>
    );
  });
}
