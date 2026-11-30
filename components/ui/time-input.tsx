"use client";
// Time picker used everywhere instead of <input type="time">. Type a time the
// way you'd say it ("10p", "2230", "7.30am", "noon") or pick from the list.
// The list shows 24-hour times with the 12-hour equivalent beside them; for a
// finish field (`after`), it starts after the start time and shows the length
// ("02:00 · 4 h"). The value stays "HH:mm", like the native input.
import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { fmtSpan, nearestIndex, parseTime, spanMins, timeOptions, to12h } from "@/lib/time-input";

export interface TimeInputProps {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  /** Start of the range this is the end of: the list starts after it and shows lengths. */
  after?: string | null;
  /** Minutes between choices (default 15). */
  step?: number;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  "aria-label"?: string;
  name?: string;
  onBlur?: () => void;
}

export const TimeInput = React.forwardRef<HTMLInputElement, TimeInputProps>(function TimeInput(
  { value, onChange, id, after, step = 15, disabled, required, placeholder = "e.g. 10pm or 22:00", className, inputClassName, name, onBlur, ...rest },
  ref,
) {
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState(value);
  const [hi, setHi] = React.useState(-1);
  const [bad, setBad] = React.useState(false);
  const listRef = React.useRef<HTMLUListElement>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const listId = React.useId();
  const validAfter = after && /^\d{2}:\d{2}$/.test(after) ? after : null;
  const options = React.useMemo(() => timeOptions(step, validAfter), [step, validAfter]);

  React.useEffect(() => { if (!open) setText(value); }, [value, open]);

  const scrollTo = (i: number) => {
    const el = listRef.current?.children[i] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  };
  const show = () => {
    if (disabled) return;
    setOpen(true);
    const start = value ? nearestIndex(options, value) : validAfter ? Math.min(options.length - 1, Math.round(480 / step) - 1) : nearestIndex(options, "08:00");
    setHi(start);
    requestAnimationFrame(() => { const el = listRef.current?.children[start] as HTMLElement | undefined; el?.scrollIntoView({ block: "center" }); });
  };
  const commit = (v: string) => {
    setBad(false);
    setText(v);
    setOpen(false);
    if (v !== value) onChange(v);
  };
  const commitText = () => {
    const t = text.trim();
    if (!t) { if (!required) commit(""); else { setText(value); setOpen(false); } return; }
    const p = parseTime(t);
    if (p) commit(p);
    else { setBad(true); setText(value); setOpen(false); }
  };
  const move = (d: number) => {
    if (!open) { show(); return; }
    const i = Math.max(0, Math.min(options.length - 1, (hi < 0 ? 0 : hi) + d));
    setHi(i);
    setText(options[i]);
    scrollTo(i);
  };
  const label = (o: string) => (validAfter ? `${o} · ${fmtSpan(spanMins(validAfter, o))}` : o);

  return (
    <Popover.Root open={open} onOpenChange={(o) => { if (!o) { commitText(); } }}>
      <Popover.Anchor asChild>
        <div className={cn("relative", className)}>
          <input
            ref={(el) => { inputRef.current = el; if (typeof ref === "function") ref(el); else if (ref) ref.current = el; }}
            id={id}
            name={name}
            type="text"
            inputMode="text"
            autoComplete="off"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-invalid={bad || undefined}
            aria-label={rest["aria-label"]}
            disabled={disabled}
            required={required}
            placeholder={placeholder}
            value={text}
            onFocus={(e) => { e.currentTarget.select(); show(); }}
            onClick={() => { if (!open) show(); }}
            onChange={(e) => {
              setText(e.target.value);
              setBad(false);
              if (!open) setOpen(true);
              const p = parseTime(e.target.value);
              if (p) { const i = nearestIndex(options, p); setHi(i); scrollTo(i); }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
              else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
              else if (e.key === "Enter") {
                if (open) { e.preventDefault(); const p = parseTime(text); if (p) commit(p); else if (hi >= 0) commit(options[hi]); else commitText(); }
              } else if (e.key === "Escape") { if (open) { e.preventDefault(); e.stopPropagation(); setText(value); setOpen(false); } }
              else if (e.key === "Tab") { if (open) commitText(); }
            }}
            onBlur={() => { if (open) commitText(); onBlur?.(); }}
            className={cn(
              "num flex h-10 w-full rounded-md border border-input bg-card pl-3 pr-8 text-sm transition-colors md:h-9 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-50",
              bad && "border-destructive",
              inputClassName,
            )}
          />
          <Clock className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          {value && !open && <span className="sr-only">{to12h(value)}</span>}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          // Escape cancels the edit (and doesn't close a surrounding dialog).
          onEscapeKeyDown={(e) => { e.preventDefault(); setText(value); setBad(false); setOpen(false); }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => { if (inputRef.current?.contains(e.target as Node)) e.preventDefault(); }}
          className="z-[60] w-[var(--radix-popover-trigger-width)] min-w-[11rem] rounded-md border bg-popover p-1 shadow-[0_8px_24px_-8px_rgb(16_24_40/0.18)]"
        >
          <ul ref={listRef} id={listId} role="listbox" className="max-h-60 overflow-y-auto overscroll-contain">
            {options.map((o, i) => (
              <li
                key={o + i}
                role="option"
                aria-selected={o === value}
                // Keep focus in the input so typing still works.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => commit(o)}
                onMouseEnter={() => setHi(i)}
                className={cn(
                  "flex h-9 cursor-pointer items-center justify-between gap-3 rounded px-2 text-[13px] sm:h-8",
                  i === hi && "bg-muted",
                  o === value && "font-medium text-primary",
                )}
              >
                <span className="num">{label(o)}</span>
                <span className="text-[12px] text-muted-foreground">{to12h(o)}</span>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
});

/**
 * Date plus time, for places that used <input type="datetime-local">. The
 * value is the same "yyyy-MM-ddTHH:mm" string, so callers don't change.
 */
export function DateTimeInput({ value, onChange, id, disabled, required, min, className, "aria-label": ariaLabel }: {
  value: string; onChange: (v: string) => void; id?: string; disabled?: boolean; required?: boolean; min?: string; className?: string; "aria-label"?: string;
}) {
  const date = value.slice(0, 10);
  const time = value.length >= 16 ? value.slice(11, 16) : "";
  const set = (d: string, t: string) => onChange(d && t ? `${d}T${t}` : d ? `${d}T${t || "00:00"}` : "");
  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)_minmax(0,8rem)] gap-2", className)}>
      <input
        id={id}
        type="date"
        aria-label={ariaLabel ? `${ariaLabel} date` : undefined}
        disabled={disabled}
        required={required}
        min={min?.slice(0, 10)}
        value={date}
        onChange={(e) => set(e.target.value, time)}
        className="num flex h-10 w-full rounded-md border border-input bg-card px-3 text-sm md:h-9 focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50"
      />
      <TimeInput aria-label={ariaLabel ? `${ariaLabel} time` : "Time"} value={time} onChange={(t) => set(date, t)} disabled={disabled || !date} required={required} placeholder="Time" />
    </div>
  );
}

const addDay = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/**
 * A shift-style range: one date, a start and a finish. A finish at or before
 * the start is the next day (overnight shifts), and the length is shown.
 * Values are "yyyy-MM-ddTHH:mm" strings like datetime-local inputs.
 */
export function DateTimeRange({ start, end, onChange, idPrefix = "dtr", labels = { date: "Date", start: "Start", end: "Finish" }, disabled, step }: {
  start: string; end: string; onChange: (start: string, end: string) => void; idPrefix?: string;
  labels?: { date: string; start: string; end: string }; disabled?: boolean; step?: number;
}) {
  const date = start.slice(0, 10);
  const st = start.length >= 16 ? start.slice(11, 16) : "";
  const et = end.length >= 16 ? end.slice(11, 16) : "";
  const emit = (d: string, s: string, e: string) => {
    if (!d) return onChange("", "");
    const endDate = s && e && e <= s ? addDay(d, 1) : d;
    onChange(s ? `${d}T${s}` : `${d}T00:00`, e ? `${endDate}T${e}` : "");
  };
  const mins = st && et ? spanMins(st, et) : null;
  const overnight = st && et && et <= st;
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-date`} className="text-sm font-medium">{labels.date}</label>
          <input id={`${idPrefix}-date`} type="date" required disabled={disabled} value={date} onChange={(e) => emit(e.target.value, st, et)}
            className="num flex h-10 w-full rounded-md border border-input bg-card px-3 text-sm md:h-9 focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50" />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-start`} className="text-sm font-medium">{labels.start}</label>
          <TimeInput id={`${idPrefix}-start`} required step={step} disabled={disabled || !date} value={st} onChange={(v) => emit(date, v, et)} />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-end`} className="text-sm font-medium">{labels.end}</label>
          <TimeInput id={`${idPrefix}-end`} required step={step} disabled={disabled || !date} value={et} after={st || null} onChange={(v) => emit(date, st, v)} />
        </div>
      </div>
      {mins !== null && (
        <p className="text-[12px] text-muted-foreground" aria-live="polite">
          <span className="num">{fmtSpan(mins)}</span>{overnight ? ` · finishes ${dayLabel(addDay(date, 1))} (next day)` : ""}
        </p>
      )}
    </div>
  );
}
