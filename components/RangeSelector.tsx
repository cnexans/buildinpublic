"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { RANGE_KEYS, type RangeKey } from "@/lib/ranges";
import { cn } from "@/lib/utils";

type RangeSelectorProps = {
  value: RangeKey;
  onChange: (value: RangeKey) => void;
};

// Segmented control: the options share equal widths, so the highlight can
// slide between them with a transform instead of measuring the buttons.
export function RangeSelector({ value, onChange }: RangeSelectorProps) {
  const t = useTranslations("range");
  const index = RANGE_KEYS.indexOf(value);
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);

  // Arrow keys move the selection, as in a native radio group.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (index + step + RANGE_KEYS.length) % RANGE_KEYS.length;
    onChange(RANGE_KEYS[next]);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={t("label")}
      onKeyDown={onKeyDown}
      className="relative grid rounded-lg border border-input bg-muted/60 p-1 text-sm"
      style={{ gridTemplateColumns: `repeat(${RANGE_KEYS.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden
        className="absolute inset-y-1 left-1 rounded-md bg-background shadow-sm ring-1 ring-border transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{
          width: `calc((100% - 0.5rem) / ${RANGE_KEYS.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {RANGE_KEYS.map((key, i) => {
        const active = key === value;
        return (
          <button
            key={key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(key)}
            className={cn(
              "relative z-10 whitespace-nowrap rounded-md px-3.5 py-1 font-medium tabular-nums transition-colors cursor-pointer",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            {t(`${key}.short`)}
          </button>
        );
      })}
    </div>
  );
}
