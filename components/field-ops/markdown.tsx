// Renders HTML produced by lib/field-ops/post-orders renderMarkdown (which
// escapes everything and emits only its own tags). Never pass other HTML here.
import { cn } from "@/lib/utils";

export function SafeMarkdown({ html, className, testId }: { html: string; className?: string; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "space-y-2 text-[14px] leading-relaxed [&_a]:text-cyan [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h2]:text-[16px] [&_h2]:font-semibold [&_h3]:text-[15px] [&_h3]:font-semibold [&_h4]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
